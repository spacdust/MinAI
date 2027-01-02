import { getDb } from "../db.js";
import { leadRepo } from "./leadRepo.js";
import { settingsRepo } from "./settingsRepo.js";
import { fetchLabelsMapByLeadIds, normalizeIndoPhone } from "./shared.js";
import type { CrmContact, Lead } from "./types.js";

function hasCrmTriggerLabel(
  accountId: number,
  leadId: number | null | undefined,
  phone: string,
  requireLabel: string,
  secondaryLeadId?: number | null
): boolean {
  const db = getDb();
  const cleanPhone = normalizeIndoPhone(phone);
  const candidateLeadIds = Array.from(
    new Set(
      [
        leadId,
        secondaryLeadId,
        cleanPhone ? leadRepo.findByPhone(cleanPhone, accountId)?.id : undefined,
      ].filter((id): id is number => typeof id === "number" && id > 0)
    )
  );
  if (candidateLeadIds.length === 0 && !cleanPhone) return false;
  const row = db
    .prepare(
      `SELECT 1 as ok
       FROM lead_labels ll
       JOIN wa_labels w ON w.id = ll.label_id AND w.account_id = ll.account_id
       JOIN leads l ON l.id = ll.lead_id AND l.account_id = ll.account_id
       WHERE ll.account_id = ?
         AND w.deleted = 0
         AND lower(trim(w.name)) = lower(trim(?))
         AND (
           ${candidateLeadIds.length > 0 ? `ll.lead_id IN (${candidateLeadIds.map(() => "?").join(", ")}) OR ` : ""}
           (? != '' AND l.phone = ?)
         )
       LIMIT 1`
    )
    .get(accountId, requireLabel, ...candidateLeadIds, cleanPhone, cleanPhone);
  return Boolean(row);
}

function normalizeSqlTimestamp(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed} 00:00:00`;
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    const parsed = new Date(trimmed.replace(" ", "T") + "Z");
    return Number.isNaN(parsed.getTime()) ? null : trimmed;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 19).replace("T", " ");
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
    const rows = getDb()
      .prepare(
        `WITH paged AS (
           SELECT c.*,
             COALESCE(
               (SELECT l1.id FROM leads l1 WHERE l1.id = c.lead_id AND l1.account_id = c.account_id LIMIT 1),
               (SELECT l2.id FROM leads l2
                WHERE l2.account_id = c.account_id AND l2.phone = c.phone
                ORDER BY l2.id DESC LIMIT 1)
             ) AS resolved_lead_id
           FROM crm_contacts c
           ${where}
           ORDER BY c.last_order_at DESC, c.id DESC
           LIMIT 2000
         ),
         with_msg AS (
           SELECT p.*,
             l.status AS lead_status,
             l.avatar_url AS avatar_url,
             l.last_message_at AS last_message_at,
             (SELECT m.id FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_msg_id
           FROM paged p
           LEFT JOIN leads l ON l.id = p.resolved_lead_id
         )
         SELECT w.id, w.account_id, w.lead_id, w.phone, w.name, w.source, w.crm_enabled, w.crm_step,
                w.last_crm_at, w.last_order_at, w.created_at, w.resolved_lead_id,
                w.lead_status, w.avatar_url, w.last_message_at,
                m.sender_type AS last_sender,
                substr(m.content, 1, 140) AS last_message_preview
         FROM with_msg w
         LEFT JOIN messages m ON m.id = w.last_msg_id
         ORDER BY w.last_order_at DESC, w.id DESC`
      )
      .all(...params) as unknown as Array<CrmContact & { resolved_lead_id: number | null }>;

    const labelsMap = fetchLabelsMapByLeadIds(
      rows.map((r) => r.resolved_lead_id).filter((id): id is number => typeof id === "number" && id > 0)
    );
    const requireLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim().toLowerCase();
    return rows
      .map(({ resolved_lead_id, ...contact }) => ({
        ...contact,
        labels: resolved_lead_id ? (labelsMap.get(resolved_lead_id) ?? []) : [],
      }))
      .filter((contact) => {
        if (!requireLabel || contact.source !== "order") return true;
        return contact.labels.some((lb) => lb.name.trim().toLowerCase() === requireLabel);
      });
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

  findForLead(leadId: number, phone: string, accountId = 1): CrmContact | undefined {
    const clean = normalizeIndoPhone(phone);
    return getDb()
      .prepare(
        `SELECT * FROM crm_contacts
         WHERE account_id = ? AND (lead_id = ? OR (? != '' AND phone = ?))
         LIMIT 1`
      )
      .get(accountId, leadId, clean, clean) as CrmContact | undefined;
  },

  isCrmLead(leadId: number, phone: string, accountId = 1): boolean {
    const contact = this.findForLead(leadId, phone, accountId);
    if (!contact) return false;
    const requireLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
    if (requireLabel && contact.source === "order") {
      return hasCrmTriggerLabel(
        accountId,
        leadId,
        phone || contact.phone,
        requireLabel,
        contact.lead_id
      );
    }
    return true;
  },

  upsertFromOrder(input: {
    accountId?: number;
    phone: string;
    name: string;
    leadId?: number | null;
    orderedAt?: string;
    respectRequireLabel?: boolean;
  }): CrmContact | undefined {
    const accountId = input.accountId ?? 1;
    const phone = normalizeIndoPhone(input.phone);
    if (!phone) return undefined;
    const linkedLead =
      (input.leadId ? leadRepo.findById(input.leadId) : undefined) ??
      leadRepo.findByPhone(phone, accountId);
    if (linkedLead?.status === "WHITELIST") return undefined;

    if (input.respectRequireLabel) {
      const requireLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
      if (
        requireLabel &&
        !hasCrmTriggerLabel(accountId, linkedLead?.id ?? input.leadId ?? null, phone, requireLabel)
      ) {
        return undefined;
      }
    }

    const db = getDb();
    const cleanName = input.name.trim() || phone;
    const ts = input.orderedAt ?? new Date().toISOString().slice(0, 19).replace("T", " ");
    const resetOnRo = settingsRepo.get("auto_crm_ro_layer_mode", accountId)?.trim() === "reset";

    db.prepare(
      `INSERT INTO crm_contacts (account_id, phone, name, source, lead_id, last_order_at, crm_step, last_crm_at)
       VALUES (?, ?, ?, 'order', ?, ?, 0, NULL)
       ON CONFLICT(account_id, phone) DO UPDATE SET
         name = CASE WHEN excluded.name != '' THEN excluded.name ELSE crm_contacts.name END,
         source = 'order',
         lead_id = COALESCE(excluded.lead_id, crm_contacts.lead_id),
         last_order_at = excluded.last_order_at,
         crm_step = CASE WHEN ? = 1 THEN 0 ELSE crm_contacts.crm_step END,
         last_crm_at = CASE WHEN ? = 1 THEN NULL ELSE crm_contacts.last_crm_at END,
         crm_enabled = 1`
    ).run(accountId, phone, cleanName, input.leadId ?? null, ts, resetOnRo ? 1 : 0, resetOnRo ? 1 : 0);

    return this.findByPhone(phone, accountId);
  },

  upsertBulk(
    items: Array<{ phone: string; name?: string; crm_step?: number; last_order_at?: string }>,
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
      const hasStep = item.crm_step !== undefined && Number.isFinite(Number(item.crm_step));
      const nextStep = hasStep ? Math.max(0, Math.floor(Number(item.crm_step))) : undefined;
      const customOrderAt = normalizeSqlTimestamp(item.last_order_at);

      if (!existing) {
        const linkedLead = leadRepo.findByPhone(phone, accountId);
        if (customOrderAt) {
          db.prepare(
            `INSERT INTO crm_contacts (account_id, phone, name, source, lead_id, crm_step, last_order_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).run(accountId, phone, cleanName, source, linkedLead?.id ?? null, nextStep ?? 0, customOrderAt);
        } else {
          db.prepare(
            `INSERT INTO crm_contacts (account_id, phone, name, source, lead_id, crm_step, last_order_at)
             VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
          ).run(accountId, phone, cleanName, source, linkedLead?.id ?? null, nextStep ?? 0);
        }
        added++;
      } else {
        const linkedLead = leadRepo.findByPhone(phone, accountId);
        db.prepare(
          `UPDATE crm_contacts
           SET name = ?,
               lead_id = COALESCE(?, lead_id),
               crm_step = COALESCE(?, crm_step),
               last_order_at = COALESCE(?, last_order_at)
           WHERE id = ?`
        ).run(cleanName, linkedLead?.id ?? null, nextStep ?? null, customOrderAt, existing.id);
        updated++;
      }
    }

    return { added, updated };
  },

  syncFromExistingOrders(accountId = 1): number {
    const db = getDb();
    const requireLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
    const rawMaxAge = Number(settingsRepo.get("auto_crm_max_days_age", accountId) ?? 35);
    const maxDaysAge =
      rawMaxAge === 0 ? Infinity : Number.isFinite(rawMaxAge) && rawMaxAge > 0 ? rawMaxAge : 35;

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

    const orderLeadIds = new Set(orders.map((o) => o.lead_id).filter(Boolean));
    const orderPhones = new Set(orders.map((o) => normalizeIndoPhone(o.phone)).filter(Boolean));

    const rawLabeledLeads = requireLabel
      ? (db
          .prepare(
            `SELECT l.id, l.phone, l.custom_name, l.push_name, l.last_message_at, l.status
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
          status: string;
        }>)
      : [];

    const nowMs = Date.now();
    const labeledLeads = rawLabeledLeads.filter((l) => {
      const phone = normalizeIndoPhone(l.phone);
      const hasRealOrder = orderLeadIds.has(l.id) || (Boolean(phone) && orderPhones.has(phone));
      if (hasRealOrder) return true;
      if (l.status === "HISTORY_CHAT" && Number.isFinite(maxDaysAge) && l.last_message_at) {
        const iso = l.last_message_at.includes("T")
          ? l.last_message_at
          : `${l.last_message_at.replace(" ", "T")}Z`;
        const msgMs = Date.parse(iso);
        if (!Number.isNaN(msgMs) && nowMs - msgMs > maxDaysAge * 86_400_000) {
          return false;
        }
      }
      return true;
    });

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

    const whitelistedLeadIds = new Set(
      (
        db
          .prepare(`SELECT id FROM leads WHERE account_id = ? AND status = 'WHITELIST'`)
          .all(accountId) as Array<{ id: number }>
      ).map((r) => r.id)
    );

    const leadPhoneById = new Map<number, string>();
    for (const r of db
      .prepare(`SELECT id, phone FROM leads WHERE account_id = ?`)
      .all(accountId) as Array<{ id: number; phone: string }>) {
      const norm = normalizeIndoPhone(r.phone);
      if (norm) leadPhoneById.set(r.id, norm);
    }

    // Bersihkan duplikat CRM yang terlanjur tercatat memakai nomor penerima form (bukan nomor WA lead)
    db.prepare(
      `DELETE FROM crm_contacts
       WHERE account_id = ?
         AND lead_id IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM leads l
           WHERE l.id = crm_contacts.lead_id
             AND l.account_id = crm_contacts.account_id
             AND l.phone != ''
             AND crm_contacts.phone != l.phone
             AND EXISTS (
               SELECT 1 FROM crm_contacts c2
               WHERE c2.account_id = crm_contacts.account_id
                 AND c2.phone = l.phone
             )
         )`
    ).run(accountId);

    let count = 0;
    for (const o of orders) {
      if (whitelistedLeadIds.has(o.lead_id)) continue;
      const phone = leadPhoneById.get(o.lead_id) || normalizeIndoPhone(o.phone);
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
            orderedAt: l.last_message_at || undefined,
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
    patch: { name?: string; crm_enabled?: boolean; crm_step?: number; last_order_at?: string }
  ): CrmContact | undefined {
    const existing = this.findById(id);
    if (!existing) return undefined;
    const nextName = patch.name !== undefined ? patch.name.trim() || existing.phone : existing.name;
    const nextEnabled =
      patch.crm_enabled !== undefined ? (patch.crm_enabled ? 1 : 0) : existing.crm_enabled;
    const nextPauseReason =
      patch.crm_enabled === undefined
        ? (existing.pause_reason ?? null)
        : nextEnabled === 1
          ? null
          : "manual";
    const nextStep =
      patch.crm_step !== undefined
        ? Math.max(0, Math.floor(Number(patch.crm_step) || 0))
        : existing.crm_step;
    const customOrderAt = normalizeSqlTimestamp(patch.last_order_at);

    if (patch.crm_step !== undefined) {
      if (customOrderAt) {
        getDb()
          .prepare(
            `UPDATE crm_contacts
             SET name = ?, crm_enabled = ?, pause_reason = ?, crm_step = ?, last_order_at = ?
             WHERE id = ?`
          )
          .run(nextName, nextEnabled, nextPauseReason, nextStep, customOrderAt, id);
      } else {
        getDb()
          .prepare(
            `UPDATE crm_contacts
             SET name = ?, crm_enabled = ?, pause_reason = ?, crm_step = ?, last_order_at = datetime('now')
             WHERE id = ?`
          )
          .run(nextName, nextEnabled, nextPauseReason, nextStep, id);
      }
    } else if (customOrderAt) {
      getDb()
        .prepare(`UPDATE crm_contacts SET name = ?, crm_enabled = ?, pause_reason = ?, last_order_at = ? WHERE id = ?`)
        .run(nextName, nextEnabled, nextPauseReason, customOrderAt, id);
    } else {
      getDb()
        .prepare(`UPDATE crm_contacts SET name = ?, crm_enabled = ?, pause_reason = ? WHERE id = ?`)
        .run(nextName, nextEnabled, nextPauseReason, id);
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

  bulkUpdateEnabled(ids: number[], crmEnabled: boolean, accountId = 1): number {
    const cleanIds = ids.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
    if (cleanIds.length === 0) return 0;
    const placeholders = cleanIds.map(() => "?").join(",");
    const res = getDb()
      .prepare(
        `UPDATE crm_contacts
         SET crm_enabled = ?,
             pause_reason = CASE WHEN ? = 1 THEN NULL ELSE 'manual' END
         WHERE account_id = ? AND id IN (${placeholders})`
      )
      .run(crmEnabled ? 1 : 0, crmEnabled ? 1 : 0, accountId, ...cleanIds);
    return Number(res.changes ?? 0);
  },

  deleteById(id: number): boolean {
    const existing = this.findById(id);
    const res = getDb().prepare(`DELETE FROM crm_contacts WHERE id = ?`).run(id);
    const deleted = Number(res.changes) > 0;
    if (deleted && existing) {
      this.downgradeOrphanCrmNeedHuman(existing.account_id ?? 1, existing.lead_id, existing.phone);
    }
    return deleted;
  },

  /** Downgrade orphaned CRM_NEED_HUMAN leads to NEED_HUMAN once their crm_contacts entry is removed. */
  downgradeOrphanCrmNeedHuman(
    accountId: number,
    leadId?: number | null,
    phone?: string | null
  ): number[] {
    const cleanPhone = phone ? normalizeIndoPhone(phone) : "";
    if (!leadId && !cleanPhone) return [];
    const db = getDb();
    const candidates = db
      .prepare(
        `SELECT id FROM leads
         WHERE account_id = ?
           AND status = 'CRM_NEED_HUMAN'
           AND ((? IS NOT NULL AND id = ?) OR (? != '' AND phone = ?))
           AND NOT EXISTS (
             SELECT 1 FROM crm_contacts cc
             WHERE cc.account_id = leads.account_id
               AND (cc.lead_id = leads.id OR (leads.phone != '' AND cc.phone = leads.phone))
           )`
      )
      .all(accountId, leadId ?? null, leadId ?? null, cleanPhone, cleanPhone) as Array<{ id: number }>;
    if (candidates.length === 0) return [];
    const stmt = db.prepare(`UPDATE leads SET status = 'NEED_HUMAN' WHERE id = ? AND status = 'CRM_NEED_HUMAN'`);
    const updatedIds: number[] = [];
    for (const row of candidates) {
      if (Number(stmt.run(row.id).changes ?? 0) > 0) {
        updatedIds.push(row.id);
      }
    }
    return updatedIds;
  },

  disableForLead(accountId: number, leadId: number, phone: string): void {
    const clean = normalizeIndoPhone(phone);
    getDb()
      .prepare(
        `UPDATE crm_contacts
         SET crm_enabled = 0,
             pause_reason = COALESCE(pause_reason, 'whitelist')
         WHERE account_id = ? AND (lead_id = ? OR (? != '' AND phone = ?))`
      )
      .run(accountId, leadId, clean, clean);
  },

  listActiveForScheduler(
    accountId?: number,
    maxSteps?: number
  ): Array<CrmContact & { resolved_lead_id?: number | null }> {
    const skipNeedHuman =
      accountId !== undefined
        ? settingsRepo.get("auto_crm_skip_need_human", accountId) === "true"
        : false;
    const conditions = [
      `c.crm_enabled = 1`,
      skipNeedHuman
        ? `COALESCE(l.status, '') NOT IN ('NEED_HUMAN', 'CRM_NEED_HUMAN', 'WHITELIST')`
        : `COALESCE(l.status, '') != 'WHITELIST'`,
    ];
    const params: Array<string | number> = [];
    if (accountId !== undefined) {
      conditions.unshift(`c.account_id = ?`);
      params.push(accountId);
    }
    if (maxSteps !== undefined && Number.isFinite(maxSteps)) {
      conditions.push(`c.crm_step < ?`);
      params.push(Math.max(0, Math.floor(maxSteps)));
    }
    return getDb()
      .prepare(
        `SELECT c.*, l.id AS resolved_lead_id
         FROM crm_contacts c
         LEFT JOIN leads l ON l.id = COALESCE(
           (SELECT l1.id FROM leads l1 WHERE l1.id = c.lead_id AND l1.account_id = c.account_id LIMIT 1),
           (SELECT l2.id FROM leads l2
            WHERE l2.account_id = c.account_id AND l2.phone = c.phone
            ORDER BY l2.id DESC LIMIT 1)
         )
         WHERE ${conditions.join("\n           AND ")}
         ORDER BY c.id ASC`
      )
      .all(...params) as unknown as Array<CrmContact & { resolved_lead_id?: number | null }>;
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

  enrollOnTriggerLabel(lead: Lead, labelName: string): boolean {
    const accountId = lead.account_id ?? 1;
    if (lead.status === "WHITELIST") return false;
    const targetLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
    if (!targetLabel) return false;
    if (labelName.trim().toLowerCase() !== targetLabel.toLowerCase()) return false;

    const db = getDb();
    const cleanPhone = normalizeIndoPhone(lead.phone);
    const latestOrder = db
      .prepare(
        `SELECT created_at FROM orders
         WHERE account_id = ? AND status != 'CANCELLED'
           AND (lead_id = ? OR (? != '' AND phone = ?))
         ORDER BY created_at DESC, id DESC LIMIT 1`
      )
      .get(accountId, lead.id, cleanPhone, cleanPhone) as { created_at: string } | undefined;

    const existing = this.findByPhone(lead.phone, accountId);
    if (!existing) {
      // Anchor CRM countdown to when the trigger label ("Order Selesai") is attached,
      // NOT when the initial "Order baru" row was created days/hours earlier.
      this.upsertFromOrder({
        accountId,
        phone: lead.phone,
        name: lead.custom_name || lead.push_name || lead.phone,
        leadId: lead.id,
      });
      return true;
    } else if (existing.crm_step === 0) {
      // Idempotent guard: never reset last_order_at to 'now' when Baileys re-emits
      // labels.association on reconnect/app-state sync; only advance if a newer order exists.
      if (latestOrder && (!existing.last_order_at || latestOrder.created_at > existing.last_order_at)) {
        db.prepare(
          `UPDATE crm_contacts
           SET last_order_at = datetime('now'),
               crm_enabled = 1,
               pause_reason = NULL,
               lead_id = COALESCE(lead_id, ?)
           WHERE id = ?`
        ).run(lead.id, existing.id);
        return true;
      } else if (
        !existing.crm_enabled &&
        existing.pause_reason === "label" &&
        !lead.crm_paused &&
        lead.status !== "CRM_NEED_HUMAN"
      ) {
        db.prepare(
          `UPDATE crm_contacts
           SET crm_enabled = 1,
               pause_reason = NULL,
               lead_id = COALESCE(lead_id, ?)
           WHERE id = ?`
        ).run(lead.id, existing.id);
        return true;
      } else if (!existing.lead_id) {
        db.prepare(`UPDATE crm_contacts SET lead_id = ? WHERE id = ?`).run(lead.id, existing.id);
        return true;
      }
      return false;
    } else {
      if (latestOrder && (!existing.last_order_at || latestOrder.created_at > existing.last_order_at)) {
        const resetOnRo = settingsRepo.get("auto_crm_ro_layer_mode", accountId)?.trim() === "reset";
        db.prepare(
          `UPDATE crm_contacts
           SET last_order_at = datetime('now'),
               crm_step = CASE WHEN ? = 1 THEN 0 ELSE crm_step END,
               last_crm_at = CASE WHEN ? = 1 THEN NULL ELSE last_crm_at END,
               crm_enabled = 1,
               pause_reason = NULL,
               lead_id = COALESCE(lead_id, ?)
           WHERE id = ?`
        ).run(resetOnRo ? 1 : 0, resetOnRo ? 1 : 0, lead.id, existing.id);
        return true;
      }
      if (
        !existing.crm_enabled &&
        existing.pause_reason === "label" &&
        !lead.crm_paused &&
        lead.status !== "CRM_NEED_HUMAN"
      ) {
        // Re-attaching the CRM trigger label restores CRM paused solely by label detachment,
        // without overriding manual admin pauses or resetting layer progress.
        db.prepare(
          `UPDATE crm_contacts
           SET crm_enabled = 1,
               pause_reason = NULL,
               lead_id = COALESCE(lead_id, ?)
           WHERE id = ?`
        ).run(lead.id, existing.id);
        return true;
      }
      return false;
    }
  },

  unenrollOnTriggerLabel(lead: Lead, labelName: string): boolean {
    const accountId = lead.account_id ?? 1;
    const targetLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
    if (!targetLabel) return false;
    if (labelName.trim().toLowerCase() !== targetLabel.toLowerCase()) return false;
    const normalizedPhone = normalizeIndoPhone(lead.phone);
    const db = getDb();
    // Never delete CRM contacts that have already progressed (crm_step > 0 or last_crm_at IS NOT NULL);
    // pause them instead so their layer progress is never reset back to #1 when labels are swapped.
    const pausedRes = db
      .prepare(
        `UPDATE crm_contacts
         SET crm_enabled = 0,
             pause_reason = 'label'
         WHERE account_id = ?
           AND source = 'order'
           AND crm_enabled = 1
           AND (crm_step > 0 OR last_crm_at IS NOT NULL)
           AND (lead_id = ? OR (? != '' AND phone = ?))`
      )
      .run(accountId, lead.id, normalizedPhone, normalizedPhone);
    const deletedRes = db
      .prepare(
        `DELETE FROM crm_contacts
         WHERE account_id = ?
           AND source = 'order'
           AND crm_step = 0
           AND last_crm_at IS NULL
           AND (lead_id = ? OR (? != '' AND phone = ?))`
      )
      .run(accountId, lead.id, normalizedPhone, normalizedPhone);
    if (Number(deletedRes.changes) > 0) {
      this.downgradeOrphanCrmNeedHuman(accountId, lead.id, normalizedPhone);
    }
    return Number(pausedRes.changes) + Number(deletedRes.changes) > 0;
  },
};
