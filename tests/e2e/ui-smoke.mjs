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

    const express = serverRequire("express");
    const { Server: SocketIOServer } = serverRequire("socket.io");
    const { createApiRouter } = await import("../../server/dist/api/routes.js");

    const app = express();
    server = http.createServer(app);
    const io = new SocketIOServer(server, { cors: { origin: "*" } });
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
    await page.waitForSelector("textarea");

    // 1. Verify no outer vertical/horizontal overflow on Kotak Masuk & both AI TopBar switches + AI Draft render
    await page.getByRole("button", { name: "Saran balasan AI" }).waitFor({ state: "visible" });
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

    // 5. Verify CRM Konfigurasi renders Instruksi AI Khusus CRM section cleanly
    await page.getByRole("button", { name: /^CRM$/i }).click();
    await page.getByRole("button", { name: /^Konfigurasi$/i }).click();
    await page.getByText(/Instruksi .*AI Khusus CRM/i).waitFor({ state: "visible" });

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
    assert.deepEqual(server500s, [], `Unexpected 5xx responses: ${server500s.join("; ")}`);
    await context.close();
  });
});
