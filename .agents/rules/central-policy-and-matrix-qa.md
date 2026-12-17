---
trigger: always_on
---

# Aturan Central Policy Gate, Outbound Guard, & Matrix Verification

Untuk mencegah kebocoran logika antar switch/kanal (seperti `bot_enabled` **AI Akuisisi**, `crm_ai_enabled` **AI CRM**, **Follow-Up**, **CRM Repeat Order**, **WHITELIST**, dan **Grup `@g.us`**):

1. **Satu Pintu Keputusan (*Single Policy Gate*) — Dilarang Duplikasi `if` Switch/Status**:
   - Seluruh evaluasi kelayakan lead untuk AI auto-reply, Follow-Up terjadwal, CRM layer, unpause pasca-CRM, dan eskalasi CRM wajib memanggil `evaluateLeadPolicy()` / `evaluatePostTurnAiDelivery()` di `server/src/automation/policyGate.ts`.
   - Jangan menulis pengecekan ad-hoc `settingsRepo.get("bot_enabled" | "crm_ai_enabled")`, `isCrmLead()`, `WHITELIST`, `@g.us`, atau `is_paused` secara terpisah di handler, scheduler, atau LLM pipeline.

2. **Wajib Pasang `OutboundGuardContext` di Setiap Pengiriman WhatsApp**:
   - Setiap call site baru yang memanggil `sendWhatsAppText()` atau `sendWhatsAppImage()` wajib menyertakan `guardContext` (`"ai_reply"`, `"followup_scheduled"`, `"followup_manual"`, `"crm_scheduled"`, `"crm_manual"`, `"manual_admin"`, atau `"system_notify"`), agar `assertOutboundAutomationAllowed()` di pintu keluar selalu memblokir pengiriman terlarang sebelum menyentuh soket WhatsApp.

3. **Wajib Verifikasi State-Matrix Penuh Sebelum Selesai**:
   - Setiap kali mengubah aturan switch, status lead, enrollment CRM/label, Follow-Up, atau resolusi `@lid`, perbarui & pastikan seluruh **640+ kombinasi state** di `server/tests/policy-matrix.test.mjs` dan E2E transport spy + stress test di `server/tests/switch-isolation-e2e.test.mjs` lulus 100% (`npm run typecheck`, `npm test`, dan `npm run test:e2e`).
