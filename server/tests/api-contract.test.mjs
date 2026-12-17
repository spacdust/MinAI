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
  let crmRepo;
  let labelRepo;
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
    crmRepo = repos.crmRepo;
    labelRepo = repos.labelRepo;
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

  it("validates POST /api/leads/bulk-status & POST /api/leads/bulk-labels with account isolation & CRM sync", async () => {
    const l1 = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628881110001@s.whatsapp.net",
      phone: "628881110001",
      pushName: "Bulk Test 1",
    });
    const l2 = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628881110002@s.whatsapp.net",
      phone: "628881110002",
      pushName: "Bulk Test 2",
    });
    const otherAccLead = leadRepo.upsertFromIncoming({
      accountId: 2,
      jid: "628881110003@s.whatsapp.net",
      phone: "628881110003",
      pushName: "Bulk Cross Acc",
    });

    // 400 checks
    const badStatusRes = await fetch(`${baseUrl}/api/leads/bulk-status?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [l1.id], status: "INVALID_STAGE" }),
    });
    assert.equal(badStatusRes.status, 400);

    const missingLblRes = await fetch(`${baseUrl}/api/leads/bulk-labels?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [l1.id], labelId: "does-not-exist", assign: true }),
    });
    assert.equal(missingLblRes.status, 404);

    // 200 bulk-status -> HISTORY_CHAT (Arsip Chat), cross-account untouched
    const statusRes = await fetch(`${baseUrl}/api/leads/bulk-status?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [l1.id, l2.id, otherAccLead.id], status: "HISTORY_CHAT" }),
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.updated, 2);
    assert.equal(leadRepo.findById(l1.id)?.status, "HISTORY_CHAT");
    assert.equal(leadRepo.findById(l2.id)?.status, "HISTORY_CHAT");
    assert.equal(leadRepo.findById(otherAccLead.id)?.status, "NEW_LEAD");

    // 200 bulk-labels -> attach & detach CRM trigger label
    settingsRepo.set("auto_crm_require_label", "Order Selesai", 1);
    const lbl = labelRepo.upsert({
      accountId: 1,
      id: "lbl-bulk-selesai",
      name: "Order Selesai",
      color: 2,
    });

    const attachRes = await fetch(`${baseUrl}/api/leads/bulk-labels?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [l1.id, l2.id, otherAccLead.id], labelId: lbl.id, assign: true }),
    });
    assert.equal(attachRes.status, 200);
    const attachBody = await attachRes.json();
    assert.equal(attachBody.updated, 2);
    assert.equal(labelRepo.getForLead(l1.id).some((x) => x.id === lbl.id), true);
    assert.equal(labelRepo.getForLead(otherAccLead.id).length, 0);
    assert.equal(crmRepo.isCrmLead(l1.id, l1.phone, 1), true);

    const detachRes = await fetch(`${baseUrl}/api/leads/bulk-labels?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [l1.id], labelId: lbl.id, assign: false }),
    });
    assert.equal(detachRes.status, 200);
    assert.equal(labelRepo.getForLead(l1.id).some((x) => x.id === lbl.id), false);
    assert.equal(crmRepo.isCrmLead(l1.id, l1.phone, 1), false);

    // WHITELIST bulk status disables active CRM row on l2 & Policy Gate blocks CRM/AI/FollowUp
    const wlRes = await fetch(`${baseUrl}/api/leads/bulk-status?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [l2.id], status: "WHITELIST" }),
    });
    assert.equal(wlRes.status, 200);
    assert.equal(crmRepo.findForLead(l2.id, l2.phone, 1)?.crm_enabled, 0);
    const { evaluateLeadPolicy } = await import("../dist/automation/policyGate.js");
    const wlPolicy = evaluateLeadPolicy(1, leadRepo.findById(l2.id));
    assert.equal(wlPolicy.isCrm, false);
    assert.equal(wlPolicy.canSendCrmLayer, false);
    assert.equal(wlPolicy.canAutoReplyAi, false);
  });
});
