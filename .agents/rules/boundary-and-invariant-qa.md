---
trigger: always_on
---

# Aturan Test Batas, Sinkronisasi Asumsi, & Verifikasi QA

Setiap kali menambah fitur, mengubah batas/aturan sistem, atau memperbaiki bug di repository ini:

1. **Periksa Rantai Penuh (UI ↔ Backend ↔ SQL)**:
   - Pastikan perubahan batas atau aturan (seperti durasi maksimal, kuota batch, filter status, label, atau timezone) disinkronkan di seluruh lapisan: input/tampilan frontend, parser/scheduler backend, dan query SQL di repository.
   - Pastikan logika kelayakan di tampilan UI (mis. `followUpUtils.ts`, `crmUtils.ts`) selaras dengan query kandidat di backend (`leadRepo`, `crmRepo`, `automationLogRepo`).
2. **Tambahkan Test Batas & Invarian**:
   - Untuk setiap perbaikan bug atau perubahan aturan penting, tambahkan kasus uji batas ekstrem (*boundary / invariant test*) di `server/tests/boundary-invariants.test.mjs` (atau suite QA terkait), misalnya nilai minimum/maksimum, pencegahan *starvation* kuota batch, multi-LID/label, serta isolasi multi-akun.
   - Semua test wajib menggunakan `DB_PATH` dan `ACTIVITY_LOGS_DIR` sementara (temp dir) agar tidak pernah mengotori `data/bot.db` atau `data/logs/` produksi.
3. **Verifikasi Sebelum Selesai**:
   - Jalankan `npm run typecheck` dan `npm test` setelah edit terakhir dan pastikan seluruh test lulus tanpa kegagalan.
