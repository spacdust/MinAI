import { getDb } from "../db.js";
import { automationLogRepo } from "./automationLogRepo.js";
import { crmRepo } from "./crmRepo.js";
import { settingsRepo } from "./settingsRepo.js";
import { buildDateClause, escapeCsvCell, formatCsvPhone, normalizeIndoPhone } from "./shared.js";
import type { Order, OrderQueryOptions, OrderStatus } from "./types.js";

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
    const leadRow = db.prepare(`SELECT account_id, phone FROM leads WHERE id = ?`).get(input.leadId) as
      | { account_id: number; phone: string }
      | undefined;
    const accountId = input.accountId ?? leadRow?.account_id ?? 1;
    const crmPhone = leadRow?.phone?.trim() || input.phone;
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
      phone: crmPhone,
      name: input.customerName,
      leadId: input.leadId,
      orderedAt: created.created_at,
      respectRequireLabel: true,
    });

    automationLogRepo.markConvertedForLead(input.leadId, crmPhone, created.id, accountId);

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

  cancelPendingForLead(leadId: number): Order[] {
    const db = getDb();
    const pending = db
      .prepare(`SELECT id FROM orders WHERE lead_id = ? AND status = 'PENDING'`)
      .all(leadId) as Array<{ id: number }>;
    if (pending.length === 0) return [];
    db.prepare(`UPDATE orders SET status = 'CANCELLED' WHERE lead_id = ? AND status = 'PENDING'`).run(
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
    const { orders } = this.query({ ...opts, page: 1, limit: 50000, forExport: true });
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

  findById(id: number): Order | undefined {
    return getDb()
      .prepare(`SELECT * FROM orders WHERE id = ?`)
      .get(id) as unknown as Order | undefined;
  },

  updateStatus(id: number, status: OrderStatus): Order | undefined {
    const db = getDb();
    db.prepare(`UPDATE orders SET status = ? WHERE id = ?`).run(status, id);
    return this.findById(id);
  },

  update(
    id: number,
    input: {
      customerName?: string;
      phone?: string;
      address?: string;
      itemsSummary?: string;
      notes?: string;
      status?: OrderStatus;
    }
  ): Order | undefined {
    const existing = this.findById(id);
    if (!existing) return undefined;

    const sets: string[] = [];
    const params: Array<string | number> = [];

    if (input.customerName !== undefined) {
      sets.push(`customer_name = ?`);
      params.push(input.customerName);
    }
    if (input.phone !== undefined) {
      sets.push(`phone = ?`);
      params.push(input.phone);
    }
    if (input.address !== undefined) {
      sets.push(`address = ?`);
      params.push(input.address);
    }
    if (input.itemsSummary !== undefined) {
      sets.push(`items_summary = ?`);
      params.push(input.itemsSummary);
    }
    if (input.notes !== undefined) {
      sets.push(`notes = ?`);
      params.push(input.notes);
    }
    if (input.status !== undefined) {
      sets.push(`status = ?`);
      params.push(input.status);
    }

    if (sets.length === 0) return existing;

    params.push(id);
    getDb()
      .prepare(`UPDATE orders SET ${sets.join(", ")} WHERE id = ?`)
      .run(...params);
    return this.findById(id);
  },

  delete(id: number): Order | undefined {
    const existing = this.findById(id);
    if (!existing) return undefined;
    const db = getDb();
    db.exec("BEGIN");
    try {
      db.prepare(`UPDATE automation_logs SET converted_order_id = NULL WHERE converted_order_id = ?`).run(
        id
      );
      db.prepare(`DELETE FROM orders WHERE id = ?`).run(id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return existing;
  },
};
