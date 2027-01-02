import fs from "node:fs";
import path from "node:path";
import type { WAMessage } from "@whiskeysockets/baileys";
import type { Server as SocketIOServer } from "socket.io";
import { env } from "../config/env.js";
import { crmRepo, labelRepo, leadRepo, messageRepo, settingsRepo, type MessageType } from "../database/repositories.js";
import { getKnowledge } from "../knowledge/loader.js";
import { hasActiveTimedBroadcastPromo } from "../llm/catalogRules.js";
import { evaluateLeadPolicy } from "../automation/policyGate.js";
import { logActivity } from "../utils/activityLogger.js";
import { logger } from "../utils/logger.js";
import { isGroupJid, isPrivateUserJid } from "../utils/phone.js";
import {
  fetchProfilePictureUrl,
  maybeRefreshLeadAvatar,
  getWaSocket,
  getWaState,
  normalizeDeviceJid,
  rememberParticipantName,
  resolveGroupSubject,
  resolveLeadChatKeys,
  resolveMentionDisplayName,
  resolvePhoneNumber,
  sendWhatsAppText,
  wasSentByBot,
} from "./client.js";
import { notifyAccountAdmins } from "./adminNotify.js";
import { applyAutoLabelRules } from "./autoLabeler.js";
import { maybeAutoSaveLeadContact } from "./contactSync.js";
import { syncManualOrderAndNameFromText } from "./manualOrderParser.js";
import { MessageDebouncer, type DebouncedPayload } from "./debouncer.js";
import { saveIncomingMedia } from "./media.js";

export type DebouncedMessageProcessor = (
  payload: DebouncedPayload,
  io: SocketIOServer
) => Promise<void>;

let customProcessor: DebouncedMessageProcessor | null = null;
let ioRef: SocketIOServer | null = null;
const processingWaMessageIds = new Set<string>();
const recoveringLeadIds = new Set<number>();
let lastIncomingActivityMs = 0;

export function hasPendingDebouncers(): boolean {
  return debouncer.hasAnyPending();
}

export function hasInFlightIncomingMessages(): boolean {
  return processingWaMessageIds.size > 0;
}

export function hasRecentIncomingActivity(withinMs = 20_000): boolean {
  return lastIncomingActivityMs > 0 && Date.now() - lastIncomingActivityMs < withinMs;
}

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

const NON_TEXT_ESCALATION_TYPES = new Set<MessageType>([
  "image",
  "video",
  "audio",
  "sticker",
  "document",
  "contact",
]);

function unwrapMessageContent(m: WAMessage["message"]): WAMessage["message"] {
  if (!m) return undefined;
  if (m.ephemeralMessage?.message) return unwrapMessageContent(m.ephemeralMessage.message);
  if (m.viewOnceMessage?.message) return unwrapMessageContent(m.viewOnceMessage.message);
  if (m.viewOnceMessageV2?.message) return unwrapMessageContent(m.viewOnceMessageV2.message);
  if (m.viewOnceMessageV2Extension?.message) {
    return unwrapMessageContent(m.viewOnceMessageV2Extension.message);
  }
  if (m.lottieStickerMessage?.message) {
    return unwrapMessageContent(m.lottieStickerMessage.message);
  }
  if (m.associatedChildMessage?.message) {
    return unwrapMessageContent(m.associatedChildMessage.message);
  }
  if (m.documentWithCaptionMessage?.message) {
    return unwrapMessageContent(m.documentWithCaptionMessage.message);
  }
  if (m.editedMessage?.message) {
    return unwrapMessageContent(m.editedMessage.message);
  }
  if (m.groupStatusMentionMessage?.message) {
    return unwrapMessageContent(m.groupStatusMentionMessage.message);
  }
  if (m.botInvokeMessage?.message) {
    return unwrapMessageContent(m.botInvokeMessage.message);
  }
  return m;
}

export function parseIncomingMessage(msg: WAMessage): ParsedIncomingMessage | null {
  const unwrapped = unwrapMessageContent(msg.message);
  const m =
    unwrapped?.associatedChildMessage?.message
      ? unwrapMessageContent(unwrapped.associatedChildMessage.message) ?? unwrapped
      : unwrapped?.botInvokeMessage?.message
        ? unwrapMessageContent(unwrapped.botInvokeMessage.message) ?? unwrapped
        : unwrapped;
  if (!m) return null;

  let interactiveFlowText = "";
  const nativeParamsRaw = m.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (nativeParamsRaw) {
    try {
      const parsedFlow = JSON.parse(nativeParamsRaw) as {
        id?: string;
        display_text?: string;
        title?: string;
      };
      interactiveFlowText =
        parsedFlow.display_text?.trim() || parsedFlow.title?.trim() || parsedFlow.id?.trim() || "";
    } catch {
      interactiveFlowText = "";
    }
  }

  const text = (
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.buttonsResponseMessage?.selectedDisplayText ??
    m.listResponseMessage?.title ??
    m.templateButtonReplyMessage?.selectedDisplayText ??
    m.interactiveResponseMessage?.body?.text ??
    (interactiveFlowText || undefined) ??
    m.interactiveMessage?.body?.text ??
    m.interactiveMessage?.header?.title ??
    m.templateMessage?.hydratedTemplate?.hydratedContentText ??
    m.buttonsMessage?.contentText ??
    m.listMessage?.description ??
    m.listMessage?.title ??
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
    const isGif = Boolean(m.videoMessage?.gifPlayback);
    return {
      messageType: "video",
      displayText: caption || (isGif ? "🎞️ GIF" : "🎥 Video"),
      aiText: caption
        ? `[Pelanggan mengirim ${isGif ? "GIF" : "video"}]: ${caption}`
        : `[Pelanggan mengirim ${isGif ? "GIF" : "video"}]`,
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

  if (m.stickerPackMessage) {
    const packName = m.stickerPackMessage.name?.trim();
    return {
      messageType: "sticker",
      displayText: packName ? `🎭 Paket Stiker: ${packName}` : "🎭 Paket Stiker",
      aiText: packName
        ? `[Pelanggan mengirim paket stiker: ${packName}]`
        : "[Pelanggan mengirim paket stiker]",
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

  if (m.contactsArrayMessage) {
    const names = (m.contactsArrayMessage.contacts ?? [])
      .map((c) => c.displayName?.trim())
      .filter(Boolean)
      .join(", ");
    const contactText = names ? `👤 Kontak: ${names}` : "👤 Beberapa Kontak";
    return { messageType: "contact", displayText: contactText, aiText: contactText };
  }

  if (m.orderMessage) {
    const title = m.orderMessage.orderTitle?.trim() || "Pesanan Katalog WA";
    const msgText = m.orderMessage.message?.trim() || "";
    const count = m.orderMessage.itemCount ? ` (${m.orderMessage.itemCount} item)` : "";
    const orderText = `🛒 ${title}${count}${msgText ? `: ${msgText}` : ""}`;
    return { messageType: "text", displayText: orderText, aiText: orderText };
  }

  if (m.productMessage) {
    const title = m.productMessage.product?.title?.trim() || "Produk Katalog";
    const body = m.productMessage.body?.trim() || "";
    const prodText = body ? `🛍️ ${title}: ${body}` : `🛍️ Tanya Produk: ${title}`;
    return { messageType: "text", displayText: prodText, aiText: prodText };
  }

  const pollMsg =
    m.pollCreationMessage ?? m.pollCreationMessageV2 ?? m.pollCreationMessageV3;
  if (pollMsg?.name?.trim()) {
    const pollText = `📊 Polling: ${pollMsg.name.trim()}`;
    return { messageType: "text", displayText: pollText, aiText: pollText };
  }

  if (m.eventMessage?.name?.trim()) {
    const eventText = `📅 Acara: ${m.eventMessage.name.trim()}`;
    return { messageType: "text", displayText: eventText, aiText: eventText };
  }

  if (m.albumMessage) {
    const imgCount = m.albumMessage.expectedImageCount ?? 0;
    const vidCount = m.albumMessage.expectedVideoCount ?? 0;
    const total = imgCount + vidCount;
    const albumText = total > 0 ? `🖼️ Album (${total} media)` : "🖼️ Album Media";
    return { messageType: "image", displayText: albumText, aiText: albumText };
  }

  // Ignore internal protocol, context-only, or reaction messages
  return null;
}

export async function extractQuotedContext(
  msg: WAMessage,
  accountId: number,
  customerLabel: string | null
): Promise<{
  quotedWaMessageId: string | null;
  quotedSender: string | null;
  quotedContent: string | null;
}> {
  const m = unwrapMessageContent(msg.message);
  if (!m) {
    return { quotedWaMessageId: null, quotedSender: null, quotedContent: null };
  }
  const ctx =
    m.extendedTextMessage?.contextInfo ??
    m.imageMessage?.contextInfo ??
    m.videoMessage?.contextInfo ??
    m.documentMessage?.contextInfo ??
    m.audioMessage?.contextInfo ??
    m.stickerMessage?.contextInfo;
  const stanzaId = ctx?.stanzaId?.trim() || null;
  if (!stanzaId) {
    return { quotedWaMessageId: null, quotedSender: null, quotedContent: null };
  }

  const isGroup = Boolean(msg.key?.remoteJid?.endsWith("@g.us"));
  const resolvedGroupParticipant =
    isGroup && ctx?.participant
      ? await resolveMentionDisplayName(ctx.participant, accountId)
      : null;

  const refMsg = messageRepo.findByWaMessageId(stanzaId, accountId);
  if (refMsg) {
    let qSender = refMsg.sender_type === "customer" ? customerLabel || "Pelanggan" : "Anda";
    let qContent = refMsg.content;
    if (isGroup && refMsg.sender_type === "customer") {
      const grpMatch = refMsg.content.match(/^([^:\n]{1,50}):\s*([\s\S]*)$/);
      if (grpMatch) {
        qSender = grpMatch[1].trim();
        qContent = grpMatch[2];
      } else if (resolvedGroupParticipant) {
        qSender = resolvedGroupParticipant;
      }
    }
    return {
      quotedWaMessageId: stanzaId,
      quotedSender: qSender,
      quotedContent: qContent,
    };
  }

  const qm = unwrapMessageContent(ctx?.quotedMessage ?? undefined);
  const quotedContent =
    qm?.conversation ||
    qm?.extendedTextMessage?.text ||
    qm?.imageMessage?.caption ||
    (qm?.imageMessage ? "📷 Foto" : null) ||
    qm?.videoMessage?.caption ||
    (qm?.videoMessage ? "🎥 Video" : null) ||
    qm?.documentMessage?.fileName ||
    (qm?.documentMessage ? "📄 Dokumen" : null) ||
    (qm?.audioMessage ? "🎤 Pesan suara" : null) ||
    (qm?.stickerMessage ? "🎭 Stiker" : null) ||
    "Pesan";

  const waUser = getWaSocket(accountId)?.user as { id?: string; lid?: string } | undefined;
  const ownNum = waUser?.id?.split(":")[0]?.split("@")[0] ?? null;
  const ownLid = waUser?.lid?.split(":")[0]?.split("@")[0] ?? null;
  const partNum = ctx?.participant?.split(":")[0]?.split("@")[0] ?? null;
  const isOwnQuoted = Boolean(
    partNum && ((ownNum && ownNum === partNum) || (ownLid && ownLid === partNum))
  );

  return {
    quotedWaMessageId: stanzaId,
    quotedSender: isOwnQuoted
      ? "Anda"
      : resolvedGroupParticipant || customerLabel || "Pelanggan",
    quotedContent,
  };
}

export async function resolveMentionsInText(
  text: string,
  msg: WAMessage,
  accountId: number
): Promise<string> {
  if (!text || !text.includes("@")) return text;
  const m = unwrapMessageContent(msg.message);
  if (!m) return text;

  const ctx =
    m.extendedTextMessage?.contextInfo ??
    m.imageMessage?.contextInfo ??
    m.videoMessage?.contextInfo;
  const mentioned = ctx?.mentionedJid ?? [];

  let out = text;
  if (Array.isArray(mentioned)) {
    for (const mJid of mentioned) {
      if (!mJid) continue;
      const digits = mJid.split("@")[0]?.split(":")[0];
      if (!digits) continue;
      const resolved = await resolveMentionDisplayName(mJid, accountId);
      if (resolved && resolved !== digits) {
        const escaped = digits.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        out = out.replace(new RegExp(`@${escaped}\\b`, "g"), `@${resolved}`);
      }
    }
  }

  // Fallback: resolve any remaining @<digits> (e.g., inside quoted text where mentionedJid isn't attached)
  const rawDigitMentions = out.match(/@(\d{8,20})\b/g);
  if (rawDigitMentions) {
    for (const token of Array.from(new Set(rawDigitMentions))) {
      const digits = token.slice(1);
      const resolved =
        (await resolveMentionDisplayName(`${digits}@lid`, accountId)) ??
        (await resolveMentionDisplayName(`${digits}@s.whatsapp.net`, accountId));
      if (resolved && resolved !== digits) {
        out = out.replace(new RegExp(`@${digits}\\b`, "g"), `@${resolved}`);
      }
    }
  }
  return out;
}

function extractFacebookAdMetadata(
  msg: WAMessage,
  text: string,
  accountId = 1
): { adSource: string | null; adTitle: string | null } {
  const autoDetectEnabled = settingsRepo.get("fb_auto_detect", accountId) !== "false";
  const ctx = msg.message?.extendedTextMessage?.contextInfo;
  const adReply = ctx?.externalAdReply;

  if (autoDetectEnabled && adReply) {
    return {
      adSource: adReply.sourceUrl ?? adReply.sourceId ?? "FB_ADS_CTWA",
      adTitle: adReply.title ?? adReply.body ?? "Iklan Facebook",
    };
  }

  const lower = text.toLowerCase();
  const { adsMapping } = getKnowledge(accountId);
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
  io: SocketIOServer,
  accountId = 1,
  upsertType: "notify" | "append" = "notify"
): Promise<void> {
  ioRef = io;
  if (messages.length > 0 && upsertType === "notify") {
    lastIncomingActivityMs = Date.now();
  }

  for (const msg of messages) {
    const rawJid = msg.key.remoteJid;
    const isGroup = isGroupJid(rawJid);
    if (!isPrivateUserJid(rawJid) && !isGroup) continue;
    const jid = isGroup ? rawJid : normalizeDeviceJid(rawJid);

    // Handle protocolMessage (REVOKE = 0 / MESSAGE_EDIT = 14) for 2-way WA sync
    const protoMsg = msg.message?.protocolMessage;
    if (protoMsg) {
      const targetId = protoMsg.key?.id;
      if (targetId && protoMsg.type === 0) {
        const updated = messageRepo.markDeletedByWaId(targetId, accountId);
        if (updated) {
          io.emit("chat:message_updated", { accountId, leadId: updated.lead_id, message: updated });
        }
        continue;
      }
      if (targetId && protoMsg.type === 14 && protoMsg.editedMessage) {
        const editedInner = protoMsg.editedMessage;
        const newText = (
          editedInner.conversation ??
          editedInner.extendedTextMessage?.text ??
          editedInner.imageMessage?.caption ??
          editedInner.videoMessage?.caption ??
          ""
        ).trim();
        if (newText) {
          const updated = messageRepo.updateContentByWaId(targetId, accountId, newText);
          if (updated) {
            io.emit("chat:message_updated", { accountId, leadId: updated.lead_id, message: updated });
          }
        }
        continue;
      }
    }

    const reactMsg = unwrapMessageContent(msg.message)?.reactionMessage;
    if (reactMsg?.key?.id) {
      const targetWaId = reactMsg.key.id;
      const emoji = String(reactMsg.text ?? "").trim();
      const actor = msg.key.fromMe ? "Anda" : jid;
      const updated = messageRepo.upsertReactionByWaId(targetWaId, accountId, actor, emoji);
      if (updated) {
        io.emit("chat:message_updated", { accountId, leadId: updated.lead_id, message: updated });
      }
      continue;
    }

    const keyAny = msg.key as { remoteJidAlt?: string; senderPn?: string } | undefined;
    const altPnJid = keyAny?.remoteJidAlt || keyAny?.senderPn || null;
    const rawTs = Number((msg as { messageTimestamp?: unknown }).messageTimestamp ?? 0);
    const msgTimestampMs = Number.isFinite(rawTs) && rawTs > 0 ? (rawTs > 1e12 ? rawTs : rawTs * 1000) : null;
    const msgCreatedAt = msgTimestampMs
      ? new Date(msgTimestampMs).toISOString().replace("T", " ").slice(0, 19)
      : null;
    const isStaleAppend =
      upsertType === "append" &&
      msgTimestampMs !== null &&
      Date.now() - msgTimestampMs > 15 * 60_000;

    const parsed = parseIncomingMessage(msg);
    if (!parsed) {
      const rawKeys = Object.keys(msg.message ?? {}).filter(
        (k) =>
          k !== "messageContextInfo" &&
          k !== "protocolMessage" &&
          k !== "reactionMessage" &&
          k !== "senderKeyDistributionMessage"
      );
      if (rawKeys.length > 0 || !msg.message) {
        logger.info(
          { msgId: msg.key.id, rawKeys, hasMessage: Boolean(msg.message), stubType: msg.messageStubType },
          "Ignored unhandled WA message type"
        );
        if (!msg.message && msg.key?.id && msg.key?.remoteJid) {
          const sock = getWaSocket(accountId) as
            | (ReturnType<typeof getWaSocket> & {
                requestPlaceholderResend?: (
                  key: WAMessage["key"],
                  msgData?: Partial<WAMessage>
                ) => Promise<unknown>;
              })
            | null;
          if (sock?.requestPlaceholderResend) {
            void sock.requestPlaceholderResend(msg.key, msg).catch(() => {});
          }
        }
        try {
          fs.writeFileSync(
            path.join(env.rootDir, "data", "last-ignored-msg.json"),
            JSON.stringify(
              {
                at: new Date().toISOString(),
                msgId: msg.key.id,
                fromMe: msg.key.fromMe,
                hasMessage: Boolean(msg.message),
                stubType: msg.messageStubType ?? null,
                stubParams: msg.messageStubParameters ?? null,
                rawKeys,
                messagePreview: msg.message ?? null,
              },
              null,
              2
            )
          );
        } catch {
          // ignore
        }
      }
      continue;
    }

    const waMessageId = msg.key.id ?? null;
    const dedupKey = waMessageId ? `${accountId}:${waMessageId}` : null;

    if (waMessageId && dedupKey) {
      if (processingWaMessageIds.has(dedupKey) || messageRepo.findByWaMessageId(waMessageId, accountId)) {
        logger.debug({ accountId, waMessageId, jid }, "Skipping duplicate incoming WA message");
        continue;
      }
      processingWaMessageIds.add(dedupKey);
    }

    try {
      if (
        msg.key.fromMe &&
        (wasSentByBot(waMessageId, accountId) ||
          (waMessageId && messageRepo.hasBotMessageId(waMessageId, accountId)))
      ) {
        continue;
      }

      let mediaUrl: string | null = null;
      if (parsed.hasMedia) {
        try {
          const unwrapped = unwrapMessageContent(msg.message);
          const mediaMsg = unwrapped ? ({ ...msg, message: unwrapped } as WAMessage) : msg;
          mediaUrl = await Promise.race<string | null>([
            saveIncomingMedia(
              mediaMsg,
              getWaSocket(accountId),
              parsed.mimeType,
              parsed.fileName
            ),
            new Promise<null>((_, reject) =>
              setTimeout(() => reject(new Error("Media download timeout (12s)")), 12_000)
            ),
          ]);
        } catch (mediaErr) {
          logger.warn(
            { err: mediaErr, accountId, jid, waMessageId },
            "Failed to download incoming WA media, saving message without mediaUrl"
          );
        }
      }

    if (msg.key.fromMe) {
      if (
        wasSentByBot(waMessageId, accountId) ||
        (waMessageId && messageRepo.hasBotMessageId(waMessageId, accountId))
      ) {
        continue;
      }

      const phone = isGroup ? jid.split("@")[0] ?? jid : await resolvePhoneNumber(jid, altPnJid, accountId);
      const groupSubject = isGroup ? await resolveGroupSubject(jid, accountId) : null;
      const lead = leadRepo.upsertFromIncoming({
        accountId,
        jid,
        phone,
        pushName: groupSubject ?? undefined,
        status: isGroup ? "WHITELIST" : undefined,
        markUnread: false,
      });
      const adminQuoted = await extractQuotedContext(
        msg,
        accountId,
        lead.custom_name || lead.push_name || lead.phone
      );
      const savedMsg = messageRepo.create({
        accountId,
        leadId: lead.id,
        waMessageId,
        senderType: "admin",
        messageType: parsed.messageType,
        content: parsed.displayText,
        mediaUrl,
        mediaMime: parsed.mimeType ?? null,
        mediaName: parsed.fileName ?? null,
        quotedWaMessageId: adminQuoted.quotedWaMessageId,
        quotedSender: adminQuoted.quotedSender,
        quotedContent: adminQuoted.quotedContent,
        createdAt: msgCreatedAt ?? null,
      });

      const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
      let updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;
      if (parsed.displayText) {
        updatedLead = await syncManualOrderAndNameFromText({
          accountId,
          lead: updatedLead,
          text: parsed.displayText,
          actor: "admin",
          io,
          detectOrder: upsertType !== "append",
        });
      }
      debouncer.clear(jid, accountId);

      const freshFromMeLead = leadRepo.findById(updatedLead.id) ?? updatedLead;
      io.emit("lead:updated", {
        accountId,
        lead: {
          ...freshFromMeLead,
          last_sender: savedMsg.sender_type,
          last_message_preview: savedMsg.content,
          labels: labelRepo.getForLead(freshFromMeLead.id),
        },
      });
      io.emit("chat:message", { accountId, leadId: lead.id, message: savedMsg });

      logger.info(
        { accountId, jid, leadId: lead.id, pauseMinutes },
        "Admin replied from phone — bot auto-paused for this lead"
      );
      logActivity({
        accountId,
        actor: "device",
        category: "chat",
        action: "device_reply_pause",
        summary: `HP Utama membalas chat ${lead.custom_name || lead.push_name || lead.phone} (AI otomatis dijeda ${pauseMinutes ? `${pauseMinutes} menit` : "permanen"})`,
        target: lead.phone,
        detail: parsed.displayText ? parsed.displayText.slice(0, 140) : undefined,
      });
      continue;
    }

    if (isGroup && msg.key.participant && msg.pushName) {
      rememberParticipantName(accountId, msg.key.participant, msg.pushName);
    }

    const phone = isGroup ? jid.split("@")[0] ?? jid : await resolvePhoneNumber(jid, altPnJid, accountId);
    const groupSubject = isGroup ? await resolveGroupSubject(jid, accountId) : null;
    const { adSource, adTitle } = isGroup
      ? { adSource: null, adTitle: null }
      : extractFacebookAdMetadata(msg, parsed.displayText, accountId);
    const prevLead = leadRepo.findByJid(jid, accountId) ?? (!isGroup && phone ? leadRepo.findByPhone(phone, accountId) : undefined);
    const isNewLead = !prevLead || prevLead.status === "HISTORY_CHAT";

    let lead = leadRepo.upsertFromIncoming({
      accountId,
      jid,
      phone,
      pushName: isGroup ? groupSubject || msg.pushName || jid : msg.pushName ?? null,
      adSource,
      adTitle,
      status: isGroup ? "WHITELIST" : undefined,
      markUnread: true,
    });
    if (!isGroup && lead.phone) {
      lead = leadRepo.inheritBroadcastStateFromSibling(lead.id) ?? lead;
    }

    const activeTimedPromo = hasActiveTimedBroadcastPromo(accountId, lead);
    // Only replace expired/unbounded promo when an actual Meta externalAdReply arrives;
    // never revoke active promo because of a keyword match like "Lihat Katalog untuk cek PROMO".
    const isRealExternalAdClick = Boolean(adSource && adSource !== "KEYWORD_MATCH");
    if (!isGroup && isRealExternalAdClick && lead.broadcast_promo_active && !activeTimedPromo) {
      leadRepo.setBroadcastPromoActive(lead.id, false);
      lead = leadRepo.findById(lead.id) ?? { ...lead, broadcast_promo_active: 0 };
    }

    if (!isGroup && lead.broadcast_pending_reply === 1) {
      const replyMode = lead.broadcast_reply_mode;
      lead = leadRepo.setBroadcastState(lead.id, false) ?? lead;
      if (lead.status !== "WHITELIST") {
        if (replyMode === "admin") {
          leadRepo.updateStatus(lead.id, "NEED_HUMAN");
          lead = leadRepo.setPaused(lead.id, true) ?? leadRepo.findById(lead.id) ?? lead;
        } else {
          // Mode "ai" (Dijawab AI Otomatis): aktifkan kembali AI untuk nomor ini saat pelanggan membalas
          if (lead.is_paused) {
            lead = leadRepo.setPaused(lead.id, false) ?? lead;
          }
          if (
            lead.status === "NEED_HUMAN" ||
            lead.status === "CRM_NEED_HUMAN" ||
            lead.status === "HISTORY_CHAT"
          ) {
            leadRepo.updateStatus(lead.id, "ASKING");
            lead = leadRepo.findById(lead.id) ?? lead;
          }
        }
      }
    }

    if (!isGroup) {
      if (jid.endsWith("@lid")) labelRepo.recordLeadLid(accountId, lead.id, jid);
      if (altPnJid && altPnJid.endsWith("@lid")) labelRepo.recordLeadLid(accountId, lead.id, altPnJid);
    }

    const resolvedDisplayText = await resolveMentionsInText(parsed.displayText, msg, accountId);
    const storedText =
      isGroup && msg.pushName?.trim()
        ? `${msg.pushName.trim()}: ${resolvedDisplayText}`
        : resolvedDisplayText;

    if (isNewLead) {
      const chatKeys = await resolveLeadChatKeys(accountId, jid, phone);
      labelRepo.syncLabelsForLead(accountId, lead.id, chatKeys);
    }

    const isWhitelisted = lead.status === "WHITELIST";
    if (!isWhitelisted) {
      if (isNewLead) {
        void maybeAutoSaveLeadContact(lead.id, "on_new_chat", { io });
        void applyAutoLabelRules(lead.id, "on_new_chat");
      }
      if (parsed.messageType === "text" && parsed.displayText) {
        void applyAutoLabelRules(lead.id, "on_keyword", { text: parsed.displayText });
      }
      if (parsed.displayText) {
        lead = await syncManualOrderAndNameFromText({
          accountId,
          lead,
          text: parsed.displayText,
          actor: "customer",
          io,
          detectOrder: upsertType !== "append",
        });
      }
    }

    const mapsMatch = parsed.displayText.match(
      /https?:\/\/(?:maps\.google\.com|www\.google\.com\/maps|maps\.app\.goo\.gl|goo\.gl\/maps)[^\s]*/i
    );
    if (mapsMatch?.[0]) {
      const updatedWithLoc = leadRepo.updateShareloc(lead.id, mapsMatch[0]);
      if (updatedWithLoc) {
        lead = updatedWithLoc;
      }
    }

    const custQuoted = await extractQuotedContext(
      msg,
      accountId,
      lead.custom_name || lead.push_name || lead.phone
    );
    if (custQuoted.quotedContent) {
      custQuoted.quotedContent = await resolveMentionsInText(
        custQuoted.quotedContent,
        msg,
        accountId
      );
    }
    const savedMsg = messageRepo.create({
      accountId,
      leadId: lead.id,
      waMessageId,
      senderType: "customer",
      messageType: parsed.messageType,
      content: storedText,
      mediaUrl,
      mediaMime: parsed.mimeType ?? null,
      mediaName: parsed.fileName ?? null,
      quotedWaMessageId: custQuoted.quotedWaMessageId,
      quotedSender: custQuoted.quotedSender,
      quotedContent: custQuoted.quotedContent,
      createdAt: msgCreatedAt ?? null,
    });

    const freshLead = leadRepo.findById(lead.id) ?? lead;
    io.emit("lead:updated", {
      accountId,
      lead: {
        ...freshLead,
        last_sender: savedMsg.sender_type,
        last_message_preview: savedMsg.content,
        labels: labelRepo.getForLead(freshLead.id),
      },
    });
    io.emit("chat:message", { accountId, leadId: lead.id, message: savedMsg });

    void maybeRefreshLeadAvatar(accountId, freshLead, jid, io);

    const policy = evaluateLeadPolicy(accountId, lead);

    if (!policy.canAutoReplyAi) {
      if (
        !isStaleAppend &&
        policy.shouldEscalateCrmOnReply &&
        !messageRepo.hasRecentAdminReply(lead.id, 15)
      ) {
        leadRepo.updateStatus(lead.id, "CRM_NEED_HUMAN");
        await applyAutoLabelRules(lead.id, "on_status", { status: "CRM_NEED_HUMAN" });
        const crmEscalatedLead = leadRepo.findById(lead.id) ?? {
          ...lead,
          status: "CRM_NEED_HUMAN" as const,
        };
        io.emit("lead:updated", {
          accountId,
          lead: { ...crmEscalatedLead, labels: labelRepo.getForLead(crmEscalatedLead.id) },
        });
        io.emit("bot:escalation", {
          accountId,
          leadId: lead.id,
          phone: lead.phone,
          reason: "Pelanggan CRM membalas chat — butuh tindak lanjut admin",
        });
        notifyAccountAdmins(
          accountId,
          "admin_notify_template_crm_escalation",
          {
            nama: lead.custom_name ?? lead.push_name ?? lead.phone,
            phone: lead.phone,
            alasan: "Pelanggan CRM membalas chat — butuh tindak lanjut admin.",
          },
          "crm reply escalation"
        );
        logActivity({
          accountId,
          actor: "bot",
          category: "crm",
          action: "crm_reply_escalate",
          summary: `Pelanggan CRM ${lead.custom_name || lead.push_name || lead.phone} membalas -> CRM Butuh Admin`,
          target: lead.phone,
        });
      }
      logger.debug(
        {
          accountId,
          jid,
          aiAutoReplyEnabled: policy.aiSwitchEnabled,
          isCrm: policy.isCrm,
          isPaused: policy.isPaused,
          blockReason: policy.aiBlockReason,
        },
        "Skipping AI reply (bot off or lead paused)"
      );
      continue;
    }

    const isLocationEscalation =
      parsed.messageType === "location" &&
      settingsRepo.get("auto_escalate_location", accountId) === "true";
    const isNonTextEscalation =
      NON_TEXT_ESCALATION_TYPES.has(parsed.messageType) &&
      settingsRepo.get("auto_escalate_non_text", accountId) !== "false";

    if (
      !isStaleAppend &&
      !isWhitelisted &&
      (isLocationEscalation || isNonTextEscalation)
    ) {
      debouncer.clear(jid, accountId);
      const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
      const isCrmNonText = policy.isCrm;
      const nextStatus = isCrmNonText
        ? "CRM_NEED_HUMAN"
        : "NEED_HUMAN";
      leadRepo.updateStatus(lead.id, nextStatus);
      const escalatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;
      await applyAutoLabelRules(lead.id, "on_status", { status: nextStatus });
      const reason = `Pelanggan mengirim pesan non-teks (${parsed.displayText}) — dialihkan ke admin`;

      io.emit("lead:updated", {
        accountId,
        lead: { ...escalatedLead, labels: labelRepo.getForLead(escalatedLead.id) },
      });
      io.emit("bot:escalation", {
        accountId,
        leadId: lead.id,
        phone: lead.phone,
        reason,
      });

      notifyAccountAdmins(
        accountId,
        isCrmNonText ? "admin_notify_template_crm_nontext" : "admin_notify_template_nontext",
        {
          nama: lead.custom_name ?? lead.push_name ?? lead.phone,
          phone: lead.phone,
          pesan: parsed.displayText,
        },
        isCrmNonText ? "crm non-text escalation" : "non-text escalation"
      );

      logger.info({ accountId, jid, leadId: lead.id, messageType: parsed.messageType }, "Escalated non-text message to human admin");
      logActivity({
        accountId,
        actor: "bot",
        category: "chat",
        action: "nontext_escalate",
        summary: `Pesan non-teks (${parsed.displayText}) dari ${lead.custom_name || lead.push_name || lead.phone} -> ${nextStatus}`,
        target: lead.phone,
      });
      continue;
    }

      if (!isStaleAppend && !isWhitelisted) {
        debouncer.enqueue(jid, lead.id, parsed.aiText, accountId);
      }
    } catch (msgErr) {
      logger.error(
        { err: msgErr, accountId, jid, waMessageId },
        "Error processing incoming WA message (isolated per-message so batch continues)"
      );
    } finally {
      if (dedupKey) {
        processingWaMessageIds.delete(dedupKey);
      }
    }
  }
}

export async function recoverRecentUnansweredLeads(
  accountId: number,
  io: SocketIOServer,
  windowMinutes = 10
): Promise<number> {
  if (!customProcessor) return 0;
  const acqOff = settingsRepo.get("bot_enabled", accountId) === "false";
  const crmAiOff = settingsRepo.get("crm_ai_enabled", accountId) === "false";
  if (acqOff && crmAiOff) return 0;
  if (getWaState(accountId).status !== "connected") return 0;

  const candidates = leadRepo.listRecentUnansweredLeads(accountId, windowMinutes);
  let recovered = 0;

  for (const lead of candidates) {
    if (recoveringLeadIds.has(lead.id)) continue;
    if (debouncer.hasPending(lead.jid, accountId)) continue;
    if (!evaluateLeadPolicy(accountId, lead).canAutoReplyAi) continue;

    const recent = messageRepo.getRecentForContext(lead.id, 15);
    const trailingTexts: string[] = [];
    for (let i = recent.length - 1; i >= 0; i--) {
      if (recent[i].sender_type !== "customer") break;
      const text = recent[i].content?.trim();
      if (text) trailingTexts.unshift(text);
    }
    const combinedText = trailingTexts.join("\n").trim();
    if (!combinedText) continue;

    recoveringLeadIds.add(lead.id);
    recovered += 1;
    void Promise.resolve(
      customProcessor(
        {
          accountId,
          jid: lead.jid,
          leadId: lead.id,
          combinedText,
          messageCount: trailingTexts.length,
        },
        io
      )
    )
      .catch((err) => {
        logger.warn({ err, accountId, leadId: lead.id }, "Crash-recovery auto-reply failed");
      })
      .finally(() => {
        recoveringLeadIds.delete(lead.id);
      });
  }

  if (recovered > 0) {
    logger.info({ accountId, recovered, windowMinutes }, "Recovered recent unanswered customer chats after reconnect");
  }
  return recovered;
}
