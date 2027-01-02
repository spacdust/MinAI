import { getDb } from "../db.js";
import { automationLogRepo } from "./automationLogRepo.js";
import { settingsRepo } from "./settingsRepo.js";
import type { Message, MessageType, SenderType } from "./types.js";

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
    costUsd?: number;
    createdAt?: string | null;
    quotedWaMessageId?: string | null;
    quotedSender?: string | null;
    quotedContent?: string | null;
    automationChannel?: "followup" | "crm" | "broadcast" | null;
  }): Message {
    const db = getDb();
    const leadRow = db.prepare(`SELECT account_id FROM leads WHERE id = ?`).get(input.leadId) as
      | { account_id: number }
      | undefined;
    const accountId = input.accountId ?? leadRow?.account_id ?? 1;
    const result = db
      .prepare(
        `INSERT INTO messages (account_id, lead_id, wa_message_id, sender_type, message_type, content, media_url, media_mime, media_name, tokens_used, cost_usd, quoted_wa_message_id, quoted_sender, quoted_content, automation_channel, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`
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
        input.tokensUsed ?? 0,
        input.costUsd ?? 0,
        input.quotedWaMessageId ?? null,
        input.quotedSender ?? null,
        input.quotedContent ?? null,
        input.automationChannel ?? null,
        input.createdAt ?? null
      );

    if (input.senderType !== "bot") {
      const shouldResetFollowUp =
        settingsRepo.get("followup_reset_on_customer_reply", accountId) !== "false";

      if (shouldResetFollowUp) {
        db.prepare(
          `UPDATE leads
           SET last_message_at = datetime('now'),
               followup_step = 0,
               last_followup_at = NULL,
               is_unread = CASE WHEN ? = 'admin' THEN 0 ELSE is_unread END
           WHERE id = ?`
        ).run(input.senderType, input.leadId);
      } else {
        db.prepare(
          `UPDATE leads
           SET last_message_at = datetime('now'),
               is_unread = CASE WHEN ? = 'admin' THEN 0 ELSE is_unread END
           WHERE id = ?`
        ).run(input.senderType, input.leadId);
      }
      if (input.senderType === "customer") {
        automationLogRepo.markRepliedForLead(input.leadId);
      }
    } else {
      db.prepare(`UPDATE leads SET last_message_at = datetime('now'), is_unread = 0 WHERE id = ?`).run(
        input.leadId
      );
    }

    return db
      .prepare(`SELECT * FROM messages WHERE id = ?`)
      .get(Number(result.lastInsertRowid)) as unknown as Message;
  },

  findById(id: number): Message | undefined {
    return getDb().prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as Message | undefined;
  },

  resolveSiblingLeadIds(leadId: number): number[] {
    const db = getDb();
    const lead = db
      .prepare(`SELECT id, account_id, jid, phone FROM leads WHERE id = ?`)
      .get(leadId) as
      | { id: number; account_id: number; jid: string; phone: string }
      | undefined;
    if (!lead) return [leadId];
    const cleanPhone = (lead.phone ?? "").replace(/\D/g, "");
    if (lead.jid.endsWith("@g.us") || cleanPhone.length < 7) {
      return [leadId];
    }
    const rows = db
      .prepare(
        `SELECT id FROM leads WHERE account_id = ? AND phone = ? AND jid NOT LIKE '%@g.us'`
      )
      .all(lead.account_id ?? 1, lead.phone) as Array<{ id: number }>;
    if (rows.length <= 1) return [leadId];
    return rows.map((r) => r.id);
  },

  listByLeadId(leadId: number, limit = 150): Message[] {
    return this.listPageByLeadId(leadId, { limit }).messages;
  },

  listPageByLeadId(
    leadId: number,
    opts?: { limit?: number; beforeId?: number }
  ): { messages: Message[]; hasMore: boolean; total: number } {
    const safeLimit = Math.min(500, Math.max(1, Math.floor(Number(opts?.limit ?? 150) || 150)));
    const siblingIds = this.resolveSiblingLeadIds(leadId);
    const placeholders = siblingIds.map(() => "?").join(", ");
    const db = getDb();
    const totalRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM messages WHERE lead_id IN (${placeholders})`)
      .get(...siblingIds) as { cnt: number };
    const total = Number(totalRow?.cnt ?? 0);

    let cursorClause = "";
    const cursorParams: Array<string | number> = [];
    const beforeId = Number(opts?.beforeId ?? 0);
    if (Number.isInteger(beforeId) && beforeId > 0) {
      const anchor = db
        .prepare(
          `SELECT id, created_at FROM messages
           WHERE id = ? AND lead_id IN (${placeholders})
           LIMIT 1`
        )
        .get(beforeId, ...siblingIds) as { id: number; created_at: string } | undefined;
      if (!anchor) {
        return { messages: [], hasMore: false, total };
      }
      cursorClause = `AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))`;
      cursorParams.push(anchor.created_at, anchor.created_at, anchor.id);
    }

    const rows = db
      .prepare(
        `SELECT m.*,
           COALESCE(
             m.automation_channel,
             (SELECT al.channel FROM automation_logs al WHERE al.message_id = m.id ORDER BY al.id DESC LIMIT 1)
           ) AS automation_channel,
           (SELECT al.layer FROM automation_logs al WHERE al.message_id = m.id ORDER BY al.id DESC LIMIT 1) AS automation_layer
         FROM messages m
         WHERE m.lead_id IN (${placeholders})
         ${cursorClause}
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?`
      )
      .all(...siblingIds, ...cursorParams, safeLimit + 1) as unknown as Message[];
    const hasMore = rows.length > safeLimit;
    const sliced = hasMore ? rows.slice(0, safeLimit) : rows;
    return { messages: sliced.reverse(), hasMore, total };
  },

  getRecentForContext(leadId: number, limit = 20): Message[] {
    const siblingIds = this.resolveSiblingLeadIds(leadId);
    const placeholders = siblingIds.map(() => "?").join(", ");
    const rows = getDb()
      .prepare(
        `SELECT * FROM messages WHERE lead_id IN (${placeholders}) AND is_deleted = 0 ORDER BY created_at DESC, id DESC LIMIT ?`
      )
      .all(...siblingIds, limit) as unknown as Message[];
    return rows.reverse();
  },

  listOldestAnchorsByLeadId(
    leadId: number,
    limit = 20
  ): Array<{ wa_message_id: string; sender_type: string; created_at: string }> {
    const siblingIds = this.resolveSiblingLeadIds(leadId);
    const placeholders = siblingIds.map(() => "?").join(", ");
    return getDb()
      .prepare(
        `SELECT wa_message_id, sender_type, created_at
         FROM messages
         WHERE lead_id IN (${placeholders}) AND wa_message_id IS NOT NULL AND wa_message_id != ''
         ORDER BY created_at ASC, id ASC
         LIMIT ?`
      )
      .all(...siblingIds, limit) as Array<{
      wa_message_id: string;
      sender_type: string;
      created_at: string;
    }>;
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

  updateContent(id: number, content: string, markEdited = false): Message | undefined {
    const db = getDb();
    if (markEdited) {
      db.prepare(`UPDATE messages SET content = ?, edited_at = datetime('now') WHERE id = ?`).run(
        content,
        id
      );
    } else {
      db.prepare(`UPDATE messages SET content = ? WHERE id = ?`).run(content, id);
    }
    return db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as Message | undefined;
  },

  markDeleted(id: number): Message | undefined {
    const db = getDb();
    db.prepare(
      `UPDATE messages SET is_deleted = 1, content = 'Pesan ini telah ditarik', media_url = NULL WHERE id = ?`
    ).run(id);
    return db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as Message | undefined;
  },

  updateContentByWaId(waMessageId: string, accountId: number, content: string): Message | undefined {
    const existing = this.findByWaMessageId(waMessageId, accountId);
    if (!existing) return undefined;
    return this.updateContent(existing.id, content, true);
  },

  markDeletedByWaId(waMessageId: string, accountId: number): Message | undefined {
    const existing = this.findByWaMessageId(waMessageId, accountId);
    if (!existing) return undefined;
    return this.markDeleted(existing.id);
  },

  updateAckByWaId(waMessageId: string, accountId: number, ack: number): Message | undefined {
    const existing = this.findByWaMessageId(waMessageId, accountId);
    if (!existing) return undefined;
    const safeAck = Math.max(0, Math.min(3, Math.floor(ack)));
    getDb()
      .prepare(
        `UPDATE messages
         SET wa_ack = MAX(COALESCE(wa_ack, 0), ?)
         WHERE id = ?`
      )
      .run(safeAck, existing.id);
    return this.findById(existing.id);
  },

  upsertReactionByWaId(
    waMessageId: string,
    accountId: number,
    actor: string,
    emoji: string
  ): Message | undefined {
    const existing = this.findByWaMessageId(waMessageId, accountId);
    if (!existing || existing.is_deleted) return undefined;
    let list: Array<{ actor: string; emoji: string }> = [];
    if (existing.reactions_json) {
      try {
        const parsed = JSON.parse(existing.reactions_json);
        if (Array.isArray(parsed)) {
          list = parsed.filter(
            (r): r is { actor: string; emoji: string } =>
              Boolean(r) && typeof r.actor === "string" && typeof r.emoji === "string"
          );
        }
      } catch {
        list = [];
      }
    }
    const cleanActor = actor.trim() || "unknown";
    const cleanEmoji = emoji.trim();
    const filtered = list.filter((r) => r.actor !== cleanActor);
    if (cleanEmoji) {
      filtered.push({ actor: cleanActor, emoji: cleanEmoji });
    }
    const nextJson = filtered.length > 0 ? JSON.stringify(filtered) : null;
    getDb()
      .prepare(`UPDATE messages SET reactions_json = ? WHERE id = ?`)
      .run(nextJson, existing.id);
    return this.findById(existing.id);
  },

  searchGlobal(
    accountId: number,
    query: string,
    limit = 40
  ): Array<{
    id: number;
    lead_id: number;
    sender_type: string;
    content: string;
    created_at: string;
    custom_name: string | null;
    push_name: string | null;
    phone: string;
    avatar_url: string | null;
  }> {
    const clean = query.trim();
    if (!clean) return [];
    const escaped = clean.replace(/[\\%_]/g, "\\$&");
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    return getDb()
      .prepare(
        `SELECT m.id, m.lead_id, m.sender_type, m.content, m.created_at,
                l.custom_name, l.push_name, l.phone, l.avatar_url
         FROM messages m
         INNER JOIN leads l ON l.id = m.lead_id
         WHERE m.account_id = ?
           AND COALESCE(m.is_deleted, 0) = 0
           AND m.content LIKE ? ESCAPE '\\'
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?`
      )
      .all(accountId, `%${escaped}%`, safeLimit) as Array<{
      id: number;
      lead_id: number;
      sender_type: string;
      content: string;
      created_at: string;
      custom_name: string | null;
      push_name: string | null;
      phone: string;
      avatar_url: string | null;
    }>;
  },

  hasRecentAdminReply(leadId: number, withinMinutes = 15): boolean {
    const mins = Math.max(1, Math.floor(withinMinutes));
    const row = getDb()
      .prepare(
        `SELECT 1 as ok
         FROM messages
         WHERE lead_id = ?
           AND sender_type = 'admin'
           AND COALESCE(is_deleted, 0) = 0
           AND created_at >= datetime('now', '-' || ? || ' minutes')
         LIMIT 1`
      )
      .get(leadId, mins) as { ok: number } | undefined;
    return Boolean(row?.ok);
  },

  hasBotOrAdminReply(leadId: number): boolean {
    const row = getDb()
      .prepare(
        `SELECT 1 as ok
         FROM messages
         WHERE lead_id = ?
           AND sender_type IN ('bot', 'admin')
           AND COALESCE(is_deleted, 0) = 0
         LIMIT 1`
      )
      .get(leadId) as { ok: number } | undefined;
    return Boolean(row?.ok);
  },
};
