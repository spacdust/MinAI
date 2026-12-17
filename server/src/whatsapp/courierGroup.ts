import type { Server as SocketIOServer } from "socket.io";
import {
  accountRepo,
  leadRepo,
  messageRepo,
  settingsRepo,
  type Lead,
  type Order,
} from "../database/repositories.js";
import { logActivity } from "../utils/activityLogger.js";
import { logger } from "../utils/logger.js";
import { resolveGroupSubject, sendWhatsAppLocation, sendWhatsAppText } from "./client.js";

/**
 * Extracts latitude/longitude if `text` is a standalone WhatsApp share-location message
 * (e.g. `📍 Lokasi: https://maps.google.com/?q=-7.8574467,110.3680297`).
 */
export function extractStandaloneLocationCoords(
  text: string
): { lat: number; lng: number; address?: string } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  // Strip optional group sender prefix (`Sender: ...`)
  const withoutSender = trimmed.replace(/^[^:\n]{1,80}:\s+/, "").trim();
  // Only treat as standalone location if it starts with 📍 or is a bare Google Maps URL
  const isLocationLine =
    withoutSender.startsWith("📍") ||
    /^https?:\/\/(?:www\.)?(?:maps\.google\.com|google\.com\/maps)\/\?q=-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?/i.test(
      withoutSender
    );
  if (!isLocationLine) return null;

  const match = withoutSender.match(
    /https?:\/\/(?:www\.)?(?:maps\.google\.com|google\.com\/maps)\/\?q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:\s*\(([^)]+)\))?/i
  );
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const address = match[3]?.trim() || undefined;
  return { lat, lng, ...(address ? { address } : {}) };
}

export const DEFAULT_COURIER_GROUP_TEMPLATE = [
  "📦 *ORDER BARU ({cs})*",
  "",
  "Nama Pemesan : {nama}",
  "Pembayaran : {pembayaran}",
  "Pesanan : {pesanan}",
  "No. Wa : {nomor}",
  "Alamat Lengkap : {alamat}",
].join("\n");

export function renderCourierOrderMessage(
  accountId: number,
  order: Order,
  lead?: Lead | null
): string {
  const rawTpl = settingsRepo.get("courier_group_template", accountId)?.trim() || "";
  const tpl =
    rawTpl.replace(/\r?\nShareloc\s*:\s*\{shareloc\}\s*$/i, "").trim() ||
    DEFAULT_COURIER_GROUP_TEMPLATE;
  const accountLabel = accountRepo.findById(accountId)?.name || `CS #${accountId}`;
  const nama =
    order.customer_name?.trim() ||
    lead?.custom_name?.trim() ||
    lead?.push_name?.trim() ||
    lead?.phone ||
    "-";
  const pembayaran = order.notes?.replace(/^Pembayaran\s*:\s*/i, "").trim() || "-";
  const pesanan = order.items_summary?.trim() || "-";
  const nomor = order.phone?.trim() || lead?.phone || "-";
  const alamat = order.address?.trim() || lead?.address?.trim() || "-";
  const shareloc = lead?.shareloc_url?.trim() || "-";

  return tpl
    .replace(/\{cs\}/gi, accountLabel)
    .replace(/\{nama\}/gi, nama)
    .replace(/\{pembayaran\}/gi, pembayaran)
    .replace(/\{pesanan\}/gi, pesanan)
    .replace(/\{nomor\}/gi, nomor)
    .replace(/\{alamat\}/gi, alamat)
    .replace(/\{shareloc\}/gi, shareloc);
}

export async function sendTextToCourierGroup(
  accountId: number,
  text: string,
  io?: SocketIOServer,
  overrideGroupJid?: string
): Promise<{ groupJid: string; waMessageId: string | null }> {
  const groupJid = (
    overrideGroupJid ||
    settingsRepo.get("courier_group_jid", accountId) ||
    ""
  ).trim();
  if (!groupJid || !groupJid.endsWith("@g.us")) {
    throw new Error("Grup WA Kurir belum dipilih di Pengaturan");
  }

  const locationCoords = extractStandaloneLocationCoords(text);
  const waMessageId = locationCoords
    ? await sendWhatsAppLocation(
        groupJid,
        locationCoords.lat,
        locationCoords.lng,
        undefined,
        locationCoords.address,
        accountId
      )
    : await sendWhatsAppText(groupJid, text, false, accountId, undefined, {
        channel: "system_notify",
      });

  const subject = (await resolveGroupSubject(groupJid, accountId)) || groupJid;
  const groupLead = leadRepo.upsertFromIncoming({
    accountId,
    jid: groupJid,
    phone: groupJid.split("@")[0] ?? groupJid,
    pushName: subject,
    status: "WHITELIST",
    markUnread: false,
  });

  const savedMsg = messageRepo.create({
    accountId,
    leadId: groupLead.id,
    waMessageId,
    senderType: "admin",
    messageType: locationCoords ? "location" : "text",
    content: text,
  });

  io?.emit("chat:message", { accountId, leadId: groupLead.id, message: savedMsg });
  io?.emit("lead:updated", { accountId, lead: groupLead });

  logActivity({
    accountId,
    actor: "admin",
    category: "order",
    action: "forward_courier_group",
    summary: `Meneruskan order ke Grup Kurir (${subject})`,
    target: groupJid,
    detail: text.slice(0, 140),
  });

  return { groupJid, waMessageId };
}

export async function maybeAutoForwardOrderToCourierGroup(
  accountId: number,
  order: Order,
  lead: Lead,
  io?: SocketIOServer
): Promise<boolean> {
  const autoForward = settingsRepo.get("courier_group_auto_forward", accountId) === "true";
  const groupJid = settingsRepo.get("courier_group_jid", accountId)?.trim();
  if (!autoForward || !groupJid || !groupJid.endsWith("@g.us")) {
    return false;
  }

  try {
    const text = renderCourierOrderMessage(accountId, order, lead);
    await sendTextToCourierGroup(accountId, text, io, groupJid);
    const shareloc = lead.shareloc_url?.trim();
    if (shareloc && extractStandaloneLocationCoords(shareloc)) {
      await sendTextToCourierGroup(accountId, `📍 Lokasi: ${shareloc}`, io, groupJid);
    }
    return true;
  } catch (err) {
    logger.warn(
      { err, accountId, orderId: order.id, groupJid },
      "Gagal auto-teruskan order ke Grup Kurir"
    );
    return false;
  }
}
