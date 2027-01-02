import { type ChildProcessByStdio, spawn } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Readable } from "node:stream";
import type { AnyMessageContent, WAMessage, WASocket } from "@whiskeysockets/baileys";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

export const RAW_PROTO_MESSAGE_SYMBOL = Symbol("minaiRawProtoMessage");

const EXPLICIT_PROTO_KEY_MAP: Record<string, string> = {
  ID: "id",
  URL: "url",
  PTT: "ptt",
  JPEGThumbnail: "jpegThumbnail",
  pnJID: "pnJid",
  lidJID: "lidJid",
  qrURL: "qrUrl",
  staticURL: "staticUrl",
  stanzaID: "stanzaId",
  mentionedJID: "mentionedJid",
  sourceURL: "sourceUrl",
  sourceID: "sourceId",
  groupJID: "groupJid",
  remoteJID: "remoteJid",
  senderJID: "senderJid",
  participantLID: "participantLid",
};

const NUMERIC_STRING_KEYS = new Set([
  "fileLength",
  "messageTimestamp",
  "conversationTimestamp",
  "lastMsgTimestamp",
  "mediaKeyTimestamp",
]);

function normalizeProtoKey(key: string): string {
  if (EXPLICIT_PROTO_KEY_MAP[key]) return EXPLICIT_PROTO_KEY_MAP[key];
  const suffixMatch = key.match(/^([a-z][a-zA-Z0-9]*)(JID|ID|URL)$/);
  if (suffixMatch) {
    const tail = suffixMatch[2] === "JID" ? "Jid" : suffixMatch[2] === "ID" ? "Id" : "Url";
    return `${suffixMatch[1]}${tail}`;
  }
  return key;
}

/**
 * Normalizes protojson field names & uint64 numeric strings emitted by whatsmeow Go
 * so downstream Baileys consumers (parseIncomingMessage, waHistorySync, extractQuotedContext)
 * see the exact same keys as Baileys WAMessage/HistorySync objects.
 */
export function normalizeProtoObjectForBaileys<T = unknown>(input: T): T {
  if (input === null || input === undefined) return input;
  if (Array.isArray(input)) {
    return input.map((item) => normalizeProtoObjectForBaileys(item)) as unknown as T;
  }
  if (typeof input !== "object" || Buffer.isBuffer(input) || input instanceof Uint8Array) {
    return input;
  }

  const src = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [rawKey, rawVal] of Object.entries(src)) {
    const key = normalizeProtoKey(rawKey);
    let val = normalizeProtoObjectForBaileys(rawVal);
    if (NUMERIC_STRING_KEYS.has(key) && typeof val === "string" && /^\d+$/.test(val)) {
      const n = Number(val);
      if (Number.isSafeInteger(n)) {
        val = n;
      }
    }
    out[key] = val;
  }
  return out as unknown as T;
}

function attachRawProtoMessage(normalizedMsgObj: unknown, rawProtoMessage: unknown): unknown {
  if (
    normalizedMsgObj &&
    typeof normalizedMsgObj === "object" &&
    rawProtoMessage &&
    typeof rawProtoMessage === "object"
  ) {
    Object.defineProperty(normalizedMsgObj, RAW_PROTO_MESSAGE_SYMBOL, {
      value: rawProtoMessage,
      enumerable: false,
      configurable: true,
    });
  }
  return normalizedMsgObj;
}

export interface TransformedHistorySync {
  chats: Array<{
    id?: string;
    name?: string;
    conversationTimestamp?: number;
    pnJid?: string;
    lidJid?: string;
    messages?: Array<{ message?: Record<string, unknown> }>;
  }>;
  contacts: Array<{
    id: string;
    notify?: string;
    lid?: string;
    name?: string;
  }>;
  messages: WAMessage[];
  lidMappings: Array<{ lid: string; pn: string }>;
  syncType?: number;
  progress?: number;
  isLatest: boolean;
}

export function transformSidecarHistorySync(rawData: Record<string, unknown>): TransformedHistorySync {
  const rawConvs = Array.isArray(rawData.conversations)
    ? (rawData.conversations as Array<Record<string, unknown>>)
    : [];
  const rawPushnames = Array.isArray(rawData.pushnames)
    ? (rawData.pushnames as Array<Record<string, unknown>>)
    : [];
  const rawMappings = Array.isArray(rawData.phoneNumberToLidMappings)
    ? (rawData.phoneNumberToLidMappings as Array<Record<string, unknown>>)
    : [];

  const messages: WAMessage[] = [];
  const chats: TransformedHistorySync["chats"] = [];

  for (const rawConv of rawConvs) {
    const conv = normalizeProtoObjectForBaileys(rawConv) as Record<string, unknown>;
    const rawChatMsgs = Array.isArray(rawConv.messages)
      ? (rawConv.messages as Array<Record<string, unknown>>)
      : [];
    const normChatMsgs: Array<{ message?: Record<string, unknown> }> = [];

    for (const rawEntry of rawChatMsgs) {
      const rawWebMsg = rawEntry?.message as Record<string, unknown> | undefined;
      if (!rawWebMsg) continue;
      const normWebMsg = normalizeProtoObjectForBaileys(rawWebMsg) as Record<string, unknown>;
      if (rawWebMsg.message && normWebMsg.message) {
        attachRawProtoMessage(normWebMsg.message, rawWebMsg.message);
      }
      normChatMsgs.push({ message: normWebMsg });
      if ((normWebMsg.key as { id?: string } | undefined)?.id) {
        messages.push(normWebMsg as unknown as WAMessage);
      }
    }

    const ts = Number(conv.conversationTimestamp ?? conv.lastMsgTimestamp ?? 0);
    chats.push({
      id: typeof conv.id === "string" ? conv.id : undefined,
      name: typeof conv.name === "string" ? conv.name : undefined,
      conversationTimestamp: Number.isFinite(ts) && ts > 0 ? ts : undefined,
      pnJid: typeof conv.pnJid === "string" ? conv.pnJid : undefined,
      lidJid: typeof conv.lidJid === "string" ? conv.lidJid : undefined,
      messages: normChatMsgs,
    });
  }

  const contacts: TransformedHistorySync["contacts"] = [];
  for (const p of rawPushnames) {
    const id = typeof p.ID === "string" ? p.ID : typeof p.id === "string" ? p.id : "";
    const pushname = typeof p.pushname === "string" ? p.pushname : "";
    if (id) {
      contacts.push({ id, notify: pushname || undefined });
    }
  }

  const lidMappings: Array<{ lid: string; pn: string }> = [];
  for (const m of rawMappings) {
    const norm = normalizeProtoObjectForBaileys(m) as { pnJid?: string; lidJid?: string };
    if (norm.pnJid && norm.lidJid) {
      contacts.push({ id: norm.pnJid, lid: norm.lidJid });
      lidMappings.push({ lid: norm.lidJid, pn: norm.pnJid });
    }
  }

  const progress =
    typeof rawData.progress === "number"
      ? rawData.progress
      : typeof rawData.progress === "string"
        ? Number(rawData.progress)
        : undefined;
  const syncType = typeof rawData.syncType === "number" ? rawData.syncType : undefined;

  return {
    chats,
    contacts,
    messages,
    lidMappings,
    syncType,
    progress: Number.isFinite(progress) ? progress : undefined,
    isLatest: Number(progress ?? 0) >= 100,
  };
}

export function getSidecarBinaryPath(customPath?: string): string {
  if (customPath) return customPath;
  if (process.env.WA_SIDECAR_BIN) return process.env.WA_SIDECAR_BIN;
  const binName = process.platform === "win32" ? "wa-sidecar.exe" : "wa-sidecar";
  return path.join(env.rootDir, "wa-sidecar", binName);
}

export function resolveSidecarDataDir(): string {
  if (process.env.WA_SIDECAR_DATA_DIR) {
    return path.resolve(process.env.WA_SIDECAR_DATA_DIR);
  }
  if (process.env.DB_PATH && process.env.DB_PATH !== ":memory:") {
    return path.dirname(path.resolve(process.env.DB_PATH));
  }
  return path.join(env.rootDir, "data");
}

export function isWhatsmeowBinaryAvailable(customPath?: string): boolean {
  return fs.existsSync(getSidecarBinaryPath(customPath));
}

export interface SidecarAccountStatus {
  accountId: number;
  status: string;
  connected: boolean;
  registered: boolean;
  qr: string;
  phone: string;
  lid: string;
  name: string;
}

type SidecarEventHandler = (evt: Record<string, unknown>) => void;

export interface SidecarClientLike {
  ensureStarted(): Promise<string>;
  stop(): void;
  request<T = Record<string, unknown>>(
    method: string,
    urlPath: string,
    body?: unknown,
    timeoutMs?: number
  ): Promise<T>;
  subscribe(accountId: number, handler: SidecarEventHandler): () => void;
  getAccountStatus(accountId: number): Promise<SidecarAccountStatus>;
  logoutAccount(accountId: number): Promise<void>;
}

export class SidecarProcessManager implements SidecarClientLike {
  private proc: ChildProcessByStdio<null, Readable, Readable> | null = null;
  private baseUrl: string | null = null;
  private startPromise: Promise<string> | null = null;
  private streamReq: http.ClientRequest | null = null;
  private streamReconnectTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private readonly token: string;
  private readonly binPath?: string;
  private readonly dataDir?: string;
  private readonly externalBaseUrl?: string;
  private readonly subscribers = new Map<number, Set<SidecarEventHandler>>();

  constructor(opts?: {
    binPath?: string;
    dataDir?: string;
    token?: string;
    baseUrl?: string;
  }) {
    this.binPath = opts?.binPath;
    this.dataDir = opts?.dataDir;
    this.token = opts?.token ?? crypto.randomBytes(24).toString("hex");
    if (opts?.baseUrl) {
      this.externalBaseUrl = opts.baseUrl.replace(/\/$/, "");
    }
  }

  async ensureStarted(): Promise<string> {
    if (this.baseUrl) return this.baseUrl;
    if (this.startPromise) return this.startPromise;

    this.stopping = false;
    this.startPromise = this.spawnAndConnect().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async spawnAndConnect(): Promise<string> {
    if (this.externalBaseUrl) {
      this.baseUrl = this.externalBaseUrl;
      this.connectEventStream();
      return this.externalBaseUrl;
    }

    const binPath = getSidecarBinaryPath(this.binPath);
    if (!fs.existsSync(binPath)) {
      throw new Error(`wa-sidecar binary not found at ${binPath}`);
    }
    const dataDir = this.dataDir ?? resolveSidecarDataDir();
    fs.mkdirSync(dataDir, { recursive: true });

    const addr = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        binPath,
        ["-listen", "127.0.0.1:0", "-data-dir", dataDir, "-token", this.token],
        {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        }
      );
      this.proc = child;

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            child.kill();
          } catch {
            // ignore
          }
          reject(new Error("wa-sidecar startup timed out (>12s)"));
        }
      }, 12_000);
      timer.unref();

      let stdoutBuf = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdoutBuf += chunk;
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed) as { event?: string; addr?: string };
            if (parsed.event === "sidecar_ready" && parsed.addr && !settled) {
              settled = true;
              clearTimeout(timer);
              resolve(`http://${parsed.addr}`);
            }
          } catch {
            logger.debug({ line: trimmed }, "wa-sidecar stdout");
          }
        }
      });

      child.stderr.setEncoding("utf8");
      let stderrBuf = "";
      child.stderr.on("data", (chunk: string) => {
        stderrBuf += chunk;
        const lines = stderrBuf.split(/\r?\n/);
        stderrBuf = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed) {
            logger.debug({ sidecarLog: trimmed }, "wa-sidecar");
          }
        }
      });

      child.once("exit", (code, signal) => {
        const wasCurrent = this.proc === child;
        if (wasCurrent) {
          this.proc = null;
          this.baseUrl = null;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`wa-sidecar exited before ready (code=${code}, signal=${signal})`));
          return;
        }
        if (!this.stopping) {
          logger.error({ code, signal }, "wa-sidecar process exited unexpectedly");
          for (const [accountId, handlers] of this.subscribers.entries()) {
            for (const h of handlers) {
              h({
                type: "connection",
                accountId,
                status: "disconnected",
                statusCode: 503,
                reason: "sidecar_exited",
                errorMessage: `wa-sidecar exited unexpectedly (${code ?? signal ?? "unknown"})`,
              });
            }
          }
        }
      });
    });

    this.baseUrl = addr;
    this.connectEventStream();
    logger.info({ addr }, "whatsmeow Go sidecar started");
    return addr;
  }

  private connectEventStream(): void {
    if (this.stopping || !this.baseUrl) return;
    if (this.streamReconnectTimer) {
      clearTimeout(this.streamReconnectTimer);
      this.streamReconnectTimer = null;
    }
    if (this.streamReq) {
      try {
        this.streamReq.destroy();
      } catch {
        // ignore
      }
      this.streamReq = null;
    }

    const url = new URL(`${this.baseUrl}/events-stream`);
    const req = http.request(
      url,
      {
        method: "GET",
        headers: {
          "X-Sidecar-Token": this.token,
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          this.scheduleStreamReconnect();
          return;
        }
        res.setEncoding("utf8");
        let buf = "";
        res.on("data", (chunk: string) => {
          buf += chunk;
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() ?? "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const evt = JSON.parse(trimmed) as Record<string, unknown>;
              this.dispatchEvent(evt);
            } catch (err) {
              logger.warn({ err }, "Invalid JSON event from wa-sidecar");
            }
          }
        });
        res.on("end", () => {
          if (!this.stopping) {
            this.scheduleStreamReconnect();
          }
        });
        res.on("error", () => {
          if (!this.stopping) {
            this.scheduleStreamReconnect();
          }
        });
      }
    );

    req.on("error", () => {
      if (!this.stopping) {
        this.scheduleStreamReconnect();
      }
    });
    req.end();
    this.streamReq = req;
  }

  private scheduleStreamReconnect(): void {
    if (this.stopping || this.streamReconnectTimer || !this.baseUrl) return;
    this.streamReconnectTimer = setTimeout(() => {
      this.streamReconnectTimer = null;
      this.connectEventStream();
    }, 1000);
    this.streamReconnectTimer.unref();
  }

  private dispatchEvent(evt: Record<string, unknown>): void {
    if (evt.type === "stream_ready") return;
    const accountId = Number(evt.accountId ?? 0);
    if (!Number.isFinite(accountId) || accountId <= 0) return;
    const set = this.subscribers.get(accountId);
    if (!set) return;
    for (const handler of Array.from(set)) {
      try {
        handler(evt);
      } catch (err) {
        logger.warn({ err, accountId, evtType: evt.type }, "Error handling wa-sidecar event");
      }
    }
  }

  subscribe(accountId: number, handler: SidecarEventHandler): () => void {
    let set = this.subscribers.get(accountId);
    if (!set) {
      set = new Set();
      this.subscribers.set(accountId, set);
    }
    set.add(handler);
    return () => {
      const existing = this.subscribers.get(accountId);
      if (!existing) return;
      existing.delete(handler);
      if (existing.size === 0) {
        this.subscribers.delete(accountId);
      }
    };
  }

  async request<T = Record<string, unknown>>(
    method: string,
    urlPath: string,
    body?: unknown,
    timeoutMs = 30_000
  ): Promise<T> {
    const base = await this.ensureStarted();
    const targetUrl = `${base}${urlPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref();
    try {
      const resp = await fetch(targetUrl, {
        method,
        headers: {
          "X-Sidecar-Token": this.token,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await resp.text();
      let parsed: Record<string, unknown> = {};
      if (text) {
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = { error: text };
        }
      }
      if (!resp.ok || parsed.ok === false) {
        const msg =
          typeof parsed.error === "string" && parsed.error
            ? parsed.error
            : `wa-sidecar HTTP ${resp.status}`;
        const err = new Error(msg) as Error & {
          output?: { statusCode?: number };
          statusCode?: number;
        };
        const statusCode =
          typeof parsed.statusCode === "number" ? parsed.statusCode : resp.status;
        err.output = { statusCode };
        err.statusCode = statusCode;
        throw err;
      }
      return parsed as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async getAccountStatus(accountId: number): Promise<SidecarAccountStatus> {
    return this.request<SidecarAccountStatus>("GET", `/accounts/${accountId}/status`, undefined, 8_000);
  }

  async logoutAccount(accountId: number): Promise<void> {
    await this.request("POST", `/accounts/${accountId}/logout`, { clearStore: true }, 10_000);
  }

  stop(): void {
    this.stopping = true;
    if (this.streamReconnectTimer) {
      clearTimeout(this.streamReconnectTimer);
      this.streamReconnectTimer = null;
    }
    if (this.streamReq) {
      try {
        this.streamReq.destroy();
      } catch {
        // ignore
      }
      this.streamReq = null;
    }
    if (this.proc) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.baseUrl = null;
    this.subscribers.clear();
  }
}

let defaultSidecarManager: SidecarProcessManager | null = null;

export function getDefaultSidecarManager(): SidecarProcessManager {
  if (!defaultSidecarManager) {
    defaultSidecarManager = new SidecarProcessManager();
  }
  return defaultSidecarManager;
}

export function stopWhatsmeowSidecar(): void {
  if (defaultSidecarManager) {
    defaultSidecarManager.stop();
    defaultSidecarManager = null;
  }
}

async function resolveMediaBuffer(payload: unknown): Promise<Buffer> {
  if (Buffer.isBuffer(payload)) return payload;
  if (payload instanceof Uint8Array) return Buffer.from(payload);
  if (
    payload &&
    typeof payload === "object" &&
    "url" in payload &&
    typeof (payload as { url?: unknown }).url === "string"
  ) {
    return fs.readFileSync((payload as { url: string }).url);
  }
  throw new Error("Unsupported media payload");
}

function extractQuotedPayload(options: unknown): {
  waMessageId: string;
  fromMe: boolean;
  content: string;
} | undefined {
  if (!options || typeof options !== "object") return undefined;
  const q = (options as { quoted?: WAMessage }).quoted;
  const waMessageId = q?.key?.id;
  if (!waMessageId) return undefined;
  const content =
    q?.message?.conversation ??
    q?.message?.extendedTextMessage?.text ??
    q?.message?.imageMessage?.caption ??
    "Pesan";
  return {
    waMessageId,
    fromMe: Boolean(q?.key?.fromMe),
    content,
  };
}

export interface WhatsmeowSocketAdapter extends WASocket {
  connect(syncFullHistory: boolean, forceRestart: boolean): Promise<void>;
  downloadMediaBuffer(msg: WAMessage): Promise<Buffer>;
  isRegistered(): Promise<boolean>;
}

export function createWhatsmeowSocket(opts: {
  accountId: number;
  sidecar?: SidecarClientLike;
  onRateLimitHit?: (durationMs: number, statusCode?: number) => void;
  onAppStateError?: (collection: string, error: string) => void;
}): WhatsmeowSocketAdapter {
  const { accountId } = opts;
  const sidecar = opts.sidecar ?? getDefaultSidecarManager();
  const ev = new EventEmitter();
  let ended = false;
  let unsubscribe: (() => void) | null = null;
  const appPrefix = `/accounts/${accountId}`;

  const authStateObj = {
    creds: {
      registered: false,
      myAppStateKeyId: "whatsmeow" as string | undefined,
    },
    keys: {
      get: async () => ({}),
      set: async () => undefined,
    },
  };

  let currentUser: { id: string; lid?: string; name?: string } | undefined;
  const resyncWaiters = new Map<string, () => void>();

  const emitConnectionClose = (statusCode: number, reason: string, errorMessage?: string) => {
    const err = new Error(errorMessage || reason || `Connection closed (${statusCode})`) as Error & {
      output?: { statusCode?: number };
      data?: { tag?: string; attrs?: { reason?: string } };
    };
    err.output = { statusCode };
    err.data = { attrs: { reason } };
    ev.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: err },
    });
  };

  const handleSidecarEvent = (evt: Record<string, unknown>) => {
    if (ended) return;
    const type = String(evt.type ?? "");

    switch (type) {
      case "qr": {
        const code = String(evt.code ?? "");
        if (code) {
          ev.emit("connection.update", { qr: code });
        }
        break;
      }

      case "connection": {
        const status = String(evt.status ?? "");
        const reason = String(evt.reason ?? "");
        const statusCode = Number(evt.statusCode ?? 0);
        const errorMessage = typeof evt.errorMessage === "string" ? evt.errorMessage : "";

        if (status === "connected") {
          const phone = typeof evt.phone === "string" ? evt.phone : "";
          const lid = typeof evt.lid === "string" ? evt.lid : "";
          const name = typeof evt.name === "string" ? evt.name : "";
          if (phone) {
            currentUser = {
              id: `${phone}@s.whatsapp.net`,
              ...(lid ? { lid } : {}),
              ...(name ? { name } : {}),
            };
          }
          authStateObj.creds.registered = true;
          ev.emit("connection.update", { connection: "open" });
          return;
        }

        if (status === "logged_out") {
          authStateObj.creds.registered = false;
          currentUser = undefined;
          emitConnectionClose(401, "logged_out", errorMessage || "WhatsApp logged out");
          return;
        }

        if (reason === "qr_timeout") {
          emitConnectionClose(408, "qr_timeout", "QR refs attempts ended");
          return;
        }

        if (reason === "connectionReplaced") {
          emitConnectionClose(440, "connectionReplaced", "Connection replaced by another session");
          return;
        }

        if (reason === "sidecar_exited") {
          emitConnectionClose(503, "sidecar_exited", errorMessage || "wa-sidecar exited");
          return;
        }

        // Transient TCP disconnect: Go whatsmeow auto-reconnects natively without tearing down client!
        if (status === "disconnected") {
          ev.emit("connection.update", { connection: "connecting" });
        }
        break;
      }

      case "stream_error": {
        const code = String(evt.code ?? "");
        if (code === "429" || code === "515" || /overlimit/i.test(code)) {
          opts.onRateLimitHit?.(5 * 60_000, Number(code) || undefined);
        }
        break;
      }

      case "appstate_error": {
        opts.onAppStateError?.(String(evt.collection ?? ""), String(evt.error ?? ""));
        break;
      }

      case "resync_complete": {
        const syncId = typeof evt.syncId === "string" ? evt.syncId : "";
        if (syncId) {
          const resolveWaiter = resyncWaiters.get(syncId);
          if (resolveWaiter) {
            resyncWaiters.delete(syncId);
            resolveWaiter();
          }
        }
        break;
      }

      case "message": {
        const rawWaMsg = evt.waMessage as Record<string, unknown> | undefined;
        if (!rawWaMsg) return;
        const normWaMsg = normalizeProtoObjectForBaileys(rawWaMsg) as Record<string, unknown>;
        const rawMsgBody = rawWaMsg.message as Record<string, unknown> | undefined;
        if (rawMsgBody && normWaMsg.message) {
          attachRawProtoMessage(normWaMsg.message, rawMsgBody);
        }
        const msgBody = normWaMsg.message as Record<string, unknown> | undefined;
        const protoMsg = msgBody?.protocolMessage as { type?: number; key?: unknown; editedMessage?: unknown } | undefined;

        // Forward REVOKE / MESSAGE_EDIT through Baileys-compatible messages.update
        if (
          (protoMsg && (protoMsg.type === 0 || protoMsg.type === 14)) ||
          msgBody?.editedMessage
        ) {
          ev.emit("messages.update", [
            {
              key: normWaMsg.key,
              update: { message: msgBody },
            },
          ]);
          return;
        }

        const upsertType = evt.upsertType === "append" ? "append" : "notify";
        ev.emit("messages.upsert", {
          messages: [normWaMsg as unknown as WAMessage],
          type: upsertType,
        });
        break;
      }

      case "receipt": {
        const chatJid = String(evt.chatJid ?? "");
        const fromMe = Boolean(evt.fromMe);
        const status = Number(evt.status ?? 0);
        const messageIds = Array.isArray(evt.messageIds) ? evt.messageIds : [];
        if (status > 0 && messageIds.length > 0) {
          ev.emit(
            "messages.update",
            messageIds.map((id) => ({
              key: { remoteJid: chatJid, fromMe, id: String(id) },
              update: { status },
            }))
          );
        }
        break;
      }

      case "presence": {
        const chatJid = String(evt.chatJid ?? "");
        const state = String(evt.state ?? "");
        const media = String(evt.media ?? "");
        if (!chatJid) return;
        const mappedPresence =
          state === "composing"
            ? media === "audio"
              ? "recording"
              : "composing"
            : "paused";
        ev.emit("presence.update", {
          id: chatJid,
          presences: {
            [chatJid]: { lastKnownPresence: mappedPresence },
          },
        });
        break;
      }

      case "contacts_update": {
        if (Array.isArray(evt.contacts)) {
          ev.emit("contacts.update", normalizeProtoObjectForBaileys(evt.contacts));
        }
        break;
      }

      case "contacts_upsert": {
        if (Array.isArray(evt.contacts)) {
          ev.emit("contacts.upsert", normalizeProtoObjectForBaileys(evt.contacts));
        }
        break;
      }

      case "chats_delete": {
        if (Array.isArray(evt.deletedJids)) {
          ev.emit("chats.delete", evt.deletedJids);
        }
        break;
      }

      case "label_edit": {
        if (evt.label && typeof evt.label === "object") {
          ev.emit("labels.edit", evt.label);
        }
        break;
      }

      case "label_association": {
        const chatId = String(evt.chatId ?? "");
        const labelId = String(evt.labelId ?? "");
        const assocType = evt.assocType === "remove" ? "remove" : "add";
        if (chatId && labelId) {
          ev.emit("labels.association", {
            association: { type: "label_jid", chatId, labelId },
            type: assocType,
            fromFullSync: Boolean(evt.fromFullSync),
          });
        }
        break;
      }

      case "history_sync": {
        const data = evt.data as Record<string, unknown> | undefined;
        if (!data) return;
        const transformed = transformSidecarHistorySync(data);
        if (transformed.lidMappings.length > 0) {
          ev.emit("lid-mapping.update", transformed.lidMappings);
        }
        ev.emit("messaging-history.set", {
          chats: transformed.chats,
          contacts: transformed.contacts,
          messages: transformed.messages,
          syncType: transformed.syncType,
          progress: transformed.progress,
          isLatest: transformed.isLatest,
        });
        break;
      }

      case "call": {
        if (Array.isArray(evt.calls)) {
          ev.emit("call", evt.calls);
        }
        break;
      }
    }
  };

  unsubscribe = sidecar.subscribe(accountId, handleSidecarEvent);

  const socketObj = {
    ev,
    get user() {
      return currentUser;
    },
    authState: authStateObj,
    signalRepository: {
      lidMapping: {
        getPNForLID: async (lid: string): Promise<string | undefined> => {
          try {
            const res = await sidecar.request<{ resolvedJid?: string }>(
              "POST",
              `${appPrefix}/resolve-jid`,
              { jid: lid, mode: "pn_for_lid" },
              5_000
            );
            return res.resolvedJid || undefined;
          } catch {
            return undefined;
          }
        },
        getLIDForPN: async (pn: string): Promise<string | undefined> => {
          try {
            const res = await sidecar.request<{ resolvedJid?: string }>(
              "POST",
              `${appPrefix}/resolve-jid`,
              { jid: pn, mode: "lid_for_pn" },
              5_000
            );
            return res.resolvedJid || undefined;
          } catch {
            return undefined;
          }
        },
      },
    },

    connect: async (syncFullHistory: boolean, forceRestart: boolean): Promise<void> => {
      const res = await sidecar.request<{ state?: SidecarAccountStatus }>(
        "POST",
        `${appPrefix}/connect`,
        { syncFullHistory, forceRestart },
        20_000
      );
      if (res.state) {
        authStateObj.creds.registered = Boolean(res.state.registered);
        if (res.state.phone) {
          currentUser = {
            id: `${res.state.phone}@s.whatsapp.net`,
            ...(res.state.lid ? { lid: res.state.lid } : {}),
            ...(res.state.name ? { name: res.state.name } : {}),
          };
        }
      }
    },

    isRegistered: async (): Promise<boolean> => {
      try {
        const st = await sidecar.getAccountStatus(accountId);
        authStateObj.creds.registered = Boolean(st.registered);
        return Boolean(st.registered);
      } catch {
        return authStateObj.creds.registered;
      }
    },

    requestPairingCode: async (phone: string): Promise<string> => {
      const res = await sidecar.request<{ code: string }>(
        "POST",
        `${appPrefix}/pair`,
        { phone },
        25_000
      );
      return res.code;
    },

    sendMessage: async (
      jid: string,
      content: AnyMessageContent,
      options?: Record<string, unknown>
    ): Promise<WAMessage> => {
      const c = content as Record<string, unknown>;
      const quoted = extractQuotedPayload(options);

      if (c.edit && typeof c.text === "string") {
        const editKey = c.edit as { id?: string; remoteJid?: string };
        await sidecar.request(
          "POST",
          `${appPrefix}/edit-message`,
          { jid: editKey.remoteJid || jid, messageId: editKey.id, newText: c.text },
          25_000
        );
        return { key: { remoteJid: jid, fromMe: true, id: editKey.id ?? "" } } as WAMessage;
      }

      if (c.delete) {
        const delKey = c.delete as { id?: string; remoteJid?: string; fromMe?: boolean };
        await sidecar.request(
          "POST",
          `${appPrefix}/delete-message`,
          {
            jid: delKey.remoteJid || jid,
            messageId: delKey.id,
            fromMe: delKey.fromMe !== false,
          },
          25_000
        );
        return { key: { remoteJid: jid, fromMe: true, id: delKey.id ?? "" } } as WAMessage;
      }

      if (c.react) {
        const react = c.react as { text?: string; key?: { id?: string; fromMe?: boolean; remoteJid?: string } };
        await sidecar.request(
          "POST",
          `${appPrefix}/send-reaction`,
          {
            jid: react.key?.remoteJid || jid,
            targetId: react.key?.id ?? "",
            targetFromMe: Boolean(react.key?.fromMe),
            emoji: react.text ?? "",
          },
          25_000
        );
        return { key: { remoteJid: jid, fromMe: true, id: react.key?.id ?? "" } } as WAMessage;
      }

      if (c.location) {
        const loc = c.location as {
          degreesLatitude: number;
          degreesLongitude: number;
          name?: string;
          address?: string;
        };
        const res = await sidecar.request<{ messageId?: string }>(
          "POST",
          `${appPrefix}/send-location`,
          {
            jid,
            latitude: loc.degreesLatitude,
            longitude: loc.degreesLongitude,
            name: loc.name ?? "",
            address: loc.address ?? "",
            quoted,
          },
          35_000
        );
        return { key: { remoteJid: jid, fromMe: true, id: res.messageId ?? "" } } as WAMessage;
      }

      if (c.image || c.video || c.audio || c.document) {
        const kind = c.image
          ? "image"
          : c.video
            ? "video"
            : c.audio
              ? "audio"
              : "document";
        const buf = await resolveMediaBuffer(c[kind]);
        const res = await sidecar.request<{ messageId?: string }>(
          "POST",
          `${appPrefix}/send-media`,
          {
            jid,
            kind,
            dataBase64: buf.toString("base64"),
            mimeType: typeof c.mimetype === "string" ? c.mimetype : "",
            fileName: typeof c.fileName === "string" ? c.fileName : "",
            caption: typeof c.caption === "string" ? c.caption : "",
            ptt: Boolean(c.ptt),
            quoted,
          },
          65_000
        );
        return { key: { remoteJid: jid, fromMe: true, id: res.messageId ?? "" } } as WAMessage;
      }

      if (typeof c.text === "string") {
        const res = await sidecar.request<{ messageId?: string }>(
          "POST",
          `${appPrefix}/send-text`,
          {
            jid,
            text: c.text,
            quoted,
          },
          35_000
        );
        return { key: { remoteJid: jid, fromMe: true, id: res.messageId ?? "" } } as WAMessage;
      }

      throw new Error("Unsupported sendMessage content payload for whatsmeow bridge");
    },

    sendPresenceUpdate: async (state: string, jid: string): Promise<void> => {
      try {
        await sidecar.request(
          "POST",
          `${appPrefix}/presence`,
          { jid, state: state === "paused" ? "paused" : "composing" },
          10_000
        );
      } catch {
        // non-fatal presence update
      }
    },

    profilePictureUrl: async (jid: string): Promise<string | undefined> => {
      const res = await sidecar.request<{ url?: string | null }>(
        "GET",
        `${appPrefix}/profile-picture?jid=${encodeURIComponent(jid)}`,
        undefined,
        12_000
      );
      return res.url ?? undefined;
    },

    groupFetchAllParticipating: async (): Promise<Record<string, unknown>> => {
      const res = await sidecar.request<{ groups?: Record<string, unknown> }>(
        "GET",
        `${appPrefix}/groups`,
        undefined,
        25_000
      );
      return res.groups ?? {};
    },

    groupMetadata: async (jid: string): Promise<Record<string, unknown>> => {
      const res = await sidecar.request<{ group: Record<string, unknown> }>(
        "GET",
        `${appPrefix}/group-metadata?jid=${encodeURIComponent(jid)}`,
        undefined,
        18_000
      );
      return res.group;
    },

    addOrEditContact: async (
      jid: string,
      payload: {
        fullName?: string;
        firstName?: string;
        saveOnPrimaryAddressbook?: boolean;
        lidJid?: string;
      }
    ): Promise<void> => {
      await sidecar.request(
        "POST",
        `${appPrefix}/contact`,
        {
          action: "upsert",
          targetJid: jid,
          fullName: payload.fullName ?? "",
          firstName: payload.firstName ?? payload.fullName ?? "",
          saveOnPrimaryAddressbook: Boolean(payload.saveOnPrimaryAddressbook),
          lidJid: payload.lidJid ?? "",
        },
        18_000
      );
    },

    removeContact: async (jid: string): Promise<void> => {
      await sidecar.request(
        "POST",
        `${appPrefix}/contact`,
        { action: "remove", targetJid: jid },
        18_000
      );
    },

    addLabel: async (payload: {
      id?: string;
      name: string;
      color?: number;
      deleted?: boolean;
    }): Promise<void> => {
      await sidecar.request(
        "POST",
        `${appPrefix}/labels/edit`,
        {
          id: payload.id ?? "",
          name: payload.name,
          color: payload.color ?? 0,
          deleted: Boolean(payload.deleted),
        },
        18_000
      );
    },

    addChatLabel: async (jid: string, labelId: string): Promise<void> => {
      await sidecar.request(
        "POST",
        `${appPrefix}/labels/chat`,
        { jid, labelId, labeled: true },
        18_000
      );
    },

    removeChatLabel: async (jid: string, labelId: string): Promise<void> => {
      await sidecar.request(
        "POST",
        `${appPrefix}/labels/chat`,
        { jid, labelId, labeled: false },
        18_000
      );
    },

    resyncAppState: async (_collections: string[], force = false): Promise<void> => {
      const syncId = `resync-${accountId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const markerPromise = new Promise<void>((resolve) => {
        resyncWaiters.set(syncId, resolve);
      });
      try {
        await sidecar.request(
          "POST",
          `${appPrefix}/labels/resync`,
          { force, syncId },
          28_000
        );
        let fallbackTimer: NodeJS.Timeout | undefined;
        await Promise.race([
          markerPromise,
          new Promise<void>((resolve) => {
            fallbackTimer = setTimeout(resolve, 2_500);
            fallbackTimer.unref();
          }),
        ]);
        if (fallbackTimer) clearTimeout(fallbackTimer);
      } finally {
        resyncWaiters.delete(syncId);
      }
      await new Promise((r) => setTimeout(r, 30));
    },

    fetchMessageHistory: async (
      count: number,
      anchorKey: { remoteJid?: string | null; fromMe?: boolean | null; id?: string | null },
      tsMs: number
    ): Promise<void> => {
      await sidecar.request(
        "POST",
        `${appPrefix}/history/fetch`,
        {
          chatJid: anchorKey.remoteJid ?? "",
          fromMe: Boolean(anchorKey.fromMe),
          messageId: anchorKey.id ?? "0",
          timestampMs: tsMs,
          count,
        },
        18_000
      );
    },

    downloadMediaBuffer: async (msg: WAMessage): Promise<Buffer> => {
      const m = msg.message as (Record<string, unknown> & { [RAW_PROTO_MESSAGE_SYMBOL]?: unknown }) | undefined;
      const rawMessage = m?.[RAW_PROTO_MESSAGE_SYMBOL] ?? msg.message;
      if (!rawMessage) {
        throw new Error("Missing message payload for media download");
      }
      const res = await sidecar.request<{ dataBase64: string }>(
        "POST",
        `${appPrefix}/download-media`,
        { rawMessage },
        25_000
      );
      return Buffer.from(res.dataBase64, "base64");
    },

    requestPlaceholderResend: async (): Promise<void> => undefined,

    logout: async (): Promise<void> => {
      ended = true;
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      await sidecar.logoutAccount(accountId);
    },

    end: (): void => {
      ended = true;
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      void sidecar.request("POST", `${appPrefix}/disconnect`, {}, 5_000).catch(() => {});
    },
  };

  return socketObj as unknown as WhatsmeowSocketAdapter;
}
