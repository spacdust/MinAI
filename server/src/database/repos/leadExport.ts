import { getDb } from "../db.js";
import { leadRepo } from "./leadRepo.js";
import { escapeCsvCell, formatCsvPhone } from "./shared.js";
import type { LeadQueryOptions } from "./types.js";

export const leadExportHelpers = {
  streamCsv(opts: LeadQueryOptions, writeChunk: (chunk: string) => void): void {
    const header = [
      "ID",
      "Nama WA",
      "No. HP",
      "JID",
      "Kategori (Lead / Follow-Up / CRM)",
      "Label WA",
      "Status Funnel",
      "Step Follow-Up",
      "Terdaftar CRM",
      "Step CRM",
      "Total Order",
      "Alamat",
      "Kota",
      "Email",
      "Link Sharelok",
      "Catatan",
      "Sumber Iklan",
      "Campaign FB",
      "Mode AI",
      "Status Simpan WA",
      "Interaksi Terakhir",
      "Dibuat",
    ];
    writeChunk("\uFEFF" + header.join(","));
    leadRepo.forEachExportBatch(opts, 500, (batch) => {
      if (batch.length === 0) return;
      const lines = batch.map((l) =>
        [
          l.id,
          l.custom_name ?? l.push_name ?? "",
          formatCsvPhone(l.phone),
          l.jid,
          l.kategori,
          l.labelNames.join("; "),
          l.status,
          l.followup_step ?? 0,
          l.crmInfo ? (l.crmInfo.crm_enabled ? "Aktif" : "Dijeda") : "Tidak",
          l.crmInfo ? l.crmInfo.crm_step : "",
          l.order_count ?? 0,
          l.address ?? "",
          l.city ?? "",
          l.email ?? "",
          l.shareloc_url ?? "",
          l.notes ?? "",
          l.ad_source ?? "Organik",
          l.ad_title ?? "",
          l.is_paused ? "Dijeda" : "AI Aktif",
          l.contact_saved_at ? `Tersimpan (${l.contact_saved_at})` : "Belum Disimpan",
          l.last_message_at,
          l.created_at,
        ]
          .map(escapeCsvCell)
          .join(",")
      );
      writeChunk("\r\n" + lines.join("\r\n"));
    });
  },

  exportCsv(opts: LeadQueryOptions = {}): string {
    const chunks: string[] = [];
    leadExportHelpers.streamCsv(opts, (c) => chunks.push(c));
    return chunks.join("");
  },

  streamChatHistoryCsv(opts: LeadQueryOptions, writeChunk: (chunk: string) => void): void {
    const db = getDb();
    const header = [
      "Lead ID",
      "Nama Pelanggan",
      "No. HP",
      "Kategori (Lead / Follow-Up / CRM)",
      "Label WA",
      "Status Funnel",
      "Waktu Pesan",
      "Pengirim",
      "Tipe Pesan",
      "Isi Pesan",
      "URL Media",
    ];
    writeChunk("\uFEFF" + header.join(","));

    leadRepo.forEachExportBatch(opts, 250, (batch) => {
      if (batch.length === 0) return;
      const ids = batch.map((l) => l.id);
      const placeholders = ids.map(() => "?").join(",");
      const msgRows = db
        .prepare(
          `SELECT lead_id, sender_type, message_type, content, media_url, created_at
           FROM messages
           WHERE lead_id IN (${placeholders})
           ORDER BY lead_id ASC, created_at ASC, id ASC`
        )
        .all(...ids) as Array<{
        lead_id: number;
        sender_type: string;
        message_type: string;
        content: string;
        media_url: string | null;
        created_at: string;
      }>;

      const msgsByLead = new Map<number, typeof msgRows>();
      for (const m of msgRows) {
        const list = msgsByLead.get(m.lead_id) ?? [];
        list.push(m);
        msgsByLead.set(m.lead_id, list);
      }

      const lines: string[] = [];
      for (const l of batch) {
        const baseCols = [
          l.id,
          l.custom_name ?? l.push_name ?? l.phone,
          formatCsvPhone(l.phone),
          l.kategori,
          l.labelNames.join("; "),
          l.status,
        ];
        const msgs = msgsByLead.get(l.id) ?? [];
        if (msgs.length === 0) {
          lines.push([...baseCols, "", "", "", "(Belum ada pesan)", ""].map(escapeCsvCell).join(","));
        } else {
          for (const m of msgs) {
            lines.push(
              [...baseCols, m.created_at, m.sender_type, m.message_type, m.content, m.media_url ?? ""]
                .map(escapeCsvCell)
                .join(",")
            );
          }
        }
      }
      if (lines.length > 0) {
        writeChunk("\r\n" + lines.join("\r\n"));
      }
    });
  },

  exportChatHistoryCsv(opts: LeadQueryOptions = {}): string {
    const chunks: string[] = [];
    leadExportHelpers.streamChatHistoryCsv(opts, (c) => chunks.push(c));
    return chunks.join("");
  },

  streamFullJson(opts: LeadQueryOptions, writeChunk: (chunk: string) => void): void {
    const db = getDb();
    const accountId = opts.accountId ?? 1;
    let headerWritten = false;
    let firstItem = true;

    leadRepo.forEachExportBatch(opts, 250, (batch, totalCount) => {
      if (!headerWritten) {
        headerWritten = true;
        writeChunk(
          `{\n  "exportedAt": ${JSON.stringify(new Date().toISOString())},\n  "accountId": ${accountId},\n  "totalCustomers": ${totalCount},\n  "customers": [`
        );
      }
      if (batch.length === 0) return;

      const ids = batch.map((l) => l.id);
      const placeholders = ids.map(() => "?").join(",");

      const msgRows = db
        .prepare(
          `SELECT id, lead_id, sender_type, message_type, content, media_url, media_mime, wa_message_id, created_at
           FROM messages
           WHERE lead_id IN (${placeholders})
           ORDER BY lead_id ASC, created_at ASC, id ASC`
        )
        .all(...ids) as Array<{
        id: number;
        lead_id: number;
        sender_type: string;
        message_type: string;
        content: string;
        media_url: string | null;
        media_mime: string | null;
        wa_message_id: string | null;
        created_at: string;
      }>;
      const msgsByLead = new Map<number, Array<Omit<(typeof msgRows)[number], "lead_id">>>();
      for (const { lead_id, ...rest } of msgRows) {
        const list = msgsByLead.get(lead_id) ?? [];
        list.push(rest);
        msgsByLead.set(lead_id, list);
      }

      const orderRows = db
        .prepare(
          `SELECT id, lead_id, customer_name, phone, address, items_summary, notes, status, created_at
           FROM orders
           WHERE lead_id IN (${placeholders})
           ORDER BY id DESC`
        )
        .all(...ids) as Array<{
        id: number;
        lead_id: number;
        customer_name: string;
        phone: string;
        address: string;
        items_summary: string;
        notes: string;
        status: string;
        created_at: string;
      }>;
      const ordersByLead = new Map<number, Array<Omit<(typeof orderRows)[number], "lead_id">>>();
      for (const { lead_id, ...rest } of orderRows) {
        const list = ordersByLead.get(lead_id) ?? [];
        list.push(rest);
        ordersByLead.set(lead_id, list);
      }

      for (const l of batch) {
        const itemJson = JSON.stringify({
          id: l.id,
          jid: l.jid,
          phone: l.phone,
          name: l.custom_name ?? l.push_name ?? l.phone,
          pushName: l.push_name,
          customName: l.custom_name,
          kategori: l.kategori,
          statusFunnel: l.status,
          labels: (l.labels ?? []).map((lbl) => ({
            id: lbl.id,
            name: lbl.name,
            color: lbl.color,
          })),
          followUp: {
            step: l.followup_step ?? 0,
            lastFollowUpAt: l.last_followup_at,
            sentCount: l.followUpSentCount,
          },
          crm: l.crmInfo
            ? {
                enabled: Boolean(l.crmInfo.crm_enabled),
                step: l.crmInfo.crm_step,
                source: l.crmInfo.source,
                lastOrderAt: l.crmInfo.last_order_at,
                lastCrmAt: l.crmInfo.last_crm_at,
              }
            : null,
          profile: {
            address: l.address,
            city: l.city,
            email: l.email,
            sharelocUrl: l.shareloc_url,
            notes: l.notes,
            adSource: l.ad_source,
            adTitle: l.ad_title,
            isPaused: Boolean(l.is_paused),
            contactSavedAt: l.contact_saved_at,
            lastMessageAt: l.last_message_at,
            createdAt: l.created_at,
          },
          orders: ordersByLead.get(l.id) ?? [],
          messages: msgsByLead.get(l.id) ?? [],
        });
        writeChunk((firstItem ? "\n    " : ",\n    ") + itemJson);
        firstItem = false;
      }
    });

    if (!headerWritten) {
      writeChunk(
        `{\n  "exportedAt": ${JSON.stringify(new Date().toISOString())},\n  "accountId": ${accountId},\n  "totalCustomers": 0,\n  "customers": [`
      );
    }
    writeChunk("\n  ]\n}\n");
  },

  exportFullJson(opts: LeadQueryOptions = {}) {
    const chunks: string[] = [];
    leadExportHelpers.streamFullJson(opts, (c) => chunks.push(c));
    return JSON.parse(chunks.join("")) as {
      exportedAt: string;
      accountId: number;
      totalCustomers: number;
      customers: Array<Record<string, unknown> & { messages: unknown[]; orders: unknown[] }>;
    };
  },

};
