import { DEFAULT_ACCOUNT_SETTINGS, GLOBAL_SETTING_KEYS, getDb } from "../db.js";
import type { Account } from "./types.js";

export const accountRepo = {
  list(): Account[] {
    return getDb()
      .prepare(`SELECT * FROM accounts ORDER BY id ASC`)
      .all() as unknown as Account[];
  },

  findById(id: number): Account | undefined {
    return getDb()
      .prepare(`SELECT * FROM accounts WHERE id = ?`)
      .get(id) as Account | undefined;
  },

  create(
    name: string,
    options?: { mode?: "fresh" | "copy"; copyFromAccountId?: number }
  ): Account {
    const db = getDb();
    const cleanName = name.trim() || "Nomor Baru";
    const info = db
      .prepare(`INSERT INTO accounts (name) VALUES (?)`)
      .run(cleanName);
    const id = Number(info.lastInsertRowid);

    const seedStmt = db.prepare(
      `INSERT OR IGNORE INTO account_settings (account_id, key, value) VALUES (?, ?, ?)`
    );

    if (options?.mode === "copy" && options.copyFromAccountId) {
      const sourceRows = db
        .prepare(`SELECT key, value FROM account_settings WHERE account_id = ?`)
        .all(options.copyFromAccountId) as Array<{ key: string; value: string }>;
      for (const row of sourceRows) {
        if (!GLOBAL_SETTING_KEYS.has(row.key)) {
          seedStmt.run(id, row.key, row.value);
        }
      }
      // Lengkapi key default jika ada yang belum ada di akun sumber
      for (const [k, v] of Object.entries(DEFAULT_ACCOUNT_SETTINGS)) {
        seedStmt.run(id, k, v);
      }
    } else {
      const freshOverrides: Record<string, string> = {
        ...DEFAULT_ACCOUNT_SETTINGS,
        auto_followup_enabled: "false",
        auto_followup_rules: "[]",
        auto_crm_enabled: "false",
        auto_crm_rules: "[]",
        auto_labeling_rules: "[]",
        auto_save_contact_enabled: "false",
        auto_save_contact_format: "{nama}",
      };
      for (const [k, v] of Object.entries(freshOverrides)) {
        seedStmt.run(id, k, v);
      }
    }

    return this.findById(id)!;
  },

  rename(id: number, name: string): Account | undefined {
    const cleanName = name.trim();
    if (!cleanName) return this.findById(id);
    getDb()
      .prepare(`UPDATE accounts SET name = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(cleanName, id);
    return this.findById(id);
  },

  copySettings(sourceAccountId: number, targetAccountId: number): number {
    const db = getDb();
    if (!this.findById(sourceAccountId) || !this.findById(targetAccountId)) {
      throw new Error("Akun sumber atau tujuan tidak ditemukan");
    }
    const sourceRows = db
      .prepare(`SELECT key, value FROM account_settings WHERE account_id = ?`)
      .all(sourceAccountId) as Array<{ key: string; value: string }>;

    const upsertStmt = db.prepare(
      `INSERT INTO account_settings (account_id, key, value, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(account_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    );

    let copied = 0;
    for (const row of sourceRows) {
      if (GLOBAL_SETTING_KEYS.has(row.key)) continue;
      upsertStmt.run(targetAccountId, row.key, row.value);
      copied += 1;
    }
    return copied;
  },

  deleteById(id: number): boolean {
    const db = getDb();
    const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM accounts`).get() as { cnt: number };
    if (Number(countRow?.cnt ?? 0) <= 1) {
      throw new Error("Minimal harus ada 1 akun WhatsApp aktif.");
    }
    const existing = this.findById(id);
    if (!existing) return false;

    db.exec("BEGIN");
    try {
      db.prepare(`DELETE FROM automation_logs WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM crm_contacts WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM wa_chat_labels WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM lead_lids WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM lead_labels WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM wa_labels WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM orders WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM messages WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM leads WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM wa_auth_state WHERE account_id = ?`).run(id);
      db.prepare(`DELETE FROM account_settings WHERE account_id = ?`).run(id);
      const res = db.prepare(`DELETE FROM accounts WHERE id = ?`).run(id);
      db.exec("COMMIT");
      return Number(res.changes ?? 0) > 0;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  },
};
