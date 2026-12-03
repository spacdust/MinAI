# Progress Log

Dokumen ini mencatat status pengerjaan aktual dari proyek **MinAI (Admin AI)**.

## Status Saat Ini
- **Fase Aktif**: Fase 6 Selesai + Pengembangan Fitur Operasional Lanjutan (CRM, Auto-Labeling, Live Sync, History Sync)
- **Tanggal Update**: 2026-12-03

---

## Checklist Tahapan

### Fase 0: Perancangan & Dokumentasi Awal
- [x] Menentukan stack inti: Baileys (WhatsApp) + DeepSeek API (LLM) + SQLite + React & Vite (Dashboard UI)
- [x] Merancang alur penanganan lead iklan Facebook (CTWA tracking, debouncing, human takeover, tool calling)
- [x] Merancang struktur folder monorepo (`server/`, `client/`, `knowledge/`, `data/`, `docs/`)
- [x] Merancang skema database SQLite dan kontrak API / Socket.IO
- [x] Membuat dokumentasi awal di folder `docs/` (`README.md`, `architecture.md`, `progress.md`, `nextplan.md`, `fixed-bug.md`)

### Fase 1: Setup Proyek & Scaffolding
- [x] Inisialisasi `server/` (Node.js + TypeScript + Express + Socket.IO + Pino)
- [x] Inisialisasi `client/` (React + Vite + TypeScript + Tailwind CSS v4 + shadcn/ui)
- [x] Setup template `.env.example`, `.gitignore`, dan script dev concurrent (`npm run dev`, `npm run build`, `npm run typecheck`)

### Fase 2: Database & Knowledge Base
- [x] Implementasi koneksi SQLite (`node:sqlite`) dan migrasi tabel (`leads`, `messages`, `orders`, `bot_settings`)
- [x] Membuat template awal `knowledge/` (`system-rules.md`, `products.md`, `faq.md`, `ads-mapping.json`)
- [x] Implementasi `knowledge/loader.ts` dengan dukungan hot-reload & REST API (`GET/PUT /api/knowledge`, `/api/leads`, `/api/orders`, `/api/settings`)

### Fase 3: Engine WhatsApp (Baileys)
- [x] Koneksi Baileys + emit QR & status ke Socket.IO + auto-reconnect (`server/src/whatsapp/client.ts`)
- [x] Filter pesan (abaikan grup, broadcast, status) & ekstraksi metadata iklan FB (`externalAdReply` + `ads-mapping.json`)
- [x] Implementasi `debouncer.ts` untuk menggabungkan chat beruntun per JID
- [x] Implementasi deteksi balasan manual admin dari HP (`fromMe` non-bot) untuk auto-pause + endpoint balas manual dari Dashboard (`/api/leads/:id/reply`)

### Fase 4: Otak LLM (DeepSeek)
- [x] Integrasi DeepSeek API (`deepseek-chat`) dengan struktur prompt ramah *Context Caching* (`server/src/llm/promptBuilder.ts`, `deepseek.ts`)
- [x] Implementasi tool calling (`save_order`, `update_lead_status`, `escalate_to_human`) di `server/src/llm/tools.ts`
- [x] Integrasi pipeline Baileys ↔ Debouncer ↔ DeepSeek ↔ SQLite (`registerMessageProcessor`)

### Fase 5: Dashboard Web (React + Vite)
- [x] Layout utama (`Sidebar.tsx`) & koneksi Socket.IO client real-time (`App.tsx`)
- [x] Halaman Status WA & Pairing QR real-time (`OverviewPage.tsx` dengan `qrcode.react`)
- [x] Halaman Live Inbox (`InboxPage.tsx`: list chat, bubble chat, manual reply, toggle Pause/Resume AI)
- [x] Halaman Leads & Orders (`LeadsOrdersPage.tsx`: daftar lead iklan FB, status funnel, update status order)
- [x] Halaman Knowledge & Rules Editor (`KnowledgePage.tsx`) + Settings (`SettingsPage.tsx`)

### Fase 6: Uji Coba & Hardening
- [x] Verifikasi `typecheck` & `build` production single-port (`client/dist` + `server/dist`)
- [x] Smoke test end-to-end: SQLite + Prompt Builder (penggabungan bubble chat) + Tool Calling (`save_order` & `escalate_to_human` auto-pause)
- [ ] Uji live dengan nomor WhatsApp & `DEEPSEEK_API_KEY` asli di `.env` (langkah operasional user)

---

## Catatan Update
- **2026-12-03 (Opsi Hapus Data Saat Putuskan & Ganti Nomor)**: Menambahkan opsi centang *Sekaligus bersihkan data kontak & chat* pada konfirmasi **Putuskan & Ganti Nomor** di `SettingsPage.tsx` (`POST /api/whatsapp/logout` dengan `{ clearData }`).
- **2026-12-03 (Popup Progress Sinkronisasi Riwayat & Perbaikan Chat Preview)**: Menambahkan komponen `HistorySyncBanner.tsx` (popup mini di atas dengan progress bar `%`, ukuran data KB/MB, jumlah kontak/pesan, serta detail paket yang bisa diperluas/ditutup), endpoint `GET /api/whatsapp/history-sync`, serta memperbaiki subquery `last_sender` dan `last_message_preview` di `leadRepo` agar mengurutkan berdasarkan `created_at DESC, id DESC`.
- **2026-12-03 (Status `HISTORY_CHAT` & Auto-Pause Riwayat Sync)**: Menambahkan status funnel `HISTORY_CHAT` (*Riwayat Lama*) pada `LeadStatus` (`repositories.ts`, `routes.ts`, `types/index.ts`, `labels.ts`, `InboxPage.tsx`), serta mengatur agar kontak/chat baru hasil `historySyncRepo.ingestChunk()` otomatis berstatus `HISTORY_CHAT` dengan `is_paused = 1` (mode **Dijeda**, bukan AI aktif).
- **2026-12-03 (Bersihkan Data Kontak & Chat + Filter Kotak Masuk)**: Menambahkan fitur **Bersihkan Data Kontak & Chat** (`POST /api/data/clear-contacts-chats` + `historySyncRepo.clearContactsAndChats()`) di **Pengaturan → Backup & Data**, serta menyaring **Kotak Masuk** (`InboxPage.tsx`) agar hanya menampilkan nomor yang memiliki riwayat chat (bukan kontak kosong dari phonebook).
- **2026-12-03 (Full History & Contacts Sync Baileys)**: Menambahkan opsi `sync_full_history` (default ON) di `db.ts`, `SettingsPage.tsx`, dan `client.ts` (`messaging-history.set` & `contacts.upsert`) + `historySyncRepo.ingestChunk()` di `repositories.ts` untuk menyedot kontak & riwayat chat saat scan QR secara aman tanpa memicu balasan AI, serta event `history:synced` ke UI.
- **2026-12-03 (Live-Update Socket.IO Seluruh Halaman)**: Membuat shared Socket.IO singleton `client/src/lib/socket.ts`, melengkapi event server (`labels:updated`, `crm:updated`, `order:updated`, `knowledge:updated`, `settings:updated`), serta memasang listener live & auto-resync saat `connect` di `App.tsx`, `InboxPage.tsx`, `LeadsOrdersPage.tsx`, `CrmPage.tsx`, `KnowledgePage.tsx`, dan `SettingsPage.tsx`.
- **2026-12-03 (Jam Kirim CRM WIB)**: Menambahkan pengaturan `auto_crm_hours_enabled`, `auto_crm_start_time` (default `08:00`), dan `auto_crm_end_time` (default `21:00`) berbasis zona waktu `Asia/Jakarta` di `crmScheduler.ts` dan UI `CrmPage.tsx`.
- **2026-12-03 (Auto-Labeling Dinamis & Halaman List Kontak)**:
  - Mengubah tab **Prospek & Pesanan** menjadi halaman **List Kontak** (`LeadsOrdersPage.tsx` & `Sidebar.tsx`).
  - Menambahkan engine aturan auto-labeling dinamis (`server/src/whatsapp/autoLabeler.ts`) + tab **Auto-Labeling** di `SettingsPage.tsx` (`auto_labeling_rules`), sehingga aturan pasang/lepas label WA berdasarkan kata kunci, status, order, maupun layer Follow-Up/CRM bisa dikonfigurasi dari UI.
- **2026-12-03 (CRM Repeat Order 1–30 Hari & Prioritas Antrean Kirim)**:
  - Menambahkan tabel `crm_contacts`, `crmRepo`, `server/src/whatsapp/crmScheduler.ts`, dan halaman `CrmPage.tsx` (daftar pelanggan CRM, import CSV/VCF, sinkron dari pesanan, jadwal layer 1–30 hari, serta trigger label WA).
  - Menambahkan `server/src/whatsapp/sendQueue.ts` agar pengiriman pesan CRM & Follow-Up memiliki jeda aman (*cooldown*) dan selalu mendahulukan antrean chat aktif CS.
- **2026-12-02 (Handover Order Lengkap & Eskalasi Luar Knowledge)**: Menambahkan saklar ON/OFF `auto_handover_on_order` (jeda AI & alihkan ke admin saat `save_order` terpanggil) dan `auto_escalate_unknown` (eskalasi ke admin jika pertanyaan di luar katalog & FAQ) di `db.ts`, `tools.ts`, `promptBuilder.ts`, dan tab **Aturan CS** (`KnowledgePage.tsx`).
- **2026-12-02 (Toggle Ambil No. WA dari Nomor Customer)**: Menambahkan saklar `auto_use_customer_phone` (default ON) tepat di atas *Format Data Order* di tab **Aturan CS** (`KnowledgePage.tsx`) serta instruksi otomatis di `promptBuilder.ts` agar bot langsung memakai nomor WA pengirim tanpa meminta customer mengetik ulang No. WA.
- **2026-12-02 (Field Nama Toko / Brand di Aturan CS)**: Menambahkan input **Nama Toko / Brand** di tab **Aturan CS** (`KnowledgePage.tsx` & `knowledgeParser.ts`) serta mengisi default **Super Durian** di `knowledge/system-rules.md`.
- **2026-12-02 (Toggle Deteksi Otomatis Iklan FB)**: Menambahkan pengaturan `fb_auto_detect` (default ON) di `db.ts`, `messageHandler.ts`, dan saklar **Deteksi Otomatis Iklan FB (CTWA)** di halaman **Pengaturan** (`SettingsPage.tsx`).
- **2026-12-02 (Logo & Favicon MinAI)**: Membuat logo vektor custom untuk **MinAI** (`MinAiLogo.tsx` & `client/public/favicon.svg`) dengan ikon *chat bubble* + *AI spark* bergradien hijau-toska, serta memasangnya pada favicon (`client/index.html`) dan `Sidebar.tsx`.
- **2026-12-02 (Format Teks Resmi WhatsApp)**: Menambahkan aturan format WhatsApp di `promptBuilder.ts` (`*tebal*` 1 bintang, bukan `**dua bintang**`) dan fungsi `formatForWhatsApp()` di `deepseek.ts` yang otomatis mengonversi `**teks**` → `*teks*` dan heading Markdown sebelum dikirim ke WhatsApp maupun simulator.
- **2026-12-02 (Kirim Gambar ala WA Web)**: Menambahkan fitur kirim gambar dari **Kotak Masuk** (`InboxPage.tsx`) melalui tombol pilih file, *drag & drop* langsung ke area chat, maupun *paste* (Ctrl+V) dengan pratinjau & keterangan (*caption*), terhubung ke `POST /api/leads/:id/send-image` (`multer`) dan `sendWhatsAppImage()` di `client.ts`.
- **2026-12-02 (Dukungan Semua Format Pesan & Notifikasi Telpon)**:
  - **Backend**: Menambahkan `server/src/whatsapp/media.ts` (`downloadMediaMessage` ke `data/media/`), route `GET /api/media/:filename`, kolom `message_type`, `media_url`, `media_mime`, `media_name` di `messages`, dukungan gambar/video/audio/dokumen/stiker/lokasi/kontak di `messageHandler.ts`, serta listener `socket.ev.on("call")` untuk mencatat panggilan masuk sebagai notifikasi di chat.
  - **Frontend**: `InboxPage.tsx` kini menampilkan pratinjau gambar (dengan modal zoom), video, audio/voice note, dokumen (unduh), serta pil notifikasi panggilan masuk + toast notifikasi `wa:call`.
- **2026-12-02 (Manajemen & Sinkronisasi Daftar WA)**:
  - **Backend & Baileys**: Menambahkan tabel `wa_labels` & `lead_labels` (`db.ts`, `repositories.ts`), listener App State Sync (`labels.edit` & `labels.association`), serta aksi dua arah (`addLabel`, `addChatLabel`, `removeChatLabel` di `client.ts`) + REST API `/api/labels` & `/api/leads/:id/labels`.
  - **AI Tool**: DeepSeek kini melihat daftar WA yang tersedia dan dapat memasang daftar otomatis via tool `assign_chat_label`.
  - **Frontend**: Dropdown **Daftar** di header `InboxPage.tsx` (centang/lepas daftar per chat), filter daftar WA di kotak masuk, serta `LabelsModal.tsx` untuk buat, ubah nama/warna, dan hapus daftar.
- **2026-12-02 (Rebranding ke MinAI)**: Mengganti seluruh nama aplikasi dan identitas default bot menjadi **MinAI (Admin AI)** di `Sidebar.tsx`, `client/index.html`, `routes.ts`, `knowledge/system-rules.md`, `knowledge/products.md`, serta dokumentasi `docs/`.
- **2026-12-02 (Foto Profil WA Customer)**: Menambahkan pengambilan foto profil WA otomatis di background (`fetchProfilePictureUrl` di `client.ts` & `messageHandler.ts`), kolom `avatar_url` di SQLite, serta komponen `LeadAvatar.tsx` (dengan fallback otomatis ke inisial jika foto profil privat/kedaluwarsa) di `InboxPage` dan `OverviewPage`.
- **2026-12-02 (Auto Nama Pelanggan, Edit Nama & Hapus Chat)**:
  - Menambahkan kolom `custom_name` di tabel `leads` (`db.ts`, `repositories.ts`).
  - Auto-deteksi nama penerima dari format chat (`Nama Penerima: ...` di `messageHandler.ts`) dan melalui tool AI `update_customer_name` + `save_order` (`tools.ts`).
  - Menambahkan fitur edit nama manual (`PATCH /api/leads/:id/name`) dan hapus chat/prospek dengan konfirmasi (`DELETE /api/leads/:id`) di `InboxPage.tsx`.
- **2026-12-02 (Deteksi Nomor WA Akurat)**: Menambahkan `resolvePhoneNumber()` di `server/src/whatsapp/client.ts` & `messageHandler.ts` untuk otomatis mengekstrak nomor HP asli dari `@s.whatsapp.net`, `msg.key.remoteJidAlt`, maupun `signalRepository.lidMapping.getPNForLID()` saat customer masuk memakai `@lid`.
- **2026-12-02 (Lokalisasi Bahasa Indonesia)**: Seluruh tampilan frontend (`Sidebar`, `TopBar`, `OverviewPage`, `InboxPage`, `LeadsOrdersPage`, `KnowledgePage`, `SettingsPage`, beserta label status prospek/pesanan/koneksi WA di `client/src/utils/labels.ts`) kini sepenuhnya menggunakan Bahasa Indonesia.
- **2026-12-02 (Upgrade Skala 100+ Leads/Hari)**:
  - **Backend** (`repositories.ts` & `routes.ts`): Menambahkan `leadRepo.query()` & `orderRepo.query()` dengan pagination, filter tanggal (`today` / `7d` / `all`), filter status & search, `GET /api/stats` (metrik harian & performa per campaign FB Ads), `PATCH /api/leads/:id/status`, serta endpoint Export CSV (`/api/leads/export` & `/api/orders/export`).
  - **Frontend**: `OverviewPage` kini menampilkan Lead Hari Ini, Order Hari Ini, Conversion Rate, dan Performa Campaign FB; `InboxPage` dilengkapi filter cepat (`Semua`, `Butuh Admin`, `Paused`, `Iklan FB`), indikator "Menunggu Balasan", preview pesan terakhir, dan dropdown ubah status funnel; `LeadsOrdersPage` dilengkapi filter bar, pagination, dan tombol Export CSV.
- **2026-11-26 (UI/UX Polish Pass)**: Menambahkan **Plus Jakarta Sans + JetBrains Mono** (`index.html` & `index.css`), penajaman kontras permukaan (*surface depth*), **Global Top Bar** (`TopBar.tsx`), **Floating Toast Notifications** (`toast.tsx`) untuk feedback aksi & event real-time (`order:created`, `bot:escalation`), **Segmented Control** (`segmented-control.tsx`), **Checklist Kesiapan Bot + Lead Terbaru** di `OverviewPage`, serta penyempurnaan **Live Inbox** (avatar inisial, timestamp bubble chat, banner Human Takeover) dan **Quick Prompt Chips** di Simulator.
- **2026-11-26 (Update Dark Mode)**: Menambahkan fitur **Dark Mode ON/OFF** di bagian bawah sidebar (`Sidebar.tsx` + `App.tsx` + tema `.dark` di `index.css`) yang otomatis tersimpan di `localStorage`.
- **2026-11-26 (Upgrade Knowledge & Simulator)**: Merombak halaman **Knowledge & Rules** (`KnowledgePage.tsx` + `knowledgeParser.ts`) menjadi editor **Form Visual** (Katalog Produk, Persona & Guardrails CS, Q&A Builder FAQ, dan Campaign Table Mapping Iklan FB) lengkap dengan toggle **Mode Teks/Raw** serta **Test Simulator Mini** (`POST /api/llm/test`) untuk menguji jawaban AI langsung dari browser.
- **2026-11-26 (Update Menu WA & QR)**: Manajemen pairing QR & sesi Baileys digabungkan ke dalam menu **Pengaturan** (`SettingsPage.tsx`) agar sidebar tetap ringkas (5 menu utama), sementara **Overview** menampilkan metrik dan status singkat dengan tombol pintas ke Pengaturan.
- **2026-11-26 (Update Settings LLM)**: Menambahkan konfigurasi LLM di halaman **Pengaturan** (`SettingsPage.tsx`) dan endpoint `POST /api/llm/models`: kolom **API Key** wajib selalu tampil (dengan fallback `.env` bila tersedia), pilihan **Default DeepSeek URL (`https://api.deepseek.com`)** atau **Manual Endpoint URL**, serta **auto-scan daftar model** otomatis setelah API Key diinput.
- **2026-11-26 (Tahap 4–6)**: Seluruh otak DeepSeek (`promptBuilder.ts`, `tools.ts`, `deepseek.ts`) dan Dashboard React + Vite (`OverviewPage`, `InboxPage`, `LeadsOrdersPage`, `KnowledgePage`, `SettingsPage`) selesai dibangun. `npm run typecheck`, `npm run build`, serta smoke test end-to-end (SQLite + Prompt Builder + Tool Calling `save_order` & `escalate_to_human`) lulus tanpa error.
- **2026-11-26 (Tahap 3)**: Engine WhatsApp menggunakan `@whiskeysockets/baileys` v7 selesai dibangun: koneksi multi-device, auto-reconnect, QR & status real-time via Socket.IO, deteksi iklan FB CTWA (`externalAdReply` & keyword mapping), `MessageDebouncer`, deteksi balasan admin dari HP (`fromMe` non-bot) untuk auto-pause, serta REST API `/api/whatsapp/*` & `/api/leads/:id/reply`. `typecheck` dan `build` lulus tanpa error.
- **2026-11-26 (Tahap 2)**: Modul SQLite (`server/src/database/db.ts` & `repositories.ts`) menggunakan `node:sqlite` bawaan Node.js v26 dan template `knowledge/` (`system-rules.md`, `products.md`, `faq.md`, `ads-mapping.json`) selesai dibuat beserta `knowledge/loader.ts` dan endpoint REST `/api/*`. Verifikasi `typecheck`, `build`, dan inisialisasi runtime `data/bot.db` lulus tanpa error.
- **2026-11-26 (Tahap 1)**: Fondasi monorepo selesai dibuat dan terverifikasi (`npm run install:all`, `npm run typecheck`, `npm run build` lulus tanpa error). Backend (`server/`) menyediakan endpoint `/api/health`, Socket.IO, dan static serving `client/dist`; Frontend (`client/`) menggunakan React + Vite + Tailwind CSS v4 + komponen awal shadcn/ui (`Button`, `Badge`, `Card`) dengan proxy `/api` dan `/socket.io` ke backend.
- **2026-11-26 (Tahap 0)**: Seluruh dokumen perancangan awal berhasil dibuat. Keputusan arsitektur mencakup penambahan frontend **React + Vite** agar manajemen QR, live chat, dan product knowledge jauh lebih fluid melalui browser.
