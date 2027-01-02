import fs from "node:fs";
import path from "node:path";
import type { Server as SocketIOServer } from "socket.io";
import { accountRepo, crmRepo, leadRepo, messageRepo, orderRepo, settingsRepo } from "../database/repositories.js";
import type { BroadcastPromoValidityMode } from "../database/repos/types.js";
import {
  formatAccountDateTimeLabel,
  getAccountBroadcastPromoProfiles,
  parseFlexibleDateTimeMs,
} from "../llm/catalogRules.js";
import { logActivity } from "../utils/activityLogger.js";
import { replaceCsPlaceholder, resolveAccountCsName } from "../utils/csName.js";
import { formatCustomerCallName } from "../utils/customerName.js";
import { logger } from "../utils/logger.js";
import { normalizeIndoPhone, renderCustomerGreetingTemplate } from "../database/repos/shared.js";
import { sendWhatsAppImage, sendWhatsAppText } from "./client.js";
import { getMediaDir } from "./media.js";

export type BroadcastJobStatus =
  | "idle"
  | "scheduled"
  | "running"
  | "paused"
  | "completed"
  | "stopped";
export type BroadcastReplyMode = "ai" | "admin";

const PERSIST_ACTIVE_KEY = "broadcast_active_job_json";
const PERSIST_SCHEDULED_KEY = "broadcast_scheduled_jobs_json";
const MAX_SCHEDULED_JOBS_PER_ACCOUNT = 50;
const MAX_TIMEOUT_CHUNK_MS = 6 * 60 * 60 * 1000;

export interface BroadcastRecipientInput {
  name?: string;
  phone: string;
}

export interface BroadcastQueueItem {
  id: string;
  name: string;
  phone: string;
  jid: string;
  leadId?: number;
  status: "pending" | "sending" | "sent" | "failed" | "skipped";
  error?: string;
  sentAt?: string;
}

export interface BroadcastLogEntry {
  id: string;
  time: string;
  type: "info" | "success" | "warn" | "error";
  text: string;
}

export interface BroadcastHistoryItem {
  id: string;
  title: string;
  messagePreview: string;
  replyMode: BroadcastReplyMode;
  status: "completed" | "stopped" | "cancelled";
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  scheduledAt?: string | null;
  startedAt: string;
  finishedAt: string;
  promoCatalogName?: string | null;
  promoExpiresAt?: string | null;
  promoDurationHours?: number | null;
}

export interface ScheduledBroadcastItem {
  id: string;
  accountId: number;
  title: string;
  messageTemplate: string;
  mediaUrl: string | null;
  mediaMime: string | null;
  mediaName: string | null;
  replyMode: BroadcastReplyMode;
  delayMinSec: number;
  delayMaxSec: number;
  batchSize: number;
  batchPauseSec: number;
  scheduledAt: string;
  createdAt: string;
  promoCatalogId?: string | null;
  promoCatalogName?: string | null;
  promoValidityMode?: BroadcastPromoValidityMode | null;
  promoExpiresAt?: string | null;
  promoDurationHours?: number | null;
  promoAiGuideline?: string | null;
  total: number;
  estimatedDurationMinSec: number;
  estimatedDurationMaxSec: number;
  estimatedFinishMinAt: string | null;
  estimatedFinishMaxAt: string | null;
  waitingForActive: boolean;
  queue: BroadcastQueueItem[];
}

export interface BroadcastJobSnapshot {
  jobId: string | null;
  accountId: number;
  title: string;
  messageTemplate: string;
  mediaUrl: string | null;
  replyMode: BroadcastReplyMode;
  delayMinSec: number;
  delayMaxSec: number;
  batchSize: number;
  batchPauseSec: number;
  promoCatalogId?: string | null;
  promoCatalogName?: string | null;
  promoValidityMode?: BroadcastPromoValidityMode | null;
  promoExpiresAt?: string | null;
  promoDurationHours?: number | null;
  promoAiGuideline?: string | null;
  status: BroadcastJobStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  estimatedDurationMinSec: number;
  estimatedDurationMaxSec: number;
  estimatedFinishMinAt: string | null;
  estimatedFinishMaxAt: string | null;
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  queue: BroadcastQueueItem[];
  logs: BroadcastLogEntry[];
  scheduledJobs: ScheduledBroadcastItem[];
  history: BroadcastHistoryItem[];
}

interface PersistedActiveState {
  jobId: string | null;
  accountId: number;
  title: string;
  messageTemplate: string;
  mediaUrl: string | null;
  mediaMime: string | null;
  mediaName: string | null;
  replyMode: BroadcastReplyMode;
  delayMinSec: number;
  delayMaxSec: number;
  batchSize: number;
  batchPauseSec: number;
  status: "running" | "paused";
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  promoCatalogId?: string | null;
  promoCatalogName?: string | null;
  promoValidityMode?: BroadcastPromoValidityMode | null;
  promoExpiresAt?: string | null;
  promoDurationHours?: number | null;
  promoAiGuideline?: string | null;
  queue: BroadcastQueueItem[];
  logs: BroadcastLogEntry[];
}

interface PersistedScheduledJob {
  id: string;
  accountId: number;
  title: string;
  messageTemplate: string;
  mediaUrl: string | null;
  mediaMime: string | null;
  mediaName: string | null;
  replyMode: BroadcastReplyMode;
  delayMinSec: number;
  delayMaxSec: number;
  batchSize: number;
  batchPauseSec: number;
  scheduledAt: string;
  createdAt: string;
  promoCatalogId?: string | null;
  promoCatalogName?: string | null;
  promoValidityMode?: BroadcastPromoValidityMode | null;
  promoExpiresAt?: string | null;
  promoDurationHours?: number | null;
  promoAiGuideline?: string | null;
  queue: BroadcastQueueItem[];
}

interface ActiveJobState {
  jobId: string | null;
  accountId: number;
  title: string;
  messageTemplate: string;
  mediaUrl: string | null;
  mediaMime: string | null;
  mediaName: string | null;
  imageBuffer: Buffer | null;
  replyMode: BroadcastReplyMode;
  delayMinSec: number;
  delayMaxSec: number;
  batchSize: number;
  batchPauseSec: number;
  promoCatalogId: string | null;
  promoCatalogName: string | null;
  promoValidityMode: BroadcastPromoValidityMode | null;
  promoExpiresAt: string | null;
  promoDurationHours: number | null;
  promoAiGuideline: string | null;
  status: "idle" | "running" | "paused" | "completed" | "stopped";
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  queue: BroadcastQueueItem[];
  logs: BroadcastLogEntry[];
  timer: NodeJS.Timeout | null;
}

interface AccountBroadcastContainer {
  accountId: number;
  active: ActiveJobState;
  scheduledJobs: PersistedScheduledJob[];
  scheduleTimer: NodeJS.Timeout | null;
  notifiedWaitingIds: Set<string>;
}

const containersByAccount = new Map<number, AccountBroadcastContainer>();
let ioInstance: SocketIOServer | null = null;

export function setBroadcastIo(io: SocketIOServer): void {
  ioInstance = io;
}

function getTimeLabel(): string {
  return new Date().toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function formatWibDateTimeLabel(ms: number): string {
  return new Date(ms).toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function computeBroadcastEstimate(input: {
  count: number;
  delayMinSec: number;
  delayMaxSec: number;
  batchSize: number;
  batchPauseSec: number;
  startTimeMs?: number | null;
}): {
  durationMinSec: number;
  durationMaxSec: number;
  finishMinAt: string | null;
  finishMaxAt: string | null;
} {
  const count = Math.max(0, Math.floor(Number(input.count) || 0));
  if (count <= 0) {
    return {
      durationMinSec: 0,
      durationMaxSec: 0,
      finishMinAt: null,
      finishMaxAt: null,
    };
  }
  const delayMinSec = Math.max(1, Number(input.delayMinSec) || 1);
  const delayMaxSec = Math.max(delayMinSec, Number(input.delayMaxSec) || delayMinSec);
  const batchSize = Math.max(0, Math.floor(Number(input.batchSize) || 0));
  const batchPauseSec = Math.max(0, Number(input.batchPauseSec) || 0);

  const interGaps = Math.max(0, count - 1);
  const batchRests =
    batchSize > 0 && batchPauseSec > 0 ? Math.floor(interGaps / batchSize) : 0;
  const batchRestTotalSec = batchRests * batchPauseSec;

  const durationMinSec = interGaps * delayMinSec + batchRestTotalSec;
  const durationMaxSec = interGaps * delayMaxSec + batchRestTotalSec;
  const baseMs =
    input.startTimeMs && Number.isFinite(input.startTimeMs) ? input.startTimeMs : Date.now();

  return {
    durationMinSec,
    durationMaxSec,
    finishMinAt: new Date(baseMs + durationMinSec * 1000).toISOString(),
    finishMaxAt: new Date(baseMs + durationMaxSec * 1000).toISOString(),
  };
}

function loadHistory(accountId: number): BroadcastHistoryItem[] {
  try {
    const raw = settingsRepo.get("broadcast_history_json", accountId);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BroadcastHistoryItem[]) : [];
  } catch {
    return [];
  }
}

function saveHistoryItem(accountId: number, item: BroadcastHistoryItem): void {
  const prev = loadHistory(accountId);
  const next = [item, ...prev].slice(0, 30);
  settingsRepo.set("broadcast_history_json", JSON.stringify(next), accountId);
}

function loadImageBufferFromUrl(mediaUrl: string | null): Buffer | null {
  if (!mediaUrl) return null;
  try {
    const fullPath = path.join(getMediaDir(), path.basename(mediaUrl));
    if (fs.existsSync(fullPath)) {
      return fs.readFileSync(fullPath);
    }
  } catch {
    // ignore missing/corrupt local media on hydration
  }
  return null;
}

function createBlankActiveJob(accountId: number): ActiveJobState {
  return {
    jobId: null,
    accountId,
    title: "",
    messageTemplate: "",
    mediaUrl: null,
    mediaMime: null,
    mediaName: null,
    imageBuffer: null,
    replyMode: "ai",
    delayMinSec: 10,
    delayMaxSec: 16,
    batchSize: 15,
    batchPauseSec: 45,
    promoCatalogId: null,
    promoCatalogName: null,
    promoValidityMode: null,
    promoExpiresAt: null,
    promoDurationHours: null,
    promoAiGuideline: null,
    status: "idle",
    scheduledAt: null,
    startedAt: null,
    finishedAt: null,
    queue: [],
    logs: [],
    timer: null,
  };
}

function sortScheduledJobs(list: PersistedScheduledJob[]): PersistedScheduledJob[] {
  return [...list].sort((a, b) => {
    const ta = Date.parse(a.scheduledAt) || 0;
    const tb = Date.parse(b.scheduledAt) || 0;
    return ta - tb || a.createdAt.localeCompare(b.createdAt);
  });
}

function persistActiveJob(active: ActiveJobState): void {
  try {
    if (active.status === "running" || active.status === "paused") {
      const payload: PersistedActiveState = {
        jobId: active.jobId,
        accountId: active.accountId,
        title: active.title,
        messageTemplate: active.messageTemplate,
        mediaUrl: active.mediaUrl,
        mediaMime: active.mediaMime,
        mediaName: active.mediaName,
        replyMode: active.replyMode,
        delayMinSec: active.delayMinSec,
        delayMaxSec: active.delayMaxSec,
        batchSize: active.batchSize,
        batchPauseSec: active.batchPauseSec,
        promoCatalogId: active.promoCatalogId,
        promoCatalogName: active.promoCatalogName,
        promoValidityMode: active.promoValidityMode,
        promoExpiresAt: active.promoExpiresAt,
        promoDurationHours: active.promoDurationHours,
        promoAiGuideline: active.promoAiGuideline,
        status: active.status,
        scheduledAt: active.scheduledAt,
        startedAt: active.startedAt,
        finishedAt: active.finishedAt,
        queue: active.queue,
        logs: active.logs,
      };
      settingsRepo.set(PERSIST_ACTIVE_KEY, JSON.stringify(payload), active.accountId);
    } else {
      settingsRepo.set(PERSIST_ACTIVE_KEY, "", active.accountId);
    }
  } catch (err) {
    logger.warn({ err, accountId: active.accountId }, "Failed to persist active broadcast job");
  }
}

function persistScheduledJobs(accountId: number, jobs: PersistedScheduledJob[]): void {
  try {
    settingsRepo.set(PERSIST_SCHEDULED_KEY, JSON.stringify(jobs), accountId);
  } catch (err) {
    logger.warn({ err, accountId }, "Failed to persist scheduled broadcast jobs");
  }
}

function hydrateContainerFromDb(accountId: number): AccountBroadcastContainer {
  const active = createBlankActiveJob(accountId);
  const scheduledJobs: PersistedScheduledJob[] = [];

  try {
    const rawSched = settingsRepo.get(PERSIST_SCHEDULED_KEY, accountId);
    if (rawSched) {
      const parsed = JSON.parse(rawSched) as unknown;
      if (Array.isArray(parsed)) {
        for (const row of parsed) {
          const item = row as Partial<PersistedScheduledJob>;
          if (!item?.id || !item?.scheduledAt || !Array.isArray(item.queue) || item.queue.length === 0) {
            continue;
          }
          scheduledJobs.push({
            id: String(item.id),
            accountId,
            title: String(item.title ?? "Broadcast Terjadwal"),
            messageTemplate: String(item.messageTemplate ?? ""),
            mediaUrl: item.mediaUrl ?? null,
            mediaMime: item.mediaMime ?? null,
            mediaName: item.mediaName ?? null,
            replyMode: item.replyMode === "admin" ? "admin" : "ai",
            delayMinSec: Math.max(1, Number(item.delayMinSec) || 10),
            delayMaxSec: Math.max(1, Number(item.delayMaxSec) || 16),
            batchSize: Math.max(0, Number(item.batchSize) ?? 15),
            batchPauseSec: Math.max(0, Number(item.batchPauseSec) ?? 45),
            scheduledAt: String(item.scheduledAt),
            createdAt: String(item.createdAt ?? new Date().toISOString()),
            promoCatalogId: item.promoCatalogId ?? null,
            promoCatalogName: item.promoCatalogName ?? null,
            promoValidityMode: item.promoValidityMode ?? null,
            promoExpiresAt: item.promoExpiresAt ?? null,
            promoDurationHours: item.promoDurationHours ?? null,
            promoAiGuideline: item.promoAiGuideline ?? null,
            queue: item.queue.map((q) => ({ ...q, status: q.status === "sending" ? "pending" : q.status })),
          });
        }
      }
    }
  } catch (err) {
    logger.warn({ err, accountId }, "Failed to hydrate scheduled broadcast jobs");
  }

  try {
    const rawActive = settingsRepo.get(PERSIST_ACTIVE_KEY, accountId);
    if (rawActive) {
      const parsed = JSON.parse(rawActive) as Omit<Partial<PersistedActiveState>, "status"> & {
        status?: string;
      };
      if (parsed && Array.isArray(parsed.queue) && parsed.queue.length > 0) {
        if (parsed.status === "scheduled" && parsed.scheduledAt) {
          // Migrate legacy single-slot scheduled job cleanly into scheduledJobs list
          scheduledJobs.push({
            id: parsed.jobId ?? `bc-${Date.now()}`,
            accountId,
            title: String(parsed.title ?? "Broadcast Terjadwal"),
            messageTemplate: String(parsed.messageTemplate ?? ""),
            mediaUrl: parsed.mediaUrl ?? null,
            mediaMime: parsed.mediaMime ?? null,
            mediaName: parsed.mediaName ?? null,
            replyMode: parsed.replyMode === "admin" ? "admin" : "ai",
            delayMinSec: Math.max(1, Number(parsed.delayMinSec) || 10),
            delayMaxSec: Math.max(1, Number(parsed.delayMaxSec) || 16),
            batchSize: Math.max(0, Number(parsed.batchSize) ?? 15),
            batchPauseSec: Math.max(0, Number(parsed.batchPauseSec) ?? 45),
            scheduledAt: String(parsed.scheduledAt),
            createdAt: new Date().toISOString(),
            promoCatalogId: parsed.promoCatalogId ?? null,
            promoCatalogName: parsed.promoCatalogName ?? null,
            promoValidityMode: parsed.promoValidityMode ?? null,
            promoExpiresAt: parsed.promoExpiresAt ?? null,
            promoDurationHours: parsed.promoDurationHours ?? null,
            promoAiGuideline: parsed.promoAiGuideline ?? null,
            queue: parsed.queue.map((q) => ({ ...q, status: "pending" })),
          });
          settingsRepo.set(PERSIST_ACTIVE_KEY, "", accountId);
          persistScheduledJobs(accountId, sortScheduledJobs(scheduledJobs));
        } else if (parsed.status === "running" || parsed.status === "paused") {
          active.jobId = parsed.jobId ?? `bc-${Date.now()}`;
          active.title = String(parsed.title ?? "Broadcast");
          active.messageTemplate = String(parsed.messageTemplate ?? "");
          active.mediaUrl = parsed.mediaUrl ?? null;
          active.mediaMime = parsed.mediaMime ?? null;
          active.mediaName = parsed.mediaName ?? null;
          active.imageBuffer = loadImageBufferFromUrl(parsed.mediaUrl ?? null);
          active.replyMode = parsed.replyMode === "admin" ? "admin" : "ai";
          active.delayMinSec = Math.max(1, Number(parsed.delayMinSec) || 10);
          active.delayMaxSec = Math.max(1, Number(parsed.delayMaxSec) || 16);
          active.batchSize = Math.max(0, Number(parsed.batchSize) ?? 15);
          active.batchPauseSec = Math.max(0, Number(parsed.batchPauseSec) ?? 45);
          active.promoCatalogId = parsed.promoCatalogId ?? null;
          active.promoCatalogName = parsed.promoCatalogName ?? null;
          active.promoValidityMode = parsed.promoValidityMode ?? null;
          active.promoExpiresAt = parsed.promoExpiresAt ?? null;
          active.promoDurationHours = parsed.promoDurationHours ?? null;
          active.promoAiGuideline = parsed.promoAiGuideline ?? null;
          active.status = parsed.status;
          active.scheduledAt = parsed.scheduledAt ?? null;
          active.startedAt = parsed.startedAt ?? null;
          active.finishedAt = parsed.finishedAt ?? null;
          active.queue = parsed.queue.map((q) => ({
            ...q,
            status: q.status === "sending" ? ("pending" as const) : q.status,
          }));
          active.logs = Array.isArray(parsed.logs) ? parsed.logs.slice(0, 100) : [];
        }
      }
    }
  } catch (err) {
    logger.warn({ err, accountId }, "Failed to hydrate active broadcast job");
  }

  const container: AccountBroadcastContainer = {
    accountId,
    active,
    scheduledJobs: sortScheduledJobs(scheduledJobs),
    scheduleTimer: null,
    notifiedWaitingIds: new Set(),
  };
  containersByAccount.set(accountId, container);
  return container;
}

function getOrInitContainer(accountId: number): AccountBroadcastContainer {
  let container = containersByAccount.get(accountId);
  if (!container) {
    container = hydrateContainerFromDb(accountId);
  }
  return container;
}

function pushLog(
  active: ActiveJobState,
  type: BroadcastLogEntry["type"],
  text: string
): void {
  active.logs.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    time: getTimeLabel(),
    type,
    text,
  });
  if (active.logs.length > 100) {
    active.logs.length = 100;
  }
}

function toScheduledItem(
  job: PersistedScheduledJob,
  hasBlockingActiveJob: boolean,
  nowMs: number
): ScheduledBroadcastItem {
  const schedMs = Date.parse(job.scheduledAt);
  const est = computeBroadcastEstimate({
    count: job.queue.length,
    delayMinSec: job.delayMinSec,
    delayMaxSec: job.delayMaxSec,
    batchSize: job.batchSize,
    batchPauseSec: job.batchPauseSec,
    startTimeMs: Number.isFinite(schedMs) ? Math.max(schedMs, nowMs) : nowMs,
  });
  return {
    id: job.id,
    accountId: job.accountId,
    title: job.title,
    messageTemplate: job.messageTemplate,
    mediaUrl: job.mediaUrl,
    mediaMime: job.mediaMime,
    mediaName: job.mediaName,
    replyMode: job.replyMode,
    delayMinSec: job.delayMinSec,
    delayMaxSec: job.delayMaxSec,
    batchSize: job.batchSize,
    batchPauseSec: job.batchPauseSec,
    scheduledAt: job.scheduledAt,
    createdAt: job.createdAt,
    promoCatalogId: job.promoCatalogId ?? null,
    promoCatalogName: job.promoCatalogName ?? null,
    promoValidityMode: job.promoValidityMode ?? null,
    promoExpiresAt: job.promoExpiresAt ?? null,
    promoDurationHours: job.promoDurationHours ?? null,
    promoAiGuideline: job.promoAiGuideline ?? null,
    total: job.queue.length,
    estimatedDurationMinSec: est.durationMinSec,
    estimatedDurationMaxSec: est.durationMaxSec,
    estimatedFinishMinAt: est.finishMinAt,
    estimatedFinishMaxAt: est.finishMaxAt,
    waitingForActive: hasBlockingActiveJob && Number.isFinite(schedMs) && schedMs <= nowMs,
    queue: job.queue,
  };
}

function buildSnapshot(container: AccountBroadcastContainer): BroadcastJobSnapshot {
  const active = container.active;
  const nowMs = Date.now();
  const hasBlockingActiveJob = active.status === "running" || active.status === "paused";
  const scheduledItems = container.scheduledJobs.map((j) =>
    toScheduledItem(j, hasBlockingActiveJob, nowMs)
  );

  // If no running/paused/completed/stopped active job, surface the earliest scheduled job
  // on top-level snapshot fields for backward compatibility and quick overview.
  if (active.status === "idle" && scheduledItems.length > 0) {
    const next = scheduledItems[0];
    return {
      jobId: next.id,
      accountId: container.accountId,
      title: next.title,
      messageTemplate: next.messageTemplate,
      mediaUrl: next.mediaUrl,
      replyMode: next.replyMode,
      delayMinSec: next.delayMinSec,
      delayMaxSec: next.delayMaxSec,
      batchSize: next.batchSize,
      batchPauseSec: next.batchPauseSec,
      promoCatalogId: next.promoCatalogId ?? null,
      promoCatalogName: next.promoCatalogName ?? null,
      promoValidityMode: next.promoValidityMode ?? null,
      promoExpiresAt: next.promoExpiresAt ?? null,
      promoDurationHours: next.promoDurationHours ?? null,
      promoAiGuideline: next.promoAiGuideline ?? null,
      status: "scheduled",
      scheduledAt: next.scheduledAt,
      startedAt: null,
      finishedAt: null,
      estimatedDurationMinSec: next.estimatedDurationMinSec,
      estimatedDurationMaxSec: next.estimatedDurationMaxSec,
      estimatedFinishMinAt: next.estimatedFinishMinAt,
      estimatedFinishMaxAt: next.estimatedFinishMaxAt,
      total: next.total,
      sent: 0,
      failed: 0,
      skipped: 0,
      queue: next.queue,
      logs: active.logs,
      scheduledJobs: scheduledItems,
      history: loadHistory(container.accountId),
    };
  }

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let pending = 0;
  for (const q of active.queue) {
    if (q.status === "sent") sent++;
    else if (q.status === "failed") failed++;
    else if (q.status === "skipped") skipped++;
    else if (q.status === "pending") pending++;
  }

  let est = {
    durationMinSec: 0,
    durationMaxSec: 0,
    finishMinAt: active.finishedAt,
    finishMaxAt: active.finishedAt,
  };
  if (hasBlockingActiveJob) {
    est = computeBroadcastEstimate({
      count: pending,
      delayMinSec: active.delayMinSec,
      delayMaxSec: active.delayMaxSec,
      batchSize: active.batchSize,
      batchPauseSec: active.batchPauseSec,
      startTimeMs: nowMs,
    });
  }

  return {
    jobId: active.jobId,
    accountId: container.accountId,
    title: active.title,
    messageTemplate: active.messageTemplate,
    mediaUrl: active.mediaUrl,
    replyMode: active.replyMode,
    delayMinSec: active.delayMinSec,
    delayMaxSec: active.delayMaxSec,
    batchSize: active.batchSize,
    batchPauseSec: active.batchPauseSec,
    promoCatalogId: active.promoCatalogId,
    promoCatalogName: active.promoCatalogName,
    promoValidityMode: active.promoValidityMode,
    promoExpiresAt: active.promoExpiresAt,
    promoDurationHours: active.promoDurationHours,
    promoAiGuideline: active.promoAiGuideline,
    status: active.status,
    scheduledAt: active.scheduledAt,
    startedAt: active.startedAt,
    finishedAt: active.finishedAt,
    estimatedDurationMinSec: est.durationMinSec,
    estimatedDurationMaxSec: est.durationMaxSec,
    estimatedFinishMinAt: est.finishMinAt,
    estimatedFinishMaxAt: est.finishMaxAt,
    total: active.queue.length,
    sent,
    failed,
    skipped,
    queue: active.queue,
    logs: active.logs,
    scheduledJobs: scheduledItems,
    history: loadHistory(container.accountId),
  };
}

function emitToAccount(_accountId: number, event: string, payload: unknown): void {
  if (!ioInstance) return;
  if (typeof ioInstance.emit === "function") {
    ioInstance.emit(event, payload);
  }
}

function emitProgress(container: AccountBroadcastContainer): void {
  emitToAccount(container.accountId, "broadcast:progress", buildSnapshot(container));
}

function isMeaningfulBroadcastName(raw: string | null | undefined, phone: string): boolean {
  const clean = String(raw ?? "").trim();
  if (!clean) return false;
  if (/^\+?\d[\d\s-]{5,}$/.test(clean)) return false;
  if (clean.replace(/\D/g, "") === phone.replace(/\D/g, "") && phone.length >= 6) return false;
  if (/^(customer|pelanggan|kak|kakak)$/i.test(clean)) return false;
  return true;
}

export function resolveBroadcastGreetingName(
  accountId: number,
  lead: { id: number; phone: string; custom_name?: string | null; push_name?: string | null } | undefined,
  manualFallbackName?: string
): string {
  const allowWaProfileName = settingsRepo.get("ai_greet_with_wa_name", accountId) === "true";
  const nameCallMode =
    settingsRepo.get("ai_name_call_mode", accountId) === "first" ? "first" : "full";
  const phone = lead?.phone ?? "";
  const latestOrder = lead ? orderRepo.findLatestForLead(lead.id, lead.phone, accountId) : undefined;
  const crmContact = lead ? crmRepo.findByPhone(lead.phone, accountId) : undefined;
  const crmName = crmContact?.name?.trim() || "";
  const isCrmFromPushOrPhone =
    !crmName ||
    crmName === phone ||
    (lead?.push_name?.trim() ? crmName === lead.push_name.trim() : false);

  const candidates = [
    lead?.custom_name?.trim(),
    latestOrder?.customer_name?.trim(),
    !isCrmFromPushOrPhone ? crmName : "",
    ...(allowWaProfileName ? [lead?.push_name?.trim(), manualFallbackName?.trim()] : []),
  ];
  const rawName = candidates.find((c) => isMeaningfulBroadcastName(c, phone))?.trim() ?? "";
  return rawName ? formatCustomerCallName(rawName, nameCallMode) : "";
}

function personalizeMessage(
  template: string,
  confirmedGreetingName: string,
  csName: string,
  promoUntilLabel?: string
): string {
  const withPromo = promoUntilLabel
    ? template.replace(/\{\{\s*promo_sampai\s*\}\}|\{\s*promo_sampai\s*\}/gi, promoUntilLabel)
    : template;
  return renderCustomerGreetingTemplate(withPromo, confirmedGreetingName, csName);
}

function scheduleNextTick(accountId: number, delayMs: number): void {
  const container = getOrInitContainer(accountId);
  const active = container.active;
  if (active.timer) {
    clearTimeout(active.timer);
    active.timer = null;
  }
  if (active.status !== "running") return;

  active.timer = setTimeout(() => {
    void processNextItem(accountId);
  }, delayMs);
}

function promoteScheduledToActive(
  container: AccountBroadcastContainer,
  jobIndex: number,
  reasonLog: string
): void {
  const [target] = container.scheduledJobs.splice(jobIndex, 1);
  if (!target) return;
  container.notifiedWaitingIds.delete(target.id);
  persistScheduledJobs(container.accountId, container.scheduledJobs);

  const prevLogs = container.active.logs.slice(0, 30);
  if (container.active.timer) {
    clearTimeout(container.active.timer);
    container.active.timer = null;
  }

  container.active = {
    jobId: target.id,
    accountId: container.accountId,
    title: target.title,
    messageTemplate: target.messageTemplate,
    mediaUrl: target.mediaUrl,
    mediaMime: target.mediaMime,
    mediaName: target.mediaName,
    imageBuffer: loadImageBufferFromUrl(target.mediaUrl),
    replyMode: target.replyMode,
    delayMinSec: target.delayMinSec,
    delayMaxSec: target.delayMaxSec,
    batchSize: target.batchSize,
    batchPauseSec: target.batchPauseSec,
    promoCatalogId: target.promoCatalogId ?? null,
    promoCatalogName: target.promoCatalogName ?? null,
    promoValidityMode: target.promoValidityMode ?? null,
    promoExpiresAt: target.promoExpiresAt ?? null,
    promoDurationHours: target.promoDurationHours ?? null,
    promoAiGuideline: target.promoAiGuideline ?? null,
    status: "running",
    scheduledAt: target.scheduledAt,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    queue: target.queue.map((q) => ({ ...q, status: "pending" })),
    logs: prevLogs,
    timer: null,
  };
  pushLog(container.active, "info", reasonLog);
  persistActiveJob(container.active);
  emitProgress(container);
  armNextScheduleTimer(container.accountId);
  scheduleNextTick(container.accountId, 300);
}

function armNextScheduleTimer(accountId: number): void {
  const container = getOrInitContainer(accountId);
  if (container.scheduleTimer) {
    clearTimeout(container.scheduleTimer);
    container.scheduleTimer = null;
  }
  if (container.scheduledJobs.length === 0) return;

  container.scheduledJobs = sortScheduledJobs(container.scheduledJobs);
  const next = container.scheduledJobs[0];
  const targetMs = Date.parse(next.scheduledAt);
  if (!Number.isFinite(targetMs)) return;

  const remainingMs = targetMs - Date.now();
  if (remainingMs <= 0) {
    if (container.active.status === "running" || container.active.status === "paused") {
      if (!container.notifiedWaitingIds.has(next.id)) {
        container.notifiedWaitingIds.add(next.id);
        pushLog(
          container.active,
          "info",
          `Jadwal "${next.title}" sudah tiba & masuk antrean tunggu setelah broadcast aktif selesai.`
        );
        emitProgress(container);
      }
      return;
    }
    promoteScheduledToActive(
      container,
      0,
      `Jadwal tiba — memulai "${next.title}" untuk ${next.queue.length} penerima.`
    );
    return;
  }

  const chunkMs = Math.min(Math.max(200, remainingMs), MAX_TIMEOUT_CHUNK_MS);
  container.scheduleTimer = setTimeout(() => {
    armNextScheduleTimer(accountId);
  }, chunkMs);
  container.scheduleTimer.unref?.();
}

function finalizeJob(
  container: AccountBroadcastContainer,
  finalStatus: "completed" | "stopped",
  customLog?: string,
  historyStatus?: "completed" | "stopped" | "cancelled"
): void {
  const active = container.active;
  if (active.timer) {
    clearTimeout(active.timer);
    active.timer = null;
  }
  active.status = finalStatus;
  active.finishedAt = new Date().toISOString();

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const q of active.queue) {
    if (q.status === "sent") sent++;
    else if (q.status === "failed") failed++;
    else if (q.status === "skipped") skipped++;
  }

  saveHistoryItem(container.accountId, {
    id: active.jobId || `bc-${Date.now()}`,
    title: active.title || "Broadcast",
    messagePreview: active.messageTemplate.slice(0, 120),
    replyMode: active.replyMode,
    status: historyStatus ?? finalStatus,
    total: active.queue.length,
    sent,
    failed,
    skipped,
    scheduledAt: active.scheduledAt,
    startedAt: active.startedAt || active.finishedAt,
    finishedAt: active.finishedAt,
    promoCatalogName: active.promoCatalogName,
    promoExpiresAt: active.promoExpiresAt,
    promoDurationHours: active.promoDurationHours,
  });
  pushLog(
    active,
    finalStatus === "completed" ? "success" : "warn",
    customLog ||
      (finalStatus === "completed"
        ? `Broadcast selesai (${sent}/${active.queue.length} terkirim, ${failed} gagal).`
        : `Broadcast dihentikan (${sent}/${active.queue.length} terkirim).`)
  );
  persistActiveJob(active);
  emitProgress(container);

  if (finalStatus === "completed" && container.scheduledJobs.length > 0) {
    const next = container.scheduledJobs[0];
    const nextMs = Date.parse(next.scheduledAt);
    if (Number.isFinite(nextMs) && nextMs <= Date.now()) {
      const t = setTimeout(() => {
        const latest = containersByAccount.get(container.accountId);
        if (!latest || latest.active.status === "running" || latest.active.status === "paused") {
          return;
        }
        const firstDue = latest.scheduledJobs[0];
        if (firstDue && Date.parse(firstDue.scheduledAt) <= Date.now()) {
          promoteScheduledToActive(
            latest,
            0,
            `Broadcast sebelumnya selesai — otomatis memulai jadwal antrean "${firstDue.title}" (${firstDue.queue.length} penerima).`
          );
        }
      }, 600);
      t.unref?.();
    } else {
      armNextScheduleTimer(container.accountId);
    }
  }
}

async function processNextItem(accountId: number): Promise<void> {
  const container = getOrInitContainer(accountId);
  const active = container.active;
  if (active.status !== "running") return;

  const nextItem = active.queue.find((q) => q.status === "pending");
  if (!nextItem) {
    finalizeJob(container, "completed");
    return;
  }

  nextItem.status = "sending";
  emitProgress(container);

  try {
    let lead = leadRepo.findByPhone(nextItem.phone, accountId);
    if (!lead) {
      lead = leadRepo.upsertFromIncoming({
        accountId,
        jid: nextItem.jid,
        phone: nextItem.phone,
        pushName: nextItem.name || null,
        status: "HISTORY_CHAT",
        markUnread: false,
      });
    }
    nextItem.leadId = lead.id;

    if (lead.status === "WHITELIST" || leadRepo.hasWhitelistedPhone(accountId, nextItem.phone)) {
      nextItem.status = "skipped";
      nextItem.error = "Status WHITELIST dilewati";
      pushLog(active, "warn", `Dilewati (${nextItem.phone}): kontak berstatus WHITELIST.`);
    } else {
      const targetJid = lead.jid || nextItem.jid;
      const csName = resolveAccountCsName(accountId);
      const greetingName = resolveBroadcastGreetingName(accountId, lead, nextItem.name);
      const hasPromoProfile = Boolean(active.promoCatalogId && active.promoCatalogId !== "__none__");
      let computedExpiresAt: string | null = null;
      if (hasPromoProfile) {
        if (active.promoValidityMode === "until_datetime" && active.promoExpiresAt) {
          computedExpiresAt = active.promoExpiresAt;
        } else if (
          active.promoValidityMode === "duration_hours" &&
          active.promoDurationHours &&
          active.promoDurationHours > 0
        ) {
          computedExpiresAt = new Date(Date.now() + active.promoDurationHours * 3_600_000).toISOString();
        }
      }
      const tzOffsetHours = settingsRepo.getTimezoneOffsetHours(accountId);
      const promoUntilMs = computedExpiresAt ? Date.parse(computedExpiresAt) : NaN;
      const promoUntilLabel = Number.isFinite(promoUntilMs)
        ? formatAccountDateTimeLabel(promoUntilMs, tzOffsetHours)
        : "selama masa promo aktif";
      const text = personalizeMessage(
        active.messageTemplate,
        greetingName,
        csName,
        promoUntilLabel
      );
      const hasImage = Boolean(active.imageBuffer && active.imageBuffer.length > 0);
      const waMessageId = hasImage
        ? await sendWhatsAppImage(targetJid, active.imageBuffer!, text, accountId, undefined, {
            channel: "broadcast",
            leadId: lead.id,
          })
        : await sendWhatsAppText(targetJid, text, true, accountId, undefined, {
            channel: "broadcast",
            leadId: lead.id,
          });

      const savedMsg = messageRepo.create({
        accountId,
        leadId: lead.id,
        waMessageId,
        senderType: "bot",
        messageType: hasImage ? "image" : "text",
        content: text,
        mediaUrl: hasImage ? active.mediaUrl : null,
        mediaMime: hasImage ? active.mediaMime : null,
        mediaName: hasImage ? active.mediaName : null,
        automationChannel: "broadcast",
      });

      let updatedLead: ReturnType<typeof leadRepo.findById>;
      if (!hasPromoProfile) {
        updatedLead = leadRepo.setBroadcastState(lead.id, true, active.replyMode, false) ?? lead;
      } else {
        updatedLead =
          leadRepo.setBroadcastState(lead.id, true, active.replyMode, true, {
            catalogId: active.promoCatalogId!,
            expiresAt: computedExpiresAt,
            aiGuideline: active.promoAiGuideline ?? null,
          }) ?? lead;
      }

      emitToAccount(accountId, "chat:message", {
        accountId,
        leadId: lead.id,
        message: savedMsg,
      });
      emitToAccount(accountId, "lead:updated", {
        accountId,
        lead: updatedLead,
      });

      nextItem.status = "sent";
      nextItem.sentAt = new Date().toISOString();
      pushLog(active, "success", `Terkirim ke ${nextItem.name || nextItem.phone} (+${nextItem.phone}).`);
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "broadcast_send",
        summary: `Broadcast terkirim ke ${nextItem.name || nextItem.phone}`,
        target: nextItem.phone,
        detail: `title=${active.title}; replyMode=${active.replyMode}`,
      });
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    nextItem.status = "failed";
    nextItem.error = errMsg;
    pushLog(active, "error", `Gagal kirim ke ${nextItem.phone}: ${errMsg}`);
    logger.warn({ accountId, phone: nextItem.phone, err: errMsg }, "Broadcast item failed");
  }

  persistActiveJob(active);
  emitProgress(container);

  if (active.status !== "running") return;
  const hasMore = active.queue.some((q) => q.status === "pending");
  if (!hasMore) {
    finalizeJob(container, "completed");
    return;
  }

  const minMs = Math.max(1, active.delayMinSec) * 1000;
  const maxMs = Math.max(active.delayMinSec, active.delayMaxSec) * 1000;
  let jitterDelay = Math.floor(minMs + Math.random() * (maxMs - minMs + 1));

  const sentCount = active.queue.filter((q) => q.status === "sent").length;
  if (
    active.batchSize > 0 &&
    active.batchPauseSec > 0 &&
    sentCount > 0 &&
    sentCount % active.batchSize === 0
  ) {
    jitterDelay += active.batchPauseSec * 1000;
    pushLog(
      active,
      "info",
      `Istirahat batch ${active.batchPauseSec} detik setelah ${sentCount} pesan terkirim (anti-ban).`
    );
    emitProgress(container);
  }

  scheduleNextTick(accountId, jitterDelay);
}

export const broadcastManager = {
  getStatus(accountId: number): BroadcastJobSnapshot {
    return buildSnapshot(getOrInitContainer(accountId));
  },

  resetMemoryForTest(accountId?: number): void {
    if (accountId !== undefined) {
      const existing = containersByAccount.get(accountId);
      if (existing?.active.timer) clearTimeout(existing.active.timer);
      if (existing?.scheduleTimer) clearTimeout(existing.scheduleTimer);
      containersByAccount.delete(accountId);
      return;
    }
    for (const c of containersByAccount.values()) {
      if (c.active.timer) clearTimeout(c.active.timer);
      if (c.scheduleTimer) clearTimeout(c.scheduleTimer);
    }
    containersByAccount.clear();
  },

  start(input: {
    accountId: number;
    title: string;
    message: string;
    mediaUrl?: string | null;
    mediaMime?: string | null;
    mediaName?: string | null;
    imageBuffer?: Buffer | null;
    replyMode?: BroadcastReplyMode;
    delayMinSec?: number;
    delayMaxSec?: number;
    batchSize?: number;
    batchPauseSec?: number;
    scheduledAt?: string | null;
    promoCatalogId?: string | null;
    promoValidityMode?: BroadcastPromoValidityMode | null;
    promoExpiresAt?: string | null;
    promoDurationHours?: number | null;
    promoAiGuideline?: string | null;
    recipients: BroadcastRecipientInput[];
  }): BroadcastJobSnapshot {
    const container = getOrInitContainer(input.accountId);
    const active = container.active;

    const tzOffsetHours = settingsRepo.getTimezoneOffsetHours(input.accountId);
    const promoProfiles = getAccountBroadcastPromoProfiles(input.accountId);
    const rawPromoId =
      typeof input.promoCatalogId === "string" ? input.promoCatalogId.trim() : "";

    let promoCatalogId: string | null = null;
    let promoCatalogName: string | null = null;
    let promoValidityMode: BroadcastPromoValidityMode | null = null;
    let promoExpiresAt: string | null = null;
    let promoDurationHours: number | null = null;
    let promoAiGuideline: string | null = null;

    if (rawPromoId === "__none__") {
      promoCatalogId = "__none__";
    } else if (rawPromoId) {
      const matchedProfile =
        rawPromoId === "__legacy__"
          ? promoProfiles.find((p) => p.enabled) ?? promoProfiles[0]
          : promoProfiles.find((p) => p.id === rawPromoId);
      if (!matchedProfile) {
        throw new Error("Profil Katalog Promo yang dipilih tidak ditemukan.");
      }
      if (!matchedProfile.enabled) {
        throw new Error(`Katalog Promo "${matchedProfile.name}" sedang nonaktif.`);
      }
      promoCatalogId = matchedProfile.id;
      promoCatalogName = matchedProfile.name;
      const mode: BroadcastPromoValidityMode =
        input.promoValidityMode === "until_datetime" ||
        input.promoValidityMode === "duration_hours" ||
        input.promoValidityMode === "always"
          ? input.promoValidityMode
          : matchedProfile.validityMode;
      promoValidityMode = mode;

      if (mode === "until_datetime") {
        const rawUntil =
          (typeof input.promoExpiresAt === "string" ? input.promoExpiresAt.trim() : "") ||
          matchedProfile.defaultUntilAt ||
          "";
        const parsedUntilMs = parseFlexibleDateTimeMs(rawUntil, tzOffsetHours);
        if (parsedUntilMs === null) {
          throw new Error("Tanggal & jam berakhir promo broadcast belum valid.");
        }
        promoExpiresAt = new Date(parsedUntilMs).toISOString();
      } else if (mode === "duration_hours") {
        const rawDur =
          input.promoDurationHours !== undefined && input.promoDurationHours !== null
            ? Number(input.promoDurationHours)
            : Number(matchedProfile.defaultDurationHours ?? 0);
        if (!Number.isFinite(rawDur) || rawDur < 1 || rawDur > 720) {
          throw new Error("Durasi berlaku promo (jam setelah terkirim) wajib antara 1–720 jam.");
        }
        promoDurationHours = Math.floor(rawDur);
      }

      const customGuideline =
        typeof input.promoAiGuideline === "string" ? input.promoAiGuideline.trim() : "";
      promoAiGuideline = customGuideline || matchedProfile.aiGuideline?.trim() || null;
    }

    let scheduledIso: string | null = null;
    let isFutureSchedule = false;
    if (typeof input.scheduledAt === "string" && input.scheduledAt.trim()) {
      const schedMs = Date.parse(input.scheduledAt.trim());
      if (!Number.isFinite(schedMs)) {
        throw new Error("Format waktu jadwal mulai broadcast tidak valid.");
      }
      if (schedMs < Date.now() - 60_000) {
        throw new Error("Waktu jadwal mulai broadcast tidak boleh di masa lalu.");
      }
      if (schedMs > Date.now() + 1000) {
        isFutureSchedule = true;
        scheduledIso = new Date(schedMs).toISOString();
      }
    }

    if (!isFutureSchedule && (active.status === "running" || active.status === "paused")) {
      throw new Error(
        "Masih ada campaign broadcast yang sedang berjalan atau dijeda. Pilih 'Jadwalkan Mulai' untuk mengantrekan jadwal baru."
      );
    }

    const seen = new Set<string>();
    const queue: BroadcastQueueItem[] = [];
    for (const r of input.recipients) {
      const normalized = normalizeIndoPhone(r.phone);
      if (!normalized || normalized.length < 8 || seen.has(normalized)) continue;
      seen.add(normalized);
      queue.push({
        id: `${normalized}-${queue.length + 1}`,
        name: (r.name || "").trim(),
        phone: normalized,
        jid: `${normalized}@s.whatsapp.net`,
        status: "pending",
      });
    }

    if (queue.length === 0) {
      throw new Error("Tidak ada nomor penerima yang valid untuk dibroadcast.");
    }

    const safeTitle =
      input.title.trim() || `Broadcast ${new Date().toLocaleDateString("id-ID")}`;
    const rawDelayMin = Number(input.delayMinSec);
    const rawDelayMax = Number(input.delayMaxSec);
    const delayMinSec = Math.max(1, Math.min(120, Number.isFinite(rawDelayMin) && rawDelayMin > 0 ? rawDelayMin : 10));
    const delayMaxSec = Math.max(
      delayMinSec,
      Math.min(180, Number.isFinite(rawDelayMax) && rawDelayMax > 0 ? rawDelayMax : 16)
    );
    const rawBatchSize =
      input.batchSize === undefined || input.batchSize === null ? 15 : Number(input.batchSize);
    const rawBatchPause =
      input.batchPauseSec === undefined || input.batchPauseSec === null
        ? 45
        : Number(input.batchPauseSec);
    const batchSize = Math.max(0, Math.min(100, Number.isFinite(rawBatchSize) ? rawBatchSize : 15));
    const batchPauseSec = Math.max(
      0,
      Math.min(300, Number.isFinite(rawBatchPause) ? rawBatchPause : 45)
    );
    const replyMode: BroadcastReplyMode = input.replyMode === "admin" ? "admin" : "ai";

    if (isFutureSchedule && scheduledIso) {
      if (container.scheduledJobs.length >= MAX_SCHEDULED_JOBS_PER_ACCOUNT) {
        throw new Error(
          `Maksimal ${MAX_SCHEDULED_JOBS_PER_ACCOUNT} jadwal broadcast aktif per akun.`
        );
      }
      const newSched: PersistedScheduledJob = {
        id: `bc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        accountId: input.accountId,
        title: safeTitle,
        messageTemplate: input.message.trim(),
        mediaUrl: input.mediaUrl ?? null,
        mediaMime: input.mediaMime ?? null,
        mediaName: input.mediaName ?? null,
        replyMode,
        delayMinSec,
        delayMaxSec,
        batchSize,
        batchPauseSec,
        scheduledAt: scheduledIso,
        createdAt: new Date().toISOString(),
        promoCatalogId,
        promoCatalogName,
        promoValidityMode,
        promoExpiresAt,
        promoDurationHours,
        promoAiGuideline,
        queue,
      };
      container.scheduledJobs = sortScheduledJobs([...container.scheduledJobs, newSched]);
      persistScheduledJobs(input.accountId, container.scheduledJobs);
      pushLog(
        active,
        "info",
        `Menjadwalkan "${safeTitle}" untuk ${queue.length} penerima pada ${formatWibDateTimeLabel(Date.parse(scheduledIso))} WIB (total antrean jadwal: ${container.scheduledJobs.length}).`
      );
      emitProgress(container);
      armNextScheduleTimer(input.accountId);
      return buildSnapshot(container);
    }

    active.jobId = `bc-${Date.now()}`;
    active.title = safeTitle;
    active.messageTemplate = input.message.trim();
    active.mediaUrl = input.mediaUrl ?? null;
    active.mediaMime = input.mediaMime ?? null;
    active.mediaName = input.mediaName ?? null;
    active.imageBuffer = input.imageBuffer ?? null;
    active.replyMode = replyMode;
    active.delayMinSec = delayMinSec;
    active.delayMaxSec = delayMaxSec;
    active.batchSize = batchSize;
    active.batchPauseSec = batchPauseSec;
    active.scheduledAt = null;
    active.finishedAt = null;
    active.promoCatalogId = promoCatalogId;
    active.promoCatalogName = promoCatalogName;
    active.promoValidityMode = promoValidityMode;
    active.promoExpiresAt = promoExpiresAt;
    active.promoDurationHours = promoDurationHours;
    active.promoAiGuideline = promoAiGuideline;
    active.queue = queue;
    active.logs = [];
    active.status = "running";
    active.startedAt = new Date().toISOString();

    pushLog(
      active,
      "info",
      `Memulai "${active.title}" untuk ${queue.length} penerima (mode balasan: ${active.replyMode === "admin" ? "Ke Admin" : "Dijawab AI"}).`
    );
    persistActiveJob(active);
    emitProgress(container);
    scheduleNextTick(input.accountId, 300);
    return buildSnapshot(container);
  },

  startNow(accountId: number, scheduleId?: string): BroadcastJobSnapshot {
    const container = getOrInitContainer(accountId);
    if (container.active.status === "running" || container.active.status === "paused") {
      throw new Error(
        "Masih ada broadcast yang sedang berjalan atau dijeda. Hentikan/selesaikan dulu sebelum memulai jadwal lain."
      );
    }
    const idx = scheduleId
      ? container.scheduledJobs.findIndex((j) => j.id === scheduleId)
      : container.scheduledJobs.length > 0
        ? 0
        : -1;
    if (idx < 0) {
      throw new Error("Jadwal broadcast yang dipilih tidak ditemukan.");
    }
    const target = container.scheduledJobs[idx];
    promoteScheduledToActive(
      container,
      idx,
      `Memulai jadwal "${target.title}" lebih awal secara manual oleh admin.`
    );
    return buildSnapshot(container);
  },

  rescheduleJob(accountId: number, scheduleId: string, scheduledAt: string): BroadcastJobSnapshot {
    const container = getOrInitContainer(accountId);
    const target = container.scheduledJobs.find((j) => j.id === scheduleId);
    if (!target) {
      throw new Error("Jadwal broadcast tidak ditemukan.");
    }
    const nextMs = Date.parse(String(scheduledAt ?? "").trim());
    if (!Number.isFinite(nextMs)) {
      throw new Error("Format waktu jadwal baru tidak valid.");
    }
    if (nextMs < Date.now() + 1000) {
      throw new Error("Waktu jadwal baru harus di masa mendatang.");
    }
    target.scheduledAt = new Date(nextMs).toISOString();
    container.notifiedWaitingIds.delete(target.id);
    container.scheduledJobs = sortScheduledJobs(container.scheduledJobs);
    persistScheduledJobs(accountId, container.scheduledJobs);
    pushLog(
      container.active,
      "info",
      `Jadwal "${target.title}" diubah ke ${formatWibDateTimeLabel(nextMs)} WIB.`
    );
    armNextScheduleTimer(accountId);
    emitProgress(container);
    return buildSnapshot(container);
  },

  cancelScheduled(accountId: number, scheduleId: string): BroadcastJobSnapshot {
    const container = getOrInitContainer(accountId);
    const idx = container.scheduledJobs.findIndex((j) => j.id === scheduleId);
    if (idx < 0) {
      throw new Error("Jadwal broadcast tidak ditemukan.");
    }
    const [removed] = container.scheduledJobs.splice(idx, 1);
    container.notifiedWaitingIds.delete(removed.id);
    persistScheduledJobs(accountId, container.scheduledJobs);

    const nowIso = new Date().toISOString();
    saveHistoryItem(accountId, {
      id: removed.id,
      title: removed.title,
      messagePreview: removed.messageTemplate.slice(0, 120),
      replyMode: removed.replyMode,
      status: "cancelled",
      total: removed.queue.length,
      sent: 0,
      failed: 0,
      skipped: 0,
      scheduledAt: removed.scheduledAt,
      startedAt: nowIso,
      finishedAt: nowIso,
    });
    pushLog(container.active, "warn", `Jadwal "${removed.title}" dibatalkan oleh admin.`);
    armNextScheduleTimer(accountId);
    emitProgress(container);
    return buildSnapshot(container);
  },

  pause(accountId: number): BroadcastJobSnapshot {
    const container = getOrInitContainer(accountId);
    const active = container.active;
    if (active.status !== "running") {
      throw new Error("Broadcast tidak sedang berjalan.");
    }
    if (active.timer) {
      clearTimeout(active.timer);
      active.timer = null;
    }
    active.status = "paused";
    pushLog(active, "warn", "Broadcast dijeda sementara oleh admin.");
    persistActiveJob(active);
    emitProgress(container);
    return buildSnapshot(container);
  },

  resume(accountId: number): BroadcastJobSnapshot {
    const container = getOrInitContainer(accountId);
    const active = container.active;
    if (active.status !== "paused") {
      throw new Error("Broadcast tidak sedang dalam status jeda.");
    }
    active.status = "running";
    pushLog(active, "info", "Broadcast dilanjutkan kembali.");
    persistActiveJob(active);
    emitProgress(container);
    scheduleNextTick(accountId, 250);
    return buildSnapshot(container);
  },

  stop(accountId: number): BroadcastJobSnapshot {
    const container = getOrInitContainer(accountId);
    const active = container.active;
    if (active.status === "running" || active.status === "paused") {
      finalizeJob(container, "stopped");
      return buildSnapshot(container);
    }
    if (container.scheduledJobs.length > 0) {
      const [removed] = container.scheduledJobs.splice(0, 1);
      container.notifiedWaitingIds.delete(removed.id);
      persistScheduledJobs(accountId, container.scheduledJobs);
      active.jobId = removed.id;
      active.title = removed.title;
      active.messageTemplate = removed.messageTemplate;
      active.mediaUrl = removed.mediaUrl;
      active.mediaMime = removed.mediaMime;
      active.mediaName = removed.mediaName;
      active.imageBuffer = null;
      active.replyMode = removed.replyMode;
      active.delayMinSec = removed.delayMinSec;
      active.delayMaxSec = removed.delayMaxSec;
      active.batchSize = removed.batchSize;
      active.batchPauseSec = removed.batchPauseSec;
      active.scheduledAt = removed.scheduledAt;
      active.startedAt = new Date().toISOString();
      active.queue = removed.queue;
      finalizeJob(
        container,
        "stopped",
        `Jadwal "${removed.title}" dibatalkan oleh admin.`,
        "cancelled"
      );
      armNextScheduleTimer(accountId);
      return buildSnapshot(container);
    }
    throw new Error("Tidak ada broadcast yang aktif atau terjadwal.");
  },

  clear(accountId: number): BroadcastJobSnapshot {
    const container = getOrInitContainer(accountId);
    const active = container.active;
    if (active.status === "running" || active.status === "paused") {
      throw new Error("Hentikan broadcast yang aktif sebelum membersihkan antrian.");
    }
    active.jobId = null;
    active.title = "";
    active.messageTemplate = "";
    active.mediaUrl = null;
    active.mediaMime = null;
    active.mediaName = null;
    active.imageBuffer = null;
    active.scheduledAt = null;
    active.status = "idle";
    active.startedAt = null;
    active.finishedAt = null;
    active.queue = [];
    active.logs = [];
    persistActiveJob(active);
    emitProgress(container);
    return buildSnapshot(container);
  },
};

export function startBroadcastScheduler(io: SocketIOServer): void {
  ioInstance = io;
  try {
    const accounts = accountRepo.list();
    for (const acc of accounts) {
      const container = getOrInitContainer(acc.id);
      if (container.active.status === "running") {
        pushLog(container.active, "info", "Server aktif kembali — melanjutkan antrian broadcast tersimpan.");
        persistActiveJob(container.active);
        emitProgress(container);
        scheduleNextTick(acc.id, 5000);
      }
      if (container.scheduledJobs.length > 0) {
        if (
          container.active.status !== "running" &&
          container.active.status !== "paused"
        ) {
          const firstMs = Date.parse(container.scheduledJobs[0].scheduledAt);
          if (Number.isFinite(firstMs) && Date.now() >= firstMs) {
            promoteScheduledToActive(
              container,
              0,
              `Jadwal broadcast "${container.scheduledJobs[0].title}" tercapai setelah server aktif — mulai antrian.`
            );
          } else {
            armNextScheduleTimer(acc.id);
          }
        } else {
          armNextScheduleTimer(acc.id);
        }
      }
    }
  } catch (err) {
    logger.warn({ err }, "Failed to restore scheduled/running broadcasts on startup");
  }
}
