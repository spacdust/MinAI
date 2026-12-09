import fs from "node:fs";
import path from "node:path";
import { Boom } from "@hapi/boom";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  jidNormalizedUser,
  proto,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";
import type { Server as SocketIOServer } from "socket.io";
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
import { logger } from "../utils/logger.js";
import { extractPhoneFromJid, isPrivateUserJid } from "../utils/phone.js";
import { applyAutoLabelRules } from "./autoLabeler.js";
import { handleIncomingMessages, parseIncomingMessage } from "./messageHandler.js";

export type WaConnectionStatus = "disconnected" | "connecting" | "qr" | "connected";

export interface WaStateSnapshot {
  accountId: number;
  status: WaConnectionStatus;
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

interface AccountRuntime {
  accountId: number;
  sock: WASocket | null;
  authKeysRef: Awaited<ReturnType<typeof useMultiFileAuthState>>["state"]["keys"] | null;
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
  inFlightLabelSync: Promise<WaLabel[]> | null;
  pendingForcedLabelResync: boolean;
  connectedAtMs: number;
  rateLimitUntilMs: number;
  state: WaStateSnapshot;
  historySyncState: HistorySyncState;
  historySyncIdleTimer: ReturnType<typeof setTimeout> | null;
}

const runtimes = new Map<number, AccountRuntime>();
let ioRef: SocketIOServer | null = null;

function createDefaultHistorySyncState(): HistorySyncState {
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

function getRuntime(accountId = 1): AccountRuntime {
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
      inFlightLabelSync: null,
      pendingForcedLabelResync: false,
      connectedAtMs: 0,
      rateLimitUntilMs: 0,
      state: {
        accountId,
        status: "disconnected",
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

function resetHistorySyncState(rt: AccountRuntime): void {
  if (rt.historySyncIdleTimer) {
    clearTimeout(rt.historySyncIdleTimer);
    rt.historySyncIdleTimer = null;
  }
  rt.historySyncState = createDefaultHistorySyncState();
}

function getAuthDir(accountId = 1): string {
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

function emitState(rt: AccountRuntime): void {
  if (!ioRef) return;
  ioRef.emit("wa:status", {
    accountId: rt.accountId,
    status: rt.state.status,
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
  return rt.connectedAtMs > 0 && Date.now() - rt.connectedAtMs >= 45_000;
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

export async function resolveLeadChatKeys(
  accountId: number,
  jid: string,
  phone: string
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
  const rt = getRuntime(accountId);
  if (jid.endsWith("@s.whatsapp.net") && rt.sock?.signalRepository?.lidMapping) {
    try {
      const lid = await rt.sock.signalRepository.lidMapping.getLIDForPN(normalizeDeviceJid(jid));
      if (lid) keys.add(lid);
    } catch {
      // ignore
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

export async function startAllWhatsApp(io: SocketIOServer): Promise<void> {
  ioRef = io;
  const accounts = accountRepo.list();
  for (const acc of accounts) {
    void startWhatsApp(io, acc.id).catch((err) =>
      logger.error({ err, accountId: acc.id }, "Failed to start WhatsApp account on boot")
    );
  }
}

async function requestMissingAppStateKey(rt: AccountRuntime, base64Key: string): Promise<void> {
  if (!rt.sock || rt.state.status !== "connected") return;
  const meId = rt.sock.authState?.creds?.me?.id;
  if (!meId) return;

  const now = Date.now();
  const lastRequested = rt.requestedSyncKeys.get(base64Key) ?? 0;
  if (now - lastRequested < 15_000) return;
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
      if (prop === "warn" || prop === "error") {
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

export async function startWhatsApp(
  io: SocketIOServer,
  accountId = 1,
  forceRestart = false
): Promise<void> {
  ioRef = io;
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

  try {
    const authDir = getAuthDir(accountId);
    if (!fs.existsSync(authDir)) {
      fs.mkdirSync(authDir, { recursive: true });
    }

    rt.state.status = "connecting";
    rt.state.qr = null;
    rt.state.pairingCode = null;
    emitState(rt);

    const { state: authState, saveCreds } = await useMultiFileAuthState(authDir);
    rt.authKeysRef = authState.keys;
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

    const syncFullHistory = settingsRepo.get("sync_full_history", accountId) !== "false";

    const socket = makeWASocket({
      version,
      auth: authState,
      browser: Browsers.appropriate("Chrome"),
      logger: createBaileysLogger(rt, logger.child({ module: "baileys", accountId }, { level: "warn" })),
      markOnlineOnConnect: false,
      syncFullHistory,
      shouldSyncHistoryMessage: () => syncFullHistory,
      appStateMacVerification: {
        patch: false,
        snapshot: true,
      },
    });

    rt.sock = socket;

    socket.ev.on("creds.update", (credsPatch) => {
      if (rt.sock !== socket) return;
      if (!fs.existsSync(authDir)) {
        fs.mkdirSync(authDir, { recursive: true });
      }
      void saveCreds().catch((err) => {
        logger.debug({ err, accountId }, "saveCreds skipped");
      });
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

      if (connection === "open") {
        rt.reconnectAttempts = 0;
        rt.consecutive405Count = 0;
        rt.hasSyncedLabelsSinceConnect = false;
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

        if (labelRepo.listActive(accountId).length <= 1) {
          void resyncWaLabels(accountId)
            .catch((err) => logger.warn({ err, accountId }, "Initial WA labels resync failed"))
            .finally(() => {
              setTimeout(() => {
                void ensureStandardWaLabels(accountId).catch((err) =>
                  logger.warn({ err, accountId }, "Ensure standard WA labels failed")
                );
              }, 3000);
            });
        } else {
          setTimeout(() => {
            void ensureStandardWaLabels(accountId).catch((err) =>
              logger.warn({ err, accountId }, "Ensure standard WA labels failed")
            );
          }, 6000);
        }

        // Backfill missing avatar_url for recent leads (up to 20 per connect)
        void (async () => {
          const missing = leadRepo
            .listAll(100, accountId)
            .filter((l) => !l.avatar_url)
            .slice(0, 20);
          for (const l of missing) {
            if (rt.sock !== socket || rt.state.status !== "connected") break;
            const url = await fetchProfilePictureUrl(normalizeDeviceJid(l.jid), accountId);
            if (url) {
              const withPic = leadRepo.updateAvatarUrl(l.id, url);
              if (withPic && ioRef) {
                ioRef.emit("lead:updated", {
                  accountId,
                  lead: { ...withPic, labels: labelRepo.getForLead(l.id) },
                });
              }
            }
          }
        })();
      }

      if (connection === "close") {
        const boomErr = lastDisconnect?.error as Boom | undefined;
        const statusCode = boomErr?.output?.statusCode;
        const errorMessage = boomErr?.message ?? "";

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
          { accountId, statusCode, errorMessage, shouldReconnect, consecutive405Count: rt.consecutive405Count },
          "WhatsApp connection closed"
        );

        if (shouldReconnect && ioRef) {
          rt.reconnectAttempts += 1;
          const delayMs = Math.min(30_000, 3000 * Math.pow(2, Math.min(rt.reconnectAttempts - 1, 3)));
          rt.reconnectTimer = setTimeout(() => {
            void startWhatsApp(ioRef!, accountId);
          }, delayMs);
        } else if (isLoggedOut) {
          fs.rmSync(authDir, { recursive: true, force: true });
          logger.warn({ accountId }, "WhatsApp logged out, auth folder cleared");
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
      if (type !== "notify") return;
      await handleIncomingMessages(messages as WAMessage[], io, accountId);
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

    socket.ev.on("contacts.upsert", async (contacts) => {
      try {
        const resolved: HistorySyncContactInput[] = [];
        for (const c of contacts) {
          const item = await resolveContactInput(c, { markSaved: false });
          if (item) resolved.push(item);
        }
        if (resolved.length === 0) return;
        const result = historySyncRepo.ingestChunk({ contacts: resolved, messages: [] }, accountId);
        if (result.contactsSynced > 0) {
          logger.info({ accountId, contactsSynced: result.contactsSynced }, "WA contacts.upsert synced");
          io.emit("history:synced", { accountId, ...result, source: "contacts" });
        }
      } catch (err) {
        logger.warn({ err, accountId }, "Failed to sync contacts.upsert");
      }
    });

    socket.ev.on("contacts.update", async (updates) => {
      try {
        const resolved: HistorySyncContactInput[] = [];
        for (const c of updates) {
          if (!c.id) continue;
          const item = await resolveContactInput(
            {
              id: c.id,
              phoneNumber: (c as { phoneNumber?: string }).phoneNumber,
              name: c.name ?? undefined,
              notify: c.notify ?? undefined,
              verifiedName: c.verifiedName ?? undefined,
            },
            { markSaved: false }
          );
          if (item) resolved.push(item);
        }
        if (resolved.length === 0) return;
        const result = historySyncRepo.ingestChunk({ contacts: resolved, messages: [] }, accountId);
        if (result.contactsSynced > 0) {
          io.emit("history:synced", { accountId, ...result, source: "contacts" });
        }
      } catch (err) {
        logger.warn({ err, accountId }, "Failed to sync contacts.update");
      }
    });

    socket.ev.on("chats.upsert", async (chats) => {
      try {
        const resolved: HistorySyncContactInput[] = [];
        for (const chat of chats) {
          if (!chat.id || !isPrivateUserJid(chat.id)) continue;
          const pnJid = (chat as { pnJid?: string }).pnJid ?? null;
          const canonical = await resolveCanonicalJidAndPhone(chat.id, pnJid);
          if (!canonical.phone || canonical.phone.length < 7) continue;
          resolved.push({
            jid: canonical.jid,
            phone: canonical.phone,
            pushName: chat.name || null,
            lastMessageAt: toSqliteUtc(chat.conversationTimestamp),
          });
        }
        if (resolved.length === 0) return;
        const result = historySyncRepo.ingestChunk({ contacts: resolved, messages: [] }, accountId);
        if (result.contactsSynced > 0) {
          io.emit("history:synced", { accountId, ...result, source: "chats" });
        }
      } catch (err) {
        logger.warn({ err, accountId }, "Failed to sync chats.upsert");
      }
    });

    socket.ev.on("messaging-history.set", async ({ chats, contacts, messages, syncType, progress, isLatest }) => {
      try {
        const localLidMap = new Map<string, string>();
        for (const c of contacts) {
          const lid = (c as { lid?: string }).lid;
          const pn = c.phoneNumber ? `${extractPhoneFromJid(c.phoneNumber)}@s.whatsapp.net` : null;
          if (c.id?.endsWith("@lid") && pn) localLidMap.set(c.id, pn);
          if (lid?.endsWith("@lid") && c.id?.endsWith("@s.whatsapp.net")) localLidMap.set(lid, c.id);
        }
        for (const chat of chats) {
          const pnJid = (chat as { pnJid?: string }).pnJid;
          const lidJid = (chat as { lidJid?: string }).lidJid;
          if (chat.id?.endsWith("@lid") && pnJid?.endsWith("@s.whatsapp.net")) {
            localLidMap.set(chat.id, pnJid);
          }
          if (lidJid?.endsWith("@lid") && chat.id?.endsWith("@s.whatsapp.net")) {
            localLidMap.set(lidJid, chat.id);
          }
        }
        for (const msg of messages) {
          const rJid = msg.key?.remoteJid;
          const rAlt = (msg.key as { remoteJidAlt?: string } | undefined)?.remoteJidAlt;
          if (rJid?.endsWith("@lid") && rAlt?.endsWith("@s.whatsapp.net")) {
            localLidMap.set(rJid, rAlt);
          }
        }

        const resolvedContacts: HistorySyncContactInput[] = [];
        for (const c of contacts) {
          const item = await resolveContactInput(c, { markSaved: false, localLidMap });
          if (item) resolvedContacts.push(item);
        }

        for (const chat of chats) {
          if (!chat.id || !isPrivateUserJid(chat.id)) continue;
          const pnJid = (chat as { pnJid?: string }).pnJid ?? null;
          const canonical = await resolveCanonicalJidAndPhone(chat.id, pnJid, localLidMap);
          if (!canonical.phone || canonical.phone.length < 7) continue;
          resolvedContacts.push({
            jid: canonical.jid,
            phone: canonical.phone,
            pushName: chat.name || null,
            lastMessageAt: toSqliteUtc(chat.conversationTimestamp),
          });
        }

        const resolvedMessages: HistorySyncMessageInput[] = [];
        const fallbackNow = new Date().toISOString().replace("T", " ").slice(0, 19);

        for (const msg of messages) {
          const remoteJid = msg.key?.remoteJid;
          const waMessageId = msg.key?.id;
          if (!remoteJid || !waMessageId || !isPrivateUserJid(remoteJid)) continue;
          const parsed = parseIncomingMessage(msg);
          if (!parsed) continue;

          const canonical = await resolveCanonicalJidAndPhone(
            remoteJid,
            (msg.key as { remoteJidAlt?: string } | undefined)?.remoteJidAlt ?? null,
            localLidMap
          );
          if (!canonical.phone || canonical.phone.length < 7) continue;

          resolvedMessages.push({
            jid: canonical.jid,
            phone: canonical.phone,
            waMessageId,
            senderType: msg.key?.fromMe ? "admin" : "customer",
            messageType: parsed.messageType,
            content: parsed.displayText,
            createdAt: toSqliteUtc(msg.messageTimestamp) ?? fallbackNow,
          });
        }

        if (resolvedContacts.length === 0 && resolvedMessages.length === 0) return;

        const chunkBytes = Buffer.byteLength(
          JSON.stringify({ contacts: resolvedContacts, messages: resolvedMessages }),
          "utf8"
        );

        const result = historySyncRepo.ingestChunk(
          {
            contacts: resolvedContacts,
            messages: resolvedMessages,
          },
          accountId
        );

        // Flush any label associations that arrived before history sync created the leads
        if (rt.pendingLabelAssocs.size > 0) {
          for (const [key, ops] of Array.from(rt.pendingLabelAssocs.entries())) {
            const lead =
              (key.includes("@")
                ? leadRepo.findByJid(key, accountId)
                : leadRepo.findByPhone(key, accountId)) ?? undefined;
            if (!lead) continue;
            for (const op of ops) {
              if (op.type === "add") {
                labelRepo.attachToLead(lead.id, op.labelId, accountId);
              } else {
                labelRepo.detachFromLead(lead.id, op.labelId, accountId);
              }
            }
            rt.pendingLabelAssocs.delete(key);
          }
        }

        if (rt.historySyncState.isLatest && !rt.historySyncState.active) {
          resetHistorySyncState(rt);
        }
        if (rt.historySyncIdleTimer) {
          clearTimeout(rt.historySyncIdleTimer);
          rt.historySyncIdleTimer = null;
        }

        const nextProgress =
          typeof progress === "number"
            ? Math.min(100, Math.max(0, Math.round(progress)))
            : isLatest
              ? 100
              : Math.min(95, Math.max(rt.historySyncState.progress + 10, 15));
        const finished = Boolean(isLatest) || nextProgress >= 100;

        rt.historySyncState.chunks += 1;
        rt.historySyncState.totalBytes += chunkBytes;
        rt.historySyncState.totalContacts += result.contactsSynced;
        rt.historySyncState.totalMessages += result.messagesInserted;
        rt.historySyncState.syncType = syncType != null ? String(syncType) : "HISTORY";
        rt.historySyncState.progress = finished ? 100 : nextProgress;
        rt.historySyncState.isLatest = finished;
        rt.historySyncState.active = !finished;

        if (!finished) {
          rt.historySyncIdleTimer = setTimeout(() => {
            rt.historySyncIdleTimer = null;
            if (!rt.historySyncState.active) return;
            rt.historySyncState.active = false;
            rt.historySyncState.isLatest = true;
            rt.historySyncState.progress = 100;
            io.emit("history:synced", {
              accountId,
              contactsSynced: 0,
              messagesInserted: 0,
              ...rt.historySyncState,
              chunkBytes: 0,
              source: "history",
            });
            void resyncWaLabels(accountId).catch(() => {});
          }, 8000);
        } else {
          void resyncWaLabels(accountId).catch(() => {});
        }

        logger.info(
          {
            accountId,
            syncType,
            progress: rt.historySyncState.progress,
            isLatest: rt.historySyncState.isLatest,
            chunkBytes,
            contactsSynced: result.contactsSynced,
            messagesInserted: result.messagesInserted,
          },
          "Baileys history sync chunk ingested"
        );

        io.emit("history:synced", {
          accountId,
          ...result,
          ...rt.historySyncState,
          chunkBytes,
          source: "history",
        });
      } catch (err) {
        logger.warn({ err, accountId }, "Failed to ingest messaging-history.set chunk");
      }
    });

    socket.ev.on("labels.edit", (label) => {
      if (rt.sock !== socket) return;
      labelRepo.upsert({
        accountId,
        id: label.id,
        name: label.name,
        color: label.color ?? 0,
        deleted: Boolean(label.deleted),
      });
      io.emit("labels:updated", { accountId, labels: labelRepo.listActive(accountId) });
      logger.debug({ accountId, labelId: label.id, name: label.name }, "WA label synced");
    });

    socket.ev.on("labels.association", async ({ association, type }) => {
      if (rt.sock !== socket) return;
      if (association.type !== "label_jid") return;
      const canonical = await resolveCanonicalJidAndPhone(association.chatId);
      const chatKeys = Array.from(
        new Set(
          [
            association.chatId,
            normalizeDeviceJid(association.chatId),
            canonical.jid,
            canonical.phone.length >= 7 ? canonical.phone : "",
          ].filter(Boolean)
        )
      );
      if (type === "add") {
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

      if (type === "add") {
        labelRepo.attachToLead(lead.id, association.labelId, accountId);
        const addedLabel = labelRepo.listActive(accountId).find((l) => l.id === association.labelId);
        if (addedLabel && lead.status !== "HISTORY_CHAT") {
          crmRepo.enrollOnTriggerLabel(lead, addedLabel.name);
          io.emit("crm:updated", { accountId, phone: lead.phone });
        }
        if (addedLabel) {
          if (isOrderCompletionLabel(addedLabel.name, accountId)) {
            const confirmed = orderRepo.confirmPendingForLead(lead.id);
            for (const ord of confirmed) {
              io.emit("order:updated", { accountId, order: ord });
            }
          }
          void applyAutoLabelRules(lead.id, "on_label_assigned", { labelName: addedLabel.name });
        }
      } else {
        labelRepo.detachFromLead(lead.id, association.labelId, accountId);
        const removedLabel = labelRepo.findById(association.labelId, accountId);
        if (removedLabel && crmRepo.unenrollOnTriggerLabel(lead, removedLabel.name)) {
          io.emit("crm:updated", { accountId, phone: lead.phone });
        }
      }
      const labels = labelRepo.getForLead(lead.id);
      io.emit("lead:updated", { accountId, lead: { ...lead, labels } });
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
  if (io) ioRef = io;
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
  if (rt.sock?.authState?.creds?.registered) {
    await logoutWhatsApp(accountId);
  }

  // Pastikan socket sudah siap di mode QR/unregistered
  if (!rt.sock || rt.state.status === "disconnected") {
    if (!ioRef) {
      throw new Error("Server socket belum siap");
    }
    void startWhatsApp(ioRef, accountId, false);
  }

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const liveStatus = getWaState(accountId).status;
    if (liveStatus === "qr") break;
    if (liveStatus === "connected") {
      throw new Error("WhatsApp akun ini sudah terhubung");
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

export async function sendWhatsAppText(
  jid: string,
  text: string,
  simulateTyping = true,
  accountId = 1
): Promise<string | null> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }

  if (simulateTyping) {
    try {
      await rt.sock.sendPresenceUpdate("composing", jid);
      const delayMs = Math.min(2500, Math.max(800, text.length * 18));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      await rt.sock.sendPresenceUpdate("paused", jid);
    } catch {
      // Ignore presence update failures
    }
  }

  const sent = await rt.sock.sendMessage(jid, { text });
  const msgId = sent?.key?.id ?? null;
  markSentByBot(msgId, accountId);
  return msgId;
}

export async function sendWhatsAppImage(
  jid: string,
  imageBuffer: Buffer,
  caption?: string,
  accountId = 1
): Promise<string | null> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }

  const sent = await rt.sock.sendMessage(jid, {
    image: imageBuffer,
    caption: caption?.trim() || undefined,
  });
  const msgId = sent?.key?.id ?? null;
  markSentByBot(msgId, accountId);
  return msgId;
}

export async function logoutWhatsApp(accountId = 1): Promise<void> {
  const rt = getRuntime(accountId);
  const authDir = getAuthDir(accountId);
  if (rt.reconnectTimer) {
    clearTimeout(rt.reconnectTimer);
    rt.reconnectTimer = null;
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
    rt.sock = null;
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

export function isOrderCompletionLabel(labelName: string, accountId = 1): boolean {
  const clean = labelName.trim().toLowerCase();
  if (!clean) return false;
  const crmTrigger = settingsRepo.get("auto_crm_require_label", accountId)?.trim().toLowerCase();
  if (crmTrigger && clean === crmTrigger) return true;
  const rawList =
    settingsRepo.get("order_completion_labels", accountId) ?? "Order Selesai, RO 1, RO 2, RO 3";
  const configured = rawList
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return configured.includes(clean);
}

export const STANDARD_WA_LABELS: Array<{ name: string; color: number }> = [
  { name: "Order masuk", color: 1 },
  { name: "Order Selesai", color: 2 },
  { name: "CRM", color: 4 },
  { name: "RO 1", color: 5 },
  { name: "RO 2", color: 6 },
  { name: "RO 3", color: 7 },
];

export async function ensureStandardWaLabels(accountId = 1): Promise<number> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") return 0;

  const obsoleteNames = new Set(["order baru"]);
  for (const lb of labelRepo.listActive(accountId)) {
    if (obsoleteNames.has(lb.name.trim().toLowerCase())) {
      try {
        await syncDeleteWaLabel(lb, accountId);
        logger.info({ accountId, labelId: lb.id, name: lb.name }, "Removed obsolete WA label automatically");
        await new Promise((r) => setTimeout(r, 350));
      } catch (err) {
        logger.warn({ err, accountId, labelName: lb.name }, "Failed to remove obsolete WA label");
      }
    }
  }

  const existingByLower = new Map(
    labelRepo.listActive(accountId).map((l) => [l.name.trim().toLowerCase(), l])
  );

  let created = 0;
  for (const std of STANDARD_WA_LABELS) {
    const key = std.name.trim().toLowerCase();
    const existing = existingByLower.get(key);
    if (existing) {
      if (key === "order masuk" && existing.name.trim() !== std.name) {
        try {
          await syncCreateOrUpdateWaLabel(
            {
              id: existing.id,
              name: std.name,
              color: existing.color,
            },
            accountId
          );
          await new Promise((r) => setTimeout(r, 350));
        } catch (err) {
          logger.warn({ err, accountId, labelName: std.name }, "Failed to normalize Order masuk label casing");
        }
      }
      continue;
    }
    try {
      const saved = await syncCreateOrUpdateWaLabel({ name: std.name, color: std.color }, accountId);
      existingByLower.set(key, saved);
      created += 1;
      await new Promise((r) => setTimeout(r, 350));
    } catch (err) {
      logger.warn({ err, accountId, labelName: std.name }, "Failed to create standard WA label");
    }
  }

  if (created > 0) {
    logger.info({ accountId, created }, "Standard WA labels provisioned automatically");
  }
  return created;
}

export async function syncCreateOrUpdateWaLabel(
  input: {
    id?: string;
    name: string;
    color: number;
  },
  accountId = 1
): Promise<WaLabel> {
  const id = input.id?.trim() || String(Date.now());
  const cleanName = input.name.trim();
  const color = Math.max(0, Math.min(19, Number(input.color) || 0));

  const rt = getRuntime(accountId);
  if (rt.sock && rt.state.status === "connected") {
    const selfJid = rt.sock.user?.id ?? "";
    await rt.sock.addLabel(selfJid, {
      id,
      name: cleanName,
      color,
      deleted: false,
    });
  }

  const saved = labelRepo.upsert({ accountId, id, name: cleanName, color, deleted: false });
  ioRef?.emit("labels:updated", { accountId, labels: labelRepo.listActive(accountId) });
  return saved;
}

export async function syncDeleteWaLabel(label: WaLabel, accountId?: number): Promise<void> {
  const targetAccountId = accountId ?? label.account_id ?? 1;
  const rt = getRuntime(targetAccountId);
  if (rt.sock && rt.state.status === "connected") {
    const selfJid = rt.sock.user?.id ?? "";
    await rt.sock.addLabel(selfJid, {
      id: label.id,
      name: label.name,
      color: label.color,
      deleted: true,
    });
  }

  labelRepo.upsert({
    accountId: targetAccountId,
    id: label.id,
    name: label.name,
    color: label.color,
    deleted: true,
  });
  ioRef?.emit("labels:updated", { accountId: targetAccountId, labels: labelRepo.listActive(targetAccountId) });
}

export async function syncAssignChatLabel(
  jid: string,
  leadId: number,
  labelId: string,
  assign: boolean,
  skipLabelRules = false,
  accountId?: number
): Promise<WaLabel[]> {
  const leadInitial = leadRepo.findById(leadId);
  const resolvedAccountId = accountId ?? leadInitial?.account_id ?? 1;
  const rt = getRuntime(resolvedAccountId);
  if (rt.sock && rt.state.status === "connected") {
    if (assign) {
      await rt.sock.addChatLabel(jid, labelId);
    } else {
      await rt.sock.removeChatLabel(jid, labelId);
    }
  }

  if (assign) {
    labelRepo.attachToLead(leadId, labelId, resolvedAccountId);
    const leadForCrm = leadRepo.findById(leadId);
    const addedLabel = labelRepo.listActive(resolvedAccountId).find((l) => l.id === labelId);
    if (leadForCrm && addedLabel) {
      crmRepo.enrollOnTriggerLabel(leadForCrm, addedLabel.name);
      if (isOrderCompletionLabel(addedLabel.name, resolvedAccountId)) {
        const confirmed = orderRepo.confirmPendingForLead(leadId);
        for (const ord of confirmed) {
          ioRef?.emit("order:updated", { accountId: resolvedAccountId, order: ord });
        }
      }
      if (!skipLabelRules) {
        void applyAutoLabelRules(leadId, "on_label_assigned", { labelName: addedLabel.name });
      }
    }
  } else {
    labelRepo.detachFromLead(leadId, labelId, resolvedAccountId);
    const leadForCrm = leadRepo.findById(leadId);
    const removedLabel = labelRepo.findById(labelId, resolvedAccountId);
    if (leadForCrm && removedLabel && crmRepo.unenrollOnTriggerLabel(leadForCrm, removedLabel.name)) {
      ioRef?.emit("crm:updated", { accountId: resolvedAccountId, phone: leadForCrm.phone });
    }
  }

  const labels = labelRepo.getForLead(leadId);
  const lead = leadRepo.findById(leadId);
  if (lead) {
    ioRef?.emit("lead:updated", { accountId: resolvedAccountId, lead: { ...lead, labels } });
  }
  return labels;
}

async function executeWaLabelResync(rt: AccountRuntime, accountId: number): Promise<WaLabel[]> {
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  if (rt.rateLimitUntilMs > Date.now()) {
    throw new Error("Sinkronisasi label sedang jeda sementara (rate-limit WhatsApp). Coba lagi 1 menit.");
  }
  try {
    if (rt.authKeysRef) {
      await rt.authKeysRef.set({ "app-state-sync-version": { regular: null } });
    }
    await rt.sock.resyncAppState(["regular"], true);
    rt.hasSyncedLabelsSinceConnect = true;

    const newlyLabeledIds = labelRepo.sweepPendingChatLabelsForAccount(accountId);
    for (const leadId of newlyLabeledIds) {
      const lead = leadRepo.findById(leadId);
      if (lead) {
        const labels = labelRepo.getForLead(lead.id);
        ioRef?.emit("lead:updated", { accountId, lead: { ...lead, labels } });
      }
    }

    const labels = labelRepo.listActive(accountId);
    ioRef?.emit("labels:updated", { accountId, labels });
    return labels;
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    const status = Number((err as { output?: { statusCode?: number }; data?: number })?.output?.statusCode ?? (err as { data?: number })?.data ?? 0);
    if (status === 429 || msg.includes("429") || msg.includes("rate")) {
      rt.rateLimitUntilMs = Date.now() + 60_000;
      logger.warn({ accountId }, "WA label sync hit rate-limit (429), backing off 60s");
    }
    throw err;
  }
}

export async function resyncWaLabels(accountId = 1, force = false): Promise<WaLabel[]> {
  const rt = getRuntime(accountId);
  if (rt.inFlightLabelSync) {
    if (force) {
      rt.pendingForcedLabelResync = true;
    }
    const existingLabels = await rt.inFlightLabelSync;
    if (force && rt.pendingForcedLabelResync) {
      rt.pendingForcedLabelResync = false;
      return resyncWaLabels(accountId, false);
    }
    return existingLabels;
  }

  const run = executeWaLabelResync(rt, accountId).finally(() => {
    if (rt.inFlightLabelSync === run) {
      rt.inFlightLabelSync = null;
    }
  });
  rt.inFlightLabelSync = run;
  return run;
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
  await rt.sock.addOrEditContact(targetJid, {
    fullName: cleanName,
    firstName: cleanName,
    saveOnPrimaryAddressbook,
    ...(lidJid && lidJid.endsWith("@lid") ? { lidJid } : {}),
  });
}
