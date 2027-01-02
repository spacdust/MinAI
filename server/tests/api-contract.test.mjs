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
    assert.equal(body2.settings.inbox_confirm_pause_toggle, "true");

    // Toggle inbox_confirm_pause_toggle off on account 1 while account 2 keeps default "true"
    const res3 = await fetch(`${baseUrl}/api/settings?accountId=1`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: { inbox_confirm_pause_toggle: "false" } }),
    });
    assert.equal(res3.status, 200);
    const body3 = await res3.json();
    assert.equal(body3.settings.inbox_confirm_pause_toggle, "false");

    const res2After = await fetch(`${baseUrl}/api/settings?accountId=2`, { method: "GET" });
    assert.equal((await res2After.json()).settings.inbox_confirm_pause_toggle, "true");

    // Restore account 1 defaults
    await fetch(`${baseUrl}/api/settings?accountId=1`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        settings: {
          bot_enabled: "true",
          crm_ai_enabled: "true",
          inbox_confirm_pause_toggle: "true",
        },
      }),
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
    const cs2 = crmRepo.findByPhone("628199000777", accId);
    assert.ok(cs2);
    assert.equal(cs2.crm_step, 7);
    assert.equal(cs2.last_order_at, "2026-10-24 00:00:00");

    // 400 on invalid last_order_at in PATCH
    const badPatch = await fetch(`${baseUrl}/api/crm/contacts/${cs2.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ crm_step: 5, last_order_at: "bukan-tanggal" }),
    });
    assert.equal(badPatch.status, 400);

    // 200 on valid last_order_at in PATCH (does not overwrite with datetime('now'))
    const okPatch = await fetch(`${baseUrl}/api/crm/contacts/${cs2.id}`, {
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
      costUsd: 0.0009,
    });
    messageRepo.create({
      accountId: accA.id,
      leadId: leadA.id,
      waMessageId: "AI-TOK-2",
      senderType: "bot",
      messageType: "text",
      content: "Silakan dipesan",
      tokensUsed: 80,
      costUsd: 0.0006,
    });
    messageRepo.create({
      accountId: accB.id,
      leadId: leadB.id,
      waMessageId: "AI-TOK-B1",
      senderType: "bot",
      messageType: "text",
      content: "Halo akun B",
      tokensUsed: 500,
      costUsd: 0.005,
    });

    const resA = await fetch(`${baseUrl}/api/stats?accountId=${accA.id}&dateRange=today`);
    assert.equal(resA.status, 200);
    const bodyA = await resA.json();
    assert.ok(bodyA.aiUsage, "aiUsage should exist in /api/stats");
    assert.equal(bodyA.aiUsage.tokensToday, 200);
    assert.equal(bodyA.aiUsage.tokensInRange, 200);
    assert.ok(Math.abs(bodyA.aiUsage.costUsdToday - 0.0015) < 1e-9);
    assert.ok(Math.abs(bodyA.aiUsage.costUsdInRange - 0.0015) < 1e-9);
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
    assert.ok(overview.breakdown, "breakdown should exist on /api/storage/overview");
    assert.equal(typeof overview.breakdown.systemBytes, "number");
    assert.ok(Array.isArray(overview.breakdown.instances));
    assert.ok(overview.breakdown.instances.some((inst) => inst.isCurrent));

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

    const resInvalidScope = await fetch(`${baseUrl}/api/data/clear-preview?scope=invalid_scope`);
    assert.equal(resInvalidScope.status, 400);
    const resPreview = await fetch(`${baseUrl}/api/data/clear-preview?scope=non_crm`);
    assert.equal(resPreview.status, 200);
    const previewBody = await resPreview.json();
    assert.equal(previewBody.ok, true);
    assert.equal(previewBody.scope, "non_crm");
    assert.equal(typeof previewBody.leadsCount, "number");
    assert.equal(typeof previewBody.messagesCount, "number");
    assert.equal(typeof previewBody.protectedCrmCount, "number");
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

    const crmFilterRes = await fetch(`${baseUrl}/api/leads?accountId=1&crmOnly=true&compact=1`);
    assert.equal(crmFilterRes.status, 200);
    const crmFilterBody = await crmFilterRes.json();
    assert.ok(Array.isArray(crmFilterBody.leads));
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

  it("POST /api/broadcast/preview-targets filters by CRM layer, multi-status, labels, order & adSource, and /start persists scheduledAt in SQLite", async () => {
    const { accountRepo, crmRepo, labelRepo } = await import("../dist/database/repositories.js");
    const { broadcastManager } = await import("../dist/whatsapp/broadcastManager.js");
    const bcAcc = accountRepo.create("Broadcast Filter Acc").id;
    const otherAcc = accountRepo.create("Broadcast Other Acc").id;

    // Seed label
    labelRepo.upsert({ accountId: bcAcc, id: "lb-vip", name: "VIP Promo", color: 1 });
    labelRepo.upsert({ accountId: bcAcc, id: "lb-skip", name: "Jangan Ganggu", color: 2 });

    // Lead A: CRM step 3, ORDERED, VIP label, Non-FB Ads
    const leadA = leadRepo.upsertFromIncoming({
      accountId: bcAcc,
      jid: "628111000201@s.whatsapp.net",
      phone: "628111000201",
      pushName: "Pelanggan CRM L3",
      status: "ORDERED",
    });
    labelRepo.attachToLead(leadA.id, "lb-vip", bcAcc);
    crmRepo.upsertFromOrder({
      accountId: bcAcc,
      phone: "628111000201",
      name: "Pelanggan CRM L3",
      leadId: leadA.id,
      resetProgress: false,
    });
    const crmA = crmRepo.findByPhone("628111000201", bcAcc);
    assert.ok(crmA);
    crmRepo.update(crmA.id, { crm_step: 3 });

    // Lead B: CRM step 1, CLOSING, Non-FB Ads (should be excluded when minCrmLayer=2)
    const leadB = leadRepo.upsertFromIncoming({
      accountId: bcAcc,
      jid: "628111000202@s.whatsapp.net",
      phone: "628111000202",
      pushName: "Pelanggan CRM L1",
      status: "CLOSING",
    });
    crmRepo.upsertFromOrder({
      accountId: bcAcc,
      phone: "628111000202",
      name: "Pelanggan CRM L1",
      leadId: leadB.id,
      resetProgress: false,
    });
    const crmB = crmRepo.findByPhone("628111000202", bcAcc);
    assert.ok(crmB);
    crmRepo.update(crmB.id, { crm_step: 1 });

    // Lead C: WHITELIST + Group + other account (must always be excluded)
    leadRepo.upsertFromIncoming({
      accountId: bcAcc,
      jid: "628111000203@s.whatsapp.net",
      phone: "628111000203",
      pushName: "Whitelist Admin",
      status: "WHITELIST",
    });
    leadRepo.upsertFromIncoming({
      accountId: bcAcc,
      jid: "120363999000111222@g.us",
      phone: "120363999000111222",
      pushName: "Grup Broadcast",
      status: "NEW_LEAD",
    });
    leadRepo.upsertFromIncoming({
      accountId: otherAcc,
      jid: "628111000204@s.whatsapp.net",
      phone: "628111000204",
      pushName: "Other Account Lead",
      status: "ORDERED",
    });

    // 1. minCrmLayer=2 only returns Lead A even if statuses tries to include WHITELIST
    const previewRes = await fetch(`${baseUrl}/api/broadcast/preview-targets?accountId=${bcAcc}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        crmFilter: "only",
        minCrmLayer: 2,
        statuses: ["ORDERED", "CLOSING", "WHITELIST"],
        labelIds: ["lb-vip"],
        excludeLabelIds: ["lb-skip"],
      }),
    });
    assert.equal(previewRes.status, 200);
    const previewBody = await previewRes.json();
    assert.equal(previewBody.totalMatched, 1);
    assert.equal(previewBody.recipients[0].phone, "628111000201");
    assert.equal(previewBody.recipients[0].crmStep, 3);

    // 2. Assign exclude label to Lead A -> now excluded, and verify NONE ("Tanpa Label") include/exclude filters
    labelRepo.attachToLead(leadA.id, "lb-skip", bcAcc);
    const excludedRes = await fetch(`${baseUrl}/api/broadcast/preview-targets?accountId=${bcAcc}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        crmFilter: "only",
        minCrmLayer: 2,
        excludeLabelIds: ["lb-skip"],
      }),
    });
    assert.equal(excludedRes.status, 200);
    const excludedBody = await excludedRes.json();
    assert.equal(excludedBody.totalMatched, 0);

    const leadUnlabeled = leadRepo.upsertFromIncoming({
      accountId: bcAcc,
      jid: "628111000205@s.whatsapp.net",
      phone: "628111000205",
      pushName: "Tanpa Label Lead",
      status: "NEW_LEAD",
    });
    assert.ok(leadUnlabeled.id > 0);
    const noneOnlyRes = await fetch(`${baseUrl}/api/broadcast/preview-targets?accountId=${bcAcc}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        labelIds: ["NONE"],
      }),
    });
    assert.equal(noneOnlyRes.status, 200);
    const noneOnlyBody = await noneOnlyRes.json();
    assert.equal(noneOnlyBody.recipients.some((r) => r.phone === "628111000205"), true);
    assert.equal(noneOnlyBody.recipients.some((r) => r.phone === "628111000201"), false);

    const excludeNoneRes = await fetch(`${baseUrl}/api/broadcast/preview-targets?accountId=${bcAcc}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        excludeLabelIds: ["NONE"],
      }),
    });
    assert.equal(excludeNoneRes.status, 200);
    const excludeNoneBody = await excludeNoneRes.json();
    assert.equal(excludeNoneBody.recipients.some((r) => r.phone === "628111000205"), false);
    assert.equal(excludeNoneBody.recipients.some((r) => r.phone === "628111000201"), true);

    // 3. Reject past scheduledAt with 400
    const pastIso = new Date(Date.now() - 10 * 60_000).toISOString();
    const badSched = await fetch(`${baseUrl}/api/broadcast/start?accountId=${bcAcc}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Jadwal Lama",
        message: "Halo {nama}",
        scheduledAt: pastIso,
        recipients: [{ name: "Lead A", phone: "628111000201" }],
      }),
    });
    assert.equal(badSched.status, 400);

    // 4. Multi-schedule: create 2 scheduled jobs (+2h and +1h), verify sorted order, reschedule & SQLite persistence
    const futureMs = Date.now() + 2 * 60 * 60_000;
    const futureIso = new Date(futureMs).toISOString();
    const schedRes = await fetch(`${baseUrl}/api/broadcast/start?accountId=${bcAcc}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Promo Terjadwal CRM",
        message: "Halo {nama} dari {cs}",
        delayMinSec: 10,
        delayMaxSec: 16,
        batchSize: 15,
        batchPauseSec: 45,
        scheduledAt: futureIso,
        recipients: [
          { name: "Pelanggan 1", phone: "628111000201" },
          { name: "Pelanggan 2", phone: "628111000202" },
        ],
      }),
    });
    assert.equal(schedRes.status, 200);
    const schedSnap = await schedRes.json();
    assert.equal(schedSnap.status, "scheduled");
    assert.equal(schedSnap.total, 2);
    assert.equal(schedSnap.scheduledJobs.length, 1);
    assert.equal(schedSnap.estimatedDurationMinSec, 10);
    assert.equal(schedSnap.estimatedDurationMaxSec, 16);
    assert.ok(Date.parse(schedSnap.estimatedFinishMinAt) > futureMs);

    // Add a 2nd scheduled campaign earlier (+1h) -> sorted first automatically
    const earlierMs = Date.now() + 60 * 60_000;
    const sched2Res = await fetch(`${baseUrl}/api/broadcast/start?accountId=${bcAcc}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Promo Lebih Awal",
        message: "Hai {nama}",
        scheduledAt: new Date(earlierMs).toISOString(),
        recipients: [{ name: "Pelanggan 1", phone: "628111000201" }],
      }),
    });
    assert.equal(sched2Res.status, 200);
    const sched2Snap = await sched2Res.json();
    assert.equal(sched2Snap.scheduledJobs.length, 2);
    assert.equal(sched2Snap.scheduledJobs[0].title, "Promo Lebih Awal");
    assert.equal(sched2Snap.scheduledJobs[1].title, "Promo Terjadwal CRM");

    // Simulate process restart by clearing in-memory cache and querying /status (hydrates both from SQLite)
    broadcastManager.resetMemoryForTest(bcAcc);
    const afterRestartRes = await fetch(`${baseUrl}/api/broadcast/status?accountId=${bcAcc}`);
    assert.equal(afterRestartRes.status, 200);
    const afterRestartSnap = await afterRestartRes.json();
    assert.equal(afterRestartSnap.status, "scheduled");
    assert.equal(afterRestartSnap.scheduledJobs.length, 2);
    assert.equal(afterRestartSnap.scheduledJobs[0].title, "Promo Lebih Awal");

    // Reschedule 1st job to +4h -> order swaps automatically
    const rescheduledIso = new Date(Date.now() + 4 * 60 * 60_000).toISOString();
    const reschedRes = await fetch(
      `${baseUrl}/api/broadcast/scheduled/${encodeURIComponent(afterRestartSnap.scheduledJobs[0].id)}?accountId=${bcAcc}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduledAt: rescheduledIso }),
      }
    );
    assert.equal(reschedRes.status, 200);
    const reschedSnap = await reschedRes.json();
    assert.equal(reschedSnap.scheduledJobs[0].title, "Promo Terjadwal CRM");
    assert.equal(reschedSnap.scheduledJobs[1].title, "Promo Lebih Awal");

    // Cancel specific job via DELETE /api/broadcast/scheduled/:id, then cancel remaining via /stop + /clear
    const delRes = await fetch(
      `${baseUrl}/api/broadcast/scheduled/${encodeURIComponent(reschedSnap.scheduledJobs[1].id)}?accountId=${bcAcc}`,
      { method: "DELETE" }
    );
    assert.equal(delRes.status, 200);
    const delSnap = await delRes.json();
    assert.equal(delSnap.scheduledJobs.length, 1);
    assert.equal(delSnap.history[0].status, "cancelled");
    assert.equal(delSnap.history[0].title, "Promo Lebih Awal");

    const cancelRes = await fetch(`${baseUrl}/api/broadcast/stop?accountId=${bcAcc}`, { method: "POST" });
    assert.equal(cancelRes.status, 200);
    const cancelSnap = await cancelRes.json();
    assert.equal(cancelSnap.status, "stopped");
    assert.equal(cancelSnap.scheduledJobs.length, 0);
    assert.equal(cancelSnap.history[0].status, "cancelled");
    assert.equal(cancelSnap.history[0].title, "Promo Terjadwal CRM");
    const clearSchedRes = await fetch(`${baseUrl}/api/broadcast/clear?accountId=${bcAcc}`, { method: "POST" });
    assert.equal(clearSchedRes.status, 200);
    assert.equal((await clearSchedRes.json()).status, "idle");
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

  it("GET & POST /api/whatsapp/engine validate payloads, preserve account isolation, and persist engine preference", async () => {
    const { accountRepo } = await import("../dist/database/repositories.js");
    const accA = accountRepo.create("Engine Acc A").id;
    const accB = accountRepo.create("Engine Acc B").id;

    const getRes = await fetch(`${baseUrl}/api/whatsapp/engine?accountId=${accA}`);
    assert.equal(getRes.status, 200);
    const engineData = await getRes.json();
    assert.equal(engineData.accountId, accA);
    assert.equal(typeof engineData.whatsmeowReady, "boolean");
    assert.ok(["whatsmeow", "baileys"].includes(engineData.effectiveEngine));

    const bad400 = await fetch(`${baseUrl}/api/whatsapp/engine`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: accA, engine: "invalid_engine", reconnect: false }),
    });
    assert.equal(bad400.status, 400);

    const missing404 = await fetch(`${baseUrl}/api/whatsapp/engine`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: 999999, engine: "baileys", reconnect: false }),
    });
    assert.equal(missing404.status, 404);

    const switchB = await fetch(`${baseUrl}/api/whatsapp/engine`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: accB, engine: "baileys", reconnect: false }),
    });
    assert.equal(switchB.status, 200);
    const swBody = await switchB.json();
    assert.equal(swBody.configuredEngine, "baileys");
    assert.equal(swBody.effectiveEngine, "baileys");

    // Verify Account A remained isolated from Account B's switch
    const afterA = await fetch(`${baseUrl}/api/whatsapp/engine?accountId=${accA}`).then((r) => r.json());
    const afterB = await fetch(`${baseUrl}/api/whatsapp/engine?accountId=${accB}`).then((r) => r.json());
    assert.equal(afterB.configuredEngine, "baileys");
    assert.notEqual(afterA.configuredEngine, "baileys");

    // Lock invariant: switching engine while WA is connected must be rejected with 409
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");
    const rtA = getRuntime(accA);
    rtA.state.status = "connected";
    rtA.state.engine = afterA.effectiveEngine;
    try {
      const targetOther = afterA.effectiveEngine === "whatsmeow" ? "baileys" : "whatsmeow";
      const locked409 = await fetch(`${baseUrl}/api/whatsapp/engine`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: accA, engine: targetOther, reconnect: false }),
      });
      assert.equal(locked409.status, 409);

      // Once disconnected / logged out, switching is allowed again
      rtA.state.status = "disconnected";
      const unlocked200 = await fetch(`${baseUrl}/api/whatsapp/engine`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: accA, engine: "baileys", reconnect: false }),
      });
      assert.equal(unlocked200.status, 200);
    } finally {
      rtA.state.status = "disconnected";
    }
  });

  it("GET /api/system/update-progress & update-status reflect live persisted progress across refreshes", async () => {
    const prevProgFile = process.env.UPDATE_PROGRESS_FILE;
    const tmpProgFile = path.join(tmpDir, "api-update-progress.json");
    process.env.UPDATE_PROGRESS_FILE = tmpProgFile;
    try {
      const idleRes = await fetch(`${baseUrl}/api/system/update-progress`);
      assert.equal(idleRes.status, 200);
      const idleData = await idleRes.json();
      assert.equal(idleData.active, false);
      assert.equal(idleData.phase, "idle");

      const { writeUpdateProgress } = await import("../dist/utils/autoUpdater.js");
      writeUpdateProgress({
        active: true,
        trigger: "manual",
        phase: "building_client",
        step: 3,
        progress: 56,
        label: "Membangun antarmuka dashboard (client)...",
        detail: "vite build",
        fromCommit: "111aaaa",
        targetCommit: "222bbbb",
      });

      const activeRes = await fetch(`${baseUrl}/api/system/update-progress`);
      assert.equal(activeRes.status, 200);
      const activeData = await activeRes.json();
      assert.equal(activeData.active, true);
      assert.equal(activeData.phase, "building_client");
      assert.equal(activeData.step, 3);
      assert.equal(activeData.progress, 56);
      assert.equal(activeData.fromCommit, "111aaaa");
      assert.equal(activeData.targetCommit, "222bbbb");

      const statusRes = await fetch(`${baseUrl}/api/system/update-status`);
      assert.equal(statusRes.status, 200);
      const statusData = await statusRes.json();
      assert.equal(statusData.activeUpdate?.phase, "building_client");
      assert.equal(statusData.activeUpdate?.progress, 56);
    } finally {
      if (prevProgFile === undefined) delete process.env.UPDATE_PROGRESS_FILE;
      else process.env.UPDATE_PROGRESS_FILE = prevProgFile;
    }
  });

  it("isolates session cookies per user+port so multi-tab & cross-port logins never overwrite each other", async () => {
    const { env } = await import("../dist/config/env.js");
    const { getSessionCookieName, verifySessionCookie } = await import("../dist/api/auth.js");
    const prevUser = env.authUser;
    const prevPass = env.authPass;
    const prevPort = env.port;

    try {
      // Simulate instance 1: cs1 on port 3001
      env.authUser = "cs1";
      env.authPass = "pass-cs1";
      env.port = 3001;
      const cookieCs1 = getSessionCookieName();
      assert.equal(cookieCs1, "minai_session_cs1_3001");

      const loginCs1 = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "cs1", password: "pass-cs1" }),
      });
      assert.equal(loginCs1.status, 200);
      const setCookieCs1 = loginCs1.headers.get("set-cookie") || "";
      assert.ok(setCookieCs1.startsWith(`${cookieCs1}=`), `Expected cookie ${cookieCs1}, got: ${setCookieCs1}`);
      const pairCs1 = setCookieCs1.split(";")[0];

      // Simulate instance 2: cs2 on port 3002 in the SAME browser cookie jar
      env.authUser = "cs2";
      env.authPass = "pass-cs2";
      env.port = 3002;
      const cookieCs2 = getSessionCookieName();
      assert.equal(cookieCs2, "minai_session_cs2_3002");
      assert.notEqual(cookieCs2, cookieCs1);

      const loginCs2 = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "cs2", password: "pass-cs2" }),
      });
      assert.equal(loginCs2.status, 200);
      const setCookieCs2 = loginCs2.headers.get("set-cookie") || "";
      const pairCs2 = setCookieCs2.split(";")[0];

      const combinedBrowserCookies = `${pairCs1}; ${pairCs2}`;

      // cs2 remains valid with combined cookie jar
      assert.deepEqual(verifySessionCookie(combinedBrowserCookies), { valid: true, username: "cs2" });

      // Logout on cs2 only expires minai_session_cs2_3002, never minai_session_cs1_3001
      const logoutCs2 = await fetch(`${baseUrl}/api/auth/logout`, { method: "POST" });
      assert.ok((logoutCs2.headers.get("set-cookie") || "").startsWith(`${cookieCs2}=;`), "Logout must only clear current instance cookie");

      // Switch context back to cs1 with combined cookie jar (as Chrome sends all IP cookies to :8081)
      env.authUser = "cs1";
      env.authPass = "pass-cs1";
      env.port = 3001;
      assert.deepEqual(verifySessionCookie(combinedBrowserCookies), { valid: true, username: "cs1" });
    } finally {
      env.authUser = prevUser;
      env.authPass = prevPass;
      env.port = prevPort;
    }
  });

  it("supports cursor-based older message pagination via GET /api/leads/:id/messages?limit=&beforeId= for busy groups", async () => {
    const groupLead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "120363499999999999@g.us",
      phone: "120363499999999999",
      pushName: "Grup Ramai E2E",
    });
    const createdIds = [];
    for (let i = 1; i <= 165; i++) {
      const m = messageRepo.create({
        accountId: 1,
        leadId: groupLead.id,
        waMessageId: `grp-msg-${i}`,
        senderType: "customer",
        content: `Closing #${i}`,
      });
      createdIds.push(m.id);
    }

    const headRes = await fetch(`${baseUrl}/api/leads/${groupLead.id}/messages`);
    assert.equal(headRes.status, 200);
    const headBody = await headRes.json();
    assert.equal(headBody.messages.length, 150);
    assert.equal(headBody.hasMore, true);
    assert.equal(headBody.total, 165);
    assert.equal(headBody.messages[0].content, "Closing #16");
    assert.equal(headBody.messages[149].content, "Closing #165");

    const olderRes = await fetch(
      `${baseUrl}/api/leads/${groupLead.id}/messages?limit=150&beforeId=${headBody.messages[0].id}`
    );
    assert.equal(olderRes.status, 200);
    const olderBody = await olderRes.json();
    assert.equal(olderBody.messages.length, 15);
    assert.equal(olderBody.hasMore, false);
    assert.equal(olderBody.total, 165);
    assert.equal(olderBody.messages[0].content, "Closing #1");
    assert.equal(olderBody.messages[14].content, "Closing #15");
  });

  it("GET /api/queue/status returns lightweight queue + wave state and POST /api/queue/skip-wave-pause clears pause", async () => {
    const res = await fetch(`${baseUrl}/api/queue/status?accountId=1`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.accountId, 1);
    assert.equal(typeof body.isDraining, "boolean");
    assert.ok(["idle", "cooldown", "wave_pause", "executing"].includes(body.waitingReason));
    assert.equal(typeof body.counts.aiReply, "number");
    assert.equal(typeof body.counts.followUp, "number");
    assert.equal(typeof body.counts.crm, "number");
    assert.equal(typeof body.wave.batchSize, "number");
    assert.ok(Array.isArray(body.upcoming));
    assert.ok(body.broadcast);

    const skipRes = await fetch(`${baseUrl}/api/queue/skip-wave-pause?accountId=1`, {
      method: "POST",
    });
    assert.equal(skipRes.status, 200);
    const skipBody = await skipRes.json();
    assert.equal(skipBody.ok, true);
    assert.equal(skipBody.wave.pauseRemainingMs, 0);

    // Sync upcoming limit to background_batch_size=20 when >15 items queued
    const { clearAccountQueue, enqueueFollowUp } = await import("../dist/whatsapp/sendQueue.js");
    settingsRepo.set("background_batch_size", "20", 1);
    let releaseQueueGate;
    const queueGate = new Promise((r) => {
      releaseQueueGate = r;
    });
    try {
      const pendingPromises = [];
      for (let i = 1; i <= 21; i++) {
        pendingPromises.push(
          enqueueFollowUp(() => queueGate, 1, {
            phone: `628199000${String(i).padStart(2, "0")}`,
            label: `Lead Queue ${i}`,
            detail: "Follow-Up Layer #1",
          })
        );
      }
      await new Promise((r) => setTimeout(r, 20));
      const res20 = await fetch(`${baseUrl}/api/queue/status?accountId=1`);
      assert.equal(res20.status, 200);
      const body20 = await res20.json();
      assert.equal(body20.wave.batchSize, 20);
      assert.equal(body20.counts.followUp + (body20.active ? 1 : 0), 21);
      assert.equal(body20.upcoming.length, 20, "GET /api/queue/status must return 20 upcoming items when background_batch_size=20");
      releaseQueueGate?.();
      clearAccountQueue(1);
      await Promise.allSettled(pendingPromises);
    } finally {
      settingsRepo.set("background_batch_size", "15", 1);
      releaseQueueGate?.();
      clearAccountQueue(1);
    }
  });

  it("POST /api/broadcast/start stores promo catalog metadata, validates promoExpiresAt, and exposes in snapshot", async () => {
    const profiles = [
      {
        id: "promo-api-1",
        name: "Promo Weekend API",
        enabled: true,
        labelMode: "all",
        labelIds: [],
        crmFilter: "all",
        minCrmLayer: 0,
        validityMode: "duration_hours",
        defaultUntilAt: null,
        defaultDurationHours: 24,
        catalogMarkdown: "# Promo\n### 1. Montong Weekend\n- 1 Cup | Rp 95.000",
        aiGuideline: "Default weekend guideline",
        broadcastCaption: "Halo Kak {nama}, promo weekend s/d {promo_sampai}!",
      },
    ];
    await fetch(`${baseUrl}/api/settings?accountId=1`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        settings: {
          broadcast_promo_catalog_rules_json: JSON.stringify(profiles),
          broadcast_promo_catalog_enabled: "true",
          broadcast_presets_json: JSON.stringify([
            {
              id: "preset-api-1",
              name: "Preset Weekend",
              updatedAt: new Date().toISOString(),
              targetMode: "filter",
              selectedPromoId: "promo-api-1",
            },
          ]),
          broadcast_last_config_json: JSON.stringify({ replyMode: "ai", delaySeconds: 15 }),
        },
      }),
    });

    const settingsAcc1 = await (await fetch(`${baseUrl}/api/settings?accountId=1`)).json();
    const settingsAcc2 = await (await fetch(`${baseUrl}/api/settings?accountId=2`)).json();
    assert.equal(settingsAcc1.settings.broadcast_presets_json.includes("Preset Weekend"), true);
    assert.equal(settingsAcc2.settings.broadcast_presets_json ?? "[]", "[]");

    const futureStartIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    // 400 when validityMode is until_datetime without valid promoExpiresAt
    const badPromoRes = await fetch(`${baseUrl}/api/broadcast/start?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Promo Invalid Date",
        message: "Halo {nama}",
        promoCatalogId: "promo-api-1",
        promoValidityMode: "until_datetime",
        promoExpiresAt: "not-a-date",
        scheduledAt: futureStartIso,
        recipients: [{ name: "Test", phone: "628111999888" }],
      }),
    });
    assert.equal(badPromoRes.status, 400);

    // 200 when scheduled with duration_hours & omits message -> resolves profile broadcastCaption automatically
    const okRes = await fetch(`${baseUrl}/api/broadcast/start?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Promo Weekend Campaign",
        message: "",
        replyMode: "ai",
        promoCatalogId: "promo-api-1",
        promoValidityMode: "duration_hours",
        promoDurationHours: 12,
        promoAiGuideline: "Berlaku 12 jam khusus campaign ini",
        scheduledAt: futureStartIso,
        recipients: [{ name: "Test Promo", phone: "628111999888" }],
      }),
    });
    assert.equal(okRes.status, 200);
    const snap = await okRes.json();
    const job = snap.scheduledJobs.find((j) => j.title === "Promo Weekend Campaign");
    assert.ok(job, "Expected scheduled promo broadcast job in snapshot");
    assert.equal(job.promoCatalogId, "promo-api-1");
    assert.equal(job.promoCatalogName, "Promo Weekend API");
    assert.equal(job.messageTemplate, "Halo Kak {nama}, promo weekend s/d {promo_sampai}!");
    assert.equal(job.promoValidityMode, "duration_hours");
    assert.equal(job.promoDurationHours, 12);
    assert.equal(job.promoAiGuideline, "Berlaku 12 jam khusus campaign ini");

    // Clean up scheduled broadcast job
    const cancelRes = await fetch(`${baseUrl}/api/broadcast/scheduled/${job.id}?accountId=1`, {
      method: "DELETE",
    });
    assert.equal(cancelRes.status, 200);

    // Verify POST /api/broadcast/preview-targets supports replyFilter, interestFilter, & excludeOutsideJabodetabek with account isolation
    const jaboLead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628123000111@s.whatsapp.net",
      phone: "628123000111",
      pushName: "Jabo Prospect",
      status: "INTERESTED",
    });
    messageRepo.create({
      leadId: jaboLead.id,
      accountId: 1,
      senderType: "customer",
      messageType: "text",
      content: "Mau order 2 cup ke Depok",
    });
    messageRepo.create({
      leadId: jaboLead.id,
      accountId: 1,
      senderType: "customer",
      messageType: "text",
      content: "Ongkir berapa?",
    });

    const bandungLead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628123000222@s.whatsapp.net",
      phone: "628123000222",
      pushName: "Bandung Prospect",
      status: "INTERESTED",
    });
    messageRepo.create({
      leadId: bandungLead.id,
      accountId: 1,
      senderType: "customer",
      messageType: "text",
      content: "Mau pesan ke Bandung",
    });
    messageRepo.create({
      leadId: bandungLead.id,
      accountId: 1,
      senderType: "customer",
      messageType: "text",
      content: "Bisa ya?",
    });

    const smartPreviewRes = await fetch(`${baseUrl}/api/broadcast/preview-targets?accountId=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        replyFilter: "replied_never_ordered",
        interestFilter: "interested_not_closed",
        excludeOutsideJabodetabek: true,
      }),
    });
    assert.equal(smartPreviewRes.status, 200);
    const smartPreviewData = await smartPreviewRes.json();
    const smartPhones = smartPreviewData.recipients.map((r) => r.phone);
    assert.equal(smartPhones.includes("628123000111"), true);
    assert.equal(smartPhones.includes("628123000222"), false);

    const acc2PreviewRes = await fetch(`${baseUrl}/api/broadcast/preview-targets?accountId=2`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        replyFilter: "replied_never_ordered",
        interestFilter: "interested_not_closed",
        excludeOutsideJabodetabek: true,
      }),
    });
    assert.equal(acc2PreviewRes.status, 200);
    const acc2PreviewData = await acc2PreviewRes.json();
    assert.equal(
      acc2PreviewData.recipients.some((r) => r.phone === "628123000111"),
      false
    );
  });

  it("GET /api/queue/status computes dynamic overall finish estimate based on switches, delays, and queued/broadcast items", async () => {
    const { enqueueFollowUp, enqueueCrm } = await import("../dist/whatsapp/sendQueue.js");
    settingsRepo.set("send_cooldown_enabled", "true", 1);
    settingsRepo.set("send_cooldown_seconds", "3", 1);
    settingsRepo.set("followup_cooldown_seconds", "10", 1);
    settingsRepo.set("auto_crm_cooldown_seconds", "15", 1);
    settingsRepo.set("background_batch_pause_enabled", "true", 1);
    settingsRepo.set("background_batch_size", "5", 1);
    settingsRepo.set("background_batch_pause_minutes", "4", 1);
    settingsRepo.set("auto_followup_enabled", "true", 1);
    settingsRepo.set("auto_crm_enabled", "false", 1);

    // Pause wave temporarily or enqueue tasks whose internal sleep yields cleanly so we can inspect snapshot deterministically
    let releaseTask;
    const gate = new Promise((r) => {
      releaseTask = r;
    });
    const p1 = enqueueFollowUp(() => gate, 1, { label: "FU Queue 1", phone: "628110001" });
    const p2 = enqueueFollowUp(async () => {}, 1, { label: "FU Queue 2", phone: "628110002" });
    const p3 = enqueueCrm(async () => {}, 1, { label: "CRM Queue 1", phone: "628110003" });

    // Allow microtask to start p1
    await new Promise((r) => setTimeout(r, 25));

    const resOn = await fetch(`${baseUrl}/api/queue/status?accountId=1`);
    assert.equal(resOn.status, 200);
    const dataOn = await resOn.json();
    assert.ok(dataOn.estimate);
    assert.equal(dataOn.estimate.config.cooldownEnabled, true);
    assert.equal(dataOn.estimate.config.followUpCooldownSec, 10);
    assert.equal(dataOn.estimate.config.crmCooldownSec, 15);
    assert.equal(dataOn.switches.followUpEnabled, true);
    assert.equal(dataOn.switches.crmEnabled, false);
    assert.ok(dataOn.estimate.overall.totalItems >= 2);
    assert.ok(dataOn.estimate.overall.durationMaxSec >= 15);
    assert.ok(dataOn.estimate.overall.finishMinAt);
    assert.ok(dataOn.estimate.overall.finishMaxAt);

    // Turn OFF send_cooldown_enabled -> duration drops immediately
    settingsRepo.set("send_cooldown_enabled", "false", 1);
    const resOff = await fetch(`${baseUrl}/api/queue/status?accountId=1`);
    assert.equal(resOff.status, 200);
    const dataOff = await resOff.json();
    assert.equal(dataOff.estimate.config.cooldownEnabled, false);
    assert.ok(
      dataOff.estimate.overall.durationMaxSec < dataOn.estimate.overall.durationMaxSec,
      "Disabling send_cooldown_enabled must dynamically shorten overall finish duration"
    );
    assert.ok(dataOff.backlog && typeof dataOff.backlog.followUp.dueTotal === "number");
    assert.ok(typeof dataOff.backlog.crm.dueTotal === "number");

    // Seed an eligible due Follow-Up lead in DB (beyond the in-memory queue) -> total overall estimate must include it when ON, and exclude when OFF
    const fuLead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628777888999@s.whatsapp.net",
      phone: "628777888999",
      pushName: "Backlog Lead",
      status: "ASKING",
    });
    messageRepo.create({
      accountId: 1,
      leadId: fuLead.id,
      senderType: "bot",
      messageType: "text",
      content: "Tawaran lama",
      createdAt: "2026-01-01 00:00:00",
    });
    const { getDb } = await import("../dist/database/db.js");
    getDb()
      .prepare(`UPDATE leads SET last_message_at = '2026-12-30 00:00:00', created_at = '2026-12-30 00:00:00' WHERE id = ?`)
      .run(fuLead.id);
    settingsRepo.set(
      "auto_followup_rules",
      JSON.stringify([{ id: "l1", delayMinutes: 30, mode: "manual", message: "Halo" }]),
      1
    );
    const resWithDbBacklog = await fetch(`${baseUrl}/api/queue/status?accountId=1`);
    const dataWithDbBacklog = await resWithDbBacklog.json();
    assert.ok(dataWithDbBacklog.backlog.followUp.dueTotal >= 1);

    releaseTask();
    await Promise.all([p1, p2, p3]);
    settingsRepo.set("send_cooldown_enabled", "true", 1);
  });
});
