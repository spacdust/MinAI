import { env } from "../../config/env.js";
import { getDb } from "../db.js";
import { crmRepo } from "./crmRepo.js";
import { leadExportHelpers } from "./leadExport.js";
import { settingsRepo } from "./settingsRepo.js";
import { attachLabelsToLeads, buildDateClause, escapeCsvCell, formatCsvPhone, formatSqlTzOffset, normalizeIndoPhone, syncCrmNameFromLead } from "./shared.js";
import type { DashboardStats, EnrichedExportLead, Lead, LeadQueryOptions, LeadStatus, LeadWithMeta, MetricsDateRange, Order } from "./types.js";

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
    status?: LeadStatus;
    markUnread?: boolean;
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
        `INSERT INTO leads (account_id, jid, phone, push_name, ad_source, ad_title, status, is_unread, last_message_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
      ).run(
        accountId,
        input.jid,
        input.phone,
        input.pushName ?? null,
        input.adSource ?? null,
        input.adTitle ?? null,
        input.status ?? "NEW_LEAD",
        input.markUnread ? 1 : 0
      );
      return this.findByJid(input.jid, accountId)!;
    }

    const upgradeJid =
      input.jid.endsWith("@s.whatsapp.net") && existing.jid.endsWith("@lid")
        ? input.jid
        : existing.jid;

    const msgCountRow =
      existing.status === "HISTORY_CHAT"
        ? (db.prepare(`SELECT COUNT(*) as cnt FROM messages WHERE lead_id = ?`).get(existing.id) as
            | { cnt: number }
            | undefined)
        : undefined;
    const shouldPromoteHistoryToNewLead =
      existing.status === "HISTORY_CHAT" &&
      (Number(msgCountRow?.cnt ?? 0) === 0 || Boolean(input.adSource || input.adTitle));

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
           status = CASE WHEN ? = 1 THEN 'NEW_LEAD' ELSE status END,
           is_paused = CASE WHEN ? = 1 THEN 0 ELSE is_paused END,
           paused_until = CASE WHEN ? = 1 THEN NULL ELSE paused_until END,
           is_unread = CASE WHEN ? = 1 THEN 1 WHEN ? = 0 THEN 0 ELSE is_unread END,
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
      shouldPromoteHistoryToNewLead ? 1 : 0,
      shouldPromoteHistoryToNewLead ? 1 : 0,
      shouldPromoteHistoryToNewLead ? 1 : 0,
      input.markUnread === true ? 1 : input.markUnread === false ? 0 : -1,
      input.markUnread === true ? 1 : input.markUnread === false ? 0 : -1,
      existing.id
    );

  return this.findById(existing.id)!;
  },

  listAll(limit = 100, accountId = 1): LeadWithMeta[] {
    const rows = getDb()
      .prepare(
        `WITH paged AS (
           SELECT l.*,
             (SELECT m.id FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_msg_id
           FROM leads l
           WHERE l.account_id = ?
           ORDER BY l.is_pinned DESC, l.last_message_at DESC, l.id DESC
           LIMIT ?
         )
         SELECT p.*,
           m.sender_type AS last_sender,
           m.content AS last_message_preview
         FROM paged p
         LEFT JOIN messages m ON m.id = p.last_msg_id`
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
      const rawSearch = opts.search.trim();
      const tokens = rawSearch
        .split(/[^\p{L}\p{N}_]+/u)
        .filter((t) => t.length >= 2);
      const isPhoneOrEmailQuery = /^\+?[\d\s\-()]+$/.test(rawSearch) || rawSearch.includes("@");

      if (tokens.length > 0 && !isPhoneOrEmailQuery) {
        const ftsMatch = tokens.map((t) => `"${t}"*`).join(" AND ");
        conditions.push(`l.id IN (SELECT rowid FROM leads_fts WHERE leads_fts MATCH ?)`);
        params.push(ftsMatch);
      } else {
        const q = `%${rawSearch}%`;
        conditions.push(
          `(l.custom_name LIKE ? OR l.push_name LIKE ? OR l.phone LIKE ? OR l.ad_title LIKE ? OR l.address LIKE ? OR l.city LIKE ? OR l.notes LIKE ?)`
        );
        params.push(q, q, q, q, q, q, q);
      }
    }
    if (opts.status && opts.status !== "ALL") {
      conditions.push(`l.status = ?`);
      params.push(opts.status);
    }
    if (opts.labelId === "NONE") {
      conditions.push(
        `NOT EXISTS (
          SELECT 1 FROM lead_labels ll
          JOIN wa_labels wl ON wl.account_id = ll.account_id AND wl.id = ll.label_id AND wl.deleted = 0
          WHERE ll.account_id = l.account_id AND ll.lead_id = l.id
        )`
      );
    } else if (opts.labelId && opts.labelId !== "ALL") {
      const labelIds = opts.labelId
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      if (labelIds.length === 1) {
        conditions.push(
          `EXISTS (SELECT 1 FROM lead_labels ll WHERE ll.account_id = l.account_id AND ll.lead_id = l.id AND ll.label_id = ?)`
        );
        params.push(labelIds[0]);
      } else if (labelIds.length > 1) {
        const ph = labelIds.map(() => "?").join(", ");
        conditions.push(
          `EXISTS (SELECT 1 FROM lead_labels ll WHERE ll.account_id = l.account_id AND ll.lead_id = l.id AND ll.label_id IN (${ph}))`
        );
        params.push(...labelIds);
      }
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
    if (opts.excludeGroups) {
      conditions.push(`l.jid NOT LIKE '%@g.us'`);
    }
    const tzOffset = settingsRepo.getTimezoneOffsetHours(accountId);
    const dateSql = buildDateClause("l.created_at", opts.dateRange, opts.startDate, opts.endDate, tzOffset);
    if (dateSql) conditions.push(dateSql);

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM leads l ${where}`)
      .get(...params) as { cnt: number };
    const total = countRow.cnt;

    const maxLimit = opts.forExport ? 50000 : 2000;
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

    const leads =
      opts.sortBy === "most_orders"
        ? (db
            .prepare(
              `WITH paged AS (
                 SELECT l.*,
                   (SELECT COUNT(*) FROM orders o WHERE o.lead_id = l.id) AS order_count,
                   (SELECT m.id FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_msg_id
                 FROM leads l
                 ${where}
                 ${orderClause}
                 LIMIT ? OFFSET ?
               )
               SELECT p.*,
                 m.sender_type AS last_sender,
                 m.content AS last_message_preview
               FROM paged p
               LEFT JOIN messages m ON m.id = p.last_msg_id`
            )
            .all(...params, limit, offset) as unknown as LeadWithMeta[])
        : (db
            .prepare(
              `WITH paged AS (
                 SELECT l.*,
                   (SELECT m.id FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_msg_id
                 FROM leads l
                 ${where}
                 ${orderClause}
                 LIMIT ? OFFSET ?
               )
               SELECT p.*,
                 m.sender_type AS last_sender,
                 m.content AS last_message_preview,
                 (SELECT COUNT(*) FROM orders o WHERE o.lead_id = p.id) AS order_count
               FROM paged p
               LEFT JOIN messages m ON m.id = p.last_msg_id`
            )
            .all(...params, limit, offset) as unknown as LeadWithMeta[]);

    const withLabels = attachLabelsToLeads(leads);
    if (opts.compact) {
      for (const l of withLabels) {
        l.address = null;
        l.notes = null;
        l.shareloc_url = null;
        if (l.last_message_preview && l.last_message_preview.length > 140) {
          l.last_message_preview = `${l.last_message_preview.slice(0, 140)}…`;
        }
      }
    }
    return { leads: withLabels, total, page, totalPages };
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
    return leadExportHelpers.streamCsv(opts, writeChunk);
  },
  exportCsv(opts: LeadQueryOptions = {}): string {
    return leadExportHelpers.exportCsv(opts);
  },
  streamChatHistoryCsv(opts: LeadQueryOptions, writeChunk: (chunk: string) => void): void {
    return leadExportHelpers.streamChatHistoryCsv(opts, writeChunk);
  },
  exportChatHistoryCsv(opts: LeadQueryOptions = {}): string {
    return leadExportHelpers.exportChatHistoryCsv(opts);
  },
  streamFullJson(opts: LeadQueryOptions, writeChunk: (chunk: string) => void): void {
    return leadExportHelpers.streamFullJson(opts, writeChunk);
  },
  exportFullJson(opts: LeadQueryOptions = {}) {
    return leadExportHelpers.exportFullJson(opts);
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

  getStats(
    accountId = 1,
    dateRange: MetricsDateRange = "all",
    startDate?: string,
    endDate?: string
  ): DashboardStats {
    const db = getDb();
    const tzOffset = settingsRepo.getTimezoneOffsetHours(accountId);
    const sqlTz = formatSqlTzOffset(tzOffset);
    const leadDateSql = buildDateClause("created_at", dateRange, startDate, endDate, tzOffset);
    const orderDateSql = buildDateClause("created_at", dateRange, startDate, endDate, tzOffset);
    const leadDateAnd = leadDateSql ? `AND ${leadDateSql}` : "";
    const orderDateAnd = orderDateSql ? `AND ${orderDateSql}` : "";

    const leadAgg = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status NOT IN ('HISTORY_CHAT', 'WHITELIST') THEN 1 ELSE 0 END) as totalLeads,
           SUM(CASE WHEN status IN ('ASKING', 'INTERESTED', 'CLOSING', 'ORDERED') THEN 1 ELSE 0 END) as prospectsCount,
           SUM(CASE WHEN status NOT IN ('HISTORY_CHAT', 'WHITELIST') AND (ad_title IS NOT NULL OR ad_source IS NOT NULL) THEN 1 ELSE 0 END) as fbLeadsTotal
         FROM leads
         WHERE account_id = ? AND jid NOT LIKE '%@g.us' ${leadDateAnd}`
      )
      .get(accountId) as Record<string, number | null>;

    const liveAgg = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status NOT IN ('HISTORY_CHAT', 'WHITELIST') AND date(created_at, ?) = date('now', ?) THEN 1 ELSE 0 END) as leadsToday,
           SUM(CASE WHEN status = 'NEED_HUMAN' THEN 1 ELSE 0 END) as needHumanCount,
           SUM(CASE WHEN status = 'CRM_NEED_HUMAN' THEN 1 ELSE 0 END) as crmNeedHumanCount,
           SUM(CASE WHEN is_paused = 1 AND status NOT IN ('HISTORY_CHAT', 'WHITELIST') THEN 1 ELSE 0 END) as pausedCount,
           SUM(CASE WHEN is_unread = 1 AND status NOT IN ('HISTORY_CHAT', 'WHITELIST') THEN 1 ELSE 0 END) as unreadCount,
           SUM(CASE WHEN status = 'SCHEDULED' THEN 1 ELSE 0 END) as scheduledCount
         FROM leads
         WHERE account_id = ? AND jid NOT LIKE '%@g.us'`
      )
      .get(sqlTz, sqlTz, accountId) as Record<string, number | null>;

    const orderAgg = db
      .prepare(
        `SELECT
           COUNT(*) as totalOrders,
           SUM(CASE WHEN status = 'CONFIRMED' THEN 1 ELSE 0 END) as confirmedOrders
         FROM orders
         WHERE account_id = ?
           AND status != 'CANCELLED'
           AND NOT EXISTS (
             SELECT 1 FROM leads l
             WHERE l.id = orders.lead_id AND (l.status = 'WHITELIST' OR l.jid LIKE '%@g.us')
           )
           ${orderDateAnd}`
      )
      .get(accountId) as Record<string, number | null>;

    const orderTodayAgg = db
      .prepare(
        `SELECT SUM(CASE WHEN date(created_at, ?) = date('now', ?) THEN 1 ELSE 0 END) as ordersToday
         FROM orders
         WHERE account_id = ?
           AND status != 'CANCELLED'
           AND NOT EXISTS (
             SELECT 1 FROM leads l
             WHERE l.id = orders.lead_id AND (l.status = 'WHITELIST' OR l.jid LIKE '%@g.us')
           )`
      )
      .get(sqlTz, sqlTz, accountId) as Record<string, number | null>;

    const campaigns = db
      .prepare(
        `SELECT
           COALESCE(ad_title, ad_source, 'Organik / Langsung') as ad_title,
           COUNT(*) as lead_count,
           SUM(CASE WHEN status = 'ORDERED' THEN 1 ELSE 0 END) as ordered_count
         FROM leads
         WHERE account_id = ? AND jid NOT LIKE '%@g.us' AND status NOT IN ('HISTORY_CHAT', 'WHITELIST') ${leadDateAnd}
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
           SUM(CASE WHEN status = 'SCHEDULED' THEN 1 ELSE 0 END) as scheduled,
           SUM(CASE WHEN status IN ('NEED_HUMAN', 'CRM_NEED_HUMAN') THEN 1 ELSE 0 END) as needHuman
         FROM leads
         WHERE account_id = ? AND jid NOT LIKE '%@g.us' AND status NOT IN ('HISTORY_CHAT', 'WHITELIST') ${leadDateAnd}`
      )
      .get(accountId) as Record<string, number | null>;

    // Daily trend (last 14 days or within selected range)
    const trendLeadFilter = leadDateSql || `date(created_at, '${sqlTz}') >= date('now', '${sqlTz}', '-13 days')`;
    const trendOrderFilter = orderDateSql || `date(created_at, '${sqlTz}') >= date('now', '${sqlTz}', '-13 days')`;
    const leadDailyRows = db
      .prepare(
        `SELECT date(created_at, ?) as day, COUNT(*) as cnt
         FROM leads
         WHERE account_id = ? AND jid NOT LIKE '%@g.us' AND status NOT IN ('HISTORY_CHAT', 'WHITELIST') AND ${trendLeadFilter}
         GROUP BY day`
      )
      .all(sqlTz, accountId) as Array<{ day: string; cnt: number }>;
    const orderDailyRows = db
      .prepare(
        `SELECT date(created_at, ?) as day, COUNT(*) as cnt
         FROM orders
         WHERE account_id = ?
           AND NOT EXISTS (
             SELECT 1 FROM leads l
             WHERE l.id = orders.lead_id AND (l.status = 'WHITELIST' OR l.jid LIKE '%@g.us')
           )
           AND ${trendOrderFilter}
         GROUP BY day`
      )
      .all(sqlTz, accountId) as Array<{ day: string; cnt: number }>;

    const trendMap = new Map<string, { leads: number; orders: number }>();
    for (const r of leadDailyRows) {
      if (!r.day) continue;
      const cur = trendMap.get(r.day) ?? { leads: 0, orders: 0 };
      cur.leads = Number(r.cnt ?? 0);
      trendMap.set(r.day, cur);
    }
    for (const r of orderDailyRows) {
      if (!r.day) continue;
      const cur = trendMap.get(r.day) ?? { leads: 0, orders: 0 };
      cur.orders = Number(r.cnt ?? 0);
      trendMap.set(r.day, cur);
    }
    const dailyTrend = Array.from(trendMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-14)
      .map(([date, vals]) => ({ date, ...vals }));

    const followUpStats = this.getPillarFollowUpSummary(accountId);
    const crmStats = this.getPillarCrmSummary(accountId);

    const msgDateSql = buildDateClause("created_at", dateRange, startDate, endDate, tzOffset);
    const msgDateAnd = msgDateSql ? `AND ${msgDateSql}` : "";
    const aiRangeAgg = db
      .prepare(
        `SELECT
           COALESCE(SUM(tokens_used), 0) as tokensInRange,
           COUNT(*) as repliesInRange
         FROM messages
         WHERE account_id = ?
           AND tokens_used > 0
           ${msgDateAnd}`
      )
      .get(accountId) as { tokensInRange?: number | null; repliesInRange?: number | null };

    const aiTodayAgg = db
      .prepare(
        `SELECT
           COALESCE(SUM(tokens_used), 0) as tokensToday,
           COUNT(*) as repliesToday
         FROM messages
         WHERE account_id = ?
           AND tokens_used > 0
           AND date(created_at, ?) = date('now', ?)`
      )
      .get(accountId, sqlTz, sqlTz) as { tokensToday?: number | null; repliesToday?: number | null };

    const activeModel =
      (settingsRepo.get("llm_model", accountId) ?? "").trim() || env.deepseekModel;

    const localNow = new Date(Date.now() + tzOffset * 3_600_000);
    const localMin = localNow.getUTCHours() * 60 + localNow.getUTCMinutes();
    const isSunday = localNow.getUTCDay() === 0;
    const parseMin = (raw: string | undefined, fallback: number) => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(raw ?? "").trim());
      if (!m) return fallback;
      const h = Number(m[1]);
      const mn = Number(m[2]);
      return h >= 0 && h <= 23 && mn >= 0 && mn <= 59 ? h * 60 + mn : fallback;
    };

    const fuHoursOn = settingsRepo.get("auto_followup_hours_enabled", accountId) !== "false";
    const fuStart = settingsRepo.get("auto_followup_start_time", accountId) || "08:00";
    const fuEnd = settingsRepo.get("auto_followup_end_time", accountId) || "21:00";
    const fuStartMin = parseMin(fuStart, 8 * 60);
    const fuEndMin = parseMin(fuEnd, 21 * 60);
    const fuInWindow = !fuHoursOn || (fuStartMin <= fuEndMin ? localMin >= fuStartMin && localMin < fuEndMin : localMin >= fuStartMin || localMin < fuEndMin);

    const crmHoursOn = settingsRepo.get("auto_crm_hours_enabled", accountId) !== "false";
    const crmSkipSun = settingsRepo.get("auto_crm_skip_sunday", accountId) === "true";
    const crmStart = settingsRepo.get("auto_crm_start_time", accountId) || "08:00";
    const crmEnd = settingsRepo.get("auto_crm_end_time", accountId) || "21:00";
    const crmStartMin = parseMin(crmStart, 8 * 60);
    const crmEndMin = parseMin(crmEnd, 21 * 60);
    const crmInWindow =
      !(crmSkipSun && isSunday) &&
      (!crmHoursOn || (crmStartMin <= crmEndMin ? localMin >= crmStartMin && localMin < crmEndMin : localMin >= crmStartMin || localMin < crmEndMin));

    return {
      totalLeads: Number(leadAgg.totalLeads ?? 0),
      prospectsCount: Number(leadAgg.prospectsCount ?? 0),
      leadsToday: Number(liveAgg.leadsToday ?? 0),
      needHumanCount: Number(liveAgg.needHumanCount ?? 0),
      crmNeedHumanCount: Number(liveAgg.crmNeedHumanCount ?? 0),
      pausedCount: Number(liveAgg.pausedCount ?? 0),
      unreadCount: Number(liveAgg.unreadCount ?? 0),
      scheduledCount: Number(liveAgg.scheduledCount ?? 0),
      fbLeadsTotal: Number(leadAgg.fbLeadsTotal ?? 0),
      totalOrders: Number(orderAgg.totalOrders ?? 0),
      ordersToday: Number(orderTodayAgg.ordersToday ?? 0),
      confirmedOrders: Number(orderAgg.confirmedOrders ?? 0),
      campaigns,
      funnel: {
        newLead: Number(funnelAgg?.newLead ?? 0),
        asking: Number(funnelAgg?.asking ?? 0),
        interested: Number(funnelAgg?.interested ?? 0),
        closing: Number(funnelAgg?.closing ?? 0),
        ordered: Number(funnelAgg?.ordered ?? 0),
        scheduled: Number(funnelAgg?.scheduled ?? 0),
        needHuman: Number(funnelAgg?.needHuman ?? 0),
      },
      pillars: {
        followUpEnabled: settingsRepo.get("auto_followup_enabled", accountId) === "true",
        followUpQueue: followUpStats.queueCount,
        followUpSent30d: followUpStats.sent30d,
        followUpConverted30d: followUpStats.converted30d,
        followUpWindowActive: fuInWindow,
        followUpWindowLabel: fuHoursOn ? `${fuStart}–${fuEnd}` : "24 Jam",
        crmEnabled: settingsRepo.get("auto_crm_enabled", accountId) === "true",
        crmActive: crmStats.activeCount,
        crmSent30d: crmStats.sent30d,
        crmConverted30d: crmStats.converted30d,
        crmWindowActive: crmInWindow,
        crmWindowLabel:
          crmSkipSun && isSunday
            ? "Libur Minggu"
            : crmHoursOn
              ? `${crmStart}–${crmEnd}`
              : "24 Jam",
      },
      dailyTrend,
      aiUsage: {
        tokensToday: Number(aiTodayAgg?.tokensToday ?? 0),
        tokensInRange: Number(aiRangeAgg?.tokensInRange ?? 0),
        repliesToday: Number(aiTodayAgg?.repliesToday ?? 0),
        repliesInRange: Number(aiRangeAgg?.repliesInRange ?? 0),
        model: activeModel,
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

  markContactUnsaved(id: number): Lead | undefined {
    getDb().prepare(`UPDATE leads SET contact_saved_at = NULL WHERE id = ?`).run(id);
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

  setBroadcastState(
    id: number,
    pendingReply: boolean,
    replyMode?: "ai" | "admin"
  ): Lead | undefined {
    if (replyMode !== undefined) {
      getDb()
        .prepare(`UPDATE leads SET broadcast_pending_reply = ?, broadcast_reply_mode = ? WHERE id = ?`)
        .run(pendingReply ? 1 : 0, replyMode, id);
    } else {
      getDb()
        .prepare(`UPDATE leads SET broadcast_pending_reply = ? WHERE id = ?`)
        .run(pendingReply ? 1 : 0, id);
    }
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

  listFollowUpCandidates(
    accountId?: number,
    maxLookbackDays = 37,
    maxSteps?: number,
    opts?: { allowWhenPaused?: boolean; sendAfterAdminReply?: boolean }
  ): Lead[] {
    const safeDays = Math.max(2, Math.floor(Number(maxLookbackDays) || 37));
    const lookbackModifier = `-${safeDays} days`;
    const senderCheck = opts?.sendAfterAdminReply ? `IN ('bot', 'admin')` : `= 'bot'`;
    const conditions = [
      `l.followup_paused = 0`,
      ...(opts?.allowWhenPaused ? [] : [`l.is_paused = 0`]),
      `l.status NOT IN ('ORDERED', 'SCHEDULED', 'NEED_HUMAN', 'CRM_NEED_HUMAN', 'HISTORY_CHAT', 'WHITELIST')`,
      `NOT EXISTS (SELECT 1 FROM orders o WHERE o.lead_id = l.id AND o.status != 'CANCELLED')`,
      `l.last_message_at >= datetime('now', ?)`,
      `(
         SELECT m.sender_type
         FROM messages m
         WHERE m.lead_id = l.id
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT 1
       ) ${senderCheck}`,
    ];
    const params: Array<string | number> = [];
    if (accountId !== undefined) {
      conditions.unshift(`l.account_id = ?`);
      params.push(accountId);
    }
    params.push(lookbackModifier);
    if (maxSteps !== undefined && Number.isFinite(maxSteps)) {
      conditions.push(`l.followup_step < ?`);
      params.push(Math.max(0, Math.floor(maxSteps)));
    }
    const stmt = getDb().prepare(
      `SELECT l.*
       FROM leads l
       WHERE ${conditions.join("\n         AND ")}
       ORDER BY COALESCE(l.last_followup_at, l.last_message_at) ASC, l.id ASC`
    );
    return stmt.all(...params) as unknown as Lead[];
  },

  listRecentUnansweredLeads(accountId: number, windowMinutes = 10, limit = 50): Lead[] {
    const safeMinutes = Math.max(1, Math.floor(Number(windowMinutes) || 10));
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    return getDb()
      .prepare(
        `SELECT l.*
         FROM leads l
         WHERE l.account_id = ?
           AND l.is_paused = 0
           AND l.status NOT IN ('ORDERED', 'SCHEDULED', 'NEED_HUMAN', 'CRM_NEED_HUMAN', 'HISTORY_CHAT', 'WHITELIST')
           AND l.last_message_at >= datetime('now', ?)
           AND (
             SELECT m.sender_type
             FROM messages m
             WHERE m.lead_id = l.id
             ORDER BY m.created_at DESC, m.id DESC
             LIMIT 1
           ) = 'customer'
         ORDER BY l.last_message_at ASC
         LIMIT ?`
      )
      .all(accountId, `-${safeMinutes} minutes`, safeLimit) as unknown as Lead[];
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

  setFollowUpStep(id: number, step: number): Lead | undefined {
    const safeStep = Math.max(0, Math.floor(Number(step) || 0));
    if (safeStep === 0) {
      return this.resetFollowUpStep(id);
    }
    getDb()
      .prepare(
        `UPDATE leads
         SET followup_step = ?,
             last_followup_at = datetime('now')
         WHERE id = ?`
      )
      .run(safeStep, id);
    return this.findById(id);
  },

  bulkUpdateFollowUpStep(ids: number[], step: number, accountId = 1): number {
    const cleanIds = Array.from(new Set(ids.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)));
    if (cleanIds.length === 0) return 0;
    const safeStep = Math.max(0, Math.floor(Number(step) || 0));
    const placeholders = cleanIds.map(() => "?").join(", ");
    const res =
      safeStep === 0
        ? getDb()
            .prepare(
              `UPDATE leads
               SET followup_step = 0,
                   last_followup_at = NULL
               WHERE account_id = ? AND id IN (${placeholders})`
            )
            .run(accountId, ...cleanIds)
        : getDb()
            .prepare(
              `UPDATE leads
               SET followup_step = ?,
                   last_followup_at = datetime('now')
               WHERE account_id = ? AND id IN (${placeholders})`
            )
            .run(safeStep, accountId, ...cleanIds);
    return Number(res.changes ?? 0);
  },

  setFollowUpPaused(id: number, paused: boolean): Lead | undefined {
    getDb()
      .prepare(`UPDATE leads SET followup_paused = ? WHERE id = ?`)
      .run(paused ? 1 : 0, id);
    return this.findById(id);
  },

  setCrmPaused(id: number, paused: boolean): Lead | undefined {
    getDb()
      .prepare(`UPDATE leads SET crm_paused = ? WHERE id = ?`)
      .run(paused ? 1 : 0, id);
    return this.findById(id);
  },

  setPinned(id: number, isPinned: boolean): Lead | undefined {
    getDb()
      .prepare(`UPDATE leads SET is_pinned = ? WHERE id = ?`)
      .run(isPinned ? 1 : 0, id);
    return this.findById(id);
  },

  setUnread(id: number, isUnread: boolean): Lead | undefined {
    getDb()
      .prepare(`UPDATE leads SET is_unread = ? WHERE id = ?`)
      .run(isUnread ? 1 : 0, id);
    return this.findById(id);
  },
};
