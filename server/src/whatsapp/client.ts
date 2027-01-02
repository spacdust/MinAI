import fs from "node:fs";
import path from "node:path";
import { Boom } from "@hapi/boom";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  generateMessageIDV2,
  jidNormalizedUser,
  proto,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";
import type { Server as SocketIOServer } from "socket.io";
import {
  assertOutboundAutomationAllowed,
  type OutboundGuardContext,
} from "../automation/policyGate.js";
import { hasCorruptedLlmOutput } from "../llm/outputSanitizer.js";
import { env } from "../config/env.js";
import {
  accountRepo,
  crmRepo,
  historySyncRepo,
  labelRepo,
  leadRepo,
  messageRepo,
  orderRepo,
  settingsRepo,
  type HistorySyncContactInput,
  type HistorySyncMessageInput,
  type WaLabel,
} from "../database/repositories.js";
import { logActivity } from "../utils/activityLogger.js";
import { logger } from "../utils/logger.js";
import { extractPhoneFromJid, isPrivateUserJid } from "../utils/phone.js";
import { applyAutoLabelRules } from "./autoLabeler.js";
import {
  handleIncomingMessages,
  parseIncomingMessage,
  recoverRecentUnansweredLeads,
} from "./messageHandler.js";

import {
  createWhatsmeowSocket,
  getDefaultSidecarManager,
  isWhatsmeowBinaryAvailable,
  stopWhatsmeowSidecar,
  type WhatsmeowSocketAdapter,
} from "./whatsmeowBridge.js";
import { registerWaHistorySyncHandlers } from "./waHistorySync.js";
import { clearSqliteAuthState, useSqliteAuthState } from "./sqliteAuthState.js";
import {
  createDefaultHistorySyncState,
  emitState,
  getAllWaStates,
  getAuthDir,
  getHistorySyncState,
  getRuntime,
  getWaSocket,
  getWaState,
  ioRef,
  isWaLabelSyncReady,
  markSentByBot,
  normalizeDeviceJid,
  resetHistorySyncState,
  runtimes,
  setWaIoRef,
  wasSentByBot,
  type AccountRuntime,
  type HistorySyncState,
  type WaConnectionStatus,
  type WaStateSnapshot,
} from "./waRuntime.js";
import {
  ensureStandardWaLabels,
  getConfiguredStandardWaLabels,
  isNewOrderLabel,
  isOrderCompletionLabel,
  resyncWaLabels,
  STANDARD_WA_LABELS,
  startWaLabelSyncLoop,
  syncAssignChatLabel,
  syncCreateOrUpdateWaLabel,
  syncDeleteWaLabel,
} from "./waLabels.js";

export {
  ensureStandardWaLabels,
  getAllWaStates,
  getConfiguredStandardWaLabels,
  getHistorySyncState,
  getWaSocket,
  startWaLabelSyncLoop,
  getWaState,
  isNewOrderLabel,
  isOrderCompletionLabel,
  isWaLabelSyncReady,
  markSentByBot,
  normalizeDeviceJid,
  resyncWaLabels,
  STANDARD_WA_LABELS,
  syncAssignChatLabel,
  syncCreateOrUpdateWaLabel,
  syncDeleteWaLabel,
  wasSentByBot,
  type HistorySyncState,
  type WaConnectionStatus,
  type WaStateSnapshot,
};

const usyncMissCache = new Map<string, number>();
const USYNC_MISS_TTL_MS = 30 * 60 * 1000; // 30 menit negative-cache agar PN tanpa LID tidak ditembak USync ribuan kali

export async function resolveLidLocalOrNetwork(
  accountId: number,
  pnJid: string,
  allowNetworkUsync = false
): Promise<string | null> {
  const normalized = normalizeDeviceJid(pnJid);
  if (!normalized.endsWith("@s.whatsapp.net")) return null;
  const pnUser = normalized.split("@")[0]?.replace(/\D/g, "") ?? "";
  if (pnUser.length < 7) return null;

  const rt = getRuntime(accountId);
  if (rt.authKeysRef) {
    try {
      const stored = await rt.authKeysRef.get("lid-mapping", [pnUser]);
      const lidUser = stored[pnUser];
      if (typeof lidUser === "string" && lidUser.trim()) {
        return lidUser.includes("@") ? lidUser : `${lidUser}@lid`;
      }
    } catch {
      // ignore local auth read error
    }
  }

  if (!allowNetworkUsync || !rt.sock?.signalRepository?.lidMapping) {
    return null;
  }

  const cacheKey = `${accountId}:${pnUser}`;
  const missedAt = usyncMissCache.get(cacheKey);
  if (missedAt && Date.now() - missedAt < USYNC_MISS_TTL_MS) {
    return null;
  }

  try {
    const lid = await rt.sock.signalRepository.lidMapping.getLIDForPN(normalized);
    if (lid) {
      usyncMissCache.delete(cacheKey);
      return lid;
    }
    if (usyncMissCache.size > 5000) {
      const oldest = usyncMissCache.keys().next().value;
      if (oldest) usyncMissCache.delete(oldest);
    }
    usyncMissCache.set(cacheKey, Date.now());
  } catch {
    // ignore network USync failure
  }
  return null;
}

export async function resolveLeadChatKeys(
  accountId: number,
  jid: string,
  phone: string,
  opts?: { allowNetworkUsync?: boolean }
): Promise<string[]> {
  const keys = new Set<string>();
  if (jid) {
    keys.add(jid);
    keys.add(normalizeDeviceJid(jid));
  }
  const cleanPhone = phone.replace(/\D/g, "");
  if (cleanPhone.length >= 7) {
    keys.add(cleanPhone);
    keys.add(`${cleanPhone}@s.whatsapp.net`);
  }
  const allowNetwork = Boolean(opts?.allowNetworkUsync);
  if (jid.endsWith("@s.whatsapp.net")) {
    const lid = await resolveLidLocalOrNetwork(accountId, jid, allowNetwork);
    if (lid) keys.add(lid);
  } else if (cleanPhone.length >= 7) {
    const lid = await resolveLidLocalOrNetwork(accountId, `${cleanPhone}@s.whatsapp.net`, allowNetwork);
    if (lid) keys.add(lid);
  }
  if (cleanPhone.length >= 7) {
    const knownLead = leadRepo.findByPhone(cleanPhone, accountId);
    if (knownLead) {
      for (const knownLid of labelRepo.getLeadLids(accountId, knownLead.id)) {
        keys.add(knownLid);
      }
    }
  }
  return Array.from(keys);
}

export async function resolvePhoneNumber(
  jid: string,
  remoteJidAlt?: string | null,
  accountId = 1
): Promise<string> {
  if (jid.endsWith("@s.whatsapp.net")) {
    return extractPhoneFromJid(normalizeDeviceJid(jid));
  }
  if (remoteJidAlt && remoteJidAlt.endsWith("@s.whatsapp.net")) {
    return extractPhoneFromJid(normalizeDeviceJid(remoteJidAlt));
  }
  const rt = getRuntime(accountId);
  if (jid.endsWith("@lid") && rt.sock?.signalRepository?.lidMapping) {
    try {
      const pnJid = await rt.sock.signalRepository.lidMapping.getPNForLID(jid);
      if (pnJid) {
        return extractPhoneFromJid(normalizeDeviceJid(pnJid));
      }
    } catch {
      // Fallback to JID digits below
    }
  }
  return extractPhoneFromJid(jid);
}

const avatarRefreshCooldown = new Map<string, number>();
const AVATAR_REFRESH_TTL_MS = 6 * 60 * 60 * 1000; // 6 jam untuk kontak yang sudah punya avatar
const AVATAR_MISSING_TTL_MS = 60 * 60 * 1000; // 60 menit untuk kontak tanpa avatar / privasi tertutup (401/404)

export async function fetchProfilePictureUrl(jid: string, accountId = 1): Promise<string | null> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") return null;
  try {
    const url = await rt.sock.profilePictureUrl(jid, "preview");
    return url ?? null;
  } catch {
    return null;
  }
}

function isWaAvatarUrlExpired(url: string | null | undefined): boolean {
  if (!url) return false;
  const match = url.match(/[?&]oe=([0-9a-fA-F]+)/);
  if (!match) return false;
  const expSec = Number.parseInt(match[1], 16);
  if (!Number.isFinite(expSec)) return false;
  return expSec * 1000 < Date.now();
}

export async function maybeRefreshLeadAvatar(
  accountId: number,
  lead: { id: number; avatar_url: string | null },
  jid: string,
  io?: SocketIOServer | null
): Promise<void> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") return;

  const key = `${accountId}:${lead.id}`;
  const now = Date.now();
  const needsRefresh = !lead.avatar_url || isWaAvatarUrlExpired(lead.avatar_url);
  const ttl = needsRefresh ? AVATAR_MISSING_TTL_MS : AVATAR_REFRESH_TTL_MS;
  const lastChecked = avatarRefreshCooldown.get(key) ?? 0;
  if (now - lastChecked < ttl) return;
  avatarRefreshCooldown.set(key, now);

  try {
    const url = await rt.sock.profilePictureUrl(normalizeDeviceJid(jid), "preview");
    const nextUrl = url ?? null;
    if (nextUrl && nextUrl !== lead.avatar_url) {
      const updated = leadRepo.updateAvatarUrl(lead.id, nextUrl);
      if (updated) {
        const targetIo = io ?? ioRef;
        targetIo?.emit("lead:updated", {
          accountId,
          lead: { ...updated, labels: labelRepo.getForLead(lead.id) },
        });
      }
    }
  } catch (err) {
    const statusCode = (err as { output?: { statusCode?: number }; data?: number })?.output?.statusCode
      ?? (err as { data?: number })?.data;
    if ((statusCode === 404 || statusCode === 401) && lead.avatar_url) {
      const updated = leadRepo.updateAvatarUrl(lead.id, null);
      if (updated) {
        const targetIo = io ?? ioRef;
        targetIo?.emit("lead:updated", {
          accountId,
          lead: { ...updated, labels: labelRepo.getForLead(lead.id) },
        });
      }
    }
  }
}

export async function startAllWhatsApp(io: SocketIOServer): Promise<void> {
  setWaIoRef(io);
  const accounts = accountRepo.list();
  for (const acc of accounts) {
    void startWhatsApp(io, acc.id).catch((err) =>
      logger.error({ err, accountId: acc.id }, "Failed to start WhatsApp account on boot")
    );
  }
}

export async function hasUsableAppStateKey(accountId = 1): Promise<boolean> {
  const rt = getRuntime(accountId);
  // Allow isolated unit-test socket mocks that don't wire authKeysRef/authState
  if (!rt.authKeysRef || !rt.sock?.authState) return true;
  const myAppStateKeyId = rt.sock.authState.creds?.myAppStateKeyId;
  if (!myAppStateKeyId) return false;
  try {
    const res = await rt.authKeysRef.get("app-state-sync-key", [myAppStateKeyId]);
    return Boolean(res?.[myAppStateKeyId]?.keyData);
  } catch {
    return false;
  }
}

export async function requestMissingAppStateKeyForAccount(
  accountId: number,
  base64Key: string
): Promise<void> {
  const rt = getRuntime(accountId);
  await requestMissingAppStateKey(rt, base64Key);
}

const APP_STATE_KEY_REQUEST_COOLDOWN_MS = 60 * 60_000;
const APP_STATE_KEY_REQUEST_WARMUP_MS = 60_000;

async function requestMissingAppStateKey(rt: AccountRuntime, base64Key: string): Promise<void> {
  if (!rt.sock || rt.state.status !== "connected") return;
  const now = Date.now();
  if (rt.connectedAtMs <= 0 || now - rt.connectedAtMs < APP_STATE_KEY_REQUEST_WARMUP_MS) return;
  if (rt.rateLimitUntilMs > now) return;
  const meId = rt.sock.authState?.creds?.me?.id;
  if (!meId) return;

  const lastRequested = rt.requestedSyncKeys.get(base64Key) ?? 0;
  if (now - lastRequested < APP_STATE_KEY_REQUEST_COOLDOWN_MS) return;
  rt.requestedSyncKeys.set(base64Key, now);

  try {
    const keyBytes = Buffer.from(base64Key, "base64");
    await rt.sock.relayMessage(
      jidNormalizedUser(meId),
      {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.APP_STATE_SYNC_KEY_REQUEST,
          appStateSyncKeyRequest: {
            keyIds: [{ keyId: keyBytes }],
          },
        },
      },
      {
        additionalAttributes: {
          category: "peer",
          push_priority: "high_force",
        },
        additionalNodes: [
          {
            tag: "meta",
            attrs: { appdata: "default" },
          },
        ],
      }
    );
    logger.info(
      { accountId: rt.accountId, keyId: base64Key },
      "Requested missing app-state sync key from primary device"
    );
  } catch (err) {
    logger.debug({ err, accountId: rt.accountId, keyId: base64Key }, "Failed to request app-state key");
  }
}

function createBaileysLogger(
  rt: AccountRuntime,
  base: ReturnType<typeof logger.child>
): ReturnType<typeof logger.child> {
  const inspectLogArgs = (args: unknown[]) => {
    for (const arg of args) {
      const text =
        typeof arg === "string"
          ? arg
          : arg && typeof arg === "object"
            ? JSON.stringify(arg)
            : "";
      if (!text) continue;
      if (
        text.includes("forcing snapshot retry") ||
        text.includes("retrying with snapshot") ||
        text.includes("restored state of regular from snapshot")
      ) {
        rt.internalSnapshotUntilMs = Date.now() + 8_000;
      }
      if (
        text.includes("blocked on missing key") ||
        text.includes("failed to sync regular") ||
        text.includes("HMAC index verification failed") ||
        text.includes("failed to find key")
      ) {
        rt.appStateBlockedUntilMs = Math.max(rt.appStateBlockedUntilMs, Date.now() + 2 * 60_000);
        if (rt.resyncSnapshotAssocs !== null) {
          rt.resyncBlockedOrFailed = true;
        }
      }
      const matches = text.matchAll(/failed to find key \\?"([A-Za-z0-9+/=]+)\\?"/g);
      for (const m of matches) {
        if (m[1]) {
          void requestMissingAppStateKey(rt, m[1]);
        }
      }
    }
  };

  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === "info" || prop === "warn" || prop === "error") {
        return (...args: unknown[]) => {
          inspectLogArgs(args);
          return (target[prop] as (...a: unknown[]) => void).apply(target, args);
        };
      }
      if (prop === "child") {
        return (
          bindings: Parameters<typeof target.child>[0],
          options?: Parameters<typeof target.child>[1]
        ) => createBaileysLogger(rt, target.child(bindings, options));
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

export function getEffectiveWaEngine(accountId = 1): "whatsmeow" | "baileys" {
  const configured = (settingsRepo.get("wa_engine", accountId) ?? "").trim().toLowerCase();
  if (configured === "baileys") return "baileys";
  if (configured === "whatsmeow") {
    return isWhatsmeowBinaryAvailable() ? "whatsmeow" : "baileys";
  }
  if (env.waEngine === "baileys") return "baileys";
  if (isWhatsmeowBinaryAvailable()) return "whatsmeow";
  return "baileys";
}

export function switchWaEngine(
  accountId: number,
  targetEngine: "whatsmeow" | "baileys",
  io?: SocketIOServer,
  reconnect = true
): {
  accountId: number;
  configuredEngine: "whatsmeow" | "baileys";
  effectiveEngine: "whatsmeow" | "baileys";
  whatsmeowReady: boolean;
} {
  const whatsmeowReady = isWhatsmeowBinaryAvailable();
  if (targetEngine === "whatsmeow" && !whatsmeowReady) {
    throw new Error(
      "Binary wa-sidecar belum tersedia di server. Pastikan Go >= 1.24 terpasang dan jalankan build terlebih dahulu."
    );
  }
  const rt = getRuntime(accountId);
  const currentEngine = rt.state.engine ?? getEffectiveWaEngine(accountId);
  if (rt.state.status === "connected" && targetEngine !== currentEngine) {
    const lockErr = new Error(
      "Putuskan koneksi WhatsApp terlebih dahulu sebelum mengganti WhatsApp engine."
    ) as Error & { statusCode?: number };
    lockErr.statusCode = 409;
    throw lockErr;
  }
  settingsRepo.set("wa_engine", targetEngine, accountId);
  rt.state.engine = targetEngine;
  if (io) setWaIoRef(io);
  emitState(rt);

  if (reconnect && ioRef) {
    void startWhatsApp(ioRef, accountId, true);
  }
  return {
    accountId,
    configuredEngine: targetEngine,
    effectiveEngine: targetEngine,
    whatsmeowReady,
  };
}

export async function startWhatsApp(
  io: SocketIOServer,
  accountId = 1,
  forceRestart = false
): Promise<void> {
  setWaIoRef(io);
  const rt = getRuntime(accountId);
  if (forceRestart) {
    rt.reconnectAttempts = 0;
    rt.consecutive405Count = 0;
    rt.isStarting = false;
    if (rt.sock) {
      try {
        rt.sock.end(undefined);
      } catch {
        // ignore
      }
      rt.sock = null;
    }
  }
  if (rt.isStarting) return;
  if (!forceRestart && rt.sock && rt.state.status !== "disconnected") return;
  rt.isStarting = true;

  if (rt.reconnectTimer) {
    clearTimeout(rt.reconnectTimer);
    rt.reconnectTimer = null;
  }
  if (rt.historySyncIdleTimer) {
    clearTimeout(rt.historySyncIdleTimer);
    rt.historySyncIdleTimer = null;
  }

  try {
    const authDir = getAuthDir(accountId);
    const activeEngine = getEffectiveWaEngine(accountId);

    rt.state.status = "connecting";
    rt.state.engine = activeEngine;
    rt.state.qr = null;
    rt.state.pairingCode = null;
    emitState(rt);

    const syncFullHistory = settingsRepo.get("sync_full_history", accountId) !== "false";
    let saveCreds: (() => Promise<void>) | null = null;
    let wmSocket: WhatsmeowSocketAdapter | null = null;
    let socket: WASocket;

    if (activeEngine === "whatsmeow") {
      if (!accountRepo.findById(accountId) || !rt.isStarting) {
        rt.isStarting = false;
        rt.state.status = "disconnected";
        emitState(rt);
        return;
      }
      rt.authKeysRef = null;
      wmSocket = createWhatsmeowSocket({
        accountId,
        onRateLimitHit: (durationMs) => {
          rt.rateLimitUntilMs = Math.max(rt.rateLimitUntilMs, Date.now() + durationMs);
        },
        onAppStateError: () => {
          rt.resyncBlockedOrFailed = true;
          rt.appStateBlockedUntilMs = Math.max(rt.appStateBlockedUntilMs, Date.now() + 2 * 60_000);
        },
      });
      socket = wmSocket;
    } else {
      const sqliteAuth = await useSqliteAuthState(accountId, authDir);
      saveCreds = sqliteAuth.saveCreds;
      rt.authKeysRef = sqliteAuth.state.keys;
      let version: [number, number, number] = [2, 3000, 1027934701];
      try {
        const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
          Promise.race([
            p,
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
          ]);
        const waWeb = await withTimeout(fetchLatestWaWebVersion({}), 4000);
        if (waWeb.version && waWeb.isLatest) {
          version = waWeb.version;
        } else {
          version = (await withTimeout(fetchLatestBaileysVersion(), 4000)).version;
        }
      } catch {
        try {
          version = (await fetchLatestBaileysVersion()).version;
        } catch {
          // keep fallback version
        }
      }

      // Abort if account was deleted or logged out while awaiting version/auth
      if (!accountRepo.findById(accountId) || !rt.isStarting) {
        rt.isStarting = false;
        rt.state.status = "disconnected";
        emitState(rt);
        return;
      }

      socket = makeWASocket({
        version,
        auth: sqliteAuth.state,
        browser: Browsers.appropriate("Chrome"),
        logger: createBaileysLogger(rt, logger.child({ module: "baileys", accountId }, { level: "warn" })),
        markOnlineOnConnect: false,
        syncFullHistory,
        shouldSyncHistoryMessage: () => syncFullHistory,
        shouldIgnoreJid: (jid: string) =>
          jid === "status@broadcast" || jid.endsWith("@newsletter") || jid.endsWith("@broadcast"),
        appStateMacVerification: {
          patch: false,
          snapshot: false,
        },
        getMessage: async (key) => {
          if (!key.id) return undefined;
          const found = messageRepo.findByWaMessageId(key.id, accountId);
          if (!found) return undefined;
          return { conversation: found.content || "" };
        },
      });
    }

    rt.sock = socket;

    socket.ev.on("creds.update", (credsPatch) => {
      if (rt.sock !== socket) return;
      if (saveCreds) {
        void saveCreds().catch((err) => {
          logger.debug({ err, accountId }, "saveCreds skipped");
        });
      }
      if (
        (credsPatch.myAppStateKeyId || credsPatch.accountSyncCounter) &&
        rt.state.status === "connected" &&
        !rt.hasSyncedLabelsSinceConnect
      ) {
        logger.info({ accountId }, "App state sync key/counter updated — syncing WA labels");
        void resyncWaLabels(accountId).catch((err) => {
          logger.debug({ err, accountId }, "Post-creds WA label sync failed");
        });
      }
    });

    socket.ev.on("connection.update", (update) => {
      if (rt.sock !== socket) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        rt.reconnectAttempts = 0;
        rt.consecutive405Count = 0;
        rt.state.status = "qr";
        rt.state.qr = qr;
        emitState(rt);
        logger.info({ accountId }, "WhatsApp QR code generated (scan via Dashboard)");
      }

      if ((connection as string) === "connecting") {
        rt.state.status = "connecting";
        rt.state.qr = null;
        emitState(rt);
      }

      if (connection === "open") {
        rt.reconnectAttempts = 0;
        rt.consecutive405Count = 0;
        rt.hasSyncedLabelsSinceConnect = false;
        rt.hasProvisionedStandardLabelsSinceConnect = false;
        rt.requestedSyncKeys.clear();
        rt.appStateBlockedUntilMs = 0;
        rt.connectedAtMs = Date.now();
        rt.rateLimitUntilMs = 0;
        rt.state.status = "connected";
        rt.state.qr = null;
        rt.state.pairingCode = null;
        const userId = socket.user?.id ?? "";
        rt.state.phone = userId.split(":")[0]?.split("@")[0] ?? null;
        rt.state.name = socket.user?.name ?? null;
        emitState(rt);
        logger.info({ accountId, phone: rt.state.phone, name: rt.state.name }, "WhatsApp connected");

        const lastCatchUpRaw = Number(settingsRepo.get("last_wa_history_catchup_at", accountId) ?? 0);
        const sinceLastCatchUpMs =
          Number.isFinite(lastCatchUpRaw) && lastCatchUpRaw > 0
            ? Date.now() - lastCatchUpRaw
            : Infinity;
        const skipHeavyBootSync = sinceLastCatchUpMs >= 0 && sinceLastCatchUpMs < 5 * 60_000;

        setTimeout(() => {
          if (rt.sock !== socket || rt.state.status !== "connected" || !ioRef) return;
          if (!skipHeavyBootSync) {
            const catchHours = sinceLastCatchUpMs < 30 * 60_000 ? 4 : 24;
            const catchLimit = sinceLastCatchUpMs < 30 * 60_000 ? 10 : 20;
            settingsRepo.set("last_wa_history_catchup_at", String(Date.now()), accountId);
            void catchUpRecentLeadsHistory(accountId, socket, catchHours, catchLimit).catch((err) =>
              logger.warn({ err, accountId }, "Reconnect catch-up history sync failed")
            );
          } else {
            logger.debug(
              { accountId, sinceLastCatchUpMs },
              "Skipping heavy boot history catch-up (cooldown < 5m active)"
            );
          }
          void recoverRecentUnansweredLeads(accountId, ioRef, 15).catch((err) =>
            logger.warn({ err, accountId }, "Recover recent unanswered leads failed")
          );
        }, 4500);

        setTimeout(() => {
          if (rt.sock !== socket || rt.state.status !== "connected") return;
          void resyncWaLabels(accountId)
            .catch((err) => logger.warn({ err, accountId }, "Initial WA labels resync failed"))
            .finally(() => {
              // Tunggu 90 detik pasca-connect sebelum memeriksa auto-provision label standar agar key app-state stabil
              setTimeout(() => {
                if (
                  rt.sock !== socket ||
                  rt.state.status !== "connected" ||
                  rt.resyncBlockedOrFailed ||
                  rt.appStateBlockedUntilMs > Date.now()
                ) {
                  return;
                }
                void ensureStandardWaLabels(accountId).catch((err) =>
                  logger.warn({ err, accountId }, "Ensure standard WA labels failed")
                );
              }, 90_000);
            });
        }, 5000);

        // Backfill missing or expired avatar_url for recent leads (up to 10 per connect, skipped during rapid restarts)
        if (!skipHeavyBootSync) {
          setTimeout(() => {
            if (rt.sock !== socket || rt.state.status !== "connected") return;
            void (async () => {
              const missing = leadRepo
                .listAll(80, accountId)
                .filter((l) => !l.avatar_url || isWaAvatarUrlExpired(l.avatar_url))
                .slice(0, 10);
              for (const l of missing) {
                if (rt.sock !== socket || rt.state.status !== "connected") break;
                await maybeRefreshLeadAvatar(accountId, l, l.jid, ioRef);
              }
            })();
          }, 12_000);
        }
      }

      if (connection === "close") {
        const boomErr = lastDisconnect?.error as Boom | undefined;
        const statusCode = boomErr?.output?.statusCode;
        const errorMessage = boomErr?.message ?? "";
        const errData = boomErr?.data as { tag?: string; attrs?: { reason?: string; code?: string } } | undefined;
        const streamReason = errData?.attrs?.reason || errData?.tag || "";
        const wasConnected = rt.state.status === "connected";

        if (statusCode === 405) {
          rt.consecutive405Count += 1;
        } else {
          rt.consecutive405Count = 0;
        }

        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        const tooMany405 = rt.consecutive405Count >= 3;
        const isQrTimeout = statusCode === 408 && /qr refs/i.test(errorMessage);
        const shouldReconnect = !isLoggedOut && !tooMany405 && !isQrTimeout;

        rt.sock = null;
        rt.hasSyncedLabelsSinceConnect = false;
        rt.connectedAtMs = 0;
        rt.state.status = "disconnected";
        rt.state.qr = null;
        rt.state.pairingCode = null;
        rt.state.phone = null;
        rt.state.name = null;
        emitState(rt);

        logger.warn(
          {
            accountId,
            statusCode,
            streamReason,
            errorMessage,
            shouldReconnect,
            consecutive405Count: rt.consecutive405Count,
          },
          "WhatsApp connection closed"
        );

        const nowMs = Date.now();
        const isCriticalDisconnect =
          isLoggedOut || tooMany405 || statusCode === 440 || statusCode === 403;
        if (
          isCriticalDisconnect ||
          (wasConnected && nowMs - rt.lastDisconnectLogAtMs >= 120_000)
        ) {
          rt.lastDisconnectLogAtMs = nowMs;
          const detailParts = [
            statusCode !== undefined ? `kode ${statusCode}` : "",
            streamReason ? `reason=${streamReason}` : "",
            errorMessage || "",
          ].filter(Boolean);
          logActivity({
            accountId,
            actor: "system",
            category: "wa",
            action: isLoggedOut ? "wa_logged_out_remote" : "wa_disconnect",
            summary: isLoggedOut
              ? `WhatsApp ter-logout oleh server/HP Utama (${detailParts.join(" • ") || "401"})`
              : `Koneksi WhatsApp terputus (${detailParts.join(" • ") || "unknown"})`,
          });
        }

        if (shouldReconnect && ioRef) {
          rt.reconnectAttempts += 1;
          const baseDelay =
            statusCode === DisconnectReason.connectionReplaced
              ? 15_000
              : 3000 * Math.pow(2, Math.min(rt.reconnectAttempts - 1, 3));
          const delayMs = Math.min(45_000, baseDelay);
          rt.reconnectTimer = setTimeout(() => {
            void startWhatsApp(ioRef!, accountId);
          }, delayMs);
        } else if (isLoggedOut) {
          clearSqliteAuthState(accountId);
          fs.rmSync(authDir, { recursive: true, force: true });
          logger.warn({ accountId }, "WhatsApp logged out, SQLite auth state cleared");
        } else if (isQrTimeout) {
          logger.info(
            { accountId },
            "Waktu scan QR habis (belum ada yang scan). Auto-reconnect dihentikan agar terminal bersih — klik Hubungkan / Scan QR lagi saat siap."
          );
        } else if (tooMany405) {
          logger.error(
            { accountId },
            "WhatsApp terus menolak koneksi (405). Hentikan auto-reconnect — silakan klik 'Buat QR & Hubungkan' ulang atau gunakan Pairing Code."
          );
        }
      }
    });

    socket.ev.on("messages.upsert", async ({ messages, type }) => {
      if (rt.sock !== socket) return;
      if (type !== "notify" && type !== "append") return;
      await handleIncomingMessages(
        messages as WAMessage[],
        io,
        accountId,
        type === "append" ? "append" : "notify"
      );
    });

    socket.ev.on("messages.update", async (updates) => {
      if (rt.sock !== socket) return;
      for (const item of updates) {
        try {
        const waMsgId = item.key?.id;
        if (!waMsgId) continue;
        const upd = item.update as {
          messageStubType?: number | null;
          message?: proto.IMessage | null;
          status?: number | null;
        };

        const protoMsg = upd.message?.protocolMessage;
        const isRevoked =
          upd.messageStubType === proto.WebMessageInfo.StubType.REVOKE ||
          protoMsg?.type === proto.Message.ProtocolMessage.Type.REVOKE;

        if (isRevoked) {
          const targetId = protoMsg?.key?.id || waMsgId;
          const updated = messageRepo.markDeletedByWaId(targetId, accountId);
          if (updated) {
            io.emit("chat:message_updated", { accountId, leadId: updated.lead_id, message: updated });
          }
          continue;
        }

        const editedInner =
          upd.message?.editedMessage?.message ?? protoMsg?.editedMessage;
        if (editedInner) {
          const newText = (
            editedInner.conversation ??
            editedInner.extendedTextMessage?.text ??
            editedInner.imageMessage?.caption ??
            editedInner.videoMessage?.caption ??
            ""
          ).trim();
          if (newText) {
            const targetId = protoMsg?.key?.id || waMsgId;
            const updated = messageRepo.updateContentByWaId(targetId, accountId, newText);
            if (updated) {
              io.emit("chat:message_updated", { accountId, leadId: updated.lead_id, message: updated });
            }
          }
          continue;
        }

        // Recover decrypted messages delivered via messages.update after initial CIPHERTEXT retry
        if (
          upd.message &&
          !upd.message.protocolMessage &&
          !upd.message.reactionMessage &&
          item.key?.remoteJid &&
          !messageRepo.findByWaMessageId(waMsgId, accountId)
        ) {
          await handleIncomingMessages(
            [
              {
                key: item.key,
                message: upd.message,
                messageTimestamp: Math.floor(Date.now() / 1000),
              } as WAMessage,
            ],
            io,
            accountId,
            "notify"
          );
        }

        if (typeof upd.status === "number") {
          const mappedAck =
            upd.status >= 4 ? 3 : upd.status === 3 ? 2 : upd.status === 2 ? 1 : 0;
          if (mappedAck > 0) {
            const updated = messageRepo.updateAckByWaId(waMsgId, accountId, mappedAck);
            if (updated) {
              io.emit("chat:message_updated", { accountId, leadId: updated.lead_id, message: updated });
            }
          }
        }
        } catch (err) {
          logger.warn({ err, accountId, waMsgId: item.key?.id }, "Failed to process messages.update item");
        }
      }
    });

    socket.ev.on("presence.update", ({ id, presences }) => {
      if (rt.sock !== socket || !id || !isPrivateUserJid(id)) return;
      const values = Object.values(presences ?? {});
      if (values.length === 0) return;
      const latest = values[0]?.lastKnownPresence;
      const phone = extractPhoneFromJid(id);
      const lead =
        leadRepo.findByJid(id, accountId) ??
        (phone ? leadRepo.findByPhone(phone, accountId) : undefined);
      if (!lead) return;
      io.emit("chat:presence", {
        accountId,
        leadId: lead.id,
        jid: id,
        isTyping: latest === "composing",
        isRecording: latest === "recording",
      });
    });

    const toSqliteUtc = (ts: unknown): string | null => {
      const sec = Number(ts ?? 0);
      if (!Number.isFinite(sec) || sec <= 0) return null;
      const ms = sec > 1e12 ? sec : sec * 1000;
      return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
    };

    const resolveCanonicalJidAndPhone = async (
      jid: string,
      altPnJid?: string | null,
      localLidMap?: Map<string, string>
    ): Promise<{ jid: string; phone: string }> => {
      if (jid.endsWith("@s.whatsapp.net")) {
        const cleanJid = normalizeDeviceJid(jid);
        return { jid: cleanJid, phone: extractPhoneFromJid(cleanJid) };
      }
      if (altPnJid && altPnJid.endsWith("@s.whatsapp.net")) {
        const cleanAlt = normalizeDeviceJid(altPnJid);
        return { jid: cleanAlt, phone: extractPhoneFromJid(cleanAlt) };
      }
      if (jid.endsWith("@lid")) {
        const fromLocal = localLidMap?.get(jid);
        if (fromLocal && fromLocal.endsWith("@s.whatsapp.net")) {
          return { jid: fromLocal, phone: extractPhoneFromJid(fromLocal) };
        }
        const lidLead = labelRepo.findLeadByLid(accountId, jid);
        if (lidLead && lidLead.phone && lidLead.phone.length >= 7 && lidLead.phone.length <= 14) {
          return {
            jid: lidLead.jid.endsWith("@s.whatsapp.net")
              ? lidLead.jid
              : `${lidLead.phone}@s.whatsapp.net`,
            phone: lidLead.phone,
          };
        }
        if (rt.sock?.signalRepository?.lidMapping) {
          try {
            const pn = await rt.sock.signalRepository.lidMapping.getPNForLID(jid);
            if (pn) {
              const digits = extractPhoneFromJid(pn);
              if (digits.length >= 7) {
                return { jid: `${digits}@s.whatsapp.net`, phone: digits };
              }
            }
          } catch {
            // fallback below
          }
        }
      }
      return { jid, phone: extractPhoneFromJid(jid) };
    };

    const resolveContactInput = async (
      c: {
        id: string;
        lid?: string;
        phoneNumber?: string;
        name?: string;
        notify?: string;
        verifiedName?: string;
      },
      opts: { markSaved: boolean; localLidMap?: Map<string, string> }
    ): Promise<HistorySyncContactInput | null> => {
      if (!c.id || !isPrivateUserJid(c.id)) return null;
      const altPn = c.phoneNumber ? `${extractPhoneFromJid(c.phoneNumber)}@s.whatsapp.net` : null;
      const canonical = await resolveCanonicalJidAndPhone(c.id, altPn, opts.localLidMap);
      if (!canonical.phone || canonical.phone.length < 7) return null;
      return {
        jid: canonical.jid,
        phone: canonical.phone,
        pushName: c.notify || c.verifiedName || (!opts.markSaved ? c.name : null) || null,
        customName: opts.markSaved ? c.name || null : null,
        contactSaved: opts.markSaved && Boolean(c.name?.trim()),
      };
    };

    registerWaHistorySyncHandlers(socket, rt, io, accountId, {
      toSqliteUtc,
      resolveCanonicalJidAndPhone,
      resolveContactInput,
    });

    socket.ev.on("labels.edit", (label) => {
      if (rt.sock !== socket) return;
      rt.lastAppStateEventAtMs = Date.now();
      if (rt.resyncSnapshotLabels !== null) {
        rt.resyncSnapshotLabels.add(label.id);
        if (!label.deleted) {
          rt.resyncSnapshotActiveLabelCount += 1;
        }
      }
      labelRepo.upsert({
        accountId,
        id: label.id,
        name: label.name,
        color: label.color ?? 0,
        deleted: Boolean(label.deleted),
      });
      if (label.deleted) {
        const affectedLeadIds = labelRepo.purgeLabelAssignments(accountId, label.id);
        for (const leadId of affectedLeadIds) {
          const lead = leadRepo.findById(leadId);
          if (lead) {
            io.emit("lead:updated", {
              accountId,
              lead: { ...lead, labels: labelRepo.getForLead(lead.id) },
            });
          }
        }
      }
      io.emit("labels:updated", { accountId, labels: labelRepo.listActive(accountId) });
      logger.debug({ accountId, labelId: label.id, name: label.name }, "WA label synced");
    });

    socket.ev.on("labels.association", ({ association, type }) => {
      if (rt.sock !== socket) return;
      if (association.type !== "label_jid") return;
      rt.lastAppStateEventAtMs = Date.now();
      if (rt.resyncSnapshotAssocs !== null) {
        rt.resyncAssocEventsCount += 1;
      }
      const isInternalSnapshot = rt.internalSnapshotUntilMs > Date.now();
      if ((rt.resyncSnapshotAssocs !== null || isInternalSnapshot) && type !== "add") {
        // Ignore labeled:false tombstones during full snapshot replay or internal Baileys snapshot fallback:
        // a chat can hold an active `add` on PN (@s.whatsapp.net) and a stale `remove`
        // tombstone on @lid (or vice versa). Skipping `remove` during replay prevents
        // tombstones from wiping active sibling labels, while reconcileAccountChatLabels()
        // still removes any chat-label pair with zero `add` entries at the end of resync.
        return;
      }
      const task = (async () => {
        const canonical = await resolveCanonicalJidAndPhone(association.chatId);
        const expandedKeys = await resolveLeadChatKeys(
          accountId,
          canonical.jid || association.chatId,
          canonical.phone
        );
        const chatKeys = Array.from(
          new Set(
            [
              association.chatId,
              normalizeDeviceJid(association.chatId),
              canonical.jid,
              canonical.phone.length >= 7 ? canonical.phone : "",
              ...expandedKeys,
            ].filter(Boolean)
          )
        );
        if (type === "add") {
          const labelMeta = labelRepo.findById(association.labelId, accountId);
          if (labelMeta?.deleted) {
            return;
          }
          if (rt.resyncSnapshotAssocs !== null) {
            for (const key of chatKeys) {
              rt.resyncSnapshotAssocs.add(`${key}|${association.labelId}`);
            }
          }
          labelRepo.upsertChatLabelMapping(accountId, chatKeys, association.labelId);
        } else {
          labelRepo.removeChatLabelMapping(accountId, chatKeys, association.labelId);
        }

        const lead =
          leadRepo.findByJid(association.chatId, accountId) ??
          leadRepo.findByJid(canonical.jid, accountId) ??
          (canonical.phone.length >= 7 ? leadRepo.findByPhone(canonical.phone, accountId) : undefined);

        if (!lead) {
          const key = canonical.phone.length >= 7 ? canonical.phone : canonical.jid;
          const list = rt.pendingLabelAssocs.get(key) ?? [];
          list.push({ labelId: association.labelId, type: type === "add" ? "add" : "remove" });
          rt.pendingLabelAssocs.set(key, list);
          return;
        }

        const lidSet = rt.knownLidsByLeadId.get(lead.id) ?? new Set<string>();
        for (const candidate of [association.chatId, normalizeDeviceJid(association.chatId), canonical.jid]) {
          if (candidate.endsWith("@lid")) {
            lidSet.add(candidate);
            labelRepo.recordLeadLid(accountId, lead.id, candidate);
          }
        }
        if (lidSet.size > 0) rt.knownLidsByLeadId.set(lead.id, lidSet);

        const hadLabelBefore = labelRepo
          .getForLead(lead.id)
          .some((l) => l.id === association.labelId);
        const isResyncReplay = rt.resyncSnapshotAssocs !== null;
        let siblingJidsToClear: string[] = [];

        if (type === "add") {
          labelRepo.attachToLead(lead.id, association.labelId, accountId);
          const addedLabel = labelRepo.listActive(accountId).find((l) => l.id === association.labelId);
          if (addedLabel && lead.status !== "HISTORY_CHAT" && lead.status !== "WHITELIST" && !lead.jid.endsWith("@g.us")) {
            crmRepo.enrollOnTriggerLabel(lead, addedLabel.name);
            io.emit("crm:updated", { accountId, phone: lead.phone });
          }
          if (
            addedLabel &&
            lead.status !== "WHITELIST" &&
            !lead.jid.endsWith("@g.us") &&
            isOrderCompletionLabel(addedLabel.name, accountId) &&
            ["NEW_LEAD", "ASKING", "INTERESTED", "CLOSING"].includes(lead.status) &&
            (!isResyncReplay || lead.status === "CLOSING" || orderRepo.countForLead(lead.id) > 0)
          ) {
            leadRepo.updateStatus(lead.id, "ORDERED");
            if (!isResyncReplay) {
              await applyAutoLabelRules(lead.id, "on_status", { status: "ORDERED" });
            }
          }
          if (addedLabel && !isResyncReplay && !hadLabelBefore && lead.status !== "WHITELIST" && !lead.jid.endsWith("@g.us")) {
            if (isOrderCompletionLabel(addedLabel.name, accountId)) {
              const confirmed = orderRepo.confirmPendingForLead(lead.id);
              for (const ord of confirmed) {
                io.emit("order:updated", { accountId, order: ord });
              }
            }
            void applyAutoLabelRules(lead.id, "on_label_assigned", { labelName: addedLabel.name });
          }
        } else {
          const cleanLeadPhone = lead.phone.replace(/\D/g, "");
          const removeKeys = Array.from(
            new Set(
              [
                ...chatKeys,
                lead.jid,
                normalizeDeviceJid(lead.jid),
                lead.phone,
                cleanLeadPhone,
                cleanLeadPhone.length >= 7 ? `${cleanLeadPhone}@s.whatsapp.net` : "",
                ...labelRepo.getLeadLids(accountId, lead.id),
                ...(rt.knownLidsByLeadId.get(lead.id) ?? []),
              ].filter(Boolean)
            )
          );
          const normalizedSourceJid = normalizeDeviceJid(association.chatId);
          siblingJidsToClear = removeKeys.filter(
            (k) =>
              (k.endsWith("@s.whatsapp.net") || k.endsWith("@lid")) &&
              !k.includes(":") &&
              k !== normalizedSourceJid
          );
          labelRepo.removeChatLabelMapping(accountId, removeKeys, association.labelId);
          labelRepo.detachFromLead(lead.id, association.labelId, accountId);
          const removedLabel = labelRepo.findById(association.labelId, accountId);
          if (removedLabel && crmRepo.unenrollOnTriggerLabel(lead, removedLabel.name)) {
            io.emit("crm:updated", { accountId, phone: lead.phone });
          }
          if (
            removedLabel &&
            !isResyncReplay &&
            (rt.appPendingLabelOps.get(`${lead.id}|${association.labelId}`) ?? 0) <= Date.now() &&
            isNewOrderLabel(removedLabel.name, accountId)
          ) {
            const remainingLabels = labelRepo.getForLead(lead.id);
            const hasCompletion = remainingLabels.some((lb) =>
              isOrderCompletionLabel(lb.name, accountId)
            );
            if (!hasCompletion) {
              const cancelled = orderRepo.cancelPendingForLead(lead.id);
              for (const ord of cancelled) {
                io.emit("order:updated", { accountId, order: ord });
              }
              if (
                cancelled.length > 0 &&
                lead.status === "CLOSING" &&
                orderRepo.countForLead(lead.id) === 0
              ) {
                leadRepo.updateStatus(lead.id, "INTERESTED");
              }
            }
          }
        }
        const labels = labelRepo.getForLead(lead.id);
        io.emit("lead:updated", { accountId, lead: { ...lead, labels } });
        const labelActuallyChanged = type === "add" ? !hadLabelBefore : hadLabelBefore;
        const isAppInitiated = (rt.appPendingLabelOps.get(`${lead.id}|${association.labelId}`) ?? 0) > Date.now();
        if (!isResyncReplay && labelActuallyChanged && !isAppInitiated) {
          if (type === "remove" && siblingJidsToClear.length > 0 && rt.sock === socket) {
            // Propagate manual device unlabel across @lid / PN aliases so WA app-state
            // does not resurrect the label on the next resync.
            rt.appPendingLabelOps.set(`${lead.id}|${association.labelId}`, Date.now() + 8_000);
            void (async () => {
              for (const siblingJid of siblingJidsToClear) {
                if (rt.sock !== socket || rt.state.status !== "connected") break;
                try {
                  await socket.removeChatLabel(siblingJid, association.labelId);
                } catch {
                  // ignore individual alias failure
                }
              }
            })();
          }
          const changedLabel = labelRepo.findById(association.labelId, accountId);
          logActivity({
            accountId,
            actor: "device",
            category: "label",
            action: type === "add" ? "wa_label_assoc_add" : "wa_label_assoc_remove",
            summary: `HP Utama ${type === "add" ? "menambah" : "menghapus"} label "${changedLabel?.name || association.labelId}" pada ${lead.custom_name || lead.push_name || lead.phone}`,
            target: lead.phone,
          });
        }
      })().finally(() => {
        rt.pendingAssocPromises.delete(task);
      });
      rt.pendingAssocPromises.add(task);
    });

    socket.ev.on("lid-mapping.update", async (mappings) => {
      if (rt.sock !== socket || !Array.isArray(mappings)) return;
      for (const item of mappings) {
        const lid = item?.lid ? normalizeDeviceJid(item.lid) : "";
        const pn = item?.pn ? normalizeDeviceJid(item.pn) : "";
        if (!lid || !pn) continue;
        const phone = (pn.split("@")[0] ?? "").replace(/\D/g, "");
        const keys = Array.from(new Set([lid, pn, phone].filter(Boolean)));
        const lead =
          leadRepo.findByJid(pn, accountId) ??
          leadRepo.findByJid(lid, accountId) ??
          (phone.length >= 7 ? leadRepo.findByPhone(phone, accountId) : undefined);
        if (!lead) continue;
        const lidSet = rt.knownLidsByLeadId.get(lead.id) ?? new Set<string>();
        lidSet.add(lid);
        rt.knownLidsByLeadId.set(lead.id, lidSet);
        labelRepo.recordLeadLid(accountId, lead.id, lid);
        labelRepo.syncLabelsForLead(accountId, lead.id, keys);
        const labels = labelRepo.getForLead(lead.id);
        if (labels.length > 0) {
          io.emit("lead:updated", { accountId, lead: { ...lead, labels } });
        }
      }
    });

    socket.ev.on("call", async (calls) => {
      if (rt.sock !== socket) return;
      for (const call of calls) {
        if (!isPrivateUserJid(call.from)) continue;
        const kind = call.isVideo ? "Panggilan video" : "Panggilan suara";

        if (call.status === "offer") {
          const jid = call.from;
          const phone = await resolvePhoneNumber(jid, call.callerPn ?? null, accountId);
          const lead = leadRepo.upsertFromIncoming({ accountId, jid, phone });
          const existing = messageRepo.findByWaMessageId(call.id, accountId);
          if (existing) continue;

          rt.callOfferTimestamps.set(call.id, Date.now());
          const savedMsg = messageRepo.create({
            accountId,
            leadId: lead.id,
            waMessageId: call.id,
            senderType: "customer",
            messageType: "call",
            content: `${kind} masuk`,
          });

          io.emit("chat:message", { accountId, leadId: lead.id, message: savedMsg });
          io.emit("lead:updated", { accountId, lead });
          io.emit("wa:call", { accountId, leadId: lead.id, phone, isVideo: Boolean(call.isVideo) });
          continue;
        }

        const existingCallMsg = messageRepo.findByWaMessageId(call.id, accountId);
        if (!existingCallMsg) continue;

        let nextContent: string | null = null;
        if (call.status === "accept") {
          rt.acceptedCallIds.add(call.id);
          nextContent = `${kind} terjawab di perangkat lain`;
        } else if (call.status === "reject") {
          const offerTs = rt.callOfferTimestamps.get(call.id) ?? 0;
          if (Date.now() - offerTs > 2500 && !rt.acceptedCallIds.has(call.id)) {
            nextContent = `${kind} tak terjawab`;
          }
        } else if (call.status === "timeout") {
          if (!rt.acceptedCallIds.has(call.id)) {
            nextContent = `${kind} tak terjawab`;
          }
        } else if (call.status === "terminate") {
          nextContent = rt.acceptedCallIds.has(call.id)
            ? `${kind} terjawab di perangkat lain`
            : `${kind} tak terjawab`;
          rt.acceptedCallIds.delete(call.id);
          rt.callOfferTimestamps.delete(call.id);
        }

        if (nextContent && nextContent !== existingCallMsg.content) {
          const updatedMsg = messageRepo.updateContent(existingCallMsg.id, nextContent);
          if (updatedMsg) {
            io.emit("chat:message", { accountId, leadId: existingCallMsg.lead_id, message: updatedMsg });
          }
        }
      }
    });

    if (wmSocket) {
      await wmSocket.connect(syncFullHistory, forceRestart);
    }
  } catch (err) {
    rt.state.status = "disconnected";
    emitState(rt);
    logger.error({ err, accountId }, "Failed to start WhatsApp client");
  } finally {
    rt.isStarting = false;
  }
}

export async function requestPairingCode(
  accountId: number,
  rawPhone: string,
  io?: SocketIOServer
): Promise<string> {
  if (io) setWaIoRef(io);
  let phone = rawPhone.replace(/\D/g, "");
  if (phone.startsWith("0")) phone = `62${phone.slice(1)}`;
  else if (phone.startsWith("8")) phone = `62${phone}`;
  if (phone.length < 9 || phone.length > 15) {
    throw new Error("Nomor WA tidak valid (contoh: 081234567890 atau 6281234567890)");
  }

  const rt = getRuntime(accountId);
  if (rt.state.status === "connected") {
    throw new Error("WhatsApp akun ini sudah terhubung");
  }

  // Jika sesi lama masih terdaftar (registered) namun gagal connect, reset dulu agar masuk mode QR/pairing
  const sockWithReg = rt.sock as (WASocket & { isRegistered?: () => Promise<boolean> }) | null;
  const alreadyRegistered = sockWithReg?.isRegistered
    ? await sockWithReg.isRegistered()
    : Boolean(rt.sock?.authState?.creds?.registered);
  if (alreadyRegistered) {
    await logoutWhatsApp(accountId);
  }

  // Pastikan socket sudah siap di mode QR/unregistered
  if (!rt.sock || rt.state.status === "disconnected") {
    if (!ioRef) {
      throw new Error("Server socket belum siap");
    }
    void startWhatsApp(ioRef, accountId, false);
  }

  let resetAttemptedDuringWait = false;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const liveStatus = getWaState(accountId).status;
    if (liveStatus === "qr") break;
    if (liveStatus === "connected") {
      throw new Error("WhatsApp akun ini sudah terhubung");
    }
    if (!resetAttemptedDuringWait && liveStatus === "connecting") {
      const liveSock = rt.sock as (WASocket & { isRegistered?: () => Promise<boolean> }) | null;
      if (liveSock?.isRegistered && (await liveSock.isRegistered())) {
        resetAttemptedDuringWait = true;
        await logoutWhatsApp(accountId);
        if (ioRef) {
          void startWhatsApp(ioRef, accountId, false);
        }
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  if (!rt.sock || getWaState(accountId).status !== "qr") {
    throw new Error("Socket WhatsApp belum siap di mode pairing, coba lagi beberapa detik");
  }

  const code = await rt.sock.requestPairingCode(phone);
  rt.state.pairingCode = code;
  emitState(rt);
  logger.info({ accountId, phone }, "WhatsApp pairing code requested");
  return code;
}

export interface QuotedMessageRef {
  waMessageId: string;
  fromMe: boolean;
  content: string;
}

function buildQuotedPayload(jid: string, quoted: QuotedMessageRef) {
  return {
    key: {
      remoteJid: jid,
      fromMe: quoted.fromMe,
      id: quoted.waMessageId,
    },
    message: {
      conversation: quoted.content || "Pesan",
    },
  };
}

export interface OutboundTestMessage {
  kind: "text" | "image";
  accountId: number;
  jid: string;
  text?: string;
  channel?: OutboundGuardContext["channel"];
  leadId?: number;
  crmContactId?: number;
}

type OutboundTestTransport = (msg: OutboundTestMessage) => Promise<string | null> | string | null;
let outboundTestTransport: OutboundTestTransport | null = null;

/** Digunakan hanya oleh suite test otomatis untuk menangkap pesan keluar tanpa socket WA live. */
export function setOutboundTestTransport(handler: OutboundTestTransport | null): void {
  outboundTestTransport = handler;
}

export async function sendWhatsAppText(
  jid: string,
  text: string,
  simulateTyping = true,
  accountId = 1,
  quoted?: QuotedMessageRef,
  guardContext?: OutboundGuardContext
): Promise<string | null> {
  assertOutboundAutomationAllowed(accountId, jid, guardContext);
  if (
    guardContext &&
    guardContext.channel !== "manual_admin" &&
    guardContext.channel !== "system_notify" &&
    hasCorruptedLlmOutput(text)
  ) {
    logger.error({ accountId, jid, channel: guardContext.channel }, "Blocked corrupted/leaked tool text at WhatsApp outbound gate");
    return null;
  }

  if (outboundTestTransport) {
    const msgId = await outboundTestTransport({
      kind: "text",
      accountId,
      jid,
      text,
      channel: guardContext?.channel,
      leadId: guardContext?.leadId,
      crmContactId: guardContext?.crmContactId,
    });
    markSentByBot(msgId, accountId);
    return msgId;
  }

  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }

  if (simulateTyping) {
    try {
      await rt.sock.sendPresenceUpdate("composing", jid);
      const delayMs = Math.min(2000, Math.max(700, text.length * 15));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    } catch {
      // Ignore presence update failures
    }
  }

  const sendOpts = buildBotSendOptions(rt.sock, accountId, jid, quoted);
  const sent = await rt.sock.sendMessage(jid, { text }, sendOpts);
  const msgId = sent?.key?.id ?? sendOpts.messageId;
  markSentByBot(msgId, accountId);
  return msgId;
}

function buildBotSendOptions(
  sock: WASocket,
  accountId: number,
  jid: string,
  quoted?: QuotedMessageRef
): { messageId: string; quoted?: ReturnType<typeof buildQuotedPayload> } {
  const messageId = generateMessageIDV2(sock.user?.id);
  markSentByBot(messageId, accountId);
  return {
    messageId,
    ...(quoted ? { quoted: buildQuotedPayload(jid, quoted) } : {}),
  };
}

export async function editWhatsAppText(
  jid: string,
  waMessageId: string,
  newText: string,
  accountId = 1
): Promise<void> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  await rt.sock.sendMessage(jid, {
    text: newText,
    edit: {
      remoteJid: jid,
      fromMe: true,
      id: waMessageId,
    },
  });
}

export async function deleteWhatsAppMessage(
  jid: string,
  waMessageId: string,
  accountId = 1
): Promise<void> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  await rt.sock.sendMessage(jid, {
    delete: {
      remoteJid: jid,
      fromMe: true,
      id: waMessageId,
    },
  });
}

export async function sendWhatsAppImage(
  jid: string,
  imageBuffer: Buffer,
  caption?: string,
  accountId = 1,
  quoted?: QuotedMessageRef,
  guardContext?: OutboundGuardContext
): Promise<string | null> {
  assertOutboundAutomationAllowed(accountId, jid, guardContext);
  if (
    caption &&
    guardContext &&
    guardContext.channel !== "manual_admin" &&
    guardContext.channel !== "system_notify" &&
    hasCorruptedLlmOutput(caption)
  ) {
    logger.error({ accountId, jid, channel: guardContext.channel }, "Stripped corrupted/leaked tool caption at WhatsApp image outbound gate");
    caption = undefined;
  }

  if (outboundTestTransport) {
    const msgId = await outboundTestTransport({
      kind: "image",
      accountId,
      jid,
      text: caption?.trim() || undefined,
      channel: guardContext?.channel,
      leadId: guardContext?.leadId,
      crmContactId: guardContext?.crmContactId,
    });
    markSentByBot(msgId, accountId);
    return msgId;
  }

  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }

  const sendOpts = buildBotSendOptions(rt.sock, accountId, jid, quoted);
  const sent = await rt.sock.sendMessage(
    jid,
    {
      image: imageBuffer,
      caption: caption?.trim() || undefined,
    },
    sendOpts
  );
  const msgId = sent?.key?.id ?? sendOpts.messageId;
  markSentByBot(msgId, accountId);
  return msgId;
}

export async function sendWhatsAppVideo(
  jid: string,
  videoBuffer: Buffer,
  mimeType: string,
  caption?: string,
  accountId = 1,
  quoted?: QuotedMessageRef,
  guardContext?: OutboundGuardContext
): Promise<string | null> {
  assertOutboundAutomationAllowed(accountId, jid, guardContext);

  if (outboundTestTransport) {
    const msgId = await outboundTestTransport({
      kind: "image",
      accountId,
      jid,
      text: caption?.trim() || undefined,
      channel: guardContext?.channel,
      leadId: guardContext?.leadId,
      crmContactId: guardContext?.crmContactId,
    });
    markSentByBot(msgId, accountId);
    return msgId;
  }

  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }

  const sendOpts = buildBotSendOptions(rt.sock, accountId, jid, quoted);
  const sent = await rt.sock.sendMessage(
    jid,
    {
      video: videoBuffer,
      mimetype: mimeType || "video/mp4",
      caption: caption?.trim() || undefined,
    },
    sendOpts
  );
  const msgId = sent?.key?.id ?? sendOpts.messageId;
  markSentByBot(msgId, accountId);
  return msgId;
}

export async function sendWhatsAppAudio(
  jid: string,
  audioBuffer: Buffer,
  mimeType: string,
  ptt = true,
  accountId = 1,
  quoted?: QuotedMessageRef,
  guardContext?: OutboundGuardContext
): Promise<string | null> {
  assertOutboundAutomationAllowed(accountId, jid, guardContext);

  if (outboundTestTransport) {
    const msgId = await outboundTestTransport({
      kind: "text",
      accountId,
      jid,
      text: "[Voice Note]",
      channel: guardContext?.channel,
      leadId: guardContext?.leadId,
      crmContactId: guardContext?.crmContactId,
    });
    markSentByBot(msgId, accountId);
    return msgId;
  }

  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }

  const sendOpts = buildBotSendOptions(rt.sock, accountId, jid, quoted);
  const sent = await rt.sock.sendMessage(
    jid,
    {
      audio: audioBuffer,
      mimetype: mimeType || "audio/ogg; codecs=opus",
      ptt,
    },
    sendOpts
  );
  const msgId = sent?.key?.id ?? sendOpts.messageId;
  markSentByBot(msgId, accountId);
  return msgId;
}

export async function sendWhatsAppDocument(
  jid: string,
  fileBuffer: Buffer,
  fileName: string,
  mimeType: string,
  caption?: string,
  accountId = 1,
  quoted?: QuotedMessageRef
): Promise<string | null> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }

  const sendOpts = buildBotSendOptions(rt.sock, accountId, jid, quoted);
  const sent = await rt.sock.sendMessage(
    jid,
    {
      document: fileBuffer,
      mimetype: mimeType || "application/octet-stream",
      fileName: fileName || "dokumen",
      caption: caption?.trim() || undefined,
    },
    sendOpts
  );
  const msgId = sent?.key?.id ?? sendOpts.messageId;
  markSentByBot(msgId, accountId);
  return msgId;
}

export async function sendWhatsAppTypingPresence(
  jid: string,
  isTyping: boolean,
  accountId = 1
): Promise<boolean> {
  if (settingsRepo.get("admin_typing_presence_enabled", accountId) === "false") {
    return false;
  }
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    return false;
  }
  try {
    await rt.sock.sendPresenceUpdate(isTyping ? "composing" : "paused", jid);
    return true;
  } catch {
    return false;
  }
}

export async function sendWhatsAppLocation(
  jid: string,
  latitude: number,
  longitude: number,
  name?: string,
  address?: string,
  accountId = 1,
  quoted?: QuotedMessageRef
): Promise<string | null> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }

  const sendOpts = buildBotSendOptions(rt.sock, accountId, jid, quoted);
  const sent = await rt.sock.sendMessage(
    jid,
    {
      location: {
        degreesLatitude: latitude,
        degreesLongitude: longitude,
        ...(name?.trim() ? { name: name.trim() } : {}),
        ...(address?.trim() ? { address: address.trim() } : {}),
      },
    },
    sendOpts
  );
  const msgId = sent?.key?.id ?? sendOpts.messageId;
  markSentByBot(msgId, accountId);
  return msgId;
}

export async function sendWhatsAppReaction(
  jid: string,
  targetWaMessageId: string,
  targetFromMe: boolean,
  emoji: string,
  accountId = 1
): Promise<void> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  await rt.sock.sendMessage(jid, {
    react: {
      text: emoji,
      key: {
        remoteJid: jid,
        fromMe: targetFromMe,
        id: targetWaMessageId,
      },
    },
  });
}

const groupSubjectCache = new Map<string, { subject: string; cachedAt: number }>();
const groupParticipantCache = new Map<string, string>();

function cacheGroupParticipants(
  accountId: number,
  participants?: Array<{ id?: string; lid?: string; phoneNumber?: string; notify?: string; name?: string }>
): void {
  if (!Array.isArray(participants)) return;
  for (const p of participants) {
    const display = p.notify?.trim() || p.name?.trim() || (p.phoneNumber ? extractPhoneFromJid(p.phoneNumber) : "");
    if (!display) continue;
    if (p.id) {
      groupParticipantCache.set(`${accountId}:${p.id}`, display);
      const idDigits = p.id.split("@")[0]?.split(":")[0];
      if (idDigits) groupParticipantCache.set(`${accountId}:${idDigits}`, display);
    }
    if (p.lid) {
      groupParticipantCache.set(`${accountId}:${p.lid}`, display);
      const lidDigits = p.lid.split("@")[0]?.split(":")[0];
      if (lidDigits) groupParticipantCache.set(`${accountId}:${lidDigits}`, display);
    }
  }
}

export function rememberParticipantName(accountId: number, jid: string | null | undefined, name: string | null | undefined): void {
  const cleanName = name?.trim();
  if (!jid || !cleanName) return;
  groupParticipantCache.set(`${accountId}:${jid}`, cleanName);
  const digits = jid.split("@")[0]?.split(":")[0];
  if (digits) groupParticipantCache.set(`${accountId}:${digits}`, cleanName);
}

export async function resolveMentionDisplayName(
  mentionJid: string,
  accountId = 1
): Promise<string | null> {
  const digits = mentionJid.split("@")[0]?.split(":")[0] ?? mentionJid;
  const cached =
    groupParticipantCache.get(`${accountId}:${mentionJid}`) ??
    groupParticipantCache.get(`${accountId}:${digits}`);
  if (cached) return cached;

  const byJid = leadRepo.findByJid(mentionJid, accountId);
  if (byJid?.custom_name?.trim() || byJid?.push_name?.trim()) {
    return (byJid.custom_name || byJid.push_name)!.trim();
  }

  const phone = await resolvePhoneNumber(mentionJid, null, accountId);
  if (phone) {
    const byPhone = leadRepo.findByPhone(phone, accountId);
    if (byPhone?.custom_name?.trim() || byPhone?.push_name?.trim()) {
      return (byPhone.custom_name || byPhone.push_name)!.trim();
    }
    if (phone !== digits) return phone;
  }
  return null;
}

export async function fetchWaGroups(
  accountId = 1
): Promise<Array<{ id: string; subject: string; size: number }>> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  const map = await rt.sock.groupFetchAllParticipating();
  const list: Array<{ id: string; subject: string; size: number }> = [];
  for (const [id, meta] of Object.entries(map ?? {})) {
    const subject = meta?.subject?.trim() || id;
    groupSubjectCache.set(`${accountId}:${id}`, { subject, cachedAt: Date.now() });
    cacheGroupParticipants(accountId, meta?.participants);
    list.push({
      id,
      subject,
      size: Array.isArray(meta?.participants) ? meta.participants.length : 0,
    });
  }
  list.sort((a, b) => a.subject.localeCompare(b.subject, "id"));
  return list;
}

export async function resolveGroupSubject(jid: string, accountId = 1): Promise<string | null> {
  const cacheKey = `${accountId}:${jid}`;
  const cached = groupSubjectCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < 10 * 60_000) {
    return cached.subject;
  }
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") return cached?.subject ?? null;
  try {
    const meta = await rt.sock.groupMetadata(jid);
    cacheGroupParticipants(accountId, meta?.participants);
    const subject = meta?.subject?.trim() || null;
    if (subject) {
      groupSubjectCache.set(cacheKey, { subject, cachedAt: Date.now() });
    }
    return subject;
  } catch {
    return cached?.subject ?? null;
  }
}

export async function logoutWhatsApp(accountId = 1): Promise<void> {
  const rt = getRuntime(accountId);
  const authDir = getAuthDir(accountId);
  if (rt.reconnectTimer) {
    clearTimeout(rt.reconnectTimer);
    rt.reconnectTimer = null;
  }
  if (rt.historySyncIdleTimer) {
    clearTimeout(rt.historySyncIdleTimer);
    rt.historySyncIdleTimer = null;
  }
  rt.reconnectAttempts = 0;
  rt.consecutive405Count = 0;
  rt.isStarting = false;
  try {
    if (rt.sock) {
      if (rt.state.status === "connected") {
        await Promise.race([
          rt.sock.logout(),
          new Promise<void>((resolve) => setTimeout(resolve, 2500)),
        ]);
      } else {
        rt.sock.end(undefined);
      }
    }
  } catch (err) {
    logger.warn({ err, accountId }, "Error during sock.logout()");
  } finally {
    try {
      rt.sock?.end(undefined);
    } catch {
      // ignore
    }
    if (!rt.sock && getEffectiveWaEngine(accountId) === "whatsmeow") {
      await getDefaultSidecarManager().logoutAccount(accountId).catch(() => {});
    }
    rt.sock = null;
    clearSqliteAuthState(accountId);
    fs.rmSync(authDir, { recursive: true, force: true });
    rt.state.status = "disconnected";
    rt.state.qr = null;
    rt.state.pairingCode = null;
    rt.state.phone = null;
    rt.state.name = null;
    resetHistorySyncState(rt);
    emitState(rt);
  }
}


export async function saveWhatsAppContact(
  targetJid: string,
  fullName: string,
  saveOnPrimaryAddressbook = true,
  lidJid?: string | null,
  accountId = 1
): Promise<void> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  const cleanName = fullName.trim();
  if (!cleanName) {
    throw new Error("Nama kontak tidak boleh kosong");
  }
  if (rt.appStateBlockedUntilMs > Date.now() || !(await hasUsableAppStateKey(accountId))) {
    throw new Error("Sinkronisasi app-state WhatsApp sedang tertunda — coba simpan kontak beberapa saat lagi.");
  }
  let saveTimer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      rt.sock.addOrEditContact(targetJid, {
        fullName: cleanName,
        firstName: cleanName,
        saveOnPrimaryAddressbook,
        ...(lidJid && lidJid.endsWith("@lid") ? { lidJid } : {}),
      }),
      new Promise<never>((_, reject) => {
        saveTimer = setTimeout(
          () => reject(new Error("Simpan kontak WhatsApp timeout (>15 detik). Coba lagi sebentar.")),
          15_000
        );
      }),
    ]);
  } finally {
    if (saveTimer) clearTimeout(saveTimer);
  }
}

export async function removeWhatsAppContact(
  targetJid: string,
  accountId = 1
): Promise<boolean> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    return false;
  }
  await rt.sock.removeContact(targetJid);
  return true;
}

async function resolveCandidateHistoryJids(
  accountId: number,
  socket: WASocket,
  lead: { id: number; jid: string; phone: string }
): Promise<string[]> {
  const candidates = new Set<string>();
  if (lead.jid) candidates.add(lead.jid);
  const cleanPhone = (lead.phone || "").replace(/\D/g, "");
  if (cleanPhone.length >= 7 && cleanPhone.length <= 14) {
    candidates.add(`${cleanPhone}@s.whatsapp.net`);
  }
  for (const lid of labelRepo.getLeadLids(accountId, lead.id)) {
    if (lid) candidates.add(lid);
  }
  const lidMap = socket.signalRepository?.lidMapping;
  if (lidMap) {
    const pnTarget =
      lead.jid.endsWith("@s.whatsapp.net")
        ? normalizeDeviceJid(lead.jid)
        : cleanPhone.length >= 7 && cleanPhone.length <= 14
          ? `${cleanPhone}@s.whatsapp.net`
          : null;
    if (pnTarget) {
      const mappedLid = await resolveLidLocalOrNetwork(accountId, pnTarget, false);
      if (mappedLid && mappedLid.endsWith("@lid")) candidates.add(mappedLid);
    }
    if (lead.jid.endsWith("@lid")) {
      try {
        const mappedPn = await lidMap.getPNForLID(lead.jid);
        if (mappedPn) {
          const digits = extractPhoneFromJid(mappedPn);
          if (digits.length >= 7) candidates.add(`${digits}@s.whatsapp.net`);
        }
      } catch {
        // ignore
      }
    }
  }
  return Array.from(candidates).slice(0, 3);
}

function selectOldestHistoryAnchorMessages(
  leadId: number
): Array<{ wa_message_id: string; sender_type: string; created_at: string }> {
  const oldestList = messageRepo.listOldestAnchorsByLeadId(leadId, 20);
  if (oldestList.length === 0) return [];
  const oldestOverall = oldestList[0];
  const oldestNonBot = oldestList.find((m) => m.sender_type !== "bot");
  const anchors: Array<{ wa_message_id: string; sender_type: string; created_at: string }> = [
    oldestOverall,
  ];
  if (oldestNonBot && oldestNonBot.wa_message_id !== oldestOverall.wa_message_id) {
    anchors.push(oldestNonBot);
  }
  return anchors;
}

function selectHistoryAnchorMessages(
  leadId: number,
  includeSecondaryNewest: boolean
): Array<{ wa_message_id: string; sender_type: string; created_at: string }> {
  const recent = messageRepo.listByLeadId(leadId, 30);
  const reversed = [...recent].reverse().filter((m) => Boolean(m.wa_message_id));
  if (reversed.length === 0) return [];
  const preferredNonBot = reversed.find((m) => m.sender_type !== "bot");
  const newestOverall = reversed[0];
  const anchors: Array<{ wa_message_id: string; sender_type: string; created_at: string }> = [];
  if (preferredNonBot?.wa_message_id) {
    anchors.push({
      wa_message_id: preferredNonBot.wa_message_id,
      sender_type: preferredNonBot.sender_type,
      created_at: preferredNonBot.created_at,
    });
  }
  if (
    newestOverall?.wa_message_id &&
    (!preferredNonBot || (includeSecondaryNewest && newestOverall.id !== preferredNonBot.id))
  ) {
    anchors.push({
      wa_message_id: newestOverall.wa_message_id,
      sender_type: newestOverall.sender_type,
      created_at: newestOverall.created_at,
    });
  }
  return anchors;
}

export function closeAllWaSocketsForShutdown(): void {
  for (const rt of runtimes.values()) {
    if (rt.reconnectTimer) {
      clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = null;
    }
    const sock = rt.sock;
    rt.sock = null;
    try {
      sock?.end(undefined);
    } catch {
      // ignore
    }
  }
  stopWhatsmeowSidecar();
}

export async function syncLeadHistoryFromWa(
  accountId: number,
  leadId: number,
  count = 25
): Promise<{ ok: boolean; requested: boolean }> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  const lead = leadRepo.findById(leadId);
  if (!lead || (lead.account_id ?? 1) !== accountId) {
    throw new Error("Kontak tidak ditemukan");
  }
  const candidateJids = await resolveCandidateHistoryJids(accountId, rt.sock, lead);
  const anchors = selectOldestHistoryAnchorMessages(lead.id);
  const safeCount = Math.min(50, Math.max(5, Math.floor(count)));

  let requested = false;
  let lastError: unknown = null;
  for (const remoteJid of candidateJids) {
    if (anchors.length === 0) {
      try {
        await rt.sock.fetchMessageHistory(
          safeCount,
          { remoteJid, fromMe: false, id: "0" },
          Date.now()
        );
        requested = true;
      } catch (err) {
        lastError = err;
      }
      continue;
    }
    for (const anchorMsg of anchors) {
      const anchorTsMs = anchorMsg.created_at
        ? Date.parse(`${anchorMsg.created_at.replace(" ", "T")}Z`)
        : Date.now();
      const safeAnchorTsMs = Number.isFinite(anchorTsMs) ? anchorTsMs : Date.now();
      try {
        await rt.sock.fetchMessageHistory(
          safeCount,
          {
            remoteJid,
            fromMe: anchorMsg.sender_type !== "customer",
            id: anchorMsg.wa_message_id,
          },
          safeAnchorTsMs
        );
        requested = true;
      } catch (err) {
        lastError = err;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  if (!requested && lastError) {
    throw lastError;
  }
  logActivity({
    accountId,
    actor: "admin",
    category: "chat",
    action: "sync_lead_history",
    summary: `Meminta sinkronisasi ${safeCount} pesan terbaru dari HP Utama untuk ${lead.custom_name || lead.push_name || lead.phone}`,
    target: lead.phone,
  });
  return { ok: true, requested: true };
}

export async function syncRecentAccountChatsFromWa(
  accountId: number,
  hours = 24,
  limit = 25
): Promise<{ ok: boolean; requestedCount: number }> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  const requestedCount = await catchUpRecentLeadsHistory(accountId, rt.sock, hours, limit);
  logActivity({
    accountId,
    actor: "admin",
    category: "chat",
    action: "sync_recent_chats",
    summary: `Sinkronisasi massal chat terbaru (${hours} jam): ${requestedCount} kontak diminta ke HP Utama`,
  });
  return { ok: true, requestedCount };
}

async function catchUpRecentLeadsHistory(
  accountId: number,
  socket: WASocket,
  hours = 24,
  limit = 40
): Promise<number> {
  const rt = getRuntime(accountId);
  if (rt.sock !== socket || rt.state.status !== "connected") return 0;
  const cutoffMs = Date.now() - Math.max(1, hours) * 3600_000;
  const recentLeads = leadRepo
    .listAll(Math.max(limit * 2, 80), accountId)
    .filter((l) => {
      if (l.status === "WHITELIST" || l.jid.endsWith("@g.us")) return false;
      const tsStr = l.last_message_at || l.created_at;
      if (!tsStr) return false;
      const ms = Date.parse(`${tsStr.replace(" ", "T")}Z`);
      return Number.isFinite(ms) && ms >= cutoffMs;
    })
    .slice(0, limit);

  let requestedCount = 0;
  for (const l of recentLeads) {
    if (rt.sock !== socket || rt.state.status !== "connected") break;
    const candidateJids = await resolveCandidateHistoryJids(accountId, socket, l);
    const anchors = selectHistoryAnchorMessages(l.id, false);
    const primaryAnchor = anchors[0];
    const anchorTsMs = primaryAnchor?.created_at
      ? Date.parse(`${primaryAnchor.created_at.replace(" ", "T")}Z`)
      : Date.now();
    const safeAnchorTsMs = Number.isFinite(anchorTsMs) ? anchorTsMs : Date.now();
    let leadRequested = false;
    for (const remoteJid of candidateJids) {
      const anchorKey = primaryAnchor
        ? {
            remoteJid,
            fromMe: primaryAnchor.sender_type !== "customer",
            id: primaryAnchor.wa_message_id,
          }
        : {
            remoteJid,
            fromMe: false,
            id: "0",
          };
      try {
        await socket.fetchMessageHistory(20, anchorKey, safeAnchorTsMs);
        leadRequested = true;
      } catch {
        // ignore per-jid catch-up error
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (leadRequested) requestedCount += 1;
    await new Promise((r) => setTimeout(r, 350));
  }
  return requestedCount;
}

