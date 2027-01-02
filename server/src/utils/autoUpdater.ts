import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { env } from "../config/env.js";
import { settingsRepo } from "../database/repositories.js";
import { createLlmClient, resolveLlmConfig } from "../llm/deepseek.js";
import {
  hasInFlightIncomingMessages,
  hasPendingDebouncers,
  hasRecentIncomingActivity,
} from "../whatsapp/messageHandler.js";
import { hasActiveQueueTasks } from "../whatsapp/sendQueue.js";
import { logActivity } from "./activityLogger.js";
import { logger } from "./logger.js";

const execFileAsync = promisify(execFile);

export const UPDATE_RESTART_EXIT_CODE = 42;
const AUTO_UPDATE_INTERVAL_MS = 5 * 60_000;

export type UpdateProgressPhase =
  | "idle"
  | "stopping"
  | "waiting_lock"
  | "pulling"
  | "installing"
  | "building_client"
  | "building_server"
  | "restarting"
  | "verifying"
  | "done"
  | "rollback"
  | "error";

export interface UpdateProgressState {
  id: string;
  active: boolean;
  trigger: "manual" | "auto" | "cli";
  phase: UpdateProgressPhase;
  step: number;
  progress: number;
  label: string;
  detail?: string;
  fromCommit?: string;
  targetCommit?: string;
  error?: string;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
}

export interface RemoteUpdateStatus {
  supported: boolean;
  supervised: boolean;
  currentCommit: string;
  remoteCommit: string;
  behindCount: number;
  commits: string[];
  recentCommits: Array<{ hash: string; date: string; message: string; notes?: string }>;
  dirtyWorkingTree: boolean;
  dirtyFiles: string[];
  checkedAt: string;
  error?: string;
}

let updateCheckTimer: NodeJS.Timeout | null = null;
let isRestartingForUpdate = false;
let lastStatus: RemoteUpdateStatus | null = null;
let registeredShutdownHandler: ((exitCode: number) => Promise<void>) | null = null;
const commitTranslationCache = new Map<string, { message: string; notes?: string }>();

export function getUpdateProgressFilePath(): string {
  const override = process.env.UPDATE_PROGRESS_FILE?.trim();
  if (override) return override;
  return path.join(env.rootDir, "data", "update-progress.json");
}

export function readUpdateProgress(): UpdateProgressState | null {
  const filePath = getUpdateProgressFilePath();
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<UpdateProgressState>;
    if (!parsed || typeof parsed !== "object" || !parsed.phase) return null;
    const updatedAt = Number(parsed.updatedAt) || 0;
    // Ignore abandoned progress files older than 30 minutes
    if (parsed.active && updatedAt > 0 && Date.now() - updatedAt > 30 * 60_000) {
      return null;
    }
    return {
      id: String(parsed.id || `upd-${parsed.startedAt || updatedAt}`),
      active: Boolean(parsed.active),
      trigger: parsed.trigger === "auto" || parsed.trigger === "manual" ? parsed.trigger : "cli",
      phase: parsed.phase,
      step: Number(parsed.step ?? 1),
      progress: Math.max(0, Math.min(100, Number(parsed.progress ?? 0))),
      label: String(parsed.label ?? "Memperbarui aplikasi..."),
      ...(parsed.detail ? { detail: String(parsed.detail) } : {}),
      ...(parsed.fromCommit ? { fromCommit: String(parsed.fromCommit) } : {}),
      ...(parsed.targetCommit ? { targetCommit: String(parsed.targetCommit) } : {}),
      ...(parsed.error ? { error: String(parsed.error) } : {}),
      startedAt: Number(parsed.startedAt) || updatedAt || Date.now(),
      updatedAt: updatedAt || Date.now(),
      ...(parsed.finishedAt ? { finishedAt: Number(parsed.finishedAt) } : {}),
    };
  } catch {
    return null;
  }
}

export function writeUpdateProgress(
  patch: Partial<UpdateProgressState>
): UpdateProgressState {
  const filePath = getUpdateProgressFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const prev = readUpdateProgress();
  const now = Date.now();
  const isContinuingActive = Boolean(prev && prev.active === true);
  const preserveStartedAt =
    patch.startedAt ??
    (isContinuingActive && prev?.startedAt ? prev.startedAt : now);

  const next: UpdateProgressState = {
    id: patch.id ?? (isContinuingActive && prev?.id ? prev.id : `upd-${preserveStartedAt}`),
    active: patch.active ?? true,
    trigger: patch.trigger ?? (isContinuingActive ? prev?.trigger : undefined) ?? "manual",
    phase: patch.phase ?? (isContinuingActive ? prev?.phase : undefined) ?? "stopping",
    step: Number(patch.step ?? prev?.step ?? 1),
    progress: Math.max(0, Math.min(100, Number(patch.progress ?? prev?.progress ?? 0))),
    label: patch.label ?? prev?.label ?? "Memperbarui aplikasi...",
    ...(patch.detail !== undefined
      ? patch.detail
        ? { detail: patch.detail }
        : {}
      : prev?.detail
        ? { detail: prev.detail }
        : {}),
    ...(patch.fromCommit ?? prev?.fromCommit
      ? { fromCommit: patch.fromCommit ?? prev?.fromCommit }
      : {}),
    ...(patch.targetCommit ?? prev?.targetCommit
      ? { targetCommit: patch.targetCommit ?? prev?.targetCommit }
      : {}),
    ...(patch.error ? { error: patch.error } : {}),
    startedAt: preserveStartedAt,
    updatedAt: now,
    ...(patch.active === false ? { finishedAt: patch.finishedAt ?? now } : {}),
  };

  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), "utf-8");
  fs.renameSync(tmpPath, filePath);
  return next;
}

export async function markUpdateStartupComplete(): Promise<void> {
  const current = readUpdateProgress();
  if (!current || !current.active) return;

  let headCommit = current.targetCommit ?? "";
  try {
    if (fs.existsSync(path.join(env.rootDir, ".git"))) {
      headCommit = await runGit(["rev-parse", "--short", "HEAD"]);
    }
  } catch {
    // ignore
  }

  writeUpdateProgress({
    active: false,
    phase: "done",
    step: 4,
    progress: 100,
    label: "Pembaruan selesai! Server aktif kembali.",
    detail: headCommit ? `Versi aktif: ${headCommit}` : undefined,
    ...(headCommit ? { targetCommit: headCommit } : {}),
  });
}

async function translateCommitsToIndonesian(
  items: Array<{ hash: string; message: string; notes?: string }>
): Promise<Map<string, { message: string; notes?: string }>> {
  const missing = items.filter((it) => it.hash && !commitTranslationCache.has(it.hash)).slice(0, 12);
  if (missing.length === 0) return commitTranslationCache;

  try {
    const { apiKey, baseURL, model } = resolveLlmConfig();
    if (!apiKey) return commitTranslationCache;

    const client = createLlmClient(apiKey, baseURL);
    const payload = missing.map((it) => ({
      hash: it.hash,
      message: it.message,
      ...(it.notes ? { notes: it.notes } : {}),
    }));

    const resp = await client.chat.completions.create({
      model,
      temperature: 0.2,
      max_tokens: 1800,
      messages: [
        {
          role: "system",
          content:
            "Terjemahkan daftar commit Git berikut ke Bahasa Indonesia yang natural, ringkas, dan jelas untuk admin toko. Pertahankan istilah teknis seperti JID, @lid, SQLite, CRM, Follow-Up, ZIP, CSV, API bila perlu. Balas HANYA JSON array valid dengan format: [{\"hash\":\"...\",\"message\":\"...\",\"notes\":\"...\"}] (hilangkan notes jika input tidak punya notes).",
        },
        {
          role: "user",
          content: JSON.stringify(payload),
        },
      ],
    });

    const rawText = resp.choices[0]?.message?.content?.trim() ?? "";
    const jsonMatch = rawText.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return commitTranslationCache;
    const parsed = JSON.parse(jsonMatch[0]) as Array<{ hash?: string; message?: string; notes?: string }>;
    if (Array.isArray(parsed)) {
      for (const row of parsed) {
        const h = String(row.hash ?? "").trim();
        const msg = String(row.message ?? "").trim();
        if (!h || !msg) continue;
        const notes = typeof row.notes === "string" && row.notes.trim() ? row.notes.trim() : undefined;
        commitTranslationCache.set(h, { message: msg, ...(notes ? { notes } : {}) });
      }
    }
  } catch {
    // Fallback to original commit text if LLM is unavailable
  }
  return commitTranslationCache;
}

async function runGit(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd: env.rootDir,
    timeout: 15_000,
    windowsHide: true,
  });
  return String(stdout ?? "").trim();
}

const IGNORED_DIRTY_FILES = new Set([
  "package-lock.json",
  "client/package-lock.json",
  "server/package-lock.json",
]);

export function filterBlockingDirtyFiles(porcelainLines: string[]): string[] {
  return porcelainLines
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((line) => {
      const filePart = line.replace(/^[MADRCU?!\s]+/, "").trim();
      return !IGNORED_DIRTY_FILES.has(filePart);
    });
}

export function getCachedUpdateStatus(): RemoteUpdateStatus | null {
  return lastStatus;
}

export async function checkRemoteUpdate(
  doFetch = true,
  waitTranslation = doFetch
): Promise<RemoteUpdateStatus> {
  const checkedAt = new Date().toISOString();
  const supervised = process.env.MINAI_SUPERVISED === "1";

  if (!fs.existsSync(path.join(env.rootDir, ".git"))) {
    const status: RemoteUpdateStatus = {
      supported: false,
      supervised,
      currentCommit: "",
      remoteCommit: "",
      behindCount: 0,
      commits: [],
      recentCommits: [],
      dirtyWorkingTree: false,
      dirtyFiles: [],
      checkedAt,
      error: "Folder .git tidak ditemukan",
    };
    lastStatus = status;
    return status;
  }

  try {
    if (doFetch) {
      try {
        await runGit(["fetch", "--quiet"]);
      } catch (fetchErr) {
        const msg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        const lockMatch = msg.match(/Unable to create '([^']+\.lock)'/i);
        const lockPath = lockMatch?.[1]
          ? lockMatch[1]
          : msg.includes("refs/remotes/origin/main.lock")
            ? path.join(env.rootDir, ".git", "refs", "remotes", "origin", "main.lock")
            : null;
        if (lockPath && fs.existsSync(lockPath)) {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > 60_000) {
            fs.unlinkSync(lockPath);
            logger.warn({ lockPath }, "Removed stale git lock file and retrying git fetch");
            await runGit(["fetch", "--quiet"]);
          } else {
            throw fetchErr;
          }
        } else {
          throw fetchErr;
        }
      }
    }
    const currentCommit = await runGit(["rev-parse", "--short", "HEAD"]);
    let remoteCommit = currentCommit;
    let behindCount = 0;
    let commits: string[] = [];

    let recentCommits: Array<{ hash: string; date: string; message: string; notes?: string }> = [];
    try {
      const logLocal = await runGit(["log", "-n", "30", "--pretty=format:%h%x1f%cs%x1f%s%x1f%b%x1e"]);
      recentCommits = logLocal
        ? logLocal
            .split("\x1e")
            .map((rec) => rec.trim())
            .filter(Boolean)
            .map((rec) => {
              const [hash = "", date = "", message = "", notes = ""] = rec.split("\x1f");
              return {
                hash: hash.trim(),
                date: date.trim(),
                message: message.trim(),
                ...(notes.trim() ? { notes: notes.trim() } : {}),
              };
            })
        : [];
    } catch {
      recentCommits = [];
    }

    try {
      remoteCommit = await runGit(["rev-parse", "--short", "@{u}"]);
      const countRaw = await runGit(["rev-list", "--count", "HEAD..@{u}"]);
      behindCount = Math.max(0, Number(countRaw) || 0);
      if (behindCount > 0) {
        const logOut = await runGit(["log", "--oneline", "-n", "5", "HEAD..@{u}"]);
        commits = logOut ? logOut.split(/\r?\n/).filter(Boolean) : [];
      }
    } catch {
      // No upstream tracking branch configured
    }

    const porcelain = await runGit(["status", "--porcelain", "--untracked-files=no"]);
    const dirtyFiles = porcelain ? filterBlockingDirtyFiles(porcelain.split(/\r?\n/)) : [];
    const dirtyWorkingTree = dirtyFiles.length > 0;

    const pendingItems = commits.map((line) => {
      const idx = line.indexOf(" ");
      return {
        hash: idx > 0 ? line.slice(0, idx).trim() : "",
        message: idx > 0 ? line.slice(idx + 1).trim() : line,
      };
    });
    const toTranslate = [...pendingItems, ...recentCommits];
    if (waitTranslation) {
      await translateCommitsToIndonesian(toTranslate);
    } else {
      void translateCommitsToIndonesian(toTranslate);
    }

    const translatedRecent = recentCommits.map((c) => {
      const tr = commitTranslationCache.get(c.hash);
      return tr ? { ...c, message: tr.message, ...(tr.notes ? { notes: tr.notes } : {}) } : c;
    });
    const translatedPending = commits.map((line) => {
      const idx = line.indexOf(" ");
      const hash = idx > 0 ? line.slice(0, idx).trim() : "";
      const tr = hash ? commitTranslationCache.get(hash) : undefined;
      return tr ? `${hash} ${tr.message}` : line;
    });

    const status: RemoteUpdateStatus = {
      supported: true,
      supervised,
      currentCommit,
      remoteCommit,
      behindCount,
      commits: translatedPending,
      recentCommits: translatedRecent,
      dirtyWorkingTree,
      dirtyFiles,
      checkedAt,
    };
    lastStatus = status;
    return status;
  } catch (err) {
    const status: RemoteUpdateStatus = {
      supported: true,
      supervised,
      currentCommit: lastStatus?.currentCommit ?? "",
      remoteCommit: lastStatus?.remoteCommit ?? "",
      behindCount: 0,
      commits: [],
      recentCommits: lastStatus?.recentCommits ?? [],
      dirtyWorkingTree: false,
      dirtyFiles: [],
      checkedAt,
      error: err instanceof Error ? err.message : "Gagal mengecek GitHub",
    };
    lastStatus = status;
    return status;
  }
}

export function canTriggerAutoUpdateRestart(opts: {
  supervised: boolean;
  nodeEnv: string;
  autoUpdateEnabled: boolean;
  status: RemoteUpdateStatus;
}): boolean {
  return (
    opts.supervised &&
    opts.nodeEnv === "production" &&
    opts.autoUpdateEnabled &&
    opts.status.supported &&
    !opts.status.error &&
    !opts.status.dirtyWorkingTree &&
    opts.status.behindCount > 0
  );
}

export async function requestGracefulUpdateRestart(
  trigger: "auto" | "manual",
  onShutdown?: (exitCode: number) => Promise<void>,
  opts?: { id?: string; startedAt?: number }
): Promise<boolean> {
  if (isRestartingForUpdate) return false;
  isRestartingForUpdate = true;

  const startedAt = opts?.startedAt ?? Date.now();
  writeUpdateProgress({
    id: opts?.id ?? `upd-${startedAt}`,
    active: true,
    trigger,
    phase: "stopping",
    step: 1,
    progress: 8,
    label: "Menghentikan server & antrean WA dengan aman...",
    detail: "Memeriksa antrean chat & proses AI aktif...",
    ...(lastStatus?.currentCommit ? { fromCommit: lastStatus.currentCommit } : {}),
    ...(lastStatus?.remoteCommit ? { targetCommit: lastStatus.remoteCommit } : {}),
    startedAt,
  });

  // Wait up to 30s for any active WA/AI queue tasks, debouncers, or recent incoming chats to finish cleanly
  const deadline = Date.now() + 30_000;
  while (
    (hasActiveQueueTasks() ||
      hasPendingDebouncers() ||
      hasInFlightIncomingMessages() ||
      (trigger === "auto" && hasRecentIncomingActivity(20_000))) &&
    Date.now() < deadline
  ) {
    const waitedSec = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));
    writeUpdateProgress({
      active: true,
      phase: "stopping",
      step: 1,
      progress: Math.min(18, 8 + Math.floor(waitedSec / 3)),
      label: "Menunggu antrean chat & AI aktif selesai...",
      detail: `Antrean masih berjalan (${waitedSec}s / maks 30s)...`,
    });
    await new Promise((r) => setTimeout(r, 1000));
  }

  writeUpdateProgress({
    active: true,
    phase: "stopping",
    step: 1,
    progress: 20,
    label: "Server berhenti aman, memulai proses update...",
    detail: "Menyerahkan proses ke supervisor update...",
  });

  logger.info({ trigger }, "Triggering graceful restart for GitHub update (exit code 42)");
  logActivity({
    accountId: 1,
    actor: trigger === "manual" ? "admin" : "system",
    category: "settings",
    action: "auto_update_restart",
    summary:
      trigger === "manual"
        ? "Admin memulai update & restart server dari GitHub"
        : "Sistem mendeteksi update GitHub dan melakukan restart aman",
  });

  const handler =
    onShutdown ??
    registeredShutdownHandler ??
    (async (code: number) => {
      process.exit(code);
    });
  await handler(UPDATE_RESTART_EXIT_CODE);
  return true;
}

export function startAutoUpdateLoop(onShutdown: (exitCode: number) => Promise<void>): void {
  registeredShutdownHandler = onShutdown;
  if (updateCheckTimer) return;
  if (process.env.MINAI_SUPERVISED !== "1" || env.nodeEnv !== "production") {
    return;
  }

  let lastCheckAtMs = 0;
  const runCheck = async () => {
    if (isRestartingForUpdate) return;
    const enabled = settingsRepo.get("auto_update_enabled", 1) === "true";
    if (!enabled) return;

    const intervalMin = Math.min(
      1440,
      Math.max(1, Number(settingsRepo.get("auto_update_interval_minutes", 1) ?? 5) || 5)
    );
    if (Date.now() - lastCheckAtMs < intervalMin * 60_000) return;
    lastCheckAtMs = Date.now();

    const status = await checkRemoteUpdate(true);
    if (
      canTriggerAutoUpdateRestart({
        supervised: true,
        nodeEnv: env.nodeEnv,
        autoUpdateEnabled: enabled,
        status,
      })
    ) {
      logger.info(
        { behindCount: status.behindCount, currentCommit: status.currentCommit, remoteCommit: status.remoteCommit },
        "New GitHub update detected — scheduling safe restart"
      );
      await requestGracefulUpdateRestart("auto", onShutdown);
    }
  };

  updateCheckTimer = setInterval(() => {
    void runCheck().catch((err) => logger.warn({ err }, "Auto-update check failed"));
  }, 60_000);
  updateCheckTimer.unref();
}
