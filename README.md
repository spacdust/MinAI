<div align="center">
  <img src="client/public/favicon.svg" alt="MinAI Logo" width="76" height="76" />
  <h1>MinAI</h1>
  <p><strong>Admin AI WhatsApp CS Otomatis</strong> untuk menangani chat pelanggan, prospek iklan Facebook, pencatatan pesanan, dan sinkronisasi kontak WhatsApp.</p>
</div>

---

## Fitur Utama

- **Multi-Nomor WhatsApp Terisolasi, Kode Pairing, & Salin Pengaturan**: Kelola 1 atau banyak nomor WhatsApp dalam 1 aplikasi dengan **1 API Key AI** bersama, sementara chat, data pelanggan, pesanan, label WA, follow-up, CRM, dan pengaturan bot terisolasi per nomor lewat **Account Switcher** di top bar. Mendukung login via **Scan QR Code**, **Kode Pairing (8 digit)**, serta fitur **Salin Pengaturan dari Akun Lain** kapan saja dari tab Pengaturan.
- **Kotak Masuk Real-Time**: Pantau dan balas chat WhatsApp pelanggan secara langsung (teks & media), lengkap dengan filter cepat (**Semua**, **Butuh Admin**, **AI**, **Dijeda**, **Follow-Up**, **CRM**, **Iklan FB**), label WhatsApp, status prospek/CRM (`Butuh Admin` merah vs `CRM Butuh Admin` oranye), serta ambil alih manual (*Jeda AI* / *Lanjutkan AI*).
- **Balasan AI Berbasis Knowledge**: Bot AI menjawab pertanyaan pelanggan secara otomatis berdasarkan **Product Knowledge**, **FAQ**, **Aturan CS** (otomatis sinkron dengan identitas **Nama CS Bot**), dan **Pemetaan Iklan FB** yang dapat diedit langsung dari dashboard.
- **Otomatisasi Order & Eskalasi**:
  - Pencatatan pesanan otomatis ke database (`save_order`) dan pengalihan (*handover*) ke admin saat data order lengkap.
  - Eskalasi otomatis ke admin jika pelanggan mengajukan pertanyaan di luar *Product Knowledge* & FAQ atau mengirim media non-teks (opsional).
  - Opsi menggunakan nomor WhatsApp pelanggan secara otomatis pada format order.
- **Follow-Up Prospek Terjadwal (Manual & AI)**:
  - Follow-up bertahap untuk chat belum closing (maks 24 jam/layer, aktif 48 jam terakhir) dengan dukungan **lampiran gambar per layer**, **Jam Kirim WIB (format 24 jam)**, opsi **Lewati Chat Berlabel WA**, opsi **Reset Tahap Saat Dibalas**, tombol **Uji Preview AI**, serta **Kirim Sekarang / Jeda / Reset Tahap** langsung dari tabel Antrean ber-pagination.
- **CRM Repeat Order (1–30 Hari), Skip Minggu, & Jam Kirim WIB**:
  - Jadwal follow-up pelanggan bertahap hingga 30 hari setelah order/label pemicu (`auto_crm_require_label`), mendukung pesan manual maupun mode AI, lampiran gambar per layer, **Jam Kirim CRM (WIB 24 jam)**, opsi **Lewati Hari Minggu** (otomatis masuk antrean Senin), serta status **CRM Butuh Admin** (`CRM_NEED_HUMAN`) saat pelanggan CRM membalas.
  - Sinkronisasi otomatis dari pesanan & label, ubah tahap per baris / massal, *quick chat drawer*, dan pagination.
- **Auto-Labeling Dinamis & Label WA**:
  - Aturan auto-labeling fleksibel di **Pengaturan → Auto-Labeling** (berdasarkan kata kunci, status, order ke-N / Repeat Order `RO 1..3`, layer Follow-Up/CRM, atau saat label WA dipasang) lengkap dengan preset 1-klik dan urut drag-and-drop, tersinkron dua arah dengan WhatsApp Business.
- **Data Pelanggan & Profil Lengkap Customer**:
  - Halaman **Data Pelanggan** dengan avatar WA, profil lengkap pelanggan (nama, no. WA, alamat, kota, email, catatan admin, total & riwayat pesanan, sumber iklan), pencarian hingga ke alamat/catatan, filter tanggal/status/label/simpan kontak, ekspor CSV & `.vcf`, serta simpan kontak langsung ke WhatsApp.
  - Opsi **Sinkronisasi Kontak & Riwayat Chat Penuh** saat scan QR tanpa memicu balasan AI.
- **Live Sync Multi-Halaman**: Semua halaman (**Ringkasan**, **Kotak Masuk**, **Data Pelanggan**, **Follow-Up**, **CRM**, **Produk & Aturan**, **Pengaturan**) tersinkron secara real-time via Socket.IO tanpa perlu refresh browser manual.
- **Pengaturan Lengkap via Dashboard**: Konfigurasi API Key / Base URL / Model LLM (DeepSeek / OpenAI-compatible), perilaku bot, serta pairing **WhatsApp QR & Kode Pairing (Baileys)** dan backup ZIP langsung dari browser.

## Struktur Folder

```text
.
├── client/          # Frontend React + Vite + Tailwind CSS
├── server/          # Backend Express + Socket.IO + SQLite + Baileys
├── docs/            # Dokumentasi arsitektur & catatan pengembangan
├── knowledge/       # File pengetahuan toko (di-ignore Git agar tetap lokal)
├── data/            # Database SQLite, media, & sesi auth WA (di-ignore Git)
└── package.json     # Script monorepo (install:all, dev, build, start)
```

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

3. **Build, uji, & jalankan mode produksi**:
   ```bash
   npm run typecheck
   npm test
   npm run build
   npm start
   ```

4. **Konfigurasi awal di aplikasi**:
   - Buka dashboard di browser, masuk ke menu **Pengaturan** untuk memasukkan API Key LLM dan scan QR WhatsApp.
   - Masuk ke menu **Produk & Aturan** untuk mengisi daftar produk, FAQ, dan aturan CS toko Anda.

## Teknologi

- **Frontend**: React, TypeScript, Vite, Tailwind CSS, Lucide Icons
- **Backend**: Node.js, Express, TypeScript, Socket.IO
- **Database**: SQLite (`node:sqlite`)
- **WhatsApp**: `@whiskeysockets/baileys`
- **LLM**: OpenAI SDK (DeepSeek / OpenAI-compatible endpoint)
