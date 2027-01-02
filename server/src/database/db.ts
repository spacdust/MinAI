import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

let dbInstance: DatabaseSync | null = null;

export const GLOBAL_SETTING_KEYS = new Set([
  "llm_use_default_key",
  "llm_api_key",
  "llm_base_url",
  "llm_model",
  "llm_price_cache_hit_per_1m",
  "llm_price_input_per_1m",
  "llm_price_output_per_1m",
  "storage_auto_cleanup_enabled",
  "storage_media_retention_days",
  "storage_logs_retention_days",
  "storage_emergency_threshold_percent",
  "storage_max_incoming_media_mb",
]);

export const DEFAULT_ACCOUNT_SETTINGS: Record<string, string> = {
  bot_enabled: "true",
  crm_ai_enabled: "true",
  wa_engine: "",
  sync_full_history: "true",
  fb_auto_detect: "true",
  auto_use_customer_phone: "true",
  ai_greet_with_wa_name: "false",
  ai_name_call_mode: "full",
  auto_handover_on_order: "true",
  auto_escalate_unknown: "true",
  auto_escalate_non_text: "true",
  auto_escalate_location: "false",
  auto_escalate_silent: "true",
  ai_split_long_reply: "true",
  first_chat_template_enabled: "false",
  first_chat_followup_text: "Kakak di kecamatan mana? Biar {cs} cek jadwal kirimnya.",
  auto_save_contact_enabled: "false",
  auto_save_contact_trigger: "on_order",
  auto_save_contact_format: "CS - {nama}",
  auto_save_contact_addressbook: "true",
  auto_update_enabled: "true",
  auto_update_interval_minutes: "5",
  auto_followup_enabled: "false",
  auto_followup_hours_enabled: "true",
  auto_followup_start_time: "08:00",
  auto_followup_end_time: "21:00",
  followup_skip_labeled_leads: "false",
  followup_reset_on_customer_reply: "true",
  auto_followup_rules: JSON.stringify([
    {
      id: "layer-1",
      delayMinutes: 30,
      mode: "ai",
      message: "Halo Kak {nama} 😊 Ada yang masih ingin ditanyakan atau mau lanjut pesan?",
    },
    {
      id: "layer-2",
      delayMinutes: 180,
      mode: "manual",
      message: "Halo Kak {nama}, stoknya hari ini masih ready ya. Kalau mau dikirim hari ini boleh kabari aja 🙏🏻",
    },
  ]),
  debounce_ms: String(env.debounceMs),
  auto_pause_enabled: "true",
  auto_pause_minutes: String(env.autoPauseMinutes),
  auto_pause_permanent: "false",
  timezone_offset_hours: "7",
  admin_notify_phones: "",
  admin_notify_order_enabled: "true",
  admin_notify_crm_order_enabled: "true",
  admin_notify_escalation_enabled: "true",
  admin_notify_crm_escalation_enabled: "true",
  admin_notify_nontext_enabled: "true",
  admin_notify_crm_nontext_enabled: "true",
  admin_notify_template_order:
    "*[Order Masuk — Dialihkan ke Admin]*\nPemesan: {nama} ({phone})\nPesanan: {pesanan}\nAlamat: {alamat}",
  admin_notify_template_crm_order:
    "*[Order CRM (Repeat Order) — Dialihkan ke Admin]*\nPemesan: {nama} ({phone})\nPesanan: {pesanan}\nAlamat: {alamat}",
  admin_notify_template_escalation:
    "*[Eskalasi CS Bot]*\nCustomer: {nama} ({phone})\nAlasan: {alasan}\nBot otomatis dijeda untuk nomor ini.",
  admin_notify_template_crm_escalation:
    "*[Eskalasi CRM — Butuh Admin]*\nPelanggan CRM: {nama} ({phone})\nAlasan: {alasan}\nBot otomatis dijeda untuk nomor ini.",
  admin_notify_template_nontext:
    "*[Eskalasi Pesan Non-Teks]*\nCustomer: {nama} ({phone})\nPesan: {pesan}\nBot otomatis dijeda untuk nomor ini.",
  admin_notify_template_crm_nontext:
    "*[Eskalasi Pesan Non-Teks CRM]*\nPelanggan CRM: {nama} ({phone})\nPesan: {pesan}\nBot otomatis dijeda untuk nomor ini.",
  followup_pending_hold_seconds: "10",
  followup_allow_when_paused: "false",
  followup_send_after_admin_reply: "false",
  followup_ai_fallback_message:
    "Halo Kak {nama} 😊 Ada yang masih ingin ditanyakan atau mau lanjut pesan?",
  crm_ai_error_action: "crm_need_human",
  crm_ai_fallback_message:
    "Halo Kak {nama} 😊 Apa kabar? Ada yang bisa kami bantu atau ingin pesan lagi hari ini?",
  llm_temperature: "0.4",
  llm_max_tokens: "1500",
  llm_followup_max_tokens: "800",
  llm_context_messages: "20",
  llm_crm_context_messages: "10",
  auto_provision_standard_labels: "true",
  standard_wa_labels: "Order baru, Order Selesai, CRM, RO 1, RO 2, RO 3",
  order_completion_labels: "Order Selesai, RO 1, RO 2, RO 3",
  in_progress_order_labels: "Order baru, Orderan baru",
  auto_crm_max_days_age: "35",
  send_cooldown_enabled: "true",
  send_cooldown_seconds: "3",
  followup_cooldown_seconds: "8",
  background_batch_pause_enabled: "true",
  background_batch_size: "15",
  background_batch_pause_minutes: "4",
  auto_crm_enabled: "false",
  auto_crm_escalate_on_reply: "true",
  auto_crm_skip_need_human: "false",
  auto_crm_resume_ai: "false",
  auto_crm_repeat_order_mode: "confirm_existing",
  auto_crm_ro_layer_mode: "preserve",
  auto_crm_ai_rules_mode: "append",
  auto_crm_ai_guideline: "",
  auto_crm_custom_catalog_enabled: "false",
  auto_crm_custom_catalog_min_layer: "1",
  auto_crm_custom_catalog: "",
  auto_crm_custom_catalog_rules_json: "[]",
  broadcast_promo_catalog_enabled: "false",
  broadcast_promo_catalog: "",
  broadcast_promo_catalog_rules_json: "[]",
  broadcast_presets_json: "[]",
  broadcast_last_config_json: "{}",
  auto_crm_cooldown_seconds: "12",
  auto_crm_hours_enabled: "true",
  auto_crm_skip_sunday: "false",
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
      message: "Halo Kak {nama} 😊 Pesanannya sudah sampai dengan baik? Semoga suka ya Kak! 🙏🏻",
    },
    {
      id: "crm-2",
      delayDays: 5,
      mode: "manual",
      message: "Halo Kak {nama}, stok produk kami hari ini lagi ready & bagus banget loh ✨ Kalau mau repeat order kabari aja ya Kak!",
    },
    {
      id: "crm-3",
      delayDays: 15,
      mode: "manual",
      message: "Halo Kak {nama} 😊 Sudah 2 mingguan nih sejak order terakhir, ada rencana mau order lagi?",
    },
    {
      id: "crm-4",
      delayDays: 30,
      mode: "manual",
      message: "Halo Kak {nama}, kangen order produk kami? Hari ini ready kirim & ada promo menarik untuk pelanggan setia ya Kak 🚚✨",
    },
  ]),
  storage_auto_cleanup_enabled: "false",
  storage_media_retention_days: "30",
  storage_logs_retention_days: "14",
  storage_emergency_threshold_percent: "85",
  storage_max_incoming_media_mb: "0",
  admin_typing_presence_enabled: "true",
  inbox_confirm_pause_toggle: "true",
};

export function getDbFilePath(): string {
  const dataDir = path.join(env.rootDir, "data");
  return process.env.DB_PATH?.trim() || path.join(dataDir, "bot.db");
}

export function closeDatabase(): void {
  if (!dbInstance) return;
  try {
    dbInstance.close();
  } catch {
    // ignore close error
  }
  dbInstance = null;
}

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

  const dbPath = process.env.DB_PATH?.trim() || path.join(dataDir, "bot.db");
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA cache_size = -64000;
    PRAGMA temp_store = MEMORY;
    PRAGMA mmap_size = 268435456;

    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS account_settings (
      account_id INTEGER NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (account_id, key),
      FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
    );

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
      followup_paused INTEGER NOT NULL DEFAULT 0,
      crm_paused INTEGER NOT NULL DEFAULT 0,
      last_followup_at TEXT,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_unread INTEGER NOT NULL DEFAULT 0,
      broadcast_pending_reply INTEGER NOT NULL DEFAULT 0,
      broadcast_reply_mode TEXT DEFAULT 'ai',
      broadcast_promo_active INTEGER NOT NULL DEFAULT 0,
      broadcast_promo_catalog_id TEXT,
      broadcast_promo_expires_at TEXT,
      broadcast_promo_ai_guideline TEXT,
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
      cost_usd REAL DEFAULT 0,
      edited_at TEXT,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      quoted_wa_message_id TEXT,
      quoted_sender TEXT,
      quoted_content TEXT,
      wa_ack INTEGER NOT NULL DEFAULT 0,
      reactions_json TEXT,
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
      pause_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS automation_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL CHECK (channel IN ('followup', 'crm')),
      lead_id INTEGER,
      crm_contact_id INTEGER,
      phone TEXT NOT NULL DEFAULT '',
      layer INTEGER NOT NULL DEFAULT 1,
      mode TEXT NOT NULL DEFAULT 'manual',
      message_id INTEGER,
      sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      replied_at TEXT,
      converted_order_id INTEGER,
      FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_automation_logs_channel_sent ON automation_logs(channel, sent_at);
    CREATE INDEX IF NOT EXISTS idx_automation_logs_lead ON automation_logs(lead_id, replied_at);

    CREATE TABLE IF NOT EXISTS wa_chat_labels (
      account_id INTEGER NOT NULL DEFAULT 1,
      chat_key TEXT NOT NULL,
      label_id TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (account_id, chat_key, label_id)
    );
    CREATE INDEX IF NOT EXISTS idx_wa_chat_labels_key ON wa_chat_labels(account_id, chat_key);

    CREATE TABLE IF NOT EXISTS lead_lids (
      account_id INTEGER NOT NULL DEFAULT 1,
      lead_id INTEGER NOT NULL,
      lid TEXT NOT NULL,
      PRIMARY KEY (account_id, lead_id, lid),
      FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_lead_lids_lead ON lead_lids(account_id, lead_id);
  `);

  const leadCols = db.prepare(`PRAGMA table_info(leads)`).all() as Array<{ name: string }>;
  const msgEditCols = db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>;
  if (!msgEditCols.some((c) => c.name === "edited_at")) {
    db.exec(`ALTER TABLE messages ADD COLUMN edited_at TEXT`);
  }
  if (!msgEditCols.some((c) => c.name === "is_deleted")) {
    db.exec(`ALTER TABLE messages ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0`);
  }
  if (!msgEditCols.some((c) => c.name === "quoted_wa_message_id")) {
    db.exec(`ALTER TABLE messages ADD COLUMN quoted_wa_message_id TEXT`);
  }
  if (!msgEditCols.some((c) => c.name === "quoted_sender")) {
    db.exec(`ALTER TABLE messages ADD COLUMN quoted_sender TEXT`);
  }
  if (!msgEditCols.some((c) => c.name === "quoted_content")) {
    db.exec(`ALTER TABLE messages ADD COLUMN quoted_content TEXT`);
  }
  if (!msgEditCols.some((c) => c.name === "wa_ack")) {
    db.exec(`ALTER TABLE messages ADD COLUMN wa_ack INTEGER NOT NULL DEFAULT 0`);
  }
  if (!msgEditCols.some((c) => c.name === "reactions_json")) {
    db.exec(`ALTER TABLE messages ADD COLUMN reactions_json TEXT`);
  }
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
  if (!leadCols.some((c) => c.name === "followup_paused")) {
    db.exec(`ALTER TABLE leads ADD COLUMN followup_paused INTEGER NOT NULL DEFAULT 0`);
  }
  if (!leadCols.some((c) => c.name === "crm_paused")) {
    db.exec(`ALTER TABLE leads ADD COLUMN crm_paused INTEGER NOT NULL DEFAULT 0`);
  }
  if (!leadCols.some((c) => c.name === "last_followup_at")) {
    db.exec(`ALTER TABLE leads ADD COLUMN last_followup_at TEXT`);
  }
  if (!leadCols.some((c) => c.name === "address")) {
    db.exec(`ALTER TABLE leads ADD COLUMN address TEXT`);
  }
  if (!leadCols.some((c) => c.name === "city")) {
    db.exec(`ALTER TABLE leads ADD COLUMN city TEXT`);
  }
  if (!leadCols.some((c) => c.name === "email")) {
    db.exec(`ALTER TABLE leads ADD COLUMN email TEXT`);
  }
  if (!leadCols.some((c) => c.name === "notes")) {
    db.exec(`ALTER TABLE leads ADD COLUMN notes TEXT`);
  }
  if (!leadCols.some((c) => c.name === "shareloc_url")) {
    db.exec(`ALTER TABLE leads ADD COLUMN shareloc_url TEXT`);
  }
  if (!leadCols.some((c) => c.name === "is_pinned")) {
    db.exec(`ALTER TABLE leads ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0`);
  }
  if (!leadCols.some((c) => c.name === "is_unread")) {
    db.exec(`ALTER TABLE leads ADD COLUMN is_unread INTEGER NOT NULL DEFAULT 0`);
  }
  if (!leadCols.some((c) => c.name === "broadcast_pending_reply")) {
    db.exec(`ALTER TABLE leads ADD COLUMN broadcast_pending_reply INTEGER NOT NULL DEFAULT 0`);
  }
  if (!leadCols.some((c) => c.name === "broadcast_reply_mode")) {
    db.exec(`ALTER TABLE leads ADD COLUMN broadcast_reply_mode TEXT DEFAULT 'ai'`);
  }
  if (!leadCols.some((c) => c.name === "broadcast_promo_active")) {
    db.exec(`ALTER TABLE leads ADD COLUMN broadcast_promo_active INTEGER NOT NULL DEFAULT 0`);
  }
  if (!leadCols.some((c) => c.name === "broadcast_promo_catalog_id")) {
    db.exec(`ALTER TABLE leads ADD COLUMN broadcast_promo_catalog_id TEXT`);
  }
  if (!leadCols.some((c) => c.name === "broadcast_promo_expires_at")) {
    db.exec(`ALTER TABLE leads ADD COLUMN broadcast_promo_expires_at TEXT`);
  }
  if (!leadCols.some((c) => c.name === "broadcast_promo_ai_guideline")) {
    db.exec(`ALTER TABLE leads ADD COLUMN broadcast_promo_ai_guideline TEXT`);
  }

  const logCols = db.prepare(`PRAGMA table_info(automation_logs)`).all() as Array<{ name: string }>;
  if (!logCols.some((c) => c.name === "mode")) {
    db.exec(`ALTER TABLE automation_logs ADD COLUMN mode TEXT NOT NULL DEFAULT 'manual'`);
  }

  // Backfill shareloc_url from latest location message if still empty
  db.exec(`
    UPDATE leads
    SET shareloc_url = (
      SELECT substr(m.content, instr(m.content, 'https://'))
      FROM messages m
      WHERE m.lead_id = leads.id
        AND (m.message_type = 'location' OR m.content LIKE '%https://maps.google.com/%')
        AND instr(m.content, 'https://') > 0
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT 1
    )
    WHERE (shareloc_url IS NULL OR trim(shareloc_url) = '')
      AND EXISTS (
        SELECT 1 FROM messages m
        WHERE m.lead_id = leads.id
          AND (m.message_type = 'location' OR m.content LIKE '%https://maps.google.com/%')
          AND instr(m.content, 'https://') > 0
      );
  `);

  // Backfill address on leads from latest order if still empty
  db.exec(`
    UPDATE leads
    SET address = (
      SELECT o.address FROM orders o
      WHERE o.lead_id = leads.id AND trim(o.address) != ''
      ORDER BY o.id DESC LIMIT 1
    )
    WHERE (address IS NULL OR trim(address) = '')
      AND EXISTS (SELECT 1 FROM orders o WHERE o.lead_id = leads.id AND trim(o.address) != '');
  `);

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
  if (!msgCols.some((c) => c.name === "automation_channel")) {
    db.exec(`ALTER TABLE messages ADD COLUMN automation_channel TEXT`);
  }
  if (!msgCols.some((c) => c.name === "cost_usd")) {
    db.exec(`ALTER TABLE messages ADD COLUMN cost_usd REAL DEFAULT 0`);
  }

  const crmCols = db.prepare(`PRAGMA table_info(crm_contacts)`).all() as Array<{ name: string }>;
  if (!crmCols.some((c) => c.name === "pause_reason")) {
    db.exec(`ALTER TABLE crm_contacts ADD COLUMN pause_reason TEXT`);
  }

  const defaults: Record<string, string> = {
    ...DEFAULT_ACCOUNT_SETTINGS,
    llm_use_default_key: "true",
    llm_api_key: "",
    llm_base_url: "https://api.deepseek.com",
    llm_model: env.deepseekModel,
    llm_price_cache_hit_per_1m: "",
    llm_price_input_per_1m: "",
    llm_price_output_per_1m: "",
  };

  const insertDefault = db.prepare(
    `INSERT OR IGNORE INTO bot_settings (key, value) VALUES (?, ?)`
  );
  for (const [key, value] of Object.entries(defaults)) {
    insertDefault.run(key, value);
  }

  // Pastikan minimal ada 1 akun (Akun #1)
  const accCount = (db.prepare(`SELECT COUNT(*) as cnt FROM accounts`).get() as { cnt: number }).cnt;
  if (accCount === 0) {
    db.prepare(`INSERT INTO accounts (id, name) VALUES (1, 'Akun Utama')`).run();
  }

  // Migrasi multi-account: tambahkan account_id ke tabel-tabel utama jika belum ada
  const leadColsMulti = db.prepare(`PRAGMA table_info(leads)`).all() as Array<{ name: string }>;
  if (!leadColsMulti.some((c) => c.name === "account_id")) {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec("BEGIN;");
    try {
      db.exec(`
        CREATE TABLE leads_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id INTEGER NOT NULL DEFAULT 1,
          jid TEXT NOT NULL,
          phone TEXT NOT NULL,
          push_name TEXT,
          custom_name TEXT,
          avatar_url TEXT,
          address TEXT,
          city TEXT,
          email TEXT,
          notes TEXT,
          shareloc_url TEXT,
          ad_source TEXT,
          ad_title TEXT,
          status TEXT NOT NULL DEFAULT 'NEW_LEAD',
          is_paused INTEGER NOT NULL DEFAULT 0,
          paused_until TEXT,
          contact_saved_at TEXT,
          followup_step INTEGER NOT NULL DEFAULT 0,
          followup_paused INTEGER NOT NULL DEFAULT 0,
          crm_paused INTEGER NOT NULL DEFAULT 0,
          last_followup_at TEXT,
          is_pinned INTEGER NOT NULL DEFAULT 0,
          is_unread INTEGER NOT NULL DEFAULT 0,
          broadcast_pending_reply INTEGER NOT NULL DEFAULT 0,
          broadcast_reply_mode TEXT DEFAULT 'ai',
          broadcast_promo_active INTEGER NOT NULL DEFAULT 0,
          broadcast_promo_catalog_id TEXT,
          broadcast_promo_expires_at TEXT,
          broadcast_promo_ai_guideline TEXT,
          last_message_at TEXT NOT NULL DEFAULT (datetime('now')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(account_id, jid)
        );
        INSERT INTO leads_new (
          id, account_id, jid, phone, push_name, custom_name, avatar_url,
          address, city, email, notes, shareloc_url, ad_source, ad_title,
          status, is_paused, paused_until, contact_saved_at, followup_step,
          followup_paused, crm_paused, last_followup_at,
          is_pinned, is_unread, broadcast_pending_reply, broadcast_reply_mode, broadcast_promo_active,
          broadcast_promo_catalog_id, broadcast_promo_expires_at, broadcast_promo_ai_guideline,
          last_message_at, created_at
        )
        SELECT
          id, 1, jid, phone, push_name, custom_name, avatar_url,
          address, city, email, notes, shareloc_url, ad_source, ad_title,
          status, is_paused, paused_until, contact_saved_at, followup_step,
          followup_paused, crm_paused, last_followup_at,
          is_pinned, is_unread, broadcast_pending_reply, broadcast_reply_mode, broadcast_promo_active,
          broadcast_promo_catalog_id, broadcast_promo_expires_at, broadcast_promo_ai_guideline,
          last_message_at, created_at
        FROM leads;
        DROP TABLE leads;
        ALTER TABLE leads_new RENAME TO leads;

        CREATE TABLE wa_labels_new (
          account_id INTEGER NOT NULL DEFAULT 1,
          id TEXT NOT NULL,
          name TEXT NOT NULL,
          color INTEGER NOT NULL DEFAULT 0,
          deleted INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (account_id, id)
        );
        INSERT INTO wa_labels_new (account_id, id, name, color, deleted, updated_at)
        SELECT 1, id, name, color, deleted, updated_at FROM wa_labels;
        DROP TABLE wa_labels;
        ALTER TABLE wa_labels_new RENAME TO wa_labels;

        CREATE TABLE lead_labels_new (
          account_id INTEGER NOT NULL DEFAULT 1,
          lead_id INTEGER NOT NULL,
          label_id TEXT NOT NULL,
          PRIMARY KEY (account_id, lead_id, label_id),
          FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE
        );
        INSERT INTO lead_labels_new (account_id, lead_id, label_id)
        SELECT 1, lead_id, label_id FROM lead_labels;
        DROP TABLE lead_labels;
        ALTER TABLE lead_labels_new RENAME TO lead_labels;

        CREATE TABLE crm_contacts_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id INTEGER NOT NULL DEFAULT 1,
          phone TEXT NOT NULL,
          name TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'order',
          lead_id INTEGER,
          last_order_at TEXT NOT NULL DEFAULT (datetime('now')),
          crm_step INTEGER NOT NULL DEFAULT 0,
          last_crm_at TEXT,
          crm_enabled INTEGER NOT NULL DEFAULT 1,
          pause_reason TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(account_id, phone)
        );
        INSERT INTO crm_contacts_new (
          id, account_id, phone, name, source, lead_id,
          last_order_at, crm_step, last_crm_at, crm_enabled, pause_reason, created_at
        )
        SELECT
          id, 1, phone, name, source, lead_id,
          last_order_at, crm_step, last_crm_at, crm_enabled, pause_reason, created_at
        FROM crm_contacts;
        DROP TABLE crm_contacts;
        ALTER TABLE crm_contacts_new RENAME TO crm_contacts;

        ALTER TABLE messages ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE orders ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE automation_logs ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1;

        CREATE TABLE IF NOT EXISTS wa_auth_state (
      account_id INTEGER NOT NULL,
      key_id TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (account_id, key_id)
    );

    CREATE INDEX IF NOT EXISTS idx_leads_account_last ON leads(account_id, last_message_at DESC);
        CREATE INDEX IF NOT EXISTS idx_orders_account_created ON orders(account_id, id DESC);
        CREATE INDEX IF NOT EXISTS idx_crm_account_order ON crm_contacts(account_id, last_order_at DESC);
        CREATE INDEX IF NOT EXISTS idx_automation_logs_account_channel ON automation_logs(account_id, channel, sent_at);
    CREATE INDEX IF NOT EXISTS idx_automation_logs_message_id ON automation_logs(message_id);
      `);
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    } finally {
      db.exec("PRAGMA foreign_keys = ON;");
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_auth_state (
      account_id INTEGER NOT NULL,
      key_id TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (account_id, key_id)
    );

    CREATE INDEX IF NOT EXISTS idx_leads_account_last ON leads(account_id, last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_leads_account_jid ON leads(account_id, jid);
    CREATE INDEX IF NOT EXISTS idx_leads_account_phone ON leads(account_id, phone);
    CREATE INDEX IF NOT EXISTS idx_leads_account_status ON leads(account_id, status);
    CREATE INDEX IF NOT EXISTS idx_leads_account_status_msg ON leads(account_id, status, last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_lead_created ON messages(lead_id, created_at ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_messages_account_created ON messages(account_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_orders_account_created ON orders(account_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_lead_id ON orders(lead_id);
    CREATE INDEX IF NOT EXISTS idx_orders_lead_status ON orders(lead_id, status);
    CREATE INDEX IF NOT EXISTS idx_orders_account_phone ON orders(account_id, phone);
    CREATE INDEX IF NOT EXISTS idx_lead_labels_lead ON lead_labels(lead_id, label_id);
    CREATE INDEX IF NOT EXISTS idx_lead_labels_account_lead ON lead_labels(account_id, lead_id, label_id);
    CREATE INDEX IF NOT EXISTS idx_crm_account_order ON crm_contacts(account_id, last_order_at DESC);
    CREATE INDEX IF NOT EXISTS idx_crm_account_phone ON crm_contacts(account_id, phone);
    CREATE INDEX IF NOT EXISTS idx_crm_lead_id ON crm_contacts(lead_id);
    CREATE INDEX IF NOT EXISTS idx_automation_logs_account_channel ON automation_logs(account_id, channel, sent_at);
    CREATE INDEX IF NOT EXISTS idx_automation_logs_message_id ON automation_logs(message_id);
    CREATE INDEX IF NOT EXISTS idx_leads_account_pin_last ON leads(account_id, is_pinned DESC, last_message_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_lead_created_desc ON messages(lead_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_crm_account_sched ON crm_contacts(account_id, crm_enabled, crm_step, last_order_at DESC);
    CREATE INDEX IF NOT EXISTS idx_wa_chat_labels_account_label ON wa_chat_labels(account_id, label_id, chat_key);

    CREATE VIRTUAL TABLE IF NOT EXISTS leads_fts USING fts5(
      custom_name,
      push_name,
      phone,
      ad_title,
      address,
      city,
      notes,
      content='leads',
      content_rowid='id',
      tokenize='unicode61'
    );

    CREATE TRIGGER IF NOT EXISTS leads_fts_ai AFTER INSERT ON leads BEGIN
      INSERT INTO leads_fts(rowid, custom_name, push_name, phone, ad_title, address, city, notes)
      VALUES (new.id, COALESCE(new.custom_name,''), COALESCE(new.push_name,''), COALESCE(new.phone,''), COALESCE(new.ad_title,''), COALESCE(new.address,''), COALESCE(new.city,''), COALESCE(new.notes,''));
    END;

    CREATE TRIGGER IF NOT EXISTS leads_fts_ad AFTER DELETE ON leads BEGIN
      INSERT INTO leads_fts(leads_fts, rowid, custom_name, push_name, phone, ad_title, address, city, notes)
      VALUES ('delete', old.id, COALESCE(old.custom_name,''), COALESCE(old.push_name,''), COALESCE(old.phone,''), COALESCE(old.ad_title,''), COALESCE(old.address,''), COALESCE(old.city,''), COALESCE(old.notes,''));
    END;

    CREATE TRIGGER IF NOT EXISTS leads_fts_au AFTER UPDATE OF custom_name, push_name, phone, ad_title, address, city, notes ON leads BEGIN
      INSERT INTO leads_fts(leads_fts, rowid, custom_name, push_name, phone, ad_title, address, city, notes)
      VALUES ('delete', old.id, COALESCE(old.custom_name,''), COALESCE(old.push_name,''), COALESCE(old.phone,''), COALESCE(old.ad_title,''), COALESCE(old.address,''), COALESCE(old.city,''), COALESCE(old.notes,''));
      INSERT INTO leads_fts(rowid, custom_name, push_name, phone, ad_title, address, city, notes)
      VALUES (new.id, COALESCE(new.custom_name,''), COALESCE(new.push_name,''), COALESCE(new.phone,''), COALESCE(new.ad_title,''), COALESCE(new.address,''), COALESCE(new.city,''), COALESCE(new.notes,''));
    END;

    PRAGMA optimize;
  `);

  const ftsBuilt = db
    .prepare(`SELECT value FROM bot_settings WHERE key = 'leads_fts_v1_built' LIMIT 1`)
    .get() as { value: string } | undefined;
  if (!ftsBuilt) {
    db.exec(`INSERT INTO leads_fts(leads_fts) VALUES('rebuild');`);
    db.prepare(
      `INSERT OR REPLACE INTO bot_settings (key, value, updated_at) VALUES ('leads_fts_v1_built', '1', datetime('now'))`
    ).run();
  }

  const orderBaruMigrated = db
    .prepare(`SELECT value FROM bot_settings WHERE key = 'order_baru_label_migrated_v1' LIMIT 1`)
    .get() as { value: string } | undefined;
  if (!orderBaruMigrated) {
    db.prepare(
      `UPDATE account_settings
       SET value = replace(replace(value, 'Order masuk', 'Order baru'), 'order masuk', 'Order baru'),
           updated_at = datetime('now')
       WHERE key IN ('standard_wa_labels', 'auto_labeling_rules')
         AND lower(value) LIKE '%order masuk%'`
    ).run();
    db.prepare(
      `INSERT OR REPLACE INTO bot_settings (key, value, updated_at) VALUES ('order_baru_label_migrated_v1', '1', datetime('now'))`
    ).run();
  }

  // Salin pengaturan non-global dari bot_settings ke account_settings untuk semua akun yang belum terisi
  const allAccounts = db.prepare(`SELECT id FROM accounts`).all() as Array<{ id: number }>;
  const existingGlobal = db
    .prepare(`SELECT key, value FROM bot_settings`)
    .all() as Array<{ key: string; value: string }>;
  const insertAccSetting = db.prepare(
    `INSERT OR IGNORE INTO account_settings (account_id, key, value) VALUES (?, ?, ?)`
  );
  for (const acc of allAccounts) {
    if (acc.id === 1) {
      for (const row of existingGlobal) {
        if (!GLOBAL_SETTING_KEYS.has(row.key)) {
          insertAccSetting.run(acc.id, row.key, row.value);
        }
      }
    }
    for (const [k, v] of Object.entries(DEFAULT_ACCOUNT_SETTINGS)) {
      insertAccSetting.run(acc.id, k, v);
    }
  }

  dbInstance = db;
  logger.info({ dbPath }, "SQLite database initialized");
  return db;
}
