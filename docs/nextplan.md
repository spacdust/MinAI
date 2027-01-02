# Next Plan (Roadmap Implementasi)

Dokumen ini berisi rencana langkah implementasi secara bertahap setelah dokumen perancangan awal disetujui.

---

## Tahap 1 — Fondasi Monorepo & Konfigurasi
**Target**: Lingkungan development backend & frontend berjalan bersamaan dengan mulus.
1. Buat root `.gitignore` (mengecualikan `node_modules/`, `data/`, `.env`, `dist/`) dan `.env.example` (`PORT`, `DEEPSEEK_API_KEY`, `DEBOUNCE_MS`, `AUTO_PAUSE_MINUTES`, `ADMIN_PHONES`).
2. Setup `server/` menggunakan TypeScript, Express, Socket.IO, Pino, dan `dotenv`.
3. Setup `client/` menggunakan `vite` (template `react-ts`), Tailwind CSS, **shadcn/ui**, `lucide-react`, dan `socket.io-client`.
4. Konfigurasi proxy Vite (`/api` dan `/socket.io` mengarah ke port backend saat development) agar tidak ada masalah CORS.

---

## Tahap 2 — Database SQLite & Struktur Knowledge
**Target**: Penyimpanan lokal dan file *Product Knowledge* siap pakai.
1. Buat `server/src/database/db.ts` untuk auto-create tabel `leads`, `messages`, `orders`, dan `bot_settings` di `data/bot.db`.
2. Buat repository query yang rapi di `server/src/database/repositories.ts`.
3. Buat folder `knowledge/` berisi template terstruktur:
   - `system-rules.md` (aturan persona CS, larangan mengarang harga/ongkir, tata cara closing).
   - `products.md` (placeholder katalog produk & promo untuk diisi user).
   - `faq.md` (placeholder FAQ umum).
   - `ads-mapping.json` (contoh mapping campaign iklan FB).
4. Buat `knowledge/loader.ts` agar perubahan file langsung terbaca tanpa restart server.

---

## Tahap 3 — Mesin WhatsApp (Baileys) & Pipeline Pesan
**Target**: WhatsApp bisa login via QR di browser, menerima pesan, menampung chat beruntun, dan mendeteksi takeover admin.
1. Implementasikan `whatsapp/client.ts` menggunakan `useMultiFileAuthState` ke `data/auth_info_baileys/`, emit `wa:qr` & `wa:status` via Socket.IO, serta penanganan reconnect menggunakan `@hapi/boom`.
2. Implementasikan `whatsapp/messageHandler.ts`:
   - Abaikan pesan grup/status/newsletter.
   - Ekstrak teks pesan & metadata iklan FB (`externalAdReply`).
   - Simpan `wa_message_id` pesan yang dikirim bot ke memori/DB; jika terdeteksi `fromMe === true` dengan ID lain, tandai lead sebagai `is_paused = 1` (admin membalas dari HP).
3. Implementasikan `whatsapp/debouncer.ts` (penampung pesan per JID sebelum dipanggil LLM).

---

## Tahap 4 — Integrasi Otak DeepSeek & Tools
**Target**: Bot mampu menjawab cerdas sesuai *knowledge*, mencatat order, dan melakukan eskalasi.
1. Implementasikan `llm/deepseek.ts` memakai `openai` SDK dengan `baseURL: 'https://api.deepseek.com'`.
2. Implementasikan `llm/promptBuilder.ts` yang menjaga urutan statis (Rules + Products + FAQ) di paling atas demi efisiensi *Context Caching*.
3. Implementasikan `llm/tools.ts`:
   - `save_order`: validasi data & simpan ke tabel `orders`, emit `order:created` ke dashboard.
   - `update_lead_status`: update funnel di tabel `leads`, emit `lead:updated`.
   - `escalate_to_human`: aktifkan pause lead, set status `NEED_HUMAN`, kirim notifikasi ke dashboard (dan opsional WA admin).

---

## Tahap 5 — Dashboard Web React + Vite
**Target**: Antarmuka browser yang fluid, responsif, dan real-time untuk CS/Owner.
1. **Sidebar & Layout**: Navigasi cepat antar modul + indikator koneksi WA live di header.
2. **Halaman Koneksi & Overview**: Tampilan QR Code real-time untuk pairing, tombol disconnect/reset session, dan ringkasan statistik hari ini (total lead FB, chat aktif, order masuk).
3. **Halaman Live Inbox**:
   - Daftar chat di kiri (badge status funnel, badge asal iklan FB, indikator AI Aktif/Paused).
   - Ruang percakapan di kanan (update instan via Socket.IO), tombol **Pause / Resume AI**, dan form balas manual oleh admin.
4. **Halaman Leads & Orders**: Tabel pencarian, filter status, dan detail pesanan customer.
5. **Halaman Knowledge & Settings**: Editor teks/markdown langsung di browser untuk edit `products.md`, `system-rules.md`, `faq.md`, `ads-mapping.json`, serta slider/input pengaturan `debounce_ms` dan toggle ON/OFF bot global.

---

## Tahap 6 — Pengujian & Siap Pakai
1. Uji end-to-end dengan skenario lead iklan FB nyata (chat 3–4 bubble beruntun, tanya harga, komplain/eskalasi, lalu closing order).
2. Uji *Human Takeover* baik dari Dashboard maupun langsung dari aplikasi WhatsApp HP.
3. Siapkan script `npm run build` & `npm start` di mana backend menyajikan `client/dist` dalam satu proses yang siap dijalankan di lokal maupun VPS/PM2.
