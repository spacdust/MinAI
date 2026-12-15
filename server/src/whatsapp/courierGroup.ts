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
import { resolveGroupSubject, sendWhatsAppText } from "./client.js";

export const DEFAULT_COURIER_GROUP_TEMPLATE = [
  "📦 *ORDER BARU ({cs})*",
  "",
  "Nama Pemesan : {nama}",
  "Pembayaran : {pembayaran}",
  "Pesanan : {pesanan}",
  "No. Wa : {nomor}",
  "Alamat Lengkap : {alamat}",
  "Shareloc : {shareloc}",
].join("\n");

export function renderCourierOrderMessage(
  accountId: number,
  order: Order,
  lead?: Lead | null
): string {
  const tpl =
    settingsRepo.get("courier_group_template", accountId)?.trim() ||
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

  const waMessageId = await sendWhatsAppText(groupJid, text, false, accountId);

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
    return true;
  } catch (err) {
    logger.warn(
      { err, accountId, orderId: order.id, groupJid },
      "Gagal auto-teruskan order ke Grup Kurir"
    );
    return false;
  }
}
