import type { WAMessage } from "@whiskeysockets/baileys";
import type { Server as SocketIOServer } from "socket.io";
import { leadRepo, messageRepo, settingsRepo, type MessageType } from "../database/repositories.js";
import { getKnowledge } from "../knowledge/loader.js";
import { logger } from "../utils/logger.js";
import { isPrivateUserJid } from "../utils/phone.js";
import {
  fetchProfilePictureUrl,
  getWaSocket,
  resolvePhoneNumber,
  wasSentByBot,
} from "./client.js";
import { maybeAutoSaveLeadContact } from "./contactSync.js";
import { MessageDebouncer, type DebouncedPayload } from "./debouncer.js";
import { saveIncomingMedia } from "./media.js";

export type DebouncedMessageProcessor = (
  payload: DebouncedPayload,
  io: SocketIOServer
) => Promise<void>;

let customProcessor: DebouncedMessageProcessor | null = null;
let ioRef: SocketIOServer | null = null;

export function registerMessageProcessor(processor: DebouncedMessageProcessor): void {
  customProcessor = processor;
}

const debouncer = new MessageDebouncer(async (payload) => {
  if (!ioRef) return;
  if (customProcessor) {
    await customProcessor(payload, ioRef);
  } else {
    logger.info(
      { jid: payload.jid, leadId: payload.leadId, messageCount: payload.messageCount },
      "Debounced message ready (LLM processor not registered yet)"
    );
  }
});

interface ParsedIncomingMessage {
  messageType: MessageType;
  displayText: string;
  aiText: string;
  mimeType?: string | null;
  fileName?: string | null;
  hasMedia?: boolean;
}

function unwrapMessageContent(m: WAMessage["message"]): WAMessage["message"] {
  if (!m) return undefined;
  if (m.ephemeralMessage?.message) return unwrapMessageContent(m.ephemeralMessage.message);
  if (m.viewOnceMessage?.message) return unwrapMessageContent(m.viewOnceMessage.message);
  if (m.viewOnceMessageV2?.message) return unwrapMessageContent(m.viewOnceMessageV2.message);
  if (m.documentWithCaptionMessage?.message) {
    return unwrapMessageContent(m.documentWithCaptionMessage.message);
  }
  return m;
}

function parseIncomingMessage(msg: WAMessage): ParsedIncomingMessage | null {
  const m = unwrapMessageContent(msg.message);
  if (!m) return null;

  const text = (
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.buttonsResponseMessage?.selectedDisplayText ??
    m.listResponseMessage?.title ??
    m.templateButtonReplyMessage?.selectedDisplayText ??
    ""
  ).trim();

  if (text) {
    return { messageType: "text", displayText: text, aiText: text };
  }

  if (m.imageMessage) {
    const caption = m.imageMessage.caption?.trim() ?? "";
    return {
      messageType: "image",
      displayText: caption || "📷 Foto",
      aiText: caption
        ? `[Pelanggan mengirim gambar]: ${caption}`
        : "[Pelanggan mengirim gambar]",
      mimeType: m.imageMessage.mimetype,
      hasMedia: true,
    };
  }

  const videoMsg = m.videoMessage ?? m.ptvMessage;
  if (videoMsg) {
    const caption = videoMsg.caption?.trim() ?? "";
    return {
      messageType: "video",
      displayText: caption || "🎥 Video",
      aiText: caption
        ? `[Pelanggan mengirim video]: ${caption}`
        : "[Pelanggan mengirim video]",
      mimeType: videoMsg.mimetype,
      hasMedia: true,
    };
  }

  if (m.audioMessage) {
    const label = m.audioMessage.ptt ? "🎤 Pesan Suara" : "🎵 Audio";
    return {
      messageType: "audio",
      displayText: label,
      aiText: "[Pelanggan mengirim pesan suara/audio]",
      mimeType: m.audioMessage.mimetype,
      hasMedia: true,
    };
  }

  if (m.documentMessage) {
    const fileName = m.documentMessage.fileName ?? "Dokumen";
    const caption = m.documentMessage.caption?.trim() ?? "";
    return {
      messageType: "document",
      displayText: caption || `📄 ${fileName}`,
      aiText: `[Pelanggan mengirim dokumen: ${fileName}]${caption ? ` (${caption})` : ""}`,
      mimeType: m.documentMessage.mimetype,
      fileName,
      hasMedia: true,
    };
  }

  if (m.stickerMessage) {
    return {
      messageType: "sticker",
      displayText: "🎭 Stiker",
      aiText: "[Pelanggan mengirim stiker]",
      mimeType: m.stickerMessage.mimetype,
      hasMedia: true,
    };
  }

  if (m.locationMessage || m.liveLocationMessage) {
    const loc = m.locationMessage ?? m.liveLocationMessage;
    const lat = loc?.degreesLatitude;
    const lng = loc?.degreesLongitude;
    const locText =
      lat !== undefined && lng !== undefined
        ? `📍 Lokasi: https://maps.google.com/?q=${lat},${lng}`
        : "📍 Lokasi dibagikan";
    return { messageType: "location", displayText: locText, aiText: locText };
  }

  if (m.contactMessage) {
    const name = m.contactMessage.displayName ?? "Kontak";
    const contactText = `👤 Kontak: ${name}`;
    return { messageType: "contact", displayText: contactText, aiText: contactText };
  }

  // Ignore internal protocol, context-only, or reaction messages
  return null;
}

function extractCustomerNameFromText(text: string): string | null {
  const match = text.match(/(?:^|\n)\s*[-*]?\s*Nama(?:\s+Penerima)?\s*[:=]\s*([^\n]+)/i);
  if (!match) return null;
  const candidate = match[1].replace(/[*_`]/g, "").trim();
  if (!candidate || candidate === "-" || candidate.length < 2 || candidate.length > 60) {
    return null;
  }
  return candidate;
}

function extractFacebookAdMetadata(
  msg: WAMessage,
  text: string
): { adSource: string | null; adTitle: string | null } {
  const autoDetectEnabled = settingsRepo.get("fb_auto_detect") !== "false";
  const ctx = msg.message?.extendedTextMessage?.contextInfo;
  const adReply = ctx?.externalAdReply;

  if (autoDetectEnabled && adReply) {
    return {
      adSource: adReply.sourceUrl ?? adReply.sourceId ?? "FB_ADS_CTWA",
      adTitle: adReply.title ?? adReply.body ?? "Iklan Facebook",
    };
  }

  const lower = text.toLowerCase();
  const { adsMapping } = getKnowledge();
  for (const rule of adsMapping) {
    if (rule.keyword && lower.includes(rule.keyword.toLowerCase())) {
      return {
        adSource: "KEYWORD_MATCH",
        adTitle: rule.adName,
      };
    }
  }

  return { adSource: null, adTitle: null };
}

export async function handleIncomingMessages(
  messages: WAMessage[],
  io: SocketIOServer
): Promise<void> {
  ioRef = io;

  for (const msg of messages) {
    const jid = msg.key.remoteJid;
    if (!isPrivateUserJid(jid)) continue;

    const parsed = parseIncomingMessage(msg);
    if (!parsed) continue;

    const waMessageId = msg.key.id ?? null;

    let mediaUrl: string | null = null;
    if (parsed.hasMedia) {
      mediaUrl = await saveIncomingMedia(
        msg,
        getWaSocket(),
        parsed.mimeType,
        parsed.fileName
      );
    }

    if (msg.key.fromMe) {
      if (wasSentByBot(waMessageId) || (waMessageId && messageRepo.hasBotMessageId(waMessageId))) {
        continue;
      }

      const phone = await resolvePhoneNumber(jid, msg.key.remoteJidAlt);
      const lead = leadRepo.upsertFromIncoming({ jid, phone });
      const savedMsg = messageRepo.create({
        leadId: lead.id,
        waMessageId,
        senderType: "admin",
        messageType: parsed.messageType,
        content: parsed.displayText,
        mediaUrl,
        mediaMime: parsed.mimeType ?? null,
        mediaName: parsed.fileName ?? null,
      });

      const pauseMinutes = Number(settingsRepo.get("auto_pause_minutes") ?? 60);
      const updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;
      debouncer.clear(jid);

      io.emit("chat:message", { leadId: lead.id, message: savedMsg });
      io.emit("lead:updated", { lead: updatedLead });

      logger.info(
        { jid, leadId: lead.id, pauseMinutes },
        "Admin replied from phone — bot auto-paused for this lead"
      );
      continue;
    }

    const phone = await resolvePhoneNumber(jid, msg.key.remoteJidAlt);
    const { adSource, adTitle } = extractFacebookAdMetadata(msg, parsed.displayText);
    const isNewLead = !leadRepo.findByJid(jid);

    let lead = leadRepo.upsertFromIncoming({
      jid,
      phone,
      pushName: msg.pushName ?? null,
      adSource,
      adTitle,
    });

    const detectedName = extractCustomerNameFromText(parsed.displayText);
    if (detectedName) {
      lead = leadRepo.updateCustomName(lead.id, detectedName) ?? lead;
    }

    if (isNewLead) {
      void maybeAutoSaveLeadContact(lead.id, "on_new_chat", { io });
    }
    if (detectedName || lead.push_name || lead.custom_name) {
      void maybeAutoSaveLeadContact(lead.id, "on_name_known", {
        overrideName: detectedName ?? undefined,
        io,
      });
    }

    const savedMsg = messageRepo.create({
      leadId: lead.id,
      waMessageId,
      senderType: "customer",
      messageType: parsed.messageType,
      content: parsed.displayText,
      mediaUrl,
      mediaMime: parsed.mimeType ?? null,
      mediaName: parsed.fileName ?? null,
    });

    io.emit("chat:message", { leadId: lead.id, message: savedMsg });
    io.emit("lead:updated", { lead });

    if (!lead.avatar_url) {
      void fetchProfilePictureUrl(jid).then((url) => {
        if (!url) return;
        const withAvatar = leadRepo.updateAvatarUrl(lead.id, url);
        if (withAvatar) {
          io.emit("lead:updated", { lead: withAvatar });
        }
      });
    }

    const botEnabled = settingsRepo.get("bot_enabled") !== "false";
    const isPaused = leadRepo.isCurrentlyPaused(lead);

    if (!botEnabled || isPaused) {
      logger.debug({ jid, botEnabled, isPaused }, "Skipping AI reply (bot off or lead paused)");
      continue;
    }

    debouncer.enqueue(jid, lead.id, parsed.aiText);
  }
}
