import type { Server as SocketIOServer } from "socket.io";
import { labelRepo, leadRepo, orderRepo, type Lead } from "../database/repositories.js";
import { logActivity } from "../utils/activityLogger.js";
import { applyAutoLabelRules } from "./autoLabeler.js";
import { maybeAutoSaveLeadContact } from "./contactSync.js";
import { maybeAutoForwardOrderToCourierGroup } from "./courierGroup.js";

export function extractCustomerNameFromText(text: string): string | null {
  const match = text.match(
    /(?:^|\n)\s*[-*]?\s*Nama(?:\s+(?:Penerima|Pemesan|Lengkap))?\s*[:=]\s*([^\n]+)/i
  );
  if (!match) return null;
  const candidate = match[1].replace(/[*_`]/g, "").trim();
  if (!candidate || candidate === "-" || candidate.length < 2 || candidate.length > 60) {
    return null;
  }
  return candidate;
}

export interface ParsedManualOrder {
  customerName: string;
  phone: string | null;
  address: string;
  itemsSummary: string;
  notes: string;
}

function extractField(text: string, pattern: RegExp): string | null {
  const match = text.match(pattern);
  if (!match?.[1]) return null;
  const val = match[1].replace(/[*_`]/g, "").trim();
  return val && val !== "-" ? val : null;
}

export function extractManualOrderFromText(text: string): ParsedManualOrder | null {
  const customerName = extractCustomerNameFromText(text);
  if (!customerName) return null;

  const address = extractField(
    text,
    /(?:^|\n)\s*[-*]?\s*Alamat(?:\s+Lengkap)?\s*[:=]\s*([^\n]+)/i
  );
  if (!address || address.length < 5) return null;

  const items =
    extractField(
      text,
      /(?:^|\n)\s*[-*]?\s*(?:Pesanan(?:\s*&\s*Jumlah)?|Jumlah(?:\s+Cup)?|Order(?:an)?)\s*[:=]\s*([^\n]+)/i
    ) ?? "";
  const payment = extractField(
    text,
    /(?:^|\n)\s*[-*]?\s*(?:Pembayaran|Metode\s+Pembayaran)\s*[:=]\s*([^\n]+)/i
  );
  const phone = extractField(
    text,
    /(?:^|\n)\s*[-*]?\s*(?:No\.?\s*(?:WA|HP|WhatsApp|Telp)|Nomor\s*(?:WA|HP))\s*[:=]\s*([^\n]+)/i
  );

  // Require at least items or payment alongside name + address to avoid false positives
  if (!items && !payment) return null;

  return {
    customerName,
    phone,
    address,
    itemsSummary: items || "Pesanan Manual",
    notes: payment ? `Pembayaran: ${payment}` : "",
  };
}

export async function syncManualOrderAndNameFromText(opts: {
  accountId: number;
  lead: Lead;
  text: string;
  actor: "admin" | "customer";
  io?: SocketIOServer;
  detectOrder?: boolean;
}): Promise<Lead> {
  let lead = opts.lead;
  if (lead.status === "WHITELIST") return lead;
  const detectedName = extractCustomerNameFromText(opts.text);
  if (detectedName && detectedName !== lead.custom_name) {
    lead = leadRepo.updateCustomName(lead.id, detectedName) ?? lead;
    void maybeAutoSaveLeadContact(lead.id, "on_name_known", {
      overrideName: detectedName,
      io: opts.io,
    });
  }

  if (opts.detectOrder === false) return lead;

  const parsedOrder = extractManualOrderFromText(opts.text);
  if (!parsedOrder) return lead;

  // Deduplicate if an identical order was already recorded recently (within 30 mins)
  const latest = orderRepo.findLatestForLead(lead.id, lead.phone, opts.accountId);
  if (latest) {
    const latestMs = Date.parse(`${latest.created_at}Z`);
    const isRecent = Number.isFinite(latestMs) && Date.now() - latestMs < 30 * 60_000;
    if (
      isRecent &&
      latest.address.trim().toLowerCase() === parsedOrder.address.trim().toLowerCase() &&
      latest.items_summary.trim().toLowerCase() === parsedOrder.itemsSummary.trim().toLowerCase()
    ) {
      return lead;
    }
  }

  const order = orderRepo.create({
    accountId: opts.accountId,
    leadId: lead.id,
    customerName: parsedOrder.customerName,
    phone: parsedOrder.phone?.replace(/\D/g, "") || lead.phone,
    address: parsedOrder.address,
    itemsSummary: parsedOrder.itemsSummary,
    notes: parsedOrder.notes,
  });

  leadRepo.updateStatus(lead.id, "ORDERED");
  lead = leadRepo.findById(lead.id) ?? lead;
  await applyAutoLabelRules(lead.id, "on_order");
  await applyAutoLabelRules(lead.id, "on_status", { status: "ORDERED" });
  void maybeAutoForwardOrderToCourierGroup(opts.accountId, order, lead, opts.io);

  const leadWithLabels = { ...lead, labels: labelRepo.getForLead(lead.id) };
  opts.io?.emit("order:created", { accountId: opts.accountId, order, lead: leadWithLabels });
  opts.io?.emit("lead:updated", { accountId: opts.accountId, lead: leadWithLabels });

  logActivity({
    accountId: opts.accountId,
    actor: opts.actor === "admin" ? "admin" : "system",
    category: "order",
    action: "save_manual_order",
    summary: `Mencatat Order #${order.id} untuk ${parsedOrder.customerName} (${parsedOrder.itemsSummary})`,
    target: lead.phone,
    detail: `Mode manual (${opts.actor})`,
  });

  return lead;
}
