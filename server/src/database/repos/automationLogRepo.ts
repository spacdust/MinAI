import { getDb } from "../db.js";
import { settingsRepo } from "./settingsRepo.js";
import { attachLabelsToLeads, buildSentAtCondition, normalizeIndoPhone } from "./shared.js";
import type { LeadStatus, MetricsDateRange, SenderType, WaLabel } from "./types.js";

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
        `WITH candidate_leads AS (
           SELECT
             l.id,
             l.phone,
             l.avatar_url,
             COALESCE(NULLIF(trim(l.custom_name), ''), NULLIF(trim(l.push_name), ''), l.phone) as customer_name,
             l.status,
             l.is_paused,
             l.followup_paused,
             l.followup_step,
             l.last_followup_at,
             l.last_message_at,
             (SELECT m.id FROM messages m WHERE m.lead_id = l.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) as last_msg_id
           FROM leads l
           WHERE l.account_id = ?
             AND l.status IN ('NEW_LEAD', 'ASKING', 'INTERESTED', 'CLOSING')
             AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.lead_id = l.id AND o.status != 'CANCELLED')
           ORDER BY l.last_message_at DESC
           LIMIT 2000
         )
         SELECT
           c.id, c.phone, c.avatar_url, c.customer_name, c.status, c.is_paused,
           c.followup_paused, c.followup_step, c.last_followup_at, c.last_message_at,
           m.sender_type as last_sender,
           substr(m.content, 1, 140) as last_message_preview
         FROM candidate_leads c
         JOIN messages m ON m.id = c.last_msg_id
         ORDER BY c.last_message_at DESC`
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

