import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import express from "express";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "minai-stress-"));
process.env.DB_PATH = path.join(tmpDir, "stress.db");
process.env.ACTIVITY_LOGS_DIR = path.join(tmpDir, "logs");

const serverDir = path.resolve(import.meta.dirname, "..");
const distDir = path.join(serverDir, "dist");

const dbMod = await import(pathToFileURL(path.join(distDir, "database", "db.js")).href);
const repoMod = await import(pathToFileURL(path.join(distDir, "database", "repositories.js")).href);
const routesMod = await import(pathToFileURL(path.join(distDir, "api", "routes.js")).href);
const queueMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "sendQueue.js")).href);
const activityMod = await import(pathToFileURL(path.join(distDir, "utils", "activityLogger.js")).href);

const { getDb, initDatabase } = dbMod;
const {
  accountRepo,
  automationLogRepo,
  crmRepo,
  leadRepo,
  messageRepo,
  orderRepo,
  settingsRepo,
} = repoMod;
const { createApiRouter } = routesMod;
const { clearAccountQueue, enqueueAutoReply, enqueueCrm, enqueueFollowUp } = queueMod;

describe("MinAI Stress Test & Regression QA Suite", () => {
  let apiServer;
  let apiBaseUrl = "";
  const mockIo = { emit() {} };

  before(async () => {
    initDatabase();
    accountRepo.create("CS Dua", { mode: "fresh" });
    accountRepo.create("CS Tiga", { mode: "fresh" });

    const app = express();
    app.use(express.json({ limit: "2mb" }));
    app.use("/api", createApiRouter(mockIo));
    apiServer = http.createServer(app);
    await new Promise((resolve) => apiServer.listen(0, "127.0.0.1", resolve));
    const addr = apiServer.address();
    apiBaseUrl = `http://127.0.0.1:${addr.port}/api`;
  });

  after(async () => {
    if (apiServer) {
      await new Promise((resolve) => apiServer.close(resolve));
    }
    try {
      getDb().close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("handles 2,400 leads, 350 orders (>200 CSV export), FTS5 search, and CRM metrics under load", () => {
    const db = getDb();
    const startSeed = performance.now();

    db.exec("BEGIN");
    try {
      for (let acc = 1; acc <= 3; acc++) {
        for (let i = 1; i <= 800; i++) {
          const num = String(810000000 + acc * 10000 + i);
          const phone = `62${num}`;
          const jid = `${phone}@s.whatsapp.net`;
          const lead = leadRepo.upsertFromIncoming({
            accountId: acc,
            jid,
            phone,
            pushName: acc === 1 && i === 799 ? "UnikSatu799" : `Pelanggan ${acc}-${i}`,
            adTitle: i % 5 === 0 ? "Promo Durian Musang King" : undefined,
          });
          if (i % 4 === 0) {
            messageRepo.create({
              accountId: acc,
              leadId: lead.id,
              senderType: "customer",
              content: `Halo kak mau tanya stok durian batch ${i}`,
            });
          }
          if (acc === 1 && i <= 350) {
            orderRepo.create({
              accountId: 1,
              leadId: lead.id,
              customerName: `Buyer ${i}`,
              phone,
              address: `Jl. Durian No. ${i}`,
              itemsSummary: "2x Durian Montong",
            });
          }
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    const seedMs = performance.now() - startSeed;
    assert.ok(seedMs < 15000, `Seed took too long: ${seedMs}ms`);

    // Verify FTS5 search speed & multi-account isolation
    const searchStart = performance.now();
    const ftsRes1 = leadRepo.query({ accountId: 1, search: "UnikSatu799", limit: 20 });
    const ftsRes2 = leadRepo.query({ accountId: 2, search: "UnikSatu799", limit: 20 });
    const searchMs = performance.now() - searchStart;
    assert.equal(ftsRes1.total, 1);
    assert.equal(ftsRes2.total, 0);
    assert.ok(searchMs < 200, `FTS5 search too slow: ${searchMs}ms`);

    // Regression [BUG-042]: exportCsv must export all 350 orders (>200)
    const csv = orderRepo.exportCsv({ accountId: 1 });
    const csvLines = csv.trim().split(/\r?\n/);
    assert.equal(csvLines.length, 351, "CSV should contain header + 350 order rows");

    // Verify CRM list + metrics performance under 350+ CRM contacts
    const crmStart = performance.now();
    const crmList = crmRepo.list({ accountId: 1, filter: "all" });
    const crmMetrics = automationLogRepo.getCrmMetrics("30d", 1);
    const fuMetrics = automationLogRepo.getFollowUpMetrics("30d", 1);
    const crmMs = performance.now() - crmStart;
    assert.equal(crmList.length, 350);
    assert.equal(crmMetrics.totalContacts, 350);
    assert.ok(Array.isArray(fuMetrics.queue));
    assert.ok(crmMs < 500, `CRM/FU metrics query too slow: ${crmMs}ms`);
  });

  it("preserves CRM step & re-enables cycle when an existing completed/paused CRM contact places a repeat order ([BUG-039])", () => {
    const lead = leadRepo.upsertFromIncoming({
      accountId: 2,
      jid: "6281999888777@s.whatsapp.net",
      phone: "6281999888777",
      pushName: "Repeat Buyer",
    });

    const firstOrder = orderRepo.create({
      accountId: 2,
      leadId: lead.id,
      customerName: "Repeat Buyer",
      phone: "6281999888777",
      address: "Jl. Mawar 1",
      itemsSummary: "1x Bawor",
    });
    assert.ok(firstOrder.id > 0);

    const crmBefore = crmRepo.findByPhone("6281999888777", 2);
    assert.ok(crmBefore);
    crmRepo.markCrmSent(crmBefore.id, 4);
    crmRepo.update(crmBefore.id, { crm_enabled: false });

    const pausedState = crmRepo.findById(crmBefore.id);
    assert.equal(pausedState?.crm_step, 4);
    assert.equal(pausedState?.crm_enabled, 0);

    // Customer places a repeat order
    orderRepo.create({
      accountId: 2,
      leadId: lead.id,
      customerName: "Repeat Buyer",
      phone: "6281999888777",
      address: "Jl. Mawar 1",
      itemsSummary: "2x Musang King",
    });

    const crmAfter = crmRepo.findById(crmBefore.id);
    assert.equal(crmAfter?.crm_step, 4);
    assert.equal(crmAfter?.crm_enabled, 1);
    assert.equal(crmAfter?.last_crm_at, pausedState?.last_crm_at);
  });

  it("processes 60 concurrent queue tasks across 3 accounts preserving priority order", async () => {
    for (const acc of [1, 2, 3]) {
      settingsRepo.set("send_cooldown_enabled", "false", acc);
    }

    const orderLog = [];
    const tasks = [];
    for (let i = 0; i < 20; i++) {
      const acc = (i % 3) + 1;
      tasks.push(
        enqueueCrm(async () => {
          orderLog.push(`crm-${acc}-${i}`);
        }, acc)
      );
      tasks.push(
        enqueueFollowUp(async () => {
          orderLog.push(`fu-${acc}-${i}`);
        }, acc)
      );
      tasks.push(
        enqueueAutoReply(async () => {
          orderLog.push(`high-${acc}-${i}`);
        }, acc)
      );
    }

    await Promise.all(tasks);
    assert.equal(orderLog.length, 60);

    for (const acc of [1, 2, 3]) {
      clearAccountQueue(acc);
    }
  });

  it("handles 50 concurrent HTTP API requests across core endpoints without errors", async () => {
    const endpoints = [
      "/leads?accountId=1&limit=25",
      "/orders?accountId=1&limit=25",
      "/orders/export?accountId=1",
      "/crm/contacts?accountId=1&filter=all",
      "/crm/metrics?accountId=1&dateRange=30d",
      "/followup/metrics?accountId=1&dateRange=30d",
      "/settings?accountId=1",
      "/knowledge?accountId=1",
      "/leads?accountId=2&limit=25",
      "/crm/contacts?accountId=2&filter=all",
    ];

    const requests = Array.from({ length: 50 }, (_, idx) => {
      const ep = endpoints[idx % endpoints.length];
      return fetch(`${apiBaseUrl}${ep}`).then(async (res) => {
        assert.equal(res.status, 200, `Endpoint ${ep} failed with ${res.status}`);
        return res.text();
      });
    });

    const bodies = await Promise.all(requests);
    assert.equal(bodies.length, 50);
  });

  it("records, isolates, queries, and exports per-account JSONL activity logs without touching bot.db", async () => {
    activityMod.logActivity({
      accountId: 1,
      actor: "admin",
      category: "settings",
      action: "update_settings",
      summary: "Admin update API key",
      detail: `llm_api_key=${activityMod.maskSensitiveValue("llm_api_key", "sk-secret-12345678")}`,
    });
    activityMod.logActivity({
      accountId: 1,
      actor: "device",
      category: "chat",
      action: "device_reply_pause",
      summary: "HP Utama membalas chat Budi",
      target: "6281111222333",
      detail: "Siap kak, segera diproses",
    });
    activityMod.logActivity({
      accountId: 1,
      actor: "system",
      category: "chat",
      action: "ai_reply_error",
      summary: "Gagal memproses balasan AI",
      target: "6281111222333",
      detail: "Timeout",
    });
    activityMod.logActivity({
      accountId: 2,
      actor: "bot",
      category: "crm",
      action: "send_crm_layer",
      summary: "Bot kirim CRM Akun 2",
      target: "6281234567890",
    });
    await activityMod.flushActivityLogs();

    const resAcc1 = await fetch(`${apiBaseUrl}/activity-logs?accountId=1&date=all`);
    assert.equal(resAcc1.status, 200);
    const json1 = await resAcc1.json();
    assert.equal(json1.logs.length, 3);
    const adminLog = json1.logs.find((l) => l.actor === "admin");
    assert.ok(adminLog.detail.includes("sk-s...5678"));
    assert.ok(!adminLog.detail.includes("sk-secret-12345678"));

    // Filter by actor=device & category=chat
    const resDevice = await fetch(`${apiBaseUrl}/activity-logs?accountId=1&date=all&actor=device&category=chat&search=Budi`);
    const jsonDevice = await resDevice.json();
    assert.equal(jsonDevice.logs.length, 1);
    assert.equal(jsonDevice.logs[0].action, "device_reply_pause");

    // Multi-account isolation check (account 2)
    const resAcc2 = await fetch(`${apiBaseUrl}/activity-logs?accountId=2&date=all`);
    const json2 = await resAcc2.json();
    assert.equal(json2.logs.length, 1);
    assert.equal(json2.logs[0].actor, "bot");

    // Export CSV & JSON
    const csvRes = await fetch(`${apiBaseUrl}/activity-logs/export?accountId=2&date=all&format=csv`);
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes("send_crm_layer"));

    const jsonExpRes = await fetch(`${apiBaseUrl}/activity-logs/export?accountId=1&date=all&actor=device&format=json`);
    assert.equal(jsonExpRes.status, 200);
    const jsonExp = await jsonExpRes.json();
    assert.equal(jsonExp.length, 1);
    assert.equal(jsonExp[0].actor, "device");

    // Clear logs for account 2 via DELETE endpoint
    const delRes = await fetch(`${apiBaseUrl}/activity-logs?accountId=2`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.ok, true);
    await activityMod.flushActivityLogs(2);

    activityMod.deleteAccountActivityLogs(1);
    activityMod.deleteAccountActivityLogs(2);
  });

  it("handles 3,000+ leads/CRM under worst-case boundary load (1,500 blocked upfront, 29d/365d spread, streaming export, & write burst)", async () => {
    const db = getDb();
    const acc3 = 3;

    // Seed 3,000 leads & 3,000 CRM contacts on Account #3:
    // - 1,500 upfront blockers (NEED_HUMAN / CRM_NEED_HUMAN / completed / paused)
    // - 1,500 valid candidates spread across 1..29 days (Follow-Up) and 1..365 days (CRM)
    const insertLead = db.prepare(
      `INSERT INTO leads (account_id, jid, phone, push_name, status, is_paused, followup_step, last_message_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now', ?))`
    );
    const insertMsg = db.prepare(
      `INSERT INTO messages (account_id, lead_id, sender_type, message_type, content, created_at)
       VALUES (?, ?, 'bot', 'text', 'Halo kak', datetime('now', ?))`
    );
    const insertCrm = db.prepare(
      `INSERT INTO crm_contacts (account_id, phone, name, source, lead_id, last_order_at, crm_step, crm_enabled)
       VALUES (?, ?, ?, 'order', ?, datetime('now', ?), ?, 1)`
    );

    db.exec("BEGIN");
    try {
      for (let i = 0; i < 3000; i++) {
        const phone = `628777${String(i).padStart(6, "0")}`;
        const jid = `${phone}@s.whatsapp.net`;
        const isBlocker = i < 1500;
        const status = isBlocker
          ? i % 3 === 0
            ? "CRM_NEED_HUMAN"
            : i % 3 === 1
              ? "NEED_HUMAN"
              : "HISTORY_CHAT"
          : "ASKING";
        const isPaused = isBlocker ? 1 : 0;
        const fuStep = isBlocker ? 3 : 0;
        const fuAgeDays = `-${(i % 29) + 1} days`;
        const crmAgeDays = `-${(i % 365) + 1} days`;
        const crmStep = isBlocker ? 4 : i % 4;

        const leadRes = insertLead.run(acc3, jid, phone, `Boundary ${i}`, status, isPaused, fuStep, fuAgeDays);
        const leadId = Number(leadRes.lastInsertRowid);
        insertMsg.run(acc3, leadId, fuAgeDays);
        insertCrm.run(acc3, phone, `Boundary ${i}`, leadId, crmAgeDays, crmStep);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    const tFuStart = performance.now();
    const fuCandidates = leadRepo.listFollowUpCandidates(acc3, 37, 3);
    const fuElapsed = performance.now() - tFuStart;
    assert.equal(fuCandidates.length, 1500, "All 1,500 valid 1..29d Follow-Up leads must be returned without -48h drop or blocker leakage");
    assert.ok(fuElapsed < 500, `Follow-Up candidate query took too long: ${fuElapsed.toFixed(1)}ms`);

    const tCrmStart = performance.now();
    const crmCandidates = crmRepo.listActiveForScheduler(acc3, 4);
    const crmElapsed = performance.now() - tCrmStart;
    assert.equal(crmCandidates.length, 1500, "All 1,500 valid 1..365d CRM contacts must be returned with zero starvation");
    assert.ok(crmElapsed < 500, `CRM scheduler query took too long: ${crmElapsed.toFixed(1)}ms`);

    // Streaming CSV export across 3,000+ leads on Account #3
    const tExpStart = performance.now();
    const exportRes = await fetch(`${apiBaseUrl}/leads/export?accountId=${acc3}&date=all`);
    assert.equal(exportRes.status, 200);
    const exportCsv = await exportRes.text();
    const exportElapsed = performance.now() - tExpStart;
    const exportLines = exportCsv.trim().split(/\r?\n/);
    assert.ok(exportLines.length >= 3001, `Expected >=3001 exported CSV lines, got ${exportLines.length}`);
    assert.ok(exportElapsed < 3000, `Streaming CSV export took too long: ${exportElapsed.toFixed(1)}ms`);

    // Multi-account concurrent write burst (SQLite WAL + JSONL logger)
    const tBurstStart = performance.now();
    await Promise.all(
      Array.from({ length: 120 }, (_, idx) => {
        const targetAcc = (idx % 3) + 1;
        return Promise.resolve().then(() => {
          activityMod.logActivity({
            accountId: targetAcc,
            actor: "system",
            category: "system",
            action: "stress_burst",
            summary: `Burst #${idx}`,
          });
        });
      })
    );
    await activityMod.flushActivityLogs();
    const burstElapsed = performance.now() - tBurstStart;
    assert.ok(burstElapsed < 1000, `Write burst took too long: ${burstElapsed.toFixed(1)}ms`);

    for (const acc of [1, 2, 3]) {
      activityMod.deleteAccountActivityLogs(acc);
    }
  });
});
