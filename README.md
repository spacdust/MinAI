<div align="center">
  <img src="client/public/favicon.svg" alt="MinAI Logo" width="76" height="76" />
  <h1>MinAI</h1>
  <p><strong>Admin AI WhatsApp CS Otomatis</strong> untuk menangani chat pelanggan, prospek iklan Facebook, pencatatan pesanan, dan sinkronisasi kontak WhatsApp.</p>
</div>

---

## Fitur Utama

- **Kotak Masuk Real-Time**: Pantau dan balas chat WhatsApp pelanggan secara langsung (teks & media), lengkap dengan filter (**Semua**, **Butuh Admin**, **AI**, **Dijeda**), daftar/label WhatsApp, status prospek, serta ambil alih manual (*Jeda AI* / *Lanjutkan AI*).
- **Balasan AI Berbasis Knowledge**: Bot AI menjawab pertanyaan pelanggan secara otomatis berdasarkan **Product Knowledge**, **FAQ**, **Aturan CS**, dan **Pemetaan Iklan FB** yang dapat diedit langsung dari dashboard.
- **Otomatisasi Order & Eskalasi**:
  - Pencatatan pesanan otomatis ke database (`save_order`) dan pengalihan (*handover*) ke admin saat data order lengkap.
  - Eskalasi otomatis ke admin jika pelanggan mengajukan pertanyaan di luar *Product Knowledge* & FAQ atau mengirim media non-teks (opsional).
  - Opsi menggunakan nomor WhatsApp pelanggan secara otomatis pada format order.
- **CRM Repeat Order (1–30 Hari) & Jam Kirim WIB**:
  - Jadwal follow-up pelanggan bertahap hingga 30 hari setelah order/label pemicu (`auto_crm_require_label`), mendukung pesan manual maupun mode AI.
  - Pengaturan **Jam Kirim CRM (WIB)** (default `08:00`–`21:00` WIB) serta antrean pengiriman prioritas (`sendQueue.ts`) yang selalu mendahulukan balasan aktif CS.
  - Tambah kontak manual, sinkron dari pesanan, dan import/export **vCard (`.vcf`)** & **CSV**.
- **Auto-Labeling Dinamis & Daftar WA**:
  - Aturan auto-labeling fleksibel di **Pengaturan → Auto-Labeling** (berdasarkan kata kunci, status prospek, order tersimpan, atau layer Follow-Up/CRM), tersinkron dua arah dengan label WhatsApp Business.
- **List Kontak & Full History Sync (Baileys)**:
  - Halaman **List Kontak** dengan filter tanggal/status, ekspor CSV & `.vcf`, serta simpan kontak langsung ke WhatsApp.
  - Opsi **Sinkronisasi Kontak & Riwayat Chat Penuh** saat scan QR tanpa memicu balasan AI.
- **Live Sync Multi-Halaman**: Semua halaman (**Ringkasan**, **Inbox**, **List Kontak**, **CRM**, **Knowledge**, **Pengaturan**) tersinkron secara real-time via Socket.IO tanpa perlu refresh browser manual.
- **Pengaturan Lengkap via Dashboard**: Konfigurasi API Key / Base URL / Model LLM (DeepSeek / OpenAI-compatible), perilaku bot, serta pairing **WhatsApp QR (Baileys)** dan backup ZIP langsung dari browser.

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

3. **Build & jalankan mode produksi**:
   ```bash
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
