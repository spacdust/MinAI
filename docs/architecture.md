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
- **WhatsApp Client**: `@whiskeysockets/baileys`, `@hapi/boom`, `pino`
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
├── server/                         # Backend Node.js + Baileys + DeepSeek + REST/WS API
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                # Entry point server, init DB, Baileys, Express & Socket.IO
│       ├── config/
│       │   └── env.ts              # Validasi environment variables (.env)
│       ├── whatsapp/
│       │   ├── client.ts           # Koneksi Baileys, QR emitter, auto-reconnect, history sync, labels, calls
│       │   ├── messageHandler.ts   # Filter pesan, deteksi iklan FB, cek takeover & admin HP
│       │   ├── debouncer.ts        # Penampung chat beruntun per JID (2.5 - 3 detik)
│       │   ├── sendQueue.ts        # Antrean kirim prioritas (CS > Follow-Up/CRM) & cooldown
│       │   ├── followUpScheduler.ts# Scheduler follow-up otomatis
│       │   ├── crmScheduler.ts     # Scheduler CRM repeat order (1-30 hari) + window jam WIB
│       │   ├── autoLabeler.ts      # Engine aturan auto-labeling dinamis
│       │   ├── contactSync.ts      # Auto-simpan kontak ke WhatsApp
│       │   └── media.ts            # Unduh & simpan media pesan masuk/keluar
│       ├── llm/
│       │   ├── deepseek.ts         # Wrapper DeepSeek / OpenAI-compatible API + tool calls
│       │   ├── promptBuilder.ts    # Susunan system prompt (cache-friendly) + history
│       │   └── tools.ts            # Definisi & eksekusi tools (save_order, assign_chat_label, dll.)
│       ├── knowledge/
│       │   └── loader.ts           # Membaca, validasi, dan update file folder knowledge/
│       ├── database/
│       │   ├── db.ts               # Koneksi SQLite (node:sqlite) & inisialisasi tabel
│       │   └── repositories.ts     # Query helper (leads, messages, orders, labels, crm_contacts, historySyncRepo)
│       ├── api/
│       │   └── routes.ts           # REST API & Socket.IO emitter untuk dashboard React
│       └── utils/
│           ├── logger.ts           # Logger terstruktur (Pino)
│           └── phone.ts            # Normalisasi JID & nomor HP (628xxx)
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
        │   ├── CrmPage.tsx         # Manajemen CRM 1-30 hari + Jam Kirim WIB + import/export
        │   ├── KnowledgePage.tsx   # Editor Product Knowledge, Rules, & Mapping Iklan FB
        │   └── SettingsPage.tsx    # Pengaturan koneksi WA/QR, AI, Follow-Up, Auto-Labeling, & Backup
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

### Tabel `leads`
| Kolom | Tipe | Keterangan |
| :--- | :--- | :--- |
| `id` | INTEGER PK | ID internal |
| `jid` | TEXT UNIQUE | WhatsApp JID (`628xxx@s.whatsapp.net`) |
| `phone` | TEXT | Nomor telepon ternormalisasi |
| `push_name` | TEXT | Nama profil WA |
| `ad_source` | TEXT | Sumber / URL / ID iklan FB (jika ada) |
| `ad_title` | TEXT | Judul iklan FB / nama kampanye |
| `status` | TEXT | `NEW_LEAD`, `ASKING`, `INTERESTED`, `CLOSING`, `ORDERED`, `NEED_HUMAN` |
| `is_paused` | INTEGER | `0` = AI aktif, `1` = Human Takeover |
| `paused_until` | DATETIME | Opsional batas waktu auto-resume |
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
| `key` | TEXT PK | Nama konfigurasi (`bot_enabled`, `debounce_ms`, `auto_pause_minutes`, dll.) |
| `value` | TEXT | Nilai konfigurasi (JSON/String) |
| `updated_at` | DATETIME | Timestamp update |

---

## 8. Kontrak REST API & WebSocket (Backend ↔ React Vite)

### REST Endpoints
- `GET /api/health` — Cek status server.
- `GET /api/whatsapp/status` — Status koneksi WA (`disconnected`, `connecting`, `qr`, `connected`), nomor terhubung, dan statistik dasar.
- `POST /api/whatsapp/logout` — Putus sesi WA & generate QR baru.
- `GET /api/leads` — List lead (filter status, search nama/nomor, pagination).
- `GET /api/leads/:id/messages` — Riwayat chat per lead.
- `POST /api/leads/:id/reply` — Admin kirim pesan manual via Dashboard (otomatis set `sender_type = 'admin'` dan pause bot jika aktif).
- `POST /api/leads/:id/toggle-pause` — Pause / Resume AI untuk lead tertentu.
- `GET /api/orders` & `PATCH /api/orders/:id` — Lihat & update status order.
- `GET /api/knowledge` & `PUT /api/knowledge/:filename` — Baca & simpan file di folder `knowledge/` + hot-reload cache.
- `GET /api/settings` & `PUT /api/settings` — Baca & ubah konfigurasi runtime bot.

### Socket.IO Events (Real-Time)
- `wa:status` — Perubahan state koneksi Baileys.
- `wa:qr` — Data string QR terbaru untuk dirender di React.
- `chat:message` — Pesan baru masuk/keluar (langsung update UI Inbox tanpa refresh).
- `lead:updated` — Perubahan status funnel atau state pause lead.
- `order:created` — Notifikasi order baru berhasil dicatat oleh DeepSeek tool.
