# Arsitektur & Perancangan Awal Sistem

## 1. Gambaran Umum & Tujuan

Sistem ini adalah aplikasi **Customer Service WhatsApp Otomatis** yang dirancang khusus untuk menangani calon pembeli yang masuk dari **Iklan Facebook (*Click-to-WhatsApp / CTWA*)**.

Tujuan utama sistem:
1. **Respon Cepat & Persuasif 24/7**: Menyambut lead iklan Facebook secara instan menggunakan LLM **DeepSeek** yang dibekali *Product Knowledge* dan aturan bisnis yang ketat.
2. **Kontekstual terhadap Iklan**: Mengenali iklan/promo asal customer sehingga jawaban langsung relevan sejak pesan pertama.
3. **Kontrol Penuh via Browser (React + Vite)**: Menyediakan antarmuka web yang *fluid* dan *real-time* untuk scan QR WhatsApp, memantau percakapan masuk/keluar, mengambil alih chat (*Human Takeover*), mengelola data lead/order, serta mengedit *knowledge* produk tanpa menyentuh kode.

---

## 2. Mengapa Menggunakan React + Vite untuk Dashboard?

Menjalankan bot hanya lewat terminal memiliki keterbatasan saat operasional CS harian berjalan. Penambahan frontend **React + Vite** memberikan pengalaman aplikasi yang jauh lebih nyaman dan *fluid*:

- **Scan QR Tanpa Terminal**: QR code koneksi Baileys dikirim via WebSocket dan langsung tampil di browser.
- **Live Chat Monitor & Human Takeover 1-Klik**: Admin bisa memantau chat AI secara *real-time*, menekan tombol *Pause Bot* untuk mengambil alih chat langsung dari dashboard, atau membalas manual.
- **Transisi Halaman Cepat (SPA)**: Vite menyediakan *Hot Module Replacement (HMR)* saat pengembangan dan bundle statis yang ringan di produksi, sehingga berpindah antara tab *Inbox*, *Leads/Orders*, *Knowledge Editor*, dan *Settings* terasa instan tanpa reload halaman.
- **Knowledge & Rules Editor Langsung di UI**: Tim bisnis bisa memperbarui daftar harga, stok, atau promo iklan FB kapan saja dari browser.
- **Single-Port Production**: Saat build produksi, backend Node.js dapat menyajikan hasil build `client/dist` secara langsung sehingga hanya butuh 1 server/port untuk dijalankan.

---

## 3. Tech Stack

### Backend (`server/`)
- **Runtime & Bahasa**: Node.js (LTS) + TypeScript
- **HTTP & Real-time**: Express (atau Fastify) + Socket.IO
- **WhatsApp Client**: Go Sidecar `wa-sidecar/` (`go.mau.fi/whatsmeow` + `modernc.org/sqlite`) yang berkomunikasi via localhost HTTP + NDJSON event stream (`/events-stream`) melalui `server/src/whatsapp/whatsmeowBridge.ts` (default, dikontrol `WA_ENGINE=whatsmeow|baileys`), dengan fallback `@whiskeysockets/baileys`, `@hapi/boom`, `pino`
- **LLM Client**: `openai` SDK diarahkan ke `baseURL: "https://api.deepseek.com"` (model `deepseek-chat`)
- **Database**: SQLite menggunakan modul bawaan `node:sqlite` (`DatabaseSync`, ringan, single-file, tanpa kompilasi native C++ atau server DB terpisah)

### Frontend (`client/`)
- **Framework & Bundler**: React + Vite + TypeScript
- **UI Library & Styling**: Tailwind CSS + **shadcn/ui** (opsional dikombinasikan dengan snippet Origin UI) + `lucide-react`
- **Real-time & Data**: `socket.io-client` + state management ringan (Zustand / React Context)

---

## 4. Struktur Folder Proyek (Rancangan Monorepo)

```text
botwa-superdurian/
├── docs/                           # Dokumentasi arsitektur, progress, nextplan, fixed-bug
├── knowledge/                      # File Product Knowledge & Rules (bisa diedit via Dashboard/File)
│   ├── system-rules.md             # Persona CS, SOP, larangan, gaya bahasa, aturan eskalasi
│   ├── products.md                 # Daftar produk, varian, harga, promo, syarat kirim
│   ├── faq.md                      # Pertanyaan umum pelanggan
│   └── ads-mapping.json            # Mapping judul/teks iklan FB ke konteks promo
│
├── data/                           # Data runtime (di-gitignore)
│   ├── auth_info_baileys/          # Sesi login multi-device WhatsApp
│   └── bot.db                      # Database SQLite
│
├── wa-sidecar/                     # Sidecar Go whatsmeow (CGO_ENABLED=0, SQLite store per akun)
│   ├── main.go                     # Entry point HTTP API + WebSocket (/events) + NDJSON stream (/events-stream)
│   ├── hub.go                      # Event hub broadcast real-time ke Node
│   ├── session.go                  # Lifecycle whatsmeow Client per akun, QR, reconnect, events, labels, history
│   ├── handlers.go                 # HTTP RPC (send text/media/location/react/edit/delete, labels, contact, history, groups)
│   └── main_test.go                # Unit test HTTP auth, EventHub stream, & protojson shape
│
├── server/                         # Backend Node.js + whatsmeow bridge / Baileys + DeepSeek + REST/WS API
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                # Entry point server, init DB, WhatsApp engine, Express & Socket.IO
│       ├── config/
│       │   └── env.ts              # Validasi environment variables (.env) termasuk WA_ENGINE
│       ├── automation/
│       │   └── policyGate.ts       # Central Policy Gate (AI Akuisisi vs AI CRM, Follow-Up, CRM, & Fail-Safe Outbound Guard)
│       ├── whatsapp/
│       │   ├── client.ts           # Lifecycle WhatsApp multi-akun (whatsmeow sidecar / Baileys), event adapter, & kirim pesan
│       │   ├── whatsmeowBridge.ts  # Supervisor proses Go wa-sidecar, normalizer protojson↔Baileys, & adapter WASocket
│       │   ├── waRuntime.ts        # Manajemen runtime multi-akun, auth dir, state, & guard bot-sent
│       │   ├── waLabels.ts         # Sinkronisasi, rekonsiliasi, & auto-provision label WA
│       │   ├── waHistorySync.ts    # Handler contacts.upsert, chats.upsert, & messaging-history.set
│       │   ├── adminNotify.ts      # Broadcast notifikasi admin multi-nomor & template kustom
│       │   ├── messageHandler.ts   # Filter pesan, deteksi iklan FB, cek takeover & admin HP
│       │   ├── debouncer.ts        # Penampung chat beruntun per JID (2.5 - 3 detik)
│       │   ├── sendQueue.ts        # Antrean kirim prioritas (CS > Follow-Up/CRM), cooldown lintas kanal & batch pause per gelombang
│       │   ├── followUpScheduler.ts# Scheduler follow-up otomatis
│       │   ├── crmScheduler.ts     # Scheduler CRM repeat order (1-365 hari) + jam aktif akun
│       │   ├── autoLabeler.ts      # Engine aturan auto-labeling dinamis
│       │   ├── contactSync.ts      # Auto-simpan kontak ke WhatsApp
│       │   └── media.ts            # Unduh & simpan media pesan masuk/keluar
│       ├── llm/
│       │   ├── deepseek.ts         # Wrapper DeepSeek / OpenAI-compatible API, guard anti-kepotong, & tool calls
│       │   ├── catalogRules.ts     # Evaluasi multi-aturan Katalog CRM (layer/label/jadwal) & Profil Promo Broadcast
│       │   ├── promptBuilder.ts    # Susunan system prompt per-akun (cache-friendly) + history
│       │   └── tools.ts            # Definisi & eksekusi tools (save_order, assign_chat_label, dll.)
│       ├── knowledge/
│       │   └── loader.ts           # Membaca, validasi, dan update knowledge/ per akun
│       ├── database/
│       │   ├── db.ts               # Koneksi SQLite (node:sqlite) & inisialisasi tabel
│       │   ├── repositories.ts     # Barrel re-export seluruh repository domain
│       │   └── repos/              # Modul repository per domain (accountRepo, leadRepo, leadExport, crmRepo, labelRepo, dll.)
│       ├── api/
│       │   ├── routes.ts           # Entry point REST API & Socket.IO emitter
│       │   └── routes/             # Router per domain (accountsRoutes, leadsOrdersRoutes, automationRoutes, settingsKnowledgeRoutes)
│       └── utils/
│           ├── logger.ts           # Logger terstruktur (Pino)
│           └── phone.ts            # Normalisasi JID & nomor HP (628xxx)
│   └── tests/
│       ├── enterprise-qa.test.mjs      # Suite pengujian konsistensi enterprise (`npm test`)
│       ├── boundary-invariants.test.mjs # Uji batas & regresi BUG-001 s.d. BUG-067
│       ├── switch-isolation-e2e.test.mjs # E2E & stress test 200 pesan switch Akuisisi vs CRM + BUG-068
│       └── policy-matrix.test.mjs      # Exhaustive 640-cell State-Matrix & Fail-Safe Outbound Gate
│
└── client/                         # Frontend React + Vite Dashboard
    ├── package.json
    ├── vite.config.ts
    └── src/
        ├── main.tsx
        ├── App.tsx
        ├── lib/
        │   ├── socket.ts           # Shared Socket.IO singleton untuk live-update semua halaman
        │   └── utils.ts
        ├── services/
        │   └── api.ts              # HTTP client ke backend
        ├── pages/
        │   ├── OverviewPage.tsx    # Ringkasan metrik harian, kesiapan bot, & status WA
        │   ├── InboxPage.tsx       # Live chat monitor + media + label WA + Pause/Resume AI
        │   ├── LeadsOrdersPage.tsx # Halaman List Kontak + filter + ekspor CSV/VCF
        │   ├── FollowUpPage.tsx    # Dashboard metrik, antrean prospek, & jadwal Follow-Up
        │   ├── CrmPage.tsx         # Dashboard metrik CRM, daftar pelanggan, & jadwal CRM 1-30 hari
        │   ├── KnowledgePage.tsx   # Editor Product Knowledge, Rules, & Mapping Iklan FB
        │   └── SettingsPage.tsx    # Pengaturan koneksi WA/QR, AI, Simpan Kontak, Auto-Labeling, & Backup
        └── components/             # Komponen UI reusable (Sidebar, TopBar, LabelsModal, dll.)
```

---

## 5. Alur Kerja Pesan Masuk (Pipeline)

```mermaid
flowchart TD
    A["Customer Klik Iklan FB (CTWA)"] --> B["Baileys: messages.upsert"]
    B --> C{"Filter Pesan Valid?"}
    C -- "Grup / Status / Broadcast" --> Z["Abaikan"]
    C -- "fromMe: Bukan dari Bot" --> D["Auto-Pause Lead (Admin Balas dari HP)"]
    C -- "Pesan Customer" --> E{"Status Lead / Global Bot"}
    E -- "Bot Paused / Off" --> F["Simpan ke DB & Emit ke UI Inbox"]
    E -- "Bot Aktif" --> G["Message Debouncer (Tunggu ±2.5 - 3 detik)"]
    G --> H["Context Builder: Info Iklan + History SQLite + Knowledge + Rules"]
    H --> I["DeepSeek API (deepseek-chat + Tools)"]
    I --> J{"Ada Tool Call?"}
    J -- "save_order" --> K["Simpan Order & Update Status Lead"]
    J -- "escalate_human" --> L["Pause Bot + Tandai NEED_HUMAN + Notif UI/Admin"]
    K --> M["Lanjut Generate Balasan Akhir"]
    L --> M
    J -- "Tidak" --> M
    M --> N["Set Presence 'composing' + Jeda Natural"]
    N --> O["Kirim Balasan via Baileys & Simpan ID Pesan Bot"]
    O --> P["Simpan ke SQLite & Broadcast Real-Time ke React Dashboard"]
```

---

## 6. Desain Fitur Inti

### A. Deteksi Lead Iklan Facebook (CTWA)
- Saat customer mengklik iklan Facebook ke WhatsApp, payload Baileys umumnya membawa `message.extendedTextMessage.contextInfo.externalAdReply` (berisi `title`, `body`, `sourceUrl`, `mediaUrl`, `thumbnailUrl`) atau kalimat pembuka tertentu.
- Handler akan mengekstrak metadata tersebut, mencocokkannya dengan `knowledge/ads-mapping.json` jika ada, dan menyimpannya ke kolom `ad_source` / `ad_title` pada tabel `leads`.
- Informasi asal iklan disisipkan pada konteks user ke DeepSeek sehingga bot bisa merespon tepat sasaran.

### B. Message Debouncer (Anti-Spam Balasan)
- Customer di WhatsApp sering mengirim beberapa pesan singkat berurutan dalam hitungan detik (*"Halo"*, *"Kak"*, *"Mau pesan"*, *"Ongkir ke Bandung berapa?"*).
- Setiap `jid` memiliki timer debounce (misal `2500ms` - `3000ms`, dapat diatur di Settings).
- Selama pesan baru masuk sebelum timer habis, pesan ditampung di buffer dan timer di-reset. Setelah waktu tunggu selesai, seluruh teks digabung dengan baris baru (`\n`) dan diproses sebagai 1 panggilan API DeepSeek.

### C. Strategi Prompt & Context Caching DeepSeek
Untuk menghemat biaya token dan menjaga konsistensi aturan:
1. **Prefix Statis (Bagian Awal System Prompt)** — selalu identik agar memicu *Context Cache Hit* DeepSeek:
   - `knowledge/system-rules.md`
   - `knowledge/products.md`
   - `knowledge/faq.md`
2. **Konteks Dinamis (Bagian Akhir System Prompt / Pesan)**:
   - Informasi iklan FB asal customer (`ad_title`, `ad_source`)
   - Status funnel lead saat ini
   - Riwayat percakapan (12–15 pesan terakhir dari SQLite)

### D. Function Calling / Tools untuk DeepSeek
DeepSeek dibekali beberapa tool terstruktur:
1. `save_order`: Dipanggil hanya jika customer sudah memberikan data pesanan lengkap sesuai aturan (nama, no HP/WA, alamat, produk/jumlah).
2. `update_lead_status`: Mengubah status funnel (`ASKING`, `INTERESTED`, `CLOSING`) secara otomatis.
3. `escalate_to_human`: Dipanggil jika customer komplain, minta negosiasi di luar ketentuan, atau meminta berbicara dengan admin manusia. Tool ini otomatis men-set `is_paused = 1` dan memicu notifikasi ke Dashboard/Admin.

### E. Human Takeover (Sinkronisasi HP Admin & Dashboard)
- **Dari Dashboard React**: Admin dapat klik tombol *Pause AI* / *Resume AI* pada room chat mana saja, serta mengetik balasan manual langsung dari browser.
- **Dari HP Admin (WA App / WA Web)**: Bot menyimpan `wa_message_id` setiap pesan yang dikirim oleh bot. Jika ada event pesan `fromMe === true` yang ID-nya **tidak** ada dalam daftar pesan bot, sistem mengenali itu sebagai balasan manual admin dari HP dan otomatis mengaktifkan *pause* untuk customer tersebut (misal 60 menit atau permanen sampai di-resume).

### F. Keamanan & Anti-Ban Baileys
- Mengabaikan seluruh pesan grup (`@g.us`), channel/newsletter (`@newsletter`), dan status WA (`status@broadcast`).
- Menggunakan typing indicator (`sendPresenceUpdate('composing', jid)`) dengan jeda natural proporsional sebelum mengirim balasan.
- Rate limiter per JID untuk mencegah abuse/spam dari nomor tertentu.

---

## 7. Skema Database (SQLite)

### Tabel `accounts` & `account_settings`
- `accounts`: Daftar akun/nomor WhatsApp (`id`, `name`, `created_at`, `updated_at`), default `id = 1` (`"Akun Utama"`).
- `account_settings`: Pengaturan terisolasi per akun (`account_id`, `key`, `value`, `updated_at`, PK `(account_id, key)`), sedangkan pengaturan LLM global (`llm_use_default_key`, `llm_api_key`, `llm_base_url`, `llm_model`) disimpan di `bot_settings` agar 1 API key dapat dipakai bersama oleh semua nomor.

### Tabel `leads`
| Kolom | Tipe | Keterangan |
| :--- | :--- | :--- |
| `id` | INTEGER PK | ID internal |
| `account_id` | INTEGER NOT NULL | Referensi akun WhatsApp (`DEFAULT 1`, `UNIQUE(account_id, jid)`) |
| `jid` | TEXT | WhatsApp JID (`628xxx@s.whatsapp.net`) |
| `phone` | TEXT | Nomor telepon ternormalisasi |
| `push_name` | TEXT | Nama profil WA |
| `custom_name` | TEXT | Nama pelanggan (manual / dari kontak / order) |
| `avatar_url` | TEXT | URL foto profil WA |
| `address` | TEXT | Alamat lengkap pengiriman |
| `city` | TEXT | Kota / area |
| `email` | TEXT | Email opsional |
| `notes` | TEXT | Catatan admin / preferensi customer |
| `shareloc_url` | TEXT | Link Google Maps / Sharelok terbaru |
| `ad_source` | TEXT | Sumber / URL / ID iklan FB (jika ada) |
| `ad_title` | TEXT | Judul iklan FB / nama kampanye |
| `status` | TEXT | `HISTORY_CHAT`, `NEW_LEAD`, `ASKING`, `INTERESTED`, `CLOSING`, `ORDERED`, `NEED_HUMAN` |
| `is_paused` | INTEGER | `0` = AI aktif, `1` = Human Takeover |
| `paused_until` | DATETIME | Opsional batas waktu auto-resume |
| `contact_saved_at` | DATETIME | Waktu kontak disimpan ke WhatsApp |
| `followup_step` | INTEGER | Tahap follow-up saat ini |
| `last_followup_at` | DATETIME | Waktu follow-up terakhir |
| `last_message_at` | DATETIME | Waktu interaksi terakhir |
| `created_at` | DATETIME | Waktu lead pertama kali masuk |

### Tabel `messages`
| Kolom | Tipe | Keterangan |
| :--- | :--- | :--- |
| `id` | INTEGER PK | ID internal |
| `lead_id` | INTEGER FK | Referensi ke `leads.id` |
| `wa_message_id` | TEXT | ID pesan dari Baileys (untuk deteksi balasan bot vs admin) |
| `sender_type` | TEXT | `customer`, `bot`, atau `admin` |
| `content` | TEXT | Isi teks pesan |
| `tokens_used` | INTEGER | Opsional pencatatan token LLM |
| `created_at` | DATETIME | Timestamp pesan |

### Tabel `orders`
| Kolom | Tipe | Keterangan |
| :--- | :--- | :--- |
| `id` | INTEGER PK | ID internal |
| `lead_id` | INTEGER FK | Referensi ke `leads.id` |
| `customer_name` | TEXT | Nama penerima |
| `phone` | TEXT | Nomor kontak penerima |
| `address` | TEXT | Alamat pengiriman lengkap |
| `items_summary` | TEXT | Ringkasan produk & qty |
| `notes` | TEXT | Catatan tambahan |
| `status` | TEXT | `PENDING`, `CONFIRMED`, `CANCELLED` |
| `created_at` | DATETIME | Timestamp order |

### Tabel `bot_settings`
| Kolom | Tipe | Keterangan |
| :--- | :--- | :--- |
| `key` | TEXT PK | Nama konfigurasi (`bot_enabled`, `debounce_ms`, `auto_crm_*`, `auto_labeling_rules`, `broadcast_promo_catalog_rules_json`, `broadcast_presets_json`, `broadcast_last_config_json`, `sync_full_history`, dll.) |
| `value` | TEXT | Nilai konfigurasi (JSON/String) |
| `updated_at` | DATETIME | Timestamp update |

### Tabel `wa_labels` & `lead_labels`
- `wa_labels`: Daftar label WhatsApp Business (`id`, `name`, `color`, `deleted`, `updated_at`).
- `lead_labels`: Relasi many-to-many antara `leads` dan `wa_labels` (`lead_id`, `label_id`, `assigned_at`).

### Tabel `crm_contacts`
| Kolom | Tipe | Keterangan |
| :--- | :--- | :--- |
| `id` | INTEGER PK | ID internal |
| `phone` | TEXT UNIQUE | Nomor WA ternormalisasi |
| `name` | TEXT | Nama pelanggan |
| `source` | TEXT | `order`, `import`, atau `manual` |
| `lead_id` | INTEGER | Referensi opsional ke `leads.id` |
| `last_order_at` | DATETIME | Tanggal acuan hitung hari kalender WIB CRM |
| `crm_step` | INTEGER | Tahap layer CRM yang sudah terkirim (`0`, `1`, ...) |
| `last_crm_at` | DATETIME | Waktu pengiriman CRM terakhir |
| `crm_enabled` | INTEGER | `1` = aktif, `0` = dijeda |
| `created_at` | DATETIME | Timestamp dibuat |

### Tabel `automation_logs`
| Kolom | Tipe | Keterangan |
| :--- | :--- | :--- |
| `id` | INTEGER PK | ID internal |
| `channel` | TEXT | `followup` atau `crm` |
| `lead_id` | INTEGER | Referensi ke `leads.id` |
| `crm_contact_id` | INTEGER | Referensi opsional ke `crm_contacts.id` |
| `phone` | TEXT | Nomor WA ternormalisasi |
| `layer` | INTEGER | Nomor layer yang terkirim (`1`, `2`, `3`, ...) |
| `message_id` | INTEGER | Referensi ke `messages.id` |
| `sent_at` | DATETIME | Waktu pengiriman |
| `replied_at` | DATETIME | Waktu balasan pertama pelanggan setelah pesan terkirim |
| `converted_order_id` | INTEGER | ID order hasil konversi / repeat order |

---

## 8. Kontrak REST API & WebSocket (Backend ↔ React Vite)

### REST Endpoints
- `GET /api/health` — Cek status server.
- `GET /api/whatsapp/status`, `GET /api/whatsapp/history-sync`, `POST /api/whatsapp/connect`, `POST /api/whatsapp/logout` — Status koneksi WA, progress sync riwayat, pairing QR, dan logout (opsional `{ clearData }`).
- `GET /api/leads`, `GET /api/leads/export`, `GET /api/leads/export-vcf` — List kontak (filter status, label WA, status simpan WA, tanggal, sortir, pagination) & ekspor CSV/VCF.
- `GET /api/leads/:id/profile` & `PATCH /api/leads/:id/profile` — Ambil & update profil lengkap customer + riwayat order.
- `GET /api/leads/:id/messages`, `POST /api/leads/:id/reply`, `POST /api/leads/:id/send-image`, `POST /api/leads/:id/toggle-pause`, `POST /api/leads/:id/save-contact` — Manajemen chat, media, pause AI, dan simpan kontak ke WA.
- `GET/POST/PUT/DELETE /api/labels`, `POST /api/labels/sync`, `POST /api/leads/:id/labels` — Sinkronisasi & manajemen label WA.
- `GET/POST/PATCH/DELETE /api/crm/contacts`, `POST /api/crm/contacts/import`, `POST /api/crm/contacts/sync-orders`, `POST /api/crm/contacts/bulk-step` — Manajemen kontak & tahap layer CRM.
- `GET /api/orders` & `PATCH /api/orders/:id` — Lihat & update status order.
- `GET /api/knowledge`, `PUT /api/knowledge/:filename`, `POST /api/knowledge/upload-image` — Baca & simpan file di folder `knowledge/` + unggah gambar katalog.
- `GET /api/settings`, `PUT /api/settings`, `GET /api/backup/info`, `GET /api/backup/download`, `GET /api/backup/config`, `POST /api/backup/restore-config`, `POST /api/data/clear-contacts-chats` — Pengaturan, backup ZIP, backup/restore konfigurasi & knowledge JSON, dan bersihkan data kontak & chat.

### Socket.IO Events (Real-Time)
- `wa:status`, `wa:qr`, `wa:call` — Status koneksi Baileys, QR code, dan notifikasi panggilan masuk.
- `chat:message` — Pesan baru masuk/keluar (langsung update UI Inbox tanpa refresh).
- `lead:updated`, `lead:deleted`, `labels:updated` — Perubahan data kontak/funnel/label secara live.
- `order:created`, `order:updated` — Notifikasi & sinkronisasi order baru/diubah.
- `crm:updated` — Perubahan kontak atau progres tahap CRM.
- `knowledge:updated`, `settings:updated` — Sinkronisasi perubahan knowledge & pengaturan di semua halaman.
- `history:synced`, `data:cleared` — Progress sinkronisasi riwayat WA (`%` & ukuran data) serta notifikasi pembersihan data.
