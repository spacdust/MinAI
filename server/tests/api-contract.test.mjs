import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "minai-apicontract-"));
process.env.DB_PATH = path.join(tmpDir, "apicontract.db");
process.env.ACTIVITY_LOGS_DIR = path.join(tmpDir, "logs");

describe("MinAI HTTP API & Socket.IO Contract Suite", () => {
  let dbMod;
  let leadRepo;
  let messageRepo;
  let settingsRepo;
  let envObj;
  let server;
  let baseUrl;
  const emittedEvents = [];

  before(async () => {
    dbMod = await import("../dist/database/db.js");
    dbMod.initDatabase();
    const repos = await import("../dist/database/repositories.js");
    leadRepo = repos.leadRepo;
    messageRepo = repos.messageRepo;
    settingsRepo = repos.settingsRepo;
    envObj = (await import("../dist/config/env.js")).env;

    const express = (await import("express")).default;
    const { createApiRouter } = await import("../dist/api/routes.js");

    const mockIo = {
      emit: (event, payload) => {
        emittedEvents.push({ event, payload });
      },
    };

    const app = express();
    app.use(express.json({ limit: "2mb" }));
    app.use("/api", createApiRouter(mockIo));

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
    try {
      dbMod?.getDb()?.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns 200 OK from GET /api/health", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.service, "minai-server");
  });

  it("validates POST /api/leads/:id/orders (404, 400, 200) and emits order:created + lead:updated", async () => {
    const missingLeadRes = await fetch(`${baseUrl}/api/leads/999999/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemsSummary: "2 Cup", address: "Depok" }),
    });
    assert.equal(missingLeadRes.status, 404);

    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628777000111@s.whatsapp.net",
      phone: "628777000111",
      pushName: "Contract Lead",
    });

    const badPayloadRes = await fetch(`${baseUrl}/api/leads/${lead.id}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemsSummary: "", address: "" }),
    });
    assert.equal(badPayloadRes.status, 400);

    const beforeLen = emittedEvents.length;
    const okRes = await fetch(`${baseUrl}/api/leads/${lead.id}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerName: "Arif Contract",
        itemsSummary: "2 Cup (197)",
        address: "Jl. Margonda Raya No. 1, Depok",
        notes: "COD",
      }),
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.ok, true);
    assert.equal(body.order.items_summary, "2 Cup (197)");
    assert.equal(body.lead.status, "ORDERED");
    assert.equal(body.lead.custom_name, "Arif Contract");

    const recentEvents = emittedEvents.slice(beforeLen);
    assert.equal(recentEvents.some((e) => e.event === "order:created"), true);
    assert.equal(recentEvents.some((e) => e.event === "lead:updated"), true);
  });

  it("enforces query length & account isolation on GET /api/messages/search", async () => {
    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628777000222@s.whatsapp.net",
      phone: "628777000222",
      pushName: "Search Contract",
    });
    messageRepo.create({
      accountId: 1,
      leadId: lead.id,
      waMessageId: "contract-msg-1",
      senderType: "customer",
      content: "Mau pesan durian kupas 2 box",
    });

    const shortRes = await fetch(`${baseUrl}/api/messages/search?q=a&accountId=1`);
    assert.equal(shortRes.status, 200);
    assert.deepEqual((await shortRes.json()).results, []);

    const hitRes = await fetch(`${baseUrl}/api/messages/search?q=durian&accountId=1`);
    assert.equal(hitRes.status, 200);
    const hitBody = await hitRes.json();
    assert.equal(hitBody.results.length, 1);
    assert.equal(hitBody.results[0].lead_id, lead.id);

    const otherAccRes = await fetch(`${baseUrl}/api/messages/search?q=durian&accountId=2`);
    assert.equal(otherAccRes.status, 200);
    assert.equal((await otherAccRes.json()).results.length, 0);
  });

  it("toggles pin & unread via HTTP endpoints and persists quick_replies_json per account", async () => {
    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628777000333@s.whatsapp.net",
      phone: "628777000333",
      pushName: "Pin Contract",
    });

    const pinRes = await fetch(`${baseUrl}/api/leads/${lead.id}/pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(pinRes.status, 200);
    assert.equal((await pinRes.json()).lead.is_pinned, 1);

    const unreadRes = await fetch(`${baseUrl}/api/leads/${lead.id}/unread`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unread: true }),
    });
    assert.equal(unreadRes.status, 200);
    assert.equal((await unreadRes.json()).lead.is_unread, 1);

    const qrPayload = JSON.stringify([{ id: "q1", shortcut: "rek", title: "Rekening", content: "BCA 123" }]);
    const putSet = await fetch(`${baseUrl}/api/settings?accountId=1`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { quick_replies_json: qrPayload } }),
    });
    assert.equal(putSet.status, 200);

    const getSet1 = await (await fetch(`${baseUrl}/api/settings?accountId=1`)).json();
    assert.equal(getSet1.settings.quick_replies_json, qrPayload);
  });

  it("allows setting lead status to WHITELIST via PATCH /api/leads/:id/status", async () => {
    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628777000444@s.whatsapp.net",
      phone: "628777000444",
      pushName: "Kurir API",
    });

    const res = await fetch(`${baseUrl}/api/leads/${lead.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "WHITELIST" }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.lead.status, "WHITELIST");
  });

  it("validates POST /api/leads/:id/forward-courier-group (404 & 400 when group not configured)", async () => {
    const res404 = await fetch(`${baseUrl}/api/leads/999999/forward-courier-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(res404.status, 404);

    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628777000555@s.whatsapp.net",
      phone: "628777000555",
      pushName: "Forward Test",
    });
    const res400 = await fetch(`${baseUrl}/api/leads/${lead.id}/forward-courier-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(res400.status, 400);
  });

  it("toggles followup_paused independently via POST /api/leads/:id/toggle-followup-pause", async () => {
    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628777000666@s.whatsapp.net",
      phone: "628777000666",
      pushName: "FU Pause API Test",
    });
    const res1 = await fetch(`${baseUrl}/api/leads/${lead.id}/toggle-followup-pause`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paused: true }),
    });
    assert.equal(res1.status, 200);
    const body1 = await res1.json();
    assert.equal(body1.lead.followup_paused, 1);
    assert.equal(body1.lead.is_paused, 0);

    const res2 = await fetch(`${baseUrl}/api/leads/${lead.id}/toggle-followup-pause`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(res2.status, 200);
    const body2 = await res2.json();
    assert.equal(body2.lead.followup_paused, 0);
  });

  it("validates POST /api/leads/:id/draft-reply (404 missing/cross-account & 400 missing LLM key)", async () => {
    const resMissing = await fetch(`${baseUrl}/api/leads/999999/draft-reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(resMissing.status, 404);

    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628777000777@s.whatsapp.net",
      phone: "628777000777",
      pushName: "Draft Reply Test",
    });

    const resCrossAccount = await fetch(`${baseUrl}/api/leads/${lead.id}/draft-reply?accountId=2`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(resCrossAccount.status, 404);

    const prevKey = settingsRepo.get("llm_api_key", 1);
    const prevEnvKey = envObj.deepseekApiKey;
    settingsRepo.set("llm_api_key", "", 1);
    envObj.deepseekApiKey = "";
    try {
      const resNoKey = await fetch(`${baseUrl}/api/leads/${lead.id}/draft-reply?accountId=1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draftInstruction: "bilang ongkir gratis" }),
      });
      assert.equal(resNoKey.status, 400);
    } finally {
      if (prevKey !== undefined) {
        settingsRepo.set("llm_api_key", prevKey, 1);
      }
      envObj.deepseekApiKey = prevEnvKey;
    }
  });

  it("persists independent bot_enabled & crm_ai_enabled per account via PUT /api/settings", async () => {
    const res1 = await fetch(`${baseUrl}/api/settings?accountId=1`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { bot_enabled: "false", crm_ai_enabled: "true" } }),
    });
    assert.equal(res1.status, 200);
    const body1 = await res1.json();
    assert.equal(body1.settings.bot_enabled, "false");
    assert.equal(body1.settings.crm_ai_enabled, "true");

    const res2 = await fetch(`${baseUrl}/api/settings?accountId=2`, {
      method: "GET",
    });
    assert.equal(res2.status, 200);
    const body2 = await res2.json();
    assert.equal(body2.settings.bot_enabled, "true");
    assert.equal(body2.settings.crm_ai_enabled, "true");

    // Restore account 1 defaults
    await fetch(`${baseUrl}/api/settings?accountId=1`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { bot_enabled: "true", crm_ai_enabled: "true" } }),
    });
  });
});
