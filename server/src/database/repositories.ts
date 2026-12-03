import { getDb } from "./db.js";

export type LeadStatus =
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
           (SELECT m.sender_type FROM messages m WHERE m.lead_id = l.id ORDER BY m.id DESC LIMIT 1) AS last_sender,
           (SELECT m.content FROM messages m WHERE m.lead_id = l.id ORDER BY m.id DESC LIMIT 1) AS last_message_preview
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
           (SELECT m.sender_type FROM messages m WHERE m.lead_id = l.id ORDER BY m.id DESC LIMIT 1) AS last_sender,
           (SELECT m.content FROM messages m WHERE m.lead_id = l.id ORDER BY m.id DESC LIMIT 1) AS last_message_preview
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
           COUNT(*) as totalLeads,
           SUM(CASE WHEN created_at >= datetime('now', 'start of day') THEN 1 ELSE 0 END) as leadsToday,
           SUM(CASE WHEN status = 'NEED_HUMAN' THEN 1 ELSE 0 END) as needHumanCount,
           SUM(CASE WHEN is_paused = 1 THEN 1 ELSE 0 END) as pausedCount,
           SUM(CASE WHEN ad_title IS NOT NULL OR ad_source IS NOT NULL THEN 1 ELSE 0 END) as fbLeadsTotal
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

    db.prepare(`UPDATE leads SET last_message_at = datetime('now') WHERE id = ?`).run(
      input.leadId
    );

    return db
      .prepare(`SELECT * FROM messages WHERE id = ?`)
      .get(Number(result.lastInsertRowid)) as unknown as Message;
  },

  listByLeadId(leadId: number, limit = 100): Message[] {
    return getDb()
      .prepare(`SELECT * FROM messages WHERE lead_id = ? ORDER BY id ASC LIMIT ?`)
      .all(leadId, limit) as unknown as Message[];
  },

  getRecentForContext(leadId: number, limit = 14): Message[] {
    const rows = getDb()
      .prepare(`SELECT * FROM messages WHERE lead_id = ? ORDER BY id DESC LIMIT ?`)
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

    return db
      .prepare(`SELECT * FROM orders WHERE id = ?`)
      .get(Number(result.lastInsertRowid)) as unknown as Order;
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
