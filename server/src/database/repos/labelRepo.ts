import { getDb } from "../db.js";
import { crmRepo } from "./crmRepo.js";
import { leadRepo } from "./leadRepo.js";
import { normalizeIndoPhone } from "./shared.js";
import type { WaLabel } from "./types.js";

function normalizeLabelKey(raw: string): string {
  return raw.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim().toLowerCase();
}

export const labelRepo = {
  listActive(accountId = 1): WaLabel[] {
    const rows = getDb()
      .prepare(`SELECT * FROM wa_labels WHERE account_id = ? AND deleted = 0`)
      .all(accountId) as unknown as WaLabel[];
    return rows.sort((a, b) =>
      normalizeLabelKey(a.name).localeCompare(normalizeLabelKey(b.name), "id")
    );
  },

  findById(id: string, accountId = 1): WaLabel | undefined {
    return getDb()
      .prepare(`SELECT * FROM wa_labels WHERE account_id = ? AND id = ?`)
      .get(accountId, id) as WaLabel | undefined;
  },

  findByName(name: string, accountId = 1): WaLabel | undefined {
    const target = normalizeLabelKey(name);
    if (!target) return undefined;
    return this.listActive(accountId).find((row) => normalizeLabelKey(row.name) === target);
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

  clearChatLabelsForKeys(accountId: number, chatKeys: string[]): void {
    const cleanKeys = Array.from(new Set(chatKeys.map((k) => k.trim()).filter(Boolean)));
    if (cleanKeys.length === 0) return;
    const placeholders = cleanKeys.map(() => "?").join(",");
    getDb()
      .prepare(`DELETE FROM wa_chat_labels WHERE account_id = ? AND chat_key IN (${placeholders})`)
      .run(accountId, ...cleanKeys);
  },

  reconcileAccountChatLabels(
    accountId: number,
    activePairs: Set<string>
  ): {
    removedChatLabels: number;
    detachedLeadLabels: number;
    affectedLeadIds: number[];
    crmUnenrolled: boolean;
  } {
    const db = getDb();
    let removedChatLabels = 0;
    const existingChatLabels = db
      .prepare(`SELECT chat_key, label_id FROM wa_chat_labels WHERE account_id = ?`)
      .all(accountId) as Array<{ chat_key: string; label_id: string }>;

    const delChatStmt = db.prepare(
      `DELETE FROM wa_chat_labels WHERE account_id = ? AND chat_key = ? AND label_id = ?`
    );
    for (const row of existingChatLabels) {
      if (!activePairs.has(`${row.chat_key}|${row.label_id}`)) {
        delChatStmt.run(accountId, row.chat_key, row.label_id);
        removedChatLabels += 1;
      }
    }

    const remainingRows = db
      .prepare(`SELECT chat_key, label_id FROM wa_chat_labels WHERE account_id = ?`)
      .all(accountId) as Array<{ chat_key: string; label_id: string }>;
    const remainingSet = new Set(remainingRows.map((r) => `${r.chat_key}|${r.label_id}`));

    const leadLabelRows = db
      .prepare(
        `SELECT ll.lead_id, ll.label_id, l.jid, l.phone, w.name as label_name
         FROM lead_labels ll
         JOIN leads l ON l.id = ll.lead_id
         LEFT JOIN wa_labels w ON w.id = ll.label_id AND w.account_id = ll.account_id
         WHERE ll.account_id = ?`
      )
      .all(accountId) as Array<{
      lead_id: number;
      label_id: string;
      jid: string;
      phone: string;
      label_name: string | null;
    }>;

    const delLeadLabelStmt = db.prepare(
      `DELETE FROM lead_labels WHERE account_id = ? AND lead_id = ? AND label_id = ?`
    );
    // Also purge any lead_labels / wa_chat_labels pointing to deleted WA labels
    const deletedLabelRows = db
      .prepare(
        `SELECT ll.lead_id, ll.label_id
         FROM lead_labels ll
         JOIN wa_labels w ON w.id = ll.label_id AND w.account_id = ll.account_id
         WHERE ll.account_id = ? AND w.deleted = 1`
      )
      .all(accountId) as Array<{ lead_id: number; label_id: string }>;
    db.prepare(
      `DELETE FROM wa_chat_labels
       WHERE account_id = ? AND label_id IN (SELECT id FROM wa_labels WHERE account_id = ? AND deleted = 1)`
    ).run(accountId, accountId);
    const affectedLeadIds = new Set<number>(deletedLabelRows.map((r) => Number(r.lead_id)));
    let detachedLeadLabels = deletedLabelRows.length;
    for (const delRow of deletedLabelRows) {
      delLeadLabelStmt.run(accountId, delRow.lead_id, delRow.label_id);
    }
    const deletedSet = new Set(deletedLabelRows.map((r) => `${r.lead_id}|${r.label_id}`));
    let crmUnenrolled = false;

    for (const row of leadLabelRows) {
      if (deletedSet.has(`${row.lead_id}|${row.label_id}`)) continue;
      const cleanPhone = normalizeIndoPhone(row.phone);
      const keys = Array.from(
        new Set(
          [
            row.jid,
            row.jid.replace(/:\d+@/, "@"),
            row.phone,
            cleanPhone,
            cleanPhone ? `${cleanPhone}@s.whatsapp.net` : "",
            ...this.getLeadLids(accountId, row.lead_id),
          ].filter(Boolean)
        )
      );
      const stillExists = keys.some((k) => remainingSet.has(`${k}|${row.label_id}`));
      if (!stillExists) {
        delLeadLabelStmt.run(accountId, row.lead_id, row.label_id);
        detachedLeadLabels += 1;
        affectedLeadIds.add(row.lead_id);
        if (row.label_name) {
          const lead = leadRepo.findById(row.lead_id);
          if (lead && crmRepo.unenrollOnTriggerLabel(lead, row.label_name)) {
            crmUnenrolled = true;
          }
        }
      }
    }

    return {
      removedChatLabels,
      detachedLeadLabels,
      affectedLeadIds: Array.from(affectedLeadIds),
      crmUnenrolled,
    };
  },

  recordLeadLid(accountId: number, leadId: number, lid: string): void {
    const clean = lid.trim();
    if (!clean.endsWith("@lid")) return;
    getDb()
      .prepare(`INSERT OR IGNORE INTO lead_lids (account_id, lead_id, lid) VALUES (?, ?, ?)`)
      .run(accountId, leadId, clean);
  },

  getLeadLids(accountId: number, leadId: number): string[] {
    const rows = getDb()
      .prepare(`SELECT lid FROM lead_lids WHERE account_id = ? AND lead_id = ?`)
      .all(accountId, leadId) as Array<{ lid: string }>;
    return rows.map((r) => r.lid);
  },

  findLeadByLid(
    accountId: number,
    lid: string
  ): { id: number; jid: string; phone: string } | undefined {
    const clean = lid.trim();
    if (!clean.endsWith("@lid")) return undefined;
    return getDb()
      .prepare(
        `SELECT l.id, l.jid, l.phone
         FROM lead_lids ll
         JOIN leads l ON l.id = ll.lead_id
         WHERE ll.account_id = ? AND ll.lid = ? AND l.account_id = ?
         LIMIT 1`
      )
      .get(accountId, clean, accountId) as
      | { id: number; jid: string; phone: string }
      | undefined;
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
        `SELECT 1 as ok
         FROM wa_chat_labels c
         LEFT JOIN wa_labels w ON w.id = c.label_id AND w.account_id = c.account_id
         WHERE c.account_id = ?
           AND c.chat_key IN (${placeholders})
           AND (w.deleted IS NULL OR w.deleted = 0)
         LIMIT 1`
      )
      .get(accountId, ...cleanKeys) as { ok: number } | undefined;
    return Boolean(row?.ok);
  },

  purgeLabelAssignments(accountId: number, labelId: string): number[] {
    const db = getDb();
    const affected = db
      .prepare(`SELECT lead_id FROM lead_labels WHERE account_id = ? AND label_id = ?`)
      .all(accountId, labelId) as Array<{ lead_id: number }>;
    db.prepare(`DELETE FROM lead_labels WHERE account_id = ? AND label_id = ?`).run(
      accountId,
      labelId
    );
    db.prepare(`DELETE FROM wa_chat_labels WHERE account_id = ? AND label_id = ?`).run(
      accountId,
      labelId
    );
    return affected.map((r) => Number(r.lead_id));
  },

  countChatLabels(accountId: number): number {
    const row = getDb()
      .prepare(`SELECT COUNT(*) AS cnt FROM wa_chat_labels WHERE account_id = ?`)
      .get(accountId) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  },

  reconcileAccountLabels(
    accountId: number,
    snapshotLabelIds: Set<string>
  ): {
    removedLabels: number;
    removedNames: string[];
    affectedLeadIds: number[];
  } {
    if (snapshotLabelIds.size === 0) {
      return { removedLabels: 0, removedNames: [], affectedLeadIds: [] };
    }
    const db = getDb();
    const activeRows = db
      .prepare(`SELECT id, name FROM wa_labels WHERE account_id = ? AND deleted = 0`)
      .all(accountId) as Array<{ id: string; name: string }>;

    const removedNames: string[] = [];
    const affectedLeadIdSet = new Set<number>();
    const markDeletedStmt = db.prepare(
      `UPDATE wa_labels SET deleted = 1, updated_at = datetime('now') WHERE account_id = ? AND id = ?`
    );

    db.exec("BEGIN");
    try {
      for (const row of activeRows) {
        if (snapshotLabelIds.has(row.id)) continue;
        markDeletedStmt.run(accountId, row.id);
        removedNames.push(row.name);
        const affected = this.purgeLabelAssignments(accountId, row.id);
        for (const leadId of affected) {
          affectedLeadIdSet.add(leadId);
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    return {
      removedLabels: removedNames.length,
      removedNames,
      affectedLeadIds: Array.from(affectedLeadIdSet),
    };
  },

  sweepPendingChatLabelsForAccount(accountId: number): number[] {
    const db = getDb();
    const pendingMatches = db
      .prepare(
        `SELECT l.id as lead_id, w.label_id
         FROM wa_chat_labels w
         JOIN leads l ON l.account_id = w.account_id AND l.jid = w.chat_key
         LEFT JOIN wa_labels wl ON wl.id = w.label_id AND wl.account_id = w.account_id
         LEFT JOIN lead_labels ll ON ll.lead_id = l.id AND ll.label_id = w.label_id
         WHERE w.account_id = ? AND ll.lead_id IS NULL AND (wl.deleted IS NULL OR wl.deleted = 0)
         UNION
         SELECT l.id as lead_id, w.label_id
         FROM wa_chat_labels w
         JOIN leads l ON l.account_id = w.account_id AND l.phone = w.chat_key
         LEFT JOIN wa_labels wl ON wl.id = w.label_id AND wl.account_id = w.account_id
         LEFT JOIN lead_labels ll ON ll.lead_id = l.id AND ll.label_id = w.label_id
         WHERE w.account_id = ? AND w.chat_key != '' AND l.phone != '' AND ll.lead_id IS NULL AND (wl.deleted IS NULL OR wl.deleted = 0)
         UNION
         SELECT lid_map.lead_id as lead_id, w.label_id
         FROM wa_chat_labels w
         JOIN lead_lids lid_map ON lid_map.account_id = w.account_id AND lid_map.lid = w.chat_key
         LEFT JOIN wa_labels wl ON wl.id = w.label_id AND wl.account_id = w.account_id
         LEFT JOIN lead_labels ll ON ll.lead_id = lid_map.lead_id AND ll.label_id = w.label_id
         WHERE w.account_id = ? AND ll.lead_id IS NULL AND (wl.deleted IS NULL OR wl.deleted = 0)`
      )
      .all(accountId, accountId, accountId) as Array<{ lead_id: number; label_id: string }>;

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

