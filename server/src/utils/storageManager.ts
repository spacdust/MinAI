import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { env } from "../config/env.js";
import { getDb, getDbFilePath } from "../database/db.js";
import { settingsRepo } from "../database/repositories.js";
import { logActivity } from "./activityLogger.js";
import { logger } from "./logger.js";

export type MediaCategory = "image" | "video" | "audio" | "document" | "other";

export interface DiskUsageInfo {
  supported: boolean;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
  status: "safe" | "warning" | "critical";
}

export interface StorageInstanceBreakdown {
  id: string;
  name: string;
  port?: number;
  isCurrent: boolean;
  totalBytes: number;
  dataBytes: number;
  databaseBytes: number;
  mediaBytes: number;
  logsBytes: number;
}

export interface StorageBreakdown {
  systemBytes: number;
  allInstancesBytes: number;
  instances: StorageInstanceBreakdown[];
}

export interface StorageOverview {
  disk: DiskUsageInfo;
  database: {
    dbBytes: number;
    walBytes: number;
    shmBytes: number;
    totalBytes: number;
    freelistBytes: number;
    messagesCount: number;
    leadsCount: number;
    ordersCount: number;
  };
  media: {
    totalCount: number;
    totalBytes: number;
    protectedCount: number;
    protectedBytes: number;
    chatCount: number;
    chatBytes: number;
    orphanCount: number;
    orphanBytes: number;
    byAge: {
      gt7dCount: number;
      gt7dBytes: number;
      gt30dCount: number;
      gt30dBytes: number;
      gt90dCount: number;
      gt90dBytes: number;
    };
    byType: Record<MediaCategory, { count: number; bytes: number }>;
    largestFiles: Array<{
      fileName: string;
      sizeBytes: number;
      ageDays: number;
      category: MediaCategory;
      protected: boolean;
      referencedInChat: boolean;
    }>;
  };
  logs: {
    fileCount: number;
    totalBytes: number;
  };
  knowledge: {
    fileCount: number;
    totalBytes: number;
  };
  temp: {
    fileCount: number;
    totalBytes: number;
  };
  minaiTotalBytes: number;
  breakdown?: StorageBreakdown;
  config: {
    autoCleanupEnabled: boolean;
    mediaRetentionDays: number;
    logsRetentionDays: number;
    emergencyThresholdPercent: number;
    maxIncomingMediaMb: number;
  };
}

export interface CleanupResult {
  dryRun: boolean;
  deletedCount: number;
  freedBytes: number;
  skippedProtectedCount?: number;
  sampleFiles?: string[];
}

const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp", "gif", "bmp", "svg", "heic"]);
const VIDEO_EXTS = new Set(["mp4", "3gp", "mov", "mkv", "webm", "avi"]);
const AUDIO_EXTS = new Set(["ogg", "mp3", "m4a", "wav", "aac", "opus"]);
const DOC_EXTS = new Set(["pdf", "doc", "docx", "xls", "xlsx", "csv", "txt", "zip", "rar"]);

let storageTimer: ReturnType<typeof setInterval> | null = null;
let storageStartupTimer: ReturnType<typeof setTimeout> | null = null;

export function classifyMediaCategory(fileName: string): MediaCategory {
  const ext = path.extname(fileName).replace(/^\./, "").toLowerCase();
  if (IMAGE_EXTS.has(ext)) return "image";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (DOC_EXTS.has(ext)) return "document";
  return "other";
}

function getMediaDir(): string {
  return path.join(env.rootDir, "data", "media");
}

function getLogsBaseDir(): string {
  if (process.env.ACTIVITY_LOGS_DIR?.trim()) return process.env.ACTIVITY_LOGS_DIR.trim();
  return path.join(env.rootDir, "data", "logs");
}

function getKnowledgeDir(): string {
  return path.join(env.rootDir, "knowledge");
}

const STATIC_FOOTPRINT_TTL_MS = 5 * 60_000;
const staticFootprintCache = new Map<string, { bytes: number; measuredAt: number }>();

export function invalidateStorageBreakdownCache(): void {
  staticFootprintCache.clear();
}

function canonicalDir(dirPath: string): string {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return path.resolve(dirPath);
  }
}

function isTempTestEnvironment(): boolean {
  try {
    const dbPath = path.resolve(getDbFilePath());
    const tmpRoot = path.resolve(os.tmpdir());
    return dbPath.startsWith(tmpRoot);
  } catch {
    return false;
  }
}

function parseDotEnvMeta(dirPath: string): { authUser?: string; port?: number } {
  const envFile = path.join(dirPath, ".env");
  if (!fs.existsSync(envFile)) return {};
  try {
    const raw = fs.readFileSync(envFile, "utf-8");
    let authUser: string | undefined;
    let port: number | undefined;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1).trim();
      }
      if ((key === "AUTH_USER" || key === "MINAI_AUTH_USER") && val) {
        authUser = val;
      } else if (key === "PORT" && val) {
        const parsedPort = Number(val);
        if (Number.isFinite(parsedPort) && parsedPort > 0) port = parsedPort;
      }
    }
    return { authUser, port };
  } catch {
    return {};
  }
}

function formatInstanceName(rawName: string | undefined, dirPath: string): string {
  const base = (rawName ?? "").trim() || path.basename(dirPath).replace(/^(minai|bot)[-_]?/i, "") || "MinAI";
  return base.charAt(0).toUpperCase() + base.slice(1);
}

function looksLikeMinaiInstance(dirPath: string): boolean {
  if (!fs.existsSync(dirPath)) return false;
  try {
    if (!fs.statSync(dirPath).isDirectory()) return false;
  } catch {
    return false;
  }
  const hasDb = fs.existsSync(path.join(dirPath, "data", "bot.db"));
  const hasEnvAndServer =
    fs.existsSync(path.join(dirPath, ".env")) &&
    (fs.existsSync(path.join(dirPath, "server")) || fs.existsSync(path.join(dirPath, "data")));
  return hasDb || hasEnvAndServer;
}

function sumDirBytes(dirPath: string, excludeSubdirs?: Set<string>): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (excludeSubdirs?.has(entry.name)) continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += sumDirBytes(fullPath);
    } else if (entry.isFile()) {
      try {
        total += fs.statSync(fullPath).size;
      } catch {
        // ignore vanished file
      }
    }
  }
  return total;
}

function measureStaticCodeBytes(instanceDir: string): number {
  const now = Date.now();
  const cached = staticFootprintCache.get(instanceDir);
  if (cached && now - cached.measuredAt < STATIC_FOOTPRINT_TTL_MS) {
    return cached.bytes;
  }
  const bytes = sumDirBytes(instanceDir, new Set(["data", "knowledge"]));
  staticFootprintCache.set(instanceDir, { bytes, measuredAt: now });
  return bytes;
}

function discoverMinaiInstances(): Array<{
  dir: string;
  isCurrent: boolean;
  name: string;
  port?: number;
}> {
  const currentCanonical = canonicalDir(env.rootDir);
  const found = new Map<string, { dir: string; isCurrent: boolean; name: string; port?: number }>();

  const register = (dirPath: string, meta?: { name?: string; port?: number; isCurrent?: boolean }) => {
    const canon = canonicalDir(dirPath);
    const existing = found.get(canon);
    const envMeta = parseDotEnvMeta(canon);
    const port = meta?.port ?? existing?.port ?? envMeta.port;
    const rawName = meta?.name || envMeta.authUser || existing?.name;
    const name = formatInstanceName(rawName, canon);
    const isCurrent = Boolean(meta?.isCurrent || existing?.isCurrent || canon === currentCanonical);
    found.set(canon, { dir: canon, isCurrent, name, port });
  };

  register(currentCanonical, {
    isCurrent: true,
    name: env.authUser || undefined,
    port: env.port,
  });

  const explicitEnvDirs = (process.env.MINAI_INSTANCES_DIRS ?? "")
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (explicitEnvDirs.length > 0) {
    for (const candidate of explicitEnvDirs) {
      if (looksLikeMinaiInstance(candidate)) {
        register(candidate);
      } else if (fs.existsSync(candidate)) {
        try {
          for (const entry of fs.readdirSync(candidate, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const child = path.join(candidate, entry.name);
            if (looksLikeMinaiInstance(child)) register(child);
          }
        } catch {
          // ignore unreadable dir
        }
      }
    }
  } else if (!isTempTestEnvironment()) {
    // 1. Scan PM2 dump files if present on VPS
    const pm2Candidates = Array.from(
      new Set([
        path.join(os.homedir(), ".pm2", "dump.pm2"),
        "/root/.pm2/dump.pm2",
      ])
    );
    for (const dumpFile of pm2Candidates) {
      if (!fs.existsSync(dumpFile)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(dumpFile, "utf-8"));
        if (!Array.isArray(parsed)) continue;
        for (const proc of parsed as Array<Record<string, unknown>>) {
          const cwd = typeof proc.pm_cwd === "string" ? proc.pm_cwd : "";
          if (!cwd || !looksLikeMinaiInstance(cwd)) continue;
          const procEnv =
            proc.pm2_env && typeof proc.pm2_env === "object"
              ? (proc.pm2_env as Record<string, unknown>)
              : typeof proc.env === "object" && proc.env
                ? (proc.env as Record<string, unknown>)
                : undefined;
          const authUser =
            typeof procEnv?.AUTH_USER === "string"
              ? procEnv.AUTH_USER
              : typeof procEnv?.MINAI_AUTH_USER === "string"
                ? procEnv.MINAI_AUTH_USER
                : undefined;
          const portNum = Number(procEnv?.PORT ?? 0);
          const procName = typeof proc.name === "string" ? proc.name : undefined;
          register(cwd, {
            name: authUser || procName,
            port: Number.isFinite(portNum) && portNum > 0 ? portNum : undefined,
          });
        }
      } catch {
        // ignore invalid PM2 dump
      }
    }

    // 2. Scan sibling directories alongside env.rootDir
    const parentDir = path.dirname(currentCanonical);
    if (parentDir && parentDir !== currentCanonical && fs.existsSync(parentDir)) {
      try {
        for (const entry of fs.readdirSync(parentDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const sibling = path.join(parentDir, entry.name);
          if (looksLikeMinaiInstance(sibling)) {
            register(sibling);
          }
        }
      } catch {
        // ignore unreadable parent dir
      }
    }
  }

  return Array.from(found.values()).sort((a, b) => {
    if (a.port && b.port && a.port !== b.port) return a.port - b.port;
    return a.name.localeCompare(b.name);
  });
}

function measureInstanceBreakdown(
  instance: { dir: string; isCurrent: boolean; name: string; port?: number },
  currentMetrics: {
    databaseBytes: number;
    mediaBytes: number;
    logsBytes: number;
    knowledgeBytes: number;
  },
  skipStaticScan: boolean
): StorageInstanceBreakdown {
  if (instance.isCurrent) {
    const dbPath = getDbFilePath();
    const dbFileName = path.basename(dbPath);
    const dataDir = path.join(instance.dir, "data");
    const extraDataBytes = sumDirBytes(
      dataDir,
      new Set(["media", "logs", dbFileName, `${dbFileName}-wal`, `${dbFileName}-shm`])
    );
    const dataBytes =
      currentMetrics.databaseBytes +
      currentMetrics.mediaBytes +
      currentMetrics.logsBytes +
      currentMetrics.knowledgeBytes +
      extraDataBytes;
    const staticBytes = skipStaticScan ? 0 : measureStaticCodeBytes(instance.dir);
    return {
      id: instance.dir,
      name: instance.name,
      ...(instance.port ? { port: instance.port } : {}),
      isCurrent: true,
      totalBytes: dataBytes + staticBytes,
      dataBytes,
      databaseBytes: currentMetrics.databaseBytes,
      mediaBytes: currentMetrics.mediaBytes,
      logsBytes: currentMetrics.logsBytes,
    };
  }

  const sibDb = path.join(instance.dir, "data", "bot.db");
  const sibDbBytes =
    (fs.existsSync(sibDb) ? fs.statSync(sibDb).size : 0) +
    (fs.existsSync(`${sibDb}-wal`) ? fs.statSync(`${sibDb}-wal`).size : 0) +
    (fs.existsSync(`${sibDb}-shm`) ? fs.statSync(`${sibDb}-shm`).size : 0);
  const sibMediaBytes = sumDirBytes(path.join(instance.dir, "data", "media"));
  const sibLogsBytes = sumDirBytes(path.join(instance.dir, "data", "logs"));
  const sibKnowledgeBytes = sumDirBytes(path.join(instance.dir, "knowledge"));
  const sibExtraDataBytes = sumDirBytes(
    path.join(instance.dir, "data"),
    new Set(["media", "logs", "bot.db", "bot.db-wal", "bot.db-shm"])
  );
  const dataBytes =
    sibDbBytes + sibMediaBytes + sibLogsBytes + sibKnowledgeBytes + sibExtraDataBytes;
  const staticBytes = skipStaticScan ? 0 : measureStaticCodeBytes(instance.dir);

  return {
    id: instance.dir,
    name: instance.name,
    ...(instance.port ? { port: instance.port } : {}),
    isCurrent: false,
    totalBytes: dataBytes + staticBytes,
    dataBytes,
    databaseBytes: sibDbBytes,
    mediaBytes: sibMediaBytes,
    logsBytes: sibLogsBytes,
  };
}

export function getDiskUsage(targetPath = env.rootDir): DiskUsageInfo {
  try {
    const stat = fs.statfsSync(targetPath);
    const bsize = Number(stat.bsize || 4096);
    const blocks = Number(stat.blocks || 0);
    const bavail = Number(stat.bavail ?? stat.bfree ?? 0);
    const totalBytes = Math.max(0, blocks * bsize);
    const freeBytes = Math.max(0, bavail * bsize);
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const usedPercent = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
    const status: DiskUsageInfo["status"] =
      usedPercent >= 85 ? "critical" : usedPercent >= 70 ? "warning" : "safe";
    return {
      supported: totalBytes > 0,
      totalBytes,
      usedBytes,
      freeBytes,
      usedPercent,
      status,
    };
  } catch {
    return {
      supported: false,
      totalBytes: 0,
      usedBytes: 0,
      freeBytes: 0,
      usedPercent: 0,
      status: "safe",
    };
  }
}

function extractMediaFileNamesFromText(text: string, out: Set<string>): void {
  if (!text) return;
  const regex = /\/api\/media\/([^\s)"'\\>]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    try {
      const fileName = path.basename(decodeURIComponent(match[1]));
      if (fileName && fileName !== "." && fileName !== "..") {
        out.add(fileName);
      }
    } catch {
      const fileName = path.basename(match[1]);
      if (fileName && fileName !== "." && fileName !== "..") {
        out.add(fileName);
      }
    }
  }
}

function walkFiles(dir: string): Array<{ fullPath: string; name: string; size: number; mtimeMs: number }> {
  if (!fs.existsSync(dir)) return [];
  const results: Array<{ fullPath: string; name: string; size: number; mtimeMs: number }> = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".gitkeep") continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      try {
        const st = fs.statSync(fullPath);
        results.push({ fullPath, name: entry.name, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // ignore vanished file
      }
    }
  }
  return results;
}

/**
 * Collects all media filenames referenced by Knowledge files, Follow-Up rules,
 * CRM rules, CRM custom catalog, and Quick Replies across ALL accounts.
 * These files must NEVER be deleted by chat media cleanup.
 */
export function collectAllProtectedMediaFiles(): Set<string> {
  const protectedSet = new Set<string>();

  // 1. All knowledge files (including account-* subdirectories)
  for (const file of walkFiles(getKnowledgeDir())) {
    try {
      const content = fs.readFileSync(file.fullPath, "utf-8");
      extractMediaFileNamesFromText(content, protectedSet);
    } catch {
      // ignore unreadable file
    }
  }

  // 2. Settings across all accounts
  try {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT value FROM account_settings
         WHERE key IN (
           'auto_crm_custom_catalog',
           'auto_crm_custom_catalog_rules_json',
           'broadcast_promo_catalog',
           'broadcast_promo_catalog_rules_json',
           'broadcast_presets_json',
           'auto_followup_rules',
           'auto_crm_rules',
           'quick_replies_json'
         )
           AND value IS NOT NULL AND value != ''`
      )
      .all() as Array<{ value: string }>;
    for (const row of rows) {
      extractMediaFileNamesFromText(row.value, protectedSet);
    }
  } catch {
    // ignore if DB unavailable
  }

  return protectedSet;
}

function collectChatMessageMediaFiles(): Set<string> {
  const set = new Set<string>();
  try {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT DISTINCT media_url FROM messages
         WHERE media_url IS NOT NULL AND media_url LIKE '/api/media/%'`
      )
      .all() as Array<{ media_url: string }>;
    for (const row of rows) {
      extractMediaFileNamesFromText(row.media_url, set);
    }
  } catch {
    // ignore
  }
  return set;
}

function listTempMinaiEntries(minAgeMs = 3_600_000): Array<{ fullPath: string; isDir: boolean; sizeBytes: number }> {
  const tmpDir = os.tmpdir();
  const cutoff = Date.now() - minAgeMs;
  const entries: Array<{ fullPath: string; isDir: boolean; sizeBytes: number }> = [];
  try {
    for (const item of fs.readdirSync(tmpDir, { withFileTypes: true })) {
      if (
        !item.name.startsWith("minai-full-backup-") &&
        !item.name.startsWith("minai-backup-") &&
        !item.name.startsWith("minai-restore-chunks-")
      ) {
        continue;
      }
      const fullPath = path.join(tmpDir, item.name);
      try {
        const st = fs.statSync(fullPath);
        if (st.mtimeMs > cutoff) continue;
        if (item.isDirectory()) {
          const dirSize = walkFiles(fullPath).reduce((sum, f) => sum + f.size, 0);
          entries.push({ fullPath, isDir: true, sizeBytes: dirSize });
        } else if (item.isFile()) {
          entries.push({ fullPath, isDir: false, sizeBytes: st.size });
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return entries;
}

export function getStorageConfig() {
  const autoCleanupEnabled = settingsRepo.get("storage_auto_cleanup_enabled", 1) === "true";
  const mediaRetentionDays = Math.min(
    3650,
    Math.max(1, Number(settingsRepo.get("storage_media_retention_days", 1) ?? 30) || 30)
  );
  const logsRetentionDays = Math.min(
    3650,
    Math.max(1, Number(settingsRepo.get("storage_logs_retention_days", 1) ?? 14) || 14)
  );
  const emergencyThresholdPercent = Math.min(
    99,
    Math.max(50, Number(settingsRepo.get("storage_emergency_threshold_percent", 1) ?? 85) || 85)
  );
  const maxIncomingMediaMb = Math.min(
    500,
    Math.max(0, Number(settingsRepo.get("storage_max_incoming_media_mb", 1) ?? 0) || 0)
  );
  return {
    autoCleanupEnabled,
    mediaRetentionDays,
    logsRetentionDays,
    emergencyThresholdPercent,
    maxIncomingMediaMb,
  };
}

export function getStorageOverview(): StorageOverview {
  const dbPath = getDbFilePath();
  const dbBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  const walPath = `${dbPath}-wal`;
  const shmPath = `${dbPath}-shm`;
  const walBytes = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  const shmBytes = fs.existsSync(shmPath) ? fs.statSync(shmPath).size : 0;

  let freelistBytes = 0;
  let messagesCount = 0;
  let leadsCount = 0;
  let ordersCount = 0;
  try {
    const db = getDb();
    const pageSizeRow = db.prepare("PRAGMA page_size").get() as { page_size?: number } | undefined;
    const freelistRow = db.prepare("PRAGMA freelist_count").get() as { freelist_count?: number } | undefined;
    freelistBytes = Number(pageSizeRow?.page_size ?? 4096) * Number(freelistRow?.freelist_count ?? 0);
    messagesCount = Number((db.prepare("SELECT COUNT(*) AS c FROM messages").get() as { c: number }).c ?? 0);
    leadsCount = Number((db.prepare("SELECT COUNT(*) AS c FROM leads").get() as { c: number }).c ?? 0);
    ordersCount = Number((db.prepare("SELECT COUNT(*) AS c FROM orders").get() as { c: number }).c ?? 0);
  } catch {
    // ignore
  }

  const protectedSet = collectAllProtectedMediaFiles();
  const chatReferencedSet = collectChatMessageMediaFiles();
  const nowMs = Date.now();
  const mediaFiles = walkFiles(getMediaDir());

  let totalCount = 0;
  let totalBytes = 0;
  let protectedCount = 0;
  let protectedBytes = 0;
  let chatCount = 0;
  let chatBytes = 0;
  let orphanCount = 0;
  let orphanBytes = 0;

  const byAge = {
    gt7dCount: 0,
    gt7dBytes: 0,
    gt30dCount: 0,
    gt30dBytes: 0,
    gt90dCount: 0,
    gt90dBytes: 0,
  };

  const byType: Record<MediaCategory, { count: number; bytes: number }> = {
    image: { count: 0, bytes: 0 },
    video: { count: 0, bytes: 0 },
    audio: { count: 0, bytes: 0 },
    document: { count: 0, bytes: 0 },
    other: { count: 0, bytes: 0 },
  };

  const detailedFiles: Array<{
    fileName: string;
    sizeBytes: number;
    ageDays: number;
    category: MediaCategory;
    protected: boolean;
    referencedInChat: boolean;
  }> = [];

  for (const file of mediaFiles) {
    totalCount += 1;
    totalBytes += file.size;
    const isProtected = protectedSet.has(file.name);
    const referencedInChat = chatReferencedSet.has(file.name);
    const ageDays = Math.max(0, Math.floor((nowMs - file.mtimeMs) / 86_400_000));
    const category = classifyMediaCategory(file.name);

    byType[category].count += 1;
    byType[category].bytes += file.size;

    if (isProtected) {
      protectedCount += 1;
      protectedBytes += file.size;
    } else {
      chatCount += 1;
      chatBytes += file.size;
      if (!referencedInChat) {
        orphanCount += 1;
        orphanBytes += file.size;
      }
      if (ageDays >= 7) {
        byAge.gt7dCount += 1;
        byAge.gt7dBytes += file.size;
      }
      if (ageDays >= 30) {
        byAge.gt30dCount += 1;
        byAge.gt30dBytes += file.size;
      }
      if (ageDays >= 90) {
        byAge.gt90dCount += 1;
        byAge.gt90dBytes += file.size;
      }
    }

    detailedFiles.push({
      fileName: file.name,
      sizeBytes: file.size,
      ageDays,
      category,
      protected: isProtected,
      referencedInChat,
    });
  }

  detailedFiles.sort((a, b) => b.sizeBytes - a.sizeBytes);
  const largestFiles = detailedFiles.slice(0, 12);

  const logFiles = walkFiles(getLogsBaseDir());
  const logsTotalBytes = logFiles.reduce((s, f) => s + f.size, 0);

  const knowledgeFiles = walkFiles(getKnowledgeDir());
  const knowledgeTotalBytes = knowledgeFiles.reduce((s, f) => s + f.size, 0);

  const tempEntries = listTempMinaiEntries(0);
  const tempTotalBytes = tempEntries.reduce((s, e) => s + e.sizeBytes, 0);

  const databaseTotalBytes = dbBytes + walBytes + shmBytes;
  const minaiTotalBytes = databaseTotalBytes + totalBytes + logsTotalBytes + knowledgeTotalBytes;
  const disk = getDiskUsage(env.rootDir);

  const skipStaticScan = isTempTestEnvironment();
  const discovered = discoverMinaiInstances();
  const instances = discovered.map((inst) =>
    measureInstanceBreakdown(
      inst,
      {
        databaseBytes: databaseTotalBytes,
        mediaBytes: totalBytes,
        logsBytes: logsTotalBytes,
        knowledgeBytes: knowledgeTotalBytes,
      },
      skipStaticScan
    )
  );
  const allInstancesBytes = instances.reduce((s, item) => s + item.totalBytes, 0);
  const systemBytes = disk.supported ? Math.max(0, disk.usedBytes - allInstancesBytes) : 0;

  return {
    disk,
    database: {
      dbBytes,
      walBytes,
      shmBytes,
      totalBytes: databaseTotalBytes,
      freelistBytes,
      messagesCount,
      leadsCount,
      ordersCount,
    },
    media: {
      totalCount,
      totalBytes,
      protectedCount,
      protectedBytes,
      chatCount,
      chatBytes,
      orphanCount,
      orphanBytes,
      byAge,
      byType,
      largestFiles,
    },
    logs: {
      fileCount: logFiles.length,
      totalBytes: logsTotalBytes,
    },
    knowledge: {
      fileCount: knowledgeFiles.length,
      totalBytes: knowledgeTotalBytes,
    },
    temp: {
      fileCount: tempEntries.length,
      totalBytes: tempTotalBytes,
    },
    minaiTotalBytes,
    breakdown: {
      systemBytes,
      allInstancesBytes,
      instances,
    },
    config: getStorageConfig(),
  };
}

export function cleanupChatMedia(options: {
  mode: "older_than_days" | "orphans_only" | "all_chat_media" | "specific_files";
  days?: number;
  types?: MediaCategory[];
  fileNames?: string[];
  dryRun?: boolean;
}): CleanupResult {
  const dryRun = Boolean(options.dryRun);
  const days = Math.max(0, Number(options.days ?? 30) || 0);
  const typeFilter = options.types && options.types.length > 0 ? new Set(options.types) : null;
  const specificSet =
    options.fileNames && options.fileNames.length > 0
      ? new Set(options.fileNames.map((f) => path.basename(f)))
      : null;

  const protectedSet = collectAllProtectedMediaFiles();
  const chatReferencedSet =
    options.mode === "orphans_only" ? collectChatMessageMediaFiles() : new Set<string>();
  const mediaDir = getMediaDir();
  const cutoffMs = Date.now() - days * 86_400_000;

  let deletedCount = 0;
  let freedBytes = 0;
  let skippedProtectedCount = 0;
  const targets: Array<{ fullPath: string; fileName: string; size: number }> = [];

  if (fs.existsSync(mediaDir)) {
    for (const file of walkFiles(mediaDir)) {
      if (protectedSet.has(file.name)) {
        if (specificSet?.has(file.name)) skippedProtectedCount += 1;
        continue;
      }

      if (typeFilter && !typeFilter.has(classifyMediaCategory(file.name))) {
        continue;
      }

      let match = false;
      if (options.mode === "specific_files") {
        match = Boolean(specificSet?.has(file.name));
      } else if (options.mode === "orphans_only") {
        match = !chatReferencedSet.has(file.name);
      } else if (options.mode === "all_chat_media") {
        match = true;
      } else {
        match = file.mtimeMs <= cutoffMs;
      }

      if (match) {
        targets.push({ fullPath: file.fullPath, fileName: file.name, size: file.size });
        deletedCount += 1;
        freedBytes += file.size;
      }
    }
  }

  if (!dryRun && targets.length > 0) {
    const removedUrls: string[] = [];
    for (const target of targets) {
      try {
        fs.unlinkSync(target.fullPath);
        removedUrls.push(`/api/media/${target.fileName}`);
      } catch {
        deletedCount = Math.max(0, deletedCount - 1);
        freedBytes = Math.max(0, freedBytes - target.size);
      }
    }

    if (removedUrls.length > 0) {
      try {
        const db = getDb();
        const stmt = db.prepare("UPDATE messages SET media_url = NULL WHERE media_url = ?");
        db.exec("BEGIN");
        try {
          for (const url of removedUrls) {
            stmt.run(url);
          }
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      } catch (err) {
        logger.warn({ err }, "Failed to clear media_url after media cleanup");
      }

      logActivity({
        accountId: 1,
        actor: "admin",
        category: "data",
        action: "storage_cleanup_media",
        summary: `Membersihkan ${removedUrls.length} file media chat (${(freedBytes / (1024 * 1024)).toFixed(1)} MB)`,
        detail: `Mode: ${options.mode}`,
      });
    }
    invalidateStorageBreakdownCache();
  }

  return {
    dryRun,
    deletedCount,
    freedBytes,
    skippedProtectedCount,
    sampleFiles: targets.slice(0, 10).map((t) => t.fileName),
  };
}

export function cleanupOldLogs(options: { olderThanDays: number; dryRun?: boolean }): CleanupResult {
  const dryRun = Boolean(options.dryRun);
  const olderThanDays = Math.max(0, Math.floor(options.olderThanDays));
  const cutoffMs = Date.now() - olderThanDays * 86_400_000;
  const todayStr = new Date().toISOString().slice(0, 10);

  const logsDir = getLogsBaseDir();
  let deletedCount = 0;
  let freedBytes = 0;
  const sampleFiles: string[] = [];

  for (const file of walkFiles(logsDir)) {
    if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file.name)) continue;
    const datePart = file.name.slice(0, 10);
    if (datePart === todayStr) continue;
    const parsedMs = Date.parse(`${datePart}T00:00:00Z`);
    if (Number.isNaN(parsedMs)) continue;
    if (olderThanDays === 0 || parsedMs < cutoffMs) {
      deletedCount += 1;
      freedBytes += file.size;
      if (sampleFiles.length < 10) sampleFiles.push(file.name);
      if (!dryRun) {
        try {
          fs.unlinkSync(file.fullPath);
        } catch {
          // ignore
        }
      }
    }
  }

  if (!dryRun && deletedCount > 0) {
    logActivity({
      accountId: 1,
      actor: "admin",
      category: "data",
      action: "storage_cleanup_logs",
      summary: `Membersihkan ${deletedCount} file log lama (${(freedBytes / 1024).toFixed(0)} KB)`,
      detail: `Retensi > ${olderThanDays} hari`,
    });
  }

  return { dryRun, deletedCount, freedBytes, sampleFiles };
}

export function cleanupTempFiles(options: { dryRun?: boolean; minAgeMs?: number } = {}): CleanupResult {
  const dryRun = Boolean(options.dryRun);
  const entries = listTempMinaiEntries(options.minAgeMs ?? 3_600_000);
  let deletedCount = 0;
  let freedBytes = 0;
  const sampleFiles: string[] = [];

  for (const entry of entries) {
    deletedCount += 1;
    freedBytes += entry.sizeBytes;
    if (sampleFiles.length < 10) sampleFiles.push(path.basename(entry.fullPath));
    if (!dryRun) {
      try {
        if (entry.isDir) {
          fs.rmSync(entry.fullPath, { recursive: true, force: true });
        } else {
          fs.unlinkSync(entry.fullPath);
        }
      } catch {
        // ignore
      }
    }
  }

  return { dryRun, deletedCount, freedBytes, sampleFiles };
}

export function optimizeDatabase(): {
  beforeBytes: number;
  afterBytes: number;
  savedBytes: number;
} {
  const dbPath = getDbFilePath();
  const measureTotal = () => {
    const main = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
    const wal = fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`).size : 0;
    const shm = fs.existsSync(`${dbPath}-shm`) ? fs.statSync(`${dbPath}-shm`).size : 0;
    return main + wal + shm;
  };

  const beforeBytes = measureTotal();
  const db = getDb();
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  db.exec("VACUUM;");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  const afterBytes = measureTotal();
  const savedBytes = Math.max(0, beforeBytes - afterBytes);

  logActivity({
    accountId: 1,
    actor: "admin",
    category: "data",
    action: "storage_optimize_db",
    summary: `Optimasi database selesai (hemat ${(savedBytes / (1024 * 1024)).toFixed(2)} MB)`,
  });
  invalidateStorageBreakdownCache();

  return { beforeBytes, afterBytes, savedBytes };
}

export function pruneExpiredTcTokensAndOptimizeDb(olderThanDays = 30): {
  prunedTcTokens: number;
} {
  const safeDays = Math.max(28, Math.min(365, Math.floor(olderThanDays)));
  const db = getDb();
  let prunedTcTokens = 0;

  try {
    const info = db
      .prepare(
        `DELETE FROM wa_auth_state
         WHERE key_id LIKE 'tctoken-%'
           AND key_id != 'tctoken-__index'
           AND updated_at < datetime('now', ?)`
      )
      .run(`-${safeDays} days`);
    prunedTcTokens = Number(info?.changes ?? 0);
  } catch (err) {
    logger.debug({ err }, "Failed pruning expired tctoken entries from wa_auth_state");
  }

  try {
    db.exec("PRAGMA optimize;");
  } catch {
    // ignore if busy
  }

  try {
    db.exec("PRAGMA wal_checkpoint(PASSIVE);");
  } catch {
    // ignore if busy
  }

  if (prunedTcTokens > 0) {
    logger.info({ prunedTcTokens, olderThanDays: safeDays }, "Pruned expired Baileys tctoken entries");
  }

  return { prunedTcTokens };
}

export function runAutoStorageMaintenance(): {
  ran: boolean;
  emergency: boolean;
  freedBytes: number;
} {
  const cfg = getStorageConfig();
  if (!cfg.autoCleanupEnabled) {
    return { ran: false, emergency: false, freedBytes: 0 };
  }

  let freedBytes = 0;
  const tempRes = cleanupTempFiles({ dryRun: false, minAgeMs: 3_600_000 });
  freedBytes += tempRes.freedBytes;

  const mediaRes = cleanupChatMedia({
    mode: "older_than_days",
    days: cfg.mediaRetentionDays,
    dryRun: false,
  });
  freedBytes += mediaRes.freedBytes;

  const logRes = cleanupOldLogs({
    olderThanDays: cfg.logsRetentionDays,
    dryRun: false,
  });
  freedBytes += logRes.freedBytes;

  const disk = getDiskUsage(env.rootDir);
  const emergency = disk.supported && disk.usedPercent >= cfg.emergencyThresholdPercent;
  if (emergency) {
    const orphanRes = cleanupChatMedia({ mode: "orphans_only", dryRun: false });
    freedBytes += orphanRes.freedBytes;
    const emergencyMediaRes = cleanupChatMedia({
      mode: "older_than_days",
      days: Math.min(7, cfg.mediaRetentionDays),
      dryRun: false,
    });
    freedBytes += emergencyMediaRes.freedBytes;
    try {
      const opt = optimizeDatabase();
      freedBytes += opt.savedBytes;
    } catch {
      // ignore if busy
    }
    logger.warn(
      { usedPercent: disk.usedPercent, freedBytes },
      "Emergency VPS storage cleanup executed"
    );
  }

  if (freedBytes > 0 || emergency) {
    logActivity({
      accountId: 1,
      actor: "system",
      category: "data",
      action: "storage_auto_cleanup",
      summary: `Auto-cleanup storage ${emergency ? "(DARURAT) " : ""}membebaskan ${(freedBytes / (1024 * 1024)).toFixed(1)} MB`,
      detail: disk.supported ? `Disk terpakai: ${disk.usedPercent}%` : undefined,
    });
  }

  return { ran: true, emergency, freedBytes };
}

function runPeriodicMaintenanceTick(): void {
  // Always run lightweight SQLite hygiene (expired tctokens + PRAGMA optimize + WAL passive checkpoint)
  // even when automatic chat-media/log deletion is disabled by user settings.
  pruneExpiredTcTokensAndOptimizeDb(30);
  runAutoStorageMaintenance();
}

export function startStorageScheduler(): void {
  if (storageStartupTimer) clearTimeout(storageStartupTimer);
  if (storageTimer) clearInterval(storageTimer);

  storageStartupTimer = setTimeout(() => {
    try {
      runPeriodicMaintenanceTick();
    } catch (err) {
      logger.warn({ err }, "Initial auto storage maintenance failed");
    }
  }, 30_000);

  storageTimer = setInterval(() => {
    try {
      runPeriodicMaintenanceTick();
    } catch (err) {
      logger.warn({ err }, "Periodic auto storage maintenance failed");
    }
  }, 6 * 3_600_000);
}
