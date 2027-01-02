---
trigger: always_on
---

# Aturan Test Batas, Sinkronisasi Asumsi, & Verifikasi QA

Setiap kali menambah fitur, mengubah batas/aturan sistem, atau memperbaiki bug di repository ini:

1. **Periksa Rantai Penuh (UI ↔ Backend ↔ SQL)**:
   - Pastikan perubahan batas atau aturan (seperti durasi maksimal, kuota batch, filter status, label, atau timezone) disinkronkan di seluruh lapisan: input/tampilan frontend, parser/scheduler backend, dan query SQL di repository.
   - Pastikan logika kelayakan di tampilan UI (mis. `followUpUtils.ts`, `crmUtils.ts`) selaras dengan query kandidat di backend (`leadRepo`, `crmRepo`, `automationLogRepo`).
2. **Audit Wajib Sampai ke Akar (Setiap File & Baris Kode)**:
   - Saat mengaudit bug atau alur sistem, **jangan hanya cek 1 fungsi utama atau mengandalkan pencarian sekilas** — telusuri **semua call site, scheduler, tool handler, route API, dan jalur fallback/pengiriman** di setiap file terkait, lalu baca baris-baris kodenya secara langsung.
   - Periksa urutan eksekusi, edge case (mis. argumen tool/caption, respons terpotong `finish_reason === "length"`, regex `/g` stateful, race condition sebelum kirim), dan laporkan setiap file serta nomor baris yang diaudit secara faktual.
3. **Tambahkan Test Piramida Lengkap (Boundary + Fuzz + API Contract + Browser E2E)**:
   - **Boundary & Invariant (`server/tests/boundary-invariants.test.mjs`)**: Untuk setiap perbaikan bug atau perubahan aturan penting, tambahkan kasus uji batas ekstrem (*boundary / invariant test*), misalnya nilai minimum/maksimum, pencegahan *starvation* kuota batch, multi-LID/label, serta isolasi multi-akun.
   - **Fuzzing / Property-Based (`server/tests/fuzz-invariants.test.mjs`)**: Untuk perubahan parser teks, pencarian SQL, atau aturan ekstraksi, tambahkan/perbarui kasus uji input acak (*fuzzing*) agar tahan terhadap karakter simbol, emoji, spasi ganda, atau payload rusak.
   - **HTTP API & Socket.IO Contract (`server/tests/api-contract.test.mjs`)**: Untuk endpoint REST atau event Socket.IO baru/diubah, tambahkan verifikasi HTTP status (`200/400/404`), isolasi `accountId`, dan payload event.
   - **Browser UI E2E (`tests/e2e/*.mjs`, `npm run test:e2e`)**: Untuk perubahan layout, modal/pop-up, atau alur UI penting di React, pastikan test Playwright headless (cek 0 console error, 0 layout overflow, dan interaksi nyata) tetap lulus sebelum push/rilis.
   - Semua test wajib menggunakan `DB_PATH` dan `ACTIVITY_LOGS_DIR` sementara (temp dir) agar tidak pernah mengotori `data/bot.db` atau `data/logs/` produksi.
4. **Verifikasi Sebelum Selesai**:
   - Jalankan `npm run typecheck` dan `npm test` setelah edit terakhir (serta `npm run test:e2e` bila mengubah UI/frontend atau sebelum rilis) dan pastikan seluruh test lulus tanpa kegagalan.
