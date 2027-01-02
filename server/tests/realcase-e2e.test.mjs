import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import express from "express";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "minai-realcase-"));
process.env.DB_PATH = path.join(tmpDir, "realcase.db");
process.env.ACTIVITY_LOGS_DIR = path.join(tmpDir, "logs");

const serverDir = path.resolve(import.meta.dirname, "..");
const distDir = path.join(serverDir, "dist");

const dbMod = await import(pathToFileURL(path.join(distDir, "database", "db.js")).href);
const repoMod = await import(pathToFileURL(path.join(distDir, "database", "repositories.js")).href);
const routesMod = await import(pathToFileURL(path.join(distDir, "api", "routes.js")).href);
const deepseekMod = await import(pathToFileURL(path.join(distDir, "llm", "deepseek.js")).href);
const clientMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "client.js")).href);
const followUpMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "followUpScheduler.js")).href);

const { initDatabase } = dbMod;
const { accountRepo, crmRepo, historySyncRepo, labelRepo, leadRepo, messageRepo, orderRepo, settingsRepo } = repoMod;
const { createApiRouter } = routesMod;
const { processCustomerMessage, generateFollowUpMessage, generateCrmMessage } = deepseekMod;

describe("MinAI Real-Case End-to-End Flow Suite", () => {
  let mockLlmServer;
  let apiServer;
  let apiBaseUrl = "";
  let mockLlmBaseUrl = "";
  const emittedEvents = [];
  const mockIo = {
    emit(event, payload) {
      emittedEvents.push({ event, payload });
    },
  };
  const observedSystemPrompts = [];

  before(async () => {
    // 1. Local mock OpenAI-compatible server supporting tool calling & regular text
    mockLlmServer = http.createServer((req, res) => {
      if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
        res.writeHead(404);
        res.end();
        return;
      }
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}");
        const msgs = parsed.messages || [];
        const sysPrompt = String(msgs.find((m) => m.role === "system")?.content ?? "");
        observedSystemPrompts.push(sysPrompt);
        const lastMsg = msgs[msgs.length - 1];
        const hasToolResult = msgs.some((m) => m.role === "tool");

        if (
          !hasToolResult &&
          lastMsg?.role === "user" &&
          String(lastMsg.content).includes("Jl. Melati No. 10")
        ) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "chatcmpl-tool-1",
              object: "chat.completion",
              model: parsed.model || "mock-model",
              choices: [
                {
                  index: 0,
                  finish_reason: "tool_calls",
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "call_save_order_1",
                        type: "function",
                        function: {
                          name: "save_order",
                          arguments: JSON.stringify({
                            customer_name: "Rina Realcase",
                            phone: "6281234567001",
                            address: "Jl. Melati No. 10, Bandung",
                            items_summary: "Durian Kupas 2 Box",
                            notes: "Kirim sore",
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 },
            })
          );
          return;
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "chatcmpl-text-1",
            object: "chat.completion",
            model: parsed.model || "mock-model",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: "Baik Kak, pesanan sudah dicatat dan diteruskan ke admin ya!",
                },
              },
            ],
            usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
          })
        );
      });
    });

    await new Promise((resolve) => mockLlmServer.listen(0, "127.0.0.1", resolve));
    const llmAddr = mockLlmServer.address();
    mockLlmBaseUrl = `http://127.0.0.1:${llmAddr.port}/v1`;

    initDatabase();
    settingsRepo.set("llm_api_key", "sk-realcase-mock", 1);
    settingsRepo.set("llm_base_url", mockLlmBaseUrl, 1);
    settingsRepo.set("llm_model", "mock-deepseek", 1);

    const app = express();
    app.use(express.json({ limit: "10mb" }));
    app.use("/api", createApiRouter(mockIo));
    apiServer = http.createServer(app);
    await new Promise((resolve) => apiServer.listen(0, "127.0.0.1", resolve));
    const apiAddr = apiServer.address();
    apiBaseUrl = `http://127.0.0.1:${apiAddr.port}/api`;
  });

  after(() => {
    clientMod.closeAllWaSocketsForShutdown();
    apiServer?.close();
    mockLlmServer?.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows lock
    }
  });

  it("Case 1: CS Utama -> AI save_order -> Auto-Label Order baru -> Handover & REST Stats", async () => {
    labelRepo.upsert({ accountId: 1, id: "lbl-order-masuk", name: "Order baru", color: 1 });
    settingsRepo.set("auto_label_on_order_name", "Order baru", 1);

    const phone = "6281234567001";
    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Rina",
    });
    const text = "Nama: Rina Realcase\nAlamat: Jl. Melati No. 10, Bandung\nOrder: Durian Kupas 2 Box";
    messageRepo.create({
      accountId: 1,
      leadId: lead.id,
      waMessageId: "rc-msg-1",
      senderType: "customer",
      messageType: "text",
      content: text,
    });

    await processCustomerMessage(
      { accountId: 1, jid: lead.jid, leadId: lead.id, combinedText: text, messageCount: 1 },
      mockIo
    );

    const updated = leadRepo.findById(lead.id);
    assert.equal(updated.status, "CLOSING");
    assert.equal(updated.is_paused, 1);
    assert.equal(updated.custom_name, "Rina Realcase");
    assert.ok(labelRepo.getForLead(lead.id).some((l) => l.name === "Order baru"));

    const ordersRes = await fetch(`${apiBaseUrl}/orders?accountId=1`).then((r) => r.json());
    assert.equal(ordersRes.orders.length, 1);
    assert.equal(ordersRes.orders[0].items_summary, "Durian Kupas 2 Box");

    const statsRes = await fetch(`${apiBaseUrl}/stats?accountId=1&dateRange=30d`).then((r) => r.json());
    assert.ok(statsRes.totalOrders >= 1);
    assert.ok(Array.isArray(statsRes.dailyTrend));
    assert.equal(typeof statsRes.pillars?.followUpWindowLabel, "string");
  });

  it("Case 2: Pending Gate & Anti-Bocor Follow-Up (Berlabel ditahan, Tanpa Label diproses)", async () => {
    const labeledPhone = "6281234567002";
    const labeledLead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: `${labeledPhone}@s.whatsapp.net`,
      phone: labeledPhone,
      pushName: "Sudah Berlabel",
    });
    const db = dbMod.getDb();
    db.prepare(`UPDATE leads SET created_at = datetime('now', '-2 hours'), last_message_at = datetime('now', '-2 hours') WHERE id = ?`).run(
      labeledLead.id
    );
    labelRepo.upsertChatLabelMapping(1, [labeledLead.jid, labeledPhone], "lbl-order-masuk");
    const swept = labelRepo.sweepPendingChatLabelsForAccount(1);
    assert.ok(swept.includes(labeledLead.id));
    assert.equal(labelRepo.getForLead(labeledLead.id).length, 1);

    const cleanPhone = "6281234567003";
    const cleanLead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: `${cleanPhone}@s.whatsapp.net`,
      phone: cleanPhone,
      pushName: "Belum Order",
    });
    const fu = await generateFollowUpMessage(cleanLead, 1, "Tanyakan apakah masih berminat");
    assert.ok(fu.text.length > 0);
  });

  it("Case 3: CRM Sync Order Selesai, Katalog Khusus CRM, & Endpoint Metrics", async () => {
    labelRepo.upsert({ accountId: 1, id: "lbl-order-selesai", name: "Order selesai", color: 2 });
    settingsRepo.set("auto_crm_require_label", "Order selesai", 1);
    settingsRepo.set("auto_crm_custom_catalog_enabled", "true", 1);
    settingsRepo.set("auto_crm_custom_catalog", "### Paket CRM VIP\n- Durian VIP Rp 99.000", 1);

    const lead = leadRepo.findByPhone("6281234567001", 1);
    labelRepo.upsertChatLabelMapping(1, [lead.jid, lead.phone], "lbl-order-selesai");
    labelRepo.attachToLead(lead.id, "lbl-order-selesai", 1);

    const syncRes = await fetch(`${apiBaseUrl}/crm/contacts/sync-orders?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    }).then((r) => r.json());
    assert.ok(syncRes.ok);

    const crmRes = await fetch(`${apiBaseUrl}/crm/contacts?accountId=1`).then((r) => r.json());
    assert.equal(crmRes.contacts.length, 1);
    assert.ok(crmRes.contacts[0].labels.some((l) => l.name === "Order selesai"));

    observedSystemPrompts.length = 0;
    const crmMsg = await generateCrmMessage("Rina", lead.phone, 1, "Tawarkan promo VIP", lead, 1);
    assert.ok(crmMsg.text.length > 0);
    assert.ok(observedSystemPrompts[0].includes("PRODUCT KNOWLEDGE (KHUSUS CRM)"));
    assert.ok(observedSystemPrompts[0].includes("Durian VIP Rp 99.000"));

    const crmMetrics = await fetch(`${apiBaseUrl}/crm/metrics?accountId=1&dateRange=30d`).then((r) => r.json());
    assert.equal(typeof crmMetrics.sentCount, "number");
  });

  it("Case 4: Isolasi Multi-Akun, History Sync, Clear Data Akun #2, & Full ZIP Backup", async () => {
    const createAccRes = await fetch(`${apiBaseUrl}/accounts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "CS Realcase #2", mode: "fresh" }),
    }).then((r) => r.json());
    const acc2Id = createAccRes.account.id;
    assert.ok(acc2Id > 1);

    await fetch(`${apiBaseUrl}/knowledge/faq.md?accountId=${acc2Id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# FAQ Khusus Akun 2" }),
    });

    historySyncRepo.ingestChunk(
      {
        contacts: [
          {
            jid: "6281234567999@s.whatsapp.net",
            phone: "6281234567999",
            pushName: "Kontak Lama",
            customName: "Kontak Tersimpan HP",
            contactSaved: true,
            lastMessageAt: "2026-12-01 09:00:00",
          },
        ],
        messages: [
          {
            jid: "6281234567999@s.whatsapp.net",
            phone: "6281234567999",
            waMessageId: "hist-acc2-1",
            senderType: "customer",
            messageType: "text",
            content: "Halo lama",
            createdAt: "2026-12-01 09:00:00",
          },
        ],
      },
      acc2Id
    );

    const acc2Leads = await fetch(`${apiBaseUrl}/leads?accountId=${acc2Id}`).then((r) => r.json());
    assert.equal(acc2Leads.leads.length, 1);
    assert.equal(acc2Leads.leads[0].status, "HISTORY_CHAT");
    assert.equal(acc2Leads.leads[0].is_paused, 1);
    assert.ok(acc2Leads.leads[0].contact_saved_at);

    const zipRes = await fetch(`${apiBaseUrl}/backup/download?includeMedia=false`);
    assert.equal(zipRes.status, 200);
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.ok(zipBuf.includes(Buffer.from("data/bot.db")));
    assert.ok(zipBuf.includes(Buffer.from(`knowledge/accounts/${acc2Id}/faq.md`)));

    // Clear Account #2 contacts & chats must NOT affect Account #1
    await fetch(`${apiBaseUrl}/data/clear-contacts-chats?accountId=${acc2Id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    const acc2AfterClear = await fetch(`${apiBaseUrl}/leads?accountId=${acc2Id}`).then((r) => r.json());
    const acc1AfterClear = await fetch(`${apiBaseUrl}/leads?accountId=${1}`).then((r) => r.json());
    assert.equal(acc2AfterClear.leads.length, 0);
    assert.ok(acc1AfterClear.leads.length >= 2);

    // Clean up temporary account #2 (stops WA QR loop & deletes temp knowledge folder)
    const delRes = await fetch(`${apiBaseUrl}/accounts/${acc2Id}`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
  });
});
