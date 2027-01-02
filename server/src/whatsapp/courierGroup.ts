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
import { replaceCsPlaceholder, resolveAccountCsName } from "../utils/csName.js";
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

export interface CourierGroupOption {
  jid: string;
  name: string;
}

/**
 * Parses `courier_groups` JSON setting with fallback to legacy `courier_group_jid` / `courier_group_name`.
 */
export function parseCourierGroupsSetting(
  rawGroups: string | null | undefined,
  legacyJid?: string | null,
  legacyName?: string | null
): CourierGroupOption[] {
  if (typeof rawGroups === "string" && rawGroups.trim() !== "") {
    try {
      const parsed = JSON.parse(rawGroups) as unknown;
      if (Array.isArray(parsed)) {
        const seen = new Set<string>();
        const result: CourierGroupOption[] = [];
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          const rawJid =
            typeof (item as { jid?: unknown }).jid === "string"
              ? (item as { jid: string }).jid.trim()
              : "";
          if (!rawJid || !rawJid.endsWith("@g.us") || seen.has(rawJid)) continue;
          seen.add(rawJid);
          const rawName =
            typeof (item as { name?: unknown }).name === "string"
              ? (item as { name: string }).name.trim()
              : "";
          result.push({ jid: rawJid, name: rawName || rawJid });
        }
        return result;
      }
    } catch {
      // Malformed JSON falls back to legacy single-group setting
    }
  }

  const fallbackJid = (legacyJid ?? "").trim();
  if (fallbackJid && fallbackJid.endsWith("@g.us")) {
    return [{ jid: fallbackJid, name: (legacyName ?? "").trim() || fallbackJid }];
  }
  return [];
}

/**
 * Returns configured WhatsApp courier groups for an account.
 */
export function getConfiguredCourierGroups(accountId: number): CourierGroupOption[] {
  return parseCourierGroupsSetting(
    settingsRepo.get("courier_groups", accountId),
    settingsRepo.get("courier_group_jid", accountId),
    settingsRepo.get("courier_group_name", accountId)
  );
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
  const accountLabel = resolveAccountCsName(accountId, true);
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

  return replaceCsPlaceholder(tpl, accountLabel)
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
    getConfiguredCourierGroups(accountId)[0]?.jid ||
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

/**
 * Forwards text (and optional shareloc pin) to one or more WhatsApp courier groups.
 */
export async function forwardToCourierGroups(
  accountId: number,
  text: string,
  targetGroupJids: string[],
  io?: SocketIOServer,
  sharelocUrl?: string | null
): Promise<{
  results: Array<{ groupJid: string; waMessageId: string | null }>;
  failed: Array<{ groupJid: string; error: string }>;
}> {
  const uniqueJids = Array.from(
    new Set(targetGroupJids.map((j) => j.trim()).filter((j) => j.endsWith("@g.us")))
  );
  if (uniqueJids.length === 0) {
    throw new Error("Pilih minimal 1 grup WA Kurir yang valid");
  }

  const results: Array<{ groupJid: string; waMessageId: string | null }> = [];
  const failed: Array<{ groupJid: string; error: string }> = [];
  const trimmedShareloc = sharelocUrl?.trim();
  const hasValidShareloc = Boolean(trimmedShareloc && extractStandaloneLocationCoords(trimmedShareloc));

  for (const jid of uniqueJids) {
    try {
      const res = await sendTextToCourierGroup(accountId, text, io, jid);
      if (hasValidShareloc && trimmedShareloc) {
        await sendTextToCourierGroup(accountId, `📍 Lokasi: ${trimmedShareloc}`, io, jid);
      }
      results.push(res);
    } catch (err) {
      failed.push({
        groupJid: jid,
        error: err instanceof Error ? err.message : "Gagal meneruskan ke grup",
      });
    }
  }

  if (results.length === 0) {
    throw new Error(failed[0]?.error || "Gagal meneruskan ke Grup Kurir");
  }

  return { results, failed };
}

export async function maybeAutoForwardOrderToCourierGroup(
  accountId: number,
  order: Order,
  lead: Lead,
  io?: SocketIOServer
): Promise<boolean> {
  const autoForward = settingsRepo.get("courier_group_auto_forward", accountId) === "true";
  const configuredGroups = getConfiguredCourierGroups(accountId);
  const legacyJid = settingsRepo.get("courier_group_jid", accountId)?.trim();
  const groupJid =
    (legacyJid && configuredGroups.some((g) => g.jid === legacyJid)
      ? legacyJid
      : configuredGroups[0]?.jid) || "";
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
