<div align="center">
  <img src="client/public/favicon.svg" alt="MinAI Logo" width="76" height="76" />
  <h1>MinAI</h1>
  <p><strong>Admin AI WhatsApp CS Otomatis</strong> untuk menangani chat pelanggan, prospek iklan Facebook, pencatatan pesanan, dan sinkronisasi kontak WhatsApp.</p>
</div>

---

## Fitur Utama

- **Kotak Masuk Real-Time**: Pantau dan balas chat WhatsApp pelanggan secara langsung (teks & media), lengkap dengan filter (**Semua**, **Butuh Admin**, **AI**, **Dijeda**), label WhatsApp, status prospek, serta ambil alih manual (*Jeda AI* / *Lanjutkan AI*).
- **Balasan AI Berbasis Knowledge**: Bot AI menjawab pertanyaan pelanggan secara otomatis berdasarkan **Product Knowledge**, **FAQ**, **Aturan CS**, dan **Pemetaan Iklan FB** yang dapat diedit langsung dari dashboard.
- **Otomatisasi Order & Eskalasi**:
  - Pencatatan pesanan otomatis ke database (`save_order`) dan pengalihan (*handover*) ke admin saat data order lengkap.
  - Eskalasi otomatis ke admin jika pelanggan mengajukan pertanyaan di luar *Product Knowledge* & FAQ.
  - Opsi menggunakan nomor WhatsApp pelanggan secara otomatis pada format order.
- **Auto-Simpan Kontak ke WhatsApp Device Utama**:
  - Toggle ON/OFF dengan **3 pilihan trigger** (*Saat Order Masuk*, *Saat Nama Customer Diketahui*, atau *Setiap Chat Baru Masuk*), format penamaan fleksibel (`SD - {nama}`), simpan manual per chat, serta ekspor **vCard (`.vcf`)** & **CSV**.
- **Pengaturan Lengkap via Dashboard**: Konfigurasi API Key / Base URL / Model LLM (DeepSeek / OpenAI-compatible), perilaku bot, serta pairing **WhatsApp QR (Baileys)** langsung dari browser tanpa perlu edit file `.env`.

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
