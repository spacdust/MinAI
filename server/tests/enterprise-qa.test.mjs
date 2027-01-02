import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const tempLogsDir = fs.mkdtempSync(path.join(os.tmpdir(), "minai-enterprise-logs-"));
process.env.ACTIVITY_LOGS_DIR = tempLogsDir;

const serverDir = path.resolve(import.meta.dirname, "..");
const rootDir = path.resolve(serverDir, "..");
const distDir = path.join(serverDir, "dist");

const dbMod = await import(pathToFileURL(path.join(distDir, "database", "db.js")).href);
const repoMod = await import(pathToFileURL(path.join(distDir, "database", "repositories.js")).href);
const loaderMod = await import(pathToFileURL(path.join(distDir, "knowledge", "loader.js")).href);
const promptMod = await import(pathToFileURL(path.join(distDir, "llm", "promptBuilder.js")).href);
const deepseekMod = await import(pathToFileURL(path.join(distDir, "llm", "deepseek.js")).href);
const notifyMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "adminNotify.js")).href);
const clientMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "client.js")).href);
const backupMod = await import(pathToFileURL(path.join(distDir, "utils", "backup.js")).href);
const toolsMod = await import(pathToFileURL(path.join(distDir, "llm", "tools.js")).href);
const debouncerMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "debouncer.js")).href);
const sendQueueMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "sendQueue.js")).href);
const sqliteAuthMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "sqliteAuthState.js")).href);
const waLabelsMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "waLabels.js")).href);

const { initDatabase, DEFAULT_ACCOUNT_SETTINGS } = dbMod;
const {
  accountRepo,
  automationLogRepo,
  crmRepo,
  historySyncRepo,
  labelRepo,
  leadRepo,
  messageRepo,
  orderRepo,
  settingsRepo,
} = repoMod;
const { getKnowledge, updateKnowledgeFile, initAccountKnowledge, deleteAccountKnowledge } = loaderMod;
const { buildStaticSystemPrompt } = promptMod;
const { formatForWhatsApp } = deepseekMod;
const { renderAdminNotifyTemplate } = notifyMod;
const { isOrderCompletionLabel, getConfiguredStandardWaLabels } = clientMod;

describe("MinAI Enterprise Consistency & QA Suite", () => {
  let db;
  let tempAccountId = null;

  before(() => {
    db = initDatabase();
    const acc = accountRepo.create(`QA-Enterprise-${Date.now()}`);
    tempAccountId = acc.id;
    initAccountKnowledge(tempAccountId);
  });

  after(() => {
    try {
      fs.rmSync(tempLogsDir, { recursive: true, force: true });
    } catch {}
    if (tempAccountId !== null) {
      try {
        deleteAccountKnowledge(tempAccountId);
      } catch {}
      try {
        accountRepo.deleteById(tempAccountId);
      } catch {}
    }
  });

  it("exposes all modularized repository barrels cleanly", () => {
    for (const repo of [
      accountRepo,
      leadRepo,
      messageRepo,
      orderRepo,
      settingsRepo,
      labelRepo,
      crmRepo,
      historySyncRepo,
      automationLogRepo,
    ]) {
      assert.equal(typeof repo, "object");
      assert.ok(repo !== null);
    }
  });

  it("isolates per-account Knowledge Base and cleans up on delete", () => {
    const marker = `QA_KB_${Date.now()}`;
    updateKnowledgeFile("products.md", `# Produk QA\n- ${marker}: Rp 50.000`, tempAccountId);

    const kTemp = getKnowledge(tempAccountId);
    const kMain = getKnowledge(1);
    assert.ok(kTemp.products.includes(marker));
    assert.ok(!kMain.products.includes(marker));

    const promptTemp = buildStaticSystemPrompt({ accountId: tempAccountId });
    const promptMain = buildStaticSystemPrompt({ accountId: 1 });
    assert.ok(promptTemp.includes(marker));
    assert.ok(!promptMain.includes(marker));

    const kbDir = path.join(rootDir, "knowledge", "accounts", String(tempAccountId));
    assert.ok(fs.existsSync(kbDir));
  });

  it("normalizes multi-admin phones and renders custom notification templates", () => {
    settingsRepo.set("admin_notify_phones", "08111111111, +62 822-2222-2222", tempAccountId);
    assert.deepEqual(settingsRepo.getAdminNotifyPhones(tempAccountId), [
      "628111111111",
      "6282222222222",
    ]);

    const rendered = renderAdminNotifyTemplate("Order {nama} ({phone}): {pesanan} -> {alamat}", {
      nama: "Budi",
      phone: "6281234",
      pesanan: "2x Paket A",
      alamat: "Jakarta",
    });
    assert.equal(rendered, "Order Budi (6281234): 2x Paket A -> Jakarta");
  });

  it("handles per-account timezone offset, permanent auto-pause, and stats TZ", () => {
    settingsRepo.set("timezone_offset_hours", "8", tempAccountId);
    assert.equal(settingsRepo.getTimezoneOffsetHours(tempAccountId), 8);

    settingsRepo.set("auto_pause_permanent", "true", tempAccountId);
    assert.equal(settingsRepo.getAutoPauseMinutes(tempAccountId), undefined);

    settingsRepo.set("auto_pause_permanent", "false", tempAccountId);
    settingsRepo.set("auto_pause_minutes", "45", tempAccountId);
    assert.equal(settingsRepo.getAutoPauseMinutes(tempAccountId), 45);

    const stats = leadRepo.getStats(tempAccountId);
    assert.equal(typeof stats.leadsToday, "number");
    assert.equal(typeof stats.ordersToday, "number");
  });

  it("enforces configurable LLM params and sanitizes WhatsApp formatting + tool_call tags", () => {
    assert.equal(DEFAULT_ACCOUNT_SETTINGS.llm_max_tokens, "1500");
    assert.equal(DEFAULT_ACCOUNT_SETTINGS.llm_followup_max_tokens, "800");

    settingsRepo.set("llm_temperature", "0.7", tempAccountId);
    settingsRepo.set("llm_max_tokens", "1800", tempAccountId);
    settingsRepo.set("llm_followup_max_tokens", "900", tempAccountId);
    settingsRepo.set("llm_context_messages", "20", tempAccountId);
    settingsRepo.set("llm_crm_context_messages", "8", tempAccountId);

    assert.deepEqual(settingsRepo.getLlmParams(tempAccountId), {
      temperature: 0.7,
      maxTokens: 1800,
      followUpMaxTokens: 900,
      contextMessages: 20,
      crmContextMessages: 8,
    });

    const formatted = formatForWhatsApp(
      '[Bot]: ## **Judul Promo**\nIsi **tebal**.\n<tool_call name="send_product_image">{"image":"x"}</tool_call>'
    );
    assert.equal(formatted, "*Judul Promo*\nIsi *tebal*.");
  });

  it("reconciles stale WA labels, respects standard WA label toggles, and enforces CRM anti-leak safeguards", () => {
    assert.equal(DEFAULT_ACCOUNT_SETTINGS.crm_ai_error_action, "crm_need_human");

    settingsRepo.set("auto_provision_standard_labels", "false", tempAccountId);
    assert.deepEqual(getConfiguredStandardWaLabels(tempAccountId), []);
    settingsRepo.set("auto_provision_standard_labels", "true", tempAccountId);
    settingsRepo.set("standard_wa_labels", "VIP, Lunas", tempAccountId);
    assert.deepEqual(
      getConfiguredStandardWaLabels(tempAccountId).map((l) => l.name),
      ["VIP", "Lunas"]
    );

    settingsRepo.set("order_completion_labels", "Lunas, Selesai", tempAccountId);
    assert.equal(isOrderCompletionLabel("Lunas", tempAccountId), true);
    assert.equal(isOrderCompletionLabel("RO 1", tempAccountId), false);

    settingsRepo.set("auto_crm_require_label", "Order selesai", tempAccountId);
    settingsRepo.set("auto_crm_max_days_age", "35", tempAccountId);
    labelRepo.upsert({ accountId: tempAccountId, id: "5", name: "Order selesai", color: 2, deleted: false });

    // Old archive HISTORY_CHAT (>35d, no order) must not leak into CRM
    const oldPhone = "6281111119001";
    const oldLead = leadRepo.upsertFromIncoming({
      accountId: tempAccountId,
      jid: `${oldPhone}@s.whatsapp.net`,
      phone: oldPhone,
      pushName: "Old Archive",
    });
    db.prepare(`UPDATE leads SET status = 'HISTORY_CHAT', last_message_at = '2026-10-05 02:41:00' WHERE id = ?`).run(
      oldLead.id
    );
    labelRepo.attachToLead(oldLead.id, "5", tempAccountId);

    // Recent labeled lead without order uses last_message_at
    const recentPhone = "6281111119002";
    const recentLead = leadRepo.upsertFromIncoming({
      accountId: tempAccountId,
      jid: `${recentPhone}@s.whatsapp.net`,
      phone: recentPhone,
      pushName: "Recent Buyer",
    });
    const fiveDaysAgo = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 19).replace("T", " ");
    db.prepare(`UPDATE leads SET status = 'ORDERED', last_message_at = ? WHERE id = ?`).run(
      fiveDaysAgo,
      recentLead.id
    );
    labelRepo.upsertChatLabelMapping(tempAccountId, [recentLead.jid, recentPhone], "5");
    labelRepo.attachToLead(recentLead.id, "5", tempAccountId);

    crmRepo.syncFromExistingOrders(tempAccountId);
    const crmList = crmRepo.list({ accountId: tempAccountId });
    assert.equal(crmList.length, 1);
    assert.equal(crmList[0].phone, recentPhone);
    assert.equal(crmList[0].last_order_at, fiveDaysAgo);
    assert.ok(Array.isArray(crmList[0].labels));
    assert.equal(crmList[0].labels.length, 1);
    assert.equal(crmList[0].labels[0].name, "Order selesai");

    // Reconcile with empty snapshot prunes label & unenrolls from CRM
    const reconciled = labelRepo.reconcileAccountChatLabels(tempAccountId, new Set());
    assert.equal(reconciled.removedChatLabels, 2);
    assert.equal(reconciled.crmUnenrolled, true);
    assert.equal(crmRepo.list({ accountId: tempAccountId }).length, 0);
  });

  it("preserves contact_saved_at on history sync, avoids overwriting bot messages, and cleans dangling CRM/label refs on clear", () => {
    const savedPhone = "6281111119101";
    const unsavedPhone = "6281111119102";

    // Pre-existing bot message for savedPhone before history sync
    const preLead = leadRepo.upsertFromIncoming({
      accountId: tempAccountId,
      jid: `${savedPhone}@s.whatsapp.net`,
      phone: savedPhone,
      pushName: "Budi",
    });
    messageRepo.create({
      accountId: tempAccountId,
      leadId: preLead.id,
      waMessageId: "msg-bot-dedup-1",
      senderType: "bot",
      messageType: "text",
      content: "Balasan bot awal",
      tokensUsed: 12,
    });

    const syncRes = historySyncRepo.ingestChunk(
      {
        contacts: [
          {
            jid: `${savedPhone}@s.whatsapp.net`,
            phone: savedPhone,
            pushName: "Budi",
            customName: "Budi Saved",
            contactSaved: true,
            lastMessageAt: "2026-12-01 10:00:00",
          },
          {
            jid: `${unsavedPhone}@s.whatsapp.net`,
            phone: unsavedPhone,
            pushName: "Ani Unsaved",
            customName: null,
            contactSaved: false,
            lastMessageAt: "2026-12-01 10:05:00",
          },
        ],
        messages: [
          {
            jid: `${savedPhone}@s.whatsapp.net`,
            phone: savedPhone,
            waMessageId: "msg-bot-dedup-1",
            senderType: "admin",
            messageType: "text",
            content: "Balasan bot awal",
            createdAt: "2026-12-01 10:00:00",
          },
          {
            jid: `${unsavedPhone}@s.whatsapp.net`,
            phone: unsavedPhone,
            waMessageId: "msg-hist-unsaved-1",
            senderType: "customer",
            messageType: "text",
            content: "Halo kak",
            createdAt: "2026-12-01 10:05:00",
          },
        ],
      },
      tempAccountId
    );

    assert.equal(syncRes.contactsSynced, 2);
    assert.equal(syncRes.messagesInserted, 1);

    const savedLead = leadRepo.findByPhone(savedPhone, tempAccountId);
    const unsavedLead = leadRepo.findByPhone(unsavedPhone, tempAccountId);
    assert.ok(savedLead);
    assert.ok(unsavedLead);
    assert.equal(savedLead.custom_name, "Budi Saved");
    assert.ok(savedLead.contact_saved_at, "contact_saved_at must be populated for saved phonebook contacts");
    assert.equal(unsavedLead.custom_name, null);
    assert.equal(unsavedLead.contact_saved_at, null);

    // Existing bot message must remain sender_type='bot'
    const db = dbMod.getDb();
    const existingBotMsg = db
      .prepare(`SELECT sender_type FROM messages WHERE account_id = ? AND wa_message_id = ?`)
      .get(tempAccountId, "msg-bot-dedup-1");
    assert.equal(existingBotMsg.sender_type, "bot");

    // Seed CRM contact & wa_chat_labels linked to savedLead, then clear contacts & chats
    crmRepo.upsertFromOrder({
      accountId: tempAccountId,
      phone: savedPhone,
      name: "Budi Saved",
      leadId: savedLead.id,
    });
    labelRepo.upsertChatLabelMapping(tempAccountId, [savedLead.jid, savedPhone], "5");

    const cleared = historySyncRepo.clearContactsAndChats(tempAccountId);
    assert.ok(cleared.leadsDeleted >= 2);
    assert.ok(cleared.messagesDeleted >= 2);

    const remainingChatLabels = db
      .prepare(`SELECT COUNT(*) as cnt FROM wa_chat_labels WHERE account_id = ?`)
      .get(tempAccountId);
    assert.equal(remainingChatLabels.cnt, 0);

    const crmRowAfterClear = db
      .prepare(`SELECT id, lead_id FROM crm_contacts WHERE account_id = ? AND phone = ?`)
      .get(tempAccountId, savedPhone);
    assert.ok(crmRowAfterClear, "crm_contacts entry is preserved");
    assert.equal(crmRowAfterClear.lead_id, null, "dangling lead_id must be nullified on clear");
  });

  it("keeps app-level LLM credentials shared while isolating per-account LLM params and bot settings", () => {
    const { resolveLlmConfig } = deepseekMod;
    settingsRepo.set("llm_temperature", "0.9", tempAccountId);
    settingsRepo.set("llm_max_tokens", "900", tempAccountId);
    settingsRepo.set("bot_enabled", "false", tempAccountId);

    const tempParams = settingsRepo.getLlmParams(tempAccountId);
    const mainParams = settingsRepo.getLlmParams(1);
    assert.equal(tempParams.temperature, 0.9);
    assert.equal(tempParams.maxTokens, 900);
    assert.notEqual(mainParams.temperature, 0.9);
    assert.equal(settingsRepo.get("bot_enabled", tempAccountId), "false");

    // Global LLM credentials/model remain consistent at app level across accounts
    const cfg1 = resolveLlmConfig(undefined, 1);
    const cfg2 = resolveLlmConfig(undefined, tempAccountId);
    assert.equal(cfg2.apiKey, cfg1.apiKey);
    assert.equal(cfg2.baseURL, cfg1.baseURL);
    assert.equal(cfg2.model, cfg1.model);
  });

  it("includes per-account knowledge subfolders in full ZIP backup", () => {
    initAccountKnowledge(tempAccountId);
    updateKnowledgeFile("faq.md", "# FAQ Akun Backup Test", tempAccountId);
    const { buffer } = backupMod.createBackupZipBuffer(false);
    assert.ok(buffer.includes(Buffer.from(`knowledge/accounts/${tempAccountId}/faq.md`)));
  });

  it("applies both on_order and on_status auto-labeling rules sequentially during save_order", async () => {
    const phone = "6281111119201";
    const lead = leadRepo.upsertFromIncoming({
      accountId: tempAccountId,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Pembeli QA",
    });
    labelRepo.upsert({ accountId: tempAccountId, id: "qa-lbl-order", name: "QA Order", color: 1 });
    labelRepo.upsert({ accountId: tempAccountId, id: "qa-lbl-status", name: "QA Status", color: 2 });
    settingsRepo.set(
      "auto_labeling_rules",
      JSON.stringify([
        { id: "r1", enabled: true, trigger: "on_order", triggerValue: "", labelName: "QA Order", removeLabelName: "" },
        { id: "r2", enabled: true, trigger: "on_status", triggerValue: "CLOSING", labelName: "QA Status", removeLabelName: "" },
      ]),
      tempAccountId
    );

    const emittedEvents = [];
    const mockIo = { emit: (ev, payload) => emittedEvents.push({ ev, payload }) };
    const resultJson = await toolsMod.executeToolCall(
      "save_order",
      JSON.stringify({
        customer_name: "Pembeli QA",
        phone,
        address: "Jl. Durian No. 99",
        items_summary: "Montong 2kg",
      }),
      { lead, io: mockIo }
    );
    const parsed = JSON.parse(resultJson);
    assert.equal(parsed.ok, true);

    const assignedNames = labelRepo.getForLead(lead.id).map((l) => l.name).sort();
    assert.deepEqual(assignedNames, ["QA Order", "QA Status"]);
  });

  it("handles debouncer async flush errors safely and clears account sendQueue cleanly", async () => {
    settingsRepo.set("debounce_ms", "15", tempAccountId);
    let flushed = false;
    const debouncer = new debouncerMod.MessageDebouncer(async () => {
      flushed = true;
      throw new Error("Simulated flush error");
    });
    debouncer.enqueue("6281111119202@s.whatsapp.net", 999999, "Halo", tempAccountId);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(flushed, true);

    settingsRepo.set("send_cooldown_enabled", "true", tempAccountId);
    settingsRepo.set("followup_cooldown_seconds", "10", tempAccountId);
    const p1 = sendQueueMod.enqueueFollowUp(async () => {
      await new Promise((r) => setTimeout(r, 40));
    }, tempAccountId);
    const p2 = sendQueueMod.enqueueFollowUp(async () => {}, tempAccountId);
    sendQueueMod.clearAccountQueue(tempAccountId);
    await Promise.all([p1, p2]);
  });

  it("persists Baileys auth creds/keys in SQLite and migrates legacy JSON auth dir", async () => {
    const legacyDir = fs.mkdtempSync(path.join(rootDir, "data", "qa-legacy-auth-"));
    try {
      const { BufferJSON } = await import("@whiskeysockets/baileys");
      fs.writeFileSync(
        path.join(legacyDir, "creds.json"),
        JSON.stringify({ me: { id: "62899999999@s.whatsapp.net", name: "QA Legacy" }, registered: true }, BufferJSON.replacer)
      );
      fs.writeFileSync(
        path.join(legacyDir, "pre-key-1.json"),
        JSON.stringify({ private: Buffer.from([1, 2, 3, 4]) }, BufferJSON.replacer)
      );

      const { state, saveCreds } = await sqliteAuthMod.useSqliteAuthState(tempAccountId, legacyDir);
      assert.equal(state.creds.me?.id, "62899999999@s.whatsapp.net");
      assert.equal(state.creds.registered, true);

      const keysRes = await state.keys.get("pre-key", ["1"]);
      assert.ok(Buffer.isBuffer(keysRes["1"]?.private));
      assert.deepEqual(Array.from(keysRes["1"].private), [1, 2, 3, 4]);

      await state.keys.set({ session: { "628111": { chain: Buffer.from([9, 8, 7]) } } });
      await saveCreds();
      const sessionRes = await state.keys.get("session", ["628111"]);
      assert.ok(Buffer.isBuffer(sessionRes["628111"]?.chain));

      sqliteAuthMod.clearSqliteAuthState(tempAccountId);
      const afterClear = await sqliteAuthMod.useSqliteAuthState(tempAccountId);
      assert.equal(afterClear.state.creds.registered, false);
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  });

  it("searches leads quickly via SQLite FTS5 and falls back cleanly for phone substrings", () => {
    const phone = "6281111119301";
    const lead = leadRepo.upsertFromIncoming({
      accountId: tempAccountId,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Siti FTS",
    });
    leadRepo.updateProfile(lead.id, {
      custom_name: "Siti Durianlover",
      address: "Jl. Kemang Raya No. 12, Jakarta Selatan",
      city: "Jakarta Selatan",
      notes: "Langganan Montong",
    });

    const byName = leadRepo.query({ accountId: tempAccountId, search: "Durianlover" });
    assert.equal(byName.leads.length, 1);
    assert.equal(byName.leads[0].id, lead.id);

    const byCity = leadRepo.query({ accountId: tempAccountId, search: "Jakarta Selatan" });
    assert.equal(byCity.leads.length, 1);
    assert.equal(byCity.leads[0].id, lead.id);

    const byPunct = leadRepo.query({ accountId: tempAccountId, search: "Jl. Kemang" });
    assert.equal(byPunct.leads.length, 1);
    assert.equal(byPunct.leads[0].id, lead.id);

    const byPhoneSub = leadRepo.query({ accountId: tempAccountId, search: "9301" });
    assert.equal(byPhoneSub.leads.length, 1);
    assert.equal(byPhoneSub.leads[0].id, lead.id);
  });

  it("removes wa_chat_labels mapping when detaching labels from app so scheduler sweep never resurrects them", async () => {
    const phone = "6281111119401";
    const lead = leadRepo.upsertFromIncoming({
      accountId: tempAccountId,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Abror QA",
    });
    labelRepo.upsert({ accountId: tempAccountId, id: "qa-abror-1", name: "Label 1", color: 1 });
    labelRepo.upsert({ accountId: tempAccountId, id: "qa-abror-2", name: "Label 2", color: 2 });

    // Simulate labels added on WhatsApp HP (writes both wa_chat_labels and lead_labels)
    labelRepo.upsertChatLabelMapping(tempAccountId, [lead.jid, phone], "qa-abror-1");
    labelRepo.upsertChatLabelMapping(tempAccountId, [lead.jid, phone], "qa-abror-2");
    labelRepo.attachToLead(lead.id, "qa-abror-1", tempAccountId);
    labelRepo.attachToLead(lead.id, "qa-abror-2", tempAccountId);

    // User removes both labels from the dashboard app
    await waLabelsMod.syncAssignChatLabel(lead.jid, lead.id, "qa-abror-1", false, true, tempAccountId);
    await waLabelsMod.syncAssignChatLabel(lead.jid, lead.id, "qa-abror-2", false, true, tempAccountId);

    // Simulate 30s scheduler sweepPendingChatLabelsForAccount
    const swept = labelRepo.sweepPendingChatLabelsForAccount(tempAccountId);
    assert.equal(swept.includes(lead.id), false);
    assert.equal(labelRepo.getForLead(lead.id).length, 0);

    // Deleting a label definition must purge lead_labels & wa_chat_labels completely
    const lbl3 = labelRepo.upsert({ accountId: tempAccountId, id: "qa-abror-3", name: "Label 3", color: 3 });
    labelRepo.upsertChatLabelMapping(tempAccountId, [lead.jid, phone], lbl3.id);
    labelRepo.attachToLead(lead.id, lbl3.id, tempAccountId);
    assert.equal(labelRepo.hasChatLabelForKeys(tempAccountId, [lead.jid, phone]), true);
    await waLabelsMod.syncDeleteWaLabel(lbl3, tempAccountId);
    assert.equal(labelRepo.hasChatLabelForKeys(tempAccountId, [lead.jid, phone]), false);
    assert.equal(labelRepo.getForLead(lead.id).length, 0);

    // Regression [BUG-044] & [BUG-049]: multiple @lid mappings + PN mapping must all be cleared
    const lidJid1 = "998877665544@lid";
    const lidJid2 = "112233445566@lid";
    const runtimeMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "waRuntime.js")).href);
    const rt = runtimeMod.getRuntime(tempAccountId);
    rt.knownLidsByLeadId.set(lead.id, new Set([lidJid1, lidJid2]));
    labelRepo.upsertChatLabelMapping(tempAccountId, [lidJid1, lidJid2, lead.jid, phone], "qa-abror-1");
    labelRepo.attachToLead(lead.id, "qa-abror-1", tempAccountId);
    await waLabelsMod.syncAssignChatLabel(lead.jid, lead.id, "qa-abror-1", false, true, tempAccountId);
    assert.equal(labelRepo.hasChatLabelForKeys(tempAccountId, [lidJid1, lidJid2, lead.jid, phone]), false);
    assert.equal(labelRepo.sweepPendingChatLabelsForAccount(tempAccountId).includes(lead.id), false);
    rt.knownLidsByLeadId.delete(lead.id);
  });
});
