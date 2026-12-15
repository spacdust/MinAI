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
    createdAt?: string | null;
    quotedWaMessageId?: string | null;
    quotedSender?: string | null;
    quotedContent?: string | null;
  }): Message {
    const db = getDb();
    const leadRow = db.prepare(`SELECT account_id FROM leads WHERE id = ?`).get(input.leadId) as
      | { account_id: number }
      | undefined;
    const accountId = input.accountId ?? leadRow?.account_id ?? 1;
    const result = db
      .prepare(
        `INSERT INTO messages (account_id, lead_id, wa_message_id, sender_type, message_type, content, media_url, media_mime, media_name, tokens_used, quoted_wa_message_id, quoted_sender, quoted_content, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`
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
        input.quotedWaMessageId ?? null,
        input.quotedSender ?? null,
        input.quotedContent ?? null,
        input.createdAt ?? null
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

  findById(id: number): Message | undefined {
    return getDb().prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as Message | undefined;
  },

  listByLeadId(leadId: number, limit = 150): Message[] {
    const rows = getDb()
      .prepare(`SELECT * FROM messages WHERE lead_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(leadId, limit) as unknown as Message[];
    return rows.reverse();
  },

  getRecentForContext(leadId: number, limit = 14): Message[] {
    const rows = getDb()
      .prepare(
        `SELECT * FROM messages WHERE lead_id = ? AND is_deleted = 0 ORDER BY created_at DESC, id DESC LIMIT ?`
      )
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
};
