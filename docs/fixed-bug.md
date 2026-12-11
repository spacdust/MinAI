# Fixed Bug Log

Dokumen ini digunakan untuk mencatat setiap bug/error yang ditemukan selama proses pengembangan maupun operasional, beserta akar masalah dan perbaikannya agar mudah dilacak di masa depan.

> Saat ini proyek masih berada pada tahap perancangan awal (Fase 0), sehingga belum ada catatan bug yang diperbaiki.

---

## Format Pencatatan Bug

Setiap bug yang sudah diperbaiki wajib dicatat menggunakan format berikut:

```markdown
### [BUG-XXX] Judul Singkat Masalah
- **Tanggal Ditemukan / Diperbaiki**: YYYY-MM-DD
- **Komponen**: (Contoh: `server/whatsapp`, `server/llm`, `client/inbox`, `database`)
- **Tingkat Keparahan**: Critical / High / Medium / Low
- **Gejala (Symptom)**: Penjelasan singkat error atau perilaku yang salah.
- **Akar Masalah (Root Cause)**: Penyebab teknis terjadinya bug.
- **Perbaikan (Fix)**: Perubahan yang dilakukan beserta file terkait.
- **Status**: Resolved / Verified
```

---

## Daftar Bug Teratasi

### [BUG-033] Socket Baileys Tetap Berjalan Saat Akun Dihapus/Logout di Tengah Proses Startup
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/whatsapp/client.ts` (`startWhatsApp`)
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Jika akun CS baru dibuat lalu langsung dihapus/di-logout sebelum `fetchLatestWaWebVersion()` selesai, `startWhatsApp()` tetap melanjutkan `makeWASocket()` dan memancarkan QR code untuk akun yang sudah dihapus hingga timeout.
- **Akar Masalah (Root Cause)**: Tidak ada pengecekan ulang `accountRepo.findById(accountId)` dan `rt.isStarting` setelah proses `await` asinkron sebelum memanggil `makeWASocket()`.
- **Perbaikan (Fix)**: Menambahkan guard `if (!accountRepo.findById(accountId) || !rt.isStarting)` tepat sebelum `makeWASocket()` di `client.ts`.
- **Status**: Resolved / Verified

### [BUG-032] Drawer Preview Chat (`ChatQuickDrawer`) Terbuka dari Atas Lalu Scroll ke Bawah
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-10
- **Komponen**: `client/src/components/ChatQuickDrawer.tsx`
- **Tingkat Keparahan**: Low
- **Gejala (Symptom)**: Saat tombol **Chat** diklik di halaman CRM atau Follow-Up, drawer terbuka di posisi paling atas lalu terlihat *scroll* turun ke pesan terakhir. Ukuran drawer juga terasa sempit (`max-w-md`).
- **Akar Masalah (Root Cause)**: `useEffect` memanggil `bottomRef.current?.scrollIntoView({ behavior: "smooth" })` saat data pesan awal dimuat.
- **Perbaikan (Fix)**: Menggunakan `useLayoutEffect` + `scrollContainerRef.current.scrollTop = scrollHeight` secara instan saat pembukaan awal drawer, `behavior: "smooth"` hanya untuk pesan baru berikutnya, melebarkan drawer menjadi `max-w-2xl` dengan tipografi & input lebih lega, serta mendukung tutup cepat via tombol `Escape`.
- **Status**: Resolved / Verified

### [BUG-031] Aturan Auto-Label `on_status` (`ORDERED`) Terlewat Saat `save_order` Berjalan Bersamaan dengan `on_order`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-10
- **Komponen**: `server/llm/tools.ts`, `server/whatsapp/debouncer.ts`, `server/whatsapp/client.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**:
  1. Saat AI memanggil tool `save_order`, jika akun memiliki aturan Auto-Labeling `on_order` dan `on_status` (`ORDERED`) sekaligus, aturan `on_status` bisa ter-skip diam-diam.
  2. `MessageDebouncer` belum memiliki `.catch()` untuk flush error, dan `historySyncIdleTimer` belum di-clear saat logout/reconnect.
- **Akar Masalah (Root Cause)**: `applyAutoLabelRules(..., "on_order")` dipanggil tanpa `await` sebelum `applyAutoLabelRules(..., "on_status")`, sehingga guard `activeLabelRuleLeads` memblokir panggilan kedua yang berjalan serentak. Selain itu `lead:updated` di `save_order` di-emit sebelum `auto_label_on_order_name` selesai dipasang.
- **Perbaikan (Fix)**: Menjalankan kedua `applyAutoLabelRules` secara berurutan (`await`), meng-emit `lead:updated` beserta `labels` terbaru setelah `auto_label_on_order_name` terpasang, menambahkan `.catch()` di `debouncer.ts`, dan membersihkan `rt.historySyncIdleTimer` di `client.ts`.
- **Status**: Resolved / Verified

### [BUG-030] Backup Knowledge Multi-Akun, Race Condition Scheduler AI, & Validasi Hapus Akun
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-10
- **Komponen**: `server/utils/backup.ts`, `server/whatsapp/followUpScheduler.ts`, `server/whatsapp/crmScheduler.ts`, `server/whatsapp/sendQueue.ts`, `server/api/routes/accountsRoutes.ts`, `server/llm/deepseek.ts`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**:
  1. `createBackupZipBuffer()` dan `getBackupInfo()` hanya membaca file level-atas di `knowledge/`, sehingga folder `knowledge/accounts/<id>/` milik akun CS ke-2+ tidak ikut ter-backup.
  2. Jika customer membalas chat atau status lead/CRM berubah saat AI sedang men-generate pesan Follow-Up/CRM, pesan terjadwal masih berpotensi terkirim sesaat setelah respons LLM selesai.
  3. `DELETE /api/accounts/:id` memanggil `logoutWhatsApp(id)` sebelum memvalidasi apakah akun masih > 1 atau ditemukan, dan belum membersihkan `sendQueue` akun yang dihapus.
  4. `createLlmClient()` belum memiliki timeout eksplisit sehingga 1 slot paralel berpotensi tertahan lama saat provider AI hang.
- **Akar Masalah (Root Cause)**: Pembacaan folder knowledge tidak rekursif, kurangnya re-verifikasi DB tepat sebelum kirim WA di scheduler, urutan validasi hapus akun, serta belum adanya `timeout` pada instance `OpenAI`.
- **Perbaikan (Fix)**:
  1. Menambahkan `collectFilesRecursive()` di `backup.ts` agar semua sub-folder `knowledge/accounts/*` ikut terhitung dan ter-backup ke ZIP.
  2. Menambahkan re-verifikasi `leadRepo.findById()` / `crmRepo.findById()` (status, jeda, `last_message_at`, `step`) tepat sebelum `sendWhatsAppImage` / `sendWhatsAppText` di `followUpScheduler.ts` dan `crmScheduler.ts`.
  3. Memvalidasi daftar akun sebelum `logoutWhatsApp(id)` di `accountsRoutes.ts` dan menambahkan `clearAccountQueue()` di `sendQueue.ts`.
  4. Menambahkan `timeout: 45_000` di `createLlmClient()` (`deepseek.ts`).
- **Status**: Resolved / Verified

### [BUG-029] Kebocoran Event Socket.IO Lintas Akun CS di 4 Halaman Frontend
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-10
- **Komponen**: `client/src/pages/LeadsOrdersPage.tsx`, `client/src/pages/KnowledgePage.tsx`, `client/src/pages/SettingsPage.tsx`, `client/src/pages/InboxPage.tsx`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat 2+ akun CS aktif bersamaan, pembaruan label WA, knowledge, pengaturan, atau aksi bersihkan data pada akun lain dapat ikut memperbarui state UI/membersihkan chat yang sedang terbuka di akun aktif.
- **Akar Masalah (Root Cause)**: Listener Socket.IO (`onLabelsUpdated`, `onKnowledgeUpdated`, `onSettingsUpdated`, `onDataCleared`, `scheduleRefresh`) pada keempat halaman tersebut belum memeriksa `payload.accountId !== getActiveAccountId()`.
- **Perbaikan (Fix)**: Menambahkan guard `accountId !== undefined && accountId !== getActiveAccountId()` pada seluruh listener Socket.IO di `LeadsOrdersPage.tsx`, `KnowledgePage.tsx`, `SettingsPage.tsx`, dan `InboxPage.tsx`.
- **Status**: Resolved / Verified

### [BUG-028] Status Kontak Tersimpan & Relasi Yatim pada Sinkronisasi/Reset Riwayat Chat
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-10
- **Komponen**: `server/whatsapp/waHistorySync.ts`, `server/database/repos/historySyncRepo.ts`, `server/tests/enterprise-qa.test.mjs`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**:
  1. Kontak yang sudah tersimpan di buku alamat HP utama (`name` terisi dari WhatsApp) tetap memiliki `contact_saved_at = NULL` saat disinkronisasi lewat `contacts.upsert`, `contacts.update`, atau `messaging-history.set`.
  2. Saat menjalankan **Bersihkan Data Kontak & Chat** (`clearContactsAndChats`), cache `wa_chat_labels` masih tersisa dan `crm_contacts.lead_id` tetap menunjuk ke ID `leads` lama yang sudah terhapus (yatim).
- **Akar Masalah (Root Cause)**:
  1. `waHistorySync.ts` memanggil `resolveContactInput(..., { markSaved: false })`, sehingga `customName` dan `contactSaved` tidak pernah terisi dari `c.name`.
  2. `historySyncRepo.clearContactsAndChats()` hanya menghapus `messages`, `lead_labels`, dan `leads` tanpa membersihkan `wa_chat_labels` dan tanpa me-reset `crm_contacts.lead_id = NULL`.
- **Perbaikan (Fix)**:
  1. Mengubah `markSaved: true` pada `contacts.upsert`, `contacts.update`, dan `messaging-history.set` di `waHistorySync.ts` (tetap aman karena `resolveContactInput` hanya menandai tersimpan jika `c.name` tidak kosong).
  2. Menambahkan penghapusan `wa_chat_labels` dan `UPDATE crm_contacts SET lead_id = NULL` di `historySyncRepo.clearContactsAndChats()`.
  3. Menambahkan verifikasi QA di `server/tests/enterprise-qa.test.mjs` (termasuk memastikan pesan `bot` yang sudah ada tidak tertimpa oleh pesan `fromMe` history sync).
- **Status**: Resolved / Verified

### [BUG-027] Tanda Negatif (`USD -7.44`) pada Saldo DeepInfra (`stripe_balance`)
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-10
- **Komponen**: `server/llm/deepseek.ts` (`fetchLlmBalance`)
- **Tingkat Keparahan**: Low
- **Gejala (Symptom)**: Widget **Sisa Saldo API Key AI (DeepInfra)** menampilkan angka negatif `USD -7.44`.
- **Akar Masalah (Root Cause)**: DeepInfra mengembalikan `checklist.stripe_balance` mengikuti konvensi Stripe, di mana saldo kredit prabayar bernilai negatif (misal `-7.44` berarti sisa kredit `$7.44`).
- **Perbaikan (Fix)**: Membalik tanda `stripe_balance` (`-Number(obj.stripe_balance) - recentUsage`) di `fetchLlmBalance()` sehingga tampil positif akurat `USD 7.44`.
- **Status**: Resolved / Verified

### [BUG-026] Label Hantu (Sudah Dihapus di HP) Masih Tertinggal Saat Sinkronisasi WA & Bocor ke CRM
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-09
- **Komponen**: `server/whatsapp/client.ts`, `server/database/repositories.ts`, `server/api/routes.ts`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Ketika label WA (seperti `Order selesai`) sudah dihapus langsung dari HP lalu user menekan **Sinkron Label WA** atau **Sinkron dari Pesanan & Label** di halaman CRM, kontak tersebut masih terbaca memiliki label lama dan tetap masuk ke daftar CRM.
- **Akar Masalah (Root Cause)**:
  1. Saat `executeWaLabelResync()` mereset `app-state-sync-version.regular` dan memanggil `resyncAppState(["regular"], true)`, Baileys hanya memancarkan event `labels.association` (`type: "add"`) untuk chat yang masih berlabel aktif, tanpa menghapus baris lama di `wa_chat_labels` dan `lead_labels` yang tidak lagi ada di snapshot WA.
  2. Endpoint `POST /api/crm/contacts/sync-orders` langsung menjalankan `crmRepo.syncFromExistingOrders()` tanpa memicu `resyncWaLabels()` terlebih dahulu.
- **Perbaikan (Fix)**:
  1. Menambahkan `labelRepo.reconcileAccountChatLabels()` (`repositories.ts`) untuk memangkas baris `wa_chat_labels` dan `lead_labels` yang tidak ada di snapshot `resyncWaLabels()`, sekaligus memanggil `crmRepo.unenrollOnTriggerLabel()` bila label pemicu CRM dilepas.
  2. Mengumpulkan snapshot `resyncSnapshotAssocs` selama `executeWaLabelResync()` (`client.ts`), menunggu seluruh handler `labels.association` selesai, lalu menjalankan rekonsiliasi dan memancarkan `lead:updated` + `crm:updated`.
  3. Memanggil `await resyncWaLabels(accountId, true)` pada `POST /api/crm/contacts/sync-orders` (`routes.ts`) sebelum `syncFromExistingOrders()` bila WA terhubung.
- **Status**: Resolved / Verified

### [BUG-025] Kontak CRM Berstatus `CRM_NEED_HUMAN` / `NEED_HUMAN` Tetap Muncul di Tab "Siap Kirim"
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-09
- **Komponen**: `server/database/repositories.ts`, `client/types/index.ts`, `client/pages/CrmPage.tsx`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Kontak CRM yang sudah jatuh tempo (misal `last_order_at` 5 hari lalu) tetap muncul di tab **Siap Kirim** dengan teks `"Siap kirim (menunggu jam aktif/antrean)"`, namun tidak terkirim otomatis oleh scheduler meskipun sudah lewat 60 detik.
- **Akar Masalah (Root Cause)**: `crmScheduler.ts` (`sendCrmLayerToContact`) sengaja menahan pengiriman otomatis apabila lead terkait berstatus `CRM_NEED_HUMAN` atau `NEED_HUMAN` (menunggu balasan admin). Namun `crmRepo.list()` belum menyertakan `lead_status` sehingga `formatCrmCountdown()` di `CrmPage.tsx` tetap mengelompokkan kontak tersebut ke **Siap Kirim**.
- **Perbaikan (Fix)**: Menambahkan `l.status as lead_status` pada query `crmRepo.list()` (`repositories.ts`) dan tipe `CrmContact` (`client/src/types/index.ts`), serta menampilkan status `"Menunggu balasan admin (Butuh Admin)"` di `formatCrmCountdown()` (`CrmPage.tsx`) agar kontak tersebut tidak lagi masuk tab **Siap Kirim**.
- **Status**: Resolved / Verified

### [BUG-024] Infinite Loop Generate QR & Reconnect Error 408 pada Akun yang Belum Pernah Login
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-08
- **Komponen**: `server/whatsapp/client.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Ketika akun baru ditambahkan tetapi belum di-scan QR-nya, terminal terus-menerus mencetak `WhatsApp QR code generated` dan `WhatsApp connection closed (statusCode: 408, errorMessage: "QR refs attempts ended")` setiap ~2 menit tanpa henti.
- **Akar Masalah (Root Cause)**: Pada handler `connection === "close"` di `client.ts`, `shouldReconnect` hanya mengecek `!isLoggedOut && !tooMany405`, sehingga disconnect akibat timeout QR (`statusCode === 408` + `"QR refs attempts ended"`) tetap memicu `startWhatsApp()` ulang terus-menerus.
- **Perbaikan (Fix)**: Menambahkan deteksi `isQrTimeout = statusCode === 408 && /qr refs/i.test(errorMessage)` dan menghentikan `shouldReconnect` saat QR timeout agar akun kembali ke status `disconnected` dengan tenang sampai user mengklik Hubungkan / Scan QR lagi.
- **Status**: Resolved / Verified

### [BUG-023] Truncation Batas 200/500 Data pada Antrean Follow-Up & CRM + Dangling `crm_contacts.lead_id` Saat Hapus Lead
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-07
- **Komponen**: `server/database/repositories.ts` (`leadRepo.deleteById`, `crmRepo.list`, `automationLogRepo.getFollowUpMetrics`)
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**:
  1. Pada skala 100+ leads/hari, `getFollowUpMetrics()` memotong `queue` & `eligibleQueueCount` di `LIMIT 200`, dan `crmRepo.list()` memotong daftar CRM di `LIMIT 500`.
  2. Saat lead dihapus via `DELETE /api/leads/:id`, `crm_contacts.lead_id` tetap menyimpan ID lead lama sehingga tombol **Chat** di CRM mengarah ke lead yang sudah dihapus.
- **Perbaikan (Fix)**: Menaikkan batas `LIMIT` menjadi `2000` pada `getFollowUpMetrics()` dan `crmRepo.list()`, serta menambahkan `UPDATE crm_contacts SET lead_id = NULL WHERE lead_id = ?` di `leadRepo.deleteById()`.
- **Status**: Resolved / Verified

### [BUG-022] Perbaikan 8 Bug Hasil Matrix Testing (Chat AI, Follow-Up, CRM, Multi-Akun)
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-07
- **Komponen**: `server/whatsapp` (`crmScheduler.ts`, `followUpScheduler.ts`), `server/database/repositories.ts`, `client/pages` (`FollowUpPage.tsx`, `CrmPage.tsx`)
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**:
  1. Pelanggan berstatus `CRM_NEED_HUMAN` masih bisa dikirimi pesan CRM sebelum admin membalas.
  2. Perubahan `settings` / `labels` / `data:cleared` di Akun #2 dapat menimpa state UI Akun #1 pada halaman Follow-Up & CRM.
  3. `auto_crm_skip_sunday` belum dicek ulang inside callback `enqueueCrm`.
  4. Sortir `Jadwal CRM Terdekat` memakai `last_crm_at` untuk `step > 0` (seharusnya `last_order_at`).
  5. `getNextScheduleInfo()` di Follow-Up belum menampilkan status `Dilewati (Berlabel)` saat `followup_skip_labeled_leads` aktif.
  6. Saat `followup_reset_on_customer_reply = false`, jeda layer `>= 1` masih memakai `last_followup_at` lama setelah AI membalas chat.
  7. `listFollowUpCandidates()` belum mengecualikan `CRM_NEED_HUMAN` dan `HISTORY_CHAT`.
  8. `FollowUpPage.tsx` belum mendengarkan event `labels:updated`.
- **Perbaikan (Fix)**: Menambahkan guard `CRM_NEED_HUMAN` & re-check `isSundayWib` di `crmScheduler.ts`, filter `CRM_NEED_HUMAN`/`HISTORY_CHAT` di `listFollowUpCandidates()`, pemakaian `Math.max(lastMsgMs, lastFuMs)` pada `followUpScheduler.ts` & `FollowUpPage.tsx`, filter `accountId` pada seluruh listener Socket.IO di `FollowUpPage.tsx` & `CrmPage.tsx`, listener `labels:updated` & indikator `Dilewati (Berlabel)` di `FollowUpPage.tsx`, serta perbaikan sortir `next_due` berbasis `last_order_at` di `CrmPage.tsx`.
- **Status**: Resolved / Verified

### [BUG-021] Garis Border & Divider Terlihat Hitam Pekat di Beberapa Halaman (Tailwind CSS v4)
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-07
- **Komponen**: `client/src/index.css` (global styling semua halaman)
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Elemen dengan class `border`, `border-b`, `border-t`, atau `divide-y` tanpa suffix warna eksplisit tampil sebagai garis hitam pekat (kurang clean).
- **Akar Masalah (Root Cause)**: Di Tailwind CSS v4, warna default `border` adalah `currentColor` (teks gelap), berbeda dengan Tailwind v3 yang memakai warna border netral secara otomatis jika tidak didefinisikan di `@layer base`.
- **Perbaikan (Fix)**: Menambahkan aturan `@layer base` di `client/src/index.css` untuk menyetel `border-color: var(--color-border, currentColor)` pada `*, ::after, ::before, ::backdrop, ::file-selector-button`, sehingga seluruh border/divider di semua halaman otomatis memakai warna `--border` yang lembut (light & dark mode).
- **Status**: Resolved / Verified

### [BUG-020] Format Nomor HP di Ekspor CSV Menjadi Notasi Ilmiah (`6.28E+12`) di Excel
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-07
- **Komponen**: `server/database/repositories.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Saat file CSV hasil ekspor Data Pelanggan / Pesanan dibuka di Microsoft Excel, kolom `No. HP` berubah menjadi format ilmiah seperti `6.28191E+12`.
- **Akar Masalah (Root Cause)**: `leadRepo.exportCsv()` dan `orderRepo.exportCsv()` menuliskan nomor HP sebagai angka polos, sehingga Excel otomatis mengonversinya menjadi tipe numerik ilmiah.
- **Perbaikan (Fix)**: Menambahkan helper `formatCsvPhone()` (`="${phone}"`) pada `leadRepo.exportCsv()` dan `orderRepo.exportCsv()` agar Excel membacanya sebagai teks utuh tanpa mengubah digit nomor.
- **Status**: Resolved / Verified

### [BUG-019] Kontak CRM Tetap Bertahan Setelah Label Syarat (`Order selesai`) Dilepas
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-07
- **Komponen**: `server/database/repositories.ts`, `server/whatsapp/client.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Setelah label `Order selesai` dilepas dari chat pelanggan (baik dari Dashboard maupun HP), kontak tersebut masih tetap ada di Daftar Pelanggan CRM bahkan setelah klik tombol **Sinkron dari Pesanan & Label**.
- **Akar Masalah (Root Cause)**: `syncAssignChatLabel()` dan listener `labels.association` hanya memanggil `enrollOnTriggerLabel()` saat label dipasang tetapi tidak menghapus kontak `source = 'order'` saat label dilepas, dan `crmRepo.syncFromExistingOrders()` memasukkan semua kontak dari `orders` tanpa memfilter syarat label `auto_crm_require_label` serta tidak membersihkan kontak `source = 'order'` yang labelnya sudah dilepas.
- **Perbaikan (Fix)**: Menambahkan `crmRepo.unenrollOnTriggerLabel()` saat label pemicu dilepas di `client.ts` (emit `crm:updated`), serta memperbarui `crmRepo.syncFromExistingOrders()` agar hanya menyinkronkan/mempertahankan kontak `source = 'order'` yang memiliki label syarat saat `auto_crm_require_label` aktif.
- **Status**: Resolved / Verified

### [BUG-018] Nama Kontak di Daftar CRM Tidak Ikut Diperbarui Saat Nama Kontak Diubah / Disinkron
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-07
- **Komponen**: `server/database/repositories.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Setelah nama pelanggan diubah di Kotak Masuk / List Kontak dan tombol **Sinkron dari Pesanan & Label** diklik, nama di Daftar Pelanggan CRM masih menampilkan nama lama.
- **Akar Masalah (Root Cause)**: `leadRepo.updateCustomName()` dan `leadRepo.updateProfile()` hanya memperbarui tabel `leads` tanpa menyinkronkan ke `crm_contacts`, dan `crmRepo.syncFromExistingOrders()` hanya menyisipkan kontak baru (`if (!existing)`) tanpa memperbarui `name` pada baris `crm_contacts` yang sudah ada.
- **Perbaikan (Fix)**: Menambahkan helper `syncCrmNameFromLead()` yang dipanggil saat `updateCustomName()` / `updateProfile()`, serta memperbarui `crmRepo.syncFromExistingOrders()` agar memprioritaskan `leads.custom_name` / `push_name` terbaru dan ikut memperbarui `name` pada seluruh kontak CRM yang sudah ada.
- **Status**: Resolved / Verified

### [BUG-017] Gambar Masuk dari Customer Tercatat Dua Kali di Aplikasi
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-07
- **Komponen**: `server/whatsapp/messageHandler.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Ketika customer mengirim 1 gambar di WhatsApp, di kotak masuk aplikasi muncul 2 bubble gambar yang sama dengan jam yang sama.
- **Akar Masalah (Root Cause)**: `handleIncomingMessages()` belum melakukan deduplikasi `waMessageId` (`msg.key.id`) sebelum mengunduh media (`saveIncomingMedia` yang berjalan async) dan menyimpan ke tabel `messages`, sehingga ketika Baileys memicu `messages.upsert` dua kali (misal retry/re-decrypt media dengan `msg.key.id` sama), pesan yang sama diproses dan disimpan dua kali.
- **Perbaikan (Fix)**: Menambahkan guard in-memory `processingWaMessageIds` (dalam `try/finally`) serta pengecekan `messageRepo.findByWaMessageId(waMessageId)` di `handleIncomingMessages()` sebelum proses unduh media dan `messageRepo.create()`.
- **Status**: Resolved / Verified

### [BUG-016] Bot AI Meniru Awalan `[Admin Manusia]:` pada Balasan Chat
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-04
- **Komponen**: `server/llm/promptBuilder.ts`, `server/llm/deepseek.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Balasan bot AI terkadang diawali teks `[Admin Manusia]: ...`.
- **Akar Masalah (Root Cause)**: `buildDeepSeekMessages()` membungkus riwayat balasan `admin` dengan prefix `[Admin Manusia]: `, sehingga LLM meniru format tersebut saat menghasilkan balasan berikutnya.
- **Perbaikan (Fix)**: Menghapus prefix `[Admin Manusia]: ` di `buildDeepSeekMessages()`, menambahkan instruksi larangan tag internal pada `buildDynamicLeadContext()`, dan menambahkan sanitasi regex di `formatForWhatsApp()`.
- **Status**: Resolved / Verified

### [BUG-015] Scheduler CRM Tidak Mengirim ke Pelanggan yang Mode AI CS-nya Dijeda (`is_paused = 1`)
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-04
- **Komponen**: `server/whatsapp/crmScheduler.ts`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Kontak CRM berstatus *Siap kirim* (seperti `Patar`) tidak kunjung dikirim pesan CRM otomatis oleh scheduler meski sudah masuk jam aktif WIB.
- **Akar Masalah (Root Cause)**: `sendCrmLayerToContact()` mengecek `leadRepo.isCurrentlyPaused(linkedLead)` dan langsung `return`, padahal pelanggan dari riwayat lama (`HISTORY_CHAT`) maupun pelanggan yang sudah order (`auto_handover_on_order`) berstatus `is_paused = 1` untuk AI CS-nya.
- **Perbaikan (Fix)**: Menghapus pengecekan `isCurrentlyPaused(linkedLead)` di `crmScheduler.ts` (kontrol jeda CRM tetap lewat `crm_enabled` per kontak & status `NEED_HUMAN`), serta menjalankan `runCrmTick` 5 detik setelah startup.
- **Status**: Resolved / Verified

### [BUG-014] Nomor Sama Muncul Ganda (`@lid` vs `@s.whatsapp.net`) & Status `Tersimpan` dari App State Lama
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-04
- **Komponen**: `server/database/repositories.ts`, `server/whatsapp/client.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Satu nomor telepon (`6281910500376`) muncul 2 kali di **Kotak Masuk**/**List Kontak** saat pesan baru masuk lewat `@lid`, dan beberapa kontak tetap berstatus `✓ Tersimpan` padahal buku kontak HP kosong.
- **Akar Masalah (Root Cause)**: `leadRepo.upsertFromIncoming()` hanya mencocokkan `jid` tanpa fallback `phone`, sehingga pesan live via `@lid` membuat baris baru untuk nomor yang sudah ada. Selain itu `contacts.upsert` di Baileys menyertakan mutasi `contactAction` lama di App State WhatsApp tanpa membedakan `saveOnPrimaryAddressbook`.
- **Perbaikan (Fix)**: Menambahkan fallback pencocokan `phone` di `leadRepo.upsertFromIncoming()`, menonaktifkan penandaan otomatis `contactSaved: true` pada `contacts.upsert` (hanya ditandai tersimpan saat disimpan via MinAI), serta menggabungkan entri duplikat di `bot.db`.
- **Status**: Resolved / Verified

### [BUG-013] Kontak `@lid` Duplikat & Status `Tersimpan` Palsu Saat Sinkronisasi Riwayat
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-04
- **Komponen**: `server/whatsapp/client.ts`, `server/database/repositories.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Kontak yang belum disimpan di HP (mis. `Patar`) muncul dengan status `✓ Tersimpan` dan memiliki entri duplikat ber-ID `@lid` 15 digit di **List Kontak**.
- **Akar Masalah (Root Cause)**: Di Baileys `history.js`, array `contacts` pada `messaging-history.set` mengisi `c.name` dari `chat.displayName || chat.name` (bukan buku telepon perangkat), dan `resolveContactInput` menandainya sebagai `contactSaved: true`. Selain itu `@lid` pada `chats`/`messages` belum di-resolve ke `@s.whatsapp.net` kanonik via `localLidMap` sebelum disimpan.
- **Perbaikan (Fix)**: Menambahkan `resolveCanonicalJidAndPhone()` dengan pemetaan `localLidMap` dari `contacts`/`chats`/`messages` di `messaging-history.set`, serta membatasi `contactSaved: true` hanya pada event App State `contacts.upsert` (`contactAction`).
- **Status**: Resolved / Verified

### [BUG-012] Popup Sinkronisasi Stuck di 100% & Riwayat Lama Terhitung di Prospek Hari Ini
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-03
- **Komponen**: `server/whatsapp/client.ts`, `server/database/repositories.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Popup progress sinkronisasi riwayat terus muncul saat refresh meski sudah 100%, dan seluruh chat `HISTORY_CHAT` terhitung sebagai **Prospek Hari Ini** di Ringkasan.
- **Akar Masalah (Root Cause)**: `historySyncState.active` hanya diset `false` jika `isLatest === true` (bukan saat `progress >= 100` atau timeout idle), dan `leadRepo.getStats()` menghitung semua baris `leads` termasuk `status = 'HISTORY_CHAT'`.
- **Perbaikan (Fix)**: Menandai sinkronisasi selesai saat `isLatest || progress >= 100` (ditambah fallback idle timer 8 detik), serta mengecualikan `status = 'HISTORY_CHAT'` dari metrik `totalLeads`, `leadsToday`, `fbLeadsTotal`, dan `campaigns` di `leadRepo.getStats()`.
- **Status**: Resolved / Verified

### [BUG-011] Preview Pesan Terakhir di List Chat Kotak Masuk Tidak Sesuai Pesan Terbaru
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-03
- **Komponen**: `server/database/repositories.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Preview pesan terakhir di sidebar **Kotak Masuk** terkadang menampilkan pesan lama padahal di ruang chat sudah ada pesan yang lebih baru.
- **Akar Masalah (Root Cause)**: Subquery `last_sender` dan `last_message_preview` pada `leadRepo.listAll()` dan `leadRepo.query()` memakai `ORDER BY m.id DESC`, padahal chunk `messaging-history.set` dapat menyisipkan pesan lebih lama setelah pesan baru masuk sehingga `id` lebih besar tidak selalu berarti waktu pesan paling baru.
- **Perbaikan (Fix)**: Mengubah subquery `last_sender` dan `last_message_preview` pada `leadRepo.listAll()` dan `leadRepo.query()` menjadi `ORDER BY m.created_at DESC, m.id DESC LIMIT 1`.
- **Status**: Resolved / Verified

### [BUG-010] Kontak Tanpa Riwayat Chat Muncul di Paling Atas Kotak Masuk
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-03
- **Komponen**: `server/database/repositories.ts`, `client/pages/InboxPage.tsx`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Setelah sinkronisasi kontak WA, nomor yang belum pernah chat ("Belum ada pesan") ikut tampil di urutan paling atas **Kotak Masuk**.
- **Akar Masalah (Root Cause)**: `historySyncRepo.ingestChunk()` mengisi `last_message_at` dengan waktu sekarang untuk kontak tanpa riwayat chat, dan `InboxPage.tsx` belum memfilter kontak yang memiliki pesan.
- **Perbaikan (Fix)**: Menggunakan fallback `1970-01-01 00:00:00` untuk kontak tanpa `lastMessageAt` saat sync dan memfilter `InboxPage.tsx` agar hanya menampilkan percakapan yang memiliki pesan (`Boolean(l.last_message_preview)`), sementara semua kontak tetap tersedia di **List Kontak**.
- **Status**: Resolved / Verified

### [BUG-009] Full History Sync Baileys Terblokir Default `shouldSyncHistoryMessage`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-03
- **Komponen**: `server/whatsapp/client.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Setelah scan QR dengan `syncFullHistory: true`, kontak dan riwayat chat penuh dari HP utama belum masuk ke database.
- **Akar Masalah (Root Cause)**: Default Baileys v7 menolak chunk `HistorySyncType.FULL` melalui `shouldSyncHistoryMessage: ({ syncType }) => syncType !== proto.HistorySync.HistorySyncType.FULL`, serta belum mendengarkan `contacts.update` dan `chats.upsert`.
- **Perbaikan (Fix)**: Menambahkan `shouldSyncHistoryMessage: () => syncFullHistory` pada `makeWASocket`, listener `contacts.update` dan `chats.upsert` di `server/src/whatsapp/client.ts`, serta memperbaiki nama kolom SQLite di `historySyncRepo.ingestChunk()` dari `contact_saved` menjadi `contact_saved_at`.
- **Status**: Resolved / Verified

### [BUG-008] Tombol Buat QR & Hubungkan Stuck di Status Terputus (`Connection Terminated` 428)
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-03
- **Komponen**: `server/whatsapp/client.ts`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat mengklik **Buat QR & Hubungkan** atau **Reset Sesi**, status langsung kembali ke `Terputus` tanpa menampilkan QR Code.
- **Akar Masalah (Root Cause)**: Penggunaan `browser: Browsers.macOS("Desktop")` pada `makeWASocket` ditolak langsung oleh server WhatsApp dengan `Connection Terminated` (status `428`) saat registrasi perangkat baru. Selain itu `logoutWhatsApp()` bisa menggantung saat socket terputus.
- **Perbaikan (Fix)**: Mengembalikan `browser` ke `Browsers.appropriate("Chrome")` sambil mempertahankan `syncFullHistory`, menambahkan `forceRestart` + timeout 4 detik pada cek versi WA Web di `startWhatsApp()`, serta timeout 2,5 detik pada `sock.logout()` di `logoutWhatsApp()`.
- **Status**: Resolved / Verified

### [BUG-007] Informasi Pengiriman & Pembayaran Masuk ke Deskripsi Produk Terakhir
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-02
- **Komponen**: `client/utils/knowledgeParser.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Bagian `Deskripsi & Paket Hemat` pada produk terakhir selalu terisi teks `**Area Pengiriman** | **Metode Pembayaran** | **Jam Operasional Pengiriman**` meskipun sudah dihapus dan disimpan.
- **Akar Masalah (Root Cause)**: `parseProductsMarkdown()` memecah blok produk dengan `md.split(/\n(?=###\s+\d+\.)/)` tanpa memotong bagian `## Informasi Pengiriman & Pembayaran` terlebih dahulu, sehingga baris di bawah `## Informasi Pengiriman` ikut terbaca sebagai baris ekstra produk terakhir.
- **Perbaikan (Fix)**: Memotong `md` sebelum `## Informasi Pengiriman` sebelum melakukan pemecahan blok produk di `parseProductsMarkdown()`.
- **Status**: Resolved

### [BUG-006] Kotak Masuk Muncul dari Chat Teratas Lalu Scroll ke Bawah
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-02
- **Komponen**: `client/pages/InboxPage.tsx`
- **Tingkat Keparahan**: Low
- **Gejala (Symptom)**: Saat membuka Kotak Masuk atau pindah chat, tampilan sempat berada di pesan pertama lalu animasi *smooth scroll* ke pesan terakhir.
- **Akar Masalah (Root Cause)**: `useEffect` selalu memanggil `scrollIntoView({ behavior: "smooth" })` setiap `messages.length` berubah, termasuk saat pertama kali memuat riwayat chat.
- **Perbaikan (Fix)**: Menggunakan `useLayoutEffect` dan `instantScrollRef` untuk langsung mengatur `scrollTop = scrollHeight` secara instan saat membuka/berpindah chat, dan hanya memakai *smooth scroll* untuk pesan baru yang masuk berikutnya.
- **Status**: Resolved

### [BUG-005] Field "Instruksi Tambahan Lead Iklan FB" & "Format Data Order" Ter-reset
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-02
- **Komponen**: `client/utils/knowledgeParser.ts`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Setelah mengedit dan menyimpan *Instruksi Tambahan Lead Iklan FB* atau *Format Data Order* (tanpa tanda `-` di awal baris), saat kembali ke halaman tersebut isinya kembali ke teks default.
- **Akar Masalah (Root Cause)**: `parseRulesMarkdown()` masih memakai string *hardcoded* untuk `extraGuidelines`, dan memfilter `orderFormat` hanya untuk baris yang diawali tanda `-`.
- **Perbaikan (Fix)**: Mem-parsing bagian `## 2. Fokus Utama` dan isi lengkap blok `## 4. Alur Pengambilan Order` di `parseRulesMarkdown()` secara utuh (mendukung format bebas tanpa wajib tanda `-` maupun multi-baris).
- **Status**: Resolved

### [BUG-004] Pesan "Pesan non-teks diterima" Muncul Setelah Video & Status Panggilan Tidak Sinkron
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-02
- **Komponen**: `server/whatsapp/messageHandler.ts`, `server/whatsapp/client.ts`, `client/pages/InboxPage.tsx`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Muncul bubble `💬 Pesan non-teks diterima` setelah mengirim video, dan notifikasi panggilan selalu tertulis `(tidak terjawab)` meskipun dijawab atau ditolak di HP.
- **Akar Masalah (Root Cause)**:
  1. WhatsApp mengirim pesan internal/konteks kosong (misal `messageContextInfo`) setelah media, yang sebelumnya jatuh ke fallback `messageType: "other"`.
  2. Event `call` hanya menangani status `offer` tanpa memperbarui status `accept`, `reject`, `timeout`, dan `terminate`.
- **Perbaikan (Fix)**:
  1. Mengabaikan payload internal tanpa konten pengguna di `parseIncomingMessage()` (serta mendukung `ptvMessage` video note).
  2. Melacak `call.id` di `socket.ev.on("call")` untuk memperbarui pesan notifikasi secara *real-time* (`berdering...` → `dijawab` / `ditolak` / `tak terjawab` / `selesai`) dan menghapus duplikasi ikon emoji.
- **Status**: Resolved

### [BUG-003] Warna Daftar WA Berbeda & Daftar Bawaan WA Tidak Masuk Otomatis
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-02
- **Komponen**: `client/utils/labels.ts`, `server/whatsapp/client.ts`, `client/components/LabelsModal.tsx`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Warna indeks 0 yang dipilih sebagai biru di MinAI muncul sebagai oranye-merah di WhatsApp HP, dan daftar yang sudah ada di WA (*Prospek, Order selesai, Order baru, dll.*) tidak muncul di aplikasi.
- **Akar Masalah (Root Cause)**:
  1. Array `WA_LABEL_COLORS` di `labels.ts` tidak sesuai dengan urutan indeks `LabelColor` resmi WhatsApp (`0` = Oranye-Merah, `1` = Biru, `2` = Kuning, `3` = Ungu Muda, `4` = Hijau Zaitun, `5` = Magenta, dst.).
  2. Sesi Baileys yang sudah tertaut sebelumnya menyimpan `app-state-sync-version` untuk koleksi `regular`, sehingga event `labels.edit` tidak dipancarkan ulang saat reconnect.
- **Perbaikan (Fix)**:
  1. Menyesuaikan `WA_LABEL_COLORS` di `client/src/utils/labels.ts` dengan palet warna WhatsApp Business yang sebenarnya.
  2. Menambahkan `resyncWaLabels()` di `server/src/whatsapp/client.ts` (reset versi `regular` + `sock.resyncAppState(["regular"], true)`) yang berjalan otomatis saat konek awal maupun manual lewat tombol **Sinkron dari WA** (`POST /api/labels/sync`).
- **Status**: Resolved

### [BUG-002] Preview Pesan Terakhir Tertimpa Nomor HP Saat Event `lead:updated`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-02
- **Komponen**: `client/App.tsx` & `client/pages/InboxPage.tsx`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Saat pesan baru masuk atau status prospek berubah, preview pesan di daftar chat sebelah kiri berubah menjadi nomor HP customer.
- **Akar Masalah (Root Cause)**: Event `lead:updated` membawa objek `Lead` tanpa field `last_message_preview` dan `last_sender`, sehingga menimpa field preview yang sebelumnya sudah diisi oleh event `chat:message`.
- **Perbaikan (Fix)**: Mempertahankan `last_sender` dan `last_message_preview` dari state sebelumnya saat menggabungkan event `lead:updated` di `App.tsx`, serta mengubah fallback teks di `InboxPage.tsx`.
- **Status**: Resolved

### [BUG-001] Infinite Reconnect Loop WhatsApp Error 405
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-01
- **Komponen**: `server/whatsapp` (`client.ts`) & `client/settings` (`SettingsPage.tsx`)
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Server terus mencetak `WARN: WhatsApp connection closed (statusCode: 405, shouldReconnect: true)` setiap beberapa detik tanpa henti.
- **Akar Masalah (Root Cause)**:
  1. `fetchLatestBaileysVersion()` mengembalikan versi WA Web yang lebih lama (`1043857760`) dibanding versi live WhatsApp Web (`1056658690` dari `fetchLatestWaWebVersion`), sehingga server WA menolak koneksi dengan kode `405`.
  2. Logika reconnect belum memiliki *exponential backoff* maupun batas retry untuk error `405`, sehingga terjadi loop reconnect setiap 3 detik.
- **Perbaikan (Fix)**:
  1. Menggunakan `fetchLatestWaWebVersion({})` (dengan fallback ke `fetchLatestBaileysVersion()`) serta `Browsers.appropriate("Chrome")` di `server/src/whatsapp/client.ts`.
  2. Menambahkan *exponential backoff* (3s → 6s → 12s → maks 30s) dan menghentikan auto-reconnect setelah 3x error `405` berturut-turut agar tidak melakukan spam ke server WhatsApp.
  3. Menambahkan tombol **Reset Sesi** saat status `disconnected` di `SettingsPage.tsx` agar sesi lama di `data/auth_info_baileys/` bisa dibersihkan langsung dari UI.
- **Status**: Resolved
