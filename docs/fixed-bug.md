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
