import { getDb } from "../db.js";
import type { HistorySyncContactInput, HistorySyncMessageInput } from "./types.js";

export type ClearDataScope = "all" | "non_crm" | "non_crm_messages_only" | "history_chat";

const NON_CRM_LEAD_PREDICATE = `
  leads.account_id = ?
  AND leads.status != 'WHITELIST'
  AND NOT (
    leads.status = 'CRM_NEED_HUMAN'
    OR EXISTS (
      SELECT 1 FROM crm_contacts cc
      WHERE cc.account_id = leads.account_id
        AND (cc.lead_id = leads.id OR (leads.phone != '' AND cc.phone = leads.phone))
    )
  )
`;

function getLeadWhereClauseForScope(scope: ClearDataScope): string {
  if (scope === "all") return "leads.account_id = ?";
  if (scope === "history_chat") return `${NON_CRM_LEAD_PREDICATE} AND leads.status = 'HISTORY_CHAT'`;
  return NON_CRM_LEAD_PREDICATE;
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
       WHERE account_id = ?
         AND (
           jid = ?
           OR (? != '' AND phone = ?)
           OR id IN (SELECT lead_id FROM lead_lids WHERE account_id = ? AND lid = ?)
         )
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
      `INSERT INTO messages (account_id, lead_id, wa_message_id, sender_type, message_type, content, media_url, media_mime, media_name, tokens_used, quoted_wa_message_id, quoted_sender, quoted_content, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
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
        const existing = findLeadStmt.get(accountId, c.jid, c.phone, c.phone, accountId, c.jid, c.jid) as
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

        let lead = findLeadStmt.get(accountId, m.jid, m.phone, m.phone, accountId, m.jid, m.jid) as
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
          m.mediaUrl ?? null,
          m.mediaMime ?? null,
          m.mediaName ?? null,
          m.quotedWaMessageId ?? null,
          m.quotedSender ?? null,
          m.quotedContent ?? null,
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

  previewClearContactsAndChats(
    accountId = 1,
    scope: ClearDataScope = "all"
  ): {
    scope: ClearDataScope;
    leadsCount: number;
    messagesCount: number;
    protectedCrmCount: number;
  } {
    const db = getDb();
    const whereClause = getLeadWhereClauseForScope(scope);
    const leadIdsSql = `SELECT leads.id FROM leads WHERE ${whereClause}`;

    const leadsRow =
      scope === "non_crm_messages_only"
        ? { cnt: 0 }
        : (db.prepare(`SELECT COUNT(*) as cnt FROM leads WHERE ${whereClause}`).get(accountId) as { cnt: number });
    const msgsRow =
      scope === "all"
        ? (db.prepare(`SELECT COUNT(*) as cnt FROM messages WHERE account_id = ?`).get(accountId) as { cnt: number })
        : (db
            .prepare(`SELECT COUNT(*) as cnt FROM messages WHERE account_id = ? AND lead_id IN (${leadIdsSql})`)
            .get(accountId, accountId) as { cnt: number });
    const crmRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM crm_contacts WHERE account_id = ?`)
      .get(accountId) as { cnt: number };

    return {
      scope,
      leadsCount: Number(leadsRow?.cnt ?? 0),
      messagesCount: Number(msgsRow?.cnt ?? 0),
      protectedCrmCount: Number(crmRow?.cnt ?? 0),
    };
  },

  clearContactsAndChats(
    accountId = 1,
    scope: ClearDataScope = "all"
  ): { scope: ClearDataScope; leadsDeleted: number; messagesDeleted: number } {
    const db = getDb();
    db.exec("BEGIN");
    try {
      if (scope === "all") {
        const msgRes = db.prepare(`DELETE FROM messages WHERE account_id = ?`).run(accountId);
        db.prepare(`DELETE FROM lead_labels WHERE account_id = ?`).run(accountId);
        db.prepare(`DELETE FROM lead_lids WHERE account_id = ?`).run(accountId);
        db.prepare(`DELETE FROM wa_chat_labels WHERE account_id = ?`).run(accountId);
        db.prepare(`UPDATE crm_contacts SET lead_id = NULL WHERE account_id = ? AND lead_id IS NOT NULL`).run(accountId);
        const leadRes = db.prepare(`DELETE FROM leads WHERE account_id = ?`).run(accountId);
        db.exec("COMMIT");
        return {
          scope,
          leadsDeleted: Number(leadRes.changes ?? 0),
          messagesDeleted: Number(msgRes.changes ?? 0),
        };
      }

      const whereClause = getLeadWhereClauseForScope(scope);
      const targetLeads = db
        .prepare(`SELECT id, jid, phone FROM leads WHERE ${whereClause}`)
        .all(accountId) as Array<{ id: number; jid: string; phone: string }>;

      if (targetLeads.length === 0) {
        db.exec("COMMIT");
        return { scope, leadsDeleted: 0, messagesDeleted: 0 };
      }

      const leadIdsSql = `SELECT leads.id FROM leads WHERE ${whereClause}`;
      const msgRes = db
        .prepare(`DELETE FROM messages WHERE account_id = ? AND lead_id IN (${leadIdsSql})`)
        .run(accountId, accountId);

      if (scope === "non_crm_messages_only") {
        db.exec("COMMIT");
        return {
          scope,
          leadsDeleted: 0,
          messagesDeleted: Number(msgRes.changes ?? 0),
        };
      }

      db.prepare(`DELETE FROM lead_labels WHERE account_id = ? AND lead_id IN (${leadIdsSql})`).run(
        accountId,
        accountId
      );
      db.prepare(`DELETE FROM lead_lids WHERE account_id = ? AND lead_id IN (${leadIdsSql})`).run(
        accountId,
        accountId
      );
      const delWaLabelStmt = db.prepare(
        `DELETE FROM wa_chat_labels WHERE account_id = ? AND (chat_key = ? OR (? != '' AND chat_key = ?))`
      );
      for (const lead of targetLeads) {
        delWaLabelStmt.run(accountId, lead.jid, lead.phone, lead.phone);
      }
      const leadRes = db.prepare(`DELETE FROM leads WHERE ${whereClause}`).run(accountId);
      db.exec("COMMIT");
      return {
        scope,
        leadsDeleted: Number(leadRes.changes ?? 0),
        messagesDeleted: Number(msgRes.changes ?? 0),
      };
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  },
};
