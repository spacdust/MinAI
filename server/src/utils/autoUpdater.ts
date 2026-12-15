import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { env } from "../config/env.js";
import { settingsRepo } from "../database/repositories.js";
import { hasActiveQueueTasks } from "../whatsapp/sendQueue.js";
import { logActivity } from "./activityLogger.js";
import { logger } from "./logger.js";

const execFileAsync = promisify(execFile);

export const UPDATE_RESTART_EXIT_CODE = 42;
const AUTO_UPDATE_INTERVAL_MS = 5 * 60_000;

export interface RemoteUpdateStatus {
  supported: boolean;
  supervised: boolean;
  currentCommit: string;
  remoteCommit: string;
  behindCount: number;
  commits: string[];
  recentCommits: Array<{ hash: string; date: string; message: string }>;
  changelog: Array<{ title: string; summary: string }>;
  dirtyWorkingTree: boolean;
  checkedAt: string;
  error?: string;
}

let updateCheckTimer: NodeJS.Timeout | null = null;
let isRestartingForUpdate = false;
let lastStatus: RemoteUpdateStatus | null = null;

async function runGit(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd: env.rootDir,
    timeout: 15_000,
    windowsHide: true,
  });
  return String(stdout ?? "").trim();
}

function readRecentChangelog(limit = 15): Array<{ title: string; summary: string }> {
  try {
    const progressPath = path.join(env.rootDir, "docs", "progress.md");
    if (!fs.existsSync(progressPath)) return [];
    const raw = fs.readFileSync(progressPath, "utf8");
    const marker = "## Catatan Update";
    const idx = raw.indexOf(marker);
    if (idx < 0) return [];
    const lines = raw
      .slice(idx + marker.length)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("- **"));

    return lines.slice(0, limit).map((line) => {
      const m = /^- \*\*([^*]+)\*\*:\s*(.*)$/.exec(line);
      if (m) {
        return { title: m[1].trim(), summary: m[2].trim() };
      }
      return { title: "Update", summary: line.replace(/^- /, "").trim() };
    });
  } catch {
    return [];
  }
}

export async function checkRemoteUpdate(doFetch = true): Promise<RemoteUpdateStatus> {
  const checkedAt = new Date().toISOString();
  const supervised = process.env.MINAI_SUPERVISED === "1";
  const changelog = readRecentChangelog(15);

  if (!fs.existsSync(path.join(env.rootDir, ".git"))) {
    const status: RemoteUpdateStatus = {
      supported: false,
      supervised,
      currentCommit: "",
      remoteCommit: "",
      behindCount: 0,
      commits: [],
      recentCommits: [],
      changelog,
      dirtyWorkingTree: false,
      checkedAt,
      error: "Folder .git tidak ditemukan",
    };
    lastStatus = status;
    return status;
  }

  try {
    if (doFetch) {
      await runGit(["fetch", "--quiet"]);
    }
    const currentCommit = await runGit(["rev-parse", "--short", "HEAD"]);
    let remoteCommit = currentCommit;
    let behindCount = 0;
    let commits: string[] = [];

    let recentCommits: Array<{ hash: string; date: string; message: string }> = [];
    try {
      const logLocal = await runGit(["log", "-n", "12", "--pretty=format:%h|%cs|%s"]);
      recentCommits = logLocal
        ? logLocal
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => {
              const [hash = "", date = "", ...rest] = line.split("|");
              return { hash, date, message: rest.join("|") };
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

    const porcelain = await runGit(["status", "--porcelain"]);
    const dirtyWorkingTree = Boolean(porcelain);

    const status: RemoteUpdateStatus = {
      supported: true,
      supervised,
      currentCommit,
      remoteCommit,
      behindCount,
      commits,
      recentCommits,
      changelog,
      dirtyWorkingTree,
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
      changelog,
      dirtyWorkingTree: false,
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
  onShutdown: (exitCode: number) => Promise<void>
): Promise<boolean> {
  if (isRestartingForUpdate) return false;
  isRestartingForUpdate = true;

  // Wait up to 30s for any active WA/AI queue tasks to finish cleanly
  const deadline = Date.now() + 30_000;
  while (hasActiveQueueTasks() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
  }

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

  await onShutdown(UPDATE_RESTART_EXIT_CODE);
  return true;
}

export function startAutoUpdateLoop(onShutdown: (exitCode: number) => Promise<void>): void {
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
