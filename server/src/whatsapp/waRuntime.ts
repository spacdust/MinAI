import fs from "node:fs";
import path from "node:path";
import type { AuthenticationState, WASocket } from "@whiskeysockets/baileys";
import type { Server as SocketIOServer } from "socket.io";
import { env } from "../config/env.js";
import { accountRepo, type WaLabel } from "../database/repositories.js";
import { logger } from "../utils/logger.js";

export type WaConnectionStatus = "disconnected" | "connecting" | "qr" | "connected";
export type WaEngineType = "whatsmeow" | "baileys";

export interface WaStateSnapshot {
  accountId: number;
  status: WaConnectionStatus;
  engine?: WaEngineType | null;
  qr: string | null;
  pairingCode: string | null;
  phone: string | null;
  name: string | null;
}

export interface HistorySyncState {
  active: boolean;
  progress: number;
  isLatest: boolean;
  totalBytes: number;
  totalContacts: number;
  totalMessages: number;
  chunks: number;
  syncType: string;
}

export interface AccountRuntime {
  accountId: number;
  sock: WASocket | null;
  authKeysRef: AuthenticationState["keys"] | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  isStarting: boolean;
  reconnectAttempts: number;
  consecutive405Count: number;
  sentByBotIds: Set<string>;
  acceptedCallIds: Set<string>;
  callOfferTimestamps: Map<string, number>;
  pendingLabelAssocs: Map<string, Array<{ labelId: string; type: "add" | "remove" }>>;
  requestedSyncKeys: Map<string, number>;
  hasSyncedLabelsSinceConnect: boolean;
  hasProvisionedStandardLabelsSinceConnect: boolean;
  inFlightLabelSync: Promise<WaLabel[]> | null;
  pendingForcedLabelResync: boolean;
  resyncSnapshotAssocs: Set<string> | null;
  resyncSnapshotLabels: Set<string> | null;
  resyncSnapshotActiveLabelCount: number;
  resyncAssocEventsCount: number;
  resyncBlockedOrFailed: boolean;
  internalSnapshotUntilMs: number;
  pendingAssocPromises: Set<Promise<void>>;
  knownLidsByLeadId: Map<number, Set<string>>;
  appPendingLabelOps: Map<string, number>;
  connectedAtMs: number;
  rateLimitUntilMs: number;
  appStateBlockedUntilMs: number;
  lastAppStateEventAtMs: number;
  lastDisconnectLogAtMs: number;
  state: WaStateSnapshot;
  historySyncState: HistorySyncState;
  historySyncIdleTimer: ReturnType<typeof setTimeout> | null;
}

export const runtimes = new Map<number, AccountRuntime>();
export let ioRef: SocketIOServer | null = null;
export function setWaIoRef(io: SocketIOServer): void {
  ioRef = io;
}

export function createDefaultHistorySyncState(): HistorySyncState {
  return {
    active: false,
    progress: 0,
    isLatest: false,
    totalBytes: 0,
    totalContacts: 0,
    totalMessages: 0,
    chunks: 0,
    syncType: "",
  };
}

export const SCHEDULER_POST_CONNECT_WARMUP_MS = 45_000;

export function isWithinPostConnectWarmup(
  accountId = 1,
  warmupMs = SCHEDULER_POST_CONNECT_WARMUP_MS,
  nowMs = Date.now()
): boolean {
  const connectedAtMs = getRuntime(accountId).connectedAtMs;
  return connectedAtMs > 0 && nowMs - connectedAtMs < warmupMs;
}

export function getRuntime(accountId = 1): AccountRuntime {
  let rt = runtimes.get(accountId);
  if (!rt) {
    rt = {
      accountId,
      sock: null,
      authKeysRef: null,
      reconnectTimer: null,
      isStarting: false,
      reconnectAttempts: 0,
      consecutive405Count: 0,
      sentByBotIds: new Set<string>(),
      acceptedCallIds: new Set<string>(),
      callOfferTimestamps: new Map<string, number>(),
      pendingLabelAssocs: new Map<string, Array<{ labelId: string; type: "add" | "remove" }>>(),
      requestedSyncKeys: new Map<string, number>(),
      hasSyncedLabelsSinceConnect: false,
      hasProvisionedStandardLabelsSinceConnect: false,
      inFlightLabelSync: null,
      pendingForcedLabelResync: false,
      resyncSnapshotAssocs: null,
      resyncSnapshotLabels: null,
      resyncSnapshotActiveLabelCount: 0,
      resyncAssocEventsCount: 0,
      resyncBlockedOrFailed: false,
      internalSnapshotUntilMs: 0,
      pendingAssocPromises: new Set<Promise<void>>(),
      knownLidsByLeadId: new Map<number, Set<string>>(),
      appPendingLabelOps: new Map<string, number>(),
      connectedAtMs: 0,
      rateLimitUntilMs: 0,
      appStateBlockedUntilMs: 0,
      lastAppStateEventAtMs: 0,
      lastDisconnectLogAtMs: 0,
      state: {
        accountId,
        status: "disconnected",
        engine: null,
        qr: null,
        pairingCode: null,
        phone: null,
        name: null,
      },
      historySyncState: createDefaultHistorySyncState(),
      historySyncIdleTimer: null,
    };
    runtimes.set(accountId, rt);
  }
  return rt;
}

export function getHistorySyncState(accountId = 1): HistorySyncState {
  return { ...getRuntime(accountId).historySyncState };
}

export function resetHistorySyncState(rt: AccountRuntime): void {
  if (rt.historySyncIdleTimer) {
    clearTimeout(rt.historySyncIdleTimer);
    rt.historySyncIdleTimer = null;
  }
  rt.historySyncState = createDefaultHistorySyncState();
}

export function getAuthDir(accountId = 1): string {
  const baseDir = path.join(env.rootDir, "data", "auth_info_baileys");
  const accountDir = path.join(baseDir, `account-${accountId}`);

  // Auto-migrate legacy single-account session files into account-1 once
  if (accountId === 1 && fs.existsSync(baseDir) && !fs.existsSync(accountDir)) {
    const entries = fs.readdirSync(baseDir);
    const legacyFiles = entries.filter((name) => !name.startsWith("account-"));
    if (legacyFiles.length > 0) {
      fs.mkdirSync(accountDir, { recursive: true });
      for (const name of legacyFiles) {
        try {
          fs.renameSync(path.join(baseDir, name), path.join(accountDir, name));
        } catch (err) {
          logger.warn({ err, name }, "Failed to move legacy Baileys auth entry");
        }
      }
      logger.info({ moved: legacyFiles.length }, "Migrated legacy Baileys auth to account-1");
    }
  }

  return accountDir;
}

export function emitState(rt: AccountRuntime): void {
  if (!ioRef) return;
  ioRef.emit("wa:status", {
    accountId: rt.accountId,
    status: rt.state.status,
    engine: rt.state.engine ?? null,
    phone: rt.state.phone,
    name: rt.state.name,
    pairingCode: rt.state.pairingCode,
  });
  if (rt.state.status === "qr" && rt.state.qr) {
    ioRef.emit("wa:qr", { accountId: rt.accountId, qr: rt.state.qr });
  }
}

export function getWaState(accountId = 1): WaStateSnapshot {
  return { ...getRuntime(accountId).state };
}

export function isWaLabelSyncReady(accountId = 1): boolean {
  const rt = getRuntime(accountId);
  if (rt.state.status !== "connected") return false;
  if (rt.hasSyncedLabelsSinceConnect) return true;
  return rt.connectedAtMs > 0 && !isWithinPostConnectWarmup(accountId);
}

export function getAllWaStates(): WaStateSnapshot[] {
  return accountRepo.list().map((acc) => getWaState(acc.id));
}

export function getWaSocket(accountId = 1): WASocket | null {
  return getRuntime(accountId).sock;
}

export function markSentByBot(waMessageId: string | null | undefined, accountId = 1): void {
  if (!waMessageId) return;
  const rt = getRuntime(accountId);
  rt.sentByBotIds.add(waMessageId);
  if (rt.sentByBotIds.size > 1000) {
    const first = rt.sentByBotIds.values().next().value;
    if (first) rt.sentByBotIds.delete(first);
  }
}

export function wasSentByBot(waMessageId: string | null | undefined, accountId = 1): boolean {
  if (!waMessageId) return false;
  return getRuntime(accountId).sentByBotIds.has(waMessageId);
}

export function normalizeDeviceJid(jid: string): string {
  if (jid.endsWith("@s.whatsapp.net")) {
    return jid.replace(/:\d+@s\.whatsapp\.net$/, "@s.whatsapp.net");
  }
  return jid;
}

