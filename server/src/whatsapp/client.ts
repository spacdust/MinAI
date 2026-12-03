import fs from "node:fs";
import path from "node:path";
import { Boom } from "@hapi/boom";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";
import type { Server as SocketIOServer } from "socket.io";
import { env } from "../config/env.js";
import { labelRepo, leadRepo, messageRepo, type WaLabel } from "../database/repositories.js";
import { logger } from "../utils/logger.js";
import { extractPhoneFromJid, isPrivateUserJid } from "../utils/phone.js";
import { handleIncomingMessages } from "./messageHandler.js";

export type WaConnectionStatus = "disconnected" | "connecting" | "qr" | "connected";

export interface WaStateSnapshot {
  status: WaConnectionStatus;
  qr: string | null;
  phone: string | null;
  name: string | null;
}

let sock: WASocket | null = null;
let authKeysRef: Awaited<ReturnType<typeof useMultiFileAuthState>>["state"]["keys"] | null = null;
let ioRef: SocketIOServer | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let isStarting = false;
let reconnectAttempts = 0;
let consecutive405Count = 0;

const sentByBotIds = new Set<string>();
const acceptedCallIds = new Set<string>();
const callOfferTimestamps = new Map<string, number>();

const state: WaStateSnapshot = {
  status: "disconnected",
  qr: null,
  phone: null,
  name: null,
};

function getAuthDir(): string {
  return path.join(env.rootDir, "data", "auth_info_baileys");
}

function emitState(): void {
  if (!ioRef) return;
  ioRef.emit("wa:status", {
    status: state.status,
    phone: state.phone,
    name: state.name,
  });
  if (state.status === "qr" && state.qr) {
    ioRef.emit("wa:qr", { qr: state.qr });
  }
}

export function getWaState(): WaStateSnapshot {
  return { ...state };
}

export function getWaSocket(): WASocket | null {
  return sock;
}

export function markSentByBot(waMessageId: string | null | undefined): void {
  if (!waMessageId) return;
  sentByBotIds.add(waMessageId);
  if (sentByBotIds.size > 1000) {
    const first = sentByBotIds.values().next().value;
    if (first) sentByBotIds.delete(first);
  }
}

export function wasSentByBot(waMessageId: string | null | undefined): boolean {
  if (!waMessageId) return false;
  return sentByBotIds.has(waMessageId);
}

export async function resolvePhoneNumber(
  jid: string,
  remoteJidAlt?: string | null
): Promise<string> {
  if (jid.endsWith("@s.whatsapp.net")) {
    return extractPhoneFromJid(jid);
  }
  if (remoteJidAlt && remoteJidAlt.endsWith("@s.whatsapp.net")) {
    return extractPhoneFromJid(remoteJidAlt);
  }
  if (jid.endsWith("@lid") && sock?.signalRepository?.lidMapping) {
    try {
      const pnJid = await sock.signalRepository.lidMapping.getPNForLID(jid);
      if (pnJid) {
        return extractPhoneFromJid(pnJid);
      }
    } catch {
      // Fallback to JID digits below
    }
  }
  return extractPhoneFromJid(jid);
}

export async function fetchProfilePictureUrl(jid: string): Promise<string | null> {
  if (!sock || state.status !== "connected") return null;
  try {
    const url = await sock.profilePictureUrl(jid, "preview");
    return url ?? null;
  } catch {
    return null;
  }
}

export async function startWhatsApp(io: SocketIOServer): Promise<void> {
  ioRef = io;
  if (isStarting) return;
  isStarting = true;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  try {
    const authDir = getAuthDir();
    if (!fs.existsSync(authDir)) {
      fs.mkdirSync(authDir, { recursive: true });
    }

    state.status = "connecting";
    state.qr = null;
    emitState();

    const { state: authState, saveCreds } = await useMultiFileAuthState(authDir);
    authKeysRef = authState.keys;
    let version: [number, number, number];
    try {
      const waWeb = await fetchLatestWaWebVersion({});
      if (waWeb.version && waWeb.isLatest) {
        version = waWeb.version;
      } else {
        version = (await fetchLatestBaileysVersion()).version;
      }
    } catch {
      version = (await fetchLatestBaileysVersion()).version;
    }

    const socket = makeWASocket({
      version,
      auth: authState,
      browser: Browsers.appropriate("Chrome"),
      logger: logger.child({ module: "baileys" }, { level: "warn" }),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });

    sock = socket;

    socket.ev.on("creds.update", saveCreds);

    socket.ev.on("connection.update", (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        reconnectAttempts = 0;
        consecutive405Count = 0;
        state.status = "qr";
        state.qr = qr;
        emitState();
        logger.info("WhatsApp QR code generated (scan via Dashboard)");
      }

      if (connection === "open") {
        reconnectAttempts = 0;
        consecutive405Count = 0;
        state.status = "connected";
        state.qr = null;
        const userId = socket.user?.id ?? "";
        state.phone = userId.split(":")[0]?.split("@")[0] ?? null;
        state.name = socket.user?.name ?? null;
        emitState();
        logger.info({ phone: state.phone, name: state.name }, "WhatsApp connected");

        if (labelRepo.listActive().length <= 1) {
          void resyncWaLabels().catch((err) =>
            logger.warn({ err }, "Initial WA labels resync failed")
          );
        }
      }

      if (connection === "close") {
        const boomErr = lastDisconnect?.error as Boom | undefined;
        const statusCode = boomErr?.output?.statusCode;
        const errorMessage = boomErr?.message ?? "";

        if (statusCode === 405) {
          consecutive405Count += 1;
        } else {
          consecutive405Count = 0;
        }

        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        const tooMany405 = consecutive405Count >= 3;
        const shouldReconnect = !isLoggedOut && !tooMany405;

        state.status = "disconnected";
        state.qr = null;
        state.phone = null;
        state.name = null;
        emitState();

        logger.warn(
          { statusCode, errorMessage, shouldReconnect, consecutive405Count },
          "WhatsApp connection closed"
        );

        if (shouldReconnect && ioRef) {
          reconnectAttempts += 1;
          const delayMs = Math.min(30_000, 3000 * Math.pow(2, Math.min(reconnectAttempts - 1, 3)));
          reconnectTimer = setTimeout(() => {
            void startWhatsApp(ioRef!);
          }, delayMs);
        } else if (isLoggedOut) {
          fs.rmSync(authDir, { recursive: true, force: true });
          logger.warn("WhatsApp logged out, auth folder cleared");
        } else if (tooMany405) {
          logger.error(
            "WhatsApp terus menolak koneksi (405). Hentikan auto-reconnect — silakan klik 'Buat QR & Hubungkan' ulang atau reset sesi di Pengaturan."
          );
        }
      }
    });

    socket.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;
      await handleIncomingMessages(messages as WAMessage[], io);
    });

    socket.ev.on("labels.edit", (label) => {
      labelRepo.upsert({
        id: label.id,
        name: label.name,
        color: label.color ?? 0,
        deleted: Boolean(label.deleted),
      });
      io.emit("labels:updated", { labels: labelRepo.listActive() });
      logger.debug({ labelId: label.id, name: label.name }, "WA label synced");
    });

    socket.ev.on("labels.association", ({ association, type }) => {
      if (association.type !== "label_jid") return;
      const lead = leadRepo.findByJid(association.chatId);
      if (!lead) return;

      if (type === "add") {
        labelRepo.attachToLead(lead.id, association.labelId);
      } else {
        labelRepo.detachFromLead(lead.id, association.labelId);
      }
      const labels = labelRepo.getForLead(lead.id);
      io.emit("lead:updated", { lead: { ...lead, labels } });
    });

    socket.ev.on("call", async (calls) => {
      for (const call of calls) {
        if (!isPrivateUserJid(call.from)) continue;
        const kind = call.isVideo ? "Panggilan video" : "Panggilan suara";

        if (call.status === "offer") {
          const jid = call.from;
          const phone = await resolvePhoneNumber(jid, call.callerPn ?? null);
          const lead = leadRepo.upsertFromIncoming({ jid, phone });
          const existing = messageRepo.findByWaMessageId(call.id);
          if (existing) continue;

          callOfferTimestamps.set(call.id, Date.now());
          const savedMsg = messageRepo.create({
            leadId: lead.id,
            waMessageId: call.id,
            senderType: "customer",
            messageType: "call",
            content: `${kind} masuk`,
          });

          io.emit("chat:message", { leadId: lead.id, message: savedMsg });
          io.emit("lead:updated", { lead });
          io.emit("wa:call", { leadId: lead.id, phone, isVideo: Boolean(call.isVideo) });
          continue;
        }

        const existingCallMsg = messageRepo.findByWaMessageId(call.id);
        if (!existingCallMsg) continue;

        let nextContent: string | null = null;
        if (call.status === "accept") {
          acceptedCallIds.add(call.id);
          nextContent = `${kind} terjawab di perangkat lain`;
        } else if (call.status === "reject") {
          const offerTs = callOfferTimestamps.get(call.id) ?? 0;
          if (Date.now() - offerTs > 2500 && !acceptedCallIds.has(call.id)) {
            nextContent = `${kind} tak terjawab`;
          }
        } else if (call.status === "timeout") {
          if (!acceptedCallIds.has(call.id)) {
            nextContent = `${kind} tak terjawab`;
          }
        } else if (call.status === "terminate") {
          nextContent = acceptedCallIds.has(call.id)
            ? `${kind} terjawab di perangkat lain`
            : `${kind} tak terjawab`;
          acceptedCallIds.delete(call.id);
          callOfferTimestamps.delete(call.id);
        }

        if (nextContent && nextContent !== existingCallMsg.content) {
          const updatedMsg = messageRepo.updateContent(existingCallMsg.id, nextContent);
          if (updatedMsg) {
            io.emit("chat:message", { leadId: existingCallMsg.lead_id, message: updatedMsg });
          }
        }
      }
    });
  } catch (err) {
    state.status = "disconnected";
    emitState();
    logger.error({ err }, "Failed to start WhatsApp client");
  } finally {
    isStarting = false;
  }
}

export async function sendWhatsAppText(
  jid: string,
  text: string,
  simulateTyping = true
): Promise<string | null> {
  if (!sock || state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }

  if (simulateTyping) {
    try {
      await sock.sendPresenceUpdate("composing", jid);
      const delayMs = Math.min(2500, Math.max(800, text.length * 18));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      await sock.sendPresenceUpdate("paused", jid);
    } catch {
      // Ignore presence update failures
    }
  }

  const sent = await sock.sendMessage(jid, { text });
  const msgId = sent?.key?.id ?? null;
  markSentByBot(msgId);
  return msgId;
}

export async function sendWhatsAppImage(
  jid: string,
  imageBuffer: Buffer,
  caption?: string
): Promise<string | null> {
  if (!sock || state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }

  const sent = await sock.sendMessage(jid, {
    image: imageBuffer,
    caption: caption?.trim() || undefined,
  });
  const msgId = sent?.key?.id ?? null;
  markSentByBot(msgId);
  return msgId;
}

export async function logoutWhatsApp(): Promise<void> {
  const authDir = getAuthDir();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempts = 0;
  consecutive405Count = 0;
  try {
    if (sock) {
      await sock.logout();
    }
  } catch (err) {
    logger.warn({ err }, "Error during sock.logout()");
  } finally {
    sock = null;
    fs.rmSync(authDir, { recursive: true, force: true });
    state.status = "disconnected";
    state.qr = null;
    state.phone = null;
    state.name = null;
    emitState();
  }
}

export async function syncCreateOrUpdateWaLabel(input: {
  id?: string;
  name: string;
  color: number;
}): Promise<WaLabel> {
  const id = input.id?.trim() || String(Date.now());
  const cleanName = input.name.trim();
  const color = Math.max(0, Math.min(19, Number(input.color) || 0));

  if (sock && state.status === "connected") {
    const selfJid = sock.user?.id ?? "";
    await sock.addLabel(selfJid, {
      id,
      name: cleanName,
      color,
      deleted: false,
    });
  }

  const saved = labelRepo.upsert({ id, name: cleanName, color, deleted: false });
  ioRef?.emit("labels:updated", { labels: labelRepo.listActive() });
  return saved;
}

export async function syncDeleteWaLabel(label: WaLabel): Promise<void> {
  if (sock && state.status === "connected") {
    const selfJid = sock.user?.id ?? "";
    await sock.addLabel(selfJid, {
      id: label.id,
      name: label.name,
      color: label.color,
      deleted: true,
    });
  }

  labelRepo.upsert({
    id: label.id,
    name: label.name,
    color: label.color,
    deleted: true,
  });
  ioRef?.emit("labels:updated", { labels: labelRepo.listActive() });
}

export async function syncAssignChatLabel(
  jid: string,
  leadId: number,
  labelId: string,
  assign: boolean
): Promise<WaLabel[]> {
  if (sock && state.status === "connected") {
    if (assign) {
      await sock.addChatLabel(jid, labelId);
    } else {
      await sock.removeChatLabel(jid, labelId);
    }
  }

  if (assign) {
    labelRepo.attachToLead(leadId, labelId);
  } else {
    labelRepo.detachFromLead(leadId, labelId);
  }

  const labels = labelRepo.getForLead(leadId);
  const lead = leadRepo.findById(leadId);
  if (lead) {
    ioRef?.emit("lead:updated", { lead: { ...lead, labels } });
  }
  return labels;
}

export async function resyncWaLabels(): Promise<WaLabel[]> {
  if (!sock || state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  if (authKeysRef) {
    await authKeysRef.set({ "app-state-sync-version": { regular: null } });
  }
  await sock.resyncAppState(["regular"], true);
  const labels = labelRepo.listActive();
  ioRef?.emit("labels:updated", { labels });
  return labels;
}

export async function saveWhatsAppContact(
  targetJid: string,
  fullName: string,
  saveOnPrimaryAddressbook = true,
  lidJid?: string | null
): Promise<void> {
  if (!sock || state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  const cleanName = fullName.trim();
  if (!cleanName) {
    throw new Error("Nama kontak tidak boleh kosong");
  }
  await sock.addOrEditContact(targetJid, {
    fullName: cleanName,
    firstName: cleanName,
    saveOnPrimaryAddressbook,
    ...(lidJid && lidJid.endsWith("@lid") ? { lidJid } : {}),
  });
}
