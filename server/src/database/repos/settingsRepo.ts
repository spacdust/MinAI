import { env } from "../../config/env.js";
import { DEFAULT_ACCOUNT_SETTINGS, GLOBAL_SETTING_KEYS, getDb } from "../db.js";
import { normalizeIndoPhone } from "./shared.js";

export const settingsRepo = {
  getAll(accountId = 1): Record<string, string> {
    const db = getDb();
    const globalRows = db
      .prepare(`SELECT key, value FROM bot_settings`)
      .all() as unknown as Array<{ key: string; value: string }>;
    const accountRows = db
      .prepare(`SELECT key, value FROM account_settings WHERE account_id = ?`)
      .all(accountId) as unknown as Array<{ key: string; value: string }>;

    const merged: Record<string, string> = { ...DEFAULT_ACCOUNT_SETTINGS };
    for (const r of globalRows) {
      if (GLOBAL_SETTING_KEYS.has(r.key)) {
        merged[r.key] = r.value;
      }
    }
    for (const r of accountRows) {
      if (!GLOBAL_SETTING_KEYS.has(r.key)) {
        merged[r.key] = r.value;
      }
    }
    return merged;
  },

  get(key: string, accountId = 1): string | undefined {
    const db = getDb();
    if (GLOBAL_SETTING_KEYS.has(key)) {
      const row = db
        .prepare(`SELECT value FROM bot_settings WHERE key = ?`)
        .get(key) as { value: string } | undefined;
      return row?.value;
    }
    const row = db
      .prepare(`SELECT value FROM account_settings WHERE account_id = ? AND key = ?`)
      .get(accountId, key) as { value: string } | undefined;
    if (row !== undefined) return row.value;
    return DEFAULT_ACCOUNT_SETTINGS[key];
  },

  getAutoPauseMinutes(accountId = 1): number | undefined {
    if (this.get("auto_pause_enabled", accountId) === "false") return undefined;
    if (this.get("auto_pause_permanent", accountId) === "true") return undefined;
    const mins = Number(this.get("auto_pause_minutes", accountId) ?? 60);
    return Number.isFinite(mins) && mins > 0 ? mins : 60;
  },

  getTimezoneOffsetHours(accountId = 1): number {
    const raw = Number(this.get("timezone_offset_hours", accountId) ?? 7);
    if (!Number.isFinite(raw)) return 7;
    return Math.max(-12, Math.min(14, Math.round(raw)));
  },

  getLlmParams(accountId = 1): {
    temperature: number;
    maxTokens: number;
    followUpMaxTokens: number;
    contextMessages: number;
    crmContextMessages: number;
  } {
    const rawTemp = Number(this.get("llm_temperature", accountId) ?? 0.4);
    const rawMax = Number(this.get("llm_max_tokens", accountId) ?? 1500);
    const rawFuMax = Number(this.get("llm_followup_max_tokens", accountId) ?? 800);
    const rawCtx = Number(this.get("llm_context_messages", accountId) ?? 14);
    const rawCrmCtx = Number(this.get("llm_crm_context_messages", accountId) ?? 10);
    return {
      temperature: Number.isFinite(rawTemp) ? Math.min(1.5, Math.max(0, rawTemp)) : 0.4,
      maxTokens: Number.isFinite(rawMax) ? Math.min(8000, Math.max(100, Math.round(rawMax))) : 1500,
      followUpMaxTokens: Number.isFinite(rawFuMax)
        ? Math.min(4000, Math.max(60, Math.round(rawFuMax)))
        : 800,
      contextMessages: Number.isFinite(rawCtx)
        ? Math.min(50, Math.max(4, Math.round(rawCtx)))
        : 14,
      crmContextMessages: Number.isFinite(rawCrmCtx)
        ? Math.min(30, Math.max(2, Math.round(rawCrmCtx)))
        : 10,
    };
  },

  getAdminNotifyPhones(accountId = 1): string[] {
    const raw = (this.get("admin_notify_phones", accountId) ?? "").trim();
    if (raw) {
      const parsed = raw
        .split(/[\n,;]+/)
        .map((p) => normalizeIndoPhone(p))
        .filter((p) => p.length >= 8);
      if (parsed.length > 0) return Array.from(new Set(parsed));
    }
    return env.adminPhones;
  },

  set(key: string, value: string, accountId = 1): void {
    const db = getDb();
    if (GLOBAL_SETTING_KEYS.has(key)) {
      db.prepare(
        `INSERT INTO bot_settings (key, value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
      ).run(key, value);
      return;
    }
    db.prepare(
      `INSERT INTO account_settings (account_id, key, value, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(account_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).run(accountId, key, value);
  },
};
