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
    assert.equal(body.lead.status, "CLOSING");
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

  it("validates PATCH /api/orders/:id (edit details) and DELETE /api/orders/:id with account isolation & events", async () => {
    const { orderRepo, automationLogRepo } = await import("../dist/database/repositories.js");
    const { getDb } = await import("../dist/database/db.js");

    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628882220001@s.whatsapp.net",
      phone: "628882220001",
      pushName: "Order Edit Lead",
    });
    const order = orderRepo.create({
      accountId: 1,
      leadId: lead.id,
      customerName: "Order Edit Lead",
      phone: "628882220001",
      address: "Jl. Lama No. 1",
      itemsSummary: "1 Cup Montong",
      notes: "COD",
    });
    const logId = automationLogRepo.recordSent({
      accountId: 1,
      channel: "followup",
      leadId: lead.id,
      phone: lead.phone,
      layer: 1,
      mode: "manual",
    });
    assert.ok(logId);
    automationLogRepo.markConvertedForLead(lead.id, lead.phone, order.id, 1);

    // 400 checks on PATCH
    const badPatch = await fetch(`${baseUrl}/api/orders/${order.id}?accountId=1`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemsSummary: "   " }),
    });
    assert.equal(badPatch.status, 400);

    // 404 cross-account check on PATCH & DELETE
    const crossPatch = await fetch(`${baseUrl}/api/orders/${order.id}?accountId=2`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemsSummary: "2 Cup" }),
    });
    assert.equal(crossPatch.status, 404);

    const crossDel = await fetch(`${baseUrl}/api/orders/${order.id}?accountId=2`, {
      method: "DELETE",
    });
    assert.equal(crossDel.status, 404);

    // 200 PATCH full order edit + order:updated Socket.IO event
    const beforeUpdLen = emittedEvents.length;
    const editRes = await fetch(`${baseUrl}/api/orders/${order.id}?accountId=1`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerName: "Budi Revisi",
        phone: "628882220099",
        itemsSummary: "3 Cup Montong Super",
        address: "Jl. Baru No. 99, Jakarta",
        notes: "Transfer BCA",
        status: "CONFIRMED",
      }),
    });
    assert.equal(editRes.status, 200);
    const editBody = await editRes.json();
    assert.equal(editBody.order.customer_name, "Budi Revisi");
    assert.equal(editBody.order.items_summary, "3 Cup Montong Super");
    assert.equal(editBody.order.address, "Jl. Baru No. 99, Jakarta");
    assert.equal(editBody.order.notes, "Transfer BCA");
    assert.equal(editBody.order.status, "CONFIRMED");
    const emittedUpd = emittedEvents.slice(beforeUpdLen);
    assert.equal(
      emittedUpd.some((e) => e.event === "order:updated" && e.payload.order.id === order.id),
      true
    );
    assert.equal(
      leadRepo.findById(lead.id)?.status,
      "ORDERED",
      "Confirming order via PATCH /api/orders/:id (CONFIRMED) must promote CLOSING -> ORDERED"
    );

    // 200 DELETE + order:deleted Socket.IO event + automation_logs cleanup
    const beforeDelLen = emittedEvents.length;
    const delRes = await fetch(`${baseUrl}/api/orders/${order.id}?accountId=1`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);
    const delEvents = emittedEvents.slice(beforeDelLen);
    assert.equal(
      delEvents.some((e) => e.event === "order:deleted" && e.payload.orderId === order.id),
      true
    );
    assert.equal(orderRepo.findById(order.id), undefined);
    const logRow = getDb()
      .prepare(`SELECT converted_order_id FROM automation_logs WHERE id = ?`)
      .get(logId);
    assert.equal(logRow?.converted_order_id, null);

    // Deleting non-existent order returns 404
    const delMissing = await fetch(`${baseUrl}/api/orders/${order.id}?accountId=1`, {
      method: "DELETE",
    });
    assert.equal(delMissing.status, 404);
  });

  it("validates POST /api/leads/:id/sync-history (404 missing/cross-account & 400 when WA disconnected)", async () => {
    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628882220555@s.whatsapp.net",
      phone: "628882220555",
      pushName: "Sync History Lead",
    });

    const missing = await fetch(`${baseUrl}/api/leads/999999/sync-history?accountId=1`, {
      method: "POST",
    });
    assert.equal(missing.status, 404);

    const crossAccount = await fetch(`${baseUrl}/api/leads/${lead.id}/sync-history?accountId=2`, {
      method: "POST",
    });
    assert.equal(crossAccount.status, 404);

    const disconnected = await fetch(`${baseUrl}/api/leads/${lead.id}/sync-history?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: 25 }),
    });
    assert.equal(disconnected.status, 400);

    const recentDisconnected = await fetch(`${baseUrl}/api/leads/sync-recent-history?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hours: 24, limit: 25 }),
    });
    assert.equal(recentDisconnected.status, 400);
  });

  it("validates POST /api/crm/contacts/bulk-enabled (400 invalid & 200 bulk pause/resume with account isolation)", async () => {
    const { accountRepo } = await import("../dist/database/repositories.js");
    const accA = accountRepo.create("CRM Bulk Pause A").id;
    const accB = accountRepo.create("CRM Bulk Pause B").id;
    const c1 = crmRepo.upsertFromOrder({ accountId: accA, phone: "628199000111", name: "CRM A1" });
    const c2 = crmRepo.upsertFromOrder({ accountId: accA, phone: "628199000222", name: "CRM A2" });
    const cB = crmRepo.upsertFromOrder({ accountId: accB, phone: "628199000333", name: "CRM B1" });

    // 400 on missing crm_enabled or empty ids
    const badRes = await fetch(`${baseUrl}/api/crm/contacts/bulk-enabled?accountId=${accA}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [], crm_enabled: false }),
    });
    assert.equal(badRes.status, 400);

    // 200 pause selected in accA, accB untouched
    const pauseRes = await fetch(`${baseUrl}/api/crm/contacts/bulk-enabled`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: accA, ids: [c1.id, c2.id, cB.id], crm_enabled: false }),
    });
    assert.equal(pauseRes.status, 200);
    const pauseBody = await pauseRes.json();
    assert.equal(pauseBody.updated, 2);
    assert.equal(crmRepo.findById(c1.id).crm_enabled, 0);
    assert.equal(crmRepo.findById(c2.id).crm_enabled, 0);
    assert.equal(crmRepo.findById(cB.id).crm_enabled, 1, "Cross-account CRM contact must stay untouched");

    // 200 resume c1
    const resumeRes = await fetch(`${baseUrl}/api/crm/contacts/bulk-enabled`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: accA, ids: [c1.id], crm_enabled: true }),
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(crmRepo.findById(c1.id).crm_enabled, 1);
    assert.equal(crmRepo.findById(c2.id).crm_enabled, 0);
  });

  it("supports optional last_order_at & crm_step in POST /api/crm/contacts/import and PATCH /api/crm/contacts/:id", async () => {
    const { accountRepo } = await import("../dist/database/repositories.js");
    const accId = accountRepo.create("CRM Dated Import").id;

    const importRes = await fetch(`${baseUrl}/api/crm/contacts/import?accountId=${accId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contacts: [
          { phone: "628199000777", name: "Dewi Historis", crm_step: 7, last_order_at: "2026-10-24" },
          { phone: "628199000888", name: "Latif Hari Ini", crm_step: 0, last_order_at: "2026-12-21" },
        ],
      }),
    });
    assert.equal(importRes.status, 200);
    const dewi = crmRepo.findByPhone("628199000777", accId);
    assert.ok(dewi);
    assert.equal(dewi.crm_step, 7);
    assert.equal(dewi.last_order_at, "2026-10-24 00:00:00");

    // 400 on invalid last_order_at in PATCH
    const badPatch = await fetch(`${baseUrl}/api/crm/contacts/${dewi.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ crm_step: 5, last_order_at: "bukan-tanggal" }),
    });
    assert.equal(badPatch.status, 400);

    // 200 on valid last_order_at in PATCH (does not overwrite with datetime('now'))
    const okPatch = await fetch(`${baseUrl}/api/crm/contacts/${dewi.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ crm_step: 4, last_order_at: "2026-12-03" }),
    });
    assert.equal(okPatch.status, 200);
    const patchBody = await okPatch.json();
    assert.equal(patchBody.contact.crm_step, 4);
    assert.equal(patchBody.contact.last_order_at, "2026-12-03 00:00:00");
  });

  it("filters leads with no active labels when labelId=NONE in GET /api/leads", async () => {
    const { accountRepo, labelRepo } = await import("../dist/database/repositories.js");
    const accId = accountRepo.create("No Label Filter Acc").id;
    const lbl = labelRepo.upsert({ id: "lbl-test-1", name: "Prospek", color: 1, accountId: accId });

    const withLbl = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628111222333@s.whatsapp.net",
      phone: "628111222333",
      pushName: "Berlabel",
    });
    labelRepo.attachToLead(withLbl.id, lbl.id, accId);

    const noLbl = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628111222444@s.whatsapp.net",
      phone: "628111222444",
      pushName: "Tanpa Label",
    });

    const res = await fetch(`${baseUrl}/api/leads?accountId=${accId}&labelId=NONE`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.leads.length, 1);
    assert.equal(body.leads[0].id, noLbl.id);
  });

  it("validates PATCH /api/leads/:id/followup-step and POST /api/leads/followup-bulk-step with account isolation", async () => {
    const { accountRepo } = await import("../dist/database/repositories.js");
    const accA = accountRepo.create("FU Step Acc A").id;
    const accB = accountRepo.create("FU Step Acc B").id;

    const leadA = leadRepo.upsertFromIncoming({
      accountId: accA,
      jid: "628111000111@s.whatsapp.net",
      phone: "628111000111",
      pushName: "FU Lead A",
    });
    const leadB = leadRepo.upsertFromIncoming({
      accountId: accB,
      jid: "628111000222@s.whatsapp.net",
      phone: "628111000222",
      pushName: "FU Lead B",
    });

    // 404 missing lead & 400 invalid step
    const res404 = await fetch(`${baseUrl}/api/leads/999999/followup-step`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ followup_step: 2 }),
    });
    assert.equal(res404.status, 404);

    const res400 = await fetch(`${baseUrl}/api/leads/${leadA.id}/followup-step`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ followup_step: -1 }),
    });
    assert.equal(res400.status, 400);

    // 200 single update to Layer #2
    const resOk = await fetch(`${baseUrl}/api/leads/${leadA.id}/followup-step`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ followup_step: 2 }),
    });
    assert.equal(resOk.status, 200);
    const bodyOk = await resOk.json();
    assert.equal(bodyOk.lead.followup_step, 2);
    assert.ok(bodyOk.lead.last_followup_at, "last_followup_at should be anchored when step > 0");

    // 200 single reset to Layer 0
    const resReset = await fetch(`${baseUrl}/api/leads/${leadA.id}/followup-step`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ followup_step: 0 }),
    });
    assert.equal(resReset.status, 200);
    const bodyReset = await resReset.json();
    assert.equal(bodyReset.lead.followup_step, 0);
    assert.equal(bodyReset.lead.last_followup_at, null);

    // Bulk update with account isolation (accA must not mutate leadB in accB)
    const resBulk = await fetch(`${baseUrl}/api/leads/followup-bulk-step`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: accA, ids: [leadA.id, leadB.id], followup_step: 3 }),
    });
    assert.equal(resBulk.status, 200);
    const bodyBulk = await resBulk.json();
    assert.equal(bodyBulk.updated, 1);
    assert.equal(leadRepo.findById(leadA.id)?.followup_step, 3);
    assert.equal(leadRepo.findById(leadB.id)?.followup_step, 0);
  });

  it("POST /api/leads/:id/forward-courier-group validates groupJids / groupJid and forwards to multiple groups", async () => {
    const { accountRepo, leadRepo } = await import("../dist/database/repositories.js");
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");

    const acc = accountRepo.create("Forward Group Contract");
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628555000991@s.whatsapp.net",
      phone: "628555000991",
      pushName: "Budi",
    });

    // 404 unknown lead
    const res404 = await fetch(`${baseUrl}/api/leads/999999/forward-courier-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupJids: ["120363001@g.us"] }),
    });
    assert.equal(res404.status, 404);

    // 400 empty groupJids array
    const resEmpty = await fetch(`${baseUrl}/api/leads/${lead.id}/forward-courier-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupJids: [] }),
    });
    assert.equal(resEmpty.status, 400);

    // 400 invalid single groupJid
    const resInvalid = await fetch(`${baseUrl}/api/leads/${lead.id}/forward-courier-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupJid: "628123@s.whatsapp.net" }),
    });
    assert.equal(resInvalid.status, 400);

    // 200 multi-group forward
    const rt = getRuntime(acc.id);
    rt.state.status = "connected";
    const sent = [];
    setOutboundTestTransport(async ({ jid, text }) => {
      sent.push({ jid, text });
    });
    try {
      const resOk = await fetch(`${baseUrl}/api/leads/${lead.id}/forward-courier-group`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "Halo Kurir",
          groupJids: ["120363201@g.us", "120363202@g.us"],
        }),
      });
      assert.equal(resOk.status, 200);
      const bodyOk = await resOk.json();
      assert.equal(bodyOk.ok, true);
      assert.equal(bodyOk.results.length, 2);
      assert.deepEqual(
        sent.map((s) => s.jid),
        ["120363201@g.us", "120363202@g.us"]
      );
    } finally {
      setOutboundTestTransport(null);
      rt.state.status = "disconnected";
    }
  });

  it("POST /api/leads/open-from-group opens or creates a private lead from group sender phone/name with account isolation", async () => {
    const { accountRepo, leadRepo } = await import("../dist/database/repositories.js");
    const accA = accountRepo.create("Group Open A");
    const accB = accountRepo.create("Group Open B");

    leadRepo.upsertFromIncoming({
      accountId: accB.id,
      jid: "6287711122233@s.whatsapp.net",
      phone: "6287711122233",
      pushName: "Kurir B",
    });

    // 400 empty query
    const res400 = await fetch(`${baseUrl}/api/leads/open-from-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: accA.id, query: "  " }),
    });
    assert.equal(res400.status, 400);

    // 200 phone number creates private chat in accA without leaking accB
    const resPhone = await fetch(`${baseUrl}/api/leads/open-from-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: accA.id, query: "081234567890" }),
    });
    assert.equal(resPhone.status, 200);
    const bodyPhone = await resPhone.json();
    assert.equal(bodyPhone.ok, true);
    assert.equal(bodyPhone.lead.phone, "6281234567890");
    assert.equal(bodyPhone.lead.account_id, accA.id);

    // 404 unknown display name in accA (even though "Kurir B" exists in accB)
    const res404 = await fetch(`${baseUrl}/api/leads/open-from-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: accA.id, query: "Kurir B" }),
    });
    assert.equal(res404.status, 404);

    // 200 known display name in accB
    const resNameB = await fetch(`${baseUrl}/api/leads/open-from-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: accB.id, query: "~Kurir B" }),
    });
    assert.equal(resNameB.status, 200);
    const bodyNameB = await resNameB.json();
    assert.equal(bodyNameB.lead.phone, "6287711122233");
  });

  it("PATCH /api/leads/:id/messages/:msgId rejects edits older than WhatsApp 15-minute window with 400", async () => {
    const { accountRepo, leadRepo, messageRepo } = await import("../dist/database/repositories.js");
    const { getDb } = await import("../dist/database/db.js");

    const acc = accountRepo.create("Edit Window Contract");
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111666777@s.whatsapp.net",
      phone: "628111666777",
      pushName: "Edit Window User",
    });
    const oldMsg = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "WA-OLD-16M",
      senderType: "admin",
      messageType: "text",
      content: "Pesan lama",
    });
    getDb()
      .prepare(`UPDATE messages SET created_at = datetime('now', '-16 minutes') WHERE id = ?`)
      .run(oldMsg.id);

    const resExpired = await fetch(`${baseUrl}/api/leads/${lead.id}/messages/${oldMsg.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Coba edit lewat batas" }),
    });
    assert.equal(resExpired.status, 400);
    const bodyExpired = await resExpired.json();
    assert.ok(String(bodyExpired.error || "").includes("15 menit"));
    assert.equal(messageRepo.findById(oldMsg.id)?.content, "Pesan lama");
  });

  it("GET /api/stats returns aiUsage token & reply totals per account", async () => {
    const { accountRepo, leadRepo, messageRepo } = await import("../dist/database/repositories.js");

    const accA = accountRepo.create("AI Usage A");
    const accB = accountRepo.create("AI Usage B");

    const leadA = leadRepo.upsertFromIncoming({
      accountId: accA.id,
      jid: "628111888991@s.whatsapp.net",
      phone: "628111888991",
      pushName: "User A",
    });
    const leadB = leadRepo.upsertFromIncoming({
      accountId: accB.id,
      jid: "628111888992@s.whatsapp.net",
      phone: "628111888992",
      pushName: "User B",
    });

    messageRepo.create({
      accountId: accA.id,
      leadId: leadA.id,
      waMessageId: "AI-TOK-1",
      senderType: "bot",
      messageType: "text",
      content: "Halo kak",
      tokensUsed: 120,
    });
    messageRepo.create({
      accountId: accA.id,
      leadId: leadA.id,
      waMessageId: "AI-TOK-2",
      senderType: "bot",
      messageType: "text",
      content: "Silakan dipesan",
      tokensUsed: 80,
    });
    messageRepo.create({
      accountId: accB.id,
      leadId: leadB.id,
      waMessageId: "AI-TOK-B1",
      senderType: "bot",
      messageType: "text",
      content: "Halo akun B",
      tokensUsed: 500,
    });

    const resA = await fetch(`${baseUrl}/api/stats?accountId=${accA.id}&dateRange=today`);
    assert.equal(resA.status, 200);
    const bodyA = await resA.json();
    assert.ok(bodyA.aiUsage, "aiUsage should exist in /api/stats");
    assert.equal(bodyA.aiUsage.tokensToday, 200);
    assert.equal(bodyA.aiUsage.tokensInRange, 200);
    assert.equal(bodyA.aiUsage.repliesToday, 2);
    assert.equal(bodyA.aiUsage.repliesInRange, 2);
    assert.ok(typeof bodyA.aiUsage.model === "string" && bodyA.aiUsage.model.length > 0);
    assert.equal(typeof bodyA.unreadCount, "number");
    assert.equal(typeof bodyA.scheduledCount, "number");
    assert.equal(typeof bodyA.funnel?.scheduled, "number");
  });

  it("POST /api/leads/:id/toggle-crm-pause toggles leads.crm_paused and crm_contacts.crm_enabled", async () => {
    const { accountRepo, crmRepo, leadRepo } = await import("../dist/database/repositories.js");

    const acc = accountRepo.create("Toggle CRM Contract");
    const nonCrmLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111999001@s.whatsapp.net",
      phone: "628111999001",
      pushName: "Non CRM",
    });
    const resNonCrm = await fetch(`${baseUrl}/api/leads/${nonCrmLead.id}/toggle-crm-pause`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(resNonCrm.status, 200);
    const bodyNonCrm = await resNonCrm.json();
    assert.equal(bodyNonCrm.paused, true);
    assert.equal(bodyNonCrm.lead.crm_paused, 1);

    const crmLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111999002@s.whatsapp.net",
      phone: "628111999002",
      pushName: "CRM User",
    });
    crmRepo.upsertFromOrder({
      accountId: acc.id,
      leadId: crmLead.id,
      phone: crmLead.phone,
      name: "CRM User",
    });

    const resPause = await fetch(`${baseUrl}/api/leads/${crmLead.id}/toggle-crm-pause`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(resPause.status, 200);
    const bodyPause = await resPause.json();
    assert.equal(bodyPause.paused, true);
    assert.equal(bodyPause.lead.crm_paused, 1);
    assert.equal(bodyPause.contact.crm_enabled, 0);

    const resResume = await fetch(`${baseUrl}/api/leads/${crmLead.id}/toggle-crm-pause`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(resResume.status, 200);
    const bodyResume = await resResume.json();
    assert.equal(bodyResume.paused, false);
    assert.equal(bodyResume.lead.crm_paused, 0);
    assert.equal(bodyResume.contact.crm_enabled, 1);
  });

  it("POST /api/backup/restore-full restores full ZIP backup and /restore-config-zip rejects full backup ZIP clearly", async () => {
    const { createBackupZipBuffer } = await import("../dist/utils/backup.js");
    const { leadRepo } = await import("../dist/database/repositories.js");

    // Seed a recognizable lead before creating full backup
    const seeded = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "6281999888777@s.whatsapp.net",
      phone: "6281999888777",
      pushName: "Backup Seed Lead",
    });
    const { buffer } = createBackupZipBuffer(false);

    // 1. Uploading Full Backup ZIP to /restore-config-zip must return 400 with clear guidance
    const formWrong = new FormData();
    formWrong.append("file", new Blob([buffer], { type: "application/zip" }), "full-backup.zip");
    const resWrong = await fetch(`${baseUrl}/api/backup/restore-config-zip?accountId=1`, {
      method: "POST",
      body: formWrong,
    });
    assert.equal(resWrong.status, 400);
    const bodyWrong = await resWrong.json();
    assert.ok(String(bodyWrong.error || "").includes("Restore Full"));

    // 2. Uploading Full Backup ZIP to /restore-full restores data/bot.db cleanly
    const formFull = new FormData();
    formFull.append("file", new Blob([buffer], { type: "application/zip" }), "full-backup.zip");
    const resFull = await fetch(`${baseUrl}/api/backup/restore-full?accountId=1`, {
      method: "POST",
      body: formFull,
    });
    assert.equal(resFull.status, 200);
    const bodyFull = await resFull.json();
    assert.equal(bodyFull.ok, true);
    assert.ok(bodyFull.dbSizeBytes > 0);
    assert.equal(leadRepo.findById(seeded.id)?.phone, "6281999888777");

    // 3. Chunked upload (/restore-full/chunk + /restore-full/commit) works for multi-part >1GB-ready flow
    const half = Math.floor(buffer.length / 2);
    const uploadId = "test-chunked-1234";
    for (let i = 0; i < 2; i++) {
      const slice = i === 0 ? buffer.subarray(0, half) : buffer.subarray(half);
      const fd = new FormData();
      fd.append("uploadId", uploadId);
      fd.append("chunkIndex", String(i));
      fd.append("totalChunks", "2");
      fd.append("file", new Blob([slice], { type: "application/octet-stream" }), `part-${i}`);
      const resChunk = await fetch(`${baseUrl}/api/backup/restore-full/chunk?accountId=1`, {
        method: "POST",
        body: fd,
      });
      assert.equal(resChunk.status, 200);
    }
    const resCommit = await fetch(`${baseUrl}/api/backup/restore-full/commit?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uploadId }),
    });
    assert.equal(resCommit.status, 200);
    const bodyCommit = await resCommit.json();
    assert.equal(bodyCommit.ok, true);
    assert.ok(bodyCommit.dbSizeBytes > 0);
  });

  it("GET /api/storage/overview, cleanup endpoints, optimize-db, and PUT /api/storage/config", async () => {
    const resOverview = await fetch(`${baseUrl}/api/storage/overview`);
    assert.equal(resOverview.status, 200);
    const overview = await resOverview.json();
    assert.equal(typeof overview.disk?.supported, "boolean");
    assert.equal(typeof overview.database?.totalBytes, "number");
    assert.equal(typeof overview.media?.protectedCount, "number");

    const resInvalid = await fetch(`${baseUrl}/api/storage/cleanup-media`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "invalid_mode" }),
    });
    assert.equal(resInvalid.status, 400);

    const resDry = await fetch(`${baseUrl}/api/storage/cleanup-media`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "older_than_days", days: 30, dryRun: true }),
    });
    assert.equal(resDry.status, 200);
    const dryBody = await resDry.json();
    assert.equal(dryBody.dryRun, true);

    const resOpt = await fetch(`${baseUrl}/api/storage/optimize-db`, { method: "POST" });
    assert.equal(resOpt.status, 200);
    const optBody = await resOpt.json();
    assert.equal(optBody.ok, true);

    const resCfg = await fetch(`${baseUrl}/api/storage/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        autoCleanupEnabled: true,
        mediaRetentionDays: 21,
        logsRetentionDays: 7,
        emergencyThresholdPercent: 80,
        maxIncomingMediaMb: 15,
      }),
    });
    assert.equal(resCfg.status, 200);
    const cfgBody = await resCfg.json();
    assert.equal(cfgBody.ok, true);
    assert.equal(cfgBody.overview.config.autoCleanupEnabled, true);
    assert.equal(cfgBody.overview.config.mediaRetentionDays, 21);
    assert.equal(cfgBody.overview.config.logsRetentionDays, 7);
    assert.equal(cfgBody.overview.config.emergencyThresholdPercent, 80);
    assert.equal(cfgBody.overview.config.maxIncomingMediaMb, 15);
  });

  it("POST /api/leads/:id/forward-messages validates payload, enforces account isolation, and forwards messages", async () => {
    const srcLead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628111555001@s.whatsapp.net",
      phone: "628111555001",
      pushName: "Src Lead",
    });
    const dstLead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628111555002@s.whatsapp.net",
      phone: "628111555002",
      pushName: "Dst Lead",
    });
    const foreignLead = leadRepo.upsertFromIncoming({
      accountId: 2,
      jid: "628111555003@s.whatsapp.net",
      phone: "628111555003",
      pushName: "Foreign Lead",
    });

    const msg = messageRepo.create({
      accountId: 1,
      leadId: srcLead.id,
      direction: "inbound",
      senderType: "customer",
      messageType: "text",
      content: "Halo, ini pesan untuk diteruskan",
    });

    const resEmpty = await fetch(`${baseUrl}/api/leads/${srcLead.id}/forward-messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageIds: [], targetLeadIds: [] }),
    });
    assert.equal(resEmpty.status, 400);

    const resForeign = await fetch(`${baseUrl}/api/leads/${srcLead.id}/forward-messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageIds: [msg.id], targetLeadIds: [foreignLead.id] }),
    });
    assert.equal(resForeign.status, 404);

    // Stub outbound transport to verify forwarding without live WA socket
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");
    const sent = [];
    setOutboundTestTransport(async (event) => {
      sent.push(event);
      return `fwd-${sent.length}`;
    });
    try {
      const resOk = await fetch(`${baseUrl}/api/leads/${srcLead.id}/forward-messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageIds: [msg.id], targetLeadIds: [dstLead.id] }),
      });
      assert.equal(resOk.status, 200);
      const bodyOk = await resOk.json();
      assert.equal(bodyOk.ok, true);
      assert.equal(bodyOk.forwardedCount, 1);
      assert.equal(bodyOk.targetCount, 1);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].jid, dstLead.jid);
      assert.equal(sent[0].text, "Halo, ini pesan untuk diteruskan");
    } finally {
      setOutboundTestTransport(null);
    }
  });

  it("POST /api/leads/:id/typing validates lead and returns ok", async () => {
    const resMissing = await fetch(`${baseUrl}/api/leads/999999/typing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isTyping: true }),
    });
    assert.equal(resMissing.status, 404);

    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628111555099@s.whatsapp.net",
      phone: "628111555099",
      pushName: "Typing Test",
    });
    const resOk = await fetch(`${baseUrl}/api/leads/${lead.id}/typing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isTyping: true }),
    });
    assert.equal(resOk.status, 200);
    const body = await resOk.json();
    assert.equal(body.ok, true);
  });

  it("PATCH /api/leads/:id/status supports SCHEDULED and PATCH /api/leads/:id/profile updates notes while preserving labels", async () => {
    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628111555123@s.whatsapp.net",
      phone: "628111555123",
      pushName: "Scheduled Order",
    });
    labelRepo.upsert({ id: "sched-lbl", name: "Order baru", color: 1, accountId: 1 });
    labelRepo.attachToLead(lead.id, "sched-lbl", 1);

    const resStatus = await fetch(`${baseUrl}/api/leads/${lead.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "SCHEDULED" }),
    });
    assert.equal(resStatus.status, 200);
    const statusBody = await resStatus.json();
    assert.equal(statusBody.lead.status, "SCHEDULED");

    const { evaluateLeadPolicy } = await import("../dist/automation/policyGate.js");
    const policy = evaluateLeadPolicy(1, statusBody.lead);
    assert.equal(policy.canSendScheduledFollowUp, false);
    assert.equal(policy.followUpBlockReason, "status_SCHEDULED");

    const resNote = await fetch(`${baseUrl}/api/leads/${lead.id}/profile`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes: "Kirim Sabtu jam 09.00, 2 cup" }),
    });
    assert.equal(resNote.status, 200);
    const noteBody = await resNote.json();
    assert.equal(noteBody.lead.notes, "Kirim Sabtu jam 09.00, 2 cup");
    assert.ok(Array.isArray(noteBody.lead.labels) && noteBody.lead.labels.length === 1);
  });

  it("POST /api/leads/import validates payload, normalizes phones, imports/updates with account isolation", async () => {
    const resEmpty = await fetch(`${baseUrl}/api/leads/import?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contacts: [] }),
    });
    assert.equal(resEmpty.status, 400);

    const resOk = await fetch(`${baseUrl}/api/leads/import?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contacts: [
          { name: "Import Satu", phone: "081234500111", city: "Jakarta", notes: "VIP" },
          { name: "Import Invalid", phone: "123" },
        ],
      }),
    });
    assert.equal(resOk.status, 200);
    const bodyOk = await resOk.json();
    assert.equal(bodyOk.ok, true);
    assert.equal(bodyOk.importedCount, 1);
    assert.equal(bodyOk.skippedCount, 1);

    const imported = leadRepo.findByPhone("6281234500111", 1);
    assert.ok(imported);
    assert.equal(imported.custom_name, "Import Satu");
    assert.equal(imported.city, "Jakarta");
    assert.equal(imported.notes, "VIP");
    assert.equal(leadRepo.findByPhone("6281234500111", 2), undefined);
  });

  it("GET /api/leads/export-txt respects active status filter and formats contacts", async () => {
    const res = await fetch(`${baseUrl}/api/leads/export-txt?accountId=1&status=ORDERED`);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes("6281234500111"), "Non-ORDERED imported lead must be excluded by status=ORDERED");

    const multiLabelRes = await fetch(`${baseUrl}/api/leads?accountId=1&labelId=lbl_a,lbl_b&compact=1`);
    assert.equal(multiLabelRes.status, 200);
    const multiLabelBody = await multiLabelRes.json();
    assert.ok(Array.isArray(multiLabelBody.leads));
  });

  it("Broadcast API endpoints validate input, manage queue state, and preserve broadcast channel tag", async () => {
    const statusRes = await fetch(`${baseUrl}/api/broadcast/status?accountId=1`);
    assert.equal(statusRes.status, 200);
    const initial = await statusRes.json();
    assert.equal(initial.status, "idle");

    const badStart = await fetch(`${baseUrl}/api/broadcast/start?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Empty", message: "", recipients: [] }),
    });
    assert.equal(badStart.status, 400);

    const startRes = await fetch(`${baseUrl}/api/broadcast/start?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Promo Tes",
        message: "Halo {nama}",
        replyMode: "admin",
        delayMinSec: 10,
        delayMaxSec: 12,
        recipients: [
          { name: "Budi", phone: "0812345998877" },
          { name: "Ani", phone: "0812345998878" },
        ],
      }),
    });
    const startedText = await startRes.text();
    assert.equal(startRes.status, 200, `startRes failed: ${startedText}`);
    const started = JSON.parse(startedText);
    assert.equal(started.total, 2);
    assert.equal(started.replyMode, "admin");

    const stopRes = await fetch(`${baseUrl}/api/broadcast/stop?accountId=1`, { method: "POST" });
    assert.equal(stopRes.status, 200);
    const stopped = await stopRes.json();
    assert.equal(stopped.status, "stopped");

    const clearRes = await fetch(`${baseUrl}/api/broadcast/clear?accountId=1`, { method: "POST" });
    assert.equal(clearRes.status, 200);
    const cleared = await clearRes.json();
    assert.equal(cleared.status, "idle");

    const lead = leadRepo.findByPhone("6281234500111", 1);
    assert.ok(lead);
    const msg = messageRepo.create({
      accountId: 1,
      leadId: lead.id,
      senderType: "admin",
      content: "Pesan broadcast test",
      automationChannel: "broadcast",
    });
    const listRes = await fetch(`${baseUrl}/api/leads/${lead.id}/messages`);
    assert.equal(listRes.status, 200);
    const msgsBody = await listRes.json();
    const found = msgsBody.messages.find((m) => m.id === msg.id);
    assert.ok(found);
    assert.equal(found.automation_channel, "broadcast");
  });

  it("POST /api/leads/:id/orders with a different recipient phone keeps CRM anchored to lead WA phone without duplicating CRM", async () => {
    const { crmRepo, settingsRepo } = await import("../dist/database/repositories.js");
    const prevRequireLabel = settingsRepo.get("auto_crm_require_label", 1);
    settingsRepo.set("auto_crm_require_label", "", 1);
    try {
      const lead = leadRepo.upsertFromIncoming({
        accountId: 1,
        jid: "628158789004@s.whatsapp.net",
        phone: "628158789004",
        pushName: "Ibu Ellen",
      });
      const orderRes = await fetch(`${baseUrl}/api/leads/${lead.id}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerName: "Ibu Ellen",
          phone: "081511555570",
          address: "Jl. Mawar No 5",
          itemsSummary: "2 Cup",
        }),
      });
      assert.equal(orderRes.status, 200);
      const { order } = await orderRes.json();
      assert.equal(order.phone, "081511555570");

      assert.equal(crmRepo.findByPhone("6281511555570", 1), undefined);
      const primaryCrm = crmRepo.findByPhone("628158789004", 1);
      assert.ok(primaryCrm);
      assert.equal(primaryCrm.lead_id, lead.id);
    } finally {
      settingsRepo.set("auto_crm_require_label", prevRequireLabel ?? "", 1);
    }
  });
});
