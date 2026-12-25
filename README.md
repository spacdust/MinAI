<div align="center">
  <img src="client/public/favicon.svg" alt="MinAI Logo" width="76" height="76" />
  <h1>MinAI</h1>
  <p>Aplikasi admin WhatsApp berbasis AI untuk melayani chat pelanggan, melacak prospek iklan Facebook, mencatat pesanan, follow-up otomatis, dan mengelola repeat order CRM dalam satu dashboard.</p>
</div>

---

## Fitur Utama

### 1. Multi-Nomor WhatsApp dalam Satu Aplikasi
- Jalankan satu atau beberapa nomor WhatsApp CS secara bersamaan dan berpindah akun lewat menu di bagian atas dashboard.
- Data chat, pelanggan, pesanan, label WhatsApp, knowledge base, jadwal follow-up, CRM, dan pengaturan perilaku bot terisolasi per akun CS.
- API Key, Base URL, dan Model AI cukup diatur satu kali di level aplikasi sehingga dipakai bersama oleh seluruh akun.
- Mendukung koneksi lewat **Scan QR** maupun **Kode Pairing 8 digit**, plus fitur **Salin Pengaturan** dari akun lain dan **Cek Sisa Saldo API Key AI** (mendukung DeepSeek, DeepInfra, dan OpenRouter).

### 2. Dashboard Ringkasan & Analitik
- Memantau jumlah chat masuk, prospek aktif, pesanan, tingkat konversi, serta ringkasan performa iklan Facebook (CTWA).
- Dilengkapi grafik performa per layer untuk Follow-Up dan CRM (hitungan per pesan dan per pelanggan lengkap dengan persentase).
- Seluruh dashboard mendukung filter rentang waktu: **Hari Ini**, **7 Hari**, **30 Hari**, **Semua**, dan **Tanggal Custom**.

### 3. Kotak Masuk Real-Time
- Membalas chat langsung dari browser dengan dukungan teks, gambar (*drag & drop* atau *paste*), video, audio/voice note, dokumen, stiker, pembatas tanggal ala WhatsApp, serta notifikasi panggilan masuk.
- Dilengkapi **Balasan Cepat (`/`)** dan **Saran Balasan AI (`✨`)** untuk mengisi otomatis draft balasan sesuai konteks chat maupun merapikan poin ketikan admin ke gaya bahasa CS sebelum dikirim.
- Filter cepat berdasarkan status (`Butuh Admin`, `CRM Butuh Admin`, `AI`, `Dijeda`, `Follow-Up`, `CRM`, `Iklan FB`) dan label WhatsApp.
- Jika admin membalas langsung dari HP, mode AI otomatis dijeda agar balasan manusia dan bot tidak bertabrakan.

### 4. CS AI, Katalog Produk, & Pencatatan Order
- AI menjawab pertanyaan pelanggan berdasarkan **Produk**, **FAQ**, **Aturan CS**, dan **Pemetaan Iklan FB** yang dapat diubah lewat form visual maupun mode teks.
- Ketika data pemesanan pelanggan sudah lengkap, AI otomatis mencatat pesanan ke database, memperbarui nama pelanggan, dan mengalihkan percakapan ke admin beserta notifikasi WhatsApp.
- Pertanyaan di luar knowledge atau pesan media non-teks dapat dialihkan otomatis ke admin.

### 5. Follow-Up Prospek Terjadwal
- Mengirim follow-up bertahap (mode template manual atau AI, bisa disertai gambar) untuk prospek yang belum order.
- Menggunakan gerbang **Pending** saat kontak baru masuk atau sinkronisasi awal agar label WhatsApp dari HP terbaca penuh terlebih dahulu sebelum masuk antrean **Aktif** (mencegah follow-up terkirim ke chat yang sudah berlabel).
- Menampilkan label WhatsApp dan waktu kirim layer terakhir di daftar antrean, lengkap dengan pengaturan jam kirim aktif, jeda antar pesan, opsi reset saat pelanggan membalas, serta preview AI.

### 6. CRM Repeat Order (1–30 Hari)
- Menjadwalkan pesan repeat order bertahap hingga 30 hari berdasarkan pesanan atau label pemicu WhatsApp.
- Mendukung mode manual maupun AI dengan **switch on/off AI CRM (`crm_ai_enabled`) yang terpisah dari AI Akuisisi**, **Instruksi AI Khusus CRM (After-Sales)** (opsi gabung atau terpisah dari aturan CS utama) agar AI tidak terkesan memaksa repeat order saat pelanggan memberi testimoni positif, **katalog produk khusus CRM**, opsi mengaktifkan kembali AI setelah layer terkirim, dan fallback otomatis ke `CRM Butuh Admin` jika AI gagal.
- Dilengkapi pengaturan jam kirim aktif, opsi **Lewati Hari Minggu**, tampilan label WhatsApp, waktu kirim layer terakhir, ubah tahap satuan/massal, serta *quick chat drawer*.

### 7. Auto-Labeling Dinamis, Data Pelanggan, & Sinkronisasi Riwayat
- Aturan pasang/lepas label WhatsApp otomatis berdasarkan kata kunci, status prospek, order ke-N (`RO 1..3`), layer Follow-Up/CRM, atau saat label tertentu dipasang, lengkap dengan preset 1-klik dan urut *drag-and-drop*.
- Direktori **Data Pelanggan** menyimpan profil lengkap (nama, nomor WA, alamat, kota, email, link Sharelok Google Maps, catatan, riwayat order, label WA, status simpan kontak), mendukung **ubah Tahap/Status & pasang/lepas Label WA secara satuan maupun massal (checkbox)**, simpan kontak ke buku alamat WA, serta ekspor CSV/JSON lengkap beserta riwayat chat dan file `.vcf`.
- Opsi **Sinkronisasi Kontak & Riwayat Chat Penuh** saat scan QR menarik kontak (termasuk status tersimpan dari HP) dan chat pra-bot dengan status **Arsip Chat** (`HISTORY_CHAT`) serta mode AI dijeda otomatis agar bot tidak membalas chat lama.

### 8. Backup, Pemulihan Data, & Manajemen Storage VPS
- **Manajemen Storage VPS** di tab **Pengaturan → Backup & Data** untuk memantau kapasitas disk server (`fs.statfsSync`), rincian SQLite + WAL, Media Chat vs Media Terproteksi (produk/FU/CRM tidak ikut terhapus), Log Aktivitas, dan file temp; lengkap dengan **Simulasi (Dry-Run)** pembersihan media berdasarkan umur/tipe/orphan, **Optimasi DB (`VACUUM`)**, **Auto-Cleanup Terjadwal** (tiap 6 jam + pembersihan darurat saat disk melewati ambang batas %), serta **Batas Ukuran Auto-Download Media Masuk (MB)**.
- **Backup Config JSON** per akun untuk menyimpan pengaturan dan knowledge base.
- **Backup & Restore Produk** khusus katalog produk (`.json` / `.md`) langsung di halaman **Produk & Harga** maupun **Katalog Khusus CRM**.
- **Download Backup ZIP Lengkap** yang berisi snapshot database SQLite, seluruh folder knowledge semua akun, dan media.
- Fitur **Bersihkan Data Kontak & Chat** per akun jika ingin mereset data chat tanpa menghapus daftar kontak CRM atau pengaturan bot.

### 9. Log Aktivitas per Nomor WA (JSONL Terpisah)
- Menu & halaman khusus **Log Aktivitas** (`LogsPage.tsx`) untuk memantau semua aksi **Admin**, **Bot AI**, dan **Sistem** secara real-time per nomor WhatsApp tanpa membebani `bot.db` (disimpan di file harian `data/logs/account-<id>/YYYY-MM-DD.jsonl` dengan retensi otomatis 30 hari & masking API Key).
- Dilengkapi filter tanggal, aktor, kategori, pencarian teks, bersihkan log, serta **Ekspor CSV & JSON**.

---

## Struktur Folder

```text
.
├── client/          # Frontend React + Vite + Tailwind CSS
├── server/          # Backend Express + Socket.IO + SQLite + Baileys
├── docs/            # Dokumentasi arsitektur, progress, & catatan perbaikan bug
├── knowledge/       # File pengetahuan toko per akun (di-ignore Git agar tetap lokal)
├── data/            # Database SQLite, media, & sesi auth WA (di-ignore Git)
└── package.json     # Script monorepo (install:all, dev, build, start)
```

---

## Cara Menjalankan

> Prasyarat: **Node.js >= 22** (menggunakan modul bawaan `node:sqlite`).

1. **Install semua dependensi**:
   ```bash
   npm run install:all
   ```

2. **Jalankan mode development** (server + client):
   ```bash
   npm run dev
   ```

3. **Typecheck, uji QA, build, & jalankan mode produksi**:
   ```bash
   npm run typecheck
   npm test
   npm run test:realcase
   npm run build
   npm start
   ```
   Atau di Windows, klik dua kali [`start-minai.bat`](start-minai.bat) untuk otomatis cek update (`git pull --ff-only`), install dependensi bila berubah, build, dan menjalankan `npm start`. Untuk server Linux / VPS (PM2), gunakan [`start-minai.sh`](start-minai.sh) yang juga mendukung `exit code 42` auto-update dengan antrean build (`flock`) agar aman untuk multi-instance.

4. **Pengaturan awal di dashboard**:
   - Buka dashboard di browser, lalu masuk ke **Pengaturan** untuk mengisi API Key AI dan menghubungkan WhatsApp lewat QR atau Kode Pairing.
   - Masuk ke **Produk & Aturan** untuk mengisi daftar produk, FAQ, dan aturan CS toko Anda.

---

## Teknologi

- **Frontend**: React, TypeScript, Vite, Tailwind CSS, Lucide Icons
- **Backend**: Node.js, Express, TypeScript, Socket.IO
- **Database**: SQLite (`node:sqlite`)
- **WhatsApp**: `@whiskeysockets/baileys`
- **LLM**: OpenAI SDK (kompatibel dengan DeepSeek, DeepInfra, OpenRouter, dan endpoint OpenAI-compatible lainnya)
