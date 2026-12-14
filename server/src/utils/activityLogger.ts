import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Server as SocketIOServer } from "socket.io";
import { env } from "../config/env.js";
import { escapeCsvCell } from "../database/repos/shared.js";
import { settingsRepo } from "../database/repositories.js";

export type ActivityActor = "admin" | "device" | "bot" | "system";

export type ActivityCategory =
  | "wa"
  | "chat"
  | "order"
  | "label"
  | "followup"
  | "crm"
  | "knowledge"
  | "settings"
  | "data";

export interface ActivityLogEntry {
  id: string;
  ts: string;
  accountId: number;
  actor: ActivityActor;
  category: ActivityCategory;
  action: string;
  summary: string;
  target?: string;
  detail?: string;
}

export interface ActivityLogInput {
  accountId?: number;
  actor: ActivityActor;
  category: ActivityCategory;
  action: string;
  summary: string;
  target?: string;
  detail?: string;
}

export interface ActivityLogQuery {
  date?: string; // "today" | "7d" | "30d" | "all" | "YYYY-MM-DD"
  actor?: ActivityActor | "all";
  category?: ActivityCategory | "all";
  search?: string;
  limit?: number;
}

const DEFAULT_RETENTION_DAYS = 30;
let ioRef: SocketIOServer | null = null;
const writeChains = new Map<number, Promise<void>>();
const lastPruneDayByAccount = new Map<number, string>();

export function setActivityLoggerIo(io: SocketIOServer): void {
  ioRef = io;
}

function getLogsBaseDir(): string {
  if (process.env.ACTIVITY_LOGS_DIR?.trim()) return process.env.ACTIVITY_LOGS_DIR.trim();
  return path.join(env.rootDir, "data", "logs");
}

function getAccountLogsDir(accountId: number): string {
  return path.join(getLogsBaseDir(), `account-${Math.max(1, Math.floor(accountId))}`);
}

function getAccountDateString(accountId: number, nowMs = Date.now()): string {
  let offsetHours = 7;
  try {
    offsetHours = settingsRepo.getTimezoneOffsetHours(accountId);
  } catch {
    offsetHours = 7;
  }
  const local = new Date(nowMs + offsetHours * 3_600_000);
  return local.toISOString().slice(0, 10);
}

export function maskSensitiveValue(key: string, value: string): string {
  const lower = key.toLowerCase();
  const isSecretToken =
    (lower.includes("token") && !lower.includes("max_token")) ||
    lower.includes("api_key") ||
    lower.includes("apikey") ||
    lower.includes("secret") ||
    lower.includes("password");
  if (isSecretToken) {
    const trimmed = value.trim();
    if (!trimmed) return "(kosong)";
    if (trimmed.length <= 8) return "****";
    return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
  }
  return value.length > 160 ? `${value.slice(0, 160)}...` : value;
}

function pruneOldFilesIfNeeded(accountId: number, todayStr: string): void {
  if (lastPruneDayByAccount.get(accountId) === todayStr) return;
  lastPruneDayByAccount.set(accountId, todayStr);

  const dir = getAccountLogsDir(accountId);
  if (!fs.existsSync(dir)) return;

  const cutoffMs = Date.now() - DEFAULT_RETENTION_DAYS * 86_400_000;
  try {
    for (const file of fs.readdirSync(dir)) {
      if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file)) continue;
      const datePart = file.slice(0, 10);
      const parsedMs = Date.parse(`${datePart}T00:00:00Z`);
      if (!Number.isNaN(parsedMs) && parsedMs < cutoffMs) {
        fs.unlinkSync(path.join(dir, file));
      }
    }
  } catch {
    // non-fatal cleanup
  }
}

export function logActivity(input: ActivityLogInput): void {
  const accountId = Math.max(1, Math.floor(input.accountId ?? 1));
  const nowMs = Date.now();
  const dateStr = getAccountDateString(accountId, nowMs);

  const entry: ActivityLogEntry = {
    id: crypto.randomUUID(),
    ts: new Date(nowMs).toISOString(),
    accountId,
    actor: input.actor,
    category: input.category,
    action: input.action,
    summary: input.summary,
    ...(input.target ? { target: input.target } : {}),
    ...(input.detail ? { detail: input.detail } : {}),
  };

  if (ioRef) {
    ioRef.emit("activity:log", { accountId, entry });
  }

  const prev = writeChains.get(accountId) ?? Promise.resolve();
  const next = prev
    .then(async () => {
      const dir = getAccountLogsDir(accountId);
      await fs.promises.mkdir(dir, { recursive: true });
      pruneOldFilesIfNeeded(accountId, dateStr);
      const filePath = path.join(dir, `${dateStr}.jsonl`);
      await fs.promises.appendFile(filePath, `${JSON.stringify(entry)}\n`, "utf-8");
    })
    .catch(() => {
      // Never let activity logging disrupt main app flow
    });

  writeChains.set(accountId, next);
}

export async function flushActivityLogs(accountId?: number): Promise<void> {
  if (accountId !== undefined) {
    await (writeChains.get(accountId) ?? Promise.resolve());
    return;
  }
  await Promise.allSettled(Array.from(writeChains.values()));
}

function listAccountLogDates(accountId: number): string[] {
  const dir = getAccountLogsDir(accountId);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
    .map((f) => f.slice(0, 10))
    .sort((a, b) => b.localeCompare(a));
}

function readEntriesFromFile(filePath: string): ActivityLogEntry[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf-8");
  const lines = raw.split(/\r?\n/);
  const items: ActivityLogEntry[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim();
    if (!line) continue;
    try {
      items.push(JSON.parse(line) as ActivityLogEntry);
    } catch {
      // skip malformed line
    }
  }
  return items;
}

export function queryActivityLogs(
  accountId: number,
  query: ActivityLogQuery = {}
): {
  logs: ActivityLogEntry[];
  total: number;
  availableDates: string[];
} {
  const accId = Math.max(1, Math.floor(accountId));
  const availableDates = listAccountLogDates(accId);
  const todayStr = getAccountDateString(accId);
  const dateFilter = query.date?.trim() || "today";

  let targetDates: string[];
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
    targetDates = availableDates.includes(dateFilter) ? [dateFilter] : [];
  } else if (dateFilter === "today") {
    targetDates = availableDates.includes(todayStr) ? [todayStr] : [];
  } else if (dateFilter === "7d") {
    const cutoff = Date.now() - 7 * 86_400_000;
    targetDates = availableDates.filter((d) => Date.parse(`${d}T23:59:59Z`) >= cutoff);
  } else if (dateFilter === "30d") {
    const cutoff = Date.now() - 30 * 86_400_000;
    targetDates = availableDates.filter((d) => Date.parse(`${d}T23:59:59Z`) >= cutoff);
  } else {
    targetDates = availableDates;
  }

  const actorFilter = query.actor && query.actor !== "all" ? query.actor : null;
  const categoryFilter = query.category && query.category !== "all" ? query.category : null;
  const searchLower = query.search?.trim().toLowerCase() ?? "";
  const limit = Math.min(5000, Math.max(1, Number(query.limit ?? 300) || 300));

  const dir = getAccountLogsDir(accId);
  const matched: ActivityLogEntry[] = [];

  for (const d of targetDates) {
    const entries = readEntriesFromFile(path.join(dir, `${d}.jsonl`));
    for (const entry of entries) {
      if (actorFilter && entry.actor !== actorFilter) continue;
      if (categoryFilter && entry.category !== categoryFilter) continue;
      if (searchLower) {
        const hay = `${entry.action} ${entry.summary} ${entry.target ?? ""} ${entry.detail ?? ""}`.toLowerCase();
        if (!hay.includes(searchLower)) continue;
      }
      matched.push(entry);
    }
  }

  return {
    logs: matched.slice(0, limit),
    total: matched.length,
    availableDates,
  };
}

export function exportActivityLogs(
  accountId: number,
  query: ActivityLogQuery,
  format: "csv" | "json" = "csv"
): { content: string; contentType: string; filename: string } {
  const { logs } = queryActivityLogs(accountId, { ...query, limit: 5000 });
  const dateTag = getAccountDateString(accountId);

  if (format === "json") {
    return {
      content: JSON.stringify(logs, null, 2),
      contentType: "application/json; charset=utf-8",
      filename: `minai-activity-logs-cs${accountId}-${dateTag}.json`,
    };
  }

  const header = ["Waktu (ISO)", "ID Akun", "Aktor", "Kategori", "Aksi", "Ringkasan", "Target", "Detail"];
  const rows = logs.map((item) =>
    [
      item.ts,
      item.accountId,
      item.actor,
      item.category,
      item.action,
      item.summary,
      item.target ?? "",
      item.detail ?? "",
    ]
      .map(escapeCsvCell)
      .join(",")
  );
  return {
    content: "\uFEFF" + [header.join(","), ...rows].join("\r\n"),
    contentType: "text/csv; charset=utf-8",
    filename: `minai-activity-logs-cs${accountId}-${dateTag}.csv`,
  };
}

export async function clearAccountActivityLogs(accountId: number): Promise<number> {
  await flushActivityLogs(accountId);
  const dir = getAccountLogsDir(accountId);
  if (!fs.existsSync(dir)) return 0;
  let removed = 0;
  for (const file of fs.readdirSync(dir)) {
    if (file.endsWith(".jsonl")) {
      fs.unlinkSync(path.join(dir, file));
      removed += 1;
    }
  }
  return removed;
}

export function deleteAccountActivityLogs(accountId: number): void {
  const dir = getAccountLogsDir(accountId);
  writeChains.delete(accountId);
  lastPruneDayByAccount.delete(accountId);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
