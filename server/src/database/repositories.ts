import { env } from "../config/env.js";
import { DEFAULT_ACCOUNT_SETTINGS, GLOBAL_SETTING_KEYS, getDb } from "./db.js";

export interface Account {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
}

export type LeadStatus =
  | "HISTORY_CHAT"
  | "NEW_LEAD"
  | "ASKING"
  | "INTERESTED"
  | "CLOSING"
  | "ORDERED"
  | "NEED_HUMAN"
  | "CRM_NEED_HUMAN";

export type SenderType = "customer" | "bot" | "admin";
export type MessageType =
  | "text"
  | "image"
  | "video"
  | "audio"
  | "document"
  | "sticker"
  | "location"
  | "contact"
  | "call"
  | "other";
export type OrderStatus = "PENDING" | "CONFIRMED" | "CANCELLED";

export interface Lead {
  id: number;
  account_id: number;
  jid: string;
  phone: string;
  push_name: string | null;
  custom_name: string | null;
  avatar_url: string | null;
  address: string | null;
  city: string | null;
  email: string | null;
  notes: string | null;
  shareloc_url: string | null;
  ad_source: string | null;
  ad_title: string | null;
  status: LeadStatus;
  is_paused: number;
  paused_until: string | null;
  contact_saved_at: string | null;
  followup_step: number;
  last_followup_at: string | null;
  last_message_at: string;
  created_at: string;
}

export interface Message {
  id: number;
  account_id: number;
  lead_id: number;
  wa_message_id: string | null;
  sender_type: SenderType;
  message_type: MessageType;
  content: string;
  media_url: string | null;
  media_mime: string | null;
  media_name: string | null;
  tokens_used: number;
  created_at: string;
}

export interface Order {
  id: number;
  account_id: number;
  lead_id: number;
  customer_name: string;
  phone: string;
  address: string;
  items_summary: string;
  notes: string;
  status: OrderStatus;
  created_at: string;
}

export interface WaLabel {
  account_id: number;
  id: string;
  name: string;
  color: number;
  deleted: number;
  updated_at: string;
}

export interface CrmContact {
  id: number;
  account_id: number;
  phone: string;
  name: string;
  source: "order" | "import" | "manual";
  lead_id: number | null;
  last_order_at: string;
  crm_step: number;
  last_crm_at: string | null;
  crm_enabled: number;
  created_at: string;
}

export interface LeadWithMeta extends Lead {
  last_sender: SenderType | null;
  last_message_preview: string | null;
  labels?: WaLabel[];
  order_count?: number;
}

export interface LeadQueryOptions {
  accountId?: number;
  search?: string;
  status?: string;
  labelId?: string;
  contactSaved?: "all" | "saved" | "unsaved";
  sortBy?: "newest" | "oldest" | "name_asc" | "most_orders";
  pausedOnly?: boolean;
  fbOnly?: boolean;
  dateRange?: "today" | "7d" | "30d" | "all" | "custom";
  startDate?: string;
  endDate?: string;
  forExport?: boolean;
  page?: number;
  limit?: number;
}

export interface OrderQueryOptions {
  accountId?: number;
  search?: string;
  status?: string;
  dateRange?: "today" | "7d" | "30d" | "all" | "custom";
  startDate?: string;
  endDate?: string;
  forExport?: boolean;
  page?: number;
  limit?: number;
}

export interface DashboardStats {
  totalLeads: number;
  prospectsCount: number;
  leadsToday: number;
  needHumanCount: number;
  crmNeedHumanCount: number;
  pausedCount: number;
  fbLeadsTotal: number;
  totalOrders: number;
  ordersToday: number;
  confirmedOrders: number;
  campaigns: Array<{
    ad_title: string;
    lead_count: number;
    ordered_count: number;
  }>;
  funnel: {
    newLead: number;
    asking: number;
    interested: number;
    closing: number;
    ordered: number;
    needHuman: number;
  };
  pillars: {
    followUpEnabled: boolean;
    followUpQueue: number;
    followUpSent30d: number;
    followUpConverted30d: number;
    crmEnabled: boolean;
    crmActive: number;
    crmSent30d: number;
    crmConverted30d: number;
  };
}

function sanitizeIsoDate(value?: string): string | null {
  const s = String(value ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function formatSqlTzOffset(offsetHours: number): string {
  const clamped = Math.max(-12, Math.min(14, Math.round(offsetHours)));
  return clamped >= 0 ? `+${clamped} hours` : `${clamped} hours`;
}

function buildDateClause(
  column: string,
  dateRange?: string,
  startDate?: string,
  endDate?: string,
  tzOffsetHours = 7
): string {
  const tzMod = formatSqlTzOffset(tzOffsetHours);
  if (dateRange === "today") {
    return `date(${column}, '${tzMod}') = date('now', '${tzMod}')`;
  }
  if (dateRange === "7d") {
    return `${column} >= datetime('now', '-7 days')`;
  }
  if (dateRange === "30d") {
    return `${column} >= datetime('now', '-30 days')`;
  }
  if (dateRange === "custom") {
    const start = sanitizeIsoDate(startDate);
    const end = sanitizeIsoDate(endDate);
    const parts: string[] = [];
    if (start) parts.push(`date(${column}, '${tzMod}') >= '${start}'`);
    if (end) parts.push(`date(${column}, '${tzMod}') <= '${end}'`);
    return parts.join(" AND ");
  }
  return "";
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? "");
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatCsvPhone(phone: string | null | undefined): string {
  const clean = String(phone ?? "").trim();
  if (!clean) return "";
  return `="${clean.replace(/"/g, "")}"`;
}

export const accountRepo = {
  list(): Account[] {
    return getDb()
      .prepare(`SELECT * FROM accounts ORDER BY id ASC`)
      .all() as unknown as Account[];
  },

  findById(id: number): Account | undefined {
    return getDb()
      .prepare(`SELECT * FROM accounts WHERE id = ?`)
      .get(id) as Account | undefined;
  },

  create(
    name: string,
    options?: { mode?: "fresh" | "copy"; copyFromAccountId?: number }
  ): Account {
    const db = getDb();
    const cleanName = name.trim() || "Nomor Baru";
    const info = db
      .prepare(`INSERT INTO accounts (name) VALUES (?)`)
      .run(cleanName);
    const id = Number(info.lastInsertRowid);

    const seedStmt = db.prepare(
      `INSERT OR IGNORE INTO account_settings (account_id, key, value) VALUES (?, ?, ?)`
    );

    if (options?.mode === "copy" && options.copyFromAccountId) {
      const sourceRows = db
        .prepare(`SELECT key, value FROM account_settings WHERE account_id = ?`)
        .all(options.copyFromAccountId) as Array<{ key: string; value: string }>;
      for (const row of sourceRows) {
        if (!GLOBAL_SETTING_KEYS.has(row.key)) {
          seedStmt.run(id, row.key, row.value);
        }
      }
      // Lengkapi key default jika ada yang belum ada di akun sumber
      for (const [k, v] of Object.entries(DEFAULT_ACCOUNT_SETTINGS)) {
        seedStmt.run(id, k, v);
      }
    } else {
      const freshOverrides: Record<string, string> = {
        ...DEFAULT_ACCOUNT_SETTINGS,
        auto_followup_enabled: "false",
        auto_followup_rules: "[]",
        auto_crm_enabled: "false",
        auto_crm_rules: "[]",
        auto_labeling_rules: "[]",
        auto_save_contact_enabled: "false",
        auto_save_contact_format: "{nama}",
      };
      for (const [k, v] of Object.entries(freshOverrides)) {
        seedStmt.run(id, k, v);
      }
    }

    return this.findById(id)!;
  },

  rename(id: number, name: string): Account | undefined {
    const cleanName = name.trim();
    if (!cleanName) return this.findById(id);
    getDb()
      .prepare(`UPDATE accounts SET name = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(cleanName, id);
    return this.findById(id);
  },

  copySettings(sourceAccountId: number, targetAccountId: number): number {
    const db = getDb();
    if (!this.findById(sourceAccountId) || !this.findById(targetAccountId)) {
      throw new Error("Akun sumber atau tujuan tidak ditemukan");
    }
    const sourceRows = db
      .prepare(`SELECT key, value FROM account_settings WHERE account_id = ?`)
      .all(sourceAccountId) as Array<{ key: string; value: string }>;

    const upsertStmt = db.prepare(
      `INSERT INTO account_settings (account_id, key, value, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(account_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    );

    let copied = 0;
    for (const row of sourceRows) {
      if (GLOBAL_SETTING_KEYS.has(row.key)) continue;
      upsertStmt.run(targetAccountId, row.key, row.value);
      copied += 1;
    }
    return copied;
  },

  deleteById(id: number): boolean {
    const db = getDb();
    const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM accounts`).get() as { cnt: number };
    if (Number(countRow?.cnt ?? 0) <= 1) {
      throw new Error("Minimal harus ada 1 akun WhatsApp aktif.");
    }
    const existing = this.findById(id);
    if (!existing) return false;

    db.exec("BEGIN");
    try {
      db.prepare(`DELETE FROM automation_logs WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM crm_contacts WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM wa_chat_labels WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM lead_labels WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM wa_labels WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM orders WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM messages WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM leads WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM account_settings WHERE account_id = ?`).run(id);
      const res = db.prepare(`DELETE FROM accounts WHERE id = ?`).run(id);
      db.exec("COMMIT");
      return Number(res.changes ?? 0) > 0;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  },
};

export interface EnrichedExportLead extends LeadWithMeta {
  kategori: string;
  labelNames: string[];
  crmInfo: {
    lead_id: number | null;
    phone: string;
    crm_step: number;
    crm_enabled: number;
    last_order_at: string | null;
    last_crm_at: string | null;
    source: string;
  } | null;
  followUpSentCount: number;
}

export const leadRepo = {
  findByJid(jid: string, accountId = 1): Lead | undefined {
    const row = getDb()
      .prepare(`SELECT * FROM leads WHERE account_id = ? AND jid = ?`)
      .get(accountId, jid);
    return row as Lead | undefined;
  },

  findByPhone(phone: string, accountId = 1): Lead | undefined {
    const clean = phone.replace(/\D/g, "");
    if (!clean) return undefined;
    const row = getDb()
      .prepare(`SELECT * FROM leads WHERE account_id = ? AND phone = ? ORDER BY id DESC LIMIT 1`)
      .get(accountId, clean);
    return row as Lead | undefined;
  },

  findById(id: number): Lead | undefined {
    const row = getDb().prepare(`SELECT * FROM leads WHERE id = ?`).get(id);
    return row as Lead | undefined;
  },

  upsertFromIncoming(input: {
    accountId?: number;
    jid: string;
    phone: string;
    pushName?: string | null;
    adSource?: string | null;
    adTitle?: string | null;
  }): Lead {
    const accountId = input.accountId ?? 1;
    const db = getDb();
    let existing = this.findByJid(input.jid, accountId);
    if (!existing && input.phone && input.phone.length >= 8 && input.phone.length <= 14) {
      existing = db
        .prepare(
          `SELECT * FROM leads
           WHERE account_id = ? AND phone = ?
           ORDER BY CASE WHEN jid LIKE '%@s.whatsapp.net' THEN 0 ELSE 1 END, id ASC
           LIMIT 1`
        )
        .get(accountId, input.phone) as Lead | undefined;
    }

    if (!existing) {
      db.prepare(
        `INSERT INTO leads (account_id, jid, phone, push_name, ad_source, ad_title, status, last_message_at)
         VALUES (?, ?, ?, ?, ?, ?, 'NEW_LEAD', datetime('now'))`
      ).run(
        accountId,
        input.jid,
        input.phone,
        input.pushName ?? null,
        input.adSource ?? null,
        input.adTitle ?? null
      );
      return this.findByJid(input.jid, accountId)!;
    }

    const upgradeJid =
      input.jid.endsWith("@s.whatsapp.net") && existing.jid.endsWith("@lid")
        ? input.jid
        : existing.jid;

    db.prepare(
      `UPDATE leads
       SET jid = ?,
           phone = CASE
             WHEN ? != '' AND (length(?) <= 14 OR phone = '') THEN ?
             ELSE phone
           END,
           push_name = COALESCE(?, push_name),
           ad_source = COALESCE(?, ad_source),
           ad_title = COALESCE(?, ad_title),
           last_message_at = datetime('now')
       WHERE id = ?`
    ).run(
      upgradeJid,
      input.phone,
      input.phone,
      input.phone,
      input.pushName ?? null,
      input.adSource ?? null,
      input.adTitle ?? null,
      existing.id
    );

  return this.findById(existing.id)!;
  },

  listAll(limit = 100, accountId = 1): LeadWithMeta[] {
    const rows = getDb()
      .prepare(
        `SELECT l.*,
           (SELECT m.sender_type FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_sender,
           (SELECT m.content FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_preview
         FROM leads l
         WHERE l.account_id = ?
         ORDER BY l.last_message_at DESC, l.id DESC
         LIMIT ?`
      )
      .all(accountId, limit) as unknown as LeadWithMeta[];
    return attachLabelsToLeads(rows);
  },

  query(opts: LeadQueryOptions = {}): {
    leads: LeadWithMeta[];
    total: number;
    page: number;
    totalPages: number;
  } {
    const db = getDb();
    const accountId = opts.accountId ?? 1;
    const conditions: string[] = [`l.account_id = ?`];
    const params: Array<string | number> = [accountId];

    if (opts.search?.trim()) {
      const q = `%${opts.search.trim()}%`;
      conditions.push(
        `(l.custom_name LIKE ? OR l.push_name LIKE ? OR l.phone LIKE ? OR l.ad_title LIKE ? OR l.address LIKE ? OR l.city LIKE ? OR l.notes LIKE ?)`
      );
      params.push(q, q, q, q, q, q, q);
    }
    if (opts.status && opts.status !== "ALL") {
      conditions.push(`l.status = ?`);
      params.push(opts.status);
    }
    if (opts.labelId && opts.labelId !== "ALL") {
      conditions.push(
        `EXISTS (SELECT 1 FROM lead_labels ll WHERE ll.account_id = l.account_id AND ll.lead_id = l.id AND ll.label_id = ?)`
      );
      params.push(opts.labelId);
    }
    if (opts.contactSaved === "saved") {
      conditions.push(`l.contact_saved_at IS NOT NULL`);
    } else if (opts.contactSaved === "unsaved") {
      conditions.push(`l.contact_saved_at IS NULL`);
    }
    if (opts.pausedOnly) {
      conditions.push(`l.is_paused = 1`);
    }
    if (opts.fbOnly) {
      conditions.push(`(l.ad_title IS NOT NULL OR l.ad_source IS NOT NULL)`);
    }
    const tzOffset = settingsRepo.getTimezoneOffsetHours(accountId);
    const dateSql = buildDateClause("l.created_at", opts.dateRange, opts.startDate, opts.endDate, tzOffset);
    if (dateSql) conditions.push(dateSql);

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM leads l ${where}`)
      .get(...params) as { cnt: number };
    const total = countRow.cnt;

    const maxLimit = opts.forExport ? 50000 : 200;
    const limit = Math.min(maxLimit, Math.max(1, opts.limit ?? 50));
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(totalPages, Math.max(1, opts.page ?? 1));
    const offset = (page - 1) * limit;

    let orderClause = "ORDER BY l.last_message_at DESC, l.id DESC";
    if (opts.sortBy === "oldest") {
      orderClause = "ORDER BY l.last_message_at ASC, l.id ASC";
    } else if (opts.sortBy === "name_asc") {
      orderClause =
        "ORDER BY lower(COALESCE(NULLIF(trim(l.custom_name), ''), NULLIF(trim(l.push_name), ''), l.phone)) ASC, l.id DESC";
    } else if (opts.sortBy === "most_orders") {
      orderClause = "ORDER BY order_count DESC, l.last_message_at DESC, l.id DESC";
    }

    const leads = db
      .prepare(
        `SELECT l.*,
           (SELECT m.sender_type FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_sender,
           (SELECT m.content FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_preview,
           (SELECT COUNT(*) FROM orders o WHERE o.lead_id = l.id) AS order_count
         FROM leads l
         ${where}
         ${orderClause}
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as unknown as LeadWithMeta[];

    return { leads: attachLabelsToLeads(leads), total, page, totalPages };
  },

  forEachExportBatch(
    opts: LeadQueryOptions,
    batchSize: number,
    onBatch: (batch: EnrichedExportLead[], totalCount: number) => void
  ): void {
    const accountId = opts.accountId ?? 1;
    let page = 1;
    while (true) {
      const { leads, total } = this.query({
        ...opts,
        forExport: true,
        page,
        limit: batchSize,
      });
      if (leads.length === 0) {
        if (page === 1) onBatch([], total);
        break;
      }
      const enriched = this.enrichLeadsList(leads, accountId);
      onBatch(enriched, total);
      if (leads.length < batchSize || page * batchSize >= total) break;
      page += 1;
    }
  },

  enrichLeadsList(leads: LeadWithMeta[], accountId: number): EnrichedExportLead[] {
    if (leads.length === 0) {
      return [];
    }
    const db = getDb();
    const leadIds = leads.map((l) => l.id);
    const phones = Array.from(new Set(leads.map((l) => l.phone).filter(Boolean)));
    const idPlaceholders = leadIds.map(() => "?").join(",");

    const crmByLeadId = new Map<
      number,
      {
        lead_id: number | null;
        phone: string;
        crm_step: number;
        crm_enabled: number;
        last_order_at: string | null;
        last_crm_at: string | null;
        source: string;
      }
    >();
    const crmByPhone = new Map<string, (typeof crmByLeadId extends Map<number, infer V> ? V : never)>();

    const crmByLeadRows = db
      .prepare(
        `SELECT lead_id, phone, crm_step, crm_enabled, last_order_at, last_crm_at, source
         FROM crm_contacts
         WHERE account_id = ? AND lead_id IN (${idPlaceholders})`
      )
      .all(accountId, ...leadIds) as Array<{
      lead_id: number | null;
      phone: string;
      crm_step: number;
      crm_enabled: number;
      last_order_at: string | null;
      last_crm_at: string | null;
      source: string;
    }>;
    for (const c of crmByLeadRows) {
      if (c.lead_id) crmByLeadId.set(c.lead_id, c);
      if (c.phone) crmByPhone.set(c.phone, c);
    }

    if (phones.length > 0) {
      const phonePlaceholders = phones.map(() => "?").join(",");
      const crmByPhoneRows = db
        .prepare(
          `SELECT lead_id, phone, crm_step, crm_enabled, last_order_at, last_crm_at, source
           FROM crm_contacts
           WHERE account_id = ? AND phone IN (${phonePlaceholders})`
        )
        .all(accountId, ...phones) as typeof crmByLeadRows;
      for (const c of crmByPhoneRows) {
        if (c.lead_id && !crmByLeadId.has(c.lead_id)) crmByLeadId.set(c.lead_id, c);
        if (c.phone && !crmByPhone.has(c.phone)) crmByPhone.set(c.phone, c);
      }
    }

    const fuRows = db
      .prepare(
        `SELECT lead_id, COUNT(*) as cnt
         FROM automation_logs
         WHERE account_id = ? AND channel = 'followup' AND lead_id IN (${idPlaceholders})
         GROUP BY lead_id`
      )
      .all(accountId, ...leadIds) as Array<{ lead_id: number; cnt: number }>;
    const fuCountMap = new Map<number, number>(fuRows.map((r) => [r.lead_id, Number(r.cnt ?? 0)]));

    return leads.map((l) => {
      const crm = crmByLeadId.get(l.id) ?? (l.phone ? crmByPhone.get(l.phone) : undefined) ?? null;
      const fuSentCount = fuCountMap.get(l.id) ?? 0;
      const hasFollowUp = (l.followup_step ?? 0) > 0 || fuSentCount > 0;
      const kategori =
        crm || l.status === "CRM_NEED_HUMAN"
          ? "CRM"
          : hasFollowUp
            ? "Follow-Up"
            : "Lead Baru";
      const labelNames = (l.labels ?? []).map((lbl) => lbl.name);
      return {
        ...l,
        kategori,
        labelNames,
        crmInfo: crm,
        followUpSentCount: fuSentCount,
      };
    });
  },

  enrichForExport(opts: LeadQueryOptions = {}) {
    const accountId = opts.accountId ?? 1;
    const { leads } = this.query({ ...opts, forExport: true, page: 1, limit: 50000 });
    return this.enrichLeadsList(leads, accountId);
  },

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
    this.forEachExportBatch(opts, 500, (batch) => {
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
    this.streamCsv(opts, (c) => chunks.push(c));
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

    this.forEachExportBatch(opts, 250, (batch) => {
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
    this.streamChatHistoryCsv(opts, (c) => chunks.push(c));
    return chunks.join("");
  },

  streamFullJson(opts: LeadQueryOptions, writeChunk: (chunk: string) => void): void {
    const db = getDb();
    const accountId = opts.accountId ?? 1;
    let headerWritten = false;
    let firstItem = true;

    this.forEachExportBatch(opts, 250, (batch, totalCount) => {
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
    this.streamFullJson(opts, (c) => chunks.push(c));
    return JSON.parse(chunks.join("")) as {
      exportedAt: string;
      accountId: number;
      totalCustomers: number;
      customers: Array<Record<string, unknown> & { messages: unknown[]; orders: unknown[] }>;
    };
  },

  updateProfile(
    id: number,
    patch: {
      custom_name?: string | null;
      phone?: string;
      address?: string | null;
      city?: string | null;
      email?: string | null;
      notes?: string | null;
      shareloc_url?: string | null;
    }
  ): LeadWithMeta | undefined {
    const existing = this.findById(id);
    if (!existing) return undefined;

    const cleanName =
      patch.custom_name !== undefined ? patch.custom_name?.trim() || null : existing.custom_name;
    const cleanPhone =
      patch.phone !== undefined && patch.phone.replace(/\D/g, "").length >= 7
        ? patch.phone.replace(/\D/g, "")
        : existing.phone;
    const cleanAddress =
      patch.address !== undefined ? patch.address?.trim() || null : existing.address;
    const cleanCity = patch.city !== undefined ? patch.city?.trim() || null : existing.city;
    const cleanEmail = patch.email !== undefined ? patch.email?.trim() || null : existing.email;
    const cleanNotes = patch.notes !== undefined ? patch.notes?.trim() || null : existing.notes;
    const cleanShareloc =
      patch.shareloc_url !== undefined ? patch.shareloc_url?.trim() || null : existing.shareloc_url;

    getDb()
      .prepare(
        `UPDATE leads
         SET custom_name = ?, phone = ?, address = ?, city = ?, email = ?, notes = ?, shareloc_url = ?
         WHERE id = ?`
      )
      .run(cleanName, cleanPhone, cleanAddress, cleanCity, cleanEmail, cleanNotes, cleanShareloc, id);

    const updated = this.findById(id);
    if (!updated) return undefined;
    syncCrmNameFromLead(updated);
    const [withLabels] = attachLabelsToLeads([updated as LeadWithMeta]);
    return withLabels;
  },

  updateShareloc(id: number, sharelocUrl: string): Lead | undefined {
    const clean = sharelocUrl.trim();
    if (!clean) return this.findById(id);
    getDb().prepare(`UPDATE leads SET shareloc_url = ? WHERE id = ?`).run(clean, id);
    return this.findById(id);
  },

  getCustomerDetail(id: number): {
    lead: LeadWithMeta;
    orders: Order[];
    messageCount: number;
  } | null {
    const db = getDb();
    const lead = this.findById(id);
    if (!lead) return null;
    const [withLabels] = attachLabelsToLeads([lead as LeadWithMeta]);
    const orders = db
      .prepare(`SELECT * FROM orders WHERE lead_id = ? ORDER BY id DESC`)
      .all(id) as unknown as Order[];
    const msgRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM messages WHERE lead_id = ?`)
      .get(id) as { cnt: number };
    return {
      lead: { ...withLabels, order_count: orders.length },
      orders,
      messageCount: Number(msgRow?.cnt ?? 0),
    };
  },

  getStats(accountId = 1): DashboardStats {
    const db = getDb();
    const sqlTz = formatSqlTzOffset(settingsRepo.getTimezoneOffsetHours(accountId));
    const leadAgg = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status != 'HISTORY_CHAT' THEN 1 ELSE 0 END) as totalLeads,
           SUM(CASE WHEN status IN ('ASKING', 'INTERESTED', 'CLOSING', 'ORDERED') THEN 1 ELSE 0 END) as prospectsCount,
           SUM(CASE WHEN status != 'HISTORY_CHAT' AND date(created_at, ?) = date('now', ?) THEN 1 ELSE 0 END) as leadsToday,
           SUM(CASE WHEN status = 'NEED_HUMAN' THEN 1 ELSE 0 END) as needHumanCount,
           SUM(CASE WHEN status = 'CRM_NEED_HUMAN' THEN 1 ELSE 0 END) as crmNeedHumanCount,
           SUM(CASE WHEN is_paused = 1 THEN 1 ELSE 0 END) as pausedCount,
           SUM(CASE WHEN status != 'HISTORY_CHAT' AND (ad_title IS NOT NULL OR ad_source IS NOT NULL) THEN 1 ELSE 0 END) as fbLeadsTotal
         FROM leads
         WHERE account_id = ?`
      )
      .get(sqlTz, sqlTz, accountId) as Record<string, number | null>;

    const orderAgg = db
      .prepare(
        `SELECT
           COUNT(*) as totalOrders,
           SUM(CASE WHEN date(created_at, ?) = date('now', ?) THEN 1 ELSE 0 END) as ordersToday,
           SUM(CASE WHEN status = 'CONFIRMED' THEN 1 ELSE 0 END) as confirmedOrders
         FROM orders
         WHERE account_id = ?`
      )
      .get(sqlTz, sqlTz, accountId) as Record<string, number | null>;

    const campaigns = db
      .prepare(
        `SELECT
           COALESCE(ad_title, ad_source, 'Organik / Langsung') as ad_title,
           COUNT(*) as lead_count,
           SUM(CASE WHEN status = 'ORDERED' THEN 1 ELSE 0 END) as ordered_count
         FROM leads
         WHERE account_id = ? AND status != 'HISTORY_CHAT'
         GROUP BY COALESCE(ad_title, ad_source, 'Organik / Langsung')
         ORDER BY lead_count DESC
         LIMIT 6`
      )
      .all(accountId) as unknown as DashboardStats["campaigns"];

    const funnelAgg = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'NEW_LEAD' THEN 1 ELSE 0 END) as newLead,
           SUM(CASE WHEN status = 'ASKING' THEN 1 ELSE 0 END) as asking,
           SUM(CASE WHEN status = 'INTERESTED' THEN 1 ELSE 0 END) as interested,
           SUM(CASE WHEN status = 'CLOSING' THEN 1 ELSE 0 END) as closing,
           SUM(CASE WHEN status = 'ORDERED' THEN 1 ELSE 0 END) as ordered,
           SUM(CASE WHEN status IN ('NEED_HUMAN', 'CRM_NEED_HUMAN') THEN 1 ELSE 0 END) as needHuman
         FROM leads
         WHERE account_id = ? AND status != 'HISTORY_CHAT'`
      )
      .get(accountId) as Record<string, number | null>;

    const followUpStats = this.getPillarFollowUpSummary(accountId);
    const crmStats = this.getPillarCrmSummary(accountId);

    return {
      totalLeads: Number(leadAgg.totalLeads ?? 0),
      prospectsCount: Number(leadAgg.prospectsCount ?? 0),
      leadsToday: Number(leadAgg.leadsToday ?? 0),
      needHumanCount: Number(leadAgg.needHumanCount ?? 0),
      crmNeedHumanCount: Number(leadAgg.crmNeedHumanCount ?? 0),
      pausedCount: Number(leadAgg.pausedCount ?? 0),
      fbLeadsTotal: Number(leadAgg.fbLeadsTotal ?? 0),
      totalOrders: Number(orderAgg.totalOrders ?? 0),
      ordersToday: Number(orderAgg.ordersToday ?? 0),
      confirmedOrders: Number(orderAgg.confirmedOrders ?? 0),
      campaigns,
      funnel: {
        newLead: Number(funnelAgg?.newLead ?? 0),
        asking: Number(funnelAgg?.asking ?? 0),
        interested: Number(funnelAgg?.interested ?? 0),
        closing: Number(funnelAgg?.closing ?? 0),
        ordered: Number(funnelAgg?.ordered ?? 0),
        needHuman: Number(funnelAgg?.needHuman ?? 0),
      },
      pillars: {
        followUpEnabled: settingsRepo.get("auto_followup_enabled", accountId) === "true",
        followUpQueue: followUpStats.queueCount,
        followUpSent30d: followUpStats.sent30d,
        followUpConverted30d: followUpStats.converted30d,
        crmEnabled: settingsRepo.get("auto_crm_enabled", accountId) === "true",
        crmActive: crmStats.activeCount,
        crmSent30d: crmStats.sent30d,
        crmConverted30d: crmStats.converted30d,
      },
    };
  },

  getPillarFollowUpSummary(accountId = 1): { queueCount: number; sent30d: number; converted30d: number } {
    const db = getDb();
    let rulesCount = 3;
    try {
      const parsed = JSON.parse(settingsRepo.get("auto_followup_rules", accountId) ?? "[]");
      if (Array.isArray(parsed) && parsed.length > 0) rulesCount = parsed.length;
    } catch {
      // keep default
    }
    const qRow = db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM leads l
         WHERE l.account_id = ?
           AND l.is_paused = 0
           AND l.status IN ('NEW_LEAD', 'ASKING', 'INTERESTED', 'CLOSING')
           AND l.followup_step < ?
           AND EXISTS (SELECT 1 FROM messages m WHERE m.lead_id = l.id)`
      )
      .get(accountId, rulesCount) as { cnt: number };
    const logRow = db
      .prepare(
        `SELECT
           COUNT(*) as sent30d,
           SUM(CASE WHEN converted_order_id IS NOT NULL THEN 1 ELSE 0 END) as converted30d
         FROM automation_logs
         WHERE account_id = ? AND channel = 'followup' AND sent_at >= datetime('now', '-30 days')`
      )
      .get(accountId) as { sent30d: number; converted30d: number | null };
    return {
      queueCount: Number(qRow?.cnt ?? 0),
      sent30d: Number(logRow?.sent30d ?? 0),
      converted30d: Number(logRow?.converted30d ?? 0),
    };
  },

  getPillarCrmSummary(accountId = 1): { activeCount: number; sent30d: number; converted30d: number } {
    const db = getDb();
    let rulesCount = 4;
    try {
      const parsed = JSON.parse(settingsRepo.get("auto_crm_rules", accountId) ?? "[]");
      if (Array.isArray(parsed) && parsed.length > 0) rulesCount = parsed.length;
    } catch {
      // keep default
    }
    const cRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM crm_contacts WHERE account_id = ? AND crm_enabled = 1 AND crm_step < ?`)
      .get(accountId, rulesCount) as { cnt: number };
    const logRow = db
      .prepare(
        `SELECT
           COUNT(*) as sent30d,
           SUM(CASE WHEN converted_order_id IS NOT NULL THEN 1 ELSE 0 END) as converted30d
         FROM automation_logs
         WHERE account_id = ? AND channel = 'crm' AND sent_at >= datetime('now', '-30 days')`
      )
      .get(accountId) as { sent30d: number; converted30d: number | null };
    return {
      activeCount: Number(cRow?.cnt ?? 0),
      sent30d: Number(logRow?.sent30d ?? 0),
      converted30d: Number(logRow?.converted30d ?? 0),
    };
  },

  updateStatus(id: number, status: LeadStatus): void {
    getDb().prepare(`UPDATE leads SET status = ? WHERE id = ?`).run(status, id);
  },

  resolveCrmNeedHumanAfterReply(id: number): LeadStatus | null {
    const lead = this.findById(id);
    if (!lead || lead.status !== "CRM_NEED_HUMAN") return null;
    const hasOrders = orderRepo.countForLead(id) > 0;
    const nextStatus: LeadStatus = hasOrders ? "ORDERED" : "HISTORY_CHAT";
    this.updateStatus(id, nextStatus);
    return nextStatus;
  },

  updateCustomName(id: number, name: string | null): Lead | undefined {
    const clean = name?.trim() || null;
    getDb().prepare(`UPDATE leads SET custom_name = ? WHERE id = ?`).run(clean, id);
    const updated = this.findById(id);
    if (updated) {
      syncCrmNameFromLead(updated);
    }
    return updated;
  },

  updateAvatarUrl(id: number, avatarUrl: string | null): Lead | undefined {
    getDb().prepare(`UPDATE leads SET avatar_url = ? WHERE id = ?`).run(avatarUrl, id);
    return this.findById(id);
  },

  markContactSaved(id: number): Lead | undefined {
    getDb().prepare(`UPDATE leads SET contact_saved_at = datetime('now') WHERE id = ?`).run(id);
    return this.findById(id);
  },

  deleteById(id: number): boolean {
    const db = getDb();
    db.prepare(`UPDATE crm_contacts SET lead_id = NULL WHERE lead_id = ?`).run(id);
    const result = db.prepare(`DELETE FROM leads WHERE id = ?`).run(id);
    return Number(result.changes) > 0;
  },

  setPaused(id: number, paused: boolean, pauseMinutes?: number): Lead | undefined {
    let pausedUntil: string | null = null;
    if (paused && pauseMinutes && pauseMinutes > 0) {
      pausedUntil = new Date(Date.now() + pauseMinutes * 60_000).toISOString();
    }

    getDb()
      .prepare(`UPDATE leads SET is_paused = ?, paused_until = ? WHERE id = ?`)
      .run(paused ? 1 : 0, pausedUntil, id);

    return this.findById(id);
  },

  isCurrentlyPaused(lead: Lead): boolean {
    if (!lead.is_paused) return false;
    if (!lead.paused_until) return true;

    if (Date.now() > new Date(lead.paused_until).getTime()) {
      this.setPaused(lead.id, false);
      return false;
    }
    return true;
  },

  listFollowUpCandidates(accountId?: number): Lead[] {
    const accountFilter = accountId !== undefined ? `AND l.account_id = ?` : ``;
    const stmt = getDb().prepare(
      `SELECT l.*
       FROM leads l
       WHERE l.is_paused = 0
         ${accountFilter}
         AND l.status NOT IN ('ORDERED', 'NEED_HUMAN', 'CRM_NEED_HUMAN', 'HISTORY_CHAT')
         AND l.last_message_at >= datetime('now', '-48 hours')
         AND (
           SELECT m.sender_type
           FROM messages m
           WHERE m.lead_id = l.id
           ORDER BY m.id DESC
           LIMIT 1
         ) = 'bot'`
    );
    return (accountId !== undefined ? stmt.all(accountId) : stmt.all()) as unknown as Lead[];
  },

  markFollowUpSent(id: number, nextStep: number): Lead | undefined {
    getDb()
      .prepare(
        `UPDATE leads
         SET followup_step = ?,
             last_followup_at = datetime('now')
         WHERE id = ?`
      )
      .run(nextStep, id);
    return this.findById(id);
  },

  resetFollowUpStep(id: number): Lead | undefined {
    getDb()
      .prepare(
        `UPDATE leads
         SET followup_step = 0,
             last_followup_at = NULL
         WHERE id = ?`
      )
      .run(id);
    return this.findById(id);
  },
};

export const messageRepo = {
  create(input: {
    accountId?: number;
    leadId: number;
    waMessageId?: string | null;
    senderType: SenderType;
    messageType?: MessageType;
    content: string;
    mediaUrl?: string | null;
    mediaMime?: string | null;
    mediaName?: string | null;
    tokensUsed?: number;
  }): Message {
    const db = getDb();
    const leadRow = db.prepare(`SELECT account_id FROM leads WHERE id = ?`).get(input.leadId) as
      | { account_id: number }
      | undefined;
    const accountId = input.accountId ?? leadRow?.account_id ?? 1;
    const result = db
      .prepare(
        `INSERT INTO messages (account_id, lead_id, wa_message_id, sender_type, message_type, content, media_url, media_mime, media_name, tokens_used)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        accountId,
        input.leadId,
        input.waMessageId ?? null,
        input.senderType,
        input.messageType ?? "text",
        input.content,
        input.mediaUrl ?? null,
        input.mediaMime ?? null,
        input.mediaName ?? null,
        input.tokensUsed ?? 0
      );

    if (input.senderType !== "bot") {
      const shouldResetFollowUp =
        input.senderType !== "customer" ||
        settingsRepo.get("followup_reset_on_customer_reply", accountId) !== "false";

      if (shouldResetFollowUp) {
        db.prepare(
          `UPDATE leads
           SET last_message_at = datetime('now'),
               followup_step = 0,
               last_followup_at = NULL
           WHERE id = ?`
        ).run(input.leadId);
      } else {
        db.prepare(`UPDATE leads SET last_message_at = datetime('now') WHERE id = ?`).run(
          input.leadId
        );
      }
      if (input.senderType === "customer") {
        automationLogRepo.markRepliedForLead(input.leadId);
      }
    } else {
      db.prepare(`UPDATE leads SET last_message_at = datetime('now') WHERE id = ?`).run(
        input.leadId
      );
    }

    return db
      .prepare(`SELECT * FROM messages WHERE id = ?`)
      .get(Number(result.lastInsertRowid)) as unknown as Message;
  },

  listByLeadId(leadId: number, limit = 150): Message[] {
    const rows = getDb()
      .prepare(`SELECT * FROM messages WHERE lead_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(leadId, limit) as unknown as Message[];
    return rows.reverse();
  },

  getRecentForContext(leadId: number, limit = 14): Message[] {
    const rows = getDb()
      .prepare(`SELECT * FROM messages WHERE lead_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(leadId, limit) as unknown as Message[];
    return rows.reverse();
  },

  hasBotMessageId(waMessageId: string, accountId?: number): boolean {
    const row =
      accountId !== undefined
        ? getDb()
            .prepare(
              `SELECT id FROM messages WHERE account_id = ? AND wa_message_id = ? AND sender_type = 'bot' LIMIT 1`
            )
            .get(accountId, waMessageId)
        : getDb()
            .prepare(
              `SELECT id FROM messages WHERE wa_message_id = ? AND sender_type = 'bot' LIMIT 1`
            )
            .get(waMessageId);
    return Boolean(row);
  },

  findByWaMessageId(waMessageId: string, accountId?: number): Message | undefined {
    if (accountId !== undefined) {
      return getDb()
        .prepare(`SELECT * FROM messages WHERE account_id = ? AND wa_message_id = ? ORDER BY id DESC LIMIT 1`)
        .get(accountId, waMessageId) as Message | undefined;
    }
    return getDb()
      .prepare(`SELECT * FROM messages WHERE wa_message_id = ? ORDER BY id DESC LIMIT 1`)
      .get(waMessageId) as Message | undefined;
  },

  updateContent(id: number, content: string): Message | undefined {
    const db = getDb();
    db.prepare(`UPDATE messages SET content = ? WHERE id = ?`).run(content, id);
    return db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as Message | undefined;
  },
};

export const orderRepo = {
  create(input: {
    accountId?: number;
    leadId: number;
    customerName: string;
    phone: string;
    address: string;
    itemsSummary: string;
    notes?: string;
  }): Order {
    const db = getDb();
    const leadRow = db.prepare(`SELECT account_id FROM leads WHERE id = ?`).get(input.leadId) as
      | { account_id: number }
      | undefined;
    const accountId = input.accountId ?? leadRow?.account_id ?? 1;
    const result = db
      .prepare(
        `INSERT INTO orders (account_id, lead_id, customer_name, phone, address, items_summary, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        accountId,
        input.leadId,
        input.customerName,
        input.phone,
        input.address,
        input.itemsSummary,
        input.notes ?? ""
      );

    const created = db
      .prepare(`SELECT * FROM orders WHERE id = ?`)
      .get(Number(result.lastInsertRowid)) as unknown as Order;

    if (input.address?.trim()) {
      db.prepare(
        `UPDATE leads
         SET address = ?,
             custom_name = CASE WHEN custom_name IS NULL OR trim(custom_name) = '' THEN ? ELSE custom_name END
         WHERE id = ?`
      ).run(input.address.trim(), input.customerName.trim(), input.leadId);
    }

    crmRepo.upsertFromOrder({
      accountId,
      phone: input.phone,
      name: input.customerName,
      leadId: input.leadId,
      orderedAt: created.created_at,
    });

    automationLogRepo.markConvertedForLead(input.leadId, input.phone, created.id, accountId);

    return created;
  },

  listAll(limit = 100, accountId = 1): Order[] {
    return getDb()
      .prepare(`SELECT * FROM orders WHERE account_id = ? ORDER BY id DESC LIMIT ?`)
      .all(accountId, limit) as unknown as Order[];
  },

  countForLead(leadId: number): number {
    const row = getDb()
      .prepare(`SELECT COUNT(*) as cnt FROM orders WHERE lead_id = ? AND status != 'CANCELLED'`)
      .get(leadId) as { cnt: number };
    return Number(row?.cnt ?? 0);
  },

  findLatestForLead(leadId: number, phone: string, accountId = 1): Order | undefined {
    const cleanPhone = normalizeIndoPhone(phone);
    const db = getDb();
    if (cleanPhone) {
      const byLeadOrPhone = db
        .prepare(
          `SELECT * FROM orders
           WHERE account_id = ? AND status != 'CANCELLED' AND (lead_id = ? OR phone = ?)
           ORDER BY id DESC LIMIT 1`
        )
        .get(accountId, leadId, cleanPhone) as unknown as Order | undefined;
      if (byLeadOrPhone) return byLeadOrPhone;
    }
    return db
      .prepare(
        `SELECT * FROM orders WHERE account_id = ? AND lead_id = ? AND status != 'CANCELLED' ORDER BY id DESC LIMIT 1`
      )
      .get(accountId, leadId) as unknown as Order | undefined;
  },

  confirmPendingForLead(leadId: number): Order[] {
    const db = getDb();
    const pending = db
      .prepare(`SELECT id FROM orders WHERE lead_id = ? AND status = 'PENDING'`)
      .all(leadId) as Array<{ id: number }>;
    if (pending.length === 0) return [];
    db.prepare(`UPDATE orders SET status = 'CONFIRMED' WHERE lead_id = ? AND status = 'PENDING'`).run(
      leadId
    );
    const ids = pending.map((p) => p.id);
    const placeholders = ids.map(() => "?").join(",");
    return db
      .prepare(`SELECT * FROM orders WHERE id IN (${placeholders})`)
      .all(...ids) as unknown as Order[];
  },

  query(opts: OrderQueryOptions = {}): {
    orders: Order[];
    total: number;
    page: number;
    totalPages: number;
  } {
    const db = getDb();
    const accountId = opts.accountId ?? 1;
    const conditions: string[] = [`account_id = ?`];
    const params: Array<string | number> = [accountId];

    if (opts.search?.trim()) {
      const q = `%${opts.search.trim()}%`;
      conditions.push(`(customer_name LIKE ? OR phone LIKE ? OR items_summary LIKE ? OR address LIKE ?)`);
      params.push(q, q, q, q);
    }
    if (opts.status && opts.status !== "ALL") {
      conditions.push(`status = ?`);
      params.push(opts.status);
    }
    const tzOffset = settingsRepo.getTimezoneOffsetHours(accountId);
    const dateSql = buildDateClause("created_at", opts.dateRange, opts.startDate, opts.endDate, tzOffset);
    if (dateSql) conditions.push(dateSql);

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM orders ${where}`)
      .get(...params) as { cnt: number };
    const total = countRow.cnt;

    const maxLimit = opts.forExport ? 50000 : 200;
    const limit = Math.min(maxLimit, Math.max(1, opts.limit ?? 50));
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(totalPages, Math.max(1, opts.page ?? 1));
    const offset = (page - 1) * limit;

    const orders = db
      .prepare(`SELECT * FROM orders ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as Order[];

    return { orders, total, page, totalPages };
  },

  exportCsv(opts: OrderQueryOptions = {}): string {
    const { orders } = this.query({ ...opts, page: 1, limit: 5000 });
    const header = ["ID", "Nama Penerima", "No. HP", "Pesanan", "Alamat", "Catatan", "Status", "Tanggal"];
    const rows = orders.map((o) =>
      [
        o.id,
        o.customer_name,
        formatCsvPhone(o.phone),
        o.items_summary,
        o.address,
        o.notes,
        o.status,
        o.created_at,
      ]
        .map(escapeCsvCell)
        .join(",")
    );
    return "\uFEFF" + [header.join(","), ...rows].join("\r\n");
  },

  updateStatus(id: number, status: OrderStatus): Order | undefined {
    const db = getDb();
    db.prepare(`UPDATE orders SET status = ? WHERE id = ?`).run(status, id);
    return db.prepare(`SELECT * FROM orders WHERE id = ?`).get(id) as Order | undefined;
  },
};

export const settingsRepo = {
  getAll(accountId = 1): Record<string, string> {
    const db = getDb();
    const globalRows = db
      .prepare(`SELECT key, value FROM bot_settings`)
      .all() as unknown as Array<{ key: string; value: string }>;
    const accountRows = db
      .prepare(`SELECT key, value FROM account_settings WHERE account_id = ?`)
      .all(accountId) as unknown as Array<{ key: string; value: string }>;

    const merged: Record<string, string> = { ...DEFAULT_ACCOUNT_SETTINGS };
    for (const r of globalRows) {
      if (GLOBAL_SETTING_KEYS.has(r.key)) {
        merged[r.key] = r.value;
      }
    }
    for (const r of accountRows) {
      if (!GLOBAL_SETTING_KEYS.has(r.key)) {
        merged[r.key] = r.value;
      }
    }
    return merged;
  },

  get(key: string, accountId = 1): string | undefined {
    const db = getDb();
    if (GLOBAL_SETTING_KEYS.has(key)) {
      const row = db
        .prepare(`SELECT value FROM bot_settings WHERE key = ?`)
        .get(key) as { value: string } | undefined;
      return row?.value;
    }
    const row = db
      .prepare(`SELECT value FROM account_settings WHERE account_id = ? AND key = ?`)
      .get(accountId, key) as { value: string } | undefined;
    if (row !== undefined) return row.value;
    return DEFAULT_ACCOUNT_SETTINGS[key];
  },

  getAutoPauseMinutes(accountId = 1): number | undefined {
    if (this.get("auto_pause_enabled", accountId) === "false") return undefined;
    if (this.get("auto_pause_permanent", accountId) === "true") return undefined;
    const mins = Number(this.get("auto_pause_minutes", accountId) ?? 60);
    return Number.isFinite(mins) && mins > 0 ? mins : 60;
  },

  getTimezoneOffsetHours(accountId = 1): number {
    const raw = Number(this.get("timezone_offset_hours", accountId) ?? 7);
    if (!Number.isFinite(raw)) return 7;
    return Math.max(-12, Math.min(14, Math.round(raw)));
  },

  getLlmParams(accountId = 1): {
    temperature: number;
    maxTokens: number;
    followUpMaxTokens: number;
  } {
    const rawTemp = Number(this.get("llm_temperature", accountId) ?? 0.4);
    const rawMax = Number(this.get("llm_max_tokens", accountId) ?? 600);
    const rawFuMax = Number(this.get("llm_followup_max_tokens", accountId) ?? 220);
    return {
      temperature: Number.isFinite(rawTemp) ? Math.min(1.5, Math.max(0, rawTemp)) : 0.4,
      maxTokens: Number.isFinite(rawMax) ? Math.min(4000, Math.max(100, Math.round(rawMax))) : 600,
      followUpMaxTokens: Number.isFinite(rawFuMax)
        ? Math.min(2000, Math.max(60, Math.round(rawFuMax)))
        : 220,
    };
  },

  getAdminNotifyPhones(accountId = 1): string[] {
    const raw = (this.get("admin_notify_phones", accountId) ?? "").trim();
    if (raw) {
      const parsed = raw
        .split(/[\n,;]+/)
        .map((p) => normalizeIndoPhone(p))
        .filter((p) => p.length >= 8);
      if (parsed.length > 0) return Array.from(new Set(parsed));
    }
    return env.adminPhones;
  },

  set(key: string, value: string, accountId = 1): void {
    const db = getDb();
    if (GLOBAL_SETTING_KEYS.has(key)) {
      db.prepare(
        `INSERT INTO bot_settings (key, value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
      ).run(key, value);
      return;
    }
    db.prepare(
      `INSERT INTO account_settings (account_id, key, value, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(account_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).run(accountId, key, value);
  },
};

export const labelRepo = {
  listActive(accountId = 1): WaLabel[] {
    return getDb()
      .prepare(`SELECT * FROM wa_labels WHERE account_id = ? AND deleted = 0 ORDER BY name COLLATE NOCASE ASC`)
      .all(accountId) as unknown as WaLabel[];
  },

  findById(id: string, accountId = 1): WaLabel | undefined {
    return getDb()
      .prepare(`SELECT * FROM wa_labels WHERE account_id = ? AND id = ?`)
      .get(accountId, id) as WaLabel | undefined;
  },

  findByName(name: string, accountId = 1): WaLabel | undefined {
    return getDb()
      .prepare(`SELECT * FROM wa_labels WHERE account_id = ? AND deleted = 0 AND LOWER(name) = LOWER(?) LIMIT 1`)
      .get(accountId, name.trim()) as WaLabel | undefined;
  },

  upsert(input: { accountId?: number; id: string; name: string; color: number; deleted?: boolean }): WaLabel {
    const accountId = input.accountId ?? 1;
    getDb()
      .prepare(
        `INSERT INTO wa_labels (account_id, id, name, color, deleted, updated_at)
         VALUES (?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(account_id, id) DO UPDATE SET
           name = excluded.name,
           color = excluded.color,
           deleted = excluded.deleted,
           updated_at = datetime('now')`
      )
      .run(accountId, input.id, input.name, input.color ?? 0, input.deleted ? 1 : 0);
    return this.findById(input.id, accountId)!;
  },

  getForLead(leadId: number): WaLabel[] {
    return getDb()
      .prepare(
        `SELECT ll.account_id,
                ll.label_id AS id,
                COALESCE(w.name, 'Label #' || ll.label_id) AS name,
                COALESCE(w.color, 0) AS color,
                COALESCE(w.deleted, 0) AS deleted,
                COALESCE(w.updated_at, datetime('now')) AS updated_at
         FROM lead_labels ll
         LEFT JOIN wa_labels w ON w.id = ll.label_id AND w.account_id = ll.account_id
         WHERE ll.lead_id = ? AND (w.deleted IS NULL OR w.deleted = 0)
         ORDER BY name COLLATE NOCASE ASC`
      )
      .all(leadId) as unknown as WaLabel[];
  },

  upsertChatLabelMapping(accountId: number, chatKeys: string[], labelId: string): void {
    const cleanKeys = Array.from(new Set(chatKeys.map((k) => k.trim()).filter(Boolean)));
    if (cleanKeys.length === 0) return;
    const stmt = getDb().prepare(
      `INSERT INTO wa_chat_labels (account_id, chat_key, label_id, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(account_id, chat_key, label_id) DO UPDATE SET updated_at = datetime('now')`
    );
    for (const key of cleanKeys) {
      stmt.run(accountId, key, labelId);
    }
  },

  removeChatLabelMapping(accountId: number, chatKeys: string[], labelId: string): void {
    const cleanKeys = Array.from(new Set(chatKeys.map((k) => k.trim()).filter(Boolean)));
    if (cleanKeys.length === 0) return;
    const placeholders = cleanKeys.map(() => "?").join(",");
    getDb()
      .prepare(
        `DELETE FROM wa_chat_labels WHERE account_id = ? AND label_id = ? AND chat_key IN (${placeholders})`
      )
      .run(accountId, labelId, ...cleanKeys);
  },

  syncLabelsForLead(accountId: number, leadId: number, chatKeys: string[]): void {
    const cleanKeys = Array.from(new Set(chatKeys.map((k) => k.trim()).filter(Boolean)));
    if (cleanKeys.length === 0) return;
    const db = getDb();
    const placeholders = cleanKeys.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT DISTINCT label_id FROM wa_chat_labels
         WHERE account_id = ? AND chat_key IN (${placeholders})`
      )
      .all(accountId, ...cleanKeys) as Array<{ label_id: string }>;
    if (rows.length === 0) return;
    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO lead_labels (account_id, lead_id, label_id) VALUES (?, ?, ?)`
    );
    for (const row of rows) {
      insertStmt.run(accountId, leadId, row.label_id);
    }
  },

  hasChatLabelForKeys(accountId: number, chatKeys: string[]): boolean {
    const cleanKeys = Array.from(new Set(chatKeys.map((k) => k.trim()).filter(Boolean)));
    if (cleanKeys.length === 0) return false;
    const placeholders = cleanKeys.map(() => "?").join(",");
    const row = getDb()
      .prepare(
        `SELECT 1 as ok FROM wa_chat_labels
         WHERE account_id = ? AND chat_key IN (${placeholders})
         LIMIT 1`
      )
      .get(accountId, ...cleanKeys) as { ok: number } | undefined;
    return Boolean(row?.ok);
  },

  sweepPendingChatLabelsForAccount(accountId: number): number[] {
    const db = getDb();
    const pendingMatches = db
      .prepare(
        `SELECT l.id as lead_id, w.label_id
         FROM wa_chat_labels w
         JOIN leads l ON l.account_id = w.account_id AND l.jid = w.chat_key
         LEFT JOIN lead_labels ll ON ll.lead_id = l.id AND ll.label_id = w.label_id
         WHERE w.account_id = ? AND ll.lead_id IS NULL
         UNION
         SELECT l.id as lead_id, w.label_id
         FROM wa_chat_labels w
         JOIN leads l ON l.account_id = w.account_id AND l.phone = w.chat_key
         LEFT JOIN lead_labels ll ON ll.lead_id = l.id AND ll.label_id = w.label_id
         WHERE w.account_id = ? AND w.chat_key != '' AND l.phone != '' AND ll.lead_id IS NULL`
      )
      .all(accountId, accountId) as Array<{ lead_id: number; label_id: string }>;

    if (pendingMatches.length === 0) return [];
    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO lead_labels (account_id, lead_id, label_id) VALUES (?, ?, ?)`
    );
    const touchedLeadIds = new Set<number>();
    for (const m of pendingMatches) {
      insertStmt.run(accountId, m.lead_id, m.label_id);
      touchedLeadIds.add(m.lead_id);
    }
    return Array.from(touchedLeadIds);
  },

  attachToLead(leadId: number, labelId: string, accountId?: number): void {
    const db = getDb();
    const resolvedAccountId =
      accountId ??
      ((db.prepare(`SELECT account_id FROM leads WHERE id = ?`).get(leadId) as { account_id: number } | undefined)
        ?.account_id ?? 1);
    db.prepare(`INSERT OR IGNORE INTO lead_labels (account_id, lead_id, label_id) VALUES (?, ?, ?)`).run(
      resolvedAccountId,
      leadId,
      labelId
    );
  },

  detachFromLead(leadId: number, labelId: string, accountId?: number): void {
    if (accountId !== undefined) {
      getDb()
        .prepare(`DELETE FROM lead_labels WHERE account_id = ? AND lead_id = ? AND label_id = ?`)
        .run(accountId, leadId, labelId);
      return;
    }
    getDb()
      .prepare(`DELETE FROM lead_labels WHERE lead_id = ? AND label_id = ?`)
      .run(leadId, labelId);
  },
};

function attachLabelsToLeads<T extends { id: number }>(
  leads: T[]
): Array<T & { labels: WaLabel[] }> {
  if (leads.length === 0) return [];
  const ids = leads.map((l) => l.id);
  const placeholders = ids.map(() => "?").join(",");
  const rows = getDb()
    .prepare(
      `SELECT ll.lead_id,
              ll.account_id,
              ll.label_id AS id,
              COALESCE(w.name, 'Label #' || ll.label_id) AS name,
              COALESCE(w.color, 0) AS color,
              COALESCE(w.deleted, 0) AS deleted,
              COALESCE(w.updated_at, datetime('now')) AS updated_at
       FROM lead_labels ll
       LEFT JOIN wa_labels w ON w.id = ll.label_id AND w.account_id = ll.account_id
       WHERE ll.lead_id IN (${placeholders}) AND (w.deleted IS NULL OR w.deleted = 0)
       ORDER BY name COLLATE NOCASE ASC`
    )
    .all(...ids) as unknown as Array<WaLabel & { lead_id: number }>;

  const map = new Map<number, WaLabel[]>();
  for (const row of rows) {
    const { lead_id, ...label } = row;
    const list = map.get(lead_id) ?? [];
    list.push(label);
    map.set(lead_id, list);
  }

  return leads.map((l) => ({ ...l, labels: map.get(l.id) ?? [] }));
}

function normalizeIndoPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) return `62${digits.slice(1)}`;
  if (digits.startsWith("8")) return `62${digits}`;
  return digits;
}

function syncCrmNameFromLead(lead: {
  id: number;
  phone: string;
  custom_name: string | null;
  push_name: string | null;
}): void {
  const displayName = lead.custom_name?.trim() || lead.push_name?.trim();
  if (!displayName) return;
  const normalizedPhone = normalizeIndoPhone(lead.phone);
  getDb()
    .prepare(
      `UPDATE crm_contacts
       SET name = ?, lead_id = COALESCE(lead_id, ?)
       WHERE lead_id = ? OR (? != '' AND phone = ?)`
    )
    .run(displayName, lead.id, lead.id, normalizedPhone, normalizedPhone);
}

export const crmRepo = {
  list(opts: { accountId?: number; search?: string; filter?: "all" | "active" | "paused" } = {}): CrmContact[] {
    const accountId = opts.accountId ?? 1;
    const conditions: string[] = [`c.account_id = ?`];
    const params: Array<string | number> = [accountId];

    if (opts.filter === "active") conditions.push("c.crm_enabled = 1");
    if (opts.filter === "paused") conditions.push("c.crm_enabled = 0");
    if (opts.search?.trim()) {
      const q = `%${opts.search.trim()}%`;
      conditions.push("(c.name LIKE ? OR c.phone LIKE ?)");
      params.push(q, q);
    }

    const where = `WHERE ${conditions.join(" AND ")}`;
    return getDb()
      .prepare(
        `SELECT c.*,
                l.avatar_url as avatar_url,
                l.last_message_at as last_message_at,
                (SELECT m.sender_type FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) as last_sender,
                (SELECT m.content FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) as last_message_preview
         FROM crm_contacts c
         LEFT JOIN leads l ON l.id = COALESCE(
           c.lead_id,
           (SELECT l2.id FROM leads l2
            WHERE l2.account_id = c.account_id AND l2.phone = c.phone
            ORDER BY l2.id DESC LIMIT 1)
         )
         ${where}
         ORDER BY c.last_order_at DESC, c.id DESC
         LIMIT 2000`
      )
      .all(...params) as unknown as CrmContact[];
  },

  findById(id: number): CrmContact | undefined {
    return getDb()
      .prepare(`SELECT * FROM crm_contacts WHERE id = ?`)
      .get(id) as CrmContact | undefined;
  },

  findByPhone(phone: string, accountId = 1): CrmContact | undefined {
    const clean = normalizeIndoPhone(phone);
    if (!clean) return undefined;
    return getDb()
      .prepare(`SELECT * FROM crm_contacts WHERE account_id = ? AND phone = ?`)
      .get(accountId, clean) as CrmContact | undefined;
  },

  isCrmLead(leadId: number, phone: string, accountId = 1): boolean {
    const clean = normalizeIndoPhone(phone);
    const row = getDb()
      .prepare(
        `SELECT 1 FROM crm_contacts
         WHERE account_id = ? AND (lead_id = ? OR (? != '' AND phone = ?))
         LIMIT 1`
      )
      .get(accountId, leadId, clean, clean);
    return Boolean(row);
  },

  upsertFromOrder(input: {
    accountId?: number;
    phone: string;
    name: string;
    leadId?: number | null;
    orderedAt?: string;
  }): CrmContact | undefined {
    const accountId = input.accountId ?? 1;
    const phone = normalizeIndoPhone(input.phone);
    if (!phone) return undefined;
    const db = getDb();
    const cleanName = input.name.trim() || phone;
    const ts = input.orderedAt ?? new Date().toISOString().slice(0, 19).replace("T", " ");

    db.prepare(
      `INSERT INTO crm_contacts (account_id, phone, name, source, lead_id, last_order_at, crm_step, last_crm_at)
       VALUES (?, ?, ?, 'order', ?, ?, 0, NULL)
       ON CONFLICT(account_id, phone) DO UPDATE SET
         name = CASE WHEN excluded.name != '' THEN excluded.name ELSE crm_contacts.name END,
         source = 'order',
         lead_id = COALESCE(excluded.lead_id, crm_contacts.lead_id),
         last_order_at = excluded.last_order_at`
    ).run(accountId, phone, cleanName, input.leadId ?? null, ts);

    return this.findByPhone(phone, accountId);
  },

  upsertBulk(
    items: Array<{ phone: string; name?: string }>,
    source: "import" | "manual" = "import",
    accountId = 1
  ): { added: number; updated: number } {
    const db = getDb();
    let added = 0;
    let updated = 0;

    for (const item of items) {
      const phone = normalizeIndoPhone(item.phone);
      if (phone.length < 9) continue;
      const existing = this.findByPhone(phone, accountId);
      const cleanName = item.name?.trim() || existing?.name || phone;

      if (!existing) {
        const linkedLead = leadRepo.findByPhone(phone, accountId);
        db.prepare(
          `INSERT INTO crm_contacts (account_id, phone, name, source, lead_id, last_order_at)
           VALUES (?, ?, ?, ?, ?, datetime('now'))`
        ).run(accountId, phone, cleanName, source, linkedLead?.id ?? null);
        added++;
      } else {
        db.prepare(
          `UPDATE crm_contacts SET name = ? WHERE id = ?`
        ).run(cleanName, existing.id);
        updated++;
      }
    }

    return { added, updated };
  },

  syncFromExistingOrders(accountId = 1): number {
    const db = getDb();
    const requireLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
    const labeledLeads = requireLabel
      ? (db
          .prepare(
            `SELECT l.id, l.phone, l.custom_name, l.push_name, l.last_message_at
             FROM leads l
             JOIN lead_labels ll ON ll.lead_id = l.id AND ll.account_id = l.account_id
             JOIN wa_labels w ON w.id = ll.label_id AND w.account_id = l.account_id
             WHERE l.account_id = ? AND w.deleted = 0 AND lower(trim(w.name)) = lower(trim(?))`
          )
          .all(accountId, requireLabel) as Array<{
          id: number;
          phone: string;
          custom_name: string | null;
          push_name: string | null;
          last_message_at: string;
        }>)
      : [];
    const allowedLeadIds = new Set(labeledLeads.map((l) => l.id));
    const allowedPhones = new Set(
      labeledLeads.map((l) => normalizeIndoPhone(l.phone)).filter(Boolean)
    );

    if (requireLabel) {
      const existingOrderContacts = db
        .prepare(`SELECT id, phone, lead_id FROM crm_contacts WHERE account_id = ? AND source = 'order'`)
        .all(accountId) as Array<{ id: number; phone: string; lead_id: number | null }>;
      for (const c of existingOrderContacts) {
        const phone = normalizeIndoPhone(c.phone);
        const hasAllowedLead = c.lead_id !== null && allowedLeadIds.has(c.lead_id);
        const hasAllowedPhone = Boolean(phone) && allowedPhones.has(phone);
        if (!hasAllowedLead && !hasAllowedPhone) {
          db.prepare(`DELETE FROM crm_contacts WHERE id = ?`).run(c.id);
        }
      }
    }

    const orders = db
      .prepare(
        `SELECT o.phone,
                COALESCE(NULLIF(trim(l.custom_name), ''), NULLIF(trim(l.push_name), ''), o.customer_name) as customer_name,
                o.lead_id,
                o.created_at
         FROM orders o
         LEFT JOIN leads l ON l.id = o.lead_id
         WHERE o.account_id = ? AND o.status != 'CANCELLED'
         ORDER BY o.id ASC`
      )
      .all(accountId) as Array<{
      phone: string;
      customer_name: string;
      lead_id: number;
      created_at: string;
    }>;

    let count = 0;
    for (const o of orders) {
      const phone = normalizeIndoPhone(o.phone);
      if (!phone) continue;
      if (requireLabel && !allowedLeadIds.has(o.lead_id) && !allowedPhones.has(phone)) {
        continue;
      }
      const existing = this.findByPhone(phone, accountId);
      if (!existing) {
        this.upsertFromOrder({
          accountId,
          phone,
          name: o.customer_name,
          leadId: o.lead_id,
          orderedAt: o.created_at,
        });
        count++;
      } else if (o.customer_name && existing.name !== o.customer_name) {
        db.prepare(`UPDATE crm_contacts SET name = ?, lead_id = COALESCE(lead_id, ?) WHERE id = ?`).run(
          o.customer_name,
          o.lead_id,
          existing.id
        );
      }
    }

    if (requireLabel) {
      for (const l of labeledLeads) {
        const phone = normalizeIndoPhone(l.phone);
        if (!phone) continue;
        const resolvedName = l.custom_name?.trim() || l.push_name?.trim() || phone;
        const existing = this.findByPhone(phone, accountId);
        if (!existing) {
          this.upsertFromOrder({
            accountId,
            phone,
            name: resolvedName,
            leadId: l.id,
          });
          count++;
        } else if (resolvedName && existing.name !== resolvedName) {
          db.prepare(`UPDATE crm_contacts SET name = ?, lead_id = COALESCE(lead_id, ?) WHERE id = ?`).run(
            resolvedName,
            l.id,
            existing.id
          );
        }
      }
    }

    // Pastikan nama seluruh kontak CRM yang sudah ada ikut tersinkron dengan nama terbaru di leads
    const crmRows = db
      .prepare(`SELECT id, phone, name, lead_id FROM crm_contacts WHERE account_id = ?`)
      .all(accountId) as Array<{ id: number; phone: string; name: string; lead_id: number | null }>;
    for (const c of crmRows) {
      const lead =
        (c.lead_id
          ? (db
              .prepare(`SELECT id, phone, custom_name, push_name FROM leads WHERE id = ?`)
              .get(c.lead_id) as
              | { id: number; phone: string; custom_name: string | null; push_name: string | null }
              | undefined)
          : undefined) ??
        (db
          .prepare(`SELECT id, phone, custom_name, push_name FROM leads WHERE account_id = ? AND phone = ? LIMIT 1`)
          .get(accountId, c.phone) as
          | { id: number; phone: string; custom_name: string | null; push_name: string | null }
          | undefined);
      if (!lead) continue;
      const latestName = lead.custom_name?.trim() || lead.push_name?.trim();
      if (latestName && (c.name !== latestName || c.lead_id !== lead.id)) {
        db.prepare(`UPDATE crm_contacts SET name = ?, lead_id = COALESCE(lead_id, ?) WHERE id = ?`).run(
          latestName,
          lead.id,
          c.id
        );
      }
    }

    return count;
  },

  update(
    id: number,
    patch: { name?: string; crm_enabled?: boolean; crm_step?: number }
  ): CrmContact | undefined {
    const existing = this.findById(id);
    if (!existing) return undefined;
    const nextName = patch.name !== undefined ? patch.name.trim() || existing.phone : existing.name;
    const nextEnabled =
      patch.crm_enabled !== undefined ? (patch.crm_enabled ? 1 : 0) : existing.crm_enabled;
    const nextStep =
      patch.crm_step !== undefined
        ? Math.max(0, Math.floor(Number(patch.crm_step) || 0))
        : existing.crm_step;

    if (patch.crm_step !== undefined) {
      getDb()
        .prepare(
          `UPDATE crm_contacts
           SET name = ?, crm_enabled = ?, crm_step = ?, last_order_at = datetime('now')
           WHERE id = ?`
        )
        .run(nextName, nextEnabled, nextStep, id);
    } else {
      getDb()
        .prepare(`UPDATE crm_contacts SET name = ?, crm_enabled = ? WHERE id = ?`)
        .run(nextName, nextEnabled, id);
    }
    return this.findById(id);
  },

  bulkUpdateStep(ids: number[], crmStep: number): number {
    const cleanIds = ids.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
    if (cleanIds.length === 0) return 0;
    const nextStep = Math.max(0, Math.floor(Number(crmStep) || 0));
    const placeholders = cleanIds.map(() => "?").join(",");
    const res = getDb()
      .prepare(
        `UPDATE crm_contacts
         SET crm_step = ?, last_order_at = datetime('now')
         WHERE id IN (${placeholders})`
      )
      .run(nextStep, ...cleanIds);
    return Number(res.changes ?? 0);
  },

  deleteById(id: number): boolean {
    const res = getDb().prepare(`DELETE FROM crm_contacts WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  },

  listActiveForScheduler(accountId?: number): CrmContact[] {
    if (accountId !== undefined) {
      return getDb()
        .prepare(
          `SELECT * FROM crm_contacts
           WHERE account_id = ? AND crm_enabled = 1
           ORDER BY id ASC`
        )
        .all(accountId) as unknown as CrmContact[];
    }
    return getDb()
      .prepare(
        `SELECT * FROM crm_contacts
         WHERE crm_enabled = 1
         ORDER BY id ASC`
      )
      .all() as unknown as CrmContact[];
  },

  markCrmSent(id: number, nextStep: number): CrmContact | undefined {
    getDb()
      .prepare(
        `UPDATE crm_contacts
         SET crm_step = ?, last_crm_at = datetime('now')
         WHERE id = ?`
      )
      .run(nextStep, id);
    return this.findById(id);
  },

  enrollOnTriggerLabel(lead: Lead, labelName: string): void {
    const accountId = lead.account_id ?? 1;
    const targetLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
    if (!targetLabel) return;
    if (labelName.trim().toLowerCase() !== targetLabel.toLowerCase()) return;

    const existing = this.findByPhone(lead.phone, accountId);
    if (!existing) {
      this.upsertFromOrder({
        accountId,
        phone: lead.phone,
        name: lead.custom_name || lead.push_name || lead.phone,
        leadId: lead.id,
      });
    } else if (existing.crm_step === 0) {
      getDb()
        .prepare(`UPDATE crm_contacts SET last_order_at = datetime('now'), lead_id = COALESCE(lead_id, ?) WHERE id = ?`)
        .run(lead.id, existing.id);
    }
  },

  unenrollOnTriggerLabel(lead: Lead, labelName: string): boolean {
    const accountId = lead.account_id ?? 1;
    const targetLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
    if (!targetLabel) return false;
    if (labelName.trim().toLowerCase() !== targetLabel.toLowerCase()) return false;
    const normalizedPhone = normalizeIndoPhone(lead.phone);
    const res = getDb()
      .prepare(
        `DELETE FROM crm_contacts
         WHERE account_id = ?
           AND source = 'order'
           AND (lead_id = ? OR (? != '' AND phone = ?))`
      )
      .run(accountId, lead.id, normalizedPhone, normalizedPhone);
    return Number(res.changes) > 0;
  },
};

export interface HistorySyncContactInput {
  jid: string;
  phone: string;
  pushName?: string | null;
  customName?: string | null;
  contactSaved?: boolean;
  lastMessageAt?: string | null;
}

export interface HistorySyncMessageInput {
  jid: string;
  phone: string;
  waMessageId: string;
  senderType: SenderType;
  messageType: MessageType;
  content: string;
  createdAt: string;
}

export const historySyncRepo = {
  ingestChunk(
    input: {
      contacts: HistorySyncContactInput[];
      messages: HistorySyncMessageInput[];
    },
    accountId = 1
  ): { contactsSynced: number; messagesInserted: number } {
    const db = getDb();
    let contactsSynced = 0;
    let messagesInserted = 0;

    const findLeadStmt = db.prepare(
      `SELECT id, jid, phone, push_name, custom_name, contact_saved_at, last_message_at
       FROM leads
       WHERE account_id = ? AND (jid = ? OR (? != '' AND phone = ?))
       ORDER BY CASE WHEN jid = ? THEN 0 ELSE 1 END
       LIMIT 1`
    );
    const insertLeadStmt = db.prepare(
      `INSERT INTO leads (account_id, jid, phone, push_name, custom_name, contact_saved_at, status, is_paused, last_message_at)
       VALUES (?, ?, ?, ?, ?, ?, 'HISTORY_CHAT', 1, ?)`
    );
    const updateLeadContactStmt = db.prepare(
      `UPDATE leads
       SET phone = CASE WHEN ? != '' AND (length(phone) < 8 OR length(phone) >= 15 OR phone = '') THEN ? ELSE phone END,
           push_name = COALESCE(?, push_name),
           custom_name = CASE
             WHEN (custom_name IS NULL OR trim(custom_name) = '') AND ? IS NOT NULL AND trim(?) != '' THEN ?
             ELSE custom_name
           END,
           contact_saved_at = CASE
             WHEN ? = 1 AND contact_saved_at IS NULL THEN datetime('now')
             ELSE contact_saved_at
           END,
           last_message_at = CASE
             WHEN ? IS NOT NULL AND (last_message_at IS NULL OR ? > last_message_at) THEN ?
             ELSE last_message_at
           END
       WHERE id = ?`
    );
    const checkMsgStmt = db.prepare(
      `SELECT 1 FROM messages WHERE account_id = ? AND wa_message_id = ? LIMIT 1`
    );
    const insertMsgStmt = db.prepare(
      `INSERT INTO messages (account_id, lead_id, wa_message_id, sender_type, message_type, content, tokens_used, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    );
    const updateLeadLastMsgStmt = db.prepare(
      `UPDATE leads
       SET last_message_at = CASE
         WHEN last_message_at IS NULL OR ? > last_message_at THEN ?
         ELSE last_message_at
       END
       WHERE id = ?`
    );

    db.exec("BEGIN");
    try {
      for (const c of input.contacts) {
        if (!c.jid || !c.phone) continue;
        const existing = findLeadStmt.get(accountId, c.jid, c.phone, c.phone, c.jid) as
          | { id: number }
          | undefined;
        const cleanCustom = c.customName?.trim() || null;
        const cleanPush = c.pushName?.trim() || null;
        const savedFlag = c.contactSaved ? 1 : 0;

        if (!existing) {
          insertLeadStmt.run(
            accountId,
            c.jid,
            c.phone,
            cleanPush,
            cleanCustom,
            savedFlag ? new Date().toISOString().replace("T", " ").slice(0, 19) : null,
            c.lastMessageAt ?? "1970-01-01 00:00:00"
          );
        } else {
          updateLeadContactStmt.run(
            c.phone,
            c.phone,
            cleanPush,
            cleanCustom,
            cleanCustom,
            cleanCustom,
            savedFlag,
            c.lastMessageAt ?? null,
            c.lastMessageAt ?? null,
            c.lastMessageAt ?? null,
            existing.id
          );
        }
        contactsSynced += 1;
      }

      const sortedMessages = [...input.messages].sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt)
      );

      for (const m of sortedMessages) {
        if (!m.jid || !m.phone || !m.waMessageId) continue;
        if (checkMsgStmt.get(accountId, m.waMessageId)) continue;

        let lead = findLeadStmt.get(accountId, m.jid, m.phone, m.phone, m.jid) as
          | { id: number }
          | undefined;

        if (!lead) {
          const info = insertLeadStmt.run(accountId, m.jid, m.phone, null, null, null, m.createdAt);
          lead = { id: Number(info.lastInsertRowid) };
        }

        insertMsgStmt.run(
          accountId,
          lead.id,
          m.waMessageId,
          m.senderType,
          m.messageType,
          m.content,
          m.createdAt
        );
        updateLeadLastMsgStmt.run(m.createdAt, m.createdAt, lead.id);
        messagesInserted += 1;
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    return { contactsSynced, messagesInserted };
  },

  clearContactsAndChats(accountId = 1): { leadsDeleted: number; messagesDeleted: number } {
    const db = getDb();
    db.exec("BEGIN");
    try {
      const msgRes = db.prepare(`DELETE FROM messages WHERE account_id = ?`).run(accountId);
      db.prepare(`DELETE FROM lead_labels WHERE account_id = ?`).run(accountId);
      const leadRes = db.prepare(`DELETE FROM leads WHERE account_id = ?`).run(accountId);
      db.exec("COMMIT");
      return {
        leadsDeleted: Number(leadRes.changes ?? 0),
        messagesDeleted: Number(msgRes.changes ?? 0),
      };
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  },
};

export type MetricsDateRange = "today" | "7d" | "30d" | "all" | "custom";

function buildSentAtCondition(
  dateRange: MetricsDateRange,
  startDate?: string,
  endDate?: string,
  tzOffsetHours = 7
): string {
  const tzMod = formatSqlTzOffset(tzOffsetHours);
  if (dateRange === "today") {
    return `date(sent_at, '${tzMod}') = date('now', '${tzMod}')`;
  }
  if (dateRange === "7d") {
    return `sent_at >= datetime('now', '-7 days')`;
  }
  if (dateRange === "30d") {
    return `sent_at >= datetime('now', '-30 days')`;
  }
  if (dateRange === "custom") {
    const start = sanitizeIsoDate(startDate);
    const end = sanitizeIsoDate(endDate);
    const parts: string[] = [];
    if (start) parts.push(`date(sent_at, '${tzMod}') >= '${start}'`);
    if (end) parts.push(`date(sent_at, '${tzMod}') <= '${end}'`);
    return parts.length > 0 ? parts.join(" AND ") : `1 = 1`;
  }
  return `1 = 1`;
}

export const automationLogRepo = {
  recordSent(input: {
    accountId?: number;
    channel: "followup" | "crm";
    leadId?: number | null;
    crmContactId?: number | null;
    phone: string;
    layer: number;
    mode?: "manual" | "ai";
    messageId?: number | null;
  }): number {
    const db = getDb();
    let accountId = input.accountId;
    if (accountId === undefined && input.leadId) {
      const l = db.prepare(`SELECT account_id FROM leads WHERE id = ?`).get(input.leadId) as
        | { account_id: number }
        | undefined;
      accountId = l?.account_id;
    }
    if (accountId === undefined && input.crmContactId) {
      const c = db.prepare(`SELECT account_id FROM crm_contacts WHERE id = ?`).get(input.crmContactId) as
        | { account_id: number }
        | undefined;
      accountId = c?.account_id;
    }
    const resolvedAccountId = accountId ?? 1;
    const res = db
      .prepare(
        `INSERT INTO automation_logs (account_id, channel, lead_id, crm_contact_id, phone, layer, mode, message_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        resolvedAccountId,
        input.channel,
        input.leadId ?? null,
        input.crmContactId ?? null,
        normalizeIndoPhone(input.phone) || input.phone,
        input.layer,
        input.mode ?? "manual",
        input.messageId ?? null
      );
    return Number(res.lastInsertRowid);
  },

  markRepliedForLead(leadId: number): void {
    const db = getDb();
    const lead = db.prepare(`SELECT account_id, phone FROM leads WHERE id = ?`).get(leadId) as
      | { account_id: number; phone: string }
      | undefined;
    const accountId = lead?.account_id ?? 1;
    const normalizedPhone = lead ? normalizeIndoPhone(lead.phone) : "";
    db.prepare(
      `UPDATE automation_logs
       SET replied_at = datetime('now')
       WHERE account_id = ?
         AND replied_at IS NULL
         AND sent_at >= datetime('now', '-30 days')
         AND (lead_id = ? OR (? != '' AND phone = ?))`
    ).run(accountId, leadId, normalizedPhone, normalizedPhone);
  },

  markConvertedForLead(leadId: number, phone: string, orderId: number, accountId = 1): void {
    const db = getDb();
    const normalizedPhone = normalizeIndoPhone(phone);

    // Atribusi ke pesan Follow-Up terakhir yang belum konversi (14 hari terakhir)
    db.prepare(
      `UPDATE automation_logs
       SET converted_order_id = ?
       WHERE id = (
         SELECT id FROM automation_logs
         WHERE account_id = ?
           AND channel = 'followup'
           AND converted_order_id IS NULL
           AND sent_at >= datetime('now', '-14 days')
           AND (lead_id = ? OR (? != '' AND phone = ?))
         ORDER BY id DESC
         LIMIT 1
       )`
    ).run(orderId, accountId, leadId, normalizedPhone, normalizedPhone);

    // Atribusi ke pesan CRM terakhir yang belum konversi (30 hari terakhir)
    db.prepare(
      `UPDATE automation_logs
       SET converted_order_id = ?
       WHERE id = (
         SELECT id FROM automation_logs
         WHERE account_id = ?
           AND channel = 'crm'
           AND converted_order_id IS NULL
           AND sent_at >= datetime('now', '-30 days')
           AND (lead_id = ? OR (? != '' AND phone = ?))
         ORDER BY id DESC
         LIMIT 1
       )`
    ).run(orderId, accountId, leadId, normalizedPhone, normalizedPhone);
  },

  getCrmMetrics(
    dateRange: MetricsDateRange = "30d",
    accountId = 1,
    startDate?: string,
    endDate?: string
  ) {
    const db = getDb();
    const tzOffset = settingsRepo.getTimezoneOffsetHours(accountId);
    const cond = buildSentAtCondition(dateRange, startDate, endDate, tzOffset);

    let rulesCount = 4;
    try {
      const parsed = JSON.parse(settingsRepo.get("auto_crm_rules", accountId) ?? "[]");
      if (Array.isArray(parsed) && parsed.length > 0) rulesCount = parsed.length;
    } catch {
      // keep default
    }

    const contactStats = db
      .prepare(
        `SELECT
           COUNT(*) as totalContacts,
           SUM(CASE WHEN crm_enabled = 1 AND crm_step < ? THEN 1 ELSE 0 END) as activeContacts,
           SUM(CASE WHEN crm_enabled = 0 THEN 1 ELSE 0 END) as pausedContacts,
           SUM(CASE WHEN crm_step >= ? THEN 1 ELSE 0 END) as completedContacts
         FROM crm_contacts
         WHERE account_id = ?`
      )
      .get(rulesCount, rulesCount, accountId) as {
      totalContacts: number;
      activeContacts: number | null;
      pausedContacts: number | null;
      completedContacts: number | null;
    };

    const summary = db
      .prepare(
        `SELECT
           COUNT(*) as sentCount,
           SUM(CASE WHEN replied_at IS NOT NULL THEN 1 ELSE 0 END) as repliedCount,
           SUM(CASE WHEN converted_order_id IS NOT NULL THEN 1 ELSE 0 END) as convertedCount,
           COUNT(DISTINCT COALESCE(CAST(crm_contact_id AS TEXT), phone)) as customersTargeted,
           COUNT(DISTINCT CASE WHEN replied_at IS NOT NULL THEN COALESCE(CAST(crm_contact_id AS TEXT), phone) END) as customersReplied,
           COUNT(DISTINCT CASE WHEN converted_order_id IS NOT NULL THEN COALESCE(CAST(crm_contact_id AS TEXT), phone) END) as customersConverted,
           AVG(CASE WHEN replied_at IS NOT NULL THEN MAX(0, (julianday(replied_at) - julianday(sent_at)) * 1440.0) END) as avgReplyMinutes
         FROM automation_logs
         WHERE account_id = ? AND channel = 'crm' AND ${cond}`
      )
      .get(accountId) as {
      sentCount: number;
      repliedCount: number | null;
      convertedCount: number | null;
      customersTargeted: number | null;
      customersReplied: number | null;
      customersConverted: number | null;
      avgReplyMinutes: number | null;
    };

    const byLayer = db
      .prepare(
        `SELECT
           layer,
           COUNT(*) as sentCount,
           SUM(CASE WHEN replied_at IS NOT NULL THEN 1 ELSE 0 END) as repliedCount,
           SUM(CASE WHEN converted_order_id IS NOT NULL THEN 1 ELSE 0 END) as convertedCount
         FROM automation_logs
         WHERE account_id = ? AND channel = 'crm' AND ${cond}
         GROUP BY layer
         ORDER BY layer ASC`
      )
      .all(accountId) as Array<{
      layer: number;
      sentCount: number;
      repliedCount: number;
      convertedCount: number;
    }>;

    const recentLogs = db
      .prepare(
        `SELECT
           a.id,
           a.phone,
           a.layer,
           a.sent_at,
           a.replied_at,
           a.converted_order_id,
           COALESCE(NULLIF(trim(c.name), ''), NULLIF(trim(l.custom_name), ''), NULLIF(trim(l.push_name), ''), a.phone) as customer_name
         FROM automation_logs a
         LEFT JOIN crm_contacts c ON c.id = a.crm_contact_id
         LEFT JOIN leads l ON l.id = a.lead_id
         WHERE a.account_id = ? AND a.channel = 'crm' AND ${cond}
         ORDER BY a.id DESC
         LIMIT 20`
      )
      .all(accountId) as Array<{
      id: number;
      phone: string;
      layer: number;
      sent_at: string;
      replied_at: string | null;
      converted_order_id: number | null;
      customer_name: string;
    }>;

    const sentCount = Number(summary.sentCount ?? 0);
    const repliedCount = Number(summary.repliedCount ?? 0);
    const convertedCount = Number(summary.convertedCount ?? 0);
    const customersTargeted = Number(summary.customersTargeted ?? 0);
    const customersReplied = Number(summary.customersReplied ?? 0);
    const customersConverted = Number(summary.customersConverted ?? 0);
    const avgReplyMinutes =
      summary.avgReplyMinutes !== null && summary.avgReplyMinutes !== undefined
        ? Math.round(Number(summary.avgReplyMinutes))
        : null;

    return {
      totalContacts: Number(contactStats.totalContacts ?? 0),
      activeContacts: Number(contactStats.activeContacts ?? 0),
      pausedContacts: Number(contactStats.pausedContacts ?? 0),
      completedContacts: Number(contactStats.completedContacts ?? 0),
      sentCount,
      repliedCount,
      convertedCount,
      replyRate: sentCount > 0 ? Math.round((repliedCount / sentCount) * 100) : 0,
      conversionRate: sentCount > 0 ? Math.round((convertedCount / sentCount) * 100) : 0,
      customersTargeted,
      customersReplied,
      customersConverted,
      customerResponseRate:
        customersTargeted > 0 ? Math.round((customersReplied / customersTargeted) * 100) : 0,
      customerConversionRate:
        customersTargeted > 0 ? Math.round((customersConverted / customersTargeted) * 100) : 0,
      avgReplyMinutes,
      byLayer: byLayer.map((r) => ({
        layer: Number(r.layer),
        sentCount: Number(r.sentCount ?? 0),
        repliedCount: Number(r.repliedCount ?? 0),
        convertedCount: Number(r.convertedCount ?? 0),
      })),
      recentLogs,
    };
  },

  getFollowUpMetrics(
    dateRange: MetricsDateRange = "30d",
    accountId = 1,
    startDate?: string,
    endDate?: string
  ) {
    const db = getDb();
    const tzOffset = settingsRepo.getTimezoneOffsetHours(accountId);
    const cond = buildSentAtCondition(dateRange, startDate, endDate, tzOffset);

    let rulesCount = 3;
    try {
      const parsed = JSON.parse(settingsRepo.get("auto_followup_rules", accountId) ?? "[]");
      if (Array.isArray(parsed) && parsed.length > 0) rulesCount = parsed.length;
    } catch {
      // keep default
    }

    const summary = db
      .prepare(
        `SELECT
           COUNT(*) as sentCount,
           SUM(CASE WHEN replied_at IS NOT NULL THEN 1 ELSE 0 END) as repliedCount,
           SUM(CASE WHEN converted_order_id IS NOT NULL THEN 1 ELSE 0 END) as convertedCount,
           COUNT(DISTINCT COALESCE(CAST(lead_id AS TEXT), phone)) as customersFollowedUp,
           COUNT(DISTINCT CASE WHEN replied_at IS NOT NULL THEN COALESCE(CAST(lead_id AS TEXT), phone) END) as customersReplied,
           COUNT(DISTINCT CASE WHEN converted_order_id IS NOT NULL THEN COALESCE(CAST(lead_id AS TEXT), phone) END) as customersConverted,
           AVG(CASE WHEN replied_at IS NOT NULL THEN MAX(0, (julianday(replied_at) - julianday(sent_at)) * 1440.0) END) as avgReplyMinutes
         FROM automation_logs
         WHERE account_id = ? AND channel = 'followup' AND ${cond}`
      )
      .get(accountId) as {
      sentCount: number;
      repliedCount: number | null;
      convertedCount: number | null;
      customersFollowedUp: number | null;
      customersReplied: number | null;
      customersConverted: number | null;
      avgReplyMinutes: number | null;
    };

    const byModeRows = db
      .prepare(
        `SELECT
           COALESCE(mode, 'manual') as mode,
           COUNT(*) as sentCount,
           SUM(CASE WHEN replied_at IS NOT NULL THEN 1 ELSE 0 END) as repliedCount
         FROM automation_logs
         WHERE account_id = ? AND channel = 'followup' AND ${cond}
         GROUP BY COALESCE(mode, 'manual')`
      )
      .all(accountId) as Array<{
      mode: string;
      sentCount: number;
      repliedCount: number | null;
    }>;

    const byLayer = db
      .prepare(
        `SELECT
           layer,
           COUNT(*) as sentCount,
           SUM(CASE WHEN replied_at IS NOT NULL THEN 1 ELSE 0 END) as repliedCount,
           SUM(CASE WHEN converted_order_id IS NOT NULL THEN 1 ELSE 0 END) as convertedCount
         FROM automation_logs
         WHERE account_id = ? AND channel = 'followup' AND ${cond}
         GROUP BY layer
         ORDER BY layer ASC`
      )
      .all(accountId) as Array<{
      layer: number;
      sentCount: number;
      repliedCount: number;
      convertedCount: number;
    }>;

    const rawQueue = db
      .prepare(
        `SELECT
           l.id,
           l.phone,
           l.avatar_url,
           COALESCE(NULLIF(trim(l.custom_name), ''), NULLIF(trim(l.push_name), ''), l.phone) as customer_name,
           l.status,
           l.is_paused,
           l.followup_step,
           l.last_followup_at,
           l.last_message_at,
           (SELECT sender_type FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) as last_sender,
           (SELECT content FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) as last_message_preview
         FROM leads l
         WHERE l.account_id = ?
           AND l.status IN ('NEW_LEAD', 'ASKING', 'INTERESTED', 'CLOSING')
           AND EXISTS (SELECT 1 FROM messages m WHERE m.lead_id = l.id)
         ORDER BY l.last_message_at DESC
         LIMIT 2000`
      )
      .all(accountId) as Array<{
      id: number;
      phone: string;
      avatar_url: string | null;
      customer_name: string;
      status: LeadStatus;
      is_paused: number;
      followup_step: number;
      last_followup_at: string | null;
      last_message_at: string;
      last_sender: SenderType | null;
      last_message_preview: string | null;
    }>;

    const queue = attachLabelsToLeads(rawQueue);

    const sentCount = Number(summary.sentCount ?? 0);
    const repliedCount = Number(summary.repliedCount ?? 0);
    const convertedCount = Number(summary.convertedCount ?? 0);
    const customersFollowedUp = Number(summary.customersFollowedUp ?? 0);
    const customersReplied = Number(summary.customersReplied ?? 0);
    const customersConverted = Number(summary.customersConverted ?? 0);
    const avgReplyMinutes =
      summary.avgReplyMinutes !== null && summary.avgReplyMinutes !== undefined
        ? Math.round(Number(summary.avgReplyMinutes))
        : null;

    const manualRow = byModeRows.find((r) => r.mode !== "ai");
    const aiRow = byModeRows.find((r) => r.mode === "ai");
    const manualSent = Number(manualRow?.sentCount ?? 0);
    const manualReplied = Number(manualRow?.repliedCount ?? 0);
    const aiSent = Number(aiRow?.sentCount ?? 0);
    const aiReplied = Number(aiRow?.repliedCount ?? 0);

    return {
      eligibleQueueCount: queue.filter((q) => !q.is_paused && q.followup_step < rulesCount).length,
      sentCount,
      repliedCount,
      convertedCount,
      replyRate: sentCount > 0 ? Math.round((repliedCount / sentCount) * 100) : 0,
      conversionRate: sentCount > 0 ? Math.round((convertedCount / sentCount) * 100) : 0,
      customersFollowedUp,
      customersReplied,
      customersConverted,
      customerResponseRate:
        customersFollowedUp > 0 ? Math.round((customersReplied / customersFollowedUp) * 100) : 0,
      customerConversionRate:
        customersFollowedUp > 0 ? Math.round((customersConverted / customersFollowedUp) * 100) : 0,
      avgReplyMinutes,
      byMode: {
        manual: {
          sentCount: manualSent,
          repliedCount: manualReplied,
          responseRate: manualSent > 0 ? Math.round((manualReplied / manualSent) * 100) : 0,
        },
        ai: {
          sentCount: aiSent,
          repliedCount: aiReplied,
          responseRate: aiSent > 0 ? Math.round((aiReplied / aiSent) * 100) : 0,
        },
      },
      byLayer: byLayer.map((r) => ({
        layer: Number(r.layer),
        sentCount: Number(r.sentCount ?? 0),
        repliedCount: Number(r.repliedCount ?? 0),
        convertedCount: Number(r.convertedCount ?? 0),
      })),
      queue,
    };
  },
};
