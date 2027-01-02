# Dokumentasi Proyek — MinAI (Admin AI WhatsApp CS Otomatis)

Dokumentasi ini berisi perancangan awal, status progres, rencana pengembangan, serta catatan perbaikan bug untuk sistem **Bot WhatsApp Customer Service Otomatis** berbasis **Baileys**, **DeepSeek LLM**, dan **React + Vite Web Dashboard**.

## Daftar Dokumen

| Dokumen | Deskripsi |
| :--- | :--- |
| [architecture.md](./architecture.md) | Rancangan arsitektur lengkap: Backend (Node.js + Baileys + DeepSeek), Frontend (React + Vite), alur pesan, skema database SQLite, serta kontrak REST API & WebSocket. |
| [progress.md](./progress.md) | Catatan status dan progres pengerjaan proyek per fase. |
| [nextplan.md](./nextplan.md) | Roadmap terstruktur langkah demi langkah untuk implementasi berikutnya. |
| [fixed-bug.md](./fixed-bug.md) | Log pelacakan bug, akar masalah, dan solusi yang sudah diterapkan. |

## Ringkasan Teknologi Utama

- **WhatsApp Engine**: `@whiskeysockets/baileys` (multi-device, sinkronisasi label WA, full history & contacts sync, deteksi konteks iklan Click-to-WhatsApp).
- **Otak AI / LLM**: DeepSeek / OpenAI-compatible API (`openai` SDK + Tool Calling + Prompt Caching).
- **Backend Server**: Node.js + TypeScript + Express + Socket.IO + SQLite (`node:sqlite` / `DatabaseSync`).
- **Frontend Dashboard**: React + Vite + TypeScript + Tailwind CSS (real-time multi-halaman via Socket.IO, scan QR, live chat, List Kontak, CRM 1–30 hari, & Auto-Labeling dinamis).
