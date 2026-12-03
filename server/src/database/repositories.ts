import { getDb } from "./db.js";

export type LeadStatus =
  | "HISTORY_CHAT"
  | "NEW_LEAD"
  | "ASKING"
  | "INTERESTED"
  | "CLOSING"
  | "ORDERED"
  | "NEED_HUMAN";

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
  jid: string;
  phone: string;
  push_name: string | null;
  custom_name: string | null;
  avatar_url: string | null;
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
  id: string;
  name: string;
  color: number;
  deleted: number;
  updated_at: string;
}

export interface CrmContact {
  id: number;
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
}

export interface LeadQueryOptions {
  search?: string;
  status?: string;
  pausedOnly?: boolean;
  fbOnly?: boolean;
  dateRange?: "today" | "7d" | "all";
  page?: number;
  limit?: number;
}

export interface OrderQueryOptions {
  search?: string;
  status?: string;
  dateRange?: "today" | "7d" | "all";
  page?: number;
  limit?: number;
}

export interface DashboardStats {
  totalLeads: number;
  leadsToday: number;
  needHumanCount: number;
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
}

function buildDateClause(column: string, dateRange?: string): string {
  if (dateRange === "today") {
    return `${column} >= datetime('now', 'start of day')`;
  }
  if (dateRange === "7d") {
    return `${column} >= datetime('now', '-7 days')`;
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

export const leadRepo = {
  findByJid(jid: string): Lead | undefined {
    const row = getDb().prepare(`SELECT * FROM leads WHERE jid = ?`).get(jid);
    return row as Lead | undefined;
  },

  findByPhone(phone: string): Lead | undefined {
    const clean = phone.replace(/\D/g, "");
    if (!clean) return undefined;
    const row = getDb()
      .prepare(`SELECT * FROM leads WHERE phone = ? ORDER BY id DESC LIMIT 1`)
      .get(clean);
    return row as Lead | undefined;
  },

  findById(id: number): Lead | undefined {
    const row = getDb().prepare(`SELECT * FROM leads WHERE id = ?`).get(id);
    return row as Lead | undefined;
  },

  upsertFromIncoming(input: {
    jid: string;
    phone: string;
    pushName?: string | null;
    adSource?: string | null;
    adTitle?: string | null;
  }): Lead {
    const db = getDb();
    const existing = this.findByJid(input.jid);

    if (!existing) {
      db.prepare(
        `INSERT INTO leads (jid, phone, push_name, ad_source, ad_title, status, last_message_at)
         VALUES (?, ?, ?, ?, ?, 'NEW_LEAD', datetime('now'))`
      ).run(
        input.jid,
        input.phone,
        input.pushName ?? null,
        input.adSource ?? null,
        input.adTitle ?? null
      );
      return this.findByJid(input.jid)!;
    }

    db.prepare(
      `UPDATE leads
       SET phone = CASE
             WHEN ? != '' AND (length(?) <= 14 OR phone = '') THEN ?
             ELSE phone
           END,
           push_name = COALESCE(?, push_name),
           ad_source = COALESCE(?, ad_source),
           ad_title = COALESCE(?, ad_title),
           last_message_at = datetime('now')
       WHERE id = ?`
    ).run(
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

  listAll(limit = 100): LeadWithMeta[] {
    const rows = getDb()
      .prepare(
        `SELECT l.*,
           (SELECT m.sender_type FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_sender,
           (SELECT m.content FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_preview
         FROM leads l
         ORDER BY l.last_message_at DESC, l.id DESC
         LIMIT ?`
      )
      .all(limit) as unknown as LeadWithMeta[];
    return attachLabelsToLeads(rows);
  },

  query(opts: LeadQueryOptions = {}): {
    leads: LeadWithMeta[];
    total: number;
    page: number;
    totalPages: number;
  } {
    const db = getDb();
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (opts.search?.trim()) {
      const q = `%${opts.search.trim()}%`;
      conditions.push(`(l.custom_name LIKE ? OR l.push_name LIKE ? OR l.phone LIKE ? OR l.ad_title LIKE ?)`);
      params.push(q, q, q, q);
    }
    if (opts.status && opts.status !== "ALL") {
      conditions.push(`l.status = ?`);
      params.push(opts.status);
    }
    if (opts.pausedOnly) {
      conditions.push(`l.is_paused = 1`);
    }
    if (opts.fbOnly) {
      conditions.push(`(l.ad_title IS NOT NULL OR l.ad_source IS NOT NULL)`);
    }
    const dateSql = buildDateClause("l.created_at", opts.dateRange);
    if (dateSql) conditions.push(dateSql);

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM leads l ${where}`)
      .get(...params) as { cnt: number };
    const total = countRow.cnt;

    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(totalPages, Math.max(1, opts.page ?? 1));
    const offset = (page - 1) * limit;

    const leads = db
      .prepare(
        `SELECT l.*,
           (SELECT m.sender_type FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_sender,
           (SELECT m.content FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_preview
         FROM leads l
         ${where}
         ORDER BY l.last_message_at DESC, l.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as unknown as LeadWithMeta[];

    return { leads: attachLabelsToLeads(leads), total, page, totalPages };
  },

  exportCsv(opts: LeadQueryOptions = {}): string {
    const { leads } = this.query({ ...opts, page: 1, limit: 5000 });
    const header = [
      "ID",
      "Nama WA",
      "No. HP",
      "Sumber Iklan",
      "Campaign FB",
      "Status Funnel",
      "Mode Paused",
      "Interaksi Terakhir",
      "Dibuat",
    ];
    const rows = leads.map((l) =>
      [
        l.id,
        l.custom_name ?? l.push_name ?? "",
        l.phone,
        l.ad_source ?? "Organik",
        l.ad_title ?? "",
        l.status,
        l.is_paused ? "Paused" : "AI Aktif",
        l.last_message_at,
        l.created_at,
      ]
        .map(escapeCsvCell)
        .join(",")
    );
    return "\uFEFF" + [header.join(","), ...rows].join("\r\n");
  },

  getStats(): DashboardStats {
    const db = getDb();
    const leadAgg = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status != 'HISTORY_CHAT' THEN 1 ELSE 0 END) as totalLeads,
           SUM(CASE WHEN status != 'HISTORY_CHAT' AND created_at >= datetime('now', 'start of day') THEN 1 ELSE 0 END) as leadsToday,
           SUM(CASE WHEN status = 'NEED_HUMAN' THEN 1 ELSE 0 END) as needHumanCount,
           SUM(CASE WHEN is_paused = 1 THEN 1 ELSE 0 END) as pausedCount,
           SUM(CASE WHEN status != 'HISTORY_CHAT' AND (ad_title IS NOT NULL OR ad_source IS NOT NULL) THEN 1 ELSE 0 END) as fbLeadsTotal
         FROM leads`
      )
      .get() as Record<string, number | null>;

    const orderAgg = db
      .prepare(
        `SELECT
           COUNT(*) as totalOrders,
           SUM(CASE WHEN created_at >= datetime('now', 'start of day') THEN 1 ELSE 0 END) as ordersToday,
           SUM(CASE WHEN status = 'CONFIRMED' THEN 1 ELSE 0 END) as confirmedOrders
         FROM orders`
      )
      .get() as Record<string, number | null>;

    const campaigns = db
      .prepare(
        `SELECT
           COALESCE(ad_title, ad_source, 'Organik / Langsung') as ad_title,
           COUNT(*) as lead_count,
           SUM(CASE WHEN status = 'ORDERED' THEN 1 ELSE 0 END) as ordered_count
         FROM leads
         WHERE status != 'HISTORY_CHAT'
         GROUP BY COALESCE(ad_title, ad_source, 'Organik / Langsung')
         ORDER BY lead_count DESC
         LIMIT 6`
      )
      .all() as unknown as DashboardStats["campaigns"];

    return {
      totalLeads: Number(leadAgg.totalLeads ?? 0),
      leadsToday: Number(leadAgg.leadsToday ?? 0),
      needHumanCount: Number(leadAgg.needHumanCount ?? 0),
      pausedCount: Number(leadAgg.pausedCount ?? 0),
      fbLeadsTotal: Number(leadAgg.fbLeadsTotal ?? 0),
      totalOrders: Number(orderAgg.totalOrders ?? 0),
      ordersToday: Number(orderAgg.ordersToday ?? 0),
      confirmedOrders: Number(orderAgg.confirmedOrders ?? 0),
      campaigns,
    };
  },

  updateStatus(id: number, status: LeadStatus): void {
    getDb().prepare(`UPDATE leads SET status = ? WHERE id = ?`).run(status, id);
  },

  updateCustomName(id: number, name: string | null): Lead | undefined {
    const clean = name?.trim() || null;
    getDb().prepare(`UPDATE leads SET custom_name = ? WHERE id = ?`).run(clean, id);
    return this.findById(id);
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
    const result = getDb().prepare(`DELETE FROM leads WHERE id = ?`).run(id);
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

  listFollowUpCandidates(): Lead[] {
    return getDb()
      .prepare(
        `SELECT l.*
         FROM leads l
         WHERE l.is_paused = 0
           AND l.status NOT IN ('ORDERED', 'NEED_HUMAN')
           AND l.last_message_at >= datetime('now', '-48 hours')
           AND (
             SELECT m.sender_type
             FROM messages m
             WHERE m.lead_id = l.id
             ORDER BY m.id DESC
             LIMIT 1
           ) = 'bot'`
      )
      .all() as unknown as Lead[];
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
};

export const messageRepo = {
  create(input: {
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
    const result = db
      .prepare(
        `INSERT INTO messages (lead_id, wa_message_id, sender_type, message_type, content, media_url, media_mime, media_name, tokens_used)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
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

  hasBotMessageId(waMessageId: string): boolean {
    const row = getDb()
      .prepare(
        `SELECT id FROM messages WHERE wa_message_id = ? AND sender_type = 'bot' LIMIT 1`
      )
      .get(waMessageId);
    return Boolean(row);
  },

  findByWaMessageId(waMessageId: string): Message | undefined {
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
    leadId: number;
    customerName: string;
    phone: string;
    address: string;
    itemsSummary: string;
    notes?: string;
  }): Order {
    const db = getDb();
    const result = db
      .prepare(
        `INSERT INTO orders (lead_id, customer_name, phone, address, items_summary, notes)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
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

    crmRepo.upsertFromOrder({
      phone: input.phone,
      name: input.customerName,
      leadId: input.leadId,
      orderedAt: created.created_at,
    });

    return created;
  },

  listAll(limit = 100): Order[] {
    return getDb()
      .prepare(`SELECT * FROM orders ORDER BY id DESC LIMIT ?`)
      .all(limit) as unknown as Order[];
  },

  query(opts: OrderQueryOptions = {}): {
    orders: Order[];
    total: number;
    page: number;
    totalPages: number;
  } {
    const db = getDb();
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (opts.search?.trim()) {
      const q = `%${opts.search.trim()}%`;
      conditions.push(`(customer_name LIKE ? OR phone LIKE ? OR items_summary LIKE ? OR address LIKE ?)`);
      params.push(q, q, q, q);
    }
    if (opts.status && opts.status !== "ALL") {
      conditions.push(`status = ?`);
      params.push(opts.status);
    }
    const dateSql = buildDateClause("created_at", opts.dateRange);
    if (dateSql) conditions.push(dateSql);

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM orders ${where}`)
      .get(...params) as { cnt: number };
    const total = countRow.cnt;

    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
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
        o.phone,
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
  getAll(): Record<string, string> {
    const rows = getDb()
      .prepare(`SELECT key, value FROM bot_settings`)
      .all() as unknown as Array<{ key: string; value: string }>;

    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  },

  get(key: string): string | undefined {
    const row = getDb()
      .prepare(`SELECT value FROM bot_settings WHERE key = ?`)
      .get(key) as { value: string } | undefined;
    return row?.value;
  },

  getAutoPauseMinutes(): number | undefined {
    if (this.get("auto_pause_enabled") === "false") return undefined;
    const mins = Number(this.get("auto_pause_minutes") ?? 60);
    return Number.isFinite(mins) && mins > 0 ? mins : 60;
  },

  set(key: string, value: string): void {
    getDb()
      .prepare(
        `INSERT INTO bot_settings (key, value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
      )
      .run(key, value);
  },
};

export const labelRepo = {
  listActive(): WaLabel[] {
    return getDb()
      .prepare(`SELECT * FROM wa_labels WHERE deleted = 0 ORDER BY name COLLATE NOCASE ASC`)
      .all() as unknown as WaLabel[];
  },

  findById(id: string): WaLabel | undefined {
    return getDb()
      .prepare(`SELECT * FROM wa_labels WHERE id = ?`)
      .get(id) as WaLabel | undefined;
  },

  findByName(name: string): WaLabel | undefined {
    return getDb()
      .prepare(`SELECT * FROM wa_labels WHERE deleted = 0 AND LOWER(name) = LOWER(?) LIMIT 1`)
      .get(name.trim()) as WaLabel | undefined;
  },

  upsert(input: { id: string; name: string; color: number; deleted?: boolean }): WaLabel {
    getDb()
      .prepare(
        `INSERT INTO wa_labels (id, name, color, deleted, updated_at)
         VALUES (?, ?, ?, ?, datetime('now'))
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           color = excluded.color,
           deleted = excluded.deleted,
           updated_at = datetime('now')`
      )
      .run(input.id, input.name, input.color ?? 0, input.deleted ? 1 : 0);
    return this.findById(input.id)!;
  },

  getForLead(leadId: number): WaLabel[] {
    return getDb()
      .prepare(
        `SELECT w.* FROM wa_labels w
         INNER JOIN lead_labels ll ON ll.label_id = w.id
         WHERE ll.lead_id = ? AND w.deleted = 0
         ORDER BY w.name COLLATE NOCASE ASC`
      )
      .all(leadId) as unknown as WaLabel[];
  },

  attachToLead(leadId: number, labelId: string): void {
    getDb()
      .prepare(`INSERT OR IGNORE INTO lead_labels (lead_id, label_id) VALUES (?, ?)`)
      .run(leadId, labelId);
  },

  detachFromLead(leadId: number, labelId: string): void {
    getDb()
      .prepare(`DELETE FROM lead_labels WHERE lead_id = ? AND label_id = ?`)
      .run(leadId, labelId);
  },
};

function attachLabelsToLeads(leads: LeadWithMeta[]): LeadWithMeta[] {
  if (leads.length === 0) return leads;
  const ids = leads.map((l) => l.id);
  const placeholders = ids.map(() => "?").join(",");
  const rows = getDb()
    .prepare(
      `SELECT ll.lead_id, w.* FROM lead_labels ll
       INNER JOIN wa_labels w ON w.id = ll.label_id
       WHERE ll.lead_id IN (${placeholders}) AND w.deleted = 0
       ORDER BY w.name COLLATE NOCASE ASC`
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

export const crmRepo = {
  list(opts: { search?: string; filter?: "all" | "active" | "paused" } = {}): CrmContact[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (opts.filter === "active") conditions.push("crm_enabled = 1");
    if (opts.filter === "paused") conditions.push("crm_enabled = 0");
    if (opts.search?.trim()) {
      const q = `%${opts.search.trim()}%`;
      conditions.push("(name LIKE ? OR phone LIKE ?)");
      params.push(q, q);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    return getDb()
      .prepare(`SELECT * FROM crm_contacts ${where} ORDER BY last_order_at DESC, id DESC LIMIT 500`)
      .all(...params) as unknown as CrmContact[];
  },

  findById(id: number): CrmContact | undefined {
    return getDb()
      .prepare(`SELECT * FROM crm_contacts WHERE id = ?`)
      .get(id) as CrmContact | undefined;
  },

  findByPhone(phone: string): CrmContact | undefined {
    const clean = normalizeIndoPhone(phone);
    if (!clean) return undefined;
    return getDb()
      .prepare(`SELECT * FROM crm_contacts WHERE phone = ?`)
      .get(clean) as CrmContact | undefined;
  },

  upsertFromOrder(input: {
    phone: string;
    name: string;
    leadId?: number | null;
    orderedAt?: string;
  }): CrmContact | undefined {
    const phone = normalizeIndoPhone(input.phone);
    if (!phone) return undefined;
    const db = getDb();
    const cleanName = input.name.trim() || phone;
    const ts = input.orderedAt ?? new Date().toISOString().slice(0, 19).replace("T", " ");

    db.prepare(
      `INSERT INTO crm_contacts (phone, name, source, lead_id, last_order_at, crm_step, last_crm_at)
       VALUES (?, ?, 'order', ?, ?, 0, NULL)
       ON CONFLICT(phone) DO UPDATE SET
         name = CASE WHEN excluded.name != '' THEN excluded.name ELSE crm_contacts.name END,
         source = 'order',
         lead_id = COALESCE(excluded.lead_id, crm_contacts.lead_id),
         last_order_at = excluded.last_order_at,
         crm_step = 0,
         last_crm_at = NULL`
    ).run(phone, cleanName, input.leadId ?? null, ts);

    return this.findByPhone(phone);
  },

  upsertBulk(
    items: Array<{ phone: string; name?: string }>,
    source: "import" | "manual" = "import"
  ): { added: number; updated: number } {
    const db = getDb();
    let added = 0;
    let updated = 0;

    for (const item of items) {
      const phone = normalizeIndoPhone(item.phone);
      if (phone.length < 9) continue;
      const existing = this.findByPhone(phone);
      const cleanName = item.name?.trim() || existing?.name || phone;

      if (!existing) {
        const linkedLead = leadRepo.findByPhone(phone);
        db.prepare(
          `INSERT INTO crm_contacts (phone, name, source, lead_id, last_order_at)
           VALUES (?, ?, ?, ?, datetime('now'))`
        ).run(phone, cleanName, source, linkedLead?.id ?? null);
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

  syncFromExistingOrders(): number {
    const orders = getDb()
      .prepare(
        `SELECT o.phone, o.customer_name, o.lead_id, o.created_at
         FROM orders o
         WHERE o.status != 'CANCELLED'
         ORDER BY o.id ASC`
      )
      .all() as Array<{
      phone: string;
      customer_name: string;
      lead_id: number;
      created_at: string;
    }>;

    let count = 0;
    for (const o of orders) {
      const phone = normalizeIndoPhone(o.phone);
      if (!phone) continue;
      const existing = this.findByPhone(phone);
      if (!existing) {
        this.upsertFromOrder({
          phone,
          name: o.customer_name,
          leadId: o.lead_id,
          orderedAt: o.created_at,
        });
        count++;
      }
    }
    return count;
  },

  update(id: number, patch: { name?: string; crm_enabled?: boolean }): CrmContact | undefined {
    const existing = this.findById(id);
    if (!existing) return undefined;
    const nextName = patch.name !== undefined ? patch.name.trim() || existing.phone : existing.name;
    const nextEnabled =
      patch.crm_enabled !== undefined ? (patch.crm_enabled ? 1 : 0) : existing.crm_enabled;
    getDb()
      .prepare(`UPDATE crm_contacts SET name = ?, crm_enabled = ? WHERE id = ?`)
      .run(nextName, nextEnabled, id);
    return this.findById(id);
  },

  deleteById(id: number): boolean {
    const res = getDb().prepare(`DELETE FROM crm_contacts WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  },

  listActiveForScheduler(): CrmContact[] {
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
    const targetLabel = settingsRepo.get("auto_crm_require_label")?.trim();
    if (!targetLabel) return;
    if (labelName.trim().toLowerCase() !== targetLabel.toLowerCase()) return;

    const existing = this.findByPhone(lead.phone);
    if (!existing) {
      this.upsertFromOrder({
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
  ingestChunk(input: {
    contacts: HistorySyncContactInput[];
    messages: HistorySyncMessageInput[];
  }): { contactsSynced: number; messagesInserted: number } {
    const db = getDb();
    let contactsSynced = 0;
    let messagesInserted = 0;

    const findLeadStmt = db.prepare(
      `SELECT id, jid, phone, push_name, custom_name, contact_saved_at, last_message_at
       FROM leads
       WHERE jid = ? OR (? != '' AND phone = ?)
       ORDER BY CASE WHEN jid = ? THEN 0 ELSE 1 END
       LIMIT 1`
    );
    const insertLeadStmt = db.prepare(
      `INSERT INTO leads (jid, phone, push_name, custom_name, contact_saved_at, status, is_paused, last_message_at)
       VALUES (?, ?, ?, ?, ?, 'HISTORY_CHAT', 1, ?)`
    );
    const updateLeadContactStmt = db.prepare(
      `UPDATE leads
       SET phone = CASE WHEN ? != '' AND (length(phone) < 8 OR phone = '') THEN ? ELSE phone END,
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
      `SELECT 1 FROM messages WHERE wa_message_id = ? LIMIT 1`
    );
    const insertMsgStmt = db.prepare(
      `INSERT INTO messages (lead_id, wa_message_id, sender_type, message_type, content, tokens_used, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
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
        const existing = findLeadStmt.get(c.jid, c.phone, c.phone, c.jid) as
          | { id: number }
          | undefined;
        const cleanCustom = c.customName?.trim() || null;
        const cleanPush = c.pushName?.trim() || null;
        const savedFlag = c.contactSaved ? 1 : 0;

        if (!existing) {
          insertLeadStmt.run(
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
        if (checkMsgStmt.get(m.waMessageId)) continue;

        let lead = findLeadStmt.get(m.jid, m.phone, m.phone, m.jid) as
          | { id: number }
          | undefined;

        if (!lead) {
          const info = insertLeadStmt.run(m.jid, m.phone, null, null, null, m.createdAt);
          lead = { id: Number(info.lastInsertRowid) };
        }

        insertMsgStmt.run(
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

  clearContactsAndChats(): { leadsDeleted: number; messagesDeleted: number } {
    const db = getDb();
    db.exec("BEGIN");
    try {
      const msgRes = db.prepare(`DELETE FROM messages`).run();
      db.prepare(`DELETE FROM lead_labels`).run();
      const leadRes = db.prepare(`DELETE FROM leads`).run();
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
