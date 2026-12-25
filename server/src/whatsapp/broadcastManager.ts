import type { Server as SocketIOServer } from "socket.io";
import { leadRepo, messageRepo, settingsRepo } from "../database/repositories.js";
import { logActivity } from "../utils/activityLogger.js";
import { logger } from "../utils/logger.js";
import { normalizeIndoPhone } from "../database/repos/shared.js";
import { sendWhatsAppImage, sendWhatsAppText } from "./client.js";

export type BroadcastJobStatus = "idle" | "running" | "paused" | "completed" | "stopped";
export type BroadcastReplyMode = "ai" | "admin";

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
  status: "completed" | "stopped";
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  startedAt: string;
  finishedAt: string;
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
  status: BroadcastJobStatus;
  startedAt: string | null;
  finishedAt: string | null;
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  queue: BroadcastQueueItem[];
  logs: BroadcastLogEntry[];
  history: BroadcastHistoryItem[];
}

interface InternalJobState {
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
  status: BroadcastJobStatus;
  startedAt: string | null;
  finishedAt: string | null;
  queue: BroadcastQueueItem[];
  logs: BroadcastLogEntry[];
  timer: NodeJS.Timeout | null;
}

const jobsByAccount = new Map<number, InternalJobState>();
let ioInstance: SocketIOServer | null = null;

export function setBroadcastIo(io: SocketIOServer): void {
  ioInstance = io;
}

function getTimeLabel(): string {
  return new Date().toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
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
  const next = [item, ...prev].slice(0, 20);
  settingsRepo.set("broadcast_history_json", JSON.stringify(next), accountId);
}

function getOrInitState(accountId: number): InternalJobState {
  let state = jobsByAccount.get(accountId);
  if (!state) {
    state = {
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
      status: "idle",
      startedAt: null,
      finishedAt: null,
      queue: [],
      logs: [],
      timer: null,
    };
    jobsByAccount.set(accountId, state);
  }
  return state;
}

function pushLog(
  state: InternalJobState,
  type: BroadcastLogEntry["type"],
  text: string
): void {
  state.logs.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    time: getTimeLabel(),
    type,
    text,
  });
  if (state.logs.length > 100) {
    state.logs.length = 100;
  }
}

function buildSnapshot(state: InternalJobState): BroadcastJobSnapshot {
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const q of state.queue) {
    if (q.status === "sent") sent++;
    else if (q.status === "failed") failed++;
    else if (q.status === "skipped") skipped++;
  }
  return {
    jobId: state.jobId,
    accountId: state.accountId,
    title: state.title,
    messageTemplate: state.messageTemplate,
    mediaUrl: state.mediaUrl,
    replyMode: state.replyMode,
    delayMinSec: state.delayMinSec,
    delayMaxSec: state.delayMaxSec,
    batchSize: state.batchSize,
    batchPauseSec: state.batchPauseSec,
    status: state.status,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    total: state.queue.length,
    sent,
    failed,
    skipped,
    queue: state.queue,
    logs: state.logs,
    history: loadHistory(state.accountId),
  };
}

function emitToAccount(accountId: number, event: string, payload: unknown): void {
  if (!ioInstance) return;
  if (typeof ioInstance.to === "function") {
    ioInstance.to(`account:${accountId}`).emit(event, payload);
  } else if (typeof ioInstance.emit === "function") {
    ioInstance.emit(event, payload);
  }
}

function emitProgress(state: InternalJobState): void {
  emitToAccount(state.accountId, "broadcast:progress", buildSnapshot(state));
}

function personalizeMessage(template: string, name: string): string {
  const safeName = name.trim() || "Kak";
  return template.replace(/\{\{\s*nama\s*\}\}|\{\s*nama\s*\}/gi, safeName);
}

function scheduleNextTick(accountId: number, delayMs: number): void {
  const state = getOrInitState(accountId);
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  if (state.status !== "running") return;

  state.timer = setTimeout(() => {
    void processNextItem(accountId);
  }, delayMs);
}

function finalizeJob(state: InternalJobState, finalStatus: "completed" | "stopped"): void {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  state.status = finalStatus;
  state.finishedAt = new Date().toISOString();
  const snap = buildSnapshot(state);
  saveHistoryItem(state.accountId, {
    id: state.jobId || `bc-${Date.now()}`,
    title: state.title || "Broadcast",
    messagePreview: state.messageTemplate.slice(0, 120),
    replyMode: state.replyMode,
    status: finalStatus,
    total: snap.total,
    sent: snap.sent,
    failed: snap.failed,
    skipped: snap.skipped,
    startedAt: state.startedAt || state.finishedAt,
    finishedAt: state.finishedAt,
  });
  pushLog(
    state,
    finalStatus === "completed" ? "success" : "warn",
    finalStatus === "completed"
      ? `Broadcast selesai (${snap.sent}/${snap.total} terkirim, ${snap.failed} gagal).`
      : `Broadcast dihentikan (${snap.sent}/${snap.total} terkirim).`
  );
  emitProgress(state);
}

async function processNextItem(accountId: number): Promise<void> {
  const state = getOrInitState(accountId);
  if (state.status !== "running") return;

  const nextItem = state.queue.find((q) => q.status === "pending");
  if (!nextItem) {
    finalizeJob(state, "completed");
    return;
  }

  nextItem.status = "sending";
  emitProgress(state);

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

    if (lead.status === "WHITELIST") {
      nextItem.status = "skipped";
      nextItem.error = "Status WHITELIST dilewati";
      pushLog(state, "warn", `Dilewati (${nextItem.phone}): kontak berstatus WHITELIST.`);
    } else {
      const targetJid = lead.jid || nextItem.jid;
      const text = personalizeMessage(state.messageTemplate, nextItem.name || lead.custom_name || lead.push_name || "");
      const hasImage = Boolean(state.imageBuffer && state.imageBuffer.length > 0);
      const waMessageId = hasImage
        ? await sendWhatsAppImage(targetJid, state.imageBuffer!, text, accountId, undefined, {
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
        senderType: "admin",
        messageType: hasImage ? "image" : "text",
        content: text,
        mediaUrl: hasImage ? state.mediaUrl : null,
        mediaMime: hasImage ? state.mediaMime : null,
        mediaName: hasImage ? state.mediaName : null,
        automationChannel: "broadcast",
      });

      const updatedLead = leadRepo.setBroadcastState(lead.id, true, state.replyMode) ?? lead;

      emitToAccount(accountId, "chat:message", {
        leadId: lead.id,
        message: savedMsg,
      });
      emitToAccount(accountId, "lead:updated", updatedLead);

      nextItem.status = "sent";
      nextItem.sentAt = new Date().toISOString();
      pushLog(state, "success", `Terkirim ke ${nextItem.name || nextItem.phone} (+${nextItem.phone}).`);
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "broadcast_send",
        summary: `Broadcast terkirim ke ${nextItem.name || nextItem.phone}`,
        target: nextItem.phone,
        detail: `title=${state.title}; replyMode=${state.replyMode}`,
      });
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    nextItem.status = "failed";
    nextItem.error = errMsg;
    pushLog(state, "error", `Gagal kirim ke ${nextItem.phone}: ${errMsg}`);
    logger.warn({ accountId, phone: nextItem.phone, err: errMsg }, "Broadcast item failed");
  }

  emitProgress(state);

  if (state.status !== "running") return;
  const hasMore = state.queue.some((q) => q.status === "pending");
  if (!hasMore) {
    finalizeJob(state, "completed");
    return;
  }

  const minMs = Math.max(1, state.delayMinSec) * 1000;
  const maxMs = Math.max(state.delayMinSec, state.delayMaxSec) * 1000;
  let jitterDelay = Math.floor(minMs + Math.random() * (maxMs - minMs + 1));

  const sentCount = state.queue.filter((q) => q.status === "sent").length;
  if (
    state.batchSize > 0 &&
    state.batchPauseSec > 0 &&
    sentCount > 0 &&
    sentCount % state.batchSize === 0
  ) {
    jitterDelay += state.batchPauseSec * 1000;
    pushLog(
      state,
      "info",
      `Istirahat batch ${state.batchPauseSec} detik setelah ${sentCount} pesan terkirim (anti-ban).`
    );
    emitProgress(state);
  }

  scheduleNextTick(accountId, jitterDelay);
}

export const broadcastManager = {
  getStatus(accountId: number): BroadcastJobSnapshot {
    return buildSnapshot(getOrInitState(accountId));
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
    recipients: BroadcastRecipientInput[];
  }): BroadcastJobSnapshot {
    const state = getOrInitState(input.accountId);
    if (state.status === "running" || state.status === "paused") {
      throw new Error("Masih ada campaign broadcast yang sedang berjalan atau dijeda.");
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

    state.jobId = `bc-${Date.now()}`;
    state.title = input.title.trim() || `Broadcast ${new Date().toLocaleDateString("id-ID")}`;
    state.messageTemplate = input.message.trim();
    state.mediaUrl = input.mediaUrl ?? null;
    state.mediaMime = input.mediaMime ?? null;
    state.mediaName = input.mediaName ?? null;
    state.imageBuffer = input.imageBuffer ?? null;
    state.replyMode = input.replyMode === "admin" ? "admin" : "ai";
    state.delayMinSec = Math.max(1, Math.min(120, Number(input.delayMinSec) || 10));
    state.delayMaxSec = Math.max(state.delayMinSec, Math.min(180, Number(input.delayMaxSec) || 16));
    state.batchSize = Math.max(0, Math.min(100, Number(input.batchSize) ?? 15));
    state.batchPauseSec = Math.max(0, Math.min(300, Number(input.batchPauseSec) ?? 45));
    state.status = "running";
    state.startedAt = new Date().toISOString();
    state.finishedAt = null;
    state.queue = queue;
    state.logs = [];

    pushLog(
      state,
      "info",
      `Memulai "${state.title}" untuk ${queue.length} penerima (mode balasan: ${state.replyMode === "admin" ? "Ke Admin" : "Dijawab AI"}).`
    );
    emitProgress(state);
    scheduleNextTick(input.accountId, 300);
    return buildSnapshot(state);
  },

  pause(accountId: number): BroadcastJobSnapshot {
    const state = getOrInitState(accountId);
    if (state.status !== "running") {
      throw new Error("Broadcast tidak sedang berjalan.");
    }
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.status = "paused";
    pushLog(state, "warn", "Broadcast dijeda sementara oleh admin.");
    emitProgress(state);
    return buildSnapshot(state);
  },

  resume(accountId: number): BroadcastJobSnapshot {
    const state = getOrInitState(accountId);
    if (state.status !== "paused") {
      throw new Error("Broadcast tidak sedang dalam status jeda.");
    }
    state.status = "running";
    pushLog(state, "info", "Broadcast dilanjutkan kembali.");
    emitProgress(state);
    scheduleNextTick(accountId, 250);
    return buildSnapshot(state);
  },

  stop(accountId: number): BroadcastJobSnapshot {
    const state = getOrInitState(accountId);
    if (state.status !== "running" && state.status !== "paused") {
      throw new Error("Tidak ada broadcast yang aktif.");
    }
    finalizeJob(state, "stopped");
    return buildSnapshot(state);
  },

  clear(accountId: number): BroadcastJobSnapshot {
    const state = getOrInitState(accountId);
    if (state.status === "running" || state.status === "paused") {
      throw new Error("Hentikan broadcast yang aktif sebelum membersihkan antrian.");
    }
    state.jobId = null;
    state.title = "";
    state.messageTemplate = "";
    state.mediaUrl = null;
    state.mediaMime = null;
    state.mediaName = null;
    state.imageBuffer = null;
    state.status = "idle";
    state.startedAt = null;
    state.finishedAt = null;
    state.queue = [];
    state.logs = [];
    emitProgress(state);
    return buildSnapshot(state);
  },
};
