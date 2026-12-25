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

### [BUG-083] Balasan Admin Mereset `followup_step` ke `0` Meskipun `followup_reset_on_customer_reply` OFF
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-25
- **Komponen**: `server/src/database/repos/messageRepo.ts`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat opsi **Reset Tahap Saat Dibalas** (`followup_reset_on_customer_reply`) dimatikan (`false`), Follow-Up tetap ter-reset kembali ke `FU #1` setelah pelanggan membalas dan admin ikut membalas chat.
- **Akar Masalah (Root Cause)**: Pada `messageRepo.create()`, kondisi `shouldResetFollowUp` menulis `input.senderType !== "customer" || settingsRepo.get("followup_reset_on_customer_reply", accountId) !== "false"`, sehingga setiap pesan `admin` selalu mereset `followup_step = 0` dan `last_followup_at = NULL` tanpa melihat toggle reset.
- **Perbaikan (Fix)**: Menghapus kondisi `input.senderType !== "customer" ||` di `server/src/database/repos/messageRepo.ts` agar baik balasan `customer` maupun `admin` tidak mereset `followup_step` saat `followup_reset_on_customer_reply` bernilai `"false"`.
- **Status**: Resolved / Verified

### [BUG-082] Kontak WHITELIST di Luar Top 400 Chat Terbaru Tidak Muncul di Filter Whitelist Kotak Masuk
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-24
- **Komponen**: `client/src/pages/InboxPage.tsx`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Setelah preload awal Kotak Masuk diturunkan dari `1000` ke `400` chat terbaru (`App.tsx`), sebagian kontak `WHITELIST` yang lama tidak aktif chat (di luar 400 teratas) tidak muncul saat klik filter pill **Whitelist** di Kotak Masuk (meski datanya tetap ada di database).
- **Akar Masalah (Root Cause)**: `needsServerQuery` di `InboxPage.tsx` hanya memicu `api.getLeads(...)` ke server untuk `labelFilterId`, `statusFilter`, `search`, `filter === "paused"`, dan `filter === "need_human"`, belum mencakup `filter === "whitelist"`.
- **Perbaikan (Fix)**: Menambahkan `filter === "whitelist"` ke `needsServerQuery` di `client/src/pages/InboxPage.tsx` dengan parameter `status: "WHITELIST"` sehingga seluruh kontak whitelist langsung ditarik dari server.
- **Status**: Resolved / Verified

### [BUG-081] Antrean Scheduler Follow-Up & CRM Tidak FIFO (Kontak Lama Terlewat di Belakang Batch 50)
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-23
- **Komponen**: `server/src/database/repos/leadRepo.ts`, `server/src/whatsapp/followUpScheduler.ts`, `crmScheduler.ts`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Pada halaman Follow-Up (`ANGEL`), kontak yang sudah "Siap kirim" sejak 10:20 WIB masih tertahan di bagian bawah antrean selama berjam-jam, sementara kontak yang baru jatuh tempo pukul 12:21 / 12:53 WIB justru terkirim lebih dulu.
- **Akar Masalah (Root Cause)**: Query `leadRepo.listFollowUpCandidates()` tidak memiliki klausa `ORDER BY`, dan `followUpScheduler.ts` (serta `crmScheduler.ts`) langsung memotong `enqueuedCount >= 50` berdasarkan urutan scan SQLite / `c.id ASC`, bukan berdasarkan waktu jatuh tempo paling awal (`dueAtMs ASC`). Akibatnya kontak yang lebih baru atau ber-ID lebih kecil dapat mendahului dan membuat kontak lama *starving*.
- **Perbaikan (Fix)**:
  - `leadRepo.ts`: Menambahkan `ORDER BY COALESCE(l.last_followup_at, l.last_message_at) ASC, l.id ASC` pada `listFollowUpCandidates()`.
  - `followUpScheduler.ts`: Mengumpulkan semua kandidat yang sudah jatuh tempo terlebih dahulu, mengurutkannya secara ketat berdasarkan `dueAtMs ASC` (FIFO — paling lama jatuh tempo dikirim paling dulu), baru mengambil batch 50 teratas.
  - `crmScheduler.ts`: Mengurutkan kontak CRM yang sudah jatuh tempo berdasarkan `dueLocalDay ASC, baseMs ASC, contact.id ASC` sebelum memotong batch 50.
- **Status**: Resolved / Verified

### [BUG-080] Label WA (mis. `Orderan selesai` / `New order`) Terhapus Sendiri Saat Loop Sinkronisasi 5 Menitan
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-23
- **Komponen**: `server/src/whatsapp/waLabels.ts`, `client.ts`, `waRuntime.ts`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Label yang baru dipasang dari HP Utama (mis. `Orderan selesai` atau `New order` pada Husein) ikut terhapus otomatis ~1–3 menit kemudian tepat saat siklus resync label 5 menitan (`executeWaLabelResync`) berjalan, disertai log `HP Utama menghapus label ...` (`wa_label_assoc_remove`).
- **Akar Masalah (Root Cause)**: `executeWaLabelResync()` selalu mereset `app-state-sync-version.regular = null` di luar transaksi Baileys pada setiap loop 5 menitan. Jika `server_sync` atau `appPatch` internal Baileys berjalan berdekatan (atau `executeWaLabelResync` timeout 25 detik lebih dulu sebelum `resyncAppState` selesai), Baileys menjalankan snapshot + patch replay dengan `rt.resyncSnapshotAssocs === null`. Tombstone `remove` lama dari patch history lalu dianggap sebagai pelepasan live dari HP Utama, dan `client.ts` memanggil `socket.removeChatLabel(siblingJid, labelId)` ke WhatsApp sehingga menghapus label aktif di server WhatsApp.
- **Perbaikan (Fix)**:
  - `waLabels.ts`: Menghentikan reset `app-state-sync-version.regular = null` pada loop 5 menitan (`force = false`); loop berkala kini hanya melakukan sinkronisasi inkremental `resyncAppState(["regular"], false)` tanpa rekonsiliasi destruktif, dan `clearResyncBuffers()` ditunda sampai `resyncPromise` benar-benar selesai bila terjadi timeout.
  - `waRuntime.ts` & `client.ts`: Menambahkan `internalSnapshotUntilMs` lewat `createBaileysLogger` (mendeteksi log snapshot internal Baileys `"forcing snapshot retry"` / `"retrying with snapshot"` / `"restored state of regular from snapshot"`) agar event `labels.association` `remove` selama snapshot internal ikut diabaikan dan tidak memicu `removeChatLabel` lintas alias.
- **Status**: Resolved / Verified

### [BUG-079] Hitungan Hari CRM Mengikuti Tanggal `Order baru` Bukan Tanggal Pemasangan Label `Order Selesai`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-21
- **Komponen**: `server/src/database/repos/crmRepo.ts`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat customer sudah punya `Order baru` dari kemarin lalu hari ini baru dipasangi label `Order Selesai`, jadwal CRM Hari ke-1 (`delayDays: 1`) langsung menganggap `last_order_at` = kemarin sehingga bisa langsung terkirim hari ini, bukan besok (H+1 sejak `Order Selesai`).
- **Akar Masalah (Root Cause)**: `crmRepo.enrollOnTriggerLabel()` mengambil `latestOrder.created_at` dari tabel `orders` dan mengirimkannya sebagai `orderedAt` ke `upsertFromOrder()`, sehingga `last_order_at` memakai waktu pembuatan `Order baru` bukan waktu pemasangan label `Order Selesai`.
- **Perbaikan (Fix)**: Menghapus override `orderedAt: latestOrder.created_at` pada pendaftaran baru di `enrollOnTriggerLabel()` (serta memakai `datetime('now')` saat transisi ke siklus order baru), sambil mempertahankan guard idempoten `[BUG-062]` saat reconnect Baileys. Menambahkan uji regresi `[BUG-079]` di `server/tests/boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-078] Chat Hilang di Kotak Masuk Saat Filter Label / di Luar 150 Chat Terbaru
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-20
- **Komponen**: `client/src/App.tsx`, `client/src/pages/InboxPage.tsx`, `server/src/database/repos/leadRepo.ts`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Pada server live (total 324 lead), saat memilih filter label **Prospek** di Kotak Masuk hanya tampil 2 chat (`Meilita`, `Mona - PO 20 Des`), padahal di Data Pelanggan ada 15 lead berlabel **Prospek**. Beberapa chat lama juga tidak muncul di Kotak Masuk meskipun ada di Data Pelanggan.
- **Akar Masalah (Root Cause)**:
  1. `App.tsx` hanya memuat `api.getLeads({ limit: 150 })` dan `InboxPage.tsx` hanya memfilter array `leads` di memori klien tanpa memanggil `/api/leads` saat filter label/status/pencarian aktif, sehingga lead di luar 150 terbaru tidak pernah masuk ke Kotak Masuk.
  2. `leadRepo.query()` di `server/src/database/repos/leadRepo.ts` membatasi `maxLimit` non-ekspor ke `200`.
  3. `InboxPage.tsx` membuang lead jika `last_message_preview` kosong tanpa mengecek `last_sender`.
- **Perbaikan (Fix)**: Menaikkan batas `limit` awal di `App.tsx` menjadi `1000` dan `maxLimit` di `leadRepo.ts` menjadi `2000`; menambahkan query backend `api.getLeads()` di `InboxPage.tsx` saat filter label/status/pencarian/dijeda/ke-admin aktif lalu menggabungkannya dengan state live Socket.IO; melonggarkan guard `last_message_preview || last_sender`; serta menambahkan uji regresi `[BUG-078]` di `server/tests/boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-077] Konteks Quote & Pengirim (Pelanggan vs Admin/Bot) Tertukar pada Balasan AI & Saran Isi Otomatis
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-19
- **Komponen**: `server/src/llm/promptBuilder.ts`, `server/src/llm/deepseek.ts`, `server/src/api/routes/leadsOrdersRoutes.ts`, `server/src/whatsapp/messageHandler.ts`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat pesan di-quote (baik oleh pelanggan di WhatsApp maupun oleh admin di Kotak Masuk untuk fitur saran isi otomatis dengan AI), AI sering keliru mengira pesan yang dikirim pelanggan sebagai pesan kita (Admin/Bot) atau tidak mengetahui isi dan pengirim pesan yang di-quote.
- **Akar Masalah (Root Cause)**:
  1. `buildDeepSeekMessages()` di `promptBuilder.ts` serta pemetaan `history` di `generateFollowUpMessage()` / `generateCrmMessage()` (`deepseek.ts`) hanya membaca `msg.content` dan mengabaikan `msg.quoted_sender` serta `msg.quoted_content`.
  2. `buildInboxReplyDraftMessages()` di `deepseek.ts` belum menegaskan pemisahan `role: "user"` (Pelanggan) vs `role: "assistant"` (Kita Admin/Bot) di instruksi tugas draft.
  3. `resolveQuotedTarget()` di `leadsOrdersRoutes.ts` menolak target yang `wa_message_id`-nya kosong sehingga `/leads/:id/draft-reply` bisa kehilangan `quotedSenderType` dan `quotedContent`.
  4. Fallback `extractQuotedContext()` di `messageHandler.ts` hanya membandingkan `ownNum` (nomor telepon) dengan `ctx.participant`, belum mengecek `ownLid` (`@lid`).
- **Perbaikan (Fix)**: Menambahkan `formatMessageContentWithQuote()` di `promptBuilder.ts` untuk menyertakan label `[Quote pesan Kita (Admin/Bot): "..."]` vs `[Quote pesan Pelanggan (...): "..."]` pada `buildDeepSeekMessages()`, `generateFollowUpMessage()`, dan `generateCrmMessage()`; mempertegas pemisahan pengirim di `buildInboxReplyDraftMessages()`; mengizinkan `resolveQuotedTarget(..., false)` pada route `draft-reply`; menambahkan pengecekan `ownLid` di `extractQuotedContext()`; serta menambahkan uji regresi `[BUG-077]` di `server/tests/boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-076] Gambar Masuk Hilang Saat Auto-Update Restart / Download Media Lambat & `@lid` Belum Tercatat di `lead_lids`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-18
- **Komponen**: `server/whatsapp/messageHandler`, `server/utils/autoUpdater`, `server/index`, `server/whatsapp/client`
- **Tingkat Keparahan**: Critical
- **Gejala (Symptom)**: Pada kasus live `Saara` (`628128981721`), pesan teks `"Dah ya Kak Anin"` (`08:29:34` UTC) masuk, namun foto bukti transfer QRIS yang dikirim beberapa detik sebelumnya bertepatan dengan `auto_update_restart` (`08:29:26` UTC) tidak tersimpan di Inbox.
- **Akar Masalah (Root Cause)**:
  1. `requestGracefulUpdateRestart()` di `autoUpdater.ts` belum menunggu `hasInFlightIncomingMessages()` (unduhan media & penyimpanan pesan yang sedang berjalan) dan `gracefulShutdown()` di `index.ts` langsung menutup `getDb()` sebelum menutup soket Baileys (`closeAllWaSocketsForShutdown()`), sehingga pesan yang baru tiba di WebSocket bisa gagal tersimpan saat proses restart.
  2. `saveIncomingMedia()` belum memiliki timeout (12 detik) jika unduhan CDN WhatsApp lambat.
  3. `handleIncomingMessages()` belum mencatat `@lid` dari `remoteJid` / `remoteJidAlt` ke tabel `lead_lids`.
- **Perbaikan (Fix)**: Menambahkan `hasInFlightIncomingMessages()` + timeout 12 detik pada `saveIncomingMedia()` + pencatatan `lead_lids` di `messageHandler.ts`, guard `hasInFlightIncomingMessages()` di `autoUpdater.ts`, `closeAllWaSocketsForShutdown()` sebelum `getDb().close()` di `index.ts`, serta uji regresi di `server/tests/boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-075] Order Tercatat Ganda (2 Order) Saat Customer Mengisi Form Order Lalu AI Memanggil `save_order`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-18
- **Komponen**: `server/llm/tools`, `server/whatsapp/manualOrderParser`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Pada kasus live `628128981721` (`Saara Suaib`), 1 transaksi tercatat menjadi 2 order (`PENDING`) berselisih 7 detik: `2 Cup (197)` dan `Durian Kupas Super Montong - Paket 2 Cup (Rp 197.000)`.
- **Akar Masalah (Root Cause)**:
  1. Ketika customer mengirim form terisi, `processManualTextSignals()` (`manualOrderParser.ts`) langsung mencatat order pertama secara otomatis, lalu beberapa detik kemudian tool `save_order` (`tools.ts`) juga dipanggil oleh AI tanpa memeriksa order `PENDING` terbaru milik lead tersebut.
  2. Format `items_summary` dan tanda baca `address` dari parser form vs AI berbeda (misalnya ada tambahan koma), sehingga perbandingan string persis gagal mendeteksi duplikat.
- **Perbaikan (Fix)**: Menambahkan deduplikasi order `PENDING` terbaru (jendela 5 menit atau alamat ternormalisasi identik dalam 30 menit) di `executeToolCall("save_order")` (`tools.ts`) yang memperbarui order yang sudah ada (`order:updated`) alih-alih membuat baris baru, menyamakan normalisasi tanda baca di `manualOrderParser.ts`, serta menambahkan uji regresi di `server/tests/boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-074] Pesan Cepat Pelanggan Saat AI Sedang Memproses Balasan Tidak Terjawab / Terlewat
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-18
- **Komponen**: `server/llm/deepseek`, `server/llm/promptBuilder`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat pelanggan mengirim dua pesan cepat berturut-turut (misalnya `Lihat Katalog untuk cek PROMO` lalu `Dari mana kak`), atau mengirim pesan kedua saat balasan AI pertama sedang diproses, pesan kedua tidak terjawab sehingga admin harus membalas manual.
- **Akar Masalah (Root Cause)**:
  1. `processCustomerMessage()` di `server/src/llm/deepseek.ts` belum memiliki antrean serial per-lead (`runSerializedForLead`), sehingga flush debouncer kedua bisa berjalan bersamaan sebelum balasan pertama selesai atau sebelum konteks terbaru terbentuk.
  2. Ketika pesan kedua masuk sebelum balasan AI pertama selesai disimpan ke SQLite, `recentMessages` berakhir dengan pesan `bot`, sehingga `buildDeepSeekMessages()` di `server/src/llm/promptBuilder.ts` tidak menyertakan `latestText` sebagai giliran `user` terakhir.
  3. Prompt sistem belum menegaskan bahwa seluruh pertanyaan pada pesan multi-baris harus tetap dijawab meskipun tool `send_product_image` dipanggil.
- **Perbaikan (Fix)**: Menambahkan serialisasi per-lead `runSerializedForLead()` di `deepseek.ts`, memastikan `buildDeepSeekMessages()` selalu menempelkan `latestText` sebagai giliran `user` terakhir bila `recentMessages` berakhir dengan `assistant`, menambahkan aturan `ATURAN JAWAB SEMUA PERTANYAAN` di `promptBuilder.ts`, serta uji regresi di `server/tests/boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-073] Tarik Ulang Chat / Catch-Up History (`fetchMessageHistory`) Gagal Mengambil Pesan Hilang pada Kontak `@lid` / Anchor Bot
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-18
- **Komponen**: `server/whatsapp/client`, `server/database/repos/labelRepo`, `server/database/repos/historySyncRepo`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat admin menekan **Tarik Ulang Chat dari HP** (`POST /api/leads/:id/sync-history`) atau **Sinkron 24 Jam**, HP utama merespons chunk `ON_DEMAND` (`syncType: "6"`) dengan `totalMessages: 0`, sehingga pesan pelanggan yang terlewat (seperti pada `BAHTIAR YAMAHA` / `Mey Ching`) tetap tidak muncul di Inbox.
- **Akar Masalah (Root Cause)**:
  1. `syncLeadHistoryFromWa()` dan `catchUpRecentLeadsHistory()` di `server/src/whatsapp/client.ts` hanya mengirim `fetchMessageHistory()` ke `lead.jid` tunggal (misalnya `@s.whatsapp.net`), padahal banyak chat di HP utama tersimpan di bawah JID `@lid` (atau sebaliknya).
  2. Pemilihan anchor di `syncLeadHistoryFromWa()` memakai pesan terbaru apa pun (`[...recent].reverse().find(...)`) yang sering berupa pesan `bot` (`3EB0...`) alih-alih pesan yang berasal dari pelanggan/HP (`customer`/`admin`).
  3. `resolveCanonicalJidAndPhone()` (`client.ts`) dan `historySyncRepo.ingestChunk()` (`historySyncRepo.ts`) belum melakukan fallback lookup ke tabel `lead_lids` ketika pesan `ON_DEMAND` datang membawa `@lid` tanpa `remoteJidAlt`.
- **Perbaikan (Fix)**: Menambahkan `resolveCandidateHistoryJids()` & `selectHistoryAnchorMessages()` di `server/src/whatsapp/client.ts` untuk menyinkronkan ke semua alias JID (`lead.jid`, `@s.whatsapp.net`, `lead_lids`, dan `lidMapping`) dengan prioritas anchor pesan non-bot, menambahkan `labelRepo.findLeadByLid()` (`labelRepo.ts`), menambahkan fallback `lead_lids` pada `resolveCanonicalJidAndPhone()` (`client.ts`) dan `findLeadStmt` (`historySyncRepo.ts`), serta uji regresi di `server/tests/boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-072] Pesan Masuk Pelanggan Baru Tidak Tersimpan di Inbox (`messages.update` Retry / Batch Abort / Tipe Pesan Katalog)
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-18
- **Komponen**: `server/whatsapp/client`, `server/whatsapp/messageHandler`
- **Tingkat Keparahan**: Critical
- **Gejala (Symptom)**: Kontak baru (contoh live `6282136630919` / `BAHTIAR YAMAHA`) masuk ke `leads` dengan `push_name`, namun pesan masuk pertamanya dari pelanggan tidak tersimpan di tabel `messages` dan AI tidak membalas sampai admin membalas manual dari HP.
- **Akar Masalah (Root Cause)**:
  1. Ketika Baileys mengalami `CIPHERTEXT` / gagal dekripsi awal pada pesan pertama lalu menerima pesan terdekripsi lewat event `messages.update` (`upd.message`), handler `messages.update` di `client.ts` hanya memproses revoke/edit/ack dan mengabaikan pesan baru yang baru terdekripsi; `makeWASocket` juga belum mengonfigurasi `getMessage`.
  2. Loop `for (const msg of messages)` di `handleIncomingMessages()` (`messageHandler.ts`) tidak memiliki blok `catch` per pesan serta `saveIncomingMedia()` tidak diisolasi `try/catch`, sehingga kegagalan pada satu pesan (atau unduh media) membatalkan sisa batch atau menyisakan lead tanpa pesan.
  3. `parseIncomingMessage()` & `unwrapMessageContent()` belum menangani beberapa tipe pesan WhatsApp Business/interaktif (`orderMessage`, `productMessage`, `interactiveResponseMessage`, `contactsArrayMessage`, `pollCreationMessage`, `eventMessage`, `botInvokeMessage`).
- **Perbaikan (Fix)**: Menambahkan pemulihan pesan baru di `messages.update` dan `getMessage` pada `makeWASocket` di `client.ts`, menambahkan `try/catch` per pesan dan isolasi error `saveIncomingMedia` di `messageHandler.ts`, memperluas `unwrapMessageContent()` & `parseIncomingMessage()`, serta menambahkan uji regresi di `boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-071] Status `CRM Butuh Admin` (`CRM_NEED_HUMAN`) Tiba-Tiba Berubah Sendiri ke `Sudah Pesan` (`ORDERED`) Saat Admin Membalas
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-17
- **Komponen**: `server/database/repos/leadRepo`, `server/whatsapp/messageHandler`, `server/api/routes/leadsOrdersRoutes`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Pelanggan CRM yang sudah masuk highlight **`CRM Butuh Admin`** (`CRM_NEED_HUMAN`, mis. `Kopikk` saat komplain) tiba-tiba berubah otomatis menjadi **`Sudah Pesan`** (`ORDERED`) begitu admin membalas dari HP utama atau Dashboard.
- **Akar Masalah (Root Cause)**: Fungsi `leadRepo.resolveCrmNeedHumanAfterReply()` (`server/src/database/repos/leadRepo.ts`) dipanggil setiap kali admin membalas dari HP (`messageHandler.ts:531`) maupun Dashboard (`leadsOrdersRoutes.ts:690, 1047, 1135`) dan secara otomatis menimpa `CRM_NEED_HUMAN` → `ORDERED` (bila punya order) atau `HISTORY_CHAT`.
- **Perbaikan (Fix)**: Menghapus `resolveCrmNeedHumanAfterReply()` dan seluruh pemanggilannya di `messageHandler.ts` dan `leadsOrdersRoutes.ts` sehingga status `CRM_NEED_HUMAN` tetap terjaga dan ter-highlight seperti halnya `NEED_HUMAN` sampai admin mengubah tahap secara manual (dilengkapi unit test di `boundary-invariants.test.mjs`).
- **Status**: Resolved / Verified

### [BUG-070] Label CRM / Auto-Label Terpasang di Aplikasi Namun Tidak Muncul di HP Utama pada Kontak `@lid` (`Kopikk`)
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-17
- **Komponen**: `server/whatsapp/waLabels`, `server/whatsapp/client`, `server/whatsapp/crmScheduler`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat CRM Layer #1 terkirim ke kontak ber-JID `@lid` (mis. `Kopikk`, `jid: 169745747832846@lid`, `phone: 6282290547851`), label `CRM` muncul di dashboard aplikasi namun tidak tampil di WhatsApp HP utama (hanya tampil `ORDER BARU` & `ORDER SELESAI`).
- **Akar Masalah (Root Cause)**: Di `syncAssignChatLabel()` (`server/src/whatsapp/waLabels.ts`), cabang `assign === true` sebelumnya memaksa `preferredAssignJid = cleanPhone >= 7 ? "${cleanPhone}@s.whatsapp.net" : jid`, sehingga hanya mengirim `addChatLabel("6282290547851@s.whatsapp.net", labelId)` dan mengabaikan JID `@lid` tempat chat tersebut tersimpan di perangkat WhatsApp Business Android (`169745747832846@lid`). Selain itu, `syncAssignChatLabel()` / `syncCreateOrUpdateWaLabel()` / `syncDeleteWaLabel()` belum menunggu `rt.inFlightLabelSync` bila resync sedang berjalan, dan unlabel manual dari HP utama pada salah satu alias belum membersihkan alias pasangannya secara real-time di WA app-state.
- **Perbaikan (Fix)**: Mengubah `syncAssignChatLabel()` di `waLabels.ts` agar mengirim `addChatLabel` maupun `removeChatLabel` secara simetris ke seluruh alias JID non-device milik lead (`lead.jid` `@lid` + `${cleanPhone}@s.whatsapp.net` + mapping LID), menunggu `rt.inFlightLabelSync` sebelum mengirim app patch, serta menambahkan propagasi `removeChatLabel` real-time ke alias saudara di `client.ts` (`labels.association`) saat HP utama melepas label, dilengkapi unit test di `boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-069] Daftar Label WA Tidak Sinkron (`Favorit` Hantu) & Label Kontak Multi-Alias `@lid` Terhapus Saat Resync
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-17
- **Komponen**: `server/whatsapp/client`, `server/whatsapp/waLabels`, `server/whatsapp/waRuntime`, `server/database/repos/labelRepo`
- **Tingkat Keparahan**: Critical
- **Gejala (Symptom)**:
  1. Daftar label di aplikasi masih menampilkan label lama (mis. `"Favorit"` ID `'2'`) yang sudah tidak ada lagi di perangkat WhatsApp utama.
  2. Pelanggan yang jelas masih terpasang label di perangkat utama (mis. `p i k O P I K .` / `6282290547851` dengan `CRM` dan `Order selesai`, serta `Abror` dengan `CRM`) menjadi kosong labelnya (`labels: []`) atau hilang setelah `resyncWaLabels()` berjalan.
- **Akar Masalah (Root Cause)**:
  1. `executeWaLabelResync()` di `server/src/whatsapp/waLabels.ts` sebelumnya hanya melacak `resyncSnapshotAssocs` untuk rekonsiliasi `wa_chat_labels`, tetapi tidak melacak ID label yang dikembalikan oleh `labels.edit` (`resyncSnapshotLabels`) untuk menandai `deleted = 1` pada label usang di `wa_labels`.
  2. `client.ts` memakai `appStateMacVerification: { patch: false, snapshot: true }` (berbeda dari default Baileys `snapshot: false`), yang rentan melewati record snapshot secara diam-diam saat validasi HMAC berbeda, serta pada event `connection === "open"` hanya menjalankan `resyncWaLabels()` bila `listActive <= 1`.
  3. Saat replay snapshot penuh `resyncAppState(["regular"], true)`, Baileys memutar ulang seluruh mutasi tersimpan termasuk entri `labeled: false` (*tombstone* `type === "remove"`) pada alias JID saudara (mis. `add` pada `6282290547851@s.whatsapp.net` vs *tombstone* `remove` pada `169745747832846@lid`, dan `add` pada `6289665548753@s.whatsapp.net` vs *tombstone* `remove` pada `231309809033410@lid` karena `syncAssignChatLabel` sebelumnya juga menulis `removeChatLabel` ke semua alias termasuk `:0@s.whatsapp.net`). Di `client.ts` (`labels.association`), setiap `type === "remove"` langsung memanggil `removeChatLabelMapping()` & `detachFromLead()`, sehingga menghapus label aktif yang baru direkam dari alias pasangannya. Selain itu `labels.association` hanya memanggil `resolveCanonicalJidAndPhone()` (belum memetakan balik PN → `@lid` seperti `resolveLeadChatKeys()`).
- **Perbaikan (Fix)**:
  - Mengubah `appStateMacVerification.snapshot` menjadi `false` (sesuai default Baileys) di `server/src/whatsapp/client.ts`, menjalankan `resyncWaLabels(accountId)` setiap `open` sebelum `ensureStandardWaLabels()`, memperluas `chatKeys` di `labels.association` dengan `resolveLeadChatKeys()`, melacak `resyncSnapshotLabels` + `resyncBlockedOrFailed`, serta mengabaikan *tombstone* `type !== "add"` selama replay snapshot (`rt.resyncSnapshotAssocs !== null`) karena label yang benar-benar dilepas akan dibersihkan secara deterministik di akhir resync oleh `reconcileAccountChatLabels()`.
  - Menambahkan `labelRepo.reconcileAccountLabels()` dan `labelRepo.countChatLabels()` di `server/src/database/repos/labelRepo.ts`, dan memanggilnya di `executeWaLabelResync()` (`waLabels.ts`) dengan guard aman (tidak pernah menghapus bila `resyncBlockedOrFailed` atau snapshot label kosong), serta memfilter suffix device `:0@` pada `removeChatLabel` di `syncAssignChatLabel()`.
  - Menambahkan uji batas & isolasi akun di `server/tests/boundary-invariants.test.mjs`, serta terverifikasi langsung pada server lokal terhadap `6282290547851` (`CRM`, `Order selesai`) dan daftar 15 label aktif tanpa `"Favorit"`.
- **Status**: Resolved / Verified

### [BUG-068] Guard Switch CRM Membatalkan Konfirmasi Order `save_order`, Multi-LID Label Trigger, & Sync `crm:updated`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-17
- **Komponen**: `server/llm/deepseek`, `server/database/repos/crmRepo`, `server/whatsapp/waLabels`, `client/inbox`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**:
  1. Saat **AI Akuisisi ON** dan **AI CRM OFF** (dengan `auto_crm_require_label` kosong), prospek yang baru menyelesaikan `save_order` langsung masuk `crm_contacts` di tengah giliran sehingga guard pra-kirim di `deepseek.ts` membatalkan balasan konfirmasi order ke pelanggan padahal pesanan sudah tercatat di DB.
  2. Jika satu nomor punya lebih dari satu baris `leads` (mis. `@s.whatsapp.net` dan `@lid`), `crmRepo.isCrmLead()` hanya memeriksa satu `leadId`.
  3. Saat label pemicu CRM dipasang lewat tool AI `assign_chat_label` / `autoLabeler` (`syncAssignChatLabel()`), `waLabels.ts` belum memancarkan `crm:updated`, dan `InboxPage.tsx` belum mengecek `CRM_NEED_HUMAN` / normalisasi `08→62` di `selectedIsCrm`.
- **Akar Masalah (Root Cause)**: Guard `isLeadAiAutoReplyEnabled(accountId, latestLead)` di akhir `processCustomerMessage()` mengecek status CRM baru pada giliran yang sama tanpa mengecualikan turn `save_order` Akuisisi; `hasCrmTriggerLabel()` belum memeriksa `leadId` sekunder & nomor telepon; serta `enrollOnTriggerLabel()` belum mengembalikan boolean untuk trigger emit `crm:updated`.
- **Perbaikan (Fix)**: Menyimpan status awal `wasCrmAtStart` dan `toolSavedOrderThisTurn` di `deepseek.ts` agar balasan konfirmasi `save_order` tetap dikirim selama `bot_enabled` tidak dimatikan di tengah giliran (namun pesan berikutnya langsung tunduk pada `crm_ai_enabled`), memperluas lookup `hasCrmTriggerLabel()` di `crmRepo.ts` lintas `@lid` & `phone`, memancarkan `crm:updated` di `waLabels.ts`, serta menyelaraskan `isLeadInCrm()` di `InboxPage.tsx`, terverifikasi lewat `switch-isolation-e2e.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-067] Bot Mengirim Daftar Harga Tanpa Gambar Produk Saat Customer Ketik "Cek harga"
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-16
- **Komponen**: `server/llm/promptBuilder`, `server/llm/tools`, `server/llm/deepseek`, `knowledge/system-rules`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Produk sudah memiliki `Gambar Produk` (`/api/media/...`), namun saat customer mengetik *"Cek harga"* AI membalas hanya dengan teks daftar harga tanpa mengirim gambar produk.
- **Akar Masalah (Root Cause)**:
  1. Instruksi di `promptBuilder.ts` memakai kata *"HANYA panggil tool..."* dan penekanan *"lebih dari 1 produk"* (juga di `tools.ts` dan `system-rules.md`), sehingga untuk toko 1 produk LLM kerap menganggap `send_product_image` opsional saat pertanyaan singkat *"Cek harga"*.
  2. Tidak ada pengaman (*fallback*) deterministik apabila LLM lupa memanggil `send_product_image` saat menanyakan harga/katalog.
- **Perbaikan (Fix)**:
  - Mengubah instruksi `promptBuilder.ts` (`ATURAN WAJIB GAMBAR PRODUK`), deskripsi tool `send_product_image` di `tools.ts`, dan `knowledge/system-rules.md` agar wajib memanggil `send_product_image` untuk 1 produk maupun beberapa produk saat ada pertanyaan harga/katalog/foto.
  - Menambahkan `extractCatalogProductImages()`, `isCatalogOrPriceInquiry()`, dan `selectFallbackCatalogImages()` (serta `loadPendingProductImage()` bersama) di `promptBuilder.ts`, `tools.ts`, dan `deepseek.ts` sehingga gambar produk yang belum terkirim di riwayat terbaru otomatis ikut dilampirkan dengan rapi (Bubble 1 = foto + daftar harga, Bubble 2 = penutup closing bila `ai_split_long_reply` aktif) tanpa mengirim ulang gambar yang sama atau menempel pada Form Order.
- **Status**: Verified (terverifikasi typecheck + test batas di `boundary-invariants.test.mjs`)

### [BUG-066] Notifikasi Admin WA Terus Terkirim Saat Customer Chat Biasa Setelah Eskalasi / Order / Non-Teks
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-16
- **Komponen**: `server/whatsapp/adminNotify`, `server/whatsapp/messageHandler`, `server/database/repos/messageRepo`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Setelah customer memicu notifikasi penting (order, eskalasi, atau pesan non-teks) lalu admin membalas, chat teks biasa dari customer berikutnya tetap memicu pengiriman notifikasi ke nomor admin secara berulang.
- **Akar Masalah (Root Cause)**: (1) Saat admin membalas `CRM_NEED_HUMAN`, `resolveCrmNeedHumanAfterReply()` mengembalikan status ke `ORDERED` (masih `is_paused = 1`), sehingga balasan teks biasa customer 10 detik kemudian langsung memicu ulang `crm_reply_escalate` dan `notifyAccountAdmins()` di `messageHandler.ts:675`. (2) `adminNotify.ts` belum memiliki cooldown per-nomor untuk `escalation`/`nontext` maupun guard anti-notif ke nomor admin sendiri, dan `messageHandler.ts:675/720` belum mengecek `!isStaleAppend && !isWhitelisted`.
- **Perbaikan (Fix)**: Menambahkan `messageRepo.hasRecentAdminReply(leadId, 15)` agar percakapan aktif admin (<15 menit) tidak memicu ulang `crm_reply_escalate`, menambahkan guard `!isStaleAppend && !isWhitelisted` pada `crm_reply_escalate` & `NON_TEXT_ESCALATION_TYPES` di `messageHandler.ts`, serta menambahkan cooldown 15 menit per `(accountId, phone)` untuk alert (`escalation`/`nontext`), dedup 60 detik untuk `order`, dan blokir self-notify di `adminNotify.ts`, lengkap dengan test batas di `boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-065] Label WA yang Sudah Dilepas di HP Utama / Aplikasi Muncul Lagi via Sisa `@lid` di `wa_chat_labels`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-16
- **Komponen**: `server/whatsapp/client`, `server/whatsapp/waLabels`, `server/whatsapp/waHistorySync`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Label WA (mis. `Cr`, `RO 1`, `RO 2`) yang sudah dilepas di HP utama dan lewat aplikasi muncul kembali di kontak pelanggan.
- **Akar Masalah (Root Cause)**: Saat event `labels.association` (`type === "remove"`) diterima di `client.ts:751` atau dari `pendingLabelAssocs` di `waHistorySync.ts:244`, penghapusan `wa_chat_labels` belum menyertakan semua `@lid` milik lead (`labelRepo.getLeadLids()` & `rt.knownLidsByLeadId`) dan `cleanLeadPhone`, sehingga baris `wa_chat_labels` ber-`@lid` tetap tersisa dan langsung dipasang ulang ke `lead_labels` oleh `sweepPendingChatLabelsForAccount()` / `syncLabelsForLead()`. Selain itu, `syncAssignChatLabel()` di `waLabels.ts` belum selalu menyertakan `leadInitial.jid` dan lookup `getLIDForPN` dari nomor HP bersih.
- **Perbaikan (Fix)**: Menyertakan `labelRepo.getLeadLids()`, `rt.knownLidsByLeadId`, dan `cleanLeadPhone` di `removeKeys` pada `client.ts:751-766`, memanggil `removeChatLabelMapping()` pada `op.type === "remove"` di `waHistorySync.ts:244`, serta melengkapi lookup `@lid` di `waLabels.ts:206-243`.
- **Status**: Resolved / Verified

### [BUG-064] Bot Mengirim Token Kontrol LLM (`begin_of_sentence`) & Halusinasi Kode Python ke Pelanggan
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-16
- **Komponen**: `server/llm/deepseek`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Bot AI mengirim pesan rusak berisi `< | begin_of_sentence | ># Membuat Permintaan API ... import os ... import requests` ke chat WhatsApp pelanggan.
- **Akar Masalah (Root Cause)**: Saat provider LLM mengalami glitch sampling token kontrol khusus (`<｜begin▁of▁sentence｜>`, `<|im_start|>`, dll.) dan halusinasi blok kode, `formatForWhatsApp()` dan `completeTextWithGuard()` belum mendeteksi/menyaring token kontrol tersebut maupun melakukan retry aman.
- **Perbaikan (Fix)**: Menambahkan `hasCorruptedLlmOutput()` dan pembersihan token kontrol + `<think>` (termasuk `<think>` tanpa penutup, `<tool_call>`, `<｜tool▁calls▁begin｜>`, `<｜User｜>`, dan semua blok ```` ``` ````) di `formatForWhatsApp()` (`deepseek.ts`), mengecek `hasCorruptedLlmOutput()` sebelum continuation `finish_reason === "length"` di `completeTextWithGuard()`, `processCustomerMessage()`, dan `testKnowledgeChat()`, menyaring caption gambar produk di `tools.ts` dan `deepseek.ts`, otomatis retry 1× bila respons LLM rusak dan membatalkan kirim bila retry tetap rusak, lengkap dengan test batas di `boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-063] Template Format Order Kosong Tercatat sebagai Order Manual & Memicu Auto-Label
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-16
- **Komponen**: `server/whatsapp/manualOrderParser`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat admin mengirim template form order kosong (`- Nama Penerima:\n- No HP:\n...`), sistem mencatat order palsu (`- No HP:`) dan otomatis memasang label `Order baru`.
- **Akar Masalah (Root Cause)**: Regex di `extractCustomerNameFromText()` dan `extractManualOrderFromText()` memakai `\s*` setelah `[:=]`, yang ikut mencocokkan newline (`\n`) dan mengambil baris berikutnya saat nilai di baris tersebut kosong.
- **Perbaikan (Fix)**: Mengganti `\s*` setelah `[:=]` menjadi `[ \t]*` (spasi/tab horizontal saja) di `manualOrderParser.ts`, serta menambahkan dialog konfirmasi pada tombol **Lanjutkan AI** di `InboxPage.tsx` agar tidak terklik tanpa sengaja.
- **Status**: Resolved / Verified

### [BUG-062] Jadwal Countdown CRM Ter-reset ke 24 Jam Saat WA Reconnect / Resync Label
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-16
- **Komponen**: `server/database/repos/crmRepo`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Kontak CRM yang sudah diberi label pemicu (`Order Selesai`) kemarin dan sudah menghitung mundur menuju jam kirim hari ini tiba-tiba ter-reset `last_order_at`-nya ke waktu sekarang (`23j 52m lagi`) setelah WA reconnect / sinkronisasi ulang label.
- **Akar Masalah (Root Cause)**: Di `crmRepo.enrollOnTriggerLabel()`, ketika kontak sudah ada pada `crm_step === 0`, fungsi selalu menjalankan `UPDATE crm_contacts SET last_order_at = datetime('now')`, sehingga saat Baileys memicu ulang event `labels.association` untuk label yang sama, tanggal order tertimpa waktu sekarang.
- **Perbaikan (Fix)**: Membuat `enrollOnTriggerLabel()` idempoten: memakai `latestOrder.created_at` saat enroll awal bila order sudah tercatat, dan tidak pernah menimpa `last_order_at` dengan `datetime('now')` saat `crm_step === 0` (hanya memperbarui bila ada order lebih baru di tabel `orders`), lengkap dengan test batas di `boundary-invariants.test.mjs`.
- **Status**: Resolved / Verified

### [BUG-061] Chat Grup Menghilang dari Tab `Grup` Setelah Isolasi Status `WHITELIST`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-15
- **Komponen**: `client/pages/InboxPage`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Semua obrolan grup (`@g.us`) tiba-tiba hilang dari Kotak Masuk meskipun admin sudah membuka tab **Grup**.
- **Akar Masalah (Root Cause)**: Obrolan grup disimpan dengan `status = "WHITELIST"`. Saat filter isolasi `WHITELIST` ditambahkan di `filteredLeads` (`else if (l.status === "WHITELIST") return false;`), kondisi tersebut tidak mengecualikan `filter === "groups"`, sehingga seluruh grup ikut tersaring keluar.
- **Perbaikan (Fix)**: Menambahkan guard `filter !== "groups"` sebelum mengecualikan `status === "WHITELIST"` di `InboxPage.tsx`, sekaligus menambahkan titik notifikasi merah pada tab **Ke Admin**, **CRM**, **Grup**, dan **Whitelist** jika ada chat belum dibalas/belum terbaca.
- **Status**: Resolved / Verified

### [BUG-060] Pelanggan Berlabel `Order baru` Langsung Masuk ke Daftar & Tab CRM Sebelum `Order Selesai`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-15
- **Komponen**: `server/database/repos/crmRepo`, `server/database/repos/orderRepo`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat pengaturan `auto_crm_require_label` diisi (mis. `Order Selesai`), pelanggan yang baru memesan dan baru diberi label `Order baru` tetap langsung muncul di **Daftar Pelanggan CRM** dan tab **CRM** di Kotak Masuk.
- **Akar Masalah (Root Cause)**: `orderRepo.create()` memanggil `crmRepo.upsertFromOrder()` tanpa memeriksa `auto_crm_require_label` dan status `WHITELIST`, dan `crmRepo.list()` / `crmRepo.findForLead()` belum menyaring kontak `source = 'order'` yang belum memiliki label pemicu.
- **Perbaikan (Fix)**: Menambahkan helper `hasCrmTriggerLabel()` di `crmRepo.ts`, menegakkan pengecekan `WHITELIST` dan `auto_crm_require_label` di `upsertFromOrder()`, `list()`, dan `findForLead()`, serta melengkapi `enrollOnTriggerLabel()` agar repeat order ter-reset saat label pemicu dipasang.
- **Status**: Resolved / Verified

### [BUG-059] Pesan Masuk Saat Bot Offline (`messages.upsert` type `append`) Tidak Masuk ke Kotak Masuk
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-15
- **Komponen**: `server/whatsapp/client`, `server/whatsapp/messageHandler`, `server/database/repos/messageRepo`
- **Tingkat Keparahan**: Critical
- **Gejala (Symptom)**: Saat server/bot sempat mati atau offline lalu dinyalakan kembali, chat masuk atau balasan dari HP yang terjadi selama offline tidak masuk ke percakapan di Kotak Masuk (terjadi kekosongan di tengah dibanding chat di HP).
- **Akar Masalah (Root Cause)**: Listener `messages.upsert` di `client.ts` memblokir semua event selain `type === "notify"` (`if (type !== "notify") return;`), padahal Baileys mengirim pesan offline/terlewat dengan `type === "append"`.
- **Perbaikan (Fix)**: Menerima `type === "append"` di `client.ts`, menambahkan parameter `createdAt` opsional di `messageRepo.create()` agar timestamp asli pesan offline terjaga kronologis, serta membatasi auto-reply AI pada `append` hanya untuk pesan terbaru (`<= 15 menit`) agar pesan lama tetap masuk Kotak Masuk tanpa memicu balasan AI mendadak.
- **Status**: Resolved / Verified

### [BUG-058] Mode `on_name_known` Menyimpan Kontak Otomatis Hanya dari `push_name` Profil WA
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-15
- **Komponen**: `server/whatsapp/messageHandler`, `server/whatsapp/contactSync`, `client/pages/SettingsPage`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat opsi simpan kontak diset ke **"Saat Nama Customer Diketahui"** (`on_name_known`), semua chat baru langsung tersimpan otomatis meskipun customer belum menyebutkan nama maupun mengirim pesanan.
- **Akar Masalah (Root Cause)**: `messageHandler.ts` memanggil `maybeAutoSaveLeadContact(lead.id, "on_name_known")` dengan syarat `detectedName || lead.push_name || lead.custom_name`, dan `contactSync.ts` menganggap `lead.push_name` (nama tampilan profil WA) sudah memenuhi syarat `on_name_known`.
- **Perbaikan (Fix)**: Membatasi pemicu `on_name_known` di `messageHandler.ts` hanya saat `detectedName` ditemukan (atau saat `save_order` / `update_customer_name` / edit nama admin), serta memastikan `contactSync.ts` hanya memeriksa `overrideName ?? custom_name` (bukan `push_name`) untuk `on_name_known`.
- **Status**: Resolved / Verified

### [BUG-057] Lead Baru dari Facebook Masuk ke `HISTORY_CHAT` & AI Dijeda Akibat Race `chats.upsert` / `contacts.upsert`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-15
- **Komponen**: `server/database/repos/leadRepo`, `server/whatsapp/waHistorySync`, `server/whatsapp/messageHandler`
- **Tingkat Keparahan**: Critical
- **Gejala (Symptom)**: Lead baru dari iklan Facebook tercatat dengan `status = 'HISTORY_CHAT'` (Riwayat Lama) dan `is_paused = 1`, sehingga AI tidak membalas dan tidak terhitung di metrik prospek baru.
- **Akar Masalah (Root Cause)**: Saat chat baru masuk, event Baileys `chats.upsert` / `contacts.upsert` sering tiba 1–2 detik lebih dulu daripada `messages.upsert`. `waHistorySync.ts` memanggil `historySyncRepo.ingestChunk()` yang membuat baris awal dengan `status = 'HISTORY_CHAT', is_paused = 1`. Saat `messages.upsert` tiba kemudian, `leadRepo.upsertFromIncoming()` hanya memperbarui `ad_source`/`ad_title`/`last_message_at` tanpa mempromosikan status kembali ke `NEW_LEAD` dan membuka `is_paused`.
- **Perbaikan (Fix)**: `leadRepo.upsertFromIncoming()` kini otomatis mempromosikan `HISTORY_CHAT` menjadi `NEW_LEAD` (`is_paused = 0`) jika belum memiliki riwayat pesan di `messages` atau datang dari iklan (`adSource`/`adTitle`); `waHistorySync.ts` melewati pembuatan `HISTORY_CHAT` untuk `chats.upsert` baru dengan timestamp <= 10 menit terakhir; dan `messageHandler.ts` menganggap shell `HISTORY_CHAT` sebagai `isNewLead = true`.
- **Status**: Resolved / Verified

### [BUG-056] Starvation Batch 50 di `crmScheduler` oleh Kontak `NEED_HUMAN` / Tanpa Label Pemicu
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-14
- **Komponen**: `server/database/repos/crmRepo`, `server/whatsapp/crmScheduler`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Jika ada >= 50 kontak CRM yang status lead-nya `NEED_HUMAN` / `CRM_NEED_HUMAN` atau tidak memiliki label pemicu `auto_crm_require_label`, antrean CRM di urutan berikutnya bisa tidak pernah terkirim.
- **Akar Masalah (Root Cause)**: `runCrmTick()` menghitung `enqueuedCount += 1` (maks 50 per tick) sebelum mengecek status `NEED_HUMAN` / `CRM_NEED_HUMAN` dan `auto_crm_require_label`, sementara `sendCrmLayerToContact()` membatalkan kirim tanpa menaikkan `crm_step`, sehingga 50 kontak yang sama terus menghabiskan kuota batch di setiap tick.
- **Perbaikan (Fix)**: Memfilter `NEED_HUMAN` / `CRM_NEED_HUMAN` dan `crm_step < maxSteps` langsung di `crmRepo.listActiveForScheduler()`, serta memvalidasi `auto_crm_require_label` di dalam loop `runCrmTick()` sebelum `enqueuedCount += 1`.
- **Status**: Resolved / Verified

### [BUG-055] Cutoff `-48 hours` di `listFollowUpCandidates` Memblokir Layer Follow-Up > 2 Hari
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-14
- **Komponen**: `server/database/repos/leadRepo`, `server/whatsapp/followUpScheduler`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat layer Follow-Up diatur lebih dari 48 jam (hingga batas baru 30 hari / 43.200 menit), halaman `FollowUpPage` menampilkan status `Siap kirim`, tetapi scheduler tidak pernah mengirim pesan karena kandidat tidak masuk query.
- **Akar Masalah (Root Cause)**: `leadRepo.listFollowUpCandidates()` men-hardcode filter `AND l.last_message_at >= datetime('now', '-48 hours')`, sehingga prospek yang menunggu jeda > 48 jam langsung terbuang sebelum dievaluasi `followUpScheduler`.
- **Perbaikan (Fix)**: Mengubah `listFollowUpCandidates(accountId, maxLookbackDays, maxSteps)` agar menerima batas hari dinamis dari `followUpScheduler.ts` (`Math.max(7, Math.ceil(maxRuleDelayMinutes / 1440) + 7)`) sekaligus memfilter `l.followup_step < maxSteps` langsung di SQL.
- **Status**: Resolved / Verified

### [BUG-054] Rekonsiliasi & Sweep Label Menyertakan `lead_lids` serta Menghindari Double-Count Label Terhapus
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-14
- **Komponen**: `server/database/repos/labelRepo`
- **Tingkat Keparahan**: Low
- **Gejala (Symptom)**: `reconcileAccountChatLabels` belum memeriksa `lead_lids` saat mencocokkan `remainingSet` dan menghitung ulang baris yang sudah dihapus di blok `deletedLabelRows`; `sweepPendingChatLabelsForAccount` belum mencocokkan `wa_chat_labels` via `lead_lids`.
- **Perbaikan (Fix)**: Menambahkan `getLeadLids()` ke kunci pencocokan `reconcileAccountChatLabels`, melewati `deletedSet` agar tidak dihitung ganda, dan menambahkan union `lead_lids` di `sweepPendingChatLabelsForAccount`.
- **Status**: Resolved / Verified

### [BUG-053] Label Pelanggan Menghilang di UI Saat Klik Pause AI / Lanjutkan AI / Ubah Status
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-14
- **Komponen**: `client/App`, `client/components/ChatQuickDrawer`, `server/api/routes/leadsOrdersRoutes`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Saat admin menekan tombol **Pause AI** / **Lanjutkan AI** (atau ubah status/balas chat di Inbox), seluruh pil label pada pelanggan langsung menghilang dari daftar chat dan baru muncul lagi setelah refresh browser.
- **Akar Masalah (Root Cause)**: `handleLeadUpdated` di `App.tsx` menimpa objek lead dengan `res.lead` dari API tanpa mempertahankan `l.labels` ketika `updated.labels` bernilai `undefined`, sementara endpoint `toggle-pause`, `status`, `reply`, dan `send-image` di `leadsOrdersRoutes.ts` mengembalikan `Lead` tanpa melampirkan `labels`.
- **Perbaikan (Fix)**: Mempertahankan `labels: updated.labels ?? l.labels ?? []` di `App.tsx` (`handleLeadUpdated`) & `ChatQuickDrawer.tsx`, serta melampirkan `labels: labelRepo.getForLead(id)` di respons API & emit Socket.IO pada `leadsOrdersRoutes.ts`.
- **Status**: Resolved / Verified

### [BUG-052] Persistensi `lead_lids` Antar Restart, Pembersihan Label Terhapus, & Sinkronisasi Label Periodik 5 Menit
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-14
- **Komponen**: `server/database/db`, `server/database/repos/labelRepo`, `server/whatsapp/waLabels`, `server/whatsapp/client`, `server/index`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: `knownLidsByLeadId` hanya tersimpan di memori (hilang saat restart sebelum resync), dan penghapusan label langsung di HP kadang tidak langsung terefleksi di aplikasi bila event push Baileys terlewat.
- **Perbaikan (Fix)**: Menambahkan tabel persisten `lead_lids` di SQLite (`db.ts`, `labelRepo.ts`, cleanup di `accountRepo.ts` & `historySyncRepo.ts`), membersihkan sisa `lead_labels`/`wa_chat_labels` milik label `deleted = 1` saat rekonsiliasi, dan menambahkan loop sinkronisasi label WA otomatis setiap 5 menit (`startWaLabelSyncLoop()` di `waLabels.ts` & `index.ts`).
- **Status**: Resolved / Verified

### [BUG-051] Pemasangan Label ke `@lid` & Asosiasi Label Terhapus (`deleted = 1`)
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-14
- **Komponen**: `server/whatsapp/waLabels`, `server/whatsapp/client`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Kontak yang `lead.jid`-nya masih berupa `@lid` (mis. `vay.`) dapat mengalami ketidaksinkronan label antara aplikasi dan HP (`CRM` masih menempel di `@lid` server WA), serta label yang sudah dihapus (`deleted = 1`) masih tercatat di `lead_labels`/`wa_chat_labels`.
- **Perbaikan (Fix)**: Mengutamakan JID PN kanonis (`<phone>@s.whatsapp.net`) saat `syncAssignChatLabel(..., true)` agar selaras dengan chat utama HP, serta mengabaikan event `labels.association` (`add`) untuk label yang sudah berstatus `deleted = 1`.
- **Status**: Resolved / Verified

### [BUG-050] Log `HP Utama` Muncul 1 Detik Sebelum `Admin App` Saat Admin Melepas/Memasang Label
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-14
- **Komponen**: `server/whatsapp/waRuntime`, `server/whatsapp/waLabels`, `server/whatsapp/client`
- **Tingkat Keparahan**: Low
- **Gejala (Symptom)**: Saat Admin App melepas atau memasang label dari dashboard, di Log Aktivitas muncul 2 entri berurutan: `HP Utama menghapus label ...` diikuti `Admin melepas label ...`.
- **Akar Masalah (Root Cause)**: `syncAssignChatLabel()` memanggil `rt.sock.removeChatLabel()` sebelum `detachFromLead()`, sementara Baileys langsung memancarkan event `labels.association` saat mutasi dikirim sehingga `hadLabelBefore` masih `true` dan `client.ts` mengira aksi berasal dari HP Utama.
- **Perbaikan (Fix)**: Menandai operasi label yang dipicu aplikasi di `rt.appPendingLabelOps` (TTL 8 detik) sebelum memanggil Baileys, lalu melewatinya di `logActivity` listener `labels.association` di `client.ts`.
- **Status**: Resolved / Verified

### [BUG-049] Kontak dengan Multiple `@lid` (mis. Abror) Memunculkan Ulang Label yang Sudah Dihapus
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-14
- **Komponen**: `server/whatsapp/waRuntime`, `server/whatsapp/client`, `server/whatsapp/waLabels`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Label lama (`Cr`, `RO 1`, `RO 2`, `Tesq`) pada kontak dengan dua `@lid` berbeda di WhatsApp Multi-Device kembali muncul setelah server restart/resync meskipun sudah sering dihapus.
- **Akar Masalah (Root Cause)**: `lidMapping.getLIDForPN()` hanya mengembalikan 1 `@lid` terbaru, padahal di server WhatsApp terdapat asosiasi label pada `@lid` lama/sekunder (`231309809033410@lid` vs `196993053929527@lid`). Saat label dilepas dari aplikasi, `removeChatLabel` tidak menyentuh `@lid` sekunder tersebut.
- **Perbaikan (Fix)**: Menambahkan `knownLidsByLeadId` di `waRuntime.ts`, mencatat setiap `@lid` yang pernah berasosiasi dengan lead di `client.ts` (`labels.association` & `lid-mapping.update`), dan menyertakan seluruh `@lid` tersebut saat `syncAssignChatLabel(..., false)` memanggil `removeChatLabel` & `removeChatLabelMapping` di `waLabels.ts`.
- **Status**: Resolved / Verified

### [BUG-048] Test Suite `enterprise-qa` & `realcase-e2e` Menulis Log Palsu (`Rina Realcase`) ke `data/logs/` Produksi
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-14
- **Komponen**: `server/tests/enterprise-qa`, `server/tests/realcase-e2e`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Muncul aktivitas palsu (`Rina Realcase`, `sync_crm_orders`, `ai_reply_error`) di halaman Log Aktivitas produksi setiap kali `npm test` dijalankan.
- **Akar Masalah (Root Cause)**: `enterprise-qa.test.mjs` dan `realcase-e2e.test.mjs` belum mengarahkan `process.env.ACTIVITY_LOGS_DIR` ke folder `os.tmpdir()`, sehingga panggilan `logActivity()` saat test menulis ke `data/logs/` workspace asli.
- **Perbaikan (Fix)**: Mengisolasi `process.env.ACTIVITY_LOGS_DIR` ke direktori sementara `os.tmpdir()` di kedua file test serta membersihkan entri test dari `data/logs/`.
- **Status**: Resolved / Verified

### [BUG-047] Masking `max_tokens`, Race Flush Saat Clear Log, & Tanggal Lokal / Counter Live `LogsPage`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-14
- **Komponen**: `server/utils/activityLogger`, `server/api/routes/activityLogsRoutes`, `client/pages/LogsPage`
- **Tingkat Keparahan**: Low
- **Gejala (Symptom)**: `llm_max_tokens` ikut termasking menjadi `****` karena mengandung kata `token`; `clearAccountActivityLogs` belum menunggu write queue selesai sebelum menghapus file; filter tanggal spesifik di `LogsPage` memakai tanggal UTC dan counter `total` live bergantung pada side-effect di dalam state updater React.
- **Perbaikan (Fix)**: Mengecualikan `max_token` dari masking secret di `activityLogger.ts`, menunggu `flushActivityLogs(accountId)` sebelum `unlinkSync`, memakai tanggal lokal browser di `LogsPage.tsx`, serta memakai `seenIdsRef` untuk sinkronisasi `total`.
- **Status**: Resolved / Verified

### [BUG-046] Auto-Label `on_label_assigned` Terpicu & Tercatat Saat Sinkronisasi Ulang Label WA
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/whatsapp/client`, `server/whatsapp/autoLabeler`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Saat tidak ada perubahan live di HP/aplikasi namun `resyncWaLabels()` berjalan, muncul log `Bot AI | auto_label | Auto-Label (on_label_assigned)` di Log Aktivitas padahal tidak ada label yang benar-benar berubah.
- **Akar Masalah (Root Cause)**:
  1. `labels.association` di `client.ts` tetap memanggil `applyAutoLabelRules(..., "on_label_assigned")` saat replay resync (`isResyncReplay === true`) maupun saat label sudah terpasang sebelumnya (`hadLabelBefore === true`).
  2. `autoLabeler.ts` tetap menjalankan `syncAssignChatLabel` dan mencatat `logActivity` meskipun label target sudah ada atau label yang hendak dihapus memang tidak terpasang pada lead.
- **Perbaikan (Fix)**: Membatasi `on_label_assigned` hanya untuk perubahan live (`!isResyncReplay && !hadLabelBefore`) di `client.ts`, serta mengecek kondisi label aktual (`currentLabelIds`) di `autoLabeler.ts` sebelum mengubah atau mencatat log aktivitas.
- **Status**: Resolved / Verified

### [BUG-045] Duplikasi & Banjir Activity Log Saat Resync Label WA dan Race Socket di `LogsPage`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/whatsapp/client`, `client/pages/LogsPage`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Setiap `resyncWaLabels` berjalan, seluruh asosiasi label yang sudah ada tercatat ulang sebagai log baru (`wa_label_assoc_add`), dan aksi pasang/lepas label dari Admin App ikut tercatat ganda sebagai aksi HP Utama saat WhatsApp memantulkan event `labels.association`. Di UI `LogsPage`, event socket `activity:log` juga berpotensi menduplikasi item jika bersamaan dengan `fetchLogs()`.
- **Akar Masalah (Root Cause)**: Listener `labels.association` di `client.ts` memanggil `logActivity()` tanpa mengecek `rt.resyncSnapshotAssocs === null` maupun apakah status label pada lead benar-benar berubah (`hadLabelBefore`). Di `LogsPage.tsx`, `setLogs` belum melakukan deduplikasi berdasarkan `entry.id`.
- **Perbaikan (Fix)**: Hanya mencatat `wa_label_assoc_add`/`remove` saat bukan replay resync (`!isResyncReplay`) dan label benar-benar berubah (`labelActuallyChanged`) di `server/src/whatsapp/client.ts`, serta menambahkan deduplikasi `entry.id` di `client/src/pages/LogsPage.tsx`.
- **Status**: Resolved / Verified

### [BUG-044] Label Terhapus di Aplikasi/HP Muncul Kembali Karena Asosiasi `@lid` vs `@s.whatsapp.net`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/whatsapp/waLabels`, `server/whatsapp/client`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Setelah menghapus banyak label dari kontak (mis. Abror) di aplikasi atau di HP, setelah beberapa waktu label yang sudah terhapus muncul kembali di aplikasi saat resync label berjalan.
- **Akar Masalah (Root Cause)**:
  1. Di `syncAssignChatLabel(..., false)`, `rt.sock.removeChatLabel(jid, labelId)` hanya dipanggil untuk 1 JID (`lead.jid`, mis. `@s.whatsapp.net`), padahal WhatsApp Multi-Device sering menyimpan asosiasi label pada `@lid` (atau sebaliknya). Saat `resyncAppState(["regular"], true)` berjalan ulang, asosiasi `@lid` yang masih ada di server WhatsApp kembali terbaca dan dipasang ulang ke lead.
  2. Saat event `labels.association` (`type: "remove"`) diterima dari HP, `removeChatLabelMapping` hanya menghapus key dari `association.chatId` tanpa ikut membersihkan key `lead.jid` dan `lead.phone` di `wa_chat_labels`.
- **Perbaikan (Fix)**:
  1. Memanggil `rt.sock.removeChatLabel()` untuk seluruh varian JID (`@s.whatsapp.net` dan `@lid`) saat melepas label di `server/src/whatsapp/waLabels.ts`.
  2. Membersihkan `lead.jid` dan `lead.phone` di `wa_chat_labels` saat `labels.association` (`remove`) diterima di `server/src/whatsapp/client.ts`.
- **Status**: Resolved / Verified

### [BUG-043] Live Sync `knowledge:updated` & Reconnect Socket Menimpa Tab Aktif dengan `products.md`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `client/pages/KnowledgePage`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Saat WebSocket reconnect di halaman Knowledge (misal sedang membuka tab `faq.md` atau `system-rules.md`), editor/draft tertimpa isi `products.md`; selain itu saat `knowledge:updated` diterima dari tab lain / restore config, tampilan visual & `rawDraft` tidak ikut tersinkron.
- **Akar Masalah (Root Cause)**: `loadAll()` meng-hardcode `"products.md"` alih-alih membaca tab aktif, dan `onKnowledgeUpdated()` hanya memanggil `setRawFiles()` tanpa memperbarui `rawDraft` maupun `syncVisualFromRaw()`.
- **Perbaikan (Fix)**: Menambahkan `activeTabRef` di `client/src/pages/KnowledgePage.tsx` agar `loadAll()` dan `onKnowledgeUpdated()` selalu menyinkronkan `rawDraft` & editor visual sesuai tab aktif.
- **Status**: Resolved / Verified

### [BUG-042] Export CSV Pesanan Terpotong di 200 Baris & Validasi Akun `followup/preview-ai`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/database/repos/orderRepo`, `server/api/routes/automationRoutes`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Export CSV pesanan hanya menghasilkan maksimal 200 baris meskipun parameter `limit: 5000` dikirim; `POST /api/followup/preview-ai` belum memvalidasi `account_id` jika `leadId` dikirim manual.
- **Akar Masalah (Root Cause)**: `orderRepo.exportCsv()` memanggil `this.query({ ...opts, page: 1, limit: 5000 })` tanpa `forExport: true`, sehingga tertahan batas `maxLimit = 200` pada `query()`.
- **Perbaikan (Fix)**: Meneruskan `forExport: true` dengan `limit: 50000` pada `orderRepo.exportCsv()` dan memvalidasi `requestedLead.account_id === accountId` pada `/followup/preview-ai`.
- **Status**: Resolved / Verified

### [BUG-041] Eskalasi Balasan CRM & Non-Teks Tidak Mengirim Notif Admin / Auto-Label / `labels` Socket
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/whatsapp/messageHandler`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Saat pelanggan CRM membalas pesan ketika bot dijeda (`auto_crm_escalate_on_reply`), status berubah ke `CRM_NEED_HUMAN` namun admin tidak mendapat notifikasi WhatsApp, aturan auto-label `on_status` tidak dijalankan, dan `lead:updated` tidak menyertakan `labels` (termasuk pada eskalasi non-teks).
- **Akar Masalah (Root Cause)**: Blok `auto_crm_escalate_on_reply` di `messageHandler.ts` belum memanggil `notifyAccountAdmins()` maupun `applyAutoLabelRules()`, dan `io.emit("lead:updated")` belum melampirkan `labels`.
- **Perbaikan (Fix)**: Menjalankan `await applyAutoLabelRules(..., "on_status")`, menyertakan `labels: labelRepo.getForLead(...)` di `lead:updated`, dan memanggil `notifyAccountAdmins()` pada eskalasi balasan CRM di `server/src/whatsapp/messageHandler.ts`.
- **Status**: Resolved / Verified

### [BUG-040] Preview AI CRM Tidak Meneruskan `accountId` ke `generateCrmMessage`
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/api/routes/automationRoutes`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Endpoint `POST /api/crm/preview-ai` pada akun selain Akun #1 memakai Knowledge Base / Katalog Khusus CRM / parameter LLM milik Akun #1 jika kontak contoh belum memiliki `linkedLead`.
- **Akar Masalah (Root Cause)**: `generateCrmMessage()` dipanggil tanpa argumen ke-6 (`accountIdOverride`), dan `contactId` tidak diverifikasi kepemilikan `account_id`-nya.
- **Perbaikan (Fix)**: Memvalidasi `sampleContact.account_id === accountId` dan meneruskan `accountId` sebagai argumen ke-6 ke `generateCrmMessage()` di `server/src/api/routes/automationRoutes.ts`.
- **Status**: Resolved / Verified

### [BUG-039] Repeat Order Tidak Me-reset Siklus Layer CRM Pelanggan
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/database/repos/crmRepo`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Pelanggan yang sudah menyelesaikan siklus CRM (`crm_step = 4`) atau sedang di tengah siklus, lalu melakukan repeat order baru, tidak pernah menerima pesan CRM Layer #1..#4 untuk order barunya.
- **Akar Masalah (Root Cause)**: `crmRepo.upsertFromOrder()` pada klausa `ON CONFLICT(account_id, phone) DO UPDATE` hanya mengupdate `last_order_at` tanpa mereset `crm_step = 0`, `last_crm_at = NULL`, dan `crm_enabled = 1`.
- **Perbaikan (Fix)**: Mereset `crm_step = 0`, `last_crm_at = NULL`, dan `crm_enabled = 1` saat konflik di `crmRepo.upsertFromOrder()` di `server/src/database/repos/crmRepo.ts`.
- **Status**: Resolved / Verified

### [BUG-038] Parsing UTC Filter Tanggal & Stale Deps `filteredContacts` di Halaman CRM
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `client/pages/CrmPage`
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Filter tanggal `today`/`7d`/`30d` di CRM memparsing `last_order_at` SQLite tanpa suffix `Z` sehingga bergeser sesuai timezone browser, dan `filteredContacts` tidak memperbarui tab `Siap Kirim`/`Terjadwal` saat pengaturan jam aktif/skip Minggu berubah.
- **Akar Masalah (Root Cause)**: `new Date(c.last_order_at)` menganggap string UTC SQLite sebagai waktu lokal, dan dependency array `useMemo` `filteredContacts` belum menyertakan `autoCrmEnabled`, `autoCrmHoursEnabled`, `crmStartTime`, dan `autoCrmSkipSunday`.
- **Perbaikan (Fix)**: Menormalisasi string `last_order_at` menjadi UTC ISO (`...Z`) sebelum di-parse dan menambahkan keempat state jadwal CRM ke dependency array `filteredContacts` di `client/src/pages/CrmPage.tsx`.
- **Status**: Resolved / Verified

### [BUG-037] Pencatatan Mode AI & Sinkronisasi Label Setelah Kirim CRM Layer
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/whatsapp/crmScheduler.ts`
- **Tingkat Keparahan**: Low
- **Gejala (Symptom)**: `automationLogRepo.recordSent()` pada CRM belum meneruskan `mode: rule.mode` (selalu tercatat `manual` di log), dan `lead:updated` saat `auto_crm_resume_ai` aktif di-emit sebelum `on_crm_layer` selesai tanpa menyertakan `labels`.
- **Perbaikan (Fix)**: Meneruskan `mode: rule.mode` ke `recordSent()`, menunggu `await applyAutoLabelRules(..., "on_crm_layer")`, dan menyertakan `labels` pada `io.emit("lead:updated", ...)`.
- **Status**: Resolved / Verified

### [BUG-036] Urutan Pengirim Terakhir `listFollowUpCandidates` & Update Label Setelah Kirim Follow-Up
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/database/repos/leadRepo.ts`, `server/whatsapp/followUpScheduler.ts`
- **Tingkat Keparahan**: Low
- **Gejala (Symptom)**: Subquery `sender_type` di `listFollowUpCandidates()` mengurutkan berdasarkan `m.id DESC` (bukan `created_at DESC, id DESC`), dan event `lead:updated` setelah `sendFollowUpToLead()` di-emit sebelum `on_followup_layer` selesai tanpa menyertakan `labels`.
- **Perbaikan (Fix)**: Mengubah urutan subquery menjadi `ORDER BY m.created_at DESC, m.id DESC` serta menunggu `applyAutoLabelRules(..., "on_followup_layer")` dan menyertakan `labels` terbaru pada `io.emit("lead:updated", ...)`.
- **Status**: Resolved / Verified

### [BUG-035] Bot CS AI Masih Mengirim Balasan Jika Admin Mengambil Alih Saat LLM Sedang Memproses
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/llm/deepseek.ts` (`processCustomerMessage`)
- **Tingkat Keparahan**: Medium
- **Gejala (Symptom)**: Jika admin membalas manual dari HP atau menekan tombol **Jeda AI** tepat di 1–4 detik saat LLM sedang men-generate jawaban, balasan AI tetap terkirim ke WhatsApp pelanggan.
- **Akar Masalah (Root Cause)**: `processCustomerMessage()` hanya mengecek `leadRepo.isCurrentlyPaused(lead)` di awal sebelum memanggil LLM, tanpa mengecek ulang sebelum mengirim pesan ke WhatsApp.
- **Perbaikan (Fix)**: Menambahkan pengecekan ulang `leadRepo.findById()`, `bot_enabled`, dan `isCurrentlyPaused()` tepat sebelum mengirim balasan WA (kecuali jika pause dipicu oleh tool `save_order`/`escalate_to_human` pada giliran yang sama).
- **Status**: Resolved / Verified

### [BUG-034] Label WA yang Dihapus dari Aplikasi Muncul Kembali Setelah Beberapa Saat
- **Tanggal Ditemukan / Diperbaiki**: 2026-12-11
- **Komponen**: `server/whatsapp/waLabels.ts` (`syncAssignChatLabel`), `server/tests/enterprise-qa.test.mjs`
- **Tingkat Keparahan**: High
- **Gejala (Symptom)**: Label yang awalnya dipasang dari WhatsApp HP lalu dihapus lewat aplikasi MinAI berhasil terhapus di HP dan dashboard, tetapi beberapa detik kemudian muncul kembali di aplikasi.
- **Akar Masalah (Root Cause)**: `syncAssignChatLabel()` saat `assign === false` hanya menghapus dari `lead_labels` (`detachFromLead`) dan mengirim `removeChatLabel` ke WA, tetapi tidak menghapus entri di tabel `wa_chat_labels` (`removeChatLabelMapping`). Akibatnya `sweepPendingChatLabelsForAccount()` pada tick scheduler 30 detik menganggap label di `wa_chat_labels` belum tersinkron dan memasangnya kembali ke `lead_labels`.
- **Perbaikan (Fix)**:
  1. Memperbarui `syncAssignChatLabel()` agar ikut menyinkronkan `wa_chat_labels` (`upsertChatLabelMapping` saat pasang, `removeChatLabelMapping` saat lepas untuk JID, nomor HP, maupun mapping `@lid`).
  2. Menambahkan `labelRepo.purgeLabelAssignments()` pada `syncDeleteWaLabel()` dan listener `labels.edit` (`deleted: true`) serta memfilter `wa_labels.deleted = 0` di `hasChatLabelForKeys()`, sehingga label yang dihapus total tidak lagi dianggap aktif oleh `followUpScheduler`.
  3. Menambahkan test QA di `enterprise-qa.test.mjs`.
- **Status**: Resolved / Verified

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
