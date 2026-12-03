import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (!dbInstance) {
    throw new Error("Database not initialized. Call initDatabase() first.");
  }
  return dbInstance;
}

export function initDatabase(): DatabaseSync {
  if (dbInstance) return dbInstance;

  const dataDir = path.join(env.rootDir, "data");
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const dbPath = path.join(dataDir, "bot.db");
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jid TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL,
      push_name TEXT,
      custom_name TEXT,
      avatar_url TEXT,
      ad_source TEXT,
      ad_title TEXT,
      status TEXT NOT NULL DEFAULT 'NEW_LEAD',
      is_paused INTEGER NOT NULL DEFAULT 0,
      paused_until TEXT,
      contact_saved_at TEXT,
      followup_step INTEGER NOT NULL DEFAULT 0,
      last_followup_at TEXT,
      last_message_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id INTEGER NOT NULL,
      wa_message_id TEXT,
      sender_type TEXT NOT NULL CHECK (sender_type IN ('customer', 'bot', 'admin')),
      message_type TEXT NOT NULL DEFAULT 'text',
      content TEXT NOT NULL,
      media_url TEXT,
      media_mime TEXT,
      media_name TEXT,
      tokens_used INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_messages_lead_id ON messages(lead_id, id);
    CREATE INDEX IF NOT EXISTS idx_messages_wa_id ON messages(wa_message_id);

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id INTEGER NOT NULL,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      items_summary TEXT NOT NULL,
      notes TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONFIRMED', 'CANCELLED')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bot_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS wa_labels (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS lead_labels (
      lead_id INTEGER NOT NULL,
      label_id TEXT NOT NULL,
      PRIMARY KEY (lead_id, label_id),
      FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE,
      FOREIGN KEY (label_id) REFERENCES wa_labels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS crm_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phone TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'order',
      lead_id INTEGER,
      last_order_at TEXT NOT NULL DEFAULT (datetime('now')),
      crm_step INTEGER NOT NULL DEFAULT 0,
      last_crm_at TEXT,
      crm_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const leadCols = db.prepare(`PRAGMA table_info(leads)`).all() as Array<{ name: string }>;
  if (!leadCols.some((c) => c.name === "custom_name")) {
    db.exec(`ALTER TABLE leads ADD COLUMN custom_name TEXT`);
  }
  if (!leadCols.some((c) => c.name === "avatar_url")) {
    db.exec(`ALTER TABLE leads ADD COLUMN avatar_url TEXT`);
  }
  if (!leadCols.some((c) => c.name === "contact_saved_at")) {
    db.exec(`ALTER TABLE leads ADD COLUMN contact_saved_at TEXT`);
  }
  if (!leadCols.some((c) => c.name === "followup_step")) {
    db.exec(`ALTER TABLE leads ADD COLUMN followup_step INTEGER NOT NULL DEFAULT 0`);
  }
  if (!leadCols.some((c) => c.name === "last_followup_at")) {
    db.exec(`ALTER TABLE leads ADD COLUMN last_followup_at TEXT`);
  }

  const msgCols = db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>;
  if (!msgCols.some((c) => c.name === "message_type")) {
    db.exec(`ALTER TABLE messages ADD COLUMN message_type TEXT NOT NULL DEFAULT 'text'`);
  }
  if (!msgCols.some((c) => c.name === "media_url")) {
    db.exec(`ALTER TABLE messages ADD COLUMN media_url TEXT`);
  }
  if (!msgCols.some((c) => c.name === "media_mime")) {
    db.exec(`ALTER TABLE messages ADD COLUMN media_mime TEXT`);
  }
  if (!msgCols.some((c) => c.name === "media_name")) {
    db.exec(`ALTER TABLE messages ADD COLUMN media_name TEXT`);
  }

  const defaults: Record<string, string> = {
    bot_enabled: "true",
    sync_full_history: "true",
    fb_auto_detect: "true",
    auto_use_customer_phone: "true",
    auto_handover_on_order: "true",
    auto_escalate_unknown: "true",
    auto_escalate_non_text: "true",
    auto_save_contact_enabled: "false",
    auto_save_contact_trigger: "on_order",
    auto_save_contact_format: "SD - {nama}",
    auto_save_contact_addressbook: "true",
    auto_followup_enabled: "false",
    auto_followup_rules: JSON.stringify([
      {
        id: "layer-1",
        delayMinutes: 30,
        message: "Halo Kak {nama} 😊 Ada yang masih ingin ditanyakan atau mau lanjut pesan?",
      },
      {
        id: "layer-2",
        delayMinutes: 180,
        message: "Halo Kak {nama}, stoknya hari ini masih ready ya. Kalau mau dikirim hari ini boleh kabari aja 🙏🏻",
      },
    ]),
    debounce_ms: String(env.debounceMs),
    auto_pause_enabled: "true",
    auto_pause_minutes: String(env.autoPauseMinutes),
    send_cooldown_enabled: "true",
    send_cooldown_seconds: "3",
    followup_cooldown_seconds: "8",
    auto_crm_enabled: "false",
    auto_crm_cooldown_seconds: "12",
    auto_crm_hours_enabled: "true",
    auto_crm_start_time: "08:00",
    auto_crm_end_time: "21:00",
    auto_label_on_order_name: "",
    auto_crm_require_label: "",
    auto_crm_apply_label_name: "",
    auto_labeling_rules: "[]",
    auto_crm_rules: JSON.stringify([
      {
        id: "crm-1",
        delayDays: 1,
        mode: "manual",
        message: "Halo Kak {nama} 😊 Paket duriannya sudah sampai dengan baik? Semoga suka ya Kak! 🙏🏻",
      },
      {
        id: "crm-2",
        delayDays: 5,
        mode: "manual",
        message: "Halo Kak {nama}, stok durian kupas hari ini lagi bagus banget loh 🍈 Kalau mau repeat order kabari aja ya Kak!",
      },
      {
        id: "crm-3",
        delayDays: 15,
        mode: "manual",
        message: "Halo Kak {nama} 😊 Sudah 2 mingguan nih sejak order terakhir, ada rencana mau order durian lagi untuk keluarga?",
      },
      {
        id: "crm-4",
        delayDays: 30,
        mode: "manual",
        message: "Halo Kak {nama}, kangen durian kupas Super Montong? Hari ini ready kirim Same Day & masih free ongkir Jabodetabek ya Kak 🚚✨",
      },
    ]),
    llm_use_default_key: "true",
    llm_api_key: "",
    llm_base_url: "https://api.deepseek.com",
    llm_model: env.deepseekModel,
  };

  const insertDefault = db.prepare(
    `INSERT OR IGNORE INTO bot_settings (key, value) VALUES (?, ?)`
  );
  for (const [key, value] of Object.entries(defaults)) {
    insertDefault.run(key, value);
  }

  dbInstance = db;
  logger.info({ dbPath }, "SQLite database initialized");
  return db;
}
