import type { Server as SocketIOServer } from "socket.io";
import { leadRepo, settingsRepo, type Lead } from "../database/repositories.js";
import { replaceCsPlaceholder, resolveAccountCsName } from "../utils/csName.js";
import { logger } from "../utils/logger.js";
import { getWaState, removeWhatsAppContact, saveWhatsAppContact } from "./client.js";

export type ContactSaveTrigger = "on_order" | "on_name_known" | "on_new_chat";

const VALID_TRIGGERS = new Set<ContactSaveTrigger>([
  "on_order",
  "on_name_known",
  "on_new_chat",
]);

function hasMeaningfulName(name: string | null | undefined, phone: string): boolean {
  const clean = name?.trim();
  if (!clean) return false;
  const digitsOnly = clean.replace(/[\s+\-()]/g, "");
  return digitsOnly !== phone && !/^\d{6,}$/.test(digitsOnly);
}

export function formatWhatsAppContactName(lead: Lead, overrideName?: string): string {
  const accountId = lead.account_id ?? 1;
  const template = settingsRepo.get("auto_save_contact_format", accountId)?.trim() || "CS - {nama}";
  const rawName =
    overrideName?.trim() ||
    lead.custom_name?.trim() ||
    lead.push_name?.trim() ||
    lead.phone;

  const csName = resolveAccountCsName(accountId);
  const formatted = replaceCsPlaceholder(template, csName)
    .replace(/\{nama\}/gi, rawName)
    .replace(/\{nomor\}/gi, lead.phone)
    .trim();

  return formatted || rawName;
}

export async function syncLeadToWhatsAppContact(
  leadId: number,
  options?: { overrideName?: string; io?: SocketIOServer }
): Promise<{ lead: Lead; formattedName: string }> {
  const lead = leadRepo.findById(leadId);
  if (!lead) {
    throw new Error("Prospek tidak ditemukan");
  }
  if (lead.jid.endsWith("@g.us")) {
    throw new Error("Grup WhatsApp tidak perlu disimpan ke kontak");
  }
  const accountId = lead.account_id ?? 1;
  if (getWaState(accountId).status !== "connected") {
    throw new Error("WhatsApp belum terhubung. Scan QR terlebih dahulu.");
  }

  const saveAddressbook = settingsRepo.get("auto_save_contact_addressbook", accountId) !== "false";
  const formattedName = formatWhatsAppContactName(lead, options?.overrideName);
  const cleanDigits = lead.phone.replace(/\D/g, "");
  const targetJid = cleanDigits ? `${cleanDigits}@s.whatsapp.net` : lead.jid;
  const lidJid = lead.jid.endsWith("@lid") ? lead.jid : undefined;

  await saveWhatsAppContact(targetJid, formattedName, saveAddressbook, lidJid, accountId);
  const updated = leadRepo.markContactSaved(lead.id) ?? lead;

  if (options?.io) {
    options.io.emit("lead:updated", { accountId, lead: updated });
  }

  logger.info(
    { leadId: lead.id, phone: lead.phone, formattedName, saveAddressbook },
    "Synced lead to WhatsApp contacts"
  );
  return { lead: updated, formattedName };
}

export async function unsyncLeadFromWhatsAppContact(
  leadId: number,
  options?: { io?: SocketIOServer }
): Promise<{ lead: Lead; removedFromWa: boolean }> {
  const lead = leadRepo.findById(leadId);
  if (!lead) {
    throw new Error("Prospek tidak ditemukan");
  }
  if (lead.jid.endsWith("@g.us")) {
    throw new Error("Grup WhatsApp tidak perlu disimpan ke kontak");
  }
  const accountId = lead.account_id ?? 1;
  const cleanDigits = lead.phone.replace(/\D/g, "");
  const targetJid = cleanDigits ? `${cleanDigits}@s.whatsapp.net` : lead.jid;
  let removedFromWa = false;
  try {
    removedFromWa = await removeWhatsAppContact(targetJid, accountId);
  } catch (err) {
    logger.warn({ err, leadId, targetJid, accountId }, "Failed to remove contact from WA addressbook; clearing local saved status");
  }

  const updated = leadRepo.markContactUnsaved(lead.id) ?? { ...lead, contact_saved_at: null };
  if (options?.io) {
    options.io.emit("lead:updated", { accountId, lead: updated });
  }
  logger.info({ leadId: lead.id, phone: lead.phone, removedFromWa }, "WhatsApp contact unsaved");
  return { lead: updated, removedFromWa };
}

export async function maybeAutoSaveLeadContact(
  leadId: number,
  trigger: ContactSaveTrigger,
  options?: { overrideName?: string; io?: SocketIOServer }
): Promise<void> {
  try {
    const lead = leadRepo.findById(leadId);
    if (!lead) return;
    const accountId = lead.account_id ?? 1;

    if (settingsRepo.get("auto_save_contact_enabled", accountId) !== "true") return;

    const configuredTrigger = (settingsRepo.get("auto_save_contact_trigger", accountId) ?? "on_order") as ContactSaveTrigger;
    const activeTrigger: ContactSaveTrigger = VALID_TRIGGERS.has(configuredTrigger)
      ? configuredTrigger
      : "on_order";

    if (activeTrigger !== trigger) return;
    if (getWaState(accountId).status !== "connected") return;

    const candidateName =
      trigger === "on_name_known"
        ? (options?.overrideName ?? lead.custom_name)
        : (options?.overrideName ?? lead.custom_name ?? lead.push_name);
    if (trigger === "on_name_known" && !hasMeaningfulName(candidateName, lead.phone)) {
      return;
    }

    if (lead.contact_saved_at && !options?.overrideName) {
      return;
    }

    await syncLeadToWhatsAppContact(leadId, options);
  } catch (err) {
    logger.warn({ err, leadId, trigger }, "Auto-save WhatsApp contact failed");
  }
}
