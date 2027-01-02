# Aturan Keamanan Privasi & Identitas Sebelum Push ke GitHub

Repository ini bersifat **public**. Sebelum melakukan `git commit` atau `git push` ke GitHub:

1. **Dilarang Keras Memasukkan Data Sensitif / Identitas Produksi ke File Tracked**:
   - Jangan pernah menuliskan **IP VPS produksi**, **IP LAN lokal**, **domain privat**, **port spesifik instance produksi**, **username admin asli**, **password**, **API key**, **token**, atau **file `.env*` / `data/`** ke dalam kode sumber, test, script, maupun dokumentasi (`docs/`, `README.md`).
   - Gunakan placeholder generik seperti `<VPS_IP>`, `<LAN_IP>`, `<PORT>`, `cs1` / `cs2` / `agent1` di kode, script contoh, test, dan dokumentasi.
   - Konfigurasi spesifik build/server (seperti `VITE_DEFAULT_SERVER_HOST` atau `VITE_USERNAME_PORT_MAP`) wajib diletakkan di file lokal yang ter-ignore Git (`client/.env.local`, `.env`).

2. **Audit Wajib Sebelum `git commit` & `git push`**:
   - Jalankan pemeriksaan `git status` dan `git diff --cached` (serta `git grep` untuk pola IP/port/identitas sensitif) sebelum commit/push untuk memastikan tidak ada kebocoran identitas atau rahasia.
   - Jika terlanjur ter-commit sebelum push, perbaiki terlebih dahulu sebelum `git push`.
