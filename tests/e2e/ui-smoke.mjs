import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { chromium } from "playwright";

const rootDir = process.cwd();
const serverRequire = createRequire(path.join(rootDir, "server", "package.json"));
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "minai-e2e-ui-"));
process.env.DB_PATH = path.join(tmpDir, "e2e-ui.db");
process.env.ACTIVITY_LOGS_DIR = path.join(tmpDir, "logs");

describe("MinAI Browser UI E2E Smoke Suite (Playwright)", () => {
  let dbMod;
  let server;
  let io;
  let browser;
  let baseUrl;
  let seededLeadId;

  before(async () => {
    const clientDist = path.join(rootDir, "client", "dist");
    assert.ok(fs.existsSync(path.join(clientDist, "index.html")), "client/dist/index.html must exist (run npm run build)");

    dbMod = await import("../../server/dist/database/db.js");
    dbMod.initDatabase();
    const { leadRepo, messageRepo } = await import("../../server/dist/database/repositories.js");

    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628555000111@s.whatsapp.net",
      phone: "628555000111",
      pushName: "Budi E2E",
    });
    seededLeadId = lead.id;
    const srcMsg = messageRepo.create({
      accountId: 1,
      leadId: lead.id,
      waMessageId: "e2e-src-1",
      senderType: "customer",
      content: "Halo kak, mau tanya harga paket durian",
    });
    messageRepo.create({
      accountId: 1,
      leadId: lead.id,
      waMessageId: "e2e-rep-1",
      senderType: "admin",
      content: "Siap kak!\nBaris 1\nBaris 2",
      quotedWaMessageId: srcMsg.wa_message_id,
      quotedSender: "Budi E2E",
      quotedContent: srcMsg.content,
    });
    messageRepo.create({
      accountId: 1,
      leadId: lead.id,
      waMessageId: "e2e-bc-1",
      senderType: "bot",
      content: "Promo Broadcast E2E",
      automationChannel: "broadcast",
    });

    // Seed 405 older leads + 1 busy group chat with 160 messages to test both Kotak Masuk paginations
    const rawDb = dbMod.getDb();
    rawDb.exec("BEGIN;");
    try {
      const insertLead = rawDb.prepare(
        `INSERT INTO leads (account_id, jid, phone, push_name, status, last_message_at, created_at)
         VALUES (1, ?, ?, ?, 'NEW_LEAD', datetime('2026-12-01 00:00:00', '+' || ? || ' minutes'), datetime('2026-12-01 00:00:00'))`
      );
      const insertMsg = rawDb.prepare(
        `INSERT INTO messages (account_id, lead_id, sender_type, message_type, content, created_at)
         VALUES (1, ?, 'customer', 'text', ?, datetime('2026-12-01 00:00:00', '+' || ? || ' minutes'))`
      );
      for (let i = 1; i <= 405; i++) {
        const num = `628991100${String(i).padStart(4, "0")}`;
        const info = insertLead.run(`${num}@s.whatsapp.net`, num, `Arsip Pagination ${String(i).padStart(3, "0")}`, i);
        insertMsg.run(Number(info.lastInsertRowid), `Pesan arsip #${i}`, i);
      }
      const grpLeadInfo = insertLead.run("120363488888888888@g.us", "120363488888888888", "GRUP RAMAI TEST", 900);
      const grpLeadId = Number(grpLeadInfo.lastInsertRowid);
      for (let mIdx = 1; mIdx <= 160; mIdx++) {
        insertMsg.run(grpLeadId, `Grup: Order Kurir #${mIdx}`, 600 + mIdx);
      }
      rawDb.exec("COMMIT;");
    } catch (e) {
      rawDb.exec("ROLLBACK;");
      throw e;
    }

    const express = serverRequire("express");
    const { Server: SocketIOServer } = serverRequire("socket.io");
    const { createApiRouter } = await import("../../server/dist/api/routes.js");

    const app = express();
    server = http.createServer(app);
    io = new SocketIOServer(server, { cors: { origin: "*" } });
    app.use(express.json({ limit: "2mb" }));
    app.use("/api", createApiRouter(io));
    app.use(express.static(clientDist));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(clientDist, "index.html"));
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    browser = await chromium.launch({ headless: true });
  });

  after(async () => {
    await browser?.close();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
    try {
      dbMod?.getDb()?.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("renders Kotak Masuk cleanly (no outer scroll, opaque / popover, multiline textarea) & Data Pelanggan bulk buttons without errors", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const pageErrors = [];
    const server500s = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("response", (res) => {
      if (res.status() >= 500) server500s.push(`${res.status()} ${res.url()}`);
    });

    await page.goto(`${baseUrl}/#inbox`, { waitUntil: "networkidle" });
    // Fresh Inbox desktop load starts with Welcome state (no chat auto-opened until clicked)
    await page.getByRole("button", { name: /Acak Tips/i }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await page.locator("textarea").count(), 0, "Desktop Inbox must not auto-open a chat before selection");
    await page.getByText("Budi E2E").first().click();
    await page.waitForSelector("textarea");

    // 1. Verify no outer vertical/horizontal overflow on Kotak Masuk & both AI TopBar switches + AI Draft + Broadcast badge render
    await page.getByRole("button", { name: "Saran balasan AI" }).waitFor({ state: "visible" });
    await page.getByTitle("Pesan dikirim dari Broadcast").waitFor({ state: "visible" });
    await page.getByRole("switch", { name: "Aktifkan AI Akuisisi" }).waitFor({ state: "visible" });
    await page.getByRole("switch", { name: "Aktifkan AI CRM" }).waitFor({ state: "visible" });
    const overflowCheck = await page.evaluate(() => {
      const main = document.querySelector("main");
      return {
        docOverflow: document.documentElement.scrollHeight > window.innerHeight + 2,
        docHorizOverflow: document.documentElement.scrollWidth > window.innerWidth + 2,
        mainOverflow: main ? main.scrollHeight > main.clientHeight + 2 : false,
      };
    });
    assert.equal(overflowCheck.docOverflow, false, "Document must not overflow vertically on Inbox");
    assert.equal(overflowCheck.docHorizOverflow, false, "Document must not overflow horizontally on Inbox");
    assert.equal(overflowCheck.mainOverflow, false, "<main> must not overflow vertically on Inbox");

    // 2. Verify "/" Quick Replies popover renders with opaque background
    const textarea = page.locator("textarea").first();
    await textarea.fill("/");
    const popoverHeader = page.getByText("Balasan Cepat");
    await popoverHeader.waitFor({ state: "visible", timeout: 3000 });
    const bgInfo = await popoverHeader.evaluate((el) => {
      const box = el.closest("div.absolute");
      const style = box ? window.getComputedStyle(box) : null;
      return { bg: style?.backgroundColor ?? "", z: style?.zIndex ?? "" };
    });
    assert.notEqual(bgInfo.bg, "rgba(0, 0, 0, 0)", "QuickReplies popover background must be opaque");
    assert.equal(bgInfo.z, "50");

    // 3. Verify multiline Shift+Enter preserves newline in textarea
    await textarea.fill("");
    await textarea.type("Baris satu");
    await textarea.press("Shift+Enter");
    await textarea.type("Baris dua");
    assert.equal(await textarea.inputValue(), "Baris satu\nBaris dua");

    // 3b. Verify Jeda AI, Jeda FU, Jeda CRM confirmation ON by default (both pause & resume), then direct mode when OFF
    await page.getByRole("button", { name: /^Jeda AI$/i }).click();
    await page.getByText("Jeda Balasan Otomatis AI?").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Ya, Jeda AI$/i }).click();
    await page.getByRole("button", { name: /^Lanjut AI$/i }).click();
    await page.getByText("Aktifkan Kembali AI?").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Ya, Aktifkan AI$/i }).click();
    await page.getByRole("button", { name: /^Jeda AI$/i }).waitFor({ state: "visible" });

    await page.getByRole("button", { name: /^Jeda FU$/i }).click();
    await page.getByText("Jeda Follow-Up Otomatis?").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Ya, Jeda FU$/i }).click();
    await page.getByRole("button", { name: /^Lanjut FU$/i }).click();
    await page.getByText("Aktifkan Kembali Follow-Up?").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Ya, Aktifkan FU$/i }).click();
    await page.getByRole("button", { name: /^Jeda FU$/i }).waitFor({ state: "visible" });

    await page.getByRole("button", { name: /^Jeda CRM$/i }).click();
    await page.getByText("Jeda Jadwal CRM?").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Ya, Jeda CRM$/i }).click();
    await page.getByRole("button", { name: /^Lanjut CRM$/i }).click();
    await page.getByText("Aktifkan Kembali CRM?").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Ya, Aktifkan CRM$/i }).click();
    await page.getByRole("button", { name: /^Jeda CRM$/i }).waitFor({ state: "visible" });

    const disableConfirmRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { inbox_confirm_pause_toggle: "false" } }),
    });
    assert.equal(disableConfirmRes.status, 200);
    await page.getByRole("button", { name: /^Jeda AI$/i }).click();
    await page.getByRole("button", { name: /^Lanjut AI$/i }).waitFor({ state: "visible" });
    assert.equal(await page.getByRole("dialog").count(), 0, "Jeda AI must run directly when confirm setting is OFF");
    await page.getByRole("button", { name: /^Lanjut AI$/i }).click();
    await page.getByRole("button", { name: /^Jeda AI$/i }).waitFor({ state: "visible" });

    await page.getByRole("button", { name: /^Jeda FU$/i }).click();
    await page.getByRole("button", { name: /^Lanjut FU$/i }).waitFor({ state: "visible" });
    assert.equal(await page.getByRole("dialog").count(), 0, "Jeda FU must run directly when confirm setting is OFF");
    await page.getByRole("button", { name: /^Lanjut FU$/i }).click();
    await page.getByRole("button", { name: /^Jeda FU$/i }).waitFor({ state: "visible" });

    await page.getByRole("button", { name: /^Jeda CRM$/i }).click();
    await page.getByRole("button", { name: /^Lanjut CRM$/i }).waitFor({ state: "visible" });
    assert.equal(await page.getByRole("dialog").count(), 0, "Jeda CRM must run directly when confirm setting is OFF");
    await page.getByRole("button", { name: /^Lanjut CRM$/i }).click();
    await page.getByRole("button", { name: /^Jeda CRM$/i }).waitFor({ state: "visible" });

    // Check Pengaturan -> Perilaku Bot renders the toggle & restore default ON ("true")
    await page.getByRole("button", { name: /^Pengaturan$/i }).click();
    await page.getByRole("button", { name: /^Perilaku Bot$/i }).click();
    await page.getByText(/Konfirmasi Tombol Jeda \/ Lanjut AI, FU, & CRM/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Kotak Masuk$/i }).click();

    await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { inbox_confirm_pause_toggle: "true" } }),
    });

    // 4. Verify Data Pelanggan bulk toolbar buttons + Arsip Chat + inline stage picker
    await page.getByRole("button", { name: /Data Pelanggan/i }).click();
    await page.getByRole("button", { name: /^Ubah Status$/i }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Label WA$/i }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Simpan ke WA/i }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Unsave WA/i }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Hapus/i }).waitFor({ state: "visible" });
    await page.getByTitle("Klik untuk mengubah tahap kontak").first().click();
    await page.getByRole("button", { name: /Arsip Chat/i }).click();
    await page.getByTitle("Klik untuk mengubah tahap kontak").filter({ hasText: "Arsip Chat" }).waitFor({ state: "visible" });

    // 4b. Seed manual order, open Detail Profil modal, edit order with confirmation, then delete with confirmation
    const createdOrderRes = await fetch(`${baseUrl}/api/leads/${seededLeadId}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerName: "Siti Uji",
        phone: "628111222333",
        itemsSummary: "2 Cup Montong",
        address: "Jl. Mawar No. 1",
        notes: "COD",
      }),
    });
    assert.equal(createdOrderRes.status, 200);
    const { order: createdOrder } = await createdOrderRes.json();

    await page.getByTitle("Lihat Detail Pelanggan").first().click();
    await page.getByText("2 Cup Montong", { exact: true }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: new RegExp(`Edit Order #${createdOrder.id}`) }).click();
    await page.getByPlaceholder("Pesanan & Jumlah").fill("3 Cup Montong Promo");
    await page.getByRole("button", { name: /Simpan Perubahan/i }).click();
    await page.getByText(/Simpan Perubahan Order\?/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Ya, Simpan Order/i }).click();
    await page.getByText("3 Cup Montong Promo", { exact: true }).waitFor({ state: "visible" });

    await page.getByRole("button", { name: new RegExp(`Hapus Order #${createdOrder.id}`) }).click();
    await page.getByText(/Hapus Data Order\?/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Ya, Hapus Order/i }).click();
    await page.getByText("Belum ada pesanan tercatat untuk customer ini.").waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Tutup modal" }).click();

    // 5. Verify CRM Konfigurasi + rapid Visual/Raw toggling on CRM & Follow-Up Layers never duplicates Layer #1
    await page.getByRole("button", { name: /^CRM$/i }).click();
    await page.getByRole("button", { name: /^Konfigurasi$/i }).click();
    await page.getByText(/Instruksi .*AI Khusus CRM/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Layer & Pesan$/i }).click();
    for (let i = 0; i < 4; i++) {
      await page.getByRole("button", { name: /Mode Teks Mentah|Mode Visual/ }).click();
    }
    assert.equal(await page.locator("text=/^Layer #1 — Hari ke-/").count(), 1, "CRM Layer #1 must never duplicate after rapid toggles");
    await page.getByRole("button", { name: /Mode Teks Mentah/ }).click();
    assert.equal(await page.locator("text=/^Layer #1 — Hari ke-/").count(), 0, "CRM visual cards must unmount cleanly in Raw Mode");
    await page.getByRole("button", { name: /Salin Teks/ }).click();
    await page.getByText("Teks mentah CRM disalin").waitFor({ state: "visible" });

    // 5b. Verify multi-rule CRM Katalog Khusus (layer minimal, tanpa label, jadwal, & instruksi AI)
    await page.getByRole("button", { name: /Katalog Khusus CRM/i }).click();
    await page.getByRole("button", { name: /Tambah Aturan Katalog/i }).click();
    await page.locator('input[placeholder*="Winback Tanpa Label"]').fill("Katalog Tanpa Label L3+");
    await page.locator('textarea[placeholder*="Layer #3+ tanpa label"]').fill("Fokus member lama non-label.");
    await page.getByRole("button", { name: /Simpan .*Katalog CRM/i }).click();
    await page.getByText(/Katalog Khusus CRM disimpan/i).waitFor({ state: "visible" });

    await page.getByRole("button", { name: /^Follow-Up$/i }).click();
    await page.getByRole("button", { name: /^Layer & Pesan$/i }).click();
    for (let i = 0; i < 4; i++) {
      await page.getByRole("button", { name: /Mode Teks Mentah|Mode Visual/ }).click();
    }
    assert.equal(await page.locator("text=/^Layer #1 \\(dikirim setelah/").count(), 1, "Follow-Up Layer #1 must never duplicate after rapid toggles");
    await page.getByRole("button", { name: /Mode Teks Mentah/ }).click();
    assert.equal(await page.locator("text=/^Layer #1 \\(dikirim setelah/").count(), 0, "Follow-Up visual cards must unmount cleanly in Raw Mode");
    await page.getByRole("button", { name: /Salin Teks/ }).click();
    await page.getByText("Teks mentah Follow-Up disalin").waitFor({ state: "visible" });

    // 6. Verify Log Aktivitas <Input className="pl-8"> preserves icon left-padding on desktop (>= 30px)
    await page.getByRole("button", { name: /Log Aktivitas/i }).click();
    const logSearch = page.getByPlaceholder("Cari aktivitas, nomor HP, label, atau detail...");
    await logSearch.waitFor({ state: "visible" });
    const logPadLeft = await logSearch.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingLeft));
    assert.ok(logPadLeft >= 30, `Expected <Input className="pl-8"> paddingLeft >= 30px on desktop, got ${logPadLeft}px`);

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
    assert.deepEqual(server500s, [], `Unexpected 5xx responses: ${server500s.join("; ")}`);
    await context.close();
  });

  it("renders Mobile Native App shell (BottomNav, Filter Sheet, Full-Screen Chat Header & + Composer) without overflow on 390x844", async () => {
    const { leadRepo, messageRepo } = await import("../../server/dist/database/repositories.js");
    const mobileLead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628555000999@s.whatsapp.net",
      phone: "628555000999",
      pushName: "Maya Mobile",
    });
    messageRepo.create({
      accountId: 1,
      leadId: mobileLead.id,
      waMessageId: "e2e-mob-1",
      senderType: "customer",
      content: "Halo min, cek paket mobile",
    });

    const crmStatusRes = await fetch(`${baseUrl}/api/leads/${mobileLead.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "CRM_NEED_HUMAN" }),
    });
    assert.equal(crmStatusRes.status, 200);

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();

    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}/#inbox`, { waitUntil: "networkidle" });
    const bottomNav = page.getByRole("navigation", { name: "Navigasi bawah mobile" });
    await bottomNav.waitFor({ state: "visible" });
    const masukNavText = await bottomNav.getByRole("button", { name: /Masuk/i }).innerText();
    const crmNavText = await bottomNav.getByRole("button", { name: /CRM/i }).innerText();
    assert.ok(/\b1\b/.test(masukNavText), `Expected CRM Butuh Admin badge on Masuk tab, got: ${masukNavText}`);
    assert.equal(crmNavText.trim(), "CRM", `CRM tab must not show unread/admin alert badge, got: ${crmNavText}`);

    // 1. Mobile Filter button shows CRM alert badge (1), opens Filter Bottom Sheet showing badge on CRM option, & closes cleanly
    const filterBtn = page.getByRole("button", { name: /^Filter\b/i });
    const filterBtnText = await filterBtn.innerText();
    assert.ok(/\b1\b/.test(filterBtnText), `Expected CRM badge on mobile Filter button, got: ${filterBtnText}`);
    await filterBtn.click();
    await page.getByText("Filter Chat", { exact: true }).waitFor({ state: "visible" });
    const filterSheet = page.getByRole("dialog", { name: "Filter Chat" });
    const crmFilterChipText = await filterSheet.getByRole("button", { name: /^CRM(?:\s+\d+)?$/i }).innerText();
    assert.ok(/\b1\b/.test(crmFilterChipText), `Expected CRM badge inside mobile Filter sheet, got: ${crmFilterChipText}`);
    await page.getByRole("button", { name: "Tutup filter" }).click();

    // 2. Tap seeded lead to enter native full-screen mobile chat view (hides BottomNav)
    await page.getByText("Maya Mobile").first().click();
    await page.getByRole("button", { name: "Kembali ke daftar chat" }).waitFor({ state: "visible" });
    await bottomNav.waitFor({ state: "hidden" });

    // 3. Open + composer quick tools & verify no horizontal overflow, then close + tray
    await page.getByRole("button", { name: "Menu lampiran dan alat cepat" }).click();
    await page.getByText("Saran AI", { exact: true }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Menu lampiran dan alat cepat" }).click();

    // 3b. Open Mobile Chat Actions Sheet & verify Jeda AI control inside sheet
    await page.getByRole("button", { name: "Kontrol AI, status, dan opsi chat" }).click();
    await page.getByText("Kontrol Otomatisasi", { exact: true }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Tutup opsi chat" }).click();

    // 3c. Open in-bubble Mobile Message Action Bottom Sheet & verify it sits completely inside viewport
    await page.getByRole("button", { name: "Opsi pesan" }).first().click();
    const copyMsgBtn = page.getByRole("button", { name: "Salin Teks Pesan" });
    await copyMsgBtn.waitFor({ state: "visible" });
    const box = await copyMsgBtn.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390, "Message action bottom sheet must not clip off viewport");
    await copyMsgBtn.click();

    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2
    );
    assert.equal(mobileOverflow, false, "Mobile chat view must not overflow horizontally");

    // 4. Tap back arrow to return to Inbox list & restore BottomNav
    await page.getByRole("button", { name: "Kembali ke daftar chat" }).click();
    await bottomNav.waitFor({ state: "visible" });

    // 5. Switch to Ringkasan (Dashboard Utama) on 390x844 & check mobile bento KPI, date pills, and custom date overflow
    await bottomNav.getByRole("button", { name: /^Ringkasan$/i }).click();
    await page.getByText("Chat Masuk Terbaru", { exact: true }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "7 Hari", exact: true }).click();
    await page.getByRole("button", { name: "Custom", exact: true }).click();
    await page.getByLabel("Tanggal mulai").waitFor({ state: "visible" });
    const overviewOverflow = await page.evaluate(() => {
      const docOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      const mainEl = document.querySelector("main");
      const mainOverflow = mainEl ? mainEl.scrollWidth > mainEl.clientWidth + 1 : false;
      const clippedCard = Array.from(document.querySelectorAll("main > div *")).some((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.right > window.innerWidth + 1;
      });
      return { docOverflow, mainOverflow, clippedCard };
    });
    assert.deepEqual(
      overviewOverflow,
      { docOverflow: false, mainOverflow: false, clippedCard: false },
      `Mobile Overview dashboard must not overflow or clip horizontally: ${JSON.stringify(overviewOverflow)}`
    );

    // 6. Switch to Pelanggan (Data Pelanggan) on 390x844 & check mobile cards, Filter Sheet, floating bulk bar, & 0 horizontal overflow
    await bottomNav.getByRole("button", { name: /^Pelanggan$/i }).click();
    await page.getByText(/Data Pelanggan \(/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Filter\b/i }).click();
    await page.getByRole("dialog", { name: "Filter Pelanggan" }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Tutup filter pelanggan" }).click();
    await page.getByRole("button", { name: /^Pilih Semua$/i }).click();
    await page.getByText(/pelanggan dipilih/i).waitFor({ state: "visible" });
    await page.getByRole("button", { name: /^Batal$/i }).click();
    const pelangganOverflow = await page.evaluate(() => {
      const docOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      const mainEl = document.querySelector("main");
      const mainOverflow = mainEl ? mainEl.scrollWidth > mainEl.clientWidth + 1 : false;
      const clippedNode = Array.from(document.querySelectorAll("main > div *")).some((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.right > window.innerWidth + 1;
      });
      return { docOverflow, mainOverflow, clippedNode };
    });
    assert.deepEqual(
      pelangganOverflow,
      { docOverflow: false, mainOverflow: false, clippedNode: false },
      `Mobile Data Pelanggan must not overflow horizontally: ${JSON.stringify(pelangganOverflow)}`
    );

    // 7. Switch to Follow-Up on 390x844 & verify Dashboard bento, Antrean cards/sheet/bulk bar, Layer & Config with 0 overflow
    await bottomNav.getByRole("button", { name: /^Follow-Up$/i }).click();
    await page.getByText(/Sebaran Status Antrean/i).waitFor({ state: "visible" });
    const assertNoMainOverflow = async (label) => {
      const res = await page.evaluate(() => {
        const docOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
        const mainEl = document.querySelector("main");
        const mainOverflow = mainEl ? mainEl.scrollWidth > mainEl.clientWidth + 1 : false;
        const clippedNode = Array.from(document.querySelectorAll("main > div *")).some((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.right > window.innerWidth + 1;
        });
        return { docOverflow, mainOverflow, clippedNode };
      });
      assert.deepEqual(res, { docOverflow: false, mainOverflow: false, clippedNode: false }, `${label}: ${JSON.stringify(res)}`);
    };
    await assertNoMainOverflow("Follow-Up Dashboard");
    await page.getByRole("button", { name: /^Antrean$/i }).click();
    await page.getByRole("button", { name: /^Filter\b/i }).click();
    await page.getByRole("dialog", { name: "Filter Antrean Follow-Up" }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Tutup filter antrean" }).click();
    await assertNoMainOverflow("Follow-Up Antrean");
    await page.getByRole("button", { name: /^Layer\b/i }).click();
    await page.getByRole("button", { name: /Tambah Layer/i }).waitFor({ state: "visible" });
    await assertNoMainOverflow("Follow-Up Layers");
    await page.getByRole("button", { name: /^Konfigurasi$/i }).click();
    await page.getByText(/Konfigurasi Auto Follow-Up/i).waitFor({ state: "visible" });
    await assertNoMainOverflow("Follow-Up Config");

    // 8. Switch to CRM on 390x844 & verify Ringkasan, Kontak (+ Filter Sheet), Layer, Aturan, Katalog with 0 overflow
    await bottomNav.getByRole("button", { name: /^CRM$/i }).click();
    await page.getByText(/Metrik & Performa CRM/i).waitFor({ state: "visible" });
    await assertNoMainOverflow("CRM Ringkasan");
    await page.getByRole("button", { name: /^Kontak$/i }).click();
    await page.getByRole("button", { name: /^Filter\b/i }).click();
    await page.getByRole("dialog", { name: "Filter Kontak CRM" }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Tutup filter CRM" }).click();
    await assertNoMainOverflow("CRM Kontak");
    await page.getByRole("button", { name: /^Layer$/i }).click();
    await page.getByText(/Layer & Pesan CRM/i).waitFor({ state: "visible" });
    await assertNoMainOverflow("CRM Layer");
    await page.getByRole("button", { name: /^Aturan$/i }).click();
    await page.getByText(/Konfigurasi CRM Repeat Order/i).waitFor({ state: "visible" });
    await assertNoMainOverflow("CRM Aturan");
    await page.getByRole("button", { name: /^Katalog/i }).click();
    await page.getByText(/Nama Aturan Katalog CRM/i).waitFor({ state: "visible" });
    await assertNoMainOverflow("CRM Katalog");

    // 9. Open Menu drawer -> check Knowledge AI, Pengaturan, Log Aktivitas on 390x844 with 0 overflow
    await bottomNav.getByRole("button", { name: /^Menu$/i }).click();
    await page.getByRole("button", { name: /Produk & Aturan/i }).click();
    await page.getByRole("heading", { name: "Daftar Produk" }).waitFor({ state: "visible" });
    await assertNoMainOverflow("Knowledge AI");
    await page.locator("button:visible").filter({ hasText: /^Instruksi AI$/i }).click();
    await page.getByText(/Instruksi AI Khusus \(/i).waitFor({ state: "visible" });
    await assertNoMainOverflow("Knowledge Instruksi AI");

    await bottomNav.getByRole("button", { name: /^Menu$/i }).click();
    await page.getByRole("button", { name: /Pengaturan/i }).click();
    await page.getByText(/Konfigurasi AI \(DeepSeek/i).waitFor({ state: "visible" });
    await assertNoMainOverflow("Pengaturan AI");
    await page.locator("button:visible").filter({ hasText: /^Perilaku Bot$/i }).click();
    await page.getByText(/Perilaku Bot WhatsApp/i).waitFor({ state: "visible" });
    await page.getByText(/Jeda Istirahat Per Gelombang/i).waitFor({ state: "visible" });
    await assertNoMainOverflow("Pengaturan Perilaku Bot");

    await bottomNav.getByRole("button", { name: /^Menu$/i }).click();
    await page.getByRole("button", { name: /Log Aktivitas/i }).click();
    await page.getByRole("heading", { name: /Log Aktivitas Nomor WA/i }).waitFor({ state: "visible" });
    await assertNoMainOverflow("Log Aktivitas");

    // 10. Mobile Device Back Navigation: closes drawers/sheets -> exits chat room -> unwinds visited tabs -> stops at root tab & triggers in-app refresh
    await bottomNav.getByRole("button", { name: /^Menu$/i }).click();
    await page.getByRole("button", { name: /Produk & Aturan/i }).waitFor({ state: "visible" });
    await page.goBack();
    await page.getByRole("heading", { name: /Log Aktivitas Nomor WA/i }).waitFor({ state: "visible" });

    // Unwind visited tabs (logs -> settings -> knowledge -> crm -> followup -> leads -> overview -> inbox)
    const expectedUnwindOrder = [
      { hash: "#settings", assertVisible: () => page.getByText(/Perilaku Bot WhatsApp/i).waitFor({ state: "visible" }) },
      { hash: "#knowledge", assertVisible: () => page.getByText(/Instruksi AI Khusus \(/i).waitFor({ state: "visible" }) },
      { hash: "#crm", assertVisible: () => page.getByText(/Nama Aturan Katalog CRM/i).waitFor({ state: "visible" }) },
      { hash: "#followup", assertVisible: () => page.getByText(/Konfigurasi Auto Follow-Up/i).waitFor({ state: "visible" }) },
      { hash: "#leads", assertVisible: () => page.getByText(/Data Pelanggan \(/i).waitFor({ state: "visible" }) },
      { hash: "#overview", assertVisible: () => page.getByText("Chat Masuk Terbaru", { exact: true }).waitFor({ state: "visible" }) },
      { hash: "#inbox", assertVisible: () => page.getByRole("button", { name: /^Filter\b/i }).waitFor({ state: "visible" }) },
    ];
    for (const step of expectedUnwindOrder) {
      await page.goBack();
      await step.assertVisible();
      assert.ok(page.url().endsWith(step.hash), `Expected URL to unwind to ${step.hash}, got ${page.url()}`);
    }

    // Re-enter chat room & open sheet -> Device Back closes sheet, then exits chat room to Inbox list
    await page.locator(":visible").filter({ hasText: "Maya Mobile" }).last().click();
    await page.getByRole("button", { name: "Kontrol AI, status, dan opsi chat" }).click();
    await page.getByText("Kontrol Otomatisasi", { exact: true }).waitFor({ state: "visible" });
    await page.goBack();
    await page.getByText("Kontrol Otomatisasi", { exact: true }).waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Kembali ke daftar chat" }).waitFor({ state: "visible" });
    await page.goBack();
    await bottomNav.waitFor({ state: "visible" });

    // Mentok di Kotak Masuk -> Device Back triggers refresh instead of exiting Chrome
    const leadsRefreshPromise = page.waitForResponse(
      (res) => res.url().includes("/api/leads") && res.status() === 200
    );
    await page.goBack();
    await leadsRefreshPromise;
    await page.getByText("Memperbarui Kotak Masuk...").waitFor({ state: "visible" });
    assert.ok(page.url().endsWith("#inbox"), `Back at root must stay on #inbox, got ${page.url()}`);
    await page.goBack();
    assert.ok(page.url().endsWith("#inbox"), `Repeated back at root must not exit app, got ${page.url()}`);

    assert.ok(page.url().endsWith("#inbox"), `Repeated back at root must not exit app, got ${page.url()}`);

    // 11. Scroll down Inbox chat list to reveal & click "Muat chat lebih lama (+200)" for >400 leads
    const inboxDesktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const dPage = await inboxDesktop.newPage();
    dPage.on("pageerror", (err) => pageErrors.push(err.message));
    await dPage.goto(`${baseUrl}/#inbox`, { waitUntil: "networkidle" });
    await dPage.getByRole("button", { name: /Acak Tips/i }).waitFor({ state: "visible", timeout: 5000 });
    const chatListContainer = dPage.locator("div.flex-1.divide-y.divide-border.overflow-y-auto").first();
    for (let step = 0; step < 16; step++) {
      await chatListContainer.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      if (await dPage.getByRole("button", { name: /Muat chat lebih lama/i }).isVisible().catch(() => false)) {
        break;
      }
      await dPage.waitForTimeout(100);
    }
    await dPage.getByText(/Menampilkan 400 dari 4\d{2} chat • Terlama:/i).waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByText("1 Desember 2026", { exact: true }).waitFor({ state: "visible", timeout: 5000 });
    const loadMoreBtn = dPage.getByRole("button", { name: /Muat chat lebih lama \(\+200\)/i });
    await loadMoreBtn.waitFor({ state: "visible", timeout: 5000 });
    await loadMoreBtn.click();
    await dPage.getByText("Arsip Pagination 001").waitFor({ state: "visible", timeout: 5000 });

    // Test right-click Pin Tab ("CRM" and "Grup") under Order Akuisisi / Order CRM + persistence across reload
    const mainArea = dPage.locator("main");
    await mainArea.getByRole("button", { name: /^Lainnya/i }).click();
    await mainArea.getByRole("button", { name: /^CRM(?:\s+\d+)?$/i }).last().click({ button: "right" });
    await dPage.getByRole("button", { name: /Pin Tab .*CRM/i }).click();
    await mainArea.getByRole("button", { name: /^Grup(?:\s+\d+)?$/i }).last().click({ button: "right" });
    await dPage.getByRole("button", { name: /Pin Tab .*Grup/i }).click();
    await mainArea.getByRole("button", { name: /^Semua$/i }).click();
    await dPage.reload({ waitUntil: "networkidle" });
    await dPage.getByRole("button", { name: /Acak Tips/i }).waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByRole("button", { name: /Acak Tips/i }).click();
    await mainArea.locator('button[title*="Tab di-pin"]').filter({ hasText: /^CRM/i }).waitFor({ state: "visible", timeout: 5000 });
    const pinnedGrupBtn = mainArea.locator('button[title*="Tab di-pin"]').filter({ hasText: /^Grup/i });
    await pinnedGrupBtn.waitFor({ state: "visible", timeout: 5000 });

    // Click pinned Grup directly without opening "Lainnya", open GRUP RAMAI TEST (160 msgs), load older 150 messages
    await pinnedGrupBtn.click();
    await dPage.getByText("GRUP RAMAI TEST").first().click();
    const loadOlderMsgBtn = dPage.getByRole("button", { name: /Muat pesan lebih lama \(\+150\)/i });
    await loadOlderMsgBtn.waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByText(/Menampilkan 150 dari 160 pesan • Terlama:/i).waitFor({ state: "visible", timeout: 5000 });
    await loadOlderMsgBtn.click();
    await dPage.getByText("Order Kurir #1", { exact: true }).waitFor({ state: "visible", timeout: 5000 });

    // Right-click pinned Grup to unpin
    await pinnedGrupBtn.click({ button: "right" });
    await dPage.getByRole("button", { name: /Lepas Pin .*Grup/i }).click();

    // Verify Broadcasting page is unlocked in production build and renders multi-filter + schedule controls cleanly
    await dPage.getByRole("button", { name: /^Broadcasting$/i }).click();
    await dPage.getByText("Pengaturan Kampanye").waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByText("Minimal CRM Layer ke-N").waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByText("Jadwal Mulai Pengiriman").waitFor({ state: "visible", timeout: 5000 });
    // Verify Broadcasting page defaults to scheduled night mode outside CRM/Follow-Up hours and stays customizable
    await dPage.getByText(/Tambah Jadwal Broadcast/i).waitFor({ state: "visible", timeout: 5000 });
    const dtPickerBtn = dPage.getByRole("button", { name: /Tanggal dan Jam Mulai/i });
    await dtPickerBtn.waitFor({ state: "visible", timeout: 5000 });
    const dtInitialText = await dtPickerBtn.innerText();
    assert.match(dtInitialText, /\d{2}:\d{2}/);
    assert.equal(/\b(AM|PM)\b/i.test(dtInitialText), false);
    await dPage.getByRole("button", { name: /^Kirim Sekarang$/i }).click();
    await dPage.getByText(/Mulai Broadcast ke/i).waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByRole("button", { name: /^Jadwalkan Mulai$/i }).click();
    // Verify Broadcast Promo Catalog sub-tab only keeps Profile Name + AI Guideline + Products (no duplicate audience/validity controls)
    await dPage.getByRole("button", { name: /Kelola Profil Promo/i }).click();
    await dPage.getByText("Katalog Produk & Harga Khusus Promo Broadcast").waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await dPage.getByText("Batas Waktu Promo Default (Per Customer)").count(), 0);
    assert.equal(await dPage.getByText("Syarat Label Pelanggan (Penjaga AI)").count(), 0);
    await dPage.getByRole("button", { name: /Tambah Produk Promo Broadcast/i }).click();
    const promoNameInput = dPage.locator('input[placeholder="Nama produk..."]').first();
    await promoNameInput.click();
    await dPage.keyboard.press("ControlOrMeta+A");
    await dPage.keyboard.type("Montong Promo 99");
    assert.equal(await promoNameInput.inputValue(), "Montong Promo 99");
    await dPage.locator('textarea[placeholder*="Tekankan promo hanya berlaku"]').fill("Maksimal 2 paket per pelanggan");
    await dPage
      .locator('textarea[placeholder*="promo spesial s/d"]')
      .fill("Halo Kak {nama}, promo Montong 99 berlaku s/d {promo_sampai}!");
    await dPage.getByRole("button", { name: /Simpan .*Katalog Promo/i }).click();
    await dPage.getByText(/Katalog Khusus Promo Broadcast disimpan/i).waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByRole("button", { name: /^Buat Broadcast$/i }).click();
    await dPage.getByText(/Katalog Promo & Instruksi AI Campaign Ini/i).waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await dPage.getByText("Dalam Pengembangan").count(), 0);
    // Select the saved Promo Profile -> standalone Isi Pesan / Caption composer must hide & preview shows profile caption
    await dPage.getByRole("button", { name: "Profil Katalog Promo", exact: true }).click();
    await dPage.getByRole("button", { name: /Katalog Promo Broadcast #1/i }).click();
    assert.equal(await dPage.getByText("Isi Pesan / Caption Broadcast", { exact: true }).count(), 0);
    await dPage.getByText(/Caption & Gambar Mengikuti Profil/i).waitFor({ state: "visible", timeout: 5000 });
    const promoSummaryText = await dPage
      .getByText(/Caption & Gambar Mengikuti Profil/i)
      .locator("..")
      .locator("..")
      .innerText();
    assert.match(promoSummaryText, /promo Montong 99 berlaku s\/d/i, `Unexpected promo summary: ${promoSummaryText}`);
    // Verify Save Setingan preset creation, selection, and deletion
    await dPage.getByRole("button", { name: /Save Setingan/i }).click();
    const presetInput = dPage.locator('input[placeholder*="Nama preset setingan"]');
    await presetInput.waitFor({ state: "visible", timeout: 5000 });
    await presetInput.fill("Preset QA Malam");
    await dPage.getByRole("button", { name: /^Simpan Baru$/i }).click();
    await dPage.getByText(/Preset Setingan Disimpan/i).waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByRole("button", { name: /Pilih Preset Setingan Broadcast/i }).waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByRole("button", { name: /Pilih Preset Setingan Broadcast/i }).click();
    await dPage.getByRole("button", { name: "Preset QA Malam", exact: true }).click();
    await dPage.getByText(/Preset "Preset QA Malam" dimuat/i).waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByTitle(/Hapus preset terpilih/i).click();
    await dPage.getByText(/Preset "Preset QA Malam" dihapus/i).waitFor({ state: "visible", timeout: 5000 });
    // Verify 24-hour DateTime24Picker replaces native datetime-local (zero AM/PM, 1-click Besok + 18:00)
    assert.equal(await dPage.locator('input[type="datetime-local"]').count(), 0);
    await dPage.getByRole("button", { name: /Tanggal dan Jam Mulai/i }).click();
    await dPage.getByRole("button", { name: "Besok", exact: true }).click();
    await dPage.getByRole("button", { name: "18:00", exact: true }).click();
    await dPage.getByRole("button", { name: "Selesai", exact: true }).click();
    const pickedSchedText = await dPage
      .getByRole("button", { name: /Tanggal dan Jam Mulai/i })
      .innerText();
    assert.match(pickedSchedText, /18:00/);
    assert.equal(/\b(AM|PM)\b/i.test(pickedSchedText), false);
    // Verify lightweight TopBar Queue Monitor modal opens with smooth interactive radar loading then transitions to loaded state
    await dPage.route("**/api/queue/status*", async (route) => {
      await new Promise((r) => setTimeout(r, 250));
      await route.continue();
    });
    await dPage.getByRole("button", { name: /Monitor Antrean Global/i }).click();
    await dPage.getByText(/Menghubungkan ke antrean real-time/i).waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByText("Sedang Diproses", { exact: true }).waitFor({ state: "visible", timeout: 5000 });
    await dPage.unroute("**/api/queue/status*");
    await dPage.getByRole("button", { name: /Tutup monitor antrean/i }).click();

    // Verify Produk & Aturan (Knowledge) interactive ImageZoomModal (zoom in/out, reset, close)
    await dPage.locator("aside").getByRole("button", { name: "Produk & Aturan", exact: true }).click();
    await dPage.getByRole("button", { name: /Tambah Produk/i }).first().waitFor({ state: "visible", timeout: 5000 });
    const png1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX0AAAAASUVORK5CYII=",
      "base64"
    );
    const firstImgInput = dPage.locator('input[type="file"][accept="image/*"]').first();
    await firstImgInput.setInputFiles({
      name: "qa-zoom-test.png",
      mimeType: "image/png",
      buffer: png1x1,
    });
    const zoomTrigger = dPage.getByRole("button", { name: /Perbesar gambar/i }).first();
    await zoomTrigger.waitFor({ state: "visible", timeout: 5000 });
    await zoomTrigger.click();
    const zoomDialog = dPage.getByRole("dialog");
    await zoomDialog.waitFor({ state: "visible", timeout: 5000 });
    await zoomDialog.getByText("100%", { exact: true }).waitFor({ state: "visible", timeout: 5000 });
    await zoomDialog.getByRole("button", { name: /Perbesar gambar/i }).click();
    await zoomDialog.getByText("140%", { exact: true }).waitFor({ state: "visible", timeout: 5000 });
    await zoomDialog.getByRole("button", { name: /Reset ukuran gambar/i }).click();
    await zoomDialog.getByText("100%", { exact: true }).waitFor({ state: "visible", timeout: 5000 });
    await zoomDialog.getByRole("button", { name: /Tutup preview gambar/i }).click();
    assert.equal(await dPage.getByRole("dialog").count(), 0);

    // Verify dedicated interactive System Update Screen ignores stale leftover done snapshot, redirects Settings -> #updating -> Tips -> done -> #overview
    await dPage.locator("aside").getByRole("button", { name: /^Pengaturan$/i }).click();
    await dPage.waitForFunction(() => window.location.hash === "#settings");
    let mockUpdateStep = "stale_done";
    await dPage.route("**/api/system/update-progress*", async (route) => {
      if (mockUpdateStep === "stale_done") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "upd-old",
            active: false,
            phase: "done",
            step: 4,
            progress: 100,
            label: "Selesai lama",
            startedAt: Date.now() - 180_000,
            updatedAt: Date.now() - 120_000,
            finishedAt: Date.now() - 120_000,
          }),
        });
        return;
      }
      if (mockUpdateStep === "active") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            active: true,
            trigger: "manual",
            phase: "building",
            step: 3,
            progress: 64,
            label: "Membangun ulang aplikasi (Vite & TSC)...",
            fromCommit: "abc1111",
            targetCommit: "def2222",
            startedAt: Date.now() - 4000,
            updatedAt: Date.now(),
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          active: false,
          phase: "done",
          step: 4,
          progress: 100,
          label: "Pembaruan selesai!",
          targetCommit: "def2222",
          startedAt: Date.now() - 8000,
          updatedAt: Date.now(),
          finishedAt: Date.now(),
        }),
      });
    });
    await dPage.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent("minai:start-system-update", {
          detail: {
            fromCommit: "abc1111",
            targetCommit: "def2222",
            pendingCommits: ["def2222 Fitur uji interaktif update"],
            startedAt: Date.now(),
          },
        })
      );
    });
    await dPage.getByText("Memperbarui Aplikasi MinAI").waitFor({ state: "visible", timeout: 5000 });
    await dPage.waitForTimeout(350);
    await dPage.waitForFunction(() => window.location.hash === "#updating");
    mockUpdateStep = "active";
    await dPage.getByText(/Membangun ulang aplikasi/i).waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByRole("button", { name: /Tips & Fitur/i }).click();
    await dPage.getByRole("button", { name: "Tip berikutnya" }).click();
    await dPage.getByText("2/6").waitFor({ state: "visible", timeout: 3000 });
    mockUpdateStep = "done";
    await dPage.waitForFunction(() => window.location.hash === "#overview", null, { timeout: 10000 });
    await dPage.unroute("**/api/system/update-progress*");
    await dPage.getByText(/Aplikasi MinAI berhasil diperbarui/i).waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByRole("button", { name: /^Broadcasting$/i }).click();
    // Verify NumericInput fields can be cleared to "" / "0" without snapping back
    const maxBatchInput = dPage.locator('input[inputmode="numeric"]').first();
    await maxBatchInput.fill("");
    assert.equal(await maxBatchInput.inputValue(), "");
    await maxBatchInput.fill("0");
    assert.equal(await maxBatchInput.inputValue(), "0");
    await maxBatchInput.fill("15");
    assert.equal(await maxBatchInput.inputValue(), "15");

    // Verify Broadcast Promo Profile caption + image upload persist across Simpan & full page reload (BUG-098)
    await dPage.getByRole("button", { name: /^Katalog Promo$/i }).click();
    const promoCaptionBox = dPage.getByTestId("promo-broadcast-caption");
    await promoCaptionBox.waitFor({ state: "visible", timeout: 5000 });
    const expectedPromoCaption = "Halo Kak {nama}, promo Tahun Baru berlaku s/d {promo_sampai}!";
    await promoCaptionBox.fill(expectedPromoCaption);
    const tinyPngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    await dPage.getByTestId("promo-broadcast-media-input").setInputFiles({
      name: "promo-smoke-banner.png",
      mimeType: "image/png",
      buffer: Buffer.from(tinyPngBase64, "base64"),
    });
    await dPage.getByText("promo-smoke-banner.png").waitFor({ state: "visible", timeout: 5000 });
    await dPage.getByRole("button", { name: /Simpan Profil & Katalog Promo/i }).click();
    await dPage.getByText(/Katalog Khusus Promo Broadcast disimpan/i).waitFor({ state: "visible", timeout: 5000 });
    await dPage.reload({ waitUntil: "domcontentloaded" });
    await dPage.getByRole("button", { name: /^Broadcasting$/i }).click();
    await dPage.getByRole("button", { name: /^Katalog Promo$/i }).click();
    const reloadedCaption = await dPage.getByTestId("promo-broadcast-caption").inputValue();
    assert.equal(reloadedCaption, expectedPromoCaption, "Promo broadcast caption must survive page reload");
    await dPage.getByText("promo-smoke-banner.png").waitFor({ state: "visible", timeout: 5000 });
    const reloadedPromoImg = dPage.locator('img[alt="promo-smoke-banner.png"]');
    await reloadedPromoImg.waitFor({ state: "visible", timeout: 5000 });
    const reloadedPromoSrc = await reloadedPromoImg.getAttribute("src");
    assert.ok(reloadedPromoSrc && reloadedPromoSrc.startsWith("/api/media/"), `Expected /api/media/ URL after reload, got ${reloadedPromoSrc}`);
    await dPage.getByRole("button", { name: /^Buat Broadcast$/i }).click();
    await dPage.getByRole("button", { name: "Profil Katalog Promo" }).click();
    const promoProfileOpt = dPage
      .locator("div.animate-popover-up")
      .getByRole("button", { name: /Katalog Promo Broadcast #1/i });
    await promoProfileOpt.waitFor({ state: "visible", timeout: 5000 });
    await promoProfileOpt.click();
    await dPage.getByText(/promo Tahun Baru berlaku s\/d/i).first().waitFor({ state: "visible", timeout: 5000 });
    await dPage.locator('img[alt="promo-smoke-banner.png"]').first().waitFor({ state: "visible", timeout: 5000 });

    // Verify new Broadcast smart filters (Pernah Balas • Belum Beli, Tertarik Beli • Belum Closing, Kecuali Diluar Jabodetabek) send expected payload
    const filterPayloads = [];
    const onPreviewReq = (req) => {
      if (req.url().includes("/api/broadcast/preview-targets") && req.method() === "POST") {
        try {
          filterPayloads.push(JSON.parse(req.postData() || "{}"));
        } catch {
          // ignore
        }
      }
    };
    dPage.on("request", onPreviewReq);
    await dPage.getByRole("button", { name: /^Pernah Balas Chat • Belum Beli$/i }).click();
    await dPage.getByRole("button", { name: /^Tertarik Beli • Belum Closing$/i }).click();
    await dPage.getByRole("button", { name: /^Kecuali Diluar Jabodetabek$/i }).click();
    await dPage.waitForTimeout(450);
    dPage.off("request", onPreviewReq);
    const lastPayload = filterPayloads[filterPayloads.length - 1];
    assert.ok(lastPayload, "Expected /api/broadcast/preview-targets request after toggling filters");
    assert.equal(lastPayload.replyFilter, "replied_never_ordered");
    assert.equal(lastPayload.interestFilter, "interested_not_closed");
    assert.equal(lastPayload.excludeOutsideJabodetabek, true);

    // Verify Follow-Up -> Antrean auto-resets legacy "5000" (Semua) to paginated default 25, shows top pagination bar, & throttles socket bursts
    let followupMetricsRequests = 0;
    dPage.on("request", (req) => {
      if (req.url().includes("/api/followup/metrics")) followupMetricsRequests += 1;
    });
    await dPage.evaluate(() => localStorage.setItem("minai_followup_page_size", "5000"));
    await dPage.getByRole("button", { name: /^Follow-Up$/i }).click();
    await dPage.getByRole("button", { name: /^Antrean$/i }).click();
    await dPage.locator("table tbody tr").first().waitFor({ state: "visible", timeout: 5000 });
    // Single-tree check: mobile card header "Pilih Semua" button is not rendered on desktop
    assert.equal(await dPage.getByText(/Antrean Follow-Up \(/i).count(), 0);
    // Legacy 5000 must auto-reset to 25 (<= 25 rows rendered on Page 1, top pagination bar visible immediately)
    assert.equal(await dPage.evaluate(() => localStorage.getItem("minai_followup_page_size")), "25");
    assert.equal(await dPage.locator("table tbody tr").count(), 25);
    await dPage.getByText(/Halaman 1 dari/i).first().waitFor({ state: "visible", timeout: 3000 });
    // Switching page size to 50 renders 50 rows and "Berikutnya" advances cleanly to Halaman 2
    const pageSizeSelect = dPage.locator("button", { hasText: /^25$/ }).first();
    await pageSizeSelect.click();
    const size50Option = dPage.locator("div.animate-popover-up").getByRole("button", { name: "50", exact: true });
    await size50Option.waitFor({ state: "visible", timeout: 5000 });
    await size50Option.click();
    assert.equal(await dPage.locator("table tbody tr").count(), 50);
    await dPage.getByRole("button", { name: /Berikutnya/i }).first().click();
    await dPage.getByText(/Halaman 2 dari/i).first().waitFor({ state: "visible", timeout: 3000 });
    // Rapid socket burst must stay throttled and switching to another sidebar tab must respond immediately
    const reqBeforeBurst = followupMetricsRequests;
    for (let b = 0; b < 5; b++) {
      io.emit("followup:updated", { accountId: 1 });
      io.emit("lead:updated", { accountId: 1, lead: { id: seededLeadId, account_id: 1, jid: "628555000111@s.whatsapp.net", phone: "628555000111", status: "ASKING", is_paused: 0, followup_step: 0, last_message_at: "2026-12-31 00:00:00", created_at: "2026-12-01 00:00:00" } });
    }
    await dPage.waitForTimeout(1200);
    assert.ok(followupMetricsRequests - reqBeforeBurst <= 1, `Expected throttled <=1 metrics refetch during socket burst, got ${followupMetricsRequests - reqBeforeBurst}`);
    await dPage.locator("aside").getByRole("button", { name: /^Ringkasan$/i }).click();
    await dPage.getByText(/Saldo & Penggunaan AI/i).waitFor({ state: "visible", timeout: 3000 });
    await dPage.evaluate(() => localStorage.removeItem("minai_followup_page_size"));
    await inboxDesktop.close();

    // Verify Broadcast Mobile Native UI (4-tab segmented bar, floating dock, WA preview bottom sheet + Back nav, & 0 horizontal overflow on 390x844)
    await bottomNav.getByRole("button", { name: /^Menu$/i }).click();
    await page.getByRole("button", { name: /Broadcast/i }).first().click();
    await page.locator('[role="tablist"][aria-label="Navigasi Broadcast"]').waitFor({ state: "visible", timeout: 5000 });
    await page.getByTestId("mobile-broadcast-dock").waitFor({ state: "visible", timeout: 5000 });
    await page.getByTestId("mobile-broadcast-dock").getByRole("button", { name: /Preview/i }).click();
    await page.getByRole("button", { name: "Tutup pratinjau" }).waitFor({ state: "visible", timeout: 3000 });
    await page.goBack();
    await page.getByRole("button", { name: "Tutup pratinjau" }).waitFor({ state: "hidden", timeout: 3000 });
    for (const tabLabel of ["Promo", "Antrian", "Riwayat", "Buat"]) {
      await page.locator('[role="tablist"][aria-label="Navigasi Broadcast"]').getByRole("tab", { name: new RegExp(tabLabel, "i") }).click();
      await page.waitForTimeout(120);
      await assertNoMainOverflow(`Broadcast (${tabLabel})`);
    }

    assert.deepEqual(pageErrors, [], `Unexpected mobile page errors: ${pageErrors.join("; ")}`);
    await context.close();
  });
});
