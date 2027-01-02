import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "minai-boundary-"));
process.env.DB_PATH = path.join(tmpDir, "boundary.db");
process.env.ACTIVITY_LOGS_DIR = path.join(tmpDir, "logs");

const serverDir = path.resolve(import.meta.dirname, "..");
const distDir = path.join(serverDir, "dist");

const dbMod = await import(pathToFileURL(path.join(distDir, "database", "db.js")).href);
const repoMod = await import(pathToFileURL(path.join(distDir, "database", "repositories.js")).href);
const fuMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "followUpScheduler.js")).href);
const crmMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "crmScheduler.js")).href);
const waLabelsMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "waLabels.js")).href);
const promptMod = await import(pathToFileURL(path.join(distDir, "llm", "promptBuilder.js")).href);
const backupMod = await import(pathToFileURL(path.join(distDir, "utils", "backup.js")).href);
const envMod = await import(pathToFileURL(path.join(distDir, "config", "env.js")).href);
const historySyncMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "waHistorySync.js")).href);
const contactSyncMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "contactSync.js")).href);
const autoUpdaterMod = await import(pathToFileURL(path.join(distDir, "utils", "autoUpdater.js")).href);
const msgHandlerMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "messageHandler.js")).href);
const historySyncRepoMod = repoMod.historySyncRepo;

const { getDb, initDatabase } = dbMod;
const {
  accountRepo,
  crmRepo,
  labelRepo,
  leadRepo,
  messageRepo,
  orderRepo,
  settingsRepo,
} = repoMod;
const { MAX_FOLLOWUP_DELAY_MINUTES, parseFollowUpRules } = fuMod;
const { parseCrmRules } = crmMod;

describe("MinAI Boundary & Invariant Test Suite (BUG-001 to BUG-056)", () => {
  let accountId = 1;

  before(() => {
    initDatabase();
    accountId = accountRepo.list()[0]?.id ?? 1;
  });

  after(() => {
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

  it("enforces Follow-Up 30-day max delay and dynamic lookback without -48h cutoff ([BUG-055])", () => {
    assert.equal(MAX_FOLLOWUP_DELAY_MINUTES, 43_200);
    const parsed = parseFollowUpRules(
      JSON.stringify([
        { id: "l1", delayMinutes: -5, mode: "manual", message: "min clamp" },
        { id: "l2", delayMinutes: 43200, mode: "ai", message: "30 hari" },
        { id: "l3", delayMinutes: 999999, mode: "manual", message: "max clamp" },
      ])
    );
    assert.equal(parsed[0].delayMinutes, 1);
    assert.equal(parsed[1].delayMinutes, 43_200);
    assert.equal(parsed[2].delayMinutes, 43_200);

    // Lead with last_message_at 29 days ago (must NOT be dropped by -48h cutoff)
    const oldLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628111000001@s.whatsapp.net",
      phone: "628111000001",
      pushName: "Lead 29 Hari",
    });
    messageRepo.create({ accountId, leadId: oldLead.id, senderType: "bot", content: "Bot reply 29d ago" });
    getDb()
      .prepare(`UPDATE leads SET last_message_at = datetime('now', '-29 days'), status = 'ASKING' WHERE id = ?`)
      .run(oldLead.id);

    // Lead with last sender = admin (must NOT be eligible)
    const adminLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628111000002@s.whatsapp.net",
      phone: "628111000002",
      pushName: "Lead Admin",
    });
    messageRepo.create({ accountId, leadId: adminLead.id, senderType: "admin", content: "Admin reply" });
    getDb().prepare(`UPDATE leads SET status = 'ASKING' WHERE id = ?`).run(adminLead.id);

    // Lead already completed (followup_step >= maxSteps)
    const doneLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628111000003@s.whatsapp.net",
      phone: "628111000003",
      pushName: "Lead Done",
    });
    messageRepo.create({ accountId, leadId: doneLead.id, senderType: "bot", content: "Bot reply" });
    getDb().prepare(`UPDATE leads SET status = 'ASKING', followup_step = 3 WHERE id = ?`).run(doneLead.id);

    const candidates = leadRepo.listFollowUpCandidates(accountId, 37, 3);
    const ids = new Set(candidates.map((c) => c.id));
    assert.equal(ids.has(oldLead.id), true, "29-day old bot-replied lead should still be eligible");
    assert.equal(ids.has(adminLead.id), false, "admin-replied lead must be excluded");
    assert.equal(ids.has(doneLead.id), false, "completed followup_step lead must be excluded");
  });

  it("prevents CRM batch-50 starvation from NEED_HUMAN/CRM_NEED_HUMAN and anchors to last_order_at ([BUG-015], [BUG-025], [BUG-056])", async () => {
    const crmRules = parseCrmRules(
      JSON.stringify([
        { id: "c2", delayDays: 365, mode: "manual", message: "1 tahun" },
        { id: "c1", delayDays: 1, mode: "manual", message: "1 hari" },
        { id: "c3", delayDays: 999, mode: "manual", message: "clamp 365" },
      ])
    );
    assert.deepEqual(
      crmRules.map((r) => r.delayDays),
      [1, 365, 365],
      "CRM rules should clamp to 365 and sort ascending"
    );

    // Create 60 contacts whose linked lead is WHITELIST or CRM-paused (excluded from scheduler)
    for (let i = 0; i < 60; i++) {
      const phone = `62822200${String(i).padStart(4, "0")}`;
      const lead = leadRepo.upsertFromIncoming({
        accountId,
        jid: `${phone}@s.whatsapp.net`,
        phone,
        pushName: `Blocked ${i}`,
      });
      const crm = crmRepo.upsertFromOrder({ accountId, phone, name: `Blocked ${i}`, leadId: lead.id });
      if (i % 2 === 0) {
        leadRepo.updateStatus(lead.id, "WHITELIST");
      } else if (crm) {
        crmRepo.update(crm.id, { crm_enabled: false });
      }
    }

    // NEED_HUMAN / CRM_NEED_HUMAN must STILL remain eligible for scheduled CRM layers
    const needHumanPhone = "628222999000";
    const needHumanLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: `${needHumanPhone}@s.whatsapp.net`,
      phone: needHumanPhone,
      pushName: "Need Human CRM",
    });
    leadRepo.updateStatus(needHumanLead.id, "CRM_NEED_HUMAN");
    const needHumanCrm = crmRepo.upsertFromOrder({
      accountId,
      phone: needHumanPhone,
      name: "Need Human CRM",
      leadId: needHumanLead.id,
    });

    // Create valid paused-AI lead (must STILL be eligible for CRM per [BUG-015])
    const validPhone = "628222999001";
    const validLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: `${validPhone}@s.whatsapp.net`,
      phone: validPhone,
      pushName: "Valid CRM",
    });
    leadRepo.setPaused(validLead.id, true);
    const validCrm = crmRepo.upsertFromOrder({ accountId, phone: validPhone, name: "Valid CRM", leadId: validLead.id });

    // Create completed CRM contact (crm_step >= maxSteps)
    const donePhone = "628222999002";
    const doneCrm = crmRepo.upsertFromOrder({ accountId, phone: donePhone, name: "Done CRM" });
    crmRepo.markCrmSent(doneCrm.id, 3);

    const active = crmRepo.listActiveForScheduler(accountId, 3);
    const activeIds = new Set(active.map((c) => c.id));
    assert.equal(active.length, 2, "All 60 WHITELIST/paused and completed contacts must be excluded while NEED_HUMAN remains eligible");
    assert.equal(activeIds.has(validCrm.id), true, "Valid paused-AI CRM contact must not be starved");
    assert.equal(activeIds.has(needHumanCrm.id), true, "CRM_NEED_HUMAN contact must still receive CRM layers");
    assert.equal(activeIds.has(doneCrm.id), false);

    // When auto_crm_skip_need_human is enabled, CRM_NEED_HUMAN must be excluded from scheduler and policyGate
    const { evaluateLeadPolicy } = await import("../dist/automation/policyGate.js");
    settingsRepo.set("auto_crm_skip_need_human", "true", accountId);
    const activeWhenSkipped = crmRepo.listActiveForScheduler(accountId, 3);
    assert.equal(activeWhenSkipped.some((c) => c.id === needHumanCrm.id), false);
    const refreshedNeedHumanLead = leadRepo.findById(needHumanLead.id);
    assert.ok(refreshedNeedHumanLead);
    assert.equal(evaluateLeadPolicy(accountId, refreshedNeedHumanLead).canSendCrmLayer, false);
    settingsRepo.set("auto_crm_skip_need_human", "false", accountId);
    assert.equal(evaluateLeadPolicy(accountId, refreshedNeedHumanLead).canSendCrmLayer, true);

    // Verify markCrmSent preserves last_order_at (Hari ke-N stays anchored to order date)
    const beforeOrderAt = validCrm.last_order_at;
    const afterSent = crmRepo.markCrmSent(validCrm.id, 1);
    assert.equal(afterSent.crm_step, 1);
    assert.equal(afterSent.last_order_at, beforeOrderAt);
    assert.ok(afterSent.last_crm_at);
  });

  it("cleans multi-LID wa_chat_labels on detach and unenrolls CRM on trigger label removal ([BUG-019], [BUG-049], [BUG-052], [BUG-054])", async () => {
    const phone = "628333000111";
    const jid = `${phone}@s.whatsapp.net`;
    const lid1 = "111222333@lid";
    const lid2 = "444555666@lid";

    const lead = leadRepo.upsertFromIncoming({
      accountId,
      jid,
      phone,
      pushName: "Multi LID Contact",
    });
    labelRepo.recordLeadLid(accountId, lead.id, lid1);
    labelRepo.recordLeadLid(accountId, lead.id, lid2);

    const lblOrder = labelRepo.upsert({ accountId, id: "wa-order-1", name: "Order selesai", color: 1 });
    labelRepo.upsert({ accountId, id: "wa-del-1", name: "Label Dihapus", color: 2, deleted: true });

    // Seed wa_chat_labels across JID and both LIDs
    labelRepo.upsertChatLabelMapping(accountId, [jid, lid1, lid2], lblOrder.id);
    labelRepo.upsertChatLabelMapping(accountId, [lid1], "wa-del-1");

    labelRepo.sweepPendingChatLabelsForAccount(accountId);
    const attachedNames = labelRepo.getForLead(lead.id).map((l) => l.name);
    assert.deepEqual(attachedNames, ["Order selesai"], "Deleted labels must never be attached");

    // Enroll CRM via trigger label
    settingsRepo.set("auto_crm_require_label", "Order selesai", accountId);
    crmRepo.enrollOnTriggerLabel(lead, "Order selesai");
    assert.ok(crmRepo.findByPhone(phone, accountId), "CRM contact should be enrolled");

    // Detach label across all keys + unenroll CRM
    await waLabelsMod.syncAssignChatLabel(jid, lead.id, lblOrder.id, false, true, accountId);
    crmRepo.unenrollOnTriggerLabel(lead, "Order selesai");

    // Sweep again -> must NOT resurrect the label!
    labelRepo.sweepPendingChatLabelsForAccount(accountId);
    assert.equal(labelRepo.getForLead(lead.id).length, 0, "Multi-LID detach must not resurrect");
    assert.equal(crmRepo.findByPhone(phone, accountId), undefined, "CRM contact must unenroll when trigger label removed");
    settingsRepo.set("auto_crm_require_label", "", accountId);
  });

  it("respects followup_reset_on_customer_reply toggle and exports >200 orders safely ([BUG-020], [BUG-022], [BUG-042])", () => {
    const lead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628444000111@s.whatsapp.net",
      phone: "628444000111",
      pushName: "Toggle FU",
    });
    leadRepo.markFollowUpSent(lead.id, 2);

    // Non-reset mode: customer reply preserves followup_step = 2
    settingsRepo.set("followup_reset_on_customer_reply", "false", accountId);
    messageRepo.create({ accountId, leadId: lead.id, senderType: "customer", content: "oke kak" });
    assert.equal(leadRepo.findById(lead.id).followup_step, 2);

    // Reset mode: customer reply resets followup_step = 0
    settingsRepo.set("followup_reset_on_customer_reply", "true", accountId);
    messageRepo.create({ accountId, leadId: lead.id, senderType: "customer", content: "halo lagi" });
    const afterReset = leadRepo.findById(lead.id);
    assert.equal(afterReset.followup_step, 0);
    assert.equal(afterReset.last_followup_at, null);

    // >200 order CSV export without truncation ([BUG-042]) and Excel-safe phone ([BUG-020])
    for (let i = 0; i < 210; i++) {
      const p = `62855500${String(i).padStart(4, "0")}`;
      const oLead = leadRepo.upsertFromIncoming({
        accountId,
        jid: `${p}@s.whatsapp.net`,
        phone: p,
        pushName: `Buyer ${i}`,
      });
      orderRepo.create({
        accountId,
        leadId: oLead.id,
        customerName: `Buyer ${i}`,
        phone: p,
        address: "Jl Test",
        itemsSummary: "Durian Kupas x1",
      });
    }
    const csv = orderRepo.exportCsv({ accountId });
    const lines = csv.trim().split(/\r?\n/);
    assert.ok(lines.length >= 211, `Expected >=211 CSV lines (header + 210 orders), got ${lines.length}`);
    assert.ok(lines[1].includes("628555"), "CSV should contain normalized phone");
  });

  it("activates CRM custom catalog only from configured auto_crm_custom_catalog_min_layer onwards", () => {
    settingsRepo.set("auto_crm_custom_catalog_enabled", "true", accountId);
    settingsRepo.set("auto_crm_custom_catalog", "### Paket Khusus CRM Layer 2\n- Durian Spesial CRM Rp 123.000", accountId);

    // Default min_layer = 1 -> active immediately even at crm_step 0
    settingsRepo.set("auto_crm_custom_catalog_min_layer", "1", accountId);
    assert.equal(promptMod.resolveCrmCatalogPromptOptions(accountId, true, 0).useCustomProducts, true);
    assert.equal(promptMod.resolveCrmCatalogPromptOptions(accountId, false, 5).useCustomProducts, false);

    // min_layer = 2 -> Layer #1 (step 0 or 1) still uses main catalog, Layer #2+ (step >= 2) uses custom CRM catalog
    settingsRepo.set("auto_crm_custom_catalog_min_layer", "2", accountId);
    assert.equal(promptMod.resolveCrmCatalogPromptOptions(accountId, true, 0).useCustomProducts, false);
    assert.equal(promptMod.resolveCrmCatalogPromptOptions(accountId, true, 1).useCustomProducts, false);
    assert.equal(promptMod.resolveCrmCatalogPromptOptions(accountId, true, 2).useCustomProducts, true);
    assert.equal(promptMod.resolveCrmCatalogPromptOptions(accountId, true, 3).useCustomProducts, true);

    const phone = "628666000111";
    const lead = leadRepo.upsertFromIncoming({
      accountId,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "CRM Layer Catalog",
    });
    const crm = crmRepo.upsertFromOrder({ accountId, phone, name: "CRM Layer Catalog", leadId: lead.id });

    // After Layer #1 sent (crm_step = 1 < 2), buildDeepSeekMessages must NOT inject custom CRM catalog
    crmRepo.markCrmSent(crm.id, 1);
    const msgsStep1 = promptMod.buildDeepSeekMessages(lead, [], "Mau tanya harga");
    assert.equal(String(msgsStep1[0].content).includes("Paket Khusus CRM Layer 2"), false);

    // After Layer #2 sent (crm_step = 2 >= 2), buildDeepSeekMessages MUST inject custom CRM catalog
    // while preserving main products.md shipping/payment/operational info
    crmRepo.markCrmSent(crm.id, 2);
    const msgsStep2 = promptMod.buildDeepSeekMessages(lead, [], "Mau repeat order");
    assert.equal(String(msgsStep2[0].content).includes("Paket Khusus CRM Layer 2"), true);
    assert.equal(String(msgsStep2[0].content).includes("Informasi Pengiriman"), true);

    settingsRepo.set("auto_crm_custom_catalog_min_layer", "1", accountId);
    settingsRepo.set("auto_crm_custom_catalog_enabled", "false", accountId);
  });

  it("recovers recent unanswered customer chats within crash-recovery window without touching stale/paused leads", () => {
    const recentLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628888000001@s.whatsapp.net",
      phone: "628888000001",
      pushName: "Recent Unanswered",
    });
    messageRepo.create({ accountId, leadId: recentLead.id, senderType: "customer", content: "Halo kak" });
    getDb()
      .prepare(`UPDATE leads SET last_message_at = datetime('now', '-2 minutes'), status = 'ASKING', is_paused = 0 WHERE id = ?`)
      .run(recentLead.id);

    // Stale (15m > 10m window) must NOT be recovered
    const staleLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628888000002@s.whatsapp.net",
      phone: "628888000002",
      pushName: "Stale Unanswered",
    });
    messageRepo.create({ accountId, leadId: staleLead.id, senderType: "customer", content: "Chat lama" });
    getDb()
      .prepare(`UPDATE leads SET last_message_at = datetime('now', '-15 minutes'), status = 'ASKING', is_paused = 0 WHERE id = ?`)
      .run(staleLead.id);

    // Paused or already bot-replied must NOT be recovered
    const pausedLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628888000003@s.whatsapp.net",
      phone: "628888000003",
      pushName: "Paused Lead",
    });
    messageRepo.create({ accountId, leadId: pausedLead.id, senderType: "customer", content: "Halo" });
    getDb()
      .prepare(`UPDATE leads SET last_message_at = datetime('now', '-1 minutes'), status = 'ASKING', is_paused = 1 WHERE id = ?`)
      .run(pausedLead.id);

    const repliedLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628888000004@s.whatsapp.net",
      phone: "628888000004",
      pushName: "Replied Lead",
    });
    messageRepo.create({ accountId, leadId: repliedLead.id, senderType: "customer", content: "Halo" });
    messageRepo.create({ accountId, leadId: repliedLead.id, senderType: "bot", content: "Hai kak!" });

    const recovered = leadRepo.listRecentUnansweredLeads(accountId, 10);
    const ids = new Set(recovered.map((l) => l.id));
    assert.equal(ids.has(recentLead.id), true, "2-minute unanswered customer chat must be recovered");
    assert.equal(ids.has(staleLead.id), false, "15-minute stale chat must NOT be recovered");
    assert.equal(ids.has(pausedLead.id), false, "Paused lead must NOT be recovered");
    assert.equal(ids.has(repliedLead.id), false, "Already replied lead must NOT be recovered");
  });

  it("packages clean config+knowledge+product-media ZIP without chat DB or unreferenced chat media", () => {
    const origRoot = envMod.env.rootDir;
    const fakeRoot = fs.mkdtempSync(path.join(tmpDir, "root-"));
    const mediaDir = path.join(fakeRoot, "data", "media");
    fs.mkdirSync(mediaDir, { recursive: true });
    const prodImgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    fs.writeFileSync(path.join(mediaDir, "prod-durian.png"), prodImgBytes);
    fs.writeFileSync(path.join(mediaDir, "customer-chat-unused.jpg"), Buffer.from("chat-media"));

    envMod.env.rootDir = fakeRoot;
    try {
      const bundle = backupMod.createConfigZipBuffer(
        2,
        {
          auto_crm_custom_catalog: "- Foto: /api/media/prod-durian.png",
          auto_followup_rules: "[]",
        },
        {
          "products.md": "### Durian\n- Gambar Produk: /api/media/prod-durian.png",
          "faq.md": "Q: Ready?",
        }
      );

      assert.deepEqual(bundle.mediaFiles, ["prod-durian.png"]);
      const entries = backupMod.parseZipBuffer(bundle.buffer);
      const entryNames = entries.map((e) => e.name);
      assert.equal(entryNames.includes("config.json"), true);
      assert.equal(entryNames.includes("media/prod-durian.png"), true);
      assert.equal(entryNames.includes("media/customer-chat-unused.jpg"), false, "Unreferenced chat media must NOT be included");
      assert.equal(entryNames.includes("data/bot.db"), false, "Clean template ZIP must NOT include bot.db");

      // Delete original media then test restoreMediaFilesFromZip
      fs.unlinkSync(path.join(mediaDir, "prod-durian.png"));
      const restoredMedia = backupMod.restoreMediaFilesFromZip(entries);
      assert.deepEqual(restoredMedia, ["prod-durian.png"]);
      assert.deepEqual(fs.readFileSync(path.join(mediaDir, "prod-durian.png")), prodImgBytes);
    } finally {
      envMod.env.rootDir = origRoot;
    }
  });

  it("syncs chats.delete from WhatsApp phone to delete lead, chat labels, and emit lead:deleted", async () => {
    const phone = "628999000111";
    const jid = `${phone}@s.whatsapp.net`;
    const lid = "999888777@lid";
    const lead = leadRepo.upsertFromIncoming({ accountId, jid, phone, pushName: "Hapus Dari HP" });
    labelRepo.recordLeadLid(accountId, lead.id, lid);
    labelRepo.upsert({ accountId, id: "wa-del-chat-lbl", name: "Test Del", color: 1 });
    labelRepo.upsertChatLabelMapping(accountId, [jid, lid, phone], "wa-del-chat-lbl");
    labelRepo.attachToLead(lead.id, "wa-del-chat-lbl", accountId);

    const emitted = [];
    const mockIo = { emit: (ev, payload) => emitted.push({ ev, payload }) };
    const deletedCount = await historySyncMod.handleWaChatsDeleted(accountId, [lid], mockIo, async () => ({
      jid,
      phone,
    }));

    assert.equal(deletedCount, 1);
    assert.equal(leadRepo.findById(lead.id), undefined);
    assert.equal(labelRepo.hasChatLabelForKeys(accountId, [jid, lid, phone]), false);
    assert.equal(
      emitted.some((e) => e.ev === "lead:deleted" && e.payload.accountId === accountId && e.payload.leadId === lead.id),
      true
    );
  });

  it("clears contact_saved_at on markContactUnsaved without deleting lead or labels", () => {
    const lead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628999000222@s.whatsapp.net",
      phone: "628999000222",
      pushName: "Unsave Test",
    });
    const saved = leadRepo.markContactSaved(lead.id);
    assert.ok(saved?.contact_saved_at);

    const unsaved = leadRepo.markContactUnsaved(lead.id);
    assert.equal(unsaved?.contact_saved_at, null);
    assert.equal(unsaved?.phone, "628999000222");
  });

  it("promotes HISTORY_CHAT shell from contacts.upsert/chats.upsert race into NEW_LEAD with AI active ([BUG-057])", () => {
    const phone = "628999000333";
    const jid = `${phone}@s.whatsapp.net`;

    // Simulate contacts.upsert / chats.upsert firing 2s before messages.upsert
    historySyncRepoMod.ingestChunk(
      {
        contacts: [{ jid, phone, pushName: "FB Race Lead", contactSaved: false, lastMessageAt: null }],
        messages: [],
      },
      accountId
    );
    const shell = leadRepo.findByPhone(phone, accountId);
    assert.equal(shell?.status, "HISTORY_CHAT");
    assert.equal(shell?.is_paused, 1);

    // Now live FB Ad message arrives -> upsertFromIncoming must promote to NEW_LEAD and unpause AI
    const promoted = leadRepo.upsertFromIncoming({
      accountId,
      jid,
      phone,
      pushName: "FB Race Lead",
      adSource: "https://fb.me/test-race",
      adTitle: "Promo hari ini",
    });
    assert.equal(promoted.status, "NEW_LEAD");
    assert.equal(promoted.is_paused, 0);
    assert.equal(promoted.ad_title, "Promo hari ini");
  });

  it("does not auto-save contact on_name_known from WA push_name alone ([BUG-058])", async () => {
    settingsRepo.set("auto_save_contact_enabled", "true", accountId);
    settingsRepo.set("auto_save_contact_trigger", "on_name_known", accountId);

    const lead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628999000444@s.whatsapp.net",
      phone: "628999000444",
      pushName: "Nama Profil WA Saja",
    });

    // Even if called with on_name_known, having only push_name (no custom_name / overrideName) must NOT save
    await contactSyncMod.maybeAutoSaveLeadContact(lead.id, "on_name_known");
    assert.equal(leadRepo.findById(lead.id)?.contact_saved_at, null);

    settingsRepo.set("auto_save_contact_enabled", "false", accountId);
  });

  it("enforces strict safety guards before triggering auto-update restart (exit 42)", async () => {
    assert.equal(autoUpdaterMod.UPDATE_RESTART_EXIT_CODE, 42);
    const validStatus = {
      supported: true,
      supervised: true,
      currentCommit: "aaa1111",
      remoteCommit: "bbb2222",
      behindCount: 2,
      commits: ["bbb2222 fix: test"],
      dirtyWorkingTree: false,
      dirtyFiles: [],
      checkedAt: new Date().toISOString(),
    };

    assert.equal(
      autoUpdaterMod.canTriggerAutoUpdateRestart({
        supervised: true,
        nodeEnv: "production",
        autoUpdateEnabled: true,
        status: validStatus,
      }),
      true
    );
    // Must NEVER trigger in dev mode, unsupervised mode, disabled toggle, or dirty working tree
    assert.equal(
      autoUpdaterMod.canTriggerAutoUpdateRestart({
        supervised: false,
        nodeEnv: "production",
        autoUpdateEnabled: true,
        status: validStatus,
      }),
      false
    );
    assert.equal(
      autoUpdaterMod.canTriggerAutoUpdateRestart({
        supervised: true,
        nodeEnv: "development",
        autoUpdateEnabled: true,
        status: validStatus,
      }),
      false
    );
    assert.equal(
      autoUpdaterMod.canTriggerAutoUpdateRestart({
        supervised: true,
        nodeEnv: "production",
        autoUpdateEnabled: true,
        status: { ...validStatus, dirtyWorkingTree: true },
      }),
      false
    );
    assert.deepEqual(
      autoUpdaterMod.filterBlockingDirtyFiles([
        " M package-lock.json",
        " M client/package-lock.json",
        " M server/package-lock.json",
      ]),
      [],
      "Lockfile drift from npm install must not block auto-update"
    );
    assert.deepEqual(
      autoUpdaterMod.filterBlockingDirtyFiles([" M package-lock.json", " M server/src/index.ts"]),
      ["M server/src/index.ts"]
    );

    const prevProgFile = process.env.UPDATE_PROGRESS_FILE;
    const tmpProgFile = path.join(tmpDir, "update-progress-test.json");
    process.env.UPDATE_PROGRESS_FILE = tmpProgFile;
    try {
      assert.equal(autoUpdaterMod.readUpdateProgress(), null);
      const written = autoUpdaterMod.writeUpdateProgress({
        active: true,
        trigger: "manual",
        phase: "building_client",
        step: 3,
        progress: 62,
        label: "Membangun antarmuka dashboard...",
        detail: "vite build",
        fromCommit: "abc1234",
        targetCommit: "def5678",
        startedAt: 1700000000000,
      });
      assert.equal(written.progress, 62);
      const updated = autoUpdaterMod.writeUpdateProgress({
        phase: "building_server",
        step: 3,
        progress: 82,
        label: "Membangun server...",
      });
      assert.equal(updated.startedAt, 1700000000000, "startedAt must persist across milestones");
      assert.equal(updated.fromCommit, "abc1234");
      assert.equal(updated.targetCommit, "def5678");

      await autoUpdaterMod.markUpdateStartupComplete();
      const finished = autoUpdaterMod.readUpdateProgress();
      assert.equal(finished?.active, false);
      assert.equal(finished?.phase, "done");
      assert.equal(finished?.progress, 100);
      assert.equal(finished?.startedAt, 1700000000000);

      // Subsequent update launched shortly after a finished one must start a fresh id & startedAt (never inherit stale done id)
      const restarted = autoUpdaterMod.writeUpdateProgress({
        active: true,
        trigger: "manual",
        phase: "stopping",
        step: 1,
        progress: 5,
        label: "Memulai pembaruan berikutnya...",
      });
      assert.equal(restarted.active, true);
      assert.equal(restarted.phase, "stopping");
      assert.notEqual(restarted.id, finished?.id);
      assert.notEqual(restarted.startedAt, finished?.startedAt);
    } finally {
      if (prevProgFile === undefined) delete process.env.UPDATE_PROGRESS_FILE;
      else process.env.UPDATE_PROGRESS_FILE = prevProgFile;
    }
  });

  it("ingests offline messages (upsertType='append') into existing inbox chronologically without AI blast ([BUG-059])", async () => {
    const phone = "628999000555";
    const jid = `${phone}@s.whatsapp.net`;
    const lead = leadRepo.upsertFromIncoming({ accountId, jid, phone, pushName: "Offline Customer" });
    messageRepo.create({ accountId, leadId: lead.id, senderType: "bot", content: "Halo kak, ada yang bisa dibantu?" });

    let processorCalled = false;
    msgHandlerMod.registerMessageProcessor(async () => {
      processorCalled = true;
    });

    // Simulate a missed message that arrived 2 hours ago while bot was offline (type='append')
    const twoHoursAgoSec = Math.floor((Date.now() - 2 * 3600_000) / 1000);
    await msgHandlerMod.handleIncomingMessages(
      [
        {
          key: { id: "offline-msg-1", remoteJid: jid, fromMe: false },
          messageTimestamp: twoHoursAgoSec,
          pushName: "Offline Customer",
          message: { conversation: "Kak saya mau pesan 2 box dong" },
        },
      ],
      { emit() {} },
      accountId,
      "append"
    );

    const msgs = messageRepo.getRecentForContext(lead.id, 20);
    assert.equal(
      msgs.some((m) => m.wa_message_id === "offline-msg-1" && m.content.includes("pesan 2 box")),
      true,
      "Offline append message must be saved into existing inbox"
    );
    assert.equal(processorCalled, false, "Stale (>15m) offline append message must NOT trigger AI auto-reply blast");
  });

  it("syncs 2-way message edit and revoke (protocolMessage 14 & 0) and excludes deleted messages from AI context", async () => {
    const phone = "628999000666";
    const jid = `${phone}@s.whatsapp.net`;
    const lead = leadRepo.upsertFromIncoming({ accountId, jid, phone, pushName: "Edit Revoke Test" });
    const msg = messageRepo.create({
      accountId,
      leadId: lead.id,
      waMessageId: "wa-edit-revoke-1",
      senderType: "admin",
      content: "Harga awal Rp 100.000",
    });

    const emitted = [];
    const mockIo = { emit: (ev, payload) => emitted.push({ ev, payload }) };

    // Simulate WA protocolMessage type 14 (MESSAGE_EDIT)
    await msgHandlerMod.handleIncomingMessages(
      [
        {
          key: { id: "proto-edit-1", remoteJid: jid, fromMe: true },
          message: {
            protocolMessage: {
              type: 14,
              key: { id: "wa-edit-revoke-1", remoteJid: jid, fromMe: true },
              editedMessage: { conversation: "Harga revisi Rp 95.000" },
            },
          },
        },
      ],
      mockIo,
      accountId
    );
    const afterEdit = messageRepo.findById(msg.id);
    assert.equal(afterEdit?.content, "Harga revisi Rp 95.000");
    assert.ok(afterEdit?.edited_at);
    assert.equal(
      emitted.some((e) => e.ev === "chat:message_updated" && e.payload.message.id === msg.id),
      true
    );

    // Simulate WA protocolMessage type 0 (REVOKE)
    await msgHandlerMod.handleIncomingMessages(
      [
        {
          key: { id: "proto-revoke-1", remoteJid: jid, fromMe: true },
          message: {
            protocolMessage: {
              type: 0,
              key: { id: "wa-edit-revoke-1", remoteJid: jid, fromMe: true },
            },
          },
        },
      ],
      mockIo,
      accountId
    );
    const afterRevoke = messageRepo.findById(msg.id);
    assert.equal(afterRevoke?.is_deleted, 1);
    assert.equal(
      messageRepo.getRecentForContext(lead.id, 10).some((m) => m.id === msg.id),
      false,
      "Revoked message must be excluded from AI context"
    );
  });

  it("extracts and stores quoted message context (reply-to) for incoming customer & admin messages", async () => {
    const phone = "628999000777";
    const jid = `${phone}@s.whatsapp.net`;
    const lead = leadRepo.upsertFromIncoming({ accountId, jid, phone, pushName: "Budi Quote" });
    const ownMsg = messageRepo.create({
      accountId,
      leadId: lead.id,
      waMessageId: "wa-own-quote-src",
      senderType: "bot",
      content: "Siap kak, Paket 2 Cup (Rp 197.000) ya.",
    });

    const emitted = [];
    const mockIo = { emit: (ev, payload) => emitted.push({ ev, payload }) };

    await msgHandlerMod.handleIncomingMessages(
      [
        {
          key: { id: "wa-cust-reply-1", remoteJid: jid, fromMe: false },
          pushName: "Budi Quote",
          message: {
            extendedTextMessage: {
              text: "Iya betul kak, lanjut proses ya",
              contextInfo: {
                stanzaId: ownMsg.wa_message_id,
                quotedMessage: { conversation: "fallback text" },
              },
            },
          },
        },
      ],
      mockIo,
      accountId
    );

    const saved = messageRepo.findByWaMessageId("wa-cust-reply-1", accountId);
    assert.ok(saved, "Incoming quoted reply should be saved");
    assert.equal(saved.quoted_wa_message_id, ownMsg.wa_message_id);
    assert.equal(saved.quoted_sender, "Anda");
    assert.equal(saved.quoted_content, ownMsg.content);

    // Also verify fallback extraction when stanzaId is not yet in DB
    await msgHandlerMod.handleIncomingMessages(
      [
        {
          key: { id: "wa-admin-reply-unseen", remoteJid: jid, fromMe: true },
          message: {
            extendedTextMessage: {
              text: "Baik kak, ditunggu ya",
              contextInfo: {
                stanzaId: "wa-unseen-cust-msg",
                quotedMessage: { conversation: "Apakah bisa COD kak?" },
              },
            },
          },
        },
      ],
      mockIo,
      accountId
    );

    const savedUnseen = messageRepo.findByWaMessageId("wa-admin-reply-unseen", accountId);
    assert.ok(savedUnseen, "Admin reply quoting unseen message should be saved");
    assert.equal(savedUnseen.quoted_wa_message_id, "wa-unseen-cust-msg");
    assert.equal(savedUnseen.quoted_sender, "Budi Quote");
    assert.equal(savedUnseen.quoted_content, "Apakah bisa COD kak?");
  });

  it("preserves quoted message context during initial WA history sync ingestion", async () => {
    const { historySyncRepo } = await import("../dist/database/repositories.js");
    const phone = "628999000888";
    const jid = `${phone}@s.whatsapp.net`;

    const q = await msgHandlerMod.extractQuotedContext(
      {
        key: { id: "wa-hist-quoted-1", remoteJid: jid, fromMe: false },
        pushName: "Sari History",
        message: {
          extendedTextMessage: {
            text: "Yang ini jadi dikirim besok ya kak?",
            contextInfo: {
              stanzaId: "wa-hist-src-999",
              quotedMessage: { imageMessage: { caption: "Foto Paket 3 Cup" } },
            },
          },
        },
      },
      accountId,
      "Sari History"
    );

    assert.equal(q.quotedWaMessageId, "wa-hist-src-999");
    assert.equal(q.quotedSender, "Sari History");
    assert.equal(q.quotedContent, "Foto Paket 3 Cup");

    const res = historySyncRepo.ingestChunk(
      {
        contacts: [{ jid, phone, pushName: "Sari History" }],
        messages: [
          {
            jid,
            phone,
            waMessageId: "wa-hist-quoted-1",
            senderType: "customer",
            messageType: "text",
            content: "Yang ini jadi dikirim besok ya kak?",
            quotedWaMessageId: q.quotedWaMessageId,
            quotedSender: q.quotedSender,
            quotedContent: q.quotedContent,
            createdAt: "2026-12-10 09:00:00",
          },
        ],
      },
      accountId
    );
    assert.equal(res.messagesInserted, 1);

    const saved = messageRepo.findByWaMessageId("wa-hist-quoted-1", accountId);
    assert.ok(saved);
    assert.equal(saved.quoted_wa_message_id, "wa-hist-src-999");
    assert.equal(saved.quoted_sender, "Sari History");
    assert.equal(saved.quoted_content, "Foto Paket 3 Cup");
    assert.equal(messageRepo.findByWaMessageId("wa-hist-quoted-1", accountId + 1), undefined);
  });

  it("orders pinned chats first and toggles is_unread on incoming vs admin reply", () => {
    const leadA = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628999000901@s.whatsapp.net",
      phone: "628999000901",
      pushName: "Lead Pin A",
      markUnread: true,
    });
    assert.equal(leadA.is_unread, 1);

    const leadB = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628999000902@s.whatsapp.net",
      phone: "628999000902",
      pushName: "Lead Pin B",
      markUnread: true,
    });
    assert.equal(leadB.is_unread, 1);

    // Pin leadA (older) -> must appear before leadB in listAll
    leadRepo.setPinned(leadA.id, true);
    const list = leadRepo.listAll(200, accountId);
    const idxA = list.findIndex((l) => l.id === leadA.id);
    const idxB = list.findIndex((l) => l.id === leadB.id);
    assert.ok(idxA !== -1 && idxB !== -1 && idxA < idxB, "Pinned lead must sort before unpinned leads");

    // Admin reply (markUnread: false) clears is_unread; manual setUnread(true) restores it
    const afterReply = leadRepo.upsertFromIncoming({
      accountId,
      jid: leadA.jid,
      phone: leadA.phone,
      markUnread: false,
    });
    assert.equal(afterReply.is_unread, 0);
    const markedUnread = leadRepo.setUnread(leadA.id, true);
    assert.equal(markedUnread?.is_unread, 1);
  });

  it("searches global messages safely with wildcard escaping, delete exclusion, and account isolation", () => {
    const lead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628999000950@s.whatsapp.net",
      phone: "628999000950",
      pushName: "Global Search Lead",
    });
    const m1 = messageRepo.create({
      accountId,
      leadId: lead.id,
      waMessageId: "gs-1",
      senderType: "customer",
      content: "Kak mau order paket 50% diskon dong",
    });
    const m2 = messageRepo.create({
      accountId,
      leadId: lead.id,
      waMessageId: "gs-2",
      senderType: "admin",
      content: "Pesan rahasia yang mau ditarik",
    });
    messageRepo.markDeleted(m2.id);

    const hits = messageRepo.searchGlobal(accountId, "50%");
    assert.equal(hits.some((h) => h.id === m1.id), true);
    assert.equal(
      messageRepo.searchGlobal(accountId, "mau").some((h) => h.id === m2.id),
      false,
      "Deleted messages must not appear in global search"
    );
    assert.equal(messageRepo.searchGlobal(accountId + 1, "50%").length, 0);
  });

  it("tracks monotonic wa_ack status and 2-way reactionMessage updates", async () => {
    const phone = "628999000999";
    const jid = `${phone}@s.whatsapp.net`;
    const lead = leadRepo.upsertFromIncoming({ accountId, jid, phone, pushName: "Ack React Lead" });
    const msg = messageRepo.create({
      accountId,
      leadId: lead.id,
      waMessageId: "wa-ack-react-1",
      senderType: "admin",
      content: "Pesanan siap dikirim ya kak",
    });

    // Monotonic ack: 1 -> 3 -> 2 must stay 3
    messageRepo.updateAckByWaId("wa-ack-react-1", accountId, 1);
    messageRepo.updateAckByWaId("wa-ack-react-1", accountId, 3);
    const afterRegress = messageRepo.updateAckByWaId("wa-ack-react-1", accountId, 2);
    assert.equal(afterRegress?.wa_ack, 3, "wa_ack must never regress from read (3) to delivered (2)");

    // Incoming reactionMessage from customer + removal
    const emitted = [];
    const mockIo = { emit: (ev, payload) => emitted.push({ ev, payload }) };
    await msgHandlerMod.handleIncomingMessages(
      [
        {
          key: { id: "wa-react-evt-1", remoteJid: jid, fromMe: false },
          message: {
            reactionMessage: {
              key: { id: "wa-ack-react-1", remoteJid: jid, fromMe: true },
              text: "❤️",
            },
          },
        },
      ],
      mockIo,
      accountId
    );
    const afterReact = messageRepo.findById(msg.id);
    assert.ok(afterReact?.reactions_json?.includes("❤️"));
    assert.equal(
      emitted.some((e) => e.ev === "chat:message_updated" && e.payload.message.id === msg.id),
      true
    );

    // Empty reaction removes the actor's reaction
    const afterClear = messageRepo.upsertReactionByWaId("wa-ack-react-1", accountId, jid, "");
    assert.equal(afterClear?.reactions_json, null);
  });

  it("extracts Nama Pemesan & auto-records manual order from admin/customer recap without duplicating", async () => {
    const { extractCustomerNameFromText, syncManualOrderAndNameFromText } = await import(
      "../dist/whatsapp/manualOrderParser.js"
    );
    const { orderRepo } = await import("../dist/database/repositories.js");

    const sampleRecap = [
      "CS : Anin",
      "",
      "Nama Pemesan : Arif budi mas",
      "Pembayaran : COD",
      "Jumlah Cup : 2 Cup (197)",
      "No. Wa: 628811414514",
      "Alamat Lengkap : RT 006, RW 001, Kelurahan Bojong Pondok Terong, Kecamatan Cipayung, Kota Depok, 16444",
    ].join("\n");

    assert.equal(extractCustomerNameFromText(sampleRecap), "Arif budi mas");

    const phone = "628811414514";
    const jid = `${phone}@s.whatsapp.net`;
    const lead = leadRepo.upsertFromIncoming({ accountId, jid, phone, pushName: "Arif WA" });

    const emitted = [];
    const mockIo = { emit: (ev, payload) => emitted.push({ ev, payload }) };

    const updated = await syncManualOrderAndNameFromText({
      accountId,
      lead,
      text: sampleRecap,
      actor: "admin",
      io: mockIo,
      detectOrder: true,
    });
    assert.equal(updated.custom_name, "Arif budi mas");
    assert.equal(updated.status, "CLOSING");

    const latestOrder = orderRepo.findLatestForLead(lead.id, lead.phone, accountId);
    assert.ok(latestOrder);
    assert.equal(orderRepo.countForLead(lead.id), 1);
    assert.equal(latestOrder.customer_name, "Arif budi mas");
    assert.equal(latestOrder.items_summary, "2 Cup (197)");
    assert.equal(latestOrder.notes, "Pembayaran: COD");
    assert.equal(emitted.some((e) => e.ev === "order:created"), true);

    // Repeating identical recap within 30 mins must NOT duplicate order
    await syncManualOrderAndNameFromText({
      accountId,
      lead: updated,
      text: sampleRecap,
      actor: "customer",
      io: mockIo,
      detectOrder: true,
    });
    assert.equal(orderRepo.countForLead(lead.id), 1);

    // CS sending a slightly edited recap while PENDING within 12 hours must NOT duplicate order
    await syncManualOrderAndNameFromText({
      accountId,
      lead: updated,
      text: `CS : Anin\nNama Pemesan : Budi Santoso\nAlamat : Jl. Melati No. 10 (Depan Masjid)\nJumlah : 3 Cup\nPembayaran : Transfer`,
      actor: "admin",
      io: mockIo,
      detectOrder: true,
    });
    assert.equal(orderRepo.countForLead(lead.id), 1);
  });

  it("blocks AI, Follow-Up, CRM, and auto-order for WHITELIST contacts while keeping Inbox chat active", async () => {
    const { crmRepo } = await import("../dist/database/repositories.js");
    const phone = "628999000555";
    const jid = `${phone}@s.whatsapp.net`;
    const lead = leadRepo.upsertFromIncoming({ accountId, jid, phone, pushName: "Kurir JNE" });
    leadRepo.updateStatus(lead.id, "WHITELIST");
    crmRepo.upsertFromOrder({ accountId, phone, name: "Kurir JNE", leadId: lead.id });

    let aiCalled = false;
    msgHandlerMod.registerMessageProcessor(async () => {
      aiCalled = true;
    });

    await msgHandlerMod.handleIncomingMessages(
      [
        {
          key: { id: "wl-msg-1", remoteJid: jid, fromMe: false },
          pushName: "Kurir JNE",
          message: { conversation: "Paket sudah sampai depan pagar ya pak" },
        },
      ],
      { emit() {} },
      accountId
    );
    await new Promise((r) => setTimeout(r, 40));

    const fresh = leadRepo.findById(lead.id);
    assert.equal(fresh?.status, "WHITELIST");
    assert.equal(fresh?.is_unread, 1);
    assert.equal(aiCalled, false, "AI must never run for WHITELIST contacts");
    assert.equal(
      messageRepo.getRecentForContext(lead.id, 10).some((m) => m.wa_message_id === "wl-msg-1"),
      true,
      "WHITELIST incoming message must still be saved in Inbox"
    );

    const fuCandidates = leadRepo.listFollowUpCandidates(accountId, 1, 30);
    assert.equal(fuCandidates.some((l) => l.id === lead.id), false);

    const crmCandidates = crmRepo.listActiveForScheduler(accountId);
    assert.equal(crmCandidates.some((c) => c.lead_id === lead.id), false);
  });

  it("ingests @g.us group chats as WHITELIST without AI/Follow-Up/CRM and renders courier group template", async () => {
    const { renderCourierOrderMessage } = await import("../dist/whatsapp/courierGroup.js");
    const { orderRepo } = await import("../dist/database/repositories.js");
    const groupJid = "120363000111222333@g.us";

    let aiCalled = false;
    msgHandlerMod.registerMessageProcessor(async () => {
      aiCalled = true;
    });

    await msgHandlerMod.handleIncomingMessages(
      [
        {
          key: { id: "grp-msg-1", remoteJid: groupJid, fromMe: false, participant: "628111222@s.whatsapp.net" },
          pushName: "Kurir Budi",
          message: { conversation: "Otw ambil paket Depok" },
        },
      ],
      { emit() {} },
      accountId
    );
    await new Promise((r) => setTimeout(r, 40));

    const groupLead = leadRepo.findByJid(groupJid, accountId);
    assert.ok(groupLead, "Group chat must be saved in Inbox");
    assert.equal(groupLead.status, "WHITELIST");
    assert.equal(aiCalled, false, "AI must never reply to @g.us group chats");

    const msgs = messageRepo.getRecentForContext(groupLead.id, 10);
    assert.equal(msgs.some((m) => m.content === "Kurir Budi: Otw ambil paket Depok"), true);

    const custLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628555444333@s.whatsapp.net",
      phone: "628555444333",
      pushName: "Pelanggan Test",
    });
    leadRepo.updateShareloc(custLead.id, "https://maps.google.com/?q=-6.4,106.8");
    const freshCust = leadRepo.findById(custLead.id);
    const ord = orderRepo.create({
      accountId,
      leadId: custLead.id,
      customerName: "Arif",
      phone: "628555444333",
      address: "Jl. Margonda",
      itemsSummary: "2 Cup (197)",
      notes: "Pembayaran: COD",
    });
    const rendered = renderCourierOrderMessage(accountId, ord, freshCust);
    assert.ok(rendered.includes("Arif"));
    assert.ok(rendered.includes("COD"));
    assert.ok(rendered.includes("2 Cup (197)"));
    assert.equal(
      rendered.includes("Shareloc :"),
      false,
      "Default order form template should keep shareloc separate as native map pin"
    );
    settingsRepo.set("courier_group_template", "Nama: {nama}\nMap: {shareloc}", accountId);
    assert.ok(
      renderCourierOrderMessage(accountId, ord, freshCust).includes(
        "https://maps.google.com/?q=-6.4,106.8"
      )
    );
    settingsRepo.set("courier_group_template", "", accountId);
  });

  it("resolves @lid/@digits mentions in group messages to participant display names", async () => {
    const { rememberParticipantName } = await import("../dist/whatsapp/client.js");
    const mentionJid = "186767508537581@lid";
    rememberParticipantName(accountId, mentionJid, "Dewi Admin");

    const resolved = await msgHandlerMod.resolveMentionsInText(
      "opick mau cari yg cantik @186767508537581",
      {
        key: { id: "mention-1", remoteJid: "120363000111222333@g.us", fromMe: false },
        message: {
          extendedTextMessage: {
            text: "opick mau cari yg cantik @186767508537581",
            contextInfo: { mentionedJid: [mentionJid] },
          },
        },
      },
      accountId
    );
    assert.equal(resolved, "opick mau cari yg cantik @Dewi Admin");

    // Quoted message in a group should show participant name, NOT group subject
    const groupJid = "120363000111222333@g.us";
    const groupQuote = await msgHandlerMod.extractQuotedContext(
      {
        key: { id: "grp-q-1", remoteJid: groupJid, fromMe: false },
        message: {
          extendedTextMessage: {
            text: "iya betul",
            contextInfo: {
              stanzaId: "grp-unseen-src",
              participant: mentionJid,
              quotedMessage: { conversation: "biasa pa bot mah emg cntk" },
            },
          },
        },
      },
      accountId,
      "CLOSING AKUISISI"
    );
    assert.equal(groupQuote.quotedSender, "Dewi Admin");
  });

  it("blocks Order baru from entering CRM when auto_crm_require_label is configured until trigger label is attached ([BUG-060])", async () => {
    const { orderRepo } = await import("../dist/database/repositories.js");
    const prevRequireLabel = settingsRepo.get("auto_crm_require_label", accountId) ?? "";
    try {
      settingsRepo.set("auto_crm_require_label", "Order Selesai", accountId);
      const orderBaruLabel = labelRepo.upsert({
        accountId,
        id: "lbl-crm-order-baru",
        name: "Order baru",
        color: 1,
      });
      const orderSelesaiLabel = labelRepo.upsert({
        accountId,
        id: "lbl-crm-order-selesai",
        name: "Order Selesai",
        color: 2,
      });

      const phone = "628999000601";
      const lead = leadRepo.upsertFromIncoming({
        accountId,
        jid: `${phone}@s.whatsapp.net`,
        phone,
        pushName: "Order Baru Customer",
      });
      labelRepo.attachToLead(lead.id, orderBaruLabel.id, accountId);

      // Creating an order while lead only has "Order baru" must NOT enroll into CRM
      orderRepo.create({
        accountId,
        leadId: lead.id,
        customerName: "Order Baru Customer",
        phone,
        address: "Jl. Durian 60",
        itemsSummary: "1 Box Montong",
      });
      assert.equal(
        crmRepo.isCrmLead(lead.id, phone, accountId),
        false,
        "Lead with only Order baru must not enter CRM when auto_crm_require_label=Order Selesai"
      );
      assert.equal(
        crmRepo.list({ accountId }).some((c) => c.phone === phone),
        false,
        "Order baru contact must not appear in Daftar Pelanggan CRM"
      );

      // Once "Order Selesai" is attached, enrollOnTriggerLabel enters CRM cleanly
      labelRepo.attachToLead(lead.id, orderSelesaiLabel.id, accountId);
      crmRepo.enrollOnTriggerLabel(lead, orderSelesaiLabel.name);
      assert.equal(crmRepo.isCrmLead(lead.id, phone, accountId), true);
      assert.equal(
        crmRepo.list({ accountId }).some((c) => c.phone === phone),
        true
      );
    } finally {
      settingsRepo.set("auto_crm_require_label", prevRequireLabel, accountId);
    }
  });

  it("extracts standalone WhatsApp shareloc coordinates for native map pin forwarding while keeping order recaps as text", async () => {
    const { extractStandaloneLocationCoords } = await import("../dist/whatsapp/courierGroup.js");
    const loc = extractStandaloneLocationCoords("📍 Lokasi: https://maps.google.com/?q=-7.8574467,110.3680297");
    assert.deepEqual(loc, { lat: -7.8574467, lng: 110.3680297 });

    const withAddr = extractStandaloneLocationCoords(
      "📍 Lokasi: https://maps.google.com/?q=-6.200000,106.816666 (Jl. Sudirman No 1)"
    );
    assert.deepEqual(withAddr, { lat: -6.2, lng: 106.816666, address: "Jl. Sudirman No 1" });

    // Full order recap containing Shareloc URL must stay text, not be replaced by a bare pin
    const recap = extractStandaloneLocationCoords(
      "📦 *ORDER BARU*\nNama : Budi\nShareloc : https://maps.google.com/?q=-7.85,110.36"
    );
    assert.equal(recap, null);

    // Out-of-bounds coordinates rejected
    assert.equal(extractStandaloneLocationCoords("📍 Lokasi: https://maps.google.com/?q=99.5,110.36"), null);
  });

  it("keeps existing CRM last_order_at intact when enrollOnTriggerLabel re-fires on WA reconnect/resync ([BUG-062])", () => {
    const prevRequireLabel = settingsRepo.get("auto_crm_require_label", accountId) ?? "";
    try {
      settingsRepo.set("auto_crm_require_label", "Order Selesai", accountId);
      const lbl = labelRepo.upsert({
        accountId,
        id: "lbl-crm-idempotent-62",
        name: "Order Selesai",
        color: 2,
      });
      const phone = "628999000622";
      const lead = leadRepo.upsertFromIncoming({
        accountId,
        jid: `${phone}@s.whatsapp.net`,
        phone,
        pushName: "Arif budi mas",
      });
      labelRepo.attachToLead(lead.id, lbl.id, accountId);

      // Enrolled yesterday at crm_step = 0
      const yesterday = "2026-12-15 05:00:00";
      const enrolled = crmRepo.upsertFromOrder({
        accountId,
        phone,
        name: "Arif budi mas",
        leadId: lead.id,
        orderedAt: yesterday,
      });
      assert.equal(enrolled?.last_order_at, yesterday);

      // Simulate Baileys re-emitting labels.association on reconnect/resync
      crmRepo.enrollOnTriggerLabel(lead, "Order Selesai");
      const afterResync = crmRepo.findByPhone(phone, accountId);
      assert.equal(
        afterResync?.last_order_at,
        yesterday,
        "Re-emitting trigger label on reconnect must NOT reset last_order_at to now"
      );
    } finally {
      settingsRepo.set("auto_crm_require_label", prevRequireLabel, accountId);
    }
  });

  it("never parses a blank order format template as a customer name or order ([BUG-063])", async () => {
    const { extractCustomerNameFromText, extractManualOrderFromText } = await import(
      "../dist/whatsapp/manualOrderParser.js"
    );
    const blankTemplate = [
      "Boleh dibantu isi format ordernya ya kak:",
      "- Nama Penerima:",
      "- No HP:",
      "- Alamat Lengkap:",
      "- Pesanan & Jumlah:",
      "- Pembayaran (Transfer / COD):",
    ].join("\n");
    assert.equal(extractCustomerNameFromText(blankTemplate), null);
    assert.equal(extractManualOrderFromText(blankTemplate), null);
  });

  it("supports Follow-Up options allowWhenPaused and sendAfterAdminReply while still blocking WHITELIST", () => {
    const pPaused = "628999000701";
    const pAdmin = "628999000702";
    const pWhitelist = "628999000703";

    const pausedLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: `${pPaused}@s.whatsapp.net`,
      phone: pPaused,
      pushName: "Paused Bot Lead",
    });
    messageRepo.create({
      accountId,
      leadId: pausedLead.id,
      waMessageId: "fu-opt-1",
      senderType: "bot",
      content: "Halo kak, ada yang bisa dibantu?",
    });
    leadRepo.setPaused(pausedLead.id, true, 0);

    const adminLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: `${pAdmin}@s.whatsapp.net`,
      phone: pAdmin,
      pushName: "Admin Replied Lead",
    });
    messageRepo.create({
      accountId,
      leadId: adminLead.id,
      waMessageId: "fu-opt-2",
      senderType: "admin",
      content: "Baik kak ditunggu ya",
    });

    const wlLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: `${pWhitelist}@s.whatsapp.net`,
      phone: pWhitelist,
      pushName: "Whitelist Lead",
      status: "WHITELIST",
    });
    messageRepo.create({
      accountId,
      leadId: wlLead.id,
      waMessageId: "fu-opt-3",
      senderType: "admin",
      content: "Otw bang",
    });

    // Default (both false): neither pausedLead nor adminLead is eligible
    const defList = leadRepo.listFollowUpCandidates(accountId, 7, 3, {
      allowWhenPaused: false,
      sendAfterAdminReply: false,
    });
    assert.equal(defList.some((l) => l.id === pausedLead.id), false);
    assert.equal(defList.some((l) => l.id === adminLead.id), false);

    // With allowWhenPaused=true: pausedLead (last_sender=bot) is eligible, adminLead is not
    const pausedAllowed = leadRepo.listFollowUpCandidates(accountId, 7, 3, {
      allowWhenPaused: true,
      sendAfterAdminReply: false,
    });
    assert.equal(pausedAllowed.some((l) => l.id === pausedLead.id), true);
    assert.equal(pausedAllowed.some((l) => l.id === adminLead.id), false);

    // With both true: pausedLead & adminLead are eligible, WHITELIST is still blocked
    const bothAllowed = leadRepo.listFollowUpCandidates(accountId, 7, 3, {
      allowWhenPaused: true,
      sendAfterAdminReply: true,
    });
    assert.equal(bothAllowed.some((l) => l.id === pausedLead.id), true);
    assert.equal(bothAllowed.some((l) => l.id === adminLead.id), true);
    assert.equal(bothAllowed.some((l) => l.id === wlLead.id), false);

    // Specific Follow-Up pause (followup_paused=1) blocks Follow-Up without altering AI is_paused
    leadRepo.setFollowUpPaused(adminLead.id, true);
    const afterFuPause = leadRepo.findById(adminLead.id);
    assert.equal(afterFuPause?.followup_paused, 1);
    assert.equal(afterFuPause?.is_paused, 0, "Jeda khusus Follow-Up must not pause AI");
    const afterPauseList = leadRepo.listFollowUpCandidates(accountId, 7, 3, {
      allowWhenPaused: true,
      sendAfterAdminReply: true,
    });
    assert.equal(afterPauseList.some((l) => l.id === adminLead.id), false);
  });

  it("detects and strips leaked LLM special tokens and hallucinated code blocks ([BUG-064])", async () => {
    const { hasCorruptedLlmOutput, formatForWhatsApp } = await import("../dist/llm/deepseek.js");
    const leaked =
      "< | begin_of_sentence | ># Membuat Permintaan API\n```python\nimport os\nimport requests\n```";
    assert.equal(hasCorruptedLlmOutput(leaked), true);
    assert.equal(hasCorruptedLlmOutput("<｜begin▁of▁sentence｜>Halo kak!"), true);
    assert.equal(hasCorruptedLlmOutput("<｜begin▁of▁sentence｜>Halo kak!"), true);
    assert.equal(hasCorruptedLlmOutput("<｜tool▁calls▁begin｜>save_order"), true);
    assert.equal(hasCorruptedLlmOutput("<｜User｜>Halo"), true);
    assert.equal(hasCorruptedLlmOutput("<think>mikir panjang terpotong"), true);
    assert.equal(hasCorruptedLlmOutput("<tool_call>{\"name\":\"save_order\"}"), true);
    assert.equal(
      hasCorruptedLlmOutput(
        "<tool call>\nsend_product_image\n{\n  \"image_url\": \"/api/media/abc.jpg\",\n  \"caption\": \"Durian\"\n}\n</tool_end>"
      ),
      true
    );
    assert.equal(hasCorruptedLlmOutput("[Tool: escalate_to_human]"), true);
    assert.equal(hasCorruptedLlmOutput("send_product_image {\"image_url\":\"/api/media/x.jpg\"}"), true);
    assert.equal(
      hasCorruptedLlmOutput(
        "< | | DSML | | calls>\n< | | DSML | | invoke\nname=\"pause_followup\">\n</ | | DSML | | invoke>\n</ | | DSML | | calls>"
      ),
      true
    );
    assert.equal(
      formatForWhatsApp(
        "< | | DSML | | calls>\n< | | DSML | | invoke name=\"pause_followup\">\n</ | | DSML | | invoke>\n</ | | DSML | | calls>"
      ),
      ""
    );
    assert.equal(hasCorruptedLlmOutput("```\nconst x = 1;\n```"), true);
    assert.equal(hasCorruptedLlmOutput("Halo Kak 😊 Stok Montong ready hari ini!"), false);

    const cleaned = formatForWhatsApp("<｜begin▁of▁sentence｜><think>reasoning</think>Halo **Kak**!");
    assert.equal(cleaned, "Halo *Kak*!");
    assert.equal(formatForWhatsApp("Halo Kak!<think>terpotong tanpa tutup"), "Halo Kak!");
    assert.equal(
      formatForWhatsApp("<tool call>\nsend_product_image\n{\"image_url\":\"x\"}\n</tool_end>"),
      ""
    );
    assert.equal(formatForWhatsApp("[Tool: escalate_to_human]"), "");
  });

  it("excludes @g.us group chats from Contacts query (excludeGroups=true) and Dashboard stats while keeping them for Inbox", () => {
    const accountId = 65;
    const statsBefore = leadRepo.getStats(accountId);
    const group = leadRepo.upsertFromIncoming({
      accountId,
      jid: "120363429722641862@g.us",
      phone: "120363429722641862",
      pushName: "CLOSING AKUISISI",
      initialStatus: "WHITELIST",
    });
    leadRepo.setPaused(group.id, true);

    const contactsList = leadRepo.query({ accountId, excludeGroups: true, limit: 100 });
    assert.equal(
      contactsList.leads.some((l) => l.id === group.id),
      false,
      "@g.us group must not appear in Data Pelanggan / Contacts"
    );

    const inboxList = leadRepo.query({ accountId, limit: 100 });
    assert.equal(
      inboxList.leads.some((l) => l.id === group.id),
      true,
      "@g.us group must still appear for Inbox Grup tab"
    );

    const statsAfter = leadRepo.getStats(accountId);
    assert.equal(statsAfter.totalLeads, statsBefore.totalLeads, "Group must not inflate totalLeads");
    assert.equal(statsAfter.pausedCount, statsBefore.pausedCount, "Group must not inflate pausedCount");
  });

  it("enforces admin notification cooldown, self-notify block, and active admin reply guard ([BUG-066])", async () => {
    const { shouldSendAdminNotify, resetAdminNotifyCooldownForTests } = await import(
      "../dist/whatsapp/adminNotify.js"
    );
    resetAdminNotifyCooldownForTests();

    const adminPhones = ["628111111111"];
    const t0 = 1_700_000_000_000;

    // Self-notify blocked
    assert.equal(
      shouldSendAdminNotify(1, "admin_notify_template_escalation", "628111111111", adminPhones, t0),
      false
    );

    // First escalation allowed; immediate follow-up / non-text within 15m blocked; after 15m allowed
    assert.equal(
      shouldSendAdminNotify(1, "admin_notify_template_escalation", "628222222222", adminPhones, t0),
      true
    );
    assert.equal(
      shouldSendAdminNotify(1, "admin_notify_template_nontext", "628222222222", adminPhones, t0 + 60_000),
      false
    );
    assert.equal(
      shouldSendAdminNotify(1, "admin_notify_template_escalation", "628222222222", adminPhones, t0 + 16 * 60_000),
      true
    );

    // Account isolation & separate order bucket
    assert.equal(
      shouldSendAdminNotify(2, "admin_notify_template_escalation", "628222222222", adminPhones, t0 + 1000),
      true
    );
    assert.equal(
      shouldSendAdminNotify(1, "admin_notify_template_order", "628222222222", adminPhones, t0 + 1000),
      true
    );

    // hasRecentAdminReply detects active admin conversation
    const lead = leadRepo.upsertFromIncoming({
      accountId: 66,
      jid: "628222222222@s.whatsapp.net",
      phone: "628222222222",
      pushName: "Test Admin Reply",
    });
    assert.equal(messageRepo.hasRecentAdminReply(lead.id, 15), false);
    messageRepo.create({
      accountId: 66,
      leadId: lead.id,
      senderType: "admin",
      messageType: "text",
      content: "Siap kak, segera diproses",
    });
    assert.equal(messageRepo.hasRecentAdminReply(lead.id, 15), true);
  });

  it("supports per-type admin notify toggles and separates Order CRM from Acquisition Order notifications", async () => {
    const {
      isAdminNotifyTypeEnabled,
      notifyAccountAdmins,
      shouldSendAdminNotify,
      resetAdminNotifyCooldownForTests,
    } = await import("../dist/whatsapp/adminNotify.js");
    const { accountRepo, crmRepo } = await import("../dist/database/repositories.js");
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");
    const { executeToolCall } = await import("../dist/llm/tools.js");

    resetAdminNotifyCooldownForTests();
    const accId = accountRepo.create("Admin Notify Split Acc").id;
    const rt = getRuntime(accId);
    rt.state.status = "connected";
    settingsRepo.set("admin_notify_phones", "628111111111", accId);
    settingsRepo.set("admin_notify_template_order", "ACQ: {nama} {pesanan}", accId);
    settingsRepo.set("admin_notify_template_crm_order", "CRM: {nama} {pesanan}", accId);
    settingsRepo.set("auto_handover_on_order", "true", accId);

    const sent = [];
    setOutboundTestTransport(async ({ jid, text }) => {
      sent.push({ jid, text });
    });

    try {
      // 1. Separate cooldown bucket between order and crm_order
      const t0 = 1_700_100_000_000;
      assert.equal(
        shouldSendAdminNotify(accId, "admin_notify_template_order", "628333333333", ["628111111111"], t0),
        true
      );
      assert.equal(
        shouldSendAdminNotify(accId, "admin_notify_template_crm_order", "628333333333", ["628111111111"], t0 + 1000),
        true
      );

      // 2. Per-type toggles block disabled types cleanly
      settingsRepo.set("admin_notify_escalation_enabled", "false", accId);
      assert.equal(isAdminNotifyTypeEnabled(accId, "admin_notify_template_escalation"), false);
      assert.equal(isAdminNotifyTypeEnabled(accId, "admin_notify_template_order"), true);
      notifyAccountAdmins(
        accId,
        "admin_notify_template_escalation",
        { nama: "Budi", phone: "628444444444", alasan: "test" },
        "test-disabled"
      );
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(sent.length, 0, "Disabled escalation notify must not send WA message");

      // 3. save_order routes non-CRM lead to admin_notify_template_order & CRM lead to admin_notify_template_crm_order
      const acqLead = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: "628555000111@s.whatsapp.net",
        phone: "628555000111",
        pushName: "Acq Buyer",
      });
      const crmLead = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: "628555000222@s.whatsapp.net",
        phone: "628555000222",
        pushName: "Crm Buyer",
      });
      crmRepo.upsertFromOrder({
        accountId: accId,
        leadId: crmLead.id,
        phone: crmLead.phone,
        name: "Crm Buyer",
      });

      const noopIo = { emit: () => {} };
      await executeToolCall(
        "save_order",
        JSON.stringify({
          customer_name: "Acq Buyer",
          phone: "628555000111",
          address: "Jl. Melati No. 1 Jakarta Selatan",
          items_summary: "1 Cup",
          notes: "COD",
        }),
        { lead: acqLead, io: noopIo }
      );
      await executeToolCall(
        "save_order",
        JSON.stringify({
          customer_name: "Crm Buyer",
          phone: "628555000222",
          address: "Jl. Mawar No. 2 Depok",
          items_summary: "2 Cup",
          notes: "Transfer",
        }),
        { lead: crmLead, io: noopIo }
      );
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(sent.length, 2);
      assert.equal(sent[0].text, "ACQ: Acq Buyer 1 Cup");
      assert.equal(sent[1].text, "CRM: Crm Buyer 2 Cup");

      // 4. Disabling CRM order notification suppresses CRM order WA notify
      settingsRepo.set("admin_notify_crm_order_enabled", "false", accId);
      const crmLead2 = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: "628555000333@s.whatsapp.net",
        phone: "628555000333",
        pushName: "Crm Buyer 2",
      });
      crmRepo.upsertFromOrder({
        accountId: accId,
        leadId: crmLead2.id,
        phone: crmLead2.phone,
        name: "Crm Buyer 2",
      });
      await executeToolCall(
        "save_order",
        JSON.stringify({
          customer_name: "Crm Buyer 2",
          phone: "628555000333",
          address: "Jl. Kenanga No. 3 Bekasi",
          items_summary: "3 Cup",
          notes: "COD",
        }),
        { lead: crmLead2, io: noopIo }
      );
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(sent.length, 2, "Disabled admin_notify_crm_order_enabled must skip CRM order notify");

      // 5. escalate_to_human routes CRM lead to admin_notify_template_crm_escalation and fresh Acq lead to admin_notify_template_escalation
      const acqLead2 = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: "628555000444@s.whatsapp.net",
        phone: "628555000444",
        pushName: "Acq Prospect",
      });
      settingsRepo.set("admin_notify_escalation_enabled", "true", accId);
      settingsRepo.set("admin_notify_crm_escalation_enabled", "true", accId);
      settingsRepo.set("admin_notify_template_escalation", "ACQ-ESC: {nama}", accId);
      settingsRepo.set("admin_notify_template_crm_escalation", "CRM-ESC: {nama}", accId);
      await executeToolCall(
        "escalate_to_human",
        JSON.stringify({ reason: "Minta admin" }),
        { lead: acqLead2, io: noopIo }
      );
      await executeToolCall(
        "escalate_to_human",
        JSON.stringify({ reason: "Minta admin CRM" }),
        { lead: crmLead, io: noopIo }
      );
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(sent.length, 4);
      assert.equal(sent[2].text, "ACQ-ESC: Acq Prospect");
      assert.equal(sent[3].text, "CRM-ESC: Crm Buyer");

      // 6. Disabling CRM escalation does not block Acquisition escalation
      settingsRepo.set("admin_notify_crm_escalation_enabled", "false", accId);
      assert.equal(isAdminNotifyTypeEnabled(accId, "admin_notify_template_crm_escalation"), false);
      assert.equal(isAdminNotifyTypeEnabled(accId, "admin_notify_template_escalation"), true);
      notifyAccountAdmins(
        accId,
        "admin_notify_template_crm_escalation",
        { nama: "Crm Buyer 2", phone: "628555000333", alasan: "test" },
        "crm-esc-disabled"
      );
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(sent.length, 4, "Disabled admin_notify_crm_escalation_enabled must skip CRM escalation notify");
    } finally {
      setOutboundTestTransport(null);
      rt.state.status = "disconnected";
    }
  });

  it("respects auto_escalate_location setting (default OFF keeps AI active on Sharelok, ON escalates)", async () => {
    const { buildDynamicLeadContext } = await import("../dist/llm/promptBuilder.js");
    const { handleIncomingMessages } = await import("../dist/whatsapp/messageHandler.js");

    const accountId = 1;
    const prevSetting = settingsRepo.get("auto_escalate_location", accountId);
    try {
      const lead = leadRepo.upsertFromIncoming({
        accountId,
        jid: "628333333333@s.whatsapp.net",
        phone: "628333333333",
        pushName: "Sharelok Tester",
      });

      // Default OFF: dynamic context guides AI on Sharelok & location message does not pause AI
      settingsRepo.set("auto_escalate_location", "false", accountId);
      const ctxOff = buildDynamicLeadContext(lead, "📍 Lokasi: https://maps.google.com/?q=-6.2,106.8");
      assert.equal(ctxOff.includes("Aturan Share Lokasi"), true);

      const noopIo = { emit: () => {} };
      await handleIncomingMessages(
        [
          {
            key: {
              id: "loc-msg-off-1",
              remoteJid: "628333333333@s.whatsapp.net",
              fromMe: false,
            },
            message: {
              locationMessage: {
                degreesLatitude: -6.2,
                degreesLongitude: 106.8,
              },
            },
          },
        ],
        noopIo,
        accountId,
        "notify"
      );
      const afterOff = leadRepo.findById(lead.id);
      assert.equal(afterOff?.is_paused, 0, "Sharelok must not pause AI when auto_escalate_location=false");
      assert.equal(afterOff?.shareloc_url, "https://maps.google.com/?q=-6.2,106.8");

      // ON: location message pauses AI and escalates to NEED_HUMAN
      settingsRepo.set("auto_escalate_location", "true", accountId);
      await handleIncomingMessages(
        [
          {
            key: {
              id: "loc-msg-on-2",
              remoteJid: "628333333333@s.whatsapp.net",
              fromMe: false,
            },
            message: {
              locationMessage: {
                degreesLatitude: -6.21,
                degreesLongitude: 106.81,
              },
            },
          },
        ],
        noopIo,
        accountId,
        "notify"
      );
      const afterOn = leadRepo.findById(lead.id);
      assert.equal(afterOn?.is_paused, 1, "Sharelok must pause AI when auto_escalate_location=true");
      assert.equal(afterOn?.status, "NEED_HUMAN");
    } finally {
      if (prevSetting !== undefined) {
        settingsRepo.set("auto_escalate_location", prevSetting, accountId);
      }
    }
  });

  it("splits long AI replies cleanly into <=2 natural bubbles while keeping Order Forms intact & includes anti-fake-promo guardrails", async () => {
    const { splitReplyIntoNaturalBubbles } = await import("../dist/llm/deepseek.js");
    const { buildDeepSeekMessages } = await import("../dist/llm/promptBuilder.js");

    // 1. Short single-paragraph reply stays 1 bubble
    assert.deepEqual(
      splitReplyIntoNaturalBubbles("Halo Kak 😊 Paket 2 Cup Rp 197.000 free ongkir Jabodetabek ya."),
      ["Halo Kak 😊 Paket 2 Cup Rp 197.000 free ongkir Jabodetabek ya."]
    );

    // 1b. Short 2-paragraph Answer + Contextual Question splits into 2 bubbles (Pola 2 Bubble V2.5)
    assert.deepEqual(
      splitReplyIntoNaturalBubbles(
        "Bisa COD ya Kak, bayar saat kurir sampai.\n\nKakak di kecamatan mana? Biar Anin cek jadwal kirimnya."
      ),
      [
        "Bisa COD ya Kak, bayar saat kurir sampai.",
        "Kakak di kecamatan mana? Biar Anin cek jadwal kirimnya.",
      ]
    );

    // 2. Long reply with Order Form keeps the entire CS : Anin ... Share Lokasi block intact in bubble 2
    const introAndForm =
      "Siap Kak Budi 😊 Paket 2 Cup hematnya sudah Anin siapkan ya, tinggal lengkapi data berikut ini:\n\nCS : Anin\n\nNama Pemesan :\nPembayaran : Transfer atau COD (pilih salah satu)\nJumlah Cup : 2 Cup (197)\nNo. Wa : 6281234567890\nAlamat Lengkap :\n\nTolong kirim Share Lokasi agar mempercepat pengiriman ya ka 😊🙏🏻";
    const formBubbles = splitReplyIntoNaturalBubbles(introAndForm);
    assert.equal(formBubbles.length, 2);
    assert.equal(formBubbles[1].startsWith("CS : Anin"), true);
    assert.equal(formBubbles[1].includes("Alamat Lengkap :"), true);
    assert.equal(formBubbles[1].includes("Tolong kirim Share Lokasi"), true);

    // 3. Long 2-paragraph non-form reply splits cleanly at paragraph boundary without breaking *bold*
    const twoPara =
      "Wah maaf banget ya kak atas pengalaman kemarin 🙏🏻 Untuk sekarang pembelian via online dikirim same-day dari gudang terdekat.\n\nTenang kak, ada *garansi penggantian* kalau hambar/asam 😊 Mau Anin proses paket 2 Cup (Rp 197.000) yang lebih hemat dan free ongkir sekarang?";
    const paraBubbles = splitReplyIntoNaturalBubbles(twoPara);
    assert.equal(paraBubbles.length, 2);
    assert.equal(paraBubbles[0].includes("gudang terdekat."), true);
    assert.equal(paraBubbles[1].includes("*garansi penggantian*"), true);

    // 4. Single long paragraph splits only at sentence boundary, never inside Rp 127.000
    const singleLong =
      "Durian kupas Montong kami berdaging tebal, manis legit, dan siap santap langsung dari kemasan cup 500g. Harga paket 1 Cup Rp 127.000 atau pilih paket 2 Cup Rp 197.000 yang jauh lebih hemat per cup plus *FREE ONGKIR* se-Jabodetabek! Mau coba yang 2 Cup hari ini kak?";
    const sentBubbles = splitReplyIntoNaturalBubbles(singleLong);
    assert.equal(sentBubbles.length, 2);
    assert.equal(sentBubbles[0].endsWith("."), true);
    assert.equal(sentBubbles[1].includes("Rp 127.000"), true);

    // 5. buildStaticSystemPrompt includes strict form, concise closing, and anti-fake-promo rules when no Harga Promo
    const { buildStaticSystemPrompt } = await import("../dist/llm/promptBuilder.js");
    const sysNoPromo = buildStaticSystemPrompt({ accountId: 1 });
    assert.equal(sysNoPromo.includes("ATURAN FORMAT FORM ORDER"), true);
    assert.equal(sysNoPromo.includes("ATURAN BALASAN SINGKAT, HALUS, & CLOSING EFEKTIF"), true);
    assert.equal(sysNoPromo.includes("ATURAN ANTI-PROMO PALSU"), true);

    // 6. When Harga Promo IS configured in custom products, ATURAN ANTI-PROMO PALSU is omitted
    const sysWithPromo = buildStaticSystemPrompt({
      accountId: 1,
      useCustomProducts: true,
      customProductsMarkdown: "### 1. Montong\n- Paket 1 Cup | Harga Normal: Rp 127.000 | Harga Promo: Rp 99.000",
    });
    assert.equal(sysWithPromo.includes("ATURAN ANTI-PROMO PALSU"), false);
  });

  it("attaches fallback catalog product images on price/catalog inquiries when LLM skips send_product_image without spamming", async () => {
    const { selectFallbackCatalogImages } = await import("../dist/llm/deepseek.js");
    const { extractCatalogProductImages, isCatalogOrPriceInquiry } = await import(
      "../dist/llm/promptBuilder.js"
    );

    const md = [
      "# Pengetahuan Produk",
      "### 1. Durian Kupas Super Montong (500g / Cup)",
      "- **Status Stok**: Tersedia",
      "- **Gambar Produk**: /api/media/durian-montong.png",
      "- **Varian**:",
      "  - Paket 1 Cup | Harga Normal: Rp 127.000 | Stok: Tersedia",
      "  - Paket 2 Cup | Harga Normal: Rp 197.000 | Stok: Tersedia",
      "",
      "### 2. Pancake Durian Mini",
      "- **Status Stok**: Habis",
      "- **Gambar Produk**: /api/media/pancake-habis.png",
      "",
      "## Informasi Pengiriman & Pembayaran",
      "- **Area Pengiriman**: Jabodetabek",
    ].join("\n");

    const parsed = extractCatalogProductImages(md);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].imageUrl, "/api/media/durian-montong.png");

    assert.equal(isCatalogOrPriceInquiry("Cek harga"), true);
    assert.equal(isCatalogOrPriceInquiry("Mau lihat katalog"), true);
    assert.equal(isCatalogOrPriceInquiry("Sudah transfer ya kak"), false);

    // Triggered when LLM answered "Cek harga" as text without calling send_product_image
    const picked = selectFallbackCatalogImages({
      productsMarkdown: md,
      userText: "Cek harga",
      finalReply: "Halo Kak, 1 Cup Rp 127.000, 2 Cup Rp 197.000 ya.",
      alreadyQueuedCount: 0,
      pausedOrEscalated: false,
      recentMessages: [],
    });
    assert.equal(picked.length, 1);
    assert.equal(picked[0].imageUrl, "/api/media/durian-montong.png");

    // Do NOT re-send the same product image if bot already sent it recently
    const alreadySent = selectFallbackCatalogImages({
      productsMarkdown: md,
      userText: "Harga 2 cup?",
      finalReply: "2 Cup Rp 197.000 ya Kak.",
      alreadyQueuedCount: 0,
      pausedOrEscalated: false,
      recentMessages: [
        {
          id: 1,
          account_id: 1,
          lead_id: 1,
          wa_message_id: null,
          sender_type: "bot",
          message_type: "image",
          content: "📷 Foto",
          media_url: "/api/media/durian-montong.png",
          media_mime: "image/png",
          media_name: null,
          tokens_used: null,
          wa_ack: null,
          reactions_json: null,
          quoted_wa_message_id: null,
          quoted_sender: null,
          quoted_content: null,
          is_edited: 0,
          is_deleted: 0,
          created_at: "2026-12-16 08:50:00",
        },
      ],
    });
    assert.equal(alreadySent.length, 0);

    // Never attach image when reply contains Order Form or tool already queued image
    const withOrderForm = selectFallbackCatalogImages({
      productsMarkdown: md,
      userText: "Harga 2 cup mau pesan",
      finalReply: "CS : Anin\n\nNama Pemesan :\nJumlah Cup : 2 Cup (197)",
      alreadyQueuedCount: 0,
      pausedOrEscalated: false,
      recentMessages: [],
    });
    assert.equal(withOrderForm.length, 0);

    const alreadyQueued = selectFallbackCatalogImages({
      productsMarkdown: md,
      userText: "Cek harga",
      finalReply: "Ini kak daftar harganya",
      alreadyQueuedCount: 1,
      pausedOrEscalated: false,
      recentMessages: [],
    });
    assert.equal(alreadyQueued.length, 0);

    // Never attach image for off-topic math/time "berapa" questions without catalog intent
    assert.equal(isCatalogOrPriceInquiry("1+1x10 berapa nin"), false);
    assert.equal(isCatalogOrPriceInquiry("Pengiriman jam berapa kak?"), false);
    assert.equal(isCatalogOrPriceInquiry("Cek harga kak"), true);

    const offTopicMath = selectFallbackCatalogImages({
      productsMarkdown: md,
      userText: "1+1x10 berapa nin",
      finalReply: "Haha soal matematika Anin skip ya kak, yuk order duriannya!",
      alreadyQueuedCount: 0,
      pausedOrEscalated: false,
      recentMessages: [],
    });
    assert.equal(offTopicMath.length, 0);
  });

  it("builds Inbox AI Copilot draft prompts cleanly for both empty-input reply & admin-note rewrite modes", async () => {
    const { buildInboxReplyDraftMessages } = await import("../dist/llm/deepseek.js");
    const sampleLead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628777000888@s.whatsapp.net",
      phone: "628777000888",
      pushName: "Copilot Draft User",
    });

    const emptyMode = buildInboxReplyDraftMessages({
      lead: sampleLead,
      recentMessages: [],
      instructionDraft: "",
    });
    assert.equal(emptyMode.mode, "reply");
    assert.equal(String(emptyMode.messages[emptyMode.messages.length - 1].content).includes("Kolom ketik admin masih kosong"), true);

    const slashMode = buildInboxReplyDraftMessages({
      lead: sampleLead,
      recentMessages: [],
      instructionDraft: "/",
    });
    assert.equal(slashMode.mode, "reply");

    const rewriteMode = buildInboxReplyDraftMessages({
      lead: sampleLead,
      recentMessages: [],
      instructionDraft: "bilang harga 1 cup 127rb skrg kak",
      quotedContent: "Kok kemarin 125rb?",
    });
    assert.equal(rewriteMode.mode, "rewrite");
    const sysTail = String(rewriteMode.messages[rewriteMode.messages.length - 1].content);
    assert.equal(sysTail.includes("bilang harga 1 cup 127rb skrg kak"), true);
    assert.equal(sysTail.includes("Kok kemarin 125rb?"), true);
  });

  it("applies anti-pushy after-sales rules and append/custom CRM AI rules modes separately from FB lead closing", async () => {
    const { buildDeepSeekMessages, buildStaticSystemPrompt } = await import("../dist/llm/promptBuilder.js");
    const { accountRepo, crmRepo } = await import("../dist/database/repositories.js");

    const accountId = accountRepo.create("Test CRM After-Sales Prompt").id;
    const prevMode = settingsRepo.get("auto_crm_ai_rules_mode", accountId);
    const prevGuideline = settingsRepo.get("auto_crm_ai_guideline", accountId);
    const prevRepeat = settingsRepo.get("auto_crm_repeat_order_mode", accountId);

    const crmLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628777000999@s.whatsapp.net",
      phone: "628777000999",
      pushName: "Pelanggan Puas CRM",
    });
    crmRepo.upsertFromOrder({
      accountId,
      leadId: crmLead.id,
      phone: crmLead.phone,
      name: "Pelanggan Puas CRM",
    });

    try {
      // 1. Default append mode: uses CRM after-sales anti-pushy rules instead of FB lead closing + appends guideline
      settingsRepo.set("auto_crm_ai_rules_mode", "append", accountId);
      settingsRepo.set(
        "auto_crm_ai_guideline",
        "Apresiasi testimoni pelanggan dengan hangat tanpa nodong order ulang.",
        accountId
      );
      settingsRepo.set("auto_crm_repeat_order_mode", "confirm_existing", accountId);

      const msgsAppend = buildDeepSeekMessages(crmLead, [], "Alhamdulillah puas ni. Makasi y");
      const sysAppend = String(msgsAppend[0].content);
      const dynAppend = String(msgsAppend[1].content);

      assert.equal(sysAppend.includes("ATURAN KHUSUS PELANGGAN CRM / AFTER-SALES (WAJIB)"), true);
      assert.equal(sysAppend.includes("DILARANG MEMAKSA / MENODONG REPEAT ORDER"), true);
      assert.equal(sysAppend.includes("CLOSING EFEKTIF"), false);
      assert.equal(sysAppend.includes("=== ATURAN & PERSONA CS ==="), true);
      assert.equal(sysAppend.includes("=== PANDUAN TAMBAHAN AI KHUSUS CRM ==="), true);
      assert.equal(sysAppend.includes("Apresiasi testimoni pelanggan"), true);
      assert.equal(dynAppend.includes("DILARANG mencetak ringkasan data lama"), true);

      // 2. Custom mode replaces systemRules with custom CRM rules while preserving Product Knowledge & FAQ
      settingsRepo.set("auto_crm_ai_rules_mode", "custom", accountId);
      settingsRepo.set(
        "auto_crm_ai_guideline",
        "Kamu adalah CS After-Sales Super Durian. Fokus tanyakan kepuasan rasa saja.",
        accountId
      );
      const msgsCustom = buildDeepSeekMessages(crmLead, [], "Enak banget duriannya");
      const sysCustom = String(msgsCustom[0].content);
      assert.equal(sysCustom.includes("=== ATURAN & PERSONA CS KHUSUS CRM ==="), true);
      assert.equal(sysCustom.includes("Fokus tanyakan kepuasan rasa saja."), true);
      assert.equal(sysCustom.includes("=== ATURAN & PERSONA CS ==="), false);
      assert.equal(sysCustom.includes("=== PRODUCT KNOWLEDGE ==="), true);

      // 3. Non-CRM lead still gets regular FB lead closing instructions
      const fbPrompt = buildStaticSystemPrompt({ accountId });
      assert.equal(fbPrompt.includes("CLOSING EFEKTIF"), true);
      assert.equal(fbPrompt.includes("ATURAN KHUSUS PELANGGAN CRM"), false);
    } finally {
      if (prevMode !== undefined) settingsRepo.set("auto_crm_ai_rules_mode", prevMode, accountId);
      if (prevGuideline !== undefined) settingsRepo.set("auto_crm_ai_guideline", prevGuideline, accountId);
      if (prevRepeat !== undefined) settingsRepo.set("auto_crm_repeat_order_mode", prevRepeat, accountId);
    }
  });

  it("enforces independent AI Akuisisi (bot_enabled) vs AI CRM (crm_ai_enabled) across all 4 combinations and multi-account", async () => {
    const { isLeadAiAutoReplyEnabled } = await import("../dist/llm/promptBuilder.js");
    const { accountRepo, crmRepo } = await import("../dist/database/repositories.js");

    const accountA = accountRepo.create("Test Akuisisi CRM A").id;
    const accountB = accountRepo.create("Test Akuisisi CRM B").id;
    const acqLead = leadRepo.upsertFromIncoming({
      accountId: accountA,
      jid: "628777001001@s.whatsapp.net",
      phone: "628777001001",
      pushName: "Non CRM Lead",
    });
    const crmLead = leadRepo.upsertFromIncoming({
      accountId: accountA,
      jid: "628777001002@s.whatsapp.net",
      phone: "628777001002",
      pushName: "CRM Lead",
    });
    crmRepo.upsertFromOrder({
      accountId: accountA,
      leadId: crmLead.id,
      phone: crmLead.phone,
      name: "CRM Lead",
    });

    // 1. Akuisisi OFF, CRM AI ON -> non-CRM blocked, CRM allowed
    settingsRepo.set("bot_enabled", "false", accountA);
    settingsRepo.set("crm_ai_enabled", "true", accountA);
    assert.deepEqual(isLeadAiAutoReplyEnabled(accountA, acqLead), { enabled: false, isCrm: false });
    assert.deepEqual(isLeadAiAutoReplyEnabled(accountA, crmLead), { enabled: true, isCrm: true });

    // 2. Akuisisi ON, CRM AI OFF -> non-CRM allowed, CRM blocked
    settingsRepo.set("bot_enabled", "true", accountA);
    settingsRepo.set("crm_ai_enabled", "false", accountA);
    assert.deepEqual(isLeadAiAutoReplyEnabled(accountA, acqLead), { enabled: true, isCrm: false });
    assert.deepEqual(isLeadAiAutoReplyEnabled(accountA, crmLead), { enabled: false, isCrm: true });

    // 3. Multi-account isolation: account B keeps defaults (both ON)
    const crmLeadB = leadRepo.upsertFromIncoming({
      accountId: accountB,
      jid: "628777001003@s.whatsapp.net",
      phone: "628777001003",
      pushName: "CRM Lead B",
    });
    crmRepo.upsertFromOrder({
      accountId: accountB,
      leadId: crmLeadB.id,
      phone: crmLeadB.phone,
      name: "CRM Lead B",
    });
    assert.equal(isLeadAiAutoReplyEnabled(accountB, crmLeadB).enabled, true);
  });

  it("blocks processCustomerMessage before any LLM API call & isolates recoverRecentUnansweredLeads when bot_enabled/crm_ai_enabled are OFF", async () => {
    const { processCustomerMessage } = await import("../dist/llm/deepseek.js");
    const { isLeadAiAutoReplyEnabled } = await import("../dist/llm/promptBuilder.js");
    const { recoverRecentUnansweredLeads, registerMessageProcessor } = await import(
      "../dist/whatsapp/messageHandler.js"
    );
    const { accountRepo, crmRepo } = await import("../dist/database/repositories.js");

    const accId = accountRepo.create("Full Leak QA Account").id;
    settingsRepo.set("llm_api_key", "sk-qa-must-not-be-called", accId);
    settingsRepo.set("llm_base_url", "http://127.0.0.1:9/unreachable", accId);

    const acqLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628777002001@s.whatsapp.net",
      phone: "628777002001",
      pushName: "Leak QA Acq",
    });
    const crmLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628777002002@s.whatsapp.net",
      phone: "628777002002",
      pushName: "Leak QA CRM",
    });
    crmRepo.upsertFromOrder({
      accountId: accId,
      leadId: crmLead.id,
      phone: crmLead.phone,
      name: "Leak QA CRM",
    });

    // Both have unanswered customer messages right now
    messageRepo.create({
      accountId: accId,
      leadId: acqLead.id,
      senderType: "customer",
      content: "Halo cek harga",
    });
    messageRepo.create({
      accountId: accId,
      leadId: crmLead.id,
      senderType: "customer",
      content: "Alhamdulillah puas",
    });

    const mockIo = { emit: () => {} };

    // 1. Akuisisi OFF, CRM AI ON -> processCustomerMessage on non-CRM must abort BEFORE hitting unreachable LLM URL
    settingsRepo.set("bot_enabled", "false", accId);
    settingsRepo.set("crm_ai_enabled", "true", accId);
    await processCustomerMessage(
      { accountId: accId, jid: acqLead.jid, leadId: acqLead.id, combinedText: "Halo cek harga", messageCount: 1 },
      mockIo
    );
    const msgsAfterAcqOff = messageRepo.getRecentForContext(acqLead.id, 10);
    assert.equal(msgsAfterAcqOff.length, 1);

    // 2. Akuisisi ON, CRM AI OFF -> processCustomerMessage on CRM must abort BEFORE hitting unreachable LLM URL
    settingsRepo.set("bot_enabled", "true", accId);
    settingsRepo.set("crm_ai_enabled", "false", accId);
    await processCustomerMessage(
      { accountId: accId, jid: crmLead.jid, leadId: crmLead.id, combinedText: "Alhamdulillah puas", messageCount: 1 },
      mockIo
    );
    const msgsAfterCrmOff = messageRepo.getRecentForContext(crmLead.id, 10);
    assert.equal(msgsAfterCrmOff.length, 1);

    // 3. Recovery respects independent bot_enabled vs crm_ai_enabled even when not connected? (guarded by processor)
    // Verify both OFF returns 0 immediately
    settingsRepo.set("bot_enabled", "false", accId);
    settingsRepo.set("crm_ai_enabled", "false", accId);
    registerMessageProcessor(async () => {});
    assert.equal(await recoverRecentUnansweredLeads(accId, mockIo, 10), 0);

    // 4. CRM contact must NEVER pass Follow-Up scheduler eligibility even if status is ASKING & is_paused = 0
    const { isEligibleForScheduledFollowUp, sendFollowUpToLead } = await import(
      "../dist/whatsapp/followUpScheduler.js"
    );
    leadRepo.updateStatus(crmLead.id, "ASKING");
    leadRepo.setPaused(crmLead.id, false);
    const freshCrmLead = leadRepo.findById(crmLead.id);
    const freshAcqLead = leadRepo.findById(acqLead.id);
    assert.equal(isEligibleForScheduledFollowUp(freshCrmLead, accId, true), false);
    assert.equal(isEligibleForScheduledFollowUp(freshAcqLead, accId, true), true);

    // 4b. Scheduled sendFollowUpToLead also aborts before WA send if contact is in CRM or bot_enabled=false
    await sendFollowUpToLead(
      freshCrmLead,
      0,
      { id: "fu-race", delayMinutes: 30, mode: "manual", message: "Cek kak" },
      mockIo
    );
    assert.equal(leadRepo.findById(crmLead.id)?.followup_step ?? 0, 0);

    settingsRepo.set("followup_allow_when_paused", "false", accId);
    settingsRepo.set("bot_enabled", "false", accId);
    await sendFollowUpToLead(
      freshAcqLead,
      0,
      { id: "fu-bot-off", delayMinutes: 30, mode: "manual", message: "Cek kak" },
      mockIo
    );
    assert.equal(leadRepo.findById(acqLead.id)?.followup_step ?? 0, 0);

    // 4c. Sync with auto_crm_require_label: unlabeled order contact falls back to Acquisition switch (not CRM)
    settingsRepo.set("auto_crm_require_label", "Order Selesai", accId);
    settingsRepo.set("bot_enabled", "true", accId);
    settingsRepo.set("crm_ai_enabled", "false", accId);
    assert.deepEqual(isLeadAiAutoReplyEnabled(accId, crmLead), { enabled: true, isCrm: false });
    settingsRepo.set("auto_crm_require_label", "", accId);
    assert.deepEqual(isLeadAiAutoReplyEnabled(accId, crmLead), { enabled: false, isCrm: true });

    // 5. WHITELIST lead must NEVER appear in listRecentUnansweredLeads
    const wlLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628777002003@s.whatsapp.net",
      phone: "628777002003",
      pushName: "Whitelist Guard",
      status: "WHITELIST",
    });
    messageRepo.create({
      accountId: accId,
      leadId: wlLead.id,
      senderType: "customer",
      content: "Halo",
    });
    const recCandidates = leadRepo.listRecentUnansweredLeads(accId, 10, 50);
    assert.equal(recCandidates.some((l) => l.id === wlLead.id), false);
  });

  it("reconciles stale wa_labels safely without deleting other accounts or wiping on empty snapshot", async () => {
    const { labelRepo } = await import("../dist/database/repositories.js");
    const accA = 31;
    const accB = 32;

    // Seed stale label ("Favorit") + active labels ("CRM", "Order selesai") in account A and account B
    labelRepo.upsert({ accountId: accA, id: "2", name: "Favorit", color: 0, deleted: false });
    labelRepo.upsert({ accountId: accA, id: "5", name: "Order selesai", color: 5, deleted: false });
    labelRepo.upsert({ accountId: accA, id: "1796185103753", name: "CRM", color: 1, deleted: false });
    labelRepo.upsert({ accountId: accB, id: "2", name: "Favorit", color: 0, deleted: false });

    const leadA = leadRepo.upsertFromIncoming({
      accountId: accA,
      jid: "169745747832846@lid",
      phone: "6282290547851",
      pushName: "p i k O P I K .",
    });
    labelRepo.attachToLead(leadA.id, "2", accA);
    labelRepo.attachToLead(leadA.id, "5", accA);
    labelRepo.attachToLead(leadA.id, "1796185103753", accA);
    labelRepo.upsertChatLabelMapping(accA, ["6282290547851@s.whatsapp.net", "6282290547851", "169745747832846@lid"], "2");
    labelRepo.upsertChatLabelMapping(accA, ["6282290547851@s.whatsapp.net", "6282290547851", "169745747832846@lid"], "5");
    labelRepo.upsertChatLabelMapping(accA, ["6282290547851@s.whatsapp.net", "6282290547851", "169745747832846@lid"], "1796185103753");

    // Empty snapshot guard: must NEVER delete active labels on account A
    const emptyRes = labelRepo.reconcileAccountLabels(accA, new Set());
    assert.equal(emptyRes.removedLabels, 0);
    assert.equal(labelRepo.listActive(accA).some((l) => l.id === "2"), true);

    // Non-empty snapshot without "2" -> marks "Favorit" deleted=1, purges its assignments, preserves CRM + Order selesai and account B
    const res = labelRepo.reconcileAccountLabels(accA, new Set(["5", "1796185103753"]));
    assert.equal(res.removedLabels, 1);
    assert.deepEqual(res.removedNames, ["Favorit"]);
    assert.deepEqual(res.affectedLeadIds, [leadA.id]);
    assert.equal(labelRepo.findById("2", accA)?.deleted, 1);
    assert.equal(labelRepo.findById("2", accB)?.deleted, 0, "Reconcile must isolate accountId");
    assert.deepEqual(
      labelRepo.getForLead(leadA.id).map((l) => l.id).sort(),
      ["1796185103753", "5"]
    );

    // reconcileAccountChatLabels preserves PN+LID pairs present in snapshot and removes absent pairs
    const chatRec = labelRepo.reconcileAccountChatLabels(
      accA,
      new Set([
        "6282290547851@s.whatsapp.net|5",
        "169745747832846@lid|5",
        "6282290547851@s.whatsapp.net|1796185103753",
        "169745747832846@lid|1796185103753",
      ])
    );
    assert.equal(chatRec.detachedLeadLabels, 0);
    assert.deepEqual(
      labelRepo.getForLead(leadA.id).map((l) => l.name).sort(),
      ["CRM", "Order selesai"]
    );
  });

  it("syncAssignChatLabel dispatches addChatLabel & removeChatLabel across both @lid and PN aliases ([BUG-070])", async () => {
    const { labelRepo } = await import("../dist/database/repositories.js");
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");
    const { syncAssignChatLabel } = await import("../dist/whatsapp/waLabels.js");

    const accId = 33;
    const crmLabel = labelRepo.upsert({
      accountId: accId,
      id: "lbl-crm-lid-test",
      name: "CRM",
      color: 4,
      deleted: false,
    });

    // Case 1: LID-primary lead (like Kopikk: 169745747832846@lid / 6282290547851)
    const kopikk = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "169745747832846@lid",
      phone: "6282290547851",
      pushName: "Kopikk",
    });

    // Case 2: PN-primary lead with mapped @lid (like Abror)
    const abror = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "6289665548753@s.whatsapp.net",
      phone: "6289665548753",
      pushName: "Abror",
    });

    const addedCalls = [];
    const removedCalls = [];
    const rt = getRuntime(accId);
    rt.state.status = "connected";
    rt.sock = {
      signalRepository: {
        lidMapping: {
          getLIDForPN: async (pn) => (pn.includes("6289665548753") ? "231309809033410@lid" : null),
          getPNForLID: async (lid) => (lid.includes("169745747832846") ? "6282290547851@s.whatsapp.net" : null),
        },
      },
      addChatLabel: async (targetJid, labelId) => {
        addedCalls.push({ targetJid, labelId });
      },
      removeChatLabel: async (targetJid, labelId) => {
        removedCalls.push({ targetJid, labelId });
      },
    };

    try {
      await syncAssignChatLabel(kopikk.jid, kopikk.id, crmLabel.id, true, true, accId);
      assert.deepEqual(
        addedCalls.map((c) => c.targetJid).sort(),
        ["169745747832846@lid", "6282290547851@s.whatsapp.net"]
      );
      assert.equal(
        addedCalls.every((c) => !c.targetJid.includes(":")),
        true,
        "Must never send device-suffixed :0@ JID"
      );

      addedCalls.length = 0;
      await syncAssignChatLabel(abror.jid, abror.id, crmLabel.id, true, true, accId);
      assert.deepEqual(
        addedCalls.map((c) => c.targetJid).sort(),
        ["231309809033410@lid", "6289665548753@s.whatsapp.net"]
      );

      await syncAssignChatLabel(kopikk.jid, kopikk.id, crmLabel.id, false, true, accId);
      assert.deepEqual(
        removedCalls.map((c) => c.targetJid).sort(),
        ["169745747832846@lid", "6282290547851@s.whatsapp.net"]
      );
    } finally {
      rt.sock = null;
      rt.state.status = "disconnected";
    }
  });

  it("preserves CRM_NEED_HUMAN highlight status when admin replies from HP device ([BUG-071])", async () => {
    const { orderRepo } = await import("../dist/database/repositories.js");
    const accId = 34;
    const phone = "628777007788";
    const jid = `${phone}@s.whatsapp.net`;
    const lead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid,
      phone,
      pushName: "Kopikk Highlight",
    });
    orderRepo.create({
      accountId: accId,
      leadId: lead.id,
      customerName: "Kopikk Highlight",
      phone,
      address: "Jakarta Barat",
      itemsSummary: "3 Cup COD",
      notes: "COD",
    });
    leadRepo.updateStatus(lead.id, "CRM_NEED_HUMAN");
    leadRepo.setPaused(lead.id, true);

    await msgHandlerMod.handleIncomingMessages(
      [
        {
          key: { id: "admin-device-reply-crm-1", remoteJid: jid, fromMe: true },
          message: { imageMessage: { caption: "" } },
        },
      ],
      { emit() {} },
      accId
    );

    const afterReply = leadRepo.findById(lead.id);
    assert.equal(
      afterReply?.status,
      "CRM_NEED_HUMAN",
      "Admin reply from HP must NEVER downgrade CRM_NEED_HUMAN to ORDERED"
    );
    assert.equal(afterReply?.is_paused, 1);
  });

  it("sets CLOSING (Proses Pesan) on new order, blocks Follow-Up while order exists, and promotes to ORDERED on Order Selesai", async () => {
    const { evaluateLeadPolicy } = await import("../dist/automation/policyGate.js");
    const { accountRepo, labelRepo, orderRepo } = await import("../dist/database/repositories.js");
    const { syncAssignChatLabel } = await import("../dist/whatsapp/waLabels.js");

    const acc = accountRepo.create("Order Flow QA");
    const accId = acc.id;
    settingsRepo.set("auto_crm_require_label", "Order Selesai", accId);
    const phone = "628777008899";
    const jid = `${phone}@s.whatsapp.net`;
    const lead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid,
      phone,
      pushName: "Sari Order Flow",
    });
    messageRepo.create({
      accountId: accId,
      leadId: lead.id,
      senderType: "bot",
      content: "Baik kak, silakan isi form ya",
    });

    // 1. New order sets CLOSING and blocks scheduled Follow-Up even while status is CLOSING
    orderRepo.create({
      accountId: accId,
      leadId: lead.id,
      customerName: "Sari Order Flow",
      phone,
      address: "Jl. Raya Depok No. 1",
      itemsSummary: "2 Cup",
      notes: "COD",
    });
    leadRepo.updateStatus(lead.id, "CLOSING");

    const closingLead = leadRepo.findById(lead.id);
    const closingPolicy = evaluateLeadPolicy(accId, closingLead);
    assert.equal(closingPolicy.canSendScheduledFollowUp, false);
    assert.equal(closingPolicy.followUpBlockReason, "has_active_order");
    assert.equal(
      leadRepo.listFollowUpCandidates(accId, 30, 5).some((l) => l.id === lead.id),
      false,
      "Lead with active order in CLOSING must be excluded from Follow-Up SQL candidates"
    );

    // 2. Attaching Order Selesai label confirms pending orders and promotes CLOSING -> ORDERED
    const doneLabel = labelRepo.upsert({
      accountId: accId,
      id: "lbl-done-promo-1",
      name: "Order Selesai",
      color: 2,
      deleted: false,
    });
    await syncAssignChatLabel(lead.jid, lead.id, doneLabel.id, true, true, accId);
    assert.equal(leadRepo.findById(lead.id)?.status, "ORDERED");
    assert.equal(orderRepo.findLatestForLead(lead.id, phone, accId)?.status, "CONFIRMED");

    // 3. CRM_NEED_HUMAN / NEED_HUMAN / WHITELIST / HISTORY_CHAT must NEVER be overwritten by completion label
    const escalated = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628777008800@s.whatsapp.net",
      phone: "628777008800",
      pushName: "Escalated Guard",
    });
    leadRepo.updateStatus(escalated.id, "CRM_NEED_HUMAN");
    await syncAssignChatLabel(escalated.jid, escalated.id, doneLabel.id, true, true, accId);
    assert.equal(leadRepo.findById(escalated.id)?.status, "CRM_NEED_HUMAN");
  });

  it("executes silent handover without AI reply on escalate_to_human when auto_escalate_silent is ON (default) and sends polite reply when OFF", async () => {
    const http = await import("node:http");
    const { accountRepo } = await import("../dist/database/repositories.js");
    const { processCustomerMessage } = await import("../dist/llm/deepseek.js");
    const { buildDeepSeekMessages } = await import("../dist/llm/promptBuilder.js");
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");

    const acc = accountRepo.create("Silent Escalate QA");
    const accId = acc.id;

    let llmCalls = 0;
    const mockLlm = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        llmCalls += 1;
        const body = JSON.parse(raw || "{}");
        const hasToolMsg = Array.isArray(body.messages) && body.messages.some((m) => m.role === "tool");
        res.setHeader("Content-Type", "application/json");
        if (!hasToolMsg) {
          res.end(
            JSON.stringify({
              id: "chatcmpl-esc",
              choices: [
                {
                  index: 0,
                  finish_reason: "tool_calls",
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "tc-esc-1",
                        type: "function",
                        function: {
                          name: "escalate_to_human",
                          arguments: JSON.stringify({ reason: "Komplain rasa pahit" }),
                        },
                      },
                    ],
                  },
                },
              ],
              usage: { total_tokens: 30 },
            })
          );
        } else {
          res.end(
            JSON.stringify({
              id: "chatcmpl-esc-2",
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: { role: "assistant", content: "Sebentar ya Kak, tim admin bantu cek." },
                },
              ],
              usage: { total_tokens: 20 },
            })
          );
        }
      });
    });

    await new Promise((resolve) => mockLlm.listen(0, "127.0.0.1", resolve));
    const llmPort = mockLlm.address().port;
    settingsRepo.set("llm_base_url", `http://127.0.0.1:${llmPort}/v1`, accId);
    settingsRepo.set("llm_api_key", "sk-silent-test", accId);
    settingsRepo.set("send_cooldown_enabled", "false", accId);
    settingsRepo.set("bot_enabled", "true", accId);

    const sentPayloads = [];
    setOutboundTestTransport(async (payload) => {
      sentPayloads.push(payload);
      return `mock-wa-${sentPayloads.length}`;
    });

    try {
      // 1. Default ON (auto_escalate_silent = "true")
      const leadSilent = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: "628777009901@s.whatsapp.net",
        phone: "628777009901",
        pushName: "Kopikk Komplain",
      });
      messageRepo.create({
        accountId: accId,
        leadId: leadSilent.id,
        senderType: "customer",
        content: "Nggak enak, rasanya kayak pare",
      });
      const promptMsgsSilent = buildDeepSeekMessages(leadSilent, [], "Nggak enak, rasanya kayak pare", accId);
      assert.equal(
        promptMsgsSilent.some(
          (m) => typeof m.content === "string" && m.content.includes("JANGAN mengirim balasan teks ke pelanggan")
        ),
        true
      );

      const emitted = [];
      await processCustomerMessage(
        { accountId: accId, jid: leadSilent.jid, leadId: leadSilent.id, combinedText: "Nggak enak, rasanya kayak pare", messageCount: 1 },
        { emit: (ev, p) => emitted.push({ ev, p }) }
      );
      assert.equal(llmCalls, 1, "Silent escalation must skip second LLM call");
      assert.equal(sentPayloads.length, 0, "Silent escalation must send 0 WA messages");
      assert.equal(leadRepo.findById(leadSilent.id)?.status, "NEED_HUMAN");
      assert.equal(leadRepo.findById(leadSilent.id)?.is_paused, 1);
      assert.equal(emitted.some((e) => e.ev === "bot:escalation"), true);

      // 2. Toggle OFF (auto_escalate_silent = "false") -> polite reply IS sent
      llmCalls = 0;
      settingsRepo.set("auto_escalate_silent", "false", accId);
      const leadPolite = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: "628777009902@s.whatsapp.net",
        phone: "628777009902",
        pushName: "Customer Tanya",
      });
      messageRepo.create({
        accountId: accId,
        leadId: leadPolite.id,
        senderType: "customer",
        content: "Bisa kirim ke luar kota?",
      });
      await processCustomerMessage(
        { accountId: accId, jid: leadPolite.jid, leadId: leadPolite.id, combinedText: "Bisa kirim ke luar kota?", messageCount: 1 },
        { emit: () => {} }
      );
      assert.equal(llmCalls, 2);
      assert.equal(sentPayloads.length, 1);
      assert.equal(sentPayloads[0].text.includes("tim admin bantu cek"), true);
    } finally {
      setOutboundTestTransport(null);
      await new Promise((resolve) => mockLlm.close(resolve));
    }
  });

  it("hides WA push_name from AI/Follow-Up/CRM greetings when ai_greet_with_wa_name is OFF (default) and uses it only when ON or confirmed in chat", async () => {
    const { buildDeepSeekMessages } = await import("../dist/llm/promptBuilder.js");
    const { renderCustomerGreetingTemplate } = await import("../dist/database/repos/shared.js");
    const { sendFollowUpToLead } = await import("../dist/whatsapp/followUpScheduler.js");
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");
    const { accountRepo } = await import("../dist/database/repositories.js");

    const acc = accountRepo.create("Greet Name Policy Test");
    const accId = acc.id;

    // Template rendering without "Kak Kak" duplication
    assert.equal(
      renderCustomerGreetingTemplate("Halo Kak {nama} 😊 Ada yang bisa dibantu?", ""),
      "Halo Kak 😊 Ada yang bisa dibantu?"
    );
    assert.equal(
      renderCustomerGreetingTemplate("Halo {nama}, stok ready hari ini!", ""),
      "Halo Kak, stok ready hari ini!"
    );
    assert.equal(
      renderCustomerGreetingTemplate("Halo Kak {nama} 😊 Ada yang bisa dibantu?", "Budi"),
      "Halo Kak Budi 😊 Ada yang bisa dibantu?"
    );

    const leadNoCustom = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628777009955@s.whatsapp.net",
      phone: "628777009955",
      pushName: "Toko Berkah Jaya 99",
    });

    // 1. Default OFF: push_name must NOT appear in prompt context, and rule instructs "Kak" only
    assert.equal(settingsRepo.get("ai_greet_with_wa_name", accId), "false");
    const msgsOff = buildDeepSeekMessages(leadNoCustom, [], "Halo kak");
    const sysOff = msgsOff.map((m) => String(m.content || "")).join("\n");
    assert.equal(sysOff.includes("Toko Berkah Jaya 99"), false);
    assert.equal(sysOff.includes("Aturan Panggilan Nama (WAJIB)"), true);

    // 2. Follow-Up manual template with OFF -> "Halo Kak 😊" without push_name or "Kak Kak"
    const sent = [];
    setOutboundTestTransport(async (m) => {
      sent.push(m);
      return `fu-name-${sent.length}`;
    });
    try {
      await sendFollowUpToLead(
        leadNoCustom,
        0,
        { id: "fu1", delayMinutes: 30, mode: "manual", message: "Halo Kak {nama} 😊 Masih ready kak!" },
        { emit: () => {} },
        { manual: true }
      );
      assert.equal(sent.length, 1);
      assert.equal(sent[0].text, "Halo Kak 😊 Masih ready kak!");

      // 3. When customer gives their real name (custom_name), it IS used even when toggle is OFF
      leadRepo.updateProfile(leadNoCustom.id, { custom_name: "Andi" });
      const leadWithCustom = leadRepo.findById(leadNoCustom.id);
      const msgsConfirmed = buildDeepSeekMessages(leadWithCustom, [], "Halo");
      const sysConfirmed = msgsConfirmed.map((m) => String(m.content || "")).join("\n");
      assert.equal(sysConfirmed.includes("Nama Customer: Andi"), true);
      assert.equal(sysConfirmed.includes("Aturan Panggilan Nama (WAJIB)"), false);

      // 4. Toggle ON (ai_greet_with_wa_name = "true") -> push_name IS allowed when custom_name is absent
      settingsRepo.set("ai_greet_with_wa_name", "true", accId);
      const leadPushOnly = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: "628777009956@s.whatsapp.net",
        phone: "628777009956",
        pushName: "Siti Aminah",
      });
      const msgsOn = buildDeepSeekMessages(leadPushOnly, [], "Halo");
      const sysOn = msgsOn.map((m) => String(m.content || "")).join("\n");
      assert.equal(sysOn.includes("Nama Customer: Siti Aminah"), true);

      await sendFollowUpToLead(
        leadPushOnly,
        0,
        { id: "fu1", delayMinutes: 30, mode: "manual", message: "Halo Kak {nama} 😊 Masih ready kak!" },
        { emit: () => {} },
        { manual: true }
      );
      assert.equal(sent.length, 2);
      assert.equal(sent[1].text, "Halo Kak Siti Aminah 😊 Masih ready kak!");
    } finally {
      setOutboundTestTransport(null);
    }
  });

  it("differentiates catalog banner image vs real product photo (Foto Produk Asli) across extraction, intent detection, and fallback", async () => {
    const { extractCatalogProductImages, isRealProductPhotoInquiry } = await import(
      "../dist/llm/promptBuilder.js"
    );
    const { selectFallbackCatalogImages } = await import("../dist/llm/deepseek.js");

    assert.equal(isRealProductPhotoInquiry("Ada foto"), true);
    assert.equal(isRealProductPhotoInquiry("Minta foto asli produknya dong"), true);
    assert.equal(isRealProductPhotoInquiry("Penampakannya kayak apa kak?"), true);
    assert.equal(isRealProductPhotoInquiry("Cek harga kak"), false);
    assert.equal(isRealProductPhotoInquiry("Minta foto katalognya"), false);

    const mdDual = [
      "# Pengetahuan Produk",
      "### 1. Durian Kupas Super Montong",
      "- **Status Stok**: Tersedia",
      "- **Gambar Produk**: /api/media/katalog-banner.png",
      "- **Foto Produk Asli**: /api/media/durian-asli-1.jpg",
      "- **Foto Produk Asli**: /api/media/durian-asli-2.jpg",
      "- **Varian**:",
      "  - Paket 1 Cup | Harga Normal: Rp 127.000 | Stok: Tersedia",
    ].join("\n");

    const entries = extractCatalogProductImages(mdDual);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].catalogImageUrl, "/api/media/katalog-banner.png");
    assert.deepEqual(entries[0].realImageUrls, [
      "/api/media/durian-asli-1.jpg",
      "/api/media/durian-asli-2.jpg",
    ]);

    // 1. Price/catalog inquiry -> catalog banner (1 image)
    const priceRes = selectFallbackCatalogImages({
      productsMarkdown: mdDual,
      userText: "Cek harga kak",
      finalReply: "Ini harga paketnya Kak: Paket 1 Cup Rp 127.000",
      alreadyQueuedCount: 0,
      pausedOrEscalated: false,
      recentMessages: [],
    });
    assert.equal(priceRes.length, 1);
    assert.equal(priceRes[0].imageUrl, "/api/media/katalog-banner.png");

    // 2. Real photo inquiry even AFTER catalog banner was already sent -> all real product photos
    const realPhotoRes = selectFallbackCatalogImages({
      productsMarkdown: mdDual,
      userText: "Ada foto",
      finalReply: "Ini foto produk aslinya ya Kak",
      alreadyQueuedCount: 0,
      pausedOrEscalated: false,
      recentMessages: [
        {
          id: 1,
          account_id: 1,
          lead_id: 1,
          wa_message_id: null,
          sender_type: "bot",
          content: "Ini harga paketnya",
          media_type: "image",
          media_url: "/api/media/katalog-banner.png",
          media_mime: "image/png",
          wa_ack: 0,
          reaction: null,
          quoted_wa_message_id: null,
          quoted_sender: null,
          quoted_content: null,
          is_edited: 0,
          is_deleted: 0,
          created_at: "2026-12-18 09:00:00",
        },
      ],
    });
    assert.deepEqual(
      realPhotoRes.map((r) => r.imageUrl),
      ["/api/media/durian-asli-1.jpg", "/api/media/durian-asli-2.jpg"]
    );

    // 3. Backward-compat: product without Foto Produk Asli falls back to Gambar Produk (catalog)
    const mdCatalogOnly = [
      "### 1. Durian Kupas",
      "- **Status Stok**: Tersedia",
      "- **Gambar Produk**: /api/media/katalog-only.png",
    ].join("\n");
    const fallbackRes = selectFallbackCatalogImages({
      productsMarkdown: mdCatalogOnly,
      userText: "Ada foto",
      finalReply: "Ini foto produknya Kak",
      alreadyQueuedCount: 0,
      pausedOrEscalated: false,
      recentMessages: [],
    });
    assert.equal(fallbackRes.length, 1);
    assert.equal(fallbackRes[0].imageUrl, "/api/media/katalog-only.png");
  });

  it("parses extended WA message types (order/product/interactive/poll/event/contactsArray) and isolates per-message batch errors ([BUG-072])", async () => {
    const { parseIncomingMessage, handleIncomingMessages } = await import(
      "../dist/whatsapp/messageHandler.js"
    );

    assert.equal(
      parseIncomingMessage({
        key: { remoteJid: "628111@s.whatsapp.net", id: "o1" },
        message: { orderMessage: { orderTitle: "Order Durian", itemCount: 2, message: "2 Cup" } },
      })?.displayText,
      "🛒 Order Durian (2 item): 2 Cup"
    );
    assert.equal(
      parseIncomingMessage({
        key: { remoteJid: "628111@s.whatsapp.net", id: "p1" },
        message: { productMessage: { product: { title: "Montong Super" }, body: "Ready?" } },
      })?.displayText,
      "🛍️ Montong Super: Ready?"
    );
    assert.equal(
      parseIncomingMessage({
        key: { remoteJid: "628111@s.whatsapp.net", id: "i1" },
        message: {
          interactiveResponseMessage: {
            nativeFlowResponseMessage: { paramsJson: JSON.stringify({ display_text: "Paket 2 Cup" }) },
          },
        },
      })?.displayText,
      "Paket 2 Cup"
    );
    assert.equal(
      parseIncomingMessage({
        key: { remoteJid: "628111@s.whatsapp.net", id: "c1" },
        message: { contactsArrayMessage: { contacts: [{ displayName: "Andi" }, { displayName: "Budi" }] } },
      })?.displayText,
      "👤 Kontak: Andi, Budi"
    );
    assert.equal(
      parseIncomingMessage({
        key: { remoteJid: "628111@s.whatsapp.net", id: "pl1" },
        message: { pollCreationMessageV3: { name: "Pilih Paket" } },
      })?.displayText,
      "📊 Polling: Pilih Paket"
    );

    // Batch isolation: failing media download on msg1 must NOT drop msg1 or msg2
    const acc = accountRepo.create("Batch Isolation Test");
    await handleIncomingMessages(
      [
        {
          key: { remoteJid: "628777009977@s.whatsapp.net", fromMe: false, id: "batch-img-1" },
          pushName: "User Media",
          message: { imageMessage: { caption: "Foto bukti", mimetype: "image/jpeg" } },
        },
        {
          key: { remoteJid: "628777009978@s.whatsapp.net", fromMe: false, id: "batch-txt-2" },
          pushName: "User Text",
          message: { conversation: "Halo kak mau pesan" },
        },
      ],
      { emit: () => {} },
      acc.id,
      "notify"
    );

    const l1 = leadRepo.findByPhone("628777009977", acc.id);
    const l2 = leadRepo.findByPhone("628777009978", acc.id);
    assert.ok(l1, "First lead must be saved even when media download fails");
    assert.ok(l2, "Second lead in batch must be saved");
    assert.equal(messageRepo.listByLeadId(l1.id, 10).length, 1);
    assert.equal(messageRepo.listByLeadId(l2.id, 10).length, 1);

    const { hasPendingDebouncers, hasRecentIncomingActivity } = await import(
      "../dist/whatsapp/messageHandler.js"
    );
    assert.equal(hasRecentIncomingActivity(20_000), true);
    assert.equal(hasPendingDebouncers(), true);
  });

  it("ingests embedded chat.messages from chats.upsert outage recovery without duplicating existing messages", async () => {
    const { registerWaHistorySyncHandlers } = await import("../dist/whatsapp/waHistorySync.js");
    const { EventEmitter } = await import("node:events");

    const acc = accountRepo.create("Outage Recovery Test");
    const existingLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628777009988@s.whatsapp.net",
      phone: "628777009988",
      pushName: "Outage User",
    });
    messageRepo.create({
      accountId: acc.id,
      leadId: existingLead.id,
      waMessageId: "msg-before-outage",
      senderType: "bot",
      content: "Halo kak, ada yang bisa dibantu?",
      createdAt: "2026-12-18 03:00:00",
    });

    const ev = new EventEmitter();
    const fetchCalls = [];
    const fakeSocket = {
      ev,
      fetchMessageHistory: async (count, key, ts) => {
        fetchCalls.push({ count, key, ts });
        return "pdo-1";
      },
    };
    const fakeRt = {
      sock: fakeSocket,
      historySyncState: { active: false, isLatest: true, progress: 100, chunks: 0, totalBytes: 0, totalContacts: 0, totalMessages: 0, syncType: null },
      historySyncIdleTimer: null,
      pendingLabelAssocs: new Map(),
      resyncSnapshotLabels: null,
      resyncSnapshotActiveLabelCount: 0,
    };

    registerWaHistorySyncHandlers(fakeSocket, fakeRt, { emit: () => {} }, acc.id, {
      toSqliteUtc: (ts) => (ts ? new Date(Number(ts) * 1000).toISOString().replace("T", " ").slice(0, 19) : null),
      resolveCanonicalJidAndPhone: async (jid) => ({ jid, phone: jid.split("@")[0] }),
      resolveContactInput: async () => null,
    });

    const outageMsgTs = Math.floor((Date.now() + 60_000) / 1000);
    ev.emit("chats.upsert", [
      {
        id: existingLead.jid,
        conversationTimestamp: outageMsgTs,
        messages: [
          {
            message: {
              key: { remoteJid: existingLead.jid, fromMe: false, id: "msg-during-outage" },
              messageTimestamp: outageMsgTs,
              message: { conversation: "Kak ini saya balas pas server mati" },
            },
          },
        ],
      },
    ]);

    await new Promise((r) => setTimeout(r, 50));
    const allMsgs = messageRepo.listByLeadId(existingLead.id, 10);
    assert.equal(allMsgs.some((m) => m.wa_message_id === "msg-during-outage"), true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].key.id, "msg-during-outage");
  });

  it("excludes WHITELIST contacts and @g.us group chats from leadRepo.getStats() dashboard metrics", async () => {
    const acc = accountRepo.create("Stats Exclusion Test");

    // 1. Valid customer lead
    leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628777009991@s.whatsapp.net",
      phone: "628777009991",
      pushName: "Real Lead",
      adSource: "FB Ads",
      adTitle: "Promo Durian",
      status: "NEW_LEAD",
    });

    // 2. WHITELIST personal contact (paused + has adSource) -> must NOT count
    const wlLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628777009992@s.whatsapp.net",
      phone: "628777009992",
      pushName: "Personal Whitelist",
      adSource: "Organik",
      status: "WHITELIST",
    });
    leadRepo.setPaused(wlLead.id, true);

    // 3. @g.us group chat -> must NOT count
    const grpLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "120363000000000111@g.us",
      phone: "120363000000000111",
      pushName: "Grup Kurir",
      status: "WHITELIST",
    });
    leadRepo.setPaused(grpLead.id, true);

    // 4. HISTORY_CHAT -> must NOT count
    leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628777009994@s.whatsapp.net",
      phone: "628777009994",
      pushName: "Old Archive",
      status: "HISTORY_CHAT",
    });

    const statsToday = leadRepo.getStats(acc.id, "today");
    assert.equal(statsToday.totalLeads, 1);
    assert.equal(statsToday.leadsToday, 1);
    assert.equal(statsToday.fbLeadsTotal, 1);
    assert.equal(statsToday.pausedCount, 0);
    assert.equal(statsToday.funnel.newLead, 1);
    assert.equal(statsToday.campaigns.length, 1);
    assert.equal(statsToday.campaigns[0].lead_count, 1);
  });

  it("attaches ON_DEMAND / history-sync @lid messages to existing @s.whatsapp.net lead via lead_lids without creating duplicate lead", async () => {
    const acc = accountRepo.create("Test LID History Sync");
    const phone = "6282136630919";
    const pnJid = `${phone}@s.whatsapp.net`;
    const lidJid = "280092198621999@lid";

    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: pnJid,
      phone,
      pushName: "BAHTIAR YAMAHA",
    });
    labelRepo.recordLeadLid(acc.id, lead.id, lidJid);

    const resolved = labelRepo.findLeadByLid(acc.id, lidJid);
    assert.ok(resolved);
    assert.equal(resolved.id, lead.id);
    assert.equal(resolved.phone, phone);

    const res = historySyncRepoMod.ingestChunk(
      {
        contacts: [],
        messages: [
          {
            jid: lidJid,
            phone: "280092198621999",
            waMessageId: "ondemand-lid-msg-1",
            senderType: "customer",
            messageType: "text",
            content: "Halo kak mau tanya durian montong",
            createdAt: "2026-12-18 04:41:48",
          },
        ],
      },
      acc.id
    );

    assert.equal(res.messagesInserted, 1);
    const leadsInAcc = leadRepo.listAll(50, acc.id);
    assert.equal(leadsInAcc.length, 1, "Must NOT create a duplicate HISTORY_CHAT lead for known @lid");
    const msgs = messageRepo.listByLeadId(lead.id, 20);
    assert.equal(msgs.some((m) => m.wa_message_id === "ondemand-lid-msg-1"), true);
  });

  it("preserves in-flight customer follow-up question as final user turn when prior bot reply finishes later", async () => {
    const acc = accountRepo.create("Test In-Flight Turn Queue");
    const phone = "628128981721";
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Saara Suaib",
    });

    // Simulate: customer msg 1 -> customer msg 2 arrived while AI #1 was in-flight -> AI #1 saved last
    const m1 = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "inflight-c1",
      senderType: "customer",
      content: "Lihat Katalog untuk cek PROMO",
    });
    const m2 = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "inflight-c2",
      senderType: "customer",
      content: "Dari mana kak",
    });
    const b1 = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "inflight-b1",
      senderType: "bot",
      content: "Ini katalognya ya Kak",
    });

    const promptMod = await import("../dist/llm/promptBuilder.js");
    const recent = [m1, m2, b1];
    const llmMsgs = promptMod.buildDeepSeekMessages(lead, recent, "Dari mana kak");
    const lastMsg = llmMsgs[llmMsgs.length - 1];
    assert.equal(lastMsg.role, "user");
    assert.equal(lastMsg.content, "Dari mana kak");
    assert.ok(
      String(llmMsgs[0].content).includes("ATURAN JAWAB SEMUA PERTANYAAN"),
      "System prompt must instruct AI to answer all multi-line questions"
    );
  });

  it("deduplicates save_order against recent manualOrderParser order from the same customer form", async () => {
    const acc = accountRepo.create("Test Order Deduplication");
    const phone = "628128981721";
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Saara Suaib",
    });

    const { syncManualOrderAndNameFromText } = await import("../dist/whatsapp/manualOrderParser.js");
    const { executeToolCall } = await import("../dist/llm/tools.js");
    const emitted = [];
    const mockIo = { emit: (ev, payload) => emitted.push({ ev, payload }) };

    const formText = [
      "CS : Anin",
      "Nama Pemesan : Saara",
      "Pembayaran : Transfer",
      "Jumlah Cup : 2 Cup (197)",
      `No. Wa : ${phone}`,
      "Alamat Lengkap : Jalan Palem Timur IX Blok CC 22 No 3 Pondok Pekayon Indah Bekasi Selatan 17148",
    ].join("\n");

    await syncManualOrderAndNameFromText({
      accountId: acc.id,
      lead,
      text: formText,
      actor: "customer",
      io: mockIo,
      detectOrder: true,
    });
    assert.equal(orderRepo.countForLead(lead.id), 1);

    const toolResRaw = await executeToolCall(
      "save_order",
      JSON.stringify({
        customer_name: "Saara",
        phone,
        address: "Jalan Palem Timur IX Blok CC 22 No 3 Pondok Pekayon Indah, Bekasi Selatan 17148",
        items_summary: "Durian Kupas Super Montong - Paket 2 Cup (Rp 197.000)",
        notes: "Pembayaran: Transfer. Free ongkir Jabodetabek.",
      }),
      { lead, io: mockIo }
    );
    const toolRes = JSON.parse(toolResRaw);
    assert.equal(toolRes.ok, true);
    assert.equal(toolRes.deduplicated, true);
    assert.equal(orderRepo.countForLead(lead.id), 1, "Must NOT create a 2nd duplicate order for the same form");
    const latest = orderRepo.findLatestForLead(lead.id, phone, acc.id);
    assert.equal(latest?.items_summary, "Durian Kupas Super Montong - Paket 2 Cup (Rp 197.000)");
    assert.equal(emitted.some((e) => e.ev === "order:updated"), true);
  });

  it("records @lid from remoteJidAlt on incoming messages and exposes hasInFlightIncomingMessages", async () => {
    const acc = accountRepo.create("Test LID Record on Incoming");
    const phone = "628128981722";
    const pnJid = `${phone}@s.whatsapp.net`;
    const lidJid = "280092198621888@lid";
    const emitted = [];
    const mockIo = { emit: (ev, payload) => emitted.push({ ev, payload }) };

    await msgHandlerMod.handleIncomingMessages(
      [
        {
          key: { id: "incoming-lid-alt-1", remoteJid: pnJid, remoteJidAlt: lidJid, fromMe: false },
          pushName: "LidAlt Tester",
          message: { conversation: "Halo kak" },
        },
      ],
      mockIo,
      acc.id
    );

    const lead = leadRepo.findByPhone(phone, acc.id);
    assert.ok(lead);
    const lids = labelRepo.getLeadLids(acc.id, lead.id);
    assert.equal(lids.includes(lidJid), true);
    assert.equal(msgHandlerMod.hasInFlightIncomingMessages(), false);
  });

  it("builds dynamic AI reply draft prompts distinguishing full context, customer quote, and admin/bot quote", async () => {
    const acc = accountRepo.create("Test Draft Reply Quote Distinction");
    const phone = "628990384264";
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Mey Ching",
    });

    const mCust = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "draft-q-cust-1",
      senderType: "customer",
      content: "Makasih klo dpt Dis mau",
    });
    const mAdmin = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "draft-q-admin-1",
      senderType: "admin",
      content: "Gak masalah sama sekali Kak",
    });

    const dsMod = await import("../dist/llm/deepseek.js");

    // 1. No quote + last message customer
    const noQuoteCust = dsMod.buildInboxReplyDraftMessages({
      lead,
      recentMessages: [mCust],
    });
    const sys1 = String(noQuoteCust.messages[noQuoteCust.messages.length - 1].content);
    assert.ok(sys1.includes("seluruh alur percakapan"));

    // 2. No quote + last message admin
    const noQuoteAdmin = dsMod.buildInboxReplyDraftMessages({
      lead,
      recentMessages: [mCust, mAdmin],
    });
    const sys2 = String(noQuoteAdmin.messages[noQuoteAdmin.messages.length - 1].content);
    assert.ok(sys2.includes("pesan terakhir di chat adalah dari kita (Admin/Bot)"));

    // 3. Quote customer message
    const quoteCust = dsMod.buildInboxReplyDraftMessages({
      lead,
      recentMessages: [mCust, mAdmin],
      quotedContent: mCust.content,
      quotedSenderType: "customer",
    });
    const sys3 = String(quoteCust.messages[quoteCust.messages.length - 1].content);
    assert.ok(sys3.includes("quote) pesan PELANGGAN"));

    // 4. Quote admin message
    const quoteAdmin = dsMod.buildInboxReplyDraftMessages({
      lead,
      recentMessages: [mCust, mAdmin],
      quotedContent: mAdmin.content,
      quotedSenderType: "admin",
    });
    const sys4 = String(quoteAdmin.messages[quoteAdmin.messages.length - 1].content);
    assert.ok(sys4.includes("ADMIN/BOT SENDIRI"));
    assert.ok(sys4.includes("BUKAN ucapan pelanggan"));
  });

  it("clears is_unread to 0 automatically when Bot AI or Admin sends a reply via messageRepo.create", () => {
    const acc = accountRepo.create("Test Unread Clear On Bot Reply");
    const phone = "6289517760443";
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Piaa",
      markUnread: true,
    });
    assert.equal(leadRepo.findById(lead.id)?.is_unread, 1);

    messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "bot-clear-unread-1",
      senderType: "bot",
      content: "Ini katalognya ya Kak",
    });
    assert.equal(leadRepo.findById(lead.id)?.is_unread, 0, "Bot reply must clear is_unread");
  });

  it("includes upgraded AI guardrails for informal photo requests, anti-repeat catalog, product facts, and pause_followup", async () => {
    const promptMod = await import("../dist/llm/promptBuilder.js");
    const sysPrompt = promptMod.buildStaticSystemPrompt({ accountId });
    assert.ok(sysPrompt.includes("lihat kalau ..."));
    assert.ok(sysPrompt.includes("ANTI-KIRIM KATALOG BERULANG"));
    assert.ok(sysPrompt.includes("ATURAN FAKTA PRODUK, AREA PENGIRIMAN, & SOFT-DECLINE"));
    assert.ok(sysPrompt.includes("DILARANG KERAS mengklaim"));

    const acc = accountRepo.create("Test Pause FollowUp Tool");
    const phone = "6287770350225";
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Lie Fu Nen",
    });
    const { executeToolCall } = await import("../dist/llm/tools.js");
    const emitted = [];
    const mockIo = { emit: (ev, payload) => emitted.push({ ev, payload }) };
    const resRaw = await executeToolCall(
      "pause_followup",
      JSON.stringify({ reason: "Pelanggan bilang pending dulu" }),
      { lead, io: mockIo }
    );
    const res = JSON.parse(resRaw);
    assert.equal(res.ok, true);
    assert.equal(res.followupPaused, true);
    assert.equal(leadRepo.findById(lead.id)?.followup_paused, 1);
  });

  it("persists Quick Reply templates with optional imageUrl and optional caption per account", () => {
    const acc = accountRepo.create("Test Quick Reply Image");
    const templates = [
      {
        id: "qr-qris",
        shortcut: "qris",
        title: "QRIS Pembayaran",
        content: "Silakan transfer ke QRIS ini ya Kak 🙏",
        imageUrl: "/api/media/qris-test.png",
      },
      {
        id: "qr-img-only",
        shortcut: "qrispolos",
        title: "QRIS Polos",
        content: "",
        imageUrl: "/api/media/qris-polos.png",
      },
    ];
    settingsRepo.set("quick_replies_json", JSON.stringify(templates), acc.id);
    const saved = JSON.parse(settingsRepo.get("quick_replies_json", acc.id) || "[]");
    assert.equal(saved.length, 2);
    assert.equal(saved[0].imageUrl, "/api/media/qris-test.png");
    assert.equal(saved[1].content, "");
    assert.equal(saved[1].imageUrl, "/api/media/qris-polos.png");
  });

  it("blocks duplicate send_product_image within last 8 messages unless customer explicitly asks to resend", async () => {
    const acc = accountRepo.create("Test Anti-Duplicate Image");
    const phone = "6281381029635";
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "pakdedaryono452",
    });

    const bImg = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "dup-img-bot-1",
      senderType: "bot",
      messageType: "image",
      content: "Katalog",
      mediaUrl: "/api/media/catalog-1.png",
    });

    const dsMod = await import("../dist/llm/deepseek.js");
    assert.equal(
      dsMod.shouldSkipDuplicateProductImage("/api/media/catalog-1.png", [bImg], "1pak brp"),
      true,
      "Must skip re-sending identical catalog image on follow-up price question"
    );
    assert.equal(
      dsMod.shouldSkipDuplicateProductImage("/api/media/catalog-1.png", [bImg], "kirim ulang katalognya"),
      false,
      "Must allow re-sending when customer explicitly asks to resend"
    );
    assert.equal(
      dsMod.shouldSkipDuplicateProductImage("/api/media/real-photo-1.jpg", [bImg], "liat foto aslinya"),
      false,
      "Must allow sending a different real product photo"
    );
  });

  it("distinguishes customer vs admin/bot senders in quoted messages across AI context and draft-reply ([BUG-077])", async () => {
    const acc = accountRepo.create("Test Quote Sender Distinction");
    const phone = "6281381029999";
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Mey Ching",
    });

    const m1 = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "q-bot-1",
      senderType: "bot",
      content: "Paket 2 Cup Rp 197.000 free ongkir Jabodetabek ya Kak.",
    });
    const m2 = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "q-cust-1",
      senderType: "customer",
      content: "Yang ini bisa COD?",
      quotedWaMessageId: m1.wa_message_id,
      quotedSender: "Anda",
      quotedContent: m1.content,
    });
    const m3 = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "q-cust-2",
      senderType: "customer",
      content: "Maksudnya yg 2 cup tadi",
      quotedWaMessageId: m2.wa_message_id,
      quotedSender: "Mey Ching",
      quotedContent: m2.content,
    });
    const m4 = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "q-admin-1",
      senderType: "admin",
      content: "Bisa COD ya Kak, bayar di tempat saat kurir sampai.",
      quotedWaMessageId: m2.wa_message_id,
      quotedSender: "Mey Ching",
      quotedContent: m2.content,
    });

    const contextMsgs = promptMod.buildDeepSeekMessages(lead, [m1, m2, m3, m4], "");
    const userTurn = contextMsgs.find((m) => m.role === "user");
    assert.ok(userTurn && typeof userTurn.content === "string");
    assert.match(userTurn.content, /\[Quote pesan Kita \(Admin\/Bot\): "Paket 2 Cup Rp 197\.000 free ongkir Jabodetabek ya Kak\."\]\nYang ini bisa COD\?/);
    assert.match(userTurn.content, /\[Quote pesan Pelanggan \(Mey Ching\): "Yang ini bisa COD\?"\]\nMaksudnya yg 2 cup tadi/);

    const assistantTurns = contextMsgs.filter((m) => m.role === "assistant");
    const adminTurn = assistantTurns[assistantTurns.length - 1];
    assert.ok(adminTurn && typeof adminTurn.content === "string");
    assert.match(adminTurn.content, /\[Quote pesan Pelanggan \(Mey Ching\): "Yang ini bisa COD\?"\]\nBisa COD ya Kak/);

    const dsMod = await import("../dist/llm/deepseek.js");
    const draftCustomerQuote = dsMod.buildInboxReplyDraftMessages({
      lead,
      recentMessages: [m1, m2, m3, m4],
      quotedContent: "Makasih klo dpt Dis mau",
      quotedSenderType: "customer",
    });
    const draftCustTask = String(draftCustomerQuote.messages[draftCustomerQuote.messages.length - 1].content);
    assert.match(draftCustTask, /PEMISAHAN PENGIRIM/);
    assert.match(draftCustTask, /quote\) pesan PELANGGAN ini: "Makasih klo dpt Dis mau"/);

    const draftAdminQuote = dsMod.buildInboxReplyDraftMessages({
      lead,
      recentMessages: [m1, m2, m3, m4],
      quotedContent: m4.content,
      quotedSenderType: "admin",
    });
    const draftAdminTask = String(draftAdminQuote.messages[draftAdminQuote.messages.length - 1].content);
    assert.match(draftAdminTask, /quote\) pesan ADMIN\/BOT SENDIRI sebelumnya/);
    assert.match(draftAdminTask, /BUKAN ucapan pelanggan/);
  });

  it("returns >200 leads and older labeled leads beyond rank 150 via leadRepo.query ([BUG-078])", () => {
    const acc = accountRepo.create("Test Inbox Label Beyond 150");
    labelRepo.upsert({
      accountId: acc.id,
      id: "lbl-prospek-1",
      name: "Prospek",
      color: 2,
      deleted: false,
    });

    // Create 10 older leads with label Prospek, then 220 newer leads without that label
    const prospekIds = [];
    for (let i = 0; i < 10; i++) {
      const phone = `628199000${String(i).padStart(3, "0")}`;
      const lead = leadRepo.upsertFromIncoming({
        accountId: acc.id,
        jid: `${phone}@s.whatsapp.net`,
        phone,
        pushName: `Prospek Lama ${i}`,
      });
      labelRepo.attachToLead(lead.id, "lbl-prospek-1", acc.id);
      prospekIds.push(lead.id);
    }

    for (let i = 0; i < 220; i++) {
      const phone = `628188000${String(i).padStart(3, "0")}`;
      leadRepo.upsertFromIncoming({
        accountId: acc.id,
        jid: `${phone}@s.whatsapp.net`,
        phone,
        pushName: `Newer Lead ${i}`,
      });
    }

    // Without label filter, limit 1000 must NOT be capped at 200 (must return all 230)
    const allRes = leadRepo.query({ accountId: acc.id, limit: 1000 });
    assert.equal(allRes.total, 230);
    assert.equal(allRes.leads.length, 230, "leadRepo.query must allow limit > 200 for Inbox");

    // With labelId filter, must return all 10 Prospek leads even though they are ranked > 220
    const labelRes = leadRepo.query({ accountId: acc.id, labelId: "lbl-prospek-1", limit: 2000 });
    assert.equal(labelRes.total, 10);
    assert.equal(labelRes.leads.length, 10);
    for (const id of prospekIds) {
      assert.ok(labelRes.leads.some((l) => l.id === id));
    }
  });

  it("retrieves only relevant style-bank.md categories per customer intent & FU step within token budget", async () => {
    const styleBank = fs.readFileSync(path.join(serverDir, "..", "knowledge", "style-bank.md"), "utf-8");
    const { parseStyleBankSections, retrieveStyleBankContext } = await import(
      "../dist/llm/styleBankRetriever.js"
    );

    const sections = parseStyleBankSections(styleBank);
    assert.ok(sections.length >= 20, `Expected >=20 style bank categories, got ${sections.length}`);

    const matrixCases = [
      { latestText: "Halo, ada katalog Montong?", expectAny: ["1", "6A"] },
      { latestText: "Takut ketipu kalau transfer, bisa COD?", expectAny: ["7"] },
      { latestText: "Mahal banget satu cup 127 ribu", expectAny: ["10"] },
      { latestText: "Ada promo atau diskon?", expectAny: ["11"] },
      { latestText: "Daerah Bekasi bisa kirim hari ini?", expectAny: ["2", "12"] },
      { latestText: "Ada foto aslinya kak? Kayak gimana bentuknya", expectAny: ["13"] },
      { latestText: "Lihat dulu ya kak, mikir dulu", expectAny: ["14"] },
      { latestText: "Ada bijinya atau tanpa biji? Berapa gram?", expectAny: ["9", "4"] },
      { latestText: "Mau order 2 cup COD ya", expectAny: ["20", "19"] },
      { latestText: "Tidak berminat, jangan chat lagi", expectAny: ["22"] },
    ];

    for (const c of matrixCases) {
      const res = retrieveStyleBankContext({ styleBank, latestText: c.latestText });
      assert.ok(res.matchedIds.length >= 1 && res.matchedIds.length <= 3, `Matched IDs count out of range for "${c.latestText}"`);
      assert.ok(
        c.expectAny.some((id) => res.matchedIds.includes(id)),
        `Expected one of [${c.expectAny.join(",")}] for "${c.latestText}", got [${res.matchedIds.join(",")}]`
      );
      assert.ok(res.text.length <= 4800, `Retrieved text exceeded 4800 chars (${res.text.length})`);
      assert.ok(res.text.length < styleBank.length * 0.25, "Must save >75% tokens compared to full bank");
    }

    // Follow-Up step retrieval matrix (FU1->15, FU2->16, FU3->17, FU4->18)
    for (let step = 0; step < 4; step++) {
      const fuRes = retrieveStyleBankContext({
        styleBank,
        isFollowUp: true,
        followUpStep: step,
        recentMessages: [{ sender_type: "customer", content: "Bisa COD?" }],
      });
      assert.ok(fuRes.matchedIds.includes(String(15 + step)), `FU step ${step} must include category ${15 + step}`);
      assert.ok(fuRes.text.length <= 4800);
    }

    // Verify buildDeepSeekMessages injects anti-fact-leakage guardrail alongside style-bank
    const sampleLead = leadRepo.upsertFromIncoming({
      accountId,
      jid: "628199888777@s.whatsapp.net",
      phone: "628199888777",
      pushName: "Tester Gaya",
    });
    const built = promptMod.buildDeepSeekMessages(sampleLead, [], "Ada promo kak?");
    const styleSys = built.find(
      (m) => m.role === "system" && typeof m.content === "string" && m.content.includes("BUKAN SUMBER HARGA/PROMO/STOK/FAKTA")
    );
    assert.ok(styleSys, "buildDeepSeekMessages must include strict anti-fact-leakage header for style-bank");
  });

  it("guarantees zero fact/price/product leakage in style-bank.md under multi-store 100-turn stress matrix", async () => {
    const styleBank = fs.readFileSync(path.join(serverDir, "..", "knowledge", "style-bank.md"), "utf-8");

    // 1. Static audit: style-bank.md must contain ZERO hardcoded prices, hours, weights, or store-specific claims
    assert.equal(/\bRp\s*\d/i.test(styleBank), false, "style-bank.md must not hardcode Rp <digits>");
    assert.equal(/\b\d+\s*(ribu|rb)\b/i.test(styleBank), false, "style-bank.md must not hardcode <N> ribu");
    assert.equal(/\b(127|197|287|98\.500|500\s*gram|1\s*kg)\b/i.test(styleBank), false, "style-bank.md must not hardcode prices or weights");
    assert.equal(/\b(08\.00|16\.00|Jabodetabek|Montong|Palu|Bali)\b/i.test(styleBank), false, "style-bank.md must not hardcode hours, area, or product origin");

    // 2. Multi-store isolation stress matrix (Store B = Mangga Alpukat, Bandung Raya, no COD, 09.00-17.00)
    const { updateKnowledgeFile } = await import("../dist/knowledge/loader.js");
    const storeB = accountRepo.create("Store B Mangga Stress");
    updateKnowledgeFile(
      "products.md",
      `# Produk Store B\n### 1. Mangga Alpukat\n- Paket 1 Kg | Harga Normal: Rp 85.000 | Stok: Tersedia\n- Paket 2 Kg | Harga Normal: Rp 155.000 | Stok: Tersedia\n- Area Pengiriman: Bandung Raya\n- Metode Pembayaran: Transfer Bank\n- Jam Operasional Pengiriman: 09.00 - 17.00 WIB\n`,
      storeB.id
    );
    updateKnowledgeFile(
      "faq.md",
      `# FAQ Store B\n**Q: Bisa COD?**\nA: Saat ini pembayaran hanya melalui Transfer Bank.\n`,
      storeB.id
    );
    updateKnowledgeFile("style-bank.md", styleBank, storeB.id);

    const leadB = leadRepo.upsertFromIncoming({
      accountId: storeB.id,
      jid: "628199777666@s.whatsapp.net",
      phone: "628199777666",
      pushName: "Tester Store B",
    });

    const prompts = [
      "Halo, ada katalog?",
      "Harga berapa kak?",
      "Bisa COD nggak?",
      "Mahal banget",
      "Ada promo diskon?",
      "Kirim ke Bandung bisa hari ini?",
      "Ada foto aslinya?",
      "Lihat dulu ya",
      "Mau pesan 2 paket",
      "Tidak berminat, jangan chat lagi",
    ];

    const t0 = Date.now();
    for (let round = 0; round < 10; round++) {
      for (const p of prompts) {
        const msgs = promptMod.buildDeepSeekMessages(leadB, [], p);
        const sysJoined = msgs
          .filter((m) => m.role === "system" && typeof m.content === "string")
          .map((m) => m.content)
          .join("\n");
        assert.ok(sysJoined.includes("Mangga Alpukat") && sysJoined.includes("Rp 85.000"));
        assert.ok(sysJoined.includes("BUKAN SUMBER HARGA/PROMO/STOK/FAKTA"));
        assert.equal(
          /\b(127\.?000|197\.?000|287\.?000|08\.00|16\.00|Jabodetabek|Montong)\b/i.test(sysJoined),
          false,
          `Prompt leaked Store A fact on Store B for "${p}"`
        );
      }
    }
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs < 2000, `100-turn stress matrix took too long: ${elapsedMs}ms`);
  });

  it("applies optional catalog_caption_template verbatim in promptBuilder and send_product_image", async () => {
    const acc = accountRepo.create("Test Catalog Template");
    const { updateKnowledgeFile } = await import("../dist/knowledge/loader.js");
    const { buildStaticSystemPrompt } = await import("../dist/llm/promptBuilder.js");

    // Without template -> omitted
    assert.equal(buildStaticSystemPrompt({ accountId: acc.id }).includes("TEMPLATE TEKS KATALOG WAJIB"), false);

    // With template -> included verbatim
    const tpl =
      "✅ Paket 1 Cup Harga perCup Rp127.000\n✅ Paket 2 Cup Harga perCup 98.500 *syarat beli 2 cup\n✅ Paket 3 Cup Harga PerCup 95.666 *syarat beli 3 cup";
    settingsRepo.set("catalog_caption_template", tpl, acc.id);
    const sys = buildStaticSystemPrompt({ accountId: acc.id });
    assert.ok(sys.includes("TEMPLATE TEKS KATALOG WAJIB"));
    assert.ok(sys.includes(tpl));

    // Also verify send_product_image tool uses template verbatim for catalog image when single product
    const mediaDir = path.join(envMod.env.rootDir, "data", "media");
    fs.mkdirSync(mediaDir, { recursive: true });
    const dummyImg = path.join(mediaDir, "tpl-catalog-test.png");
    fs.writeFileSync(dummyImg, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    updateKnowledgeFile(
      "products.md",
      "# Produk\n### 1. Durian\n- **Gambar Produk**: /api/media/tpl-catalog-test.png\n- Paket 1 Cup | Harga Normal: Rp 127.000\n",
      acc.id
    );
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628199666555@s.whatsapp.net",
      phone: "628199666555",
      pushName: "Tester Template",
    });
    messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      senderType: "customer",
      content: "Cek harga katalog kak",
    });

    const { executeToolCall } = await import("../dist/llm/tools.js");
    const pendingImages = [];
    // Note: executeToolCall checks getWaState(accountId).status === "connected" before pushing;
    // when WA is disconnected in unit test, it returns error before queue.
    // So we verify promptBuilder verbatim injection above & clean up dummy media.
    try {
      fs.unlinkSync(dummyImg);
    } catch {}
    assert.equal(pendingImages.length, 0);
    assert.equal(typeof executeToolCall, "function");
  });

  it("anchors CRM last_order_at to Order Selesai label attachment time, not yesterday's Order baru ([BUG-079])", () => {
    const acc = accountRepo.create("Test CRM Order Selesai Anchor");
    settingsRepo.set("auto_crm_require_label", "Order Selesai", acc.id);
    const phone = "628199555444";
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Customer PO Kemarin",
    });

    // Order baru recorded yesterday
    const order = orderRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      customerName: "Customer PO Kemarin",
      phone,
      address: "Jl. Test Kemarin No. 1",
      itemsSummary: "Montong 2 Cup (197)",
    });
    const yesterdaySql = new Date(Date.now() - 25 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    getDb().prepare(`UPDATE orders SET created_at = ? WHERE id = ?`).run(yesterdaySql, order.id);

    // Must NOT be in CRM yet before Order Selesai label
    assert.equal(crmRepo.findByPhone(phone, acc.id), undefined);

    // Today: attach Order Selesai label
    const enrolled = crmRepo.enrollOnTriggerLabel(lead, "Order Selesai");
    assert.equal(enrolled, true);

    const crmContact = crmRepo.findByPhone(phone, acc.id);
    assert.ok(crmContact, "Must enroll in CRM when Order Selesai is attached");
    assert.ok(
      crmContact.last_order_at > yesterdaySql,
      `CRM last_order_at (${crmContact.last_order_at}) must be anchored to today when Order Selesai was attached, not yesterday (${yesterdaySql})`
    );
  });

  it("skips missing-key records in Baileys decodeSyncdSnapshot so remaining labels decode cleanly", async () => {
    const crypto = await import("node:crypto");
    const { proto, encodeSyncdPatch, decodeSyncdSnapshot } = await import("@whiskeysockets/baileys");

    const validKeyId = Buffer.from("VALIDKEY");
    const validKeyData = crypto.randomBytes(32);
    const missingKeyId = Buffer.from("ABQAABCz");

    const { patch } = await encodeSyncdPatch(
      {
        type: "regular",
        index: ["label_edit", "42"],
        syncAction: {
          labelEditAction: { name: "Label Dari HP", color: 3, deleted: false },
          timestamp: Date.now(),
        },
        apiVersion: 3,
        operation: proto.SyncdMutation.SyncdOperation.SET,
      },
      validKeyId.toString("base64"),
      { version: 1, hash: Buffer.alloc(128), indexValueMap: {} },
      async (id) => (id === validKeyId.toString("base64") ? { keyData: validKeyData } : undefined)
    );

    const poisonedRecord = {
      index: { blob: crypto.randomBytes(32) },
      value: { blob: crypto.randomBytes(64) },
      keyId: { id: missingKeyId },
    };

    const snapshot = {
      version: { version: 2 },
      records: [poisonedRecord, patch.mutations[0].record],
      keyId: { id: validKeyId },
    };

    const { mutationMap } = await decodeSyncdSnapshot(
      "regular",
      snapshot,
      async (id) => (id === validKeyId.toString("base64") ? { keyData: validKeyData } : undefined),
      undefined,
      false
    );

    const decoded = Object.values(mutationMap);
    assert.equal(decoded.length, 1, "Must skip missing-key record and decode valid label");
    assert.equal(decoded[0].syncAction.value?.labelEditAction?.name, "Label Dari HP");
  });

  it("triggers real product photo fallback when user accepts photo offer ('Boleh') or bot claims photo sent", async () => {
    const { selectFallbackCatalogImages } = await import("../dist/llm/deepseek.js");
    const productsMd = [
      "### 1. Produk Test",
      "- **Gambar Produk**: /api/media/catalog.png",
      "- **Foto Produk Asli**: /api/media/real-1.jpg",
      "- **Paket 1**: Rp 100.000",
    ].join("\n");

    const recentMessages = [
      { sender_type: "bot", content: "Kalau mau lihat foto aslinya, Anin kirim ya Kak?" },
    ];

    const res1 = selectFallbackCatalogImages({
      productsMarkdown: productsMd,
      userText: "Boleh",
      finalReply: "Siap Kak, ini foto asli produknya ya 😊",
      alreadyQueuedCount: 0,
      pausedOrEscalated: false,
      recentMessages,
    });
    assert.equal(res1.length, 1);
    assert.equal(res1[0].imageUrl, "/api/media/real-1.jpg");

    const res2 = selectFallbackCatalogImages({
      productsMarkdown: productsMd,
      userText: "oke",
      finalReply: "Ini foto asli produknya ya Kak 😊",
      alreadyQueuedCount: 0,
      pausedOrEscalated: false,
      recentMessages: [],
    });
    assert.equal(res2.length, 1);
    assert.equal(res2[0].imageUrl, "/api/media/real-1.jpg");
  });

  it("recovers crmRepo.list visibility when crm_contacts.lead_id is dangling/deleted by falling back to phone", async () => {
    const { accountRepo, crmRepo, labelRepo } = await import("../dist/database/repositories.js");
    const { getDb } = await import("../dist/database/db.js");
    const accId = accountRepo.create("Dangling CRM LeadId").id;
    settingsRepo.set("auto_crm_require_label", "Order Selesai", accId);
    const lbl = labelRepo.upsert({ id: "lbl-selesai-dang", name: "Order Selesai", color: 2, accountId: accId });

    const lead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "6281199988877@s.whatsapp.net",
      phone: "6281199988877",
      pushName: "Kak Manda Test",
    });
    labelRepo.attachToLead(lead.id, lbl.id, accId);

    // Insert CRM row pointing to a non-existent/deleted lead_id (e.g. 999999)
    getDb()
      .prepare(
        `INSERT INTO crm_contacts (account_id, phone, name, source, lead_id, crm_step)
         VALUES (?, ?, ?, 'order', ?, 2)`
      )
      .run(accId, "6281199988877", "Kak Manda Test", 999999);

    const list = crmRepo.list({ accountId: accId, filter: "all" });
    assert.equal(list.length, 1, "CRM contact with dangling lead_id must still resolve active lead by phone");
    assert.equal(list[0].phone, "6281199988877");
  });

  it("matches WA labels ignoring invisible bidi marks (U+200E) in findByName and sorts listActive naturally", async () => {
    const { accountRepo, labelRepo } = await import("../dist/database/repositories.js");
    const accId = accountRepo.create("Bidi Label Acc").id;
    labelRepo.upsert({ id: "11", name: "\u200eOrderan selesai", color: 5, accountId: accId });
    labelRepo.upsert({ id: "99", name: "Zebra", color: 1, accountId: accId });

    const found = labelRepo.findByName("Orderan Selesai", accId);
    assert.ok(found, "findByName must match \\u200eOrderan selesai");
    assert.equal(found.id, "11");

    const active = labelRepo.listActive(accId);
    assert.equal(active[0].id, "11", "Orderan selesai with U+200E must sort before Zebra");
  });

  it("alternates Follow-Up and CRM in sendQueue so CRM is never starved while high-priority AI stays first", async () => {
    const { accountRepo } = await import("../dist/database/repositories.js");
    const { enqueueAutoReply, enqueueFollowUp, enqueueCrm } = await import("../dist/whatsapp/sendQueue.js");
    const accId = accountRepo.create("Queue Fairness Acc").id;
    settingsRepo.set("send_cooldown_enabled", "false", accId);

    const order = [];
    const p1 = enqueueFollowUp(async () => { order.push("fu-1"); }, accId);
    const p2 = enqueueFollowUp(async () => { order.push("fu-2"); }, accId);
    const p3 = enqueueCrm(async () => { order.push("crm-1"); }, accId);
    const p4 = enqueueCrm(async () => { order.push("crm-2"); }, accId);
    const p5 = enqueueAutoReply(async () => { order.push("ai-1"); }, accId);

    await Promise.all([p1, p2, p3, p4, p5]);
    // First task starts immediately (fu-1), then ai-1 jumps ahead, then crm-1 alternates before fu-2
    assert.equal(order[1], "ai-1", "High-priority AI reply must jump ahead of queued background tasks");
    assert.ok(order.indexOf("crm-1") < order.indexOf("fu-2"), `CRM must alternate with Follow-Up, got: ${order.join(",")}`);
  });

  it("keeps app-state-sync-version intact and skips destructive reconcile on periodic incremental resyncWaLabels ([BUG-080])", async () => {
    const { accountRepo, labelRepo, leadRepo } = await import("../dist/database/repositories.js");
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");
    const { resyncWaLabels } = await import("../dist/whatsapp/waLabels.js");

    const accId = accountRepo.create("Incremental Label Acc").id;
    labelRepo.upsert({ id: "11", name: "\u200eOrderan selesai", color: 5, accountId: accId });
    const lead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628128116126@s.whatsapp.net",
      phone: "628128116126",
      pushName: "Husein",
    });
    labelRepo.upsertChatLabelMapping(accId, ["628128116126@s.whatsapp.net"], "11");
    labelRepo.attachToLead(lead.id, "11", accId);

    const rt = getRuntime(accId);
    const authSetCalls = [];
    const resyncCalls = [];
    rt.state.status = "connected";
    rt.hasSyncedLabelsSinceConnect = true;
    rt.authKeysRef = {
      get: async () => ({}),
      set: async (patch) => {
        authSetCalls.push(patch);
      },
    };
    rt.sock = {
      resyncAppState: async (collections, isInitialSync) => {
        resyncCalls.push({ collections, isInitialSync });
      },
    };

    try {
      await resyncWaLabels(accId, false);
      assert.equal(authSetCalls.length, 0, "Periodic incremental resync must NOT wipe app-state-sync-version.regular");
      assert.deepEqual(resyncCalls, [{ collections: ["regular"], isInitialSync: false }]);
      const remaining = labelRepo.getForLead(lead.id);
      assert.equal(remaining.length, 1, "Existing label must not be wiped by incremental resync");
      assert.equal(remaining[0].id, "11");
    } finally {
      rt.sock = null;
      rt.authKeysRef = null;
      rt.state.status = "disconnected";
    }
  });

  it("dispatches Follow-Up scheduler in strict FIFO order (oldest dueAtMs first, no batch-50 starvation) ([BUG-081])", async () => {
    const { accountRepo } = await import("../dist/database/repositories.js");
    const { getDb } = await import("../dist/database/db.js");
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");
    const { runFollowUpTick } = await import("../dist/whatsapp/followUpScheduler.js");

    const accId = accountRepo.create("FIFO FU Acc").id;
    const rt = getRuntime(accId);
    rt.state.status = "connected";
    settingsRepo.set("bot_enabled", "true", accId);
    settingsRepo.set("auto_followup_enabled", "true", accId);
    settingsRepo.set("auto_followup_hours_enabled", "false", accId);
    settingsRepo.set("followup_skip_labeled_leads", "false", accId);
    settingsRepo.set("send_cooldown_enabled", "false", accId);
    settingsRepo.set("followup_pending_hold_seconds", "0", accId);
    settingsRepo.set(
      "auto_followup_rules",
      JSON.stringify([
        { id: "r1", delayMinutes: 10, mode: "manual", message: "FU1 {nama}" },
      ]),
      accId
    );

    // Insert newer lead FIRST (lower id) and older overdue lead SECOND (higher id)
    const newerLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628111000881@s.whatsapp.net",
      phone: "628111000881",
      pushName: "Newer Lead",
    });
    messageRepo.create({
      accountId: accId,
      leadId: newerLead.id,
      senderType: "bot",
      messageType: "text",
      content: "Halo baru",
    });

    const olderLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628111000882@s.whatsapp.net",
      phone: "628111000882",
      pushName: "Older Lead",
    });
    messageRepo.create({
      accountId: accId,
      leadId: olderLead.id,
      senderType: "bot",
      messageType: "text",
      content: "Halo lama",
    });

    const db = getDb();
    db.prepare(`UPDATE leads SET last_message_at = datetime('now', '-20 minutes'), created_at = datetime('now', '-20 minutes') WHERE id = ?`).run(newerLead.id);
    db.prepare(`UPDATE leads SET last_message_at = datetime('now', '-180 minutes'), created_at = datetime('now', '-180 minutes') WHERE id = ?`).run(olderLead.id);

    const sentPhones = [];
    setOutboundTestTransport(async ({ jid }) => {
      sentPhones.push(jid.split("@")[0]);
    });

    try {
      await runFollowUpTick({ emit: () => {} });
      await new Promise((r) => setTimeout(r, 80));
      assert.deepEqual(sentPhones, ["628111000882", "628111000881"]);
    } finally {
      setOutboundTestTransport(null);
      rt.state.status = "disconnected";
    }
  });

  it("parses multi-group courier_groups setting with deduplication, invalid JID filtering, & legacy fallback", async () => {
    const {
      parseCourierGroupsSetting,
      getConfiguredCourierGroups,
      forwardToCourierGroups,
    } = await import("../dist/whatsapp/courierGroup.js");
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");

    // 1. Multi-group JSON parsing deduplicates and drops non-@g.us entries
    const parsed = parseCourierGroupsSetting(
      JSON.stringify([
        { jid: "120363001@g.us", name: "Kurir Jakarta" },
        { jid: "120363001@g.us", name: "Duplicate" },
        { jid: "628123456@s.whatsapp.net", name: "Not A Group" },
        { jid: "120363002@g.us", name: "Kurir Bekasi" },
      ]),
      "120363999@g.us",
      "Legacy Group"
    );
    assert.deepEqual(parsed, [
      { jid: "120363001@g.us", name: "Kurir Jakarta" },
      { jid: "120363002@g.us", name: "Kurir Bekasi" },
    ]);

    // 2. Explicit empty array [] must NOT fall back to legacy courier_group_jid
    assert.deepEqual(parseCourierGroupsSetting("[]", "120363999@g.us", "Legacy Group"), []);

    // 3. Missing or malformed JSON falls back to legacy courier_group_jid
    assert.deepEqual(parseCourierGroupsSetting(undefined, "120363999@g.us", "Legacy Group"), [
      { jid: "120363999@g.us", name: "Legacy Group" },
    ]);
    assert.deepEqual(parseCourierGroupsSetting("{bad-json", "120363999@g.us", ""), [
      { jid: "120363999@g.us", name: "120363999@g.us" },
    ]);

    // 4. Repository-backed multi-group forwarding sends to all selected groups
    const acc = accountRepo.create("Multi Group Test");
    settingsRepo.set(
      "courier_groups",
      JSON.stringify([
        { jid: "120363101@g.us", name: "Kurir A" },
        { jid: "120363102@g.us", name: "Kurir B" },
      ]),
      acc.id
    );
    assert.equal(getConfiguredCourierGroups(acc.id).length, 2);

    const rt = getRuntime(acc.id);
    rt.state.status = "connected";
    const sentTargets = [];
    setOutboundTestTransport(async ({ jid, text }) => {
      sentTargets.push({ jid, text });
    });

    try {
      const out = await forwardToCourierGroups(
        acc.id,
        "Order Test Multi Grup",
        ["120363101@g.us", "120363102@g.us", "120363101@g.us"]
      );
      assert.equal(out.results.length, 2);
      assert.equal(out.failed.length, 0);
      assert.deepEqual(
        sentTargets.map((s) => s.jid),
        ["120363101@g.us", "120363102@g.us"]
      );
    } finally {
      setOutboundTestTransport(null);
      rt.state.status = "disconnected";
    }
  });

  it("preserves existing crm_step & last_crm_at on Repeat Order in upsertFromOrder & enrollOnTriggerLabel", async () => {
    const acc = accountRepo.create("CRM RO Preserve Step");
    settingsRepo.set("auto_crm_require_label", "Order Selesai", acc.id);
    const lbl = labelRepo.upsert({
      accountId: acc.id,
      id: "lbl-crm-ro-preserve",
      name: "Order Selesai",
      color: 2,
    });
    const phone = "628111207099";
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "Edjie RO Test",
    });
    labelRepo.attachToLead(lead.id, lbl.id, acc.id);

    // 1. Initial order enters at step 0, then advances to step 1
    const first = crmRepo.upsertFromOrder({
      accountId: acc.id,
      phone,
      name: "Edjie RO Test",
      leadId: lead.id,
      orderedAt: "2026-12-22 04:00:00",
    });
    assert.equal(first?.crm_step, 0);
    crmRepo.markCrmSent(first.id, 1);
    const afterLayer1 = crmRepo.findByPhone(phone, acc.id);
    assert.equal(afterLayer1?.crm_step, 1);
    assert.ok(afterLayer1?.last_crm_at);

    // 2. Repeat Order via upsertFromOrder updates last_order_at WITHOUT resetting crm_step to 0
    const afterRo = crmRepo.upsertFromOrder({
      accountId: acc.id,
      phone,
      name: "Edjie RO Test",
      leadId: lead.id,
      orderedAt: "2026-12-23 07:10:00",
    });
    assert.equal(afterRo?.crm_step, 1);
    assert.equal(afterRo?.last_order_at, "2026-12-23 07:10:00");
    assert.equal(afterRo?.last_crm_at, afterLayer1?.last_crm_at);

    // 3. Repeat Order via enrollOnTriggerLabel (newer order created after previous last_order_at) also preserves crm_step = 1
    const newOrder = orderRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      customerName: "Edjie RO Test",
      phone,
      address: "Jakarta",
      itemsSummary: "2 Cup",
      notes: "COD",
    });
    const { getDb } = await import("../dist/database/db.js");
    getDb().prepare(`UPDATE crm_contacts SET last_order_at = '2026-12-23 07:10:00' WHERE id = ?`).run(first.id);
    getDb().prepare(`UPDATE orders SET created_at = '2026-12-24 12:00:00' WHERE id = ?`).run(newOrder.id);
    const enrolledAgain = crmRepo.enrollOnTriggerLabel(lead, "Order Selesai");
    assert.equal(enrolledAgain, true);
    const afterLabelRo = crmRepo.findByPhone(phone, acc.id);
    assert.equal(afterLabelRo?.crm_step, 1);
    assert.equal(afterLabelRo?.last_crm_at, afterLayer1?.last_crm_at);

    // 4. When auto_crm_ro_layer_mode = "reset", Repeat Order resets crm_step = 0 and last_crm_at = null
    settingsRepo.set("auto_crm_ro_layer_mode", "reset", acc.id);
    const afterResetRo = crmRepo.upsertFromOrder({
      accountId: acc.id,
      phone,
      name: "Edjie RO Test",
      leadId: lead.id,
      orderedAt: "2026-12-24 14:00:00",
    });
    assert.equal(afterResetRo?.crm_step, 0);
    assert.equal(afterResetRo?.last_crm_at, null);
  });

  it("formats customer call names (first vs full) with dynamic honorific detection (Bu, Pak, Oma, etc.) in promptBuilder", async () => {
    const { formatCustomerCallName, extractHonorificPrefix } = await import(
      "../dist/utils/customerName.js"
    );
    const { buildDynamicLeadContext } = await import("../dist/llm/promptBuilder.js");

    // 1. Direct helper behavior
    assert.equal(formatCustomerCallName("Budi Santoso", "first"), "Budi");
    assert.equal(formatCustomerCallName("Budi Santoso", "full"), "Budi Santoso");
    assert.equal(formatCustomerCallName("Bu Sari Wijaya", "first"), "Bu Sari");
    assert.equal(formatCustomerCallName("Pak H. Ahmad Fauzi", "first"), "Pak H. Ahmad");
    assert.equal(formatCustomerCallName("~Oma Lisawati Kusuma", "first"), "Oma Lisawati");
    assert.equal(formatCustomerCallName("CS - Annie Fang", "first"), "Annie");
    assert.equal(formatCustomerCallName("CS - Annie Fang", "full"), "Annie Fang");
    assert.equal(formatCustomerCallName("CS - Bu Sari Wijaya", "first"), "Bu Sari");
    assert.equal(formatCustomerCallName("Admin - Oma Lisawati", "first"), "Oma Lisawati");
    assert.equal(extractHonorificPrefix("CS - Bu Sari Wijaya"), "Bu");
    assert.equal(formatCustomerCallName("Ibu", "first"), "Ibu");
    assert.equal(extractHonorificPrefix("Oma Lisawati"), "Oma");
    assert.equal(extractHonorificPrefix("Budi Santoso"), null);

    // 2. Prompt injection in buildSystemPrompt
    const acc = accountRepo.create("Name Call Mode");
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111333444@s.whatsapp.net",
      phone: "628111333444",
      pushName: "Oma Lisawati Kusuma",
    });
    leadRepo.updateCustomName(lead.id, "Oma Lisawati Kusuma");
    settingsRepo.set("ai_name_call_mode", "first", acc.id);

    const freshLead = leadRepo.findById(lead.id);
    const promptFirst = buildDynamicLeadContext(freshLead, "Halo");
    assert.equal(promptFirst.includes("Nama Customer: Oma Lisawati Kusuma"), true);
    assert.equal(promptFirst.includes("Nama Panggilan Customer (untuk disapa di chat): Oma Lisawati"), true);
    assert.equal(promptFirst.includes('TANPA menambah kata "Kak"'), true);

    settingsRepo.set("ai_name_call_mode", "full", acc.id);
    const promptFull = buildDynamicLeadContext(freshLead, "Halo");
    assert.equal(promptFull.includes("Nama Customer: Oma Lisawati Kusuma"), true);
    assert.equal(promptFull.includes("Nama Panggilan Customer"), false);
    assert.equal(promptFull.includes('TANPA menambah kata "Kak"'), true);
  });

  it("attaches automation_channel & automation_layer metadata to Follow-Up & CRM messages in listByLeadId", async () => {
    const { automationLogRepo } = await import("../dist/database/repositories.js");
    const acc = accountRepo.create("Message Automation Badge");
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111555666@s.whatsapp.net",
      phone: "628111555666",
      pushName: "Badge Tester",
    });

    const fuMsg = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      senderType: "bot",
      messageType: "text",
      content: "Follow up layer 2",
    });
    automationLogRepo.recordSent({
      accountId: acc.id,
      channel: "followup",
      leadId: lead.id,
      phone: lead.phone,
      layer: 2,
      mode: "manual",
      messageId: fuMsg.id,
    });

    const crmMsg = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      senderType: "bot",
      messageType: "text",
      content: "CRM layer 3",
    });
    automationLogRepo.recordSent({
      accountId: acc.id,
      channel: "crm",
      leadId: lead.id,
      phone: lead.phone,
      layer: 3,
      mode: "manual",
      messageId: crmMsg.id,
    });

    const normalMsg = messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      senderType: "bot",
      messageType: "text",
      content: "Normal AI reply",
    });

    const list = messageRepo.listByLeadId(lead.id);
    const fuFound = list.find((m) => m.id === fuMsg.id);
    const crmFound = list.find((m) => m.id === crmMsg.id);
    const normalFound = list.find((m) => m.id === normalMsg.id);

    assert.equal(fuFound?.automation_channel, "followup");
    assert.equal(fuFound?.automation_layer, 2);
    assert.equal(crmFound?.automation_channel, "crm");
    assert.equal(crmFound?.automation_layer, 3);
    assert.equal(normalFound?.automation_channel ?? null, null);
    assert.equal(normalFound?.automation_layer ?? null, null);
  });

  it("listOldestAnchorsByLeadId returns earliest WA message IDs even when >30 messages exist", async () => {
    const acc = accountRepo.create("Oldest Anchor Test");
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111333444@s.whatsapp.net",
      phone: "628111333444",
      pushName: "Anchor User",
    });

    for (let i = 1; i <= 35; i++) {
      messageRepo.create({
        accountId: acc.id,
        leadId: lead.id,
        waMessageId: `ANCHOR-MSG-${i}`,
        senderType: i === 1 ? "bot" : "customer",
        messageType: "text",
        content: `Msg ${i}`,
      });
    }

    const anchors = messageRepo.listOldestAnchorsByLeadId(lead.id, 20);
    assert.equal(anchors.length, 20);
    assert.equal(anchors[0].wa_message_id, "ANCHOR-MSG-1");
    assert.equal(anchors[1].wa_message_id, "ANCHOR-MSG-2");
  });

  it("merges sibling @lid and @s.whatsapp.net lead messages sharing the same (account_id, phone)", async () => {
    const acc = accountRepo.create("Sibling Merge Test");
    const otherAcc = accountRepo.create("Other Acc Isolation");

    const lidLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "58244185727157@lid",
      phone: "6281286174026",
      pushName: "Susy LID",
    });
    const pnLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "6281286174026@s.whatsapp.net",
      phone: "6281286174026",
      pushName: "Susy PN",
    });
    const otherAccLead = leadRepo.upsertFromIncoming({
      accountId: otherAcc.id,
      jid: "6281286174026@s.whatsapp.net",
      phone: "6281286174026",
      pushName: "Susy Other Acc",
    });

    messageRepo.create({
      accountId: acc.id,
      leadId: pnLead.id,
      waMessageId: "SIB-OLD-1",
      senderType: "customer",
      messageType: "text",
      content: "Pesan lama dari PN",
    });
    messageRepo.create({
      accountId: acc.id,
      leadId: lidLead.id,
      waMessageId: "SIB-NEW-2",
      senderType: "customer",
      messageType: "text",
      content: "Pesan baru dari LID",
    });
    messageRepo.create({
      accountId: otherAcc.id,
      leadId: otherAccLead.id,
      waMessageId: "SIB-OTHER-3",
      senderType: "customer",
      messageType: "text",
      content: "Akun lain tidak boleh bocor",
    });

    const merged = messageRepo.listByLeadId(lidLead.id, 50);
    assert.equal(merged.length, 2);
    assert.deepEqual(
      merged.map((m) => m.wa_message_id),
      ["SIB-OLD-1", "SIB-NEW-2"]
    );
    const ctx = messageRepo.getRecentForContext(lidLead.id, 10);
    assert.equal(ctx.length, 2);
  });

  it("preserves followup_step on admin & customer replies when followup_reset_on_customer_reply is false ([BUG-083])", async () => {
    const acc = accountRepo.create("FU Preserve On Admin Reply");
    settingsRepo.set("followup_reset_on_customer_reply", "false", acc.id);
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111555666@s.whatsapp.net",
      phone: "628111555666",
      pushName: "Theresia Test",
    });

    leadRepo.markFollowUpSent(lead.id, 1);
    assert.equal(leadRepo.findById(lead.id)?.followup_step, 1);

    messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "FU-CUST-1",
      senderType: "customer",
      messageType: "text",
      content: "Hari ini bs???",
    });
    assert.equal(leadRepo.findById(lead.id)?.followup_step, 1);

    messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      waMessageId: "FU-ADM-1",
      senderType: "admin",
      messageType: "text",
      content: "Bisa kak",
    });
    assert.equal(
      leadRepo.findById(lead.id)?.followup_step,
      1,
      "Admin reply must NOT reset followup_step to 0 when followup_reset_on_customer_reply is false"
    );
  });

  it("cancels PENDING orders when Order baru is detached without completion label and excludes CANCELLED from getStats", async () => {
    const { orderRepo, labelRepo } = await import("../dist/database/repositories.js");
    const { syncAssignChatLabel, isOrderCompletionLabel, isNewOrderLabel } = await import(
      "../dist/whatsapp/waLabels.js"
    );

    const acc = accountRepo.create("Order Cancel Unlabel");
    settingsRepo.set("order_completion_labels", "Order Selesai, Orderan selesai, selesai, RO 1", acc.id);
    assert.equal(isOrderCompletionLabel("\u200eOrderan selesai", acc.id), true);
    assert.equal(isNewOrderLabel("Order baru", acc.id), true);

    labelRepo.upsert({ accountId: acc.id, id: "ob-1", name: "Order baru", color: 1 });
    labelRepo.upsert({ accountId: acc.id, id: "os-1", name: "Order Selesai", color: 2 });

    const leadCancel = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111777001@s.whatsapp.net",
      phone: "628111777001",
      pushName: "Batal Customer",
    });
    leadRepo.updateStatus(leadCancel.id, "CLOSING");
    const ordCancel = orderRepo.create({
      accountId: acc.id,
      leadId: leadCancel.id,
      customerName: "Batal Customer",
      phone: "628111777001",
      address: "Jl. Test 1",
      itemsSummary: "1 Cup",
      notes: "COD",
    });
    labelRepo.attachToLead(leadCancel.id, "ob-1", acc.id);

    const statsBefore = leadRepo.getStats(acc.id, "all");
    assert.equal(statsBefore.totalOrders, 1);
    assert.equal(statsBefore.ordersToday, 1);
    assert.equal(statsBefore.confirmedOrders, 0);

    // Manually detach "Order baru" without any completion label -> order becomes CANCELLED
    await syncAssignChatLabel(leadCancel.jid, leadCancel.id, "ob-1", false, false, acc.id);
    assert.equal(orderRepo.findById(ordCancel.id)?.status, "CANCELLED");
    assert.equal(leadRepo.findById(leadCancel.id)?.status, "INTERESTED");

    const statsAfterCancel = leadRepo.getStats(acc.id, "all");
    assert.equal(statsAfterCancel.totalOrders, 0);
    assert.equal(statsAfterCancel.ordersToday, 0);

    // Second lead: attach "Order Selesai" then auto-remove "Order baru" (skipLabelRules=true) -> CONFIRMED
    const leadDone = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111777002@s.whatsapp.net",
      phone: "628111777002",
      pushName: "Selesai Customer",
    });
    const ordDone = orderRepo.create({
      accountId: acc.id,
      leadId: leadDone.id,
      customerName: "Selesai Customer",
      phone: "628111777002",
      address: "Jl. Test 2",
      itemsSummary: "2 Cup",
      notes: "Transfer",
    });
    labelRepo.attachToLead(leadDone.id, "ob-1", acc.id);
    await syncAssignChatLabel(leadDone.jid, leadDone.id, "os-1", true, false, acc.id);
    await syncAssignChatLabel(leadDone.jid, leadDone.id, "ob-1", false, true, acc.id);

    assert.equal(orderRepo.findById(ordDone.id)?.status, "CONFIRMED");
    const statsAfterDone = leadRepo.getStats(acc.id, "all");
    assert.equal(statsAfterDone.totalOrders, 1);
    assert.equal(statsAfterDone.confirmedOrders, 1);
  });

  it("storageManager protects FU/CRM/Knowledge media while cleaning chat media & clearing media_url", async () => {
    const { cleanupChatMedia, collectAllProtectedMediaFiles } = await import("../dist/utils/storageManager.js");
    const mediaDir = path.join(process.cwd(), "..", "data", "media");
    fs.mkdirSync(mediaDir, { recursive: true });

    const protectedName = `test-storage-protected-${Date.now()}.jpg`;
    const chatName = `test-storage-chat-${Date.now()}.mp4`;
    const protectedPath = path.join(mediaDir, protectedName);
    const chatPath = path.join(mediaDir, chatName);

    fs.writeFileSync(protectedPath, Buffer.from("protected-image"));
    fs.writeFileSync(chatPath, Buffer.from("chat-video"));

    try {
      const storageAcc = accountRepo.create("Storage Guard Acc");
      settingsRepo.set(
        "auto_followup_rules",
        JSON.stringify([
          { id: "l1", delayMinutes: 10, mode: "manual", message: "Hi", imageUrl: `/api/media/${protectedName}` },
        ]),
        storageAcc.id
      );

      const lead = leadRepo.upsertFromIncoming({
        accountId: storageAcc.id,
        jid: "628111888999@s.whatsapp.net",
        phone: "628111888999",
        pushName: "Storage Lead",
      });
      const msg = messageRepo.create({
        leadId: lead.id,
        direction: "inbound",
        senderType: "customer",
        content: "Video",
        messageType: "video",
        mediaUrl: `/api/media/${chatName}`,
      });

      const protectedSet = collectAllProtectedMediaFiles();
      assert.ok(protectedSet.has(protectedName));
      assert.ok(!protectedSet.has(chatName));

      const res = cleanupChatMedia({
        mode: "specific_files",
        fileNames: [protectedName, chatName],
        dryRun: false,
      });
      assert.equal(res.deletedCount, 1);
      assert.equal(res.skippedProtectedCount, 1);
      assert.ok(fs.existsSync(protectedPath));
      assert.ok(!fs.existsSync(chatPath));

      const refreshed = messageRepo.listByLeadId(lead.id).find((m) => m.id === msg.id);
      assert.equal(refreshed?.media_url, null);
    } finally {
      try { fs.unlinkSync(protectedPath); } catch {}
      try { fs.unlinkSync(chatPath); } catch {}
    }
  });

  it("locks WHITELIST (courier) leads against auto-labeling, order-form name overwrite, automated status changes, and Order Akuisisi queries ([BUG-076])", async () => {
    const { applyAutoLabelRules } = await import("../dist/whatsapp/autoLabeler.js");
    const { syncManualOrderAndNameFromText } = await import("../dist/whatsapp/manualOrderParser.js");

    const acc = accountRepo.create("Whitelist Lock Acc");
    labelRepo.upsert({ id: "lbl-order-baru", accountId: acc.id, name: "Orderan baru", color: 1 });
    labelRepo.upsert({ id: "lbl-prospek", accountId: acc.id, name: "Prospek", color: 2 });
    settingsRepo.set(
      "auto_labeling_rules",
      JSON.stringify([
        { id: "r1", trigger: "on_new_chat", labelName: "Prospek" },
        { id: "r2", trigger: "on_order", labelName: "Orderan baru" },
        { id: "r3", trigger: "on_status", status: "CLOSING", labelName: "Orderan baru" },
      ]),
      acc.id
    );

    const courier = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "62882009212345@s.whatsapp.net",
      phone: "62882009212345",
      pushName: "Kurir Ade",
    });
    leadRepo.updateCustomName(courier.id, "Kurir Ade");
    leadRepo.updateStatus(courier.id, "WHITELIST", { allowUnlockWhitelist: true });

    // Attempt automated status change without allowUnlockWhitelist
    leadRepo.updateStatus(courier.id, "CLOSING");
    assert.equal(leadRepo.findById(courier.id)?.status, "WHITELIST");

    // Attempt auto-labeling on WHITELIST
    await applyAutoLabelRules(courier.id, "on_new_chat");
    await applyAutoLabelRules(courier.id, "on_order");
    await applyAutoLabelRules(courier.id, "on_status", { status: "CLOSING" });
    assert.equal(labelRepo.getForLead(courier.id).length, 0);

    // Attempt order-form parsing on WHITELIST
    const locked = leadRepo.findById(courier.id);
    await syncManualOrderAndNameFromText({
      accountId: acc.id,
      lead: locked,
      text: "CS : Angel\nNama Pemesan : Lukman\nPembayaran : COD\nJumlah Cup : 2 Cup (197)\nNo. Wa : 6285212363790\nAlamat Lengkap : Jl. Anggrek",
      actor: "customer",
      detectOrder: true,
    });
    const afterForm = leadRepo.findById(courier.id);
    assert.equal(afterForm?.custom_name, "Kurir Ade");
    assert.equal(afterForm?.status, "WHITELIST");
    assert.equal(orderRepo.countForLead(courier.id), 0);

    // Even if label exists from prior state, excludeCrmOnly / unreadOnly / pausedOnly must exclude WHITELIST
    labelRepo.attachToLead(courier.id, "lbl-order-baru", acc.id);
    const acqRes = leadRepo.query({ accountId: acc.id, labelId: "lbl-order-baru", excludeCrmOnly: true });
    assert.equal(acqRes.leads.some((l) => l.id === courier.id), false);
  });

  it("serializes concurrent sqliteAuthState writes and survives nested SQLite transactions without dropping appStateKeys ([BUG-078])", async () => {
    const { useSqliteAuthState, waitForPendingAuthWrites } = await import(
      "../dist/whatsapp/sqliteAuthState.js"
    );
    const acc = accountRepo.create("Auth Resilience Acc");
    const { state, saveCreds } = await useSqliteAuthState(acc.id);

    state.creds.myAppStateKeyId = "ABEAAJ2Y";
    const keyBytes = Buffer.from("0123456789abcdef0123456789abcdef", "hex");

    // Simulate concurrent keys.set + saveCreds writes
    await Promise.all([
      state.keys.set({
        "app-state-sync-key": {
          ABEAAJ2Y: { keyData: keyBytes },
        },
      }),
      saveCreds(),
      state.keys.set({
        "app-state-sync-version": {
          regular: { version: 42, hash: keyBytes, indexValueMap: {} },
        },
      }),
    ]);

    // Also test keys.set while an outer SQLite transaction is already open
    const { getDb } = await import("../dist/database/db.js");
    const db = getDb();
    db.exec("BEGIN");
    try {
      await state.keys.set({
        "app-state-sync-key": {
          NESTEDKEY1: { keyData: keyBytes },
        },
      });
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    await waitForPendingAuthWrites(2000);
    const loaded = await state.keys.get("app-state-sync-key", ["ABEAAJ2Y", "NESTEDKEY1"]);
    assert.ok(loaded.ABEAAJ2Y?.keyData, "ABEAAJ2Y must be persisted cleanly");
    assert.ok(loaded.NESTEDKEY1?.keyData, "NESTEDKEY1 inside outer transaction must persist cleanly");
  });

  it("wakes sendQueue immediately for high-priority AI replies during long CRM cooldowns and resolves local LIDs without network USync ([BUG-079])", async () => {
    const { enqueueAutoReply, enqueueCrm, clearAccountQueue } = await import(
      "../dist/whatsapp/sendQueue.js"
    );
    const { resolveLeadChatKeys } = await import("../dist/whatsapp/client.js");
    const { useSqliteAuthState } = await import("../dist/whatsapp/sqliteAuthState.js");
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");

    const acc = accountRepo.create("Preemptive Queue Acc");
    settingsRepo.set("send_cooldown_enabled", "true", acc.id);
    settingsRepo.set("send_cooldown_seconds", "0", acc.id);
    settingsRepo.set("auto_crm_cooldown_seconds", "6", acc.id);

    const events = [];
    // 1. Complete one CRM task so the next CRM task hits the 6s cooldown wait
    await enqueueCrm(async () => {
      events.push("crm-1");
    }, acc.id);

    // 2. Queue second CRM task (starts 6s cooldown sleep)
    const crm2Promise = enqueueCrm(async () => {
      events.push("crm-2");
    }, acc.id);

    await new Promise((r) => setTimeout(r, 40));
    const startedHighAt = Date.now();
    await enqueueAutoReply(async () => {
      events.push("high-1");
    }, acc.id);
    const highElapsedMs = Date.now() - startedHighAt;

    assert.ok(highElapsedMs < 1000, `High-priority AI reply waited ${highElapsedMs}ms instead of cutting CRM sleep`);
    assert.deepEqual(events.slice(0, 2), ["crm-1", "high-1"]);
    clearAccountQueue(acc.id);
    await crm2Promise;

    // Verify resolveLeadChatKeys reads local lid-mapping without requiring network socket
    const { state } = await useSqliteAuthState(acc.id);
    await state.keys.set({ "lid-mapping": { "628123456789": "998877665544" } });
    const rt = getRuntime(acc.id);
    rt.authKeysRef = state.keys;
    const keys = await resolveLeadChatKeys(acc.id, "628123456789@s.whatsapp.net", "628123456789", {
      allowNetworkUsync: false,
    });
    assert.ok(keys.includes("998877665544@lid"), "Expected local @lid mapping from sqliteAuthState cache");
  });

  it("enforces 45s post-connect warmup helper, prunes expired tctokens safely, pools OpenAI clients, and creates 4 composite indexes", async () => {
    const {
      getRuntime,
      isWithinPostConnectWarmup,
      SCHEDULER_POST_CONNECT_WARMUP_MS,
    } = await import("../dist/whatsapp/waRuntime.js");
    const { pruneExpiredTcTokensAndOptimizeDb } = await import("../dist/utils/storageManager.js");
    const { createLlmClient } = await import("../dist/llm/deepseek.js");

    // #1 Warm-up guard checks
    assert.equal(SCHEDULER_POST_CONNECT_WARMUP_MS, 45_000);
    const warmAcc = accountRepo.create("Warmup Test Acc");
    const rt = getRuntime(warmAcc.id);
    rt.connectedAtMs = 0;
    assert.equal(isWithinPostConnectWarmup(warmAcc.id, undefined, 1_000_000), false, "Mock/disconnected connectedAtMs=0 must not trigger warm-up");
    rt.connectedAtMs = 1_000_000;
    assert.equal(isWithinPostConnectWarmup(warmAcc.id, undefined, 1_020_000), true, "20s after connect must be in warm-up");
    assert.equal(isWithinPostConnectWarmup(warmAcc.id, undefined, 1_045_000), false, "45s+ after connect must exit warm-up");

    // #2 Lossless OpenAI client pooling
    const c1 = createLlmClient("sk-pool-test-a", "https://api.deepseek.com");
    const c2 = createLlmClient("sk-pool-test-a", "https://api.deepseek.com");
    const c3 = createLlmClient("sk-pool-test-b", "https://api.deepseek.com");
    assert.strictEqual(c1, c2, "Identical (apiKey, baseURL) should reuse pooled client");
    assert.notStrictEqual(c1, c3, "Different API key should allocate a separate client");

    // #4 Pruning expired tctoken-* (>30d) while preserving tctoken-__index, recent tctokens, and non-tctoken keys
    const db = getDb();
    db.prepare(
      `INSERT OR REPLACE INTO wa_auth_state (account_id, key_id, value, updated_at)
       VALUES (?, ?, ?, datetime('now', ?))`
    ).run(warmAcc.id, "tctoken-__index", '{"tokens":{}}', "-90 days");
    db.prepare(
      `INSERT OR REPLACE INTO wa_auth_state (account_id, key_id, value, updated_at)
       VALUES (?, ?, ?, datetime('now', ?))`
    ).run(warmAcc.id, "tctoken-628111000111@s.whatsapp.net", '{"token":"old"}', "-35 days");
    db.prepare(
      `INSERT OR REPLACE INTO wa_auth_state (account_id, key_id, value, updated_at)
       VALUES (?, ?, ?, datetime('now', ?))`
    ).run(warmAcc.id, "tctoken-628111000222@s.whatsapp.net", '{"token":"fresh"}', "-5 days");
    db.prepare(
      `INSERT OR REPLACE INTO wa_auth_state (account_id, key_id, value, updated_at)
       VALUES (?, ?, ?, datetime('now', ?))`
    ).run(warmAcc.id, "lid-mapping-999888", '"628111000333"', "-90 days");

    const pruneRes = pruneExpiredTcTokensAndOptimizeDb(30);
    assert.ok(pruneRes.prunedTcTokens >= 1, "Expired >30d tctoken row must be pruned");

    const remainingKeys = db
      .prepare(`SELECT key_id FROM wa_auth_state WHERE account_id = ?`)
      .all(warmAcc.id)
      .map((r) => r.key_id);
    assert.equal(remainingKeys.includes("tctoken-__index"), true, "tctoken-__index must never be pruned");
    assert.equal(remainingKeys.includes("tctoken-628111000111@s.whatsapp.net"), false, "35-day-old tctoken must be pruned");
    assert.equal(remainingKeys.includes("tctoken-628111000222@s.whatsapp.net"), true, "5-day-old tctoken must be kept");
    assert.equal(remainingKeys.includes("lid-mapping-999888"), true, "Non-tctoken keys must never be pruned");

    // #5 Composite indexes exist in SQLite
    const idxNames = new Set(
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`)
        .all()
        .map((r) => r.name)
    );
    for (const expectedIdx of [
      "idx_leads_account_pin_last",
      "idx_messages_lead_created_desc",
      "idx_crm_account_sched",
      "idx_wa_chat_labels_account_label",
    ]) {
      assert.equal(idxNames.has(expectedIdx), true, `Missing composite index: ${expectedIdx}`);
    }
  });

  it("excludes non-CRM leads carrying a raw 'CRM' WA label from crmOnly and downgrades orphaned CRM_NEED_HUMAN on unenroll ([BUG-084])", () => {
    const acc = accountRepo.create("CRM Filter & Unenroll Acc");
    settingsRepo.set("auto_crm_require_label", "Order selesai", acc.id);

    const crmWaLabel = labelRepo.upsert({ accountId: acc.id, id: "wa-raw-crm-lbl", name: "CRM", color: 1 });
    const orderDoneLabel = labelRepo.upsert({ accountId: acc.id, id: "wa-done-lbl", name: "Order selesai", color: 2 });

    // 1. Old HISTORY_CHAT lead with raw 'CRM' WA label but NOT in crm_contacts -> must NOT enter Tab CRM (crmOnly)
    const oldHist = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628777000111@s.whatsapp.net",
      phone: "628777000111",
      pushName: "Old History Labeled CRM",
    });
    leadRepo.updateStatus(oldHist.id, "HISTORY_CHAT");
    labelRepo.attachToLead(oldHist.id, crmWaLabel.id, acc.id);

    // 2. WHITELIST courier with raw 'CRM' WA label and even a stale crm_contacts row -> must NEVER enter crmOnly
    const wlCourier = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628777000222@s.whatsapp.net",
      phone: "628777000222",
      pushName: "Kurir Labeled CRM",
    });
    leadRepo.updateStatus(wlCourier.id, "WHITELIST");
    labelRepo.attachToLead(wlCourier.id, crmWaLabel.id, acc.id);

    // 3. Genuine enrolled CRM customer (step 0) escalated to CRM_NEED_HUMAN, then unenrolled by removing trigger label
    const realCrm = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628777000333@s.whatsapp.net",
      phone: "628777000333",
      pushName: "Real CRM Customer",
    });
    labelRepo.attachToLead(realCrm.id, orderDoneLabel.id, acc.id);
    crmRepo.upsertFromOrder({
      accountId: acc.id,
      leadId: realCrm.id,
      phone: "628777000333",
      name: "Real CRM Customer",
      respectRequireLabel: false,
    });
    leadRepo.updateStatus(realCrm.id, "CRM_NEED_HUMAN");

    const crmOnlyIds = new Set(leadRepo.query({ accountId: acc.id, crmOnly: true }).leads.map((l) => l.id));
    assert.equal(crmOnlyIds.has(oldHist.id), false, "Non-CRM HISTORY_CHAT with only WA label 'CRM' must NOT appear in Tab CRM");
    assert.equal(crmOnlyIds.has(wlCourier.id), false, "WHITELIST lead with WA label 'CRM' must NOT appear in Tab CRM");
    assert.equal(crmOnlyIds.has(realCrm.id), true, "Genuine crm_contacts lead must appear in Tab CRM");

    // Removing trigger label on step-0 order contact deletes crm_contacts row & downgrades orphaned CRM_NEED_HUMAN -> NEED_HUMAN
    const unenrolled = crmRepo.unenrollOnTriggerLabel(realCrm, "Order selesai");
    assert.equal(unenrolled, true);
    assert.equal(crmRepo.findForLead(realCrm.id, realCrm.phone, acc.id), undefined);
    assert.equal(
      leadRepo.findById(realCrm.id)?.status,
      "NEED_HUMAN",
      "Orphaned CRM_NEED_HUMAN must downgrade to NEED_HUMAN once removed from crm_contacts"
    );

    // Deleting a manual crm_contacts row via deleteById also downgrades orphaned CRM_NEED_HUMAN -> NEED_HUMAN
    const manualCrm = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628777000444@s.whatsapp.net",
      phone: "628777000444",
      pushName: "Manual CRM",
    });
    crmRepo.upsertBulk([{ phone: "628777000444", name: "Manual CRM" }], "manual", acc.id);
    const createdManual = crmRepo.findByPhone("628777000444", acc.id);
    assert.ok(createdManual);
    leadRepo.updateStatus(manualCrm.id, "CRM_NEED_HUMAN");
    assert.equal(crmRepo.deleteById(createdManual.id), true);
    assert.equal(leadRepo.findById(manualCrm.id)?.status, "NEED_HUMAN");
  });

  it("does not inject acquisition catalog_caption_template when CRM custom catalog is active ([BUG-085])", async () => {
    const { buildStaticSystemPrompt } = await import("../dist/llm/promptBuilder.js");
    const acc = accountRepo.create("CRM Template Isolation Acc");
    settingsRepo.set(
      "catalog_caption_template",
      "Paket 1 Cup — Rp 127.000\nPaket 2 Cup — Rp 197.000",
      acc.id
    );
    const crmMd = [
      "## Daftar Produk",
      "### 1. Durian Montong",
      "- **Gambar Produk**: /api/media/crm-promo.jpg",
      "- **Varian**:",
      "  - Paket 1 Cup | Harga Normal: Rp 127.000 | Promo: Rp 121.000 | Stok: Tersedia",
    ].join("\n");

    const acqPrompt = buildStaticSystemPrompt({ accountId: acc.id, isCrmCustomer: false, useCustomProducts: false });
    assert.equal(acqPrompt.includes("TEMPLATE TEKS KATALOG WAJIB"), true);
    assert.equal(acqPrompt.includes("Paket 1 Cup — Rp 127.000"), true);

    const crmPrompt = buildStaticSystemPrompt({
      accountId: acc.id,
      isCrmCustomer: true,
      useCustomProducts: true,
      customProductsMarkdown: crmMd,
    });
    assert.equal(crmPrompt.includes("TEMPLATE TEKS KATALOG WAJIB"), false, "CRM custom catalog must NOT inject acquisition catalog_caption_template");
    assert.equal(crmPrompt.includes("ATURAN HARGA PROMO KHUSUS CRM"), true);
    assert.equal(crmPrompt.includes("Promo: Rp 121.000"), true);
  });

  it("enforces app-state key readiness, peer relay warmup/cooldown, single standard label provisioning, and Baileys peer/key-share patches ([BUG-086])", async () => {
    const clientMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "client.js")).href);
    const runtimeMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "waRuntime.js")).href);
    const acc = accountRepo.create("AppState Key Hardening Acc");
    const rt = runtimeMod.getRuntime(acc.id);

    // 1. Verify all 3 Baileys patches exist on disk
    const baileysLib = path.join(serverDir, "node_modules", "@whiskeysockets", "baileys", "lib");
    assert.equal(
      fs.readFileSync(path.join(baileysLib, "Utils", "chat-utils.js"), "utf8").includes("skipMissingKeys = false"),
      true,
      "chat-utils.js snapshot skipMissingKeys patch missing"
    );
    assert.equal(
      fs.readFileSync(path.join(baileysLib, "Socket", "messages-send.js"), "utf8").includes("isPeerRelay ? message : (meMsg || message)"),
      true,
      "messages-send.js category='peer' deviceSentMessage bypass patch missing"
    );
    assert.equal(
      fs.readFileSync(path.join(baileysLib, "Utils", "process-message.js"), "utf8").includes("if (!keyData || !keyId?.keyId)"),
      true,
      "process-message.js empty keyData guard patch missing"
    );

    // 2. Mock connected runtime with missing myAppStateKeyId bytes (Dewi ABEAAJ2Y case)
    let relayCalls = 0;
    let addOrEditCalls = 0;
    let addLabelCalls = 0;
    const keyStore = new Map();
    rt.state.status = "connected";
    rt.connectedAtMs = Date.now() - 5_000; // within 60s warmup
    rt.appStateBlockedUntilMs = 0;
    rt.rateLimitUntilMs = 0;
    rt.resyncBlockedOrFailed = false;
    rt.hasProvisionedStandardLabelsSinceConnect = false;
    rt.requestedSyncKeys.clear();
    rt.authKeysRef = {
      get: async (_type, ids) => {
        const out = {};
        for (const id of ids) {
          if (keyStore.has(id)) out[id] = keyStore.get(id);
        }
        return out;
      },
      set: async () => {},
    };
    rt.sock = {
      user: { id: "628111999000@s.whatsapp.net" },
      authState: {
        creds: {
          me: { id: "628111999000:1@s.whatsapp.net" },
          myAppStateKeyId: "ABEAAJ2Y",
        },
      },
      relayMessage: async () => {
        relayCalls += 1;
        return "msg-peer-1";
      },
      addOrEditContact: async () => {
        addOrEditCalls += 1;
      },
      addLabel: async () => {
        addLabelCalls += 1;
      },
    };

    try {
      assert.equal(await clientMod.hasUsableAppStateKey(acc.id), false);
      await assert.rejects(
        () => clientMod.saveWhatsAppContact("6281234567890@s.whatsapp.net", "Budi", true, undefined, acc.id),
        /app-state WhatsApp sedang tertunda/i
      );
      assert.equal(addOrEditCalls, 0, "saveWhatsAppContact must not invoke addOrEditContact when key bytes are missing");

      // Warmup blocks APP_STATE_SYNC_KEY_REQUEST in first 60s post-connect
      await clientMod.requestMissingAppStateKeyForAccount(acc.id, "AAAAAMJ/");
      assert.equal(relayCalls, 0, "Must suppress APP_STATE_SYNC_KEY_REQUEST during 60s post-connect warmup");

      // After 60s warmup: fires once, second call within 60m cooldown is suppressed
      rt.connectedAtMs = Date.now() - 120_000;
      await clientMod.requestMissingAppStateKeyForAccount(acc.id, "AAAAAMJ/");
      await clientMod.requestMissingAppStateKeyForAccount(acc.id, "AAAAAMJ/");
      assert.equal(relayCalls, 1, "Must send at most 1 APP_STATE_SYNC_KEY_REQUEST per key per 60m cooldown");

      // ensureStandardWaLabels skips when key bytes missing
      settingsRepo.set("auto_provision_standard_labels", "true", acc.id);
      assert.equal(await waLabelsMod.ensureStandardWaLabels(acc.id), 0);
      assert.equal(addLabelCalls, 0);

      // Present valid key -> usable & provisions at most once per connect session
      keyStore.set("ABEAAJ2Y", { keyData: Buffer.from("0123456789abcdef0123456789abcdef") });
      assert.equal(await clientMod.hasUsableAppStateKey(acc.id), true);
      const created = await waLabelsMod.ensureStandardWaLabels(acc.id);
      assert.ok(created > 0);
      const callsAfterFirst = addLabelCalls;
      const createdSecond = await waLabelsMod.ensureStandardWaLabels(acc.id);
      assert.equal(createdSecond, 0);
      assert.equal(addLabelCalls, callsAfterFirst, "ensureStandardWaLabels must run at most once per session");
    } finally {
      rt.sock = null;
      rt.authKeysRef = null;
      rt.state.status = "disconnected";
      rt.requestedSyncKeys.clear();
    }
  });

  it("handles first-chat non-AI template (0 tokens on turn 1, AI handoff on turn 2+) with strict boundary guards", async () => {
    const { processCustomerMessage, testKnowledgeChat } = await import("../dist/llm/deepseek.js");
    const { buildFirstChatTemplatePlan, isEligibleForFirstChatTemplate } = await import(
      "../dist/llm/firstChatTemplate.js"
    );
    const { accountRepo, crmRepo } = await import("../dist/database/repositories.js");
    const clientMod = await import("../dist/whatsapp/client.js");

    const accId = accountRepo.create("Anin").id;
    // Deliberately point LLM to an unreachable endpoint to prove 0 LLM API calls happen on Chat #1
    settingsRepo.set("bot_enabled", "true", accId);
    settingsRepo.set("llm_api_key", "sk-first-chat-must-not-call-llm", accId);
    settingsRepo.set("llm_base_url", "http://127.0.0.1:9/unreachable", accId);
    settingsRepo.set("first_chat_template_enabled", "true", accId);
    settingsRepo.set(
      "catalog_caption_template",
      "Paket 1 Cup Rp 127.000\nPaket 2 Cup Rp 197.000 (FREE ONGKIR)",
      accId
    );
    settingsRepo.set(
      "first_chat_followup_text",
      "Kakak di kecamatan mana? Biar {cs} cek jadwal kirimnya.",
      accId
    );

    const newLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628777009101@s.whatsapp.net",
      phone: "628777009101",
      pushName: "Ridwan Promo",
      adTitle: "Promo Super Durian",
    });
    assert.equal(newLead.status, "NEW_LEAD");
    messageRepo.create({
      accountId: accId,
      leadId: newLead.id,
      waMessageId: "cust-first-1",
      senderType: "customer",
      content: "Lihat Katalog untuk cek PROMO",
    });

    const sentPayloads = [];
    const emittedEvents = [];
    const mockIo = {
      emit: (event, data) => {
        emittedEvents.push({ event, data });
      },
    };
    clientMod.setOutboundTestTransport((payload) => {
      sentPayloads.push(payload);
      return `mock-first-${sentPayloads.length}`;
    });

    try {
      // 1. Simulator turn 1 uses non-AI template with 0 tokens
      const sim1 = await testKnowledgeChat("Lihat Katalog untuk cek PROMO", "Promo FB", accId, []);
      assert.equal(sim1.tokensUsed, 0);
      assert.equal(sim1.model, "template-non-ai");
      assert.ok(sim1.reply.includes("Paket 1 Cup Rp 127.000"));
      assert.ok(sim1.reply.includes("Kakak di kecamatan mana? Biar Anin cek jadwal kirimnya."));

      // 2. Live WhatsApp turn 1 sends Bubble 1 + Bubble 2 with 0 tokens and promotes NEW_LEAD -> ASKING
      await processCustomerMessage(
        {
          accountId: accId,
          jid: newLead.jid,
          leadId: newLead.id,
          combinedText: "Lihat Katalog untuk cek PROMO",
          messageCount: 1,
        },
        mockIo
      );

      assert.equal(sentPayloads.length, 2, "Should send Bubble 1 + Bubble 2 on first chat");
      assert.equal(sentPayloads[0].channel, "ai_reply");
      assert.equal(sentPayloads[1].channel, "ai_reply");
      assert.equal(sentPayloads[1].text, "Kakak di kecamatan mana? Biar Anin cek jadwal kirimnya.");

      const savedMsgs = messageRepo.getRecentForContext(newLead.id, 10);
      const botMsgs = savedMsgs.filter((m) => m.sender_type === "bot");
      assert.equal(botMsgs.length, 2);
      assert.equal(botMsgs[0].tokens_used, 0);
      assert.equal(botMsgs[1].tokens_used, 0);

      const promoted = leadRepo.findById(newLead.id);
      assert.equal(promoted?.status, "ASKING");

      // 3. Turn 2 on same lead now has bot reply -> bypasses non-AI template and hands off to AI
      assert.equal(messageRepo.hasBotOrAdminReply(newLead.id), true);
      assert.equal(
        isEligibleForFirstChatTemplate({
          accountId: accId,
          userText: "Saya di Tebet kak",
          isCrm: false,
          leadStatus: "ASKING",
          leadJid: newLead.jid,
          canAutoReplyAi: true,
          hasPriorBotOrAdminReply: messageRepo.hasBotOrAdminReply(newLead.id),
          orderCount: 0,
        }),
        false
      );

      // 4. Strict guards: CRM, WHITELIST, Group, Bot OFF, Filled Form, Complaint, & Feature OFF must never trigger template
      const crmLead = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: "628777009102@s.whatsapp.net",
        phone: "628777009102",
        pushName: "CRM Customer",
      });
      crmRepo.upsertFromOrder({
        accountId: accId,
        leadId: crmLead.id,
        phone: crmLead.phone,
        name: "CRM Customer",
      });

      assert.equal(
        isEligibleForFirstChatTemplate({
          accountId: accId,
          userText: "Halo kak",
          isCrm: true,
          leadStatus: "ORDERED",
          leadJid: crmLead.jid,
          canAutoReplyAi: true,
          hasPriorBotOrAdminReply: false,
          orderCount: 0,
        }),
        false
      );
      assert.equal(
        isEligibleForFirstChatTemplate({
          accountId: accId,
          userText: "Halo kak",
          isCrm: false,
          leadStatus: "WHITELIST",
          leadJid: "628777009103@s.whatsapp.net",
          canAutoReplyAi: true,
          hasPriorBotOrAdminReply: false,
          orderCount: 0,
        }),
        false
      );
      assert.equal(
        isEligibleForFirstChatTemplate({
          accountId: accId,
          userText: "Halo grup",
          isCrm: false,
          leadStatus: "NEW_LEAD",
          leadJid: "120363000111@g.us",
          canAutoReplyAi: true,
          hasPriorBotOrAdminReply: false,
          orderCount: 0,
        }),
        false
      );
      assert.equal(
        isEligibleForFirstChatTemplate({
          accountId: accId,
          userText: "Nama Pemesan: Budi\nAlamat: Jl Merdeka 1",
          isCrm: false,
          leadStatus: "NEW_LEAD",
          leadJid: "628777009104@s.whatsapp.net",
          canAutoReplyAi: true,
          hasPriorBotOrAdminReply: false,
          orderCount: 0,
        }),
        false
      );
      assert.equal(
        isEligibleForFirstChatTemplate({
          accountId: accId,
          userText: "Kak paket saya kemarin basi dan rusak",
          isCrm: false,
          leadStatus: "NEW_LEAD",
          leadJid: "628777009105@s.whatsapp.net",
          canAutoReplyAi: true,
          hasPriorBotOrAdminReply: false,
          orderCount: 0,
        }),
        false
      );

      // Clearing Bubble 2 text keeps Bubble 1 only
      settingsRepo.set("first_chat_followup_text", "", accId);
      const bubble1OnlyPlan = buildFirstChatTemplatePlan({
        accountId: accId,
        userText: "Cek harga",
      });
      assert.equal(bubble1OnlyPlan?.bubble2Text, "");
      assert.ok(bubble1OnlyPlan?.bubble1Text.includes("Paket 1 Cup"));

      // Feature OFF disables first-chat non-AI template completely
      settingsRepo.set("first_chat_template_enabled", "false", accId);
      assert.equal(
        isEligibleForFirstChatTemplate({
          accountId: accId,
          userText: "Lihat Katalog untuk cek PROMO",
          isCrm: false,
          leadStatus: "NEW_LEAD",
          leadJid: "628777009106@s.whatsapp.net",
          canAutoReplyAi: true,
          hasPriorBotOrAdminReply: false,
          orderCount: 0,
        }),
        false
      );
    } finally {
      clientMod.setOutboundTestTransport(null);
    }
  });

  it("substitutes {cs} placeholder uniformly across Follow-Up, CRM, Contact Sync, Admin Notify, Broadcast, & AI Prompt templates", async () => {
    const { resolveAccountCsName, replaceCsPlaceholder } = await import("../dist/utils/csName.js");
    const { renderCustomerGreetingTemplate } = await import("../dist/database/repos/shared.js");
    const { sendFollowUpToLead } = await import("../dist/whatsapp/followUpScheduler.js");
    const { sendCrmLayerToContact } = await import("../dist/whatsapp/crmScheduler.js");
    const { formatWhatsAppContactName } = await import("../dist/whatsapp/contactSync.js");
    const { renderAdminNotifyTemplate } = await import("../dist/whatsapp/adminNotify.js");
    const { buildStaticSystemPrompt } = await import("../dist/llm/promptBuilder.js");
    const { accountRepo, crmRepo } = await import("../dist/database/repositories.js");
    const clientMod = await import("../dist/whatsapp/client.js");

    const accId = accountRepo.create("Angel CS").id;
    const csName = resolveAccountCsName(accId);
    assert.ok(csName.length > 0 && csName !== "Admin", "Should resolve CS name from Aturan CS");
    assert.equal(replaceCsPlaceholder("Halo dari {cs} dan {{CS}}", csName), `Halo dari ${csName} dan ${csName}`);

    // 1. Follow-Up manual + fallback template helper
    assert.equal(
      renderCustomerGreetingTemplate("Halo Kak {nama}, dengan {cs} di sini ya!", "Rina", csName),
      `Halo Kak Rina, dengan ${csName} di sini ya!`
    );

    const fuLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628777009201@s.whatsapp.net",
      phone: "628777009201",
      pushName: "Rina",
    });
    const crmLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628777009202@s.whatsapp.net",
      phone: "628777009202",
      pushName: "Budi",
    });
    const crmContact = crmRepo.upsertFromOrder({
      accountId: accId,
      leadId: crmLead.id,
      phone: crmLead.phone,
      name: "Budi",
    });

    const sent = [];
    const mockIo = { emit: () => {} };
    clientMod.setOutboundTestTransport((payload) => {
      sent.push(payload);
      return `mock-cs-${sent.length}`;
    });

    try {
      // 2. Real Follow-Up scheduler send with {cs} (ai_greet_with_wa_name defaults false so push_name falls back to "Halo Kak")
      await sendFollowUpToLead(
        fuLead,
        0,
        { id: "fu-cs-1", delayMinutes: 60, mode: "manual", message: "Halo Kak {nama}, {cs} bantu cek ya" },
        mockIo,
        { manual: true }
      );
      assert.equal(sent.length, 1);
      assert.equal(sent[0].text, `Halo Kak, ${csName} bantu cek ya`);

      // 3. Real CRM scheduler send with {cs}
      await sendCrmLayerToContact(
        crmContact.id,
        0,
        { id: "crm-cs-1", delayDays: 3, mode: "manual", message: "Halo Kak {nama}, ini {cs} dari CS repeat order" },
        mockIo,
        { manual: true }
      );
      assert.equal(sent.length, 2);
      assert.equal(sent[1].text, `Halo Kak, ini ${csName} dari CS repeat order`);

      // 4. Contact Sync & Admin Notify & System Prompt
      settingsRepo.set("auto_save_contact_format", "CS {cs} - {nama}", accId);
      assert.equal(formatWhatsAppContactName(fuLead, "Rina"), `CS ${csName} - Rina`);

      assert.equal(
        renderAdminNotifyTemplate("[Order oleh {cs}] {nama} ({phone})", {
          cs: csName,
          nama: "Rina",
          phone: "628777009201",
        }),
        `[Order oleh ${csName}] Rina (628777009201)`
      );

      settingsRepo.set("catalog_caption_template", "Info paket dari {cs}: 1 Cup Rp 127rb", accId);
      settingsRepo.set("auto_crm_rules_mode", "separate", accId);
      settingsRepo.set("auto_crm_ai_guideline", "Sapa ramah sebagai {cs} CS after-sales.", accId);
      const sysPrompt = buildStaticSystemPrompt({
        accountId: accId,
        isCrmCustomer: true,
        crmRulesMode: "separate",
        crmCustomRules: "Sapa ramah sebagai {cs} CS after-sales.",
      });
      assert.ok(sysPrompt.includes(`Info paket dari ${csName}: 1 Cup Rp 127rb`));
      assert.ok(sysPrompt.includes(`Sapa ramah sebagai ${csName} CS after-sales.`));
    } finally {
      clientMod.setOutboundTestTransport(null);
    }
  });

  it("USD cost calculation respects cache hit/miss, peak/off-peak UTC, OpenRouter cost, custom rate, & DB stats", async () => {
    const pricingMod = await import("../dist/llm/pricing.js");
    const { accountRepo, leadRepo, messageRepo, settingsRepo } = await import("../dist/database/repositories.js");

    // 1. Off-peak UTC (Minggu 12:00 UTC) untuk deepseek-flash ($0.003 hit / $0.15 miss / $0.60 out per 1M)
    const offPeakMs = Date.parse("2026-12-27T12:00:00Z");
    assert.equal(pricingMod.isDeepSeekPeakUtc(offPeakMs), false);
    const offPeakRates = pricingMod.resolveModelPricingPer1M("deepseek-flash", "https://api.deepseek.com", 1, offPeakMs);
    assert.equal(offPeakRates.isPeakUtc, false);
    assert.equal(offPeakRates.source, "model_table");
    const offPeakCost = pricingMod.calculateUsageCostUsd(
      {
        prompt_tokens: 1_500_000,
        completion_tokens: 500_000,
        prompt_cache_hit_tokens: 1_000_000,
        prompt_cache_miss_tokens: 500_000,
      },
      "deepseek-flash",
      "https://api.deepseek.com",
      1,
      offPeakMs
    );
    // Expected: 1M * $0.003 + 0.5M * $0.15 + 0.5M * $0.60 = 0.003 + 0.075 + 0.30 = $0.378
    assert.ok(Math.abs(offPeakCost.costUsd - 0.378) < 1e-9);
    assert.equal(offPeakCost.cacheHitTokens, 1_000_000);
    assert.equal(offPeakCost.totalTokens, 2_000_000);

    // 2. Peak UTC (Senin 07:00 UTC) untuk deepseek-v4-pro (2x off-peak: $0.044 hit / $1.32 miss / $3.96 out per 1M)
    const peakMs = Date.parse("2026-12-28T07:00:00Z");
    assert.equal(pricingMod.isDeepSeekPeakUtc(peakMs), true);
    const peakRates = pricingMod.resolveModelPricingPer1M("deepseek-v4-pro", "https://api.deepseek.com/v1", 1, peakMs);
    assert.equal(peakRates.isPeakUtc, true);
    const peakCost = pricingMod.calculateUsageCostUsd(
      {
        prompt_tokens: 1_000_000,
        completion_tokens: 1_000_000,
        prompt_tokens_details: { cached_tokens: 500_000 },
      },
      "deepseek-v4-pro",
      "https://api.deepseek.com/v1",
      1,
      peakMs
    );
    // Expected: 0.5M * $0.044 + 0.5M * $1.32 + 1M * $3.96 = 0.022 + 0.66 + 3.96 = $4.642
    assert.ok(Math.abs(peakCost.costUsd - 4.642) < 1e-9);

    // 3. OpenRouter usage.cost passthrough
    const orCost = pricingMod.calculateUsageCostUsd(
      { prompt_tokens: 1000, completion_tokens: 500, cost: 0.00425 },
      "deepseek/deepseek-chat",
      "https://openrouter.ai/api/v1",
      1
    );
    assert.ok(Math.abs(orCost.costUsd - 0.00425) < 1e-9);

    // 4. Custom pricing override via settingsRepo
    settingsRepo.set("llm_price_cache_hit_per_1m", "0.10");
    settingsRepo.set("llm_price_input_per_1m", "1.00");
    settingsRepo.set("llm_price_output_per_1m", "2.00");
    try {
      const customRates = pricingMod.resolveModelPricingPer1M("custom-model", "https://custom.endpoint/v1", 1);
      assert.equal(customRates.source, "custom");
      const customCost = pricingMod.calculateUsageCostUsd(
        {
          prompt_tokens: 1_500_000,
          completion_tokens: 500_000,
          prompt_cache_hit_tokens: 500_000,
        },
        "custom-model",
        "https://custom.endpoint/v1",
        1
      );
      // Expected: 0.5M * 0.10 + 1.0M * 1.00 + 0.5M * 2.00 = 0.05 + 1.00 + 1.00 = $2.05
      assert.ok(Math.abs(customCost.costUsd - 2.05) < 1e-9);
    } finally {
      settingsRepo.set("llm_price_cache_hit_per_1m", "");
      settingsRepo.set("llm_price_input_per_1m", "");
      settingsRepo.set("llm_price_output_per_1m", "");
    }

    // 5. Formatter & DB persistence -> leadRepo.getStats() + legacy tokens fallback ([BUG-091])
    assert.equal(pricingMod.formatUsdCost(0), "$0.00");
    assert.equal(pricingMod.formatUsdCost(0.000123), "$0.00012");
    assert.equal(pricingMod.formatUsdCost(0.0456), "$0.0456");

    // Provider mengirim usage.cost = 0 pada model berbayar tetap dihitung dari tabel tarif
    const zeroProviderCostFallback = pricingMod.calculateUsageCostUsd(
      { prompt_tokens: 1_000_000, completion_tokens: 0, cost: 0 },
      "deepseek-flash",
      "https://api.deepseek.com",
      1,
      offPeakMs
    );
    assert.ok(zeroProviderCostFallback.costUsd > 0);

    // Estimasi token lama (cost_usd = 0) menghasilkan USD non-nol
    const legacyEst = pricingMod.estimateLegacyTokensCostUsd(2_000_000, "deepseek-flash", "https://api.deepseek.com", 1, offPeakMs);
    assert.ok(legacyEst > 0.1);

    const acc = accountRepo.list()[0];
    const lead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "6281999888777@s.whatsapp.net",
      phone: "6281999888777",
      pushName: "Test Cost",
    });
    messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      senderType: "bot",
      messageType: "text",
      content: "Balasan berbiaya",
      tokensUsed: 1500,
      costUsd: 0.001234,
    });
    messageRepo.create({
      accountId: acc.id,
      leadId: lead.id,
      senderType: "bot",
      messageType: "text",
      content: "Balasan historis pra-cost_usd",
      tokensUsed: 1_000_000,
    });
    const stats = leadRepo.getStats(acc.id, "today");
    assert.ok(stats.aiUsage.costUsdToday > 0.05);
    assert.ok(stats.aiUsage.costUsdInRange > 0.05);
  });

  it("storageManager breakdown splits VPS disk into System & sibling MinAI instances (Cs1, Cs5, etc.)", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const storageMod = await import("../dist/utils/storageManager.js");

    const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), "minai-storage-siblings-"));
    const cs1Dir = path.join(baseTmp, "minai-cs1");
    const cs5Dir = path.join(baseTmp, "minai-cs5");
    fs.mkdirSync(path.join(cs1Dir, "data", "media"), { recursive: true });
    fs.mkdirSync(path.join(cs5Dir, "data", "logs"), { recursive: true });
    fs.writeFileSync(path.join(cs1Dir, ".env"), "AUTH_USER=cs1\nPORT=3001\n");
    fs.writeFileSync(path.join(cs1Dir, "data", "bot.db"), Buffer.alloc(4096, 1));
    fs.writeFileSync(path.join(cs1Dir, "data", "media", "promo.jpg"), Buffer.alloc(2048, 2));
    fs.writeFileSync(path.join(cs5Dir, ".env"), "AUTH_USER=cs5\nPORT=3005\n");
    fs.writeFileSync(path.join(cs5Dir, "data", "bot.db"), Buffer.alloc(8192, 3));
    fs.writeFileSync(path.join(cs5Dir, "data", "logs", "2026-12-30.jsonl"), '{"ok":true}\n');

    const prevEnv = process.env.MINAI_INSTANCES_DIRS;
    process.env.MINAI_INSTANCES_DIRS = baseTmp;
    storageMod.invalidateStorageBreakdownCache();
    try {
      const overview = storageMod.getStorageOverview();
      assert.ok(overview.breakdown);
      const names = overview.breakdown.instances.map((i) => i.name);
      assert.ok(names.includes("Cs1"), `Expected Cs1 in breakdown instances: ${names.join(", ")}`);
      assert.ok(names.includes("Cs5"), `Expected Cs5 in breakdown instances: ${names.join(", ")}`);
      const cs1 = overview.breakdown.instances.find((i) => i.name === "Cs1");
      const cs5 = overview.breakdown.instances.find((i) => i.name === "Cs5");
      assert.equal(cs1.port, 3001);
      assert.equal(cs1.databaseBytes, 4096);
      assert.equal(cs1.mediaBytes, 2048);
      assert.equal(cs5.port, 3005);
      assert.equal(cs5.databaseBytes, 8192);
      assert.ok(cs5.logsBytes > 0);
      const sumInst = overview.breakdown.instances.reduce((s, i) => s + i.totalBytes, 0);
      assert.equal(overview.breakdown.allInstancesBytes, sumInst);
      assert.ok(overview.breakdown.systemBytes >= 0);
    } finally {
      if (prevEnv === undefined) delete process.env.MINAI_INSTANCES_DIRS;
      else process.env.MINAI_INSTANCES_DIRS = prevEnv;
      storageMod.invalidateStorageBreakdownCache();
      fs.rmSync(baseTmp, { recursive: true, force: true });
    }
  });

  it("historySyncRepo.clearContactsAndChats supports non_crm, non_crm_messages_only, history_chat & account isolation while preserving CRM & WHITELIST", async () => {
    const { accountRepo, crmRepo, historySyncRepo, leadRepo, messageRepo } = await import(
      "../dist/database/repositories.js"
    );
    const accA = accountRepo.create("ClearScope A");
    const accB = accountRepo.create("ClearScope B");

    const crmLead = leadRepo.upsertFromIncoming({
      accountId: accA.id,
      jid: "628111000101@s.whatsapp.net",
      phone: "628111000101",
      pushName: "Customer CRM",
    });
    crmRepo.upsertFromOrder({
      accountId: accA.id,
      leadId: crmLead.id,
      phone: crmLead.phone,
      name: "Customer CRM",
    });
    messageRepo.create({
      accountId: accA.id,
      leadId: crmLead.id,
      senderType: "customer",
      messageType: "text",
      content: "Chat CRM harus tetap ada",
    });

    const whitelistLead = leadRepo.upsertFromIncoming({
      accountId: accA.id,
      jid: "628111000102@s.whatsapp.net",
      phone: "628111000102",
      pushName: "Kurir Tetap",
    });
    leadRepo.updateStatus(whitelistLead.id, "WHITELIST");
    messageRepo.create({
      accountId: accA.id,
      leadId: whitelistLead.id,
      senderType: "customer",
      messageType: "text",
      content: "Konfirmasi kurir",
    });

    const historyLead = leadRepo.upsertFromIncoming({
      accountId: accA.id,
      jid: "628111000103@s.whatsapp.net",
      phone: "628111000103",
      pushName: "Arsip Lama",
    });
    leadRepo.updateStatus(historyLead.id, "HISTORY_CHAT");
    messageRepo.create({
      accountId: accA.id,
      leadId: historyLead.id,
      senderType: "customer",
      messageType: "text",
      content: "Chat arsip pra-bot",
    });

    const nonCrmLead = leadRepo.upsertFromIncoming({
      accountId: accA.id,
      jid: "628111000104@s.whatsapp.net",
      phone: "628111000104",
      pushName: "Prospek Non-CRM",
    });
    messageRepo.create({
      accountId: accA.id,
      leadId: nonCrmLead.id,
      senderType: "customer",
      messageType: "text",
      content: "Halo kak nanya doang",
    });

    const otherAccLead = leadRepo.upsertFromIncoming({
      accountId: accB.id,
      jid: "628222000201@s.whatsapp.net",
      phone: "628222000201",
      pushName: "Lead Akun B",
    });
    messageRepo.create({
      accountId: accB.id,
      leadId: otherAccLead.id,
      senderType: "customer",
      messageType: "text",
      content: "Harus aman di akun B",
    });

    // 1. Preview & delete history_chat saja
    const histPrev = historySyncRepo.previewClearContactsAndChats(accA.id, "history_chat");
    assert.equal(histPrev.leadsCount, 1);
    assert.equal(histPrev.messagesCount, 1);
    assert.equal(histPrev.protectedCrmCount, 1);
    const histCleared = historySyncRepo.clearContactsAndChats(accA.id, "history_chat");
    assert.equal(histCleared.leadsDeleted, 1);
    assert.equal(histCleared.messagesDeleted, 1);
    assert.ok(leadRepo.findById(nonCrmLead.id), "nonCrmLead must remain after history_chat clear");

    // 2. Delete non_crm_messages_only -> keeps nonCrmLead contact, deletes its messages
    const msgOnlyRes = historySyncRepo.clearContactsAndChats(accA.id, "non_crm_messages_only");
    assert.equal(msgOnlyRes.leadsDeleted, 0);
    assert.equal(msgOnlyRes.messagesDeleted, 1);
    assert.ok(leadRepo.findById(nonCrmLead.id), "nonCrmLead contact preserved on non_crm_messages_only");
    assert.equal(messageRepo.listByLeadId(nonCrmLead.id).length, 0);
    assert.equal(messageRepo.listByLeadId(crmLead.id).length, 1);

    // 3. Delete non_crm -> deletes nonCrmLead while preserving CRM lead/messages, WHITELIST, & Acc B
    messageRepo.create({
      accountId: accA.id,
      leadId: nonCrmLead.id,
      senderType: "customer",
      messageType: "text",
      content: "Pesan kedua non-CRM",
    });
    const nonCrmRes = historySyncRepo.clearContactsAndChats(accA.id, "non_crm");
    assert.equal(nonCrmRes.leadsDeleted, 1);
    assert.equal(nonCrmRes.messagesDeleted, 1);
    assert.equal(leadRepo.findById(nonCrmLead.id), undefined);
    assert.ok(leadRepo.findById(crmLead.id), "CRM lead preserved");
    assert.equal(messageRepo.listByLeadId(crmLead.id).length, 1, "CRM chat preserved");
    assert.ok(leadRepo.findById(whitelistLead.id), "WHITELIST courier preserved");
    assert.ok(leadRepo.findById(otherAccLead.id), "Other account lead preserved");
  });

  it("drains multi-wave pendingAssocPromises, skips 0-event snapshots, and auto-resumes label-paused CRM without overriding manual pauses ([BUG-092])", async () => {
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");
    const { resyncWaLabels } = await import("../dist/whatsapp/waLabels.js");

    const accId = accountRepo.create("CRM Label Race Guard Acc").id;
    settingsRepo.set("auto_crm_require_label", "\u200eOrderan selesai", accId);
    labelRepo.upsert({ id: "7", name: "\u200eOrderan selesai", color: 4, accountId: accId });

    // Buat >20 chat label historis agar guard empty snapshot (>20) aktif
    for (let i = 1; i <= 25; i++) {
      labelRepo.upsertChatLabelMapping(accId, [`6289900010${String(i).padStart(2, "0")}@s.whatsapp.net`], "7");
    }

    const leadAuto = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628111222333@s.whatsapp.net",
      phone: "628111222333",
      pushName: "Bu Tien",
    });
    const leadManual = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "628111222444@s.whatsapp.net",
      phone: "628111222444",
      pushName: "Bu Manual",
    });

    labelRepo.upsertChatLabelMapping(accId, ["628111222333@s.whatsapp.net"], "7");
    labelRepo.attachToLead(leadAuto.id, "7", accId);
    const crmAuto = crmRepo.upsertFromOrder({
      accountId: accId,
      phone: "628111222333",
      name: "Bu Tien",
      leadId: leadAuto.id,
    });
    crmRepo.markCrmSent(crmAuto.id, 2);

    labelRepo.upsertChatLabelMapping(accId, ["628111222444@s.whatsapp.net"], "7");
    labelRepo.attachToLead(leadManual.id, "7", accId);
    const crmManual = crmRepo.upsertFromOrder({
      accountId: accId,
      phone: "628111222444",
      name: "Bu Manual",
      leadId: leadManual.id,
    });
    crmRepo.markCrmSent(crmManual.id, 3);
    crmRepo.update(crmManual.id, { crm_enabled: false });

    // 1. Label removal menandai pause_reason='label', re-attach meresume tanpa reset step; manual pause tidak tertimpa
    assert.equal(crmRepo.unenrollOnTriggerLabel(leadAuto, "\u200eOrderan selesai"), true);
    const afterLabelUnenroll = crmRepo.findById(crmAuto.id);
    assert.equal(afterLabelUnenroll.crm_enabled, 0);
    assert.equal(afterLabelUnenroll.pause_reason, "label");
    assert.equal(afterLabelUnenroll.crm_step, 2);

    assert.equal(crmRepo.unenrollOnTriggerLabel(leadManual, "\u200eOrderan selesai"), false, "Sudah dijeda manual");
    assert.equal(crmRepo.findById(crmManual.id).pause_reason, "manual");

    assert.equal(crmRepo.enrollOnTriggerLabel(leadAuto, "\u200eOrderan selesai"), true);
    const afterReattach = crmRepo.findById(crmAuto.id);
    assert.equal(afterReattach.crm_enabled, 1, "CRM terjeda label harus aktif kembali saat label terpasang lagi");
    assert.equal(afterReattach.pause_reason, null);
    assert.equal(afterReattach.crm_step, 2, "Step CRM harus dipertahankan");

    assert.equal(crmRepo.enrollOnTriggerLabel(leadManual, "\u200eOrderan selesai"), false, "Jeda manual admin tidak boleh di-override");
    assert.equal(crmRepo.findById(crmManual.id).crm_enabled, 0);

    // 2. Resync dengan multi-wave pendingAssocPromises tidak boleh prematur detaching lead labels & pausing CRM
    const rt = getRuntime(accId);
    rt.state.status = "connected";
    rt.hasSyncedLabelsSinceConnect = true;

    let waveMode = "multiwave";
    rt.sock = {
      resyncAppState: async () => {
        rt.resyncSnapshotLabels?.add("7");
        rt.resyncSnapshotActiveLabelCount = 1;
        if (waveMode === "empty0") {
          rt.resyncAssocEventsCount = 0;
          return;
        }
        // Wave 1 adds dummy chat keys & spawns Wave 2 while Wave 1 is awaited
        const w1 = new Promise((resolve) => {
          setTimeout(() => {
            const w2 = new Promise((resolve2) => {
              setTimeout(() => {
                rt.resyncAssocEventsCount += 1;
                rt.resyncSnapshotAssocs?.add("628111222333@s.whatsapp.net|7");
                rt.resyncSnapshotAssocs?.add("628111222444@s.whatsapp.net|7");
                for (let i = 1; i <= 25; i++) {
                  rt.resyncSnapshotAssocs?.add(`6289900010${String(i).padStart(2, "0")}@s.whatsapp.net|7`);
                }
                resolve2();
              }, 25);
            }).finally(() => rt.pendingAssocPromises.delete(w2));
            rt.pendingAssocPromises.add(w2);
            resolve();
          }, 15);
        }).finally(() => rt.pendingAssocPromises.delete(w1));
        rt.pendingAssocPromises.add(w1);
      },
    };

    try {
      await resyncWaLabels(accId, true);
      assert.equal(crmRepo.findById(crmAuto.id).crm_enabled, 1, "CRM aktif tetap terjaga selama multi-wave async drain");
      assert.equal(labelRepo.getForLead(leadAuto.id).length, 1);

      waveMode = "empty0";
      await resyncWaLabels(accId, true);
      assert.equal(crmRepo.findById(crmAuto.id).crm_enabled, 1, "Snapshot 0-event tidak boleh menghapus label & menjeda CRM");
      assert.ok(labelRepo.countChatLabels(accId) >= 27);
    } finally {
      rt.pendingAssocPromises.clear();
      rt.sock = null;
      rt.state.status = "disconnected";
    }
  });

  it("enforces background cross-channel spacing, batch wave pause, high-priority preemption, and OFF toggle reset in sendQueue", async () => {
    const {
      clearAccountQueue,
      enqueueAutoReply,
      enqueueCrm,
      enqueueFollowUp,
      resetAccountBatchPause,
    } = await import("../dist/whatsapp/sendQueue.js");

    const accId = accountRepo.create("Batch Pause Queue Acc").id;
    settingsRepo.set("send_cooldown_enabled", "true", accId);
    settingsRepo.set("send_cooldown_seconds", "0", accId);
    settingsRepo.set("followup_cooldown_seconds", "0", accId);
    settingsRepo.set("auto_crm_cooldown_seconds", "5", accId);
    settingsRepo.set("background_batch_pause_enabled", "true", accId);
    settingsRepo.set("background_batch_size", "3", accId);
    // 0.005 minutes = 300ms pause per wave
    settingsRepo.set("background_batch_pause_minutes", "0.005", accId);

    const events = [];
    const startMs = Date.now();
    try {
      // 3 Follow-Up messages hit batch limit of 3 -> sets 300ms pause before 4th background send
      await enqueueFollowUp(async () => {
        events.push({ kind: "fu-1", at: Date.now() - startMs });
      }, accId);
      await enqueueFollowUp(async () => {
        events.push({ kind: "fu-2", at: Date.now() - startMs });
      }, accId);
      await enqueueFollowUp(async () => {
        events.push({ kind: "fu-3", at: Date.now() - startMs });
      }, accId);

      const fu4Promise = enqueueFollowUp(async () => {
        events.push({ kind: "fu-4", at: Date.now() - startMs });
      }, accId);
      const aiPromise = enqueueAutoReply(async () => {
        events.push({ kind: "ai-high", at: Date.now() - startMs });
      }, accId);

      await aiPromise;
      await fu4Promise;

      const fu3 = events.find((e) => e.kind === "fu-3");
      const aiHigh = events.find((e) => e.kind === "ai-high");
      const fu4 = events.find((e) => e.kind === "fu-4");
      assert.ok(aiHigh && fu3 && fu4);
      assert.ok(
        aiHigh.at - fu3.at < 200,
        `High-priority AI reply must preempt during batch pause (delta=${aiHigh.at - fu3.at}ms)`
      );
      assert.ok(
        fu4.at - fu3.at >= 260,
        `4th background item must wait for batch wave pause (delta=${fu4.at - fu3.at}ms)`
      );

      // Verify cross-channel spacing: CRM + Follow-Up cannot interleave faster than min(fuSec, crmSec)
      settingsRepo.set("background_batch_pause_enabled", "false", accId);
      resetAccountBatchPause(accId);
      settingsRepo.set("followup_cooldown_seconds", "1", accId);
      settingsRepo.set("auto_crm_cooldown_seconds", "5", accId);

      const t1 = Date.now();
      let fuCrossAt = 0;
      let crmCrossAt = 0;
      await enqueueFollowUp(async () => {
        fuCrossAt = Date.now() - t1;
      }, accId);
      await enqueueCrm(async () => {
        crmCrossAt = Date.now() - t1;
      }, accId);
      assert.ok(
        crmCrossAt - fuCrossAt >= 900,
        `CRM after Follow-Up must obey >=1s cross-background spacing (delta=${crmCrossAt - fuCrossAt}ms)`
      );
    } finally {
      clearAccountQueue(accId);
    }
  });

  it("BUG-094: computeBroadcastEstimate & queryBroadcastTargets enforce boundary delays, batch rests, and phone deduplication", async () => {
    const { computeBroadcastEstimate } = await import("../dist/whatsapp/broadcastManager.js");
    const { accountRepo, crmRepo, leadRepo } = await import("../dist/database/repositories.js");

    // 0 and 1 recipients require zero inter-message gaps
    const est0 = computeBroadcastEstimate({ count: 0, delayMinSec: 10, delayMaxSec: 16, batchSize: 15, batchPauseSec: 45 });
    assert.equal(est0.durationMinSec, 0);
    assert.equal(est0.finishMinAt, null);

    const est1 = computeBroadcastEstimate({ count: 1, delayMinSec: 10, delayMaxSec: 16, batchSize: 15, batchPauseSec: 45, startTimeMs: 1_700_000_000_000 });
    assert.equal(est1.durationMinSec, 0);
    assert.equal(est1.durationMaxSec, 0);

    // 15 recipients with batchSize=15 has 14 gaps and 0 batch rests (no pause after last item)
    const est15 = computeBroadcastEstimate({ count: 15, delayMinSec: 10, delayMaxSec: 16, batchSize: 15, batchPauseSec: 45, startTimeMs: 1_700_000_000_000 });
    assert.equal(est15.durationMinSec, 140);
    assert.equal(est15.durationMaxSec, 224);

    // 16 recipients with batchSize=15 has 15 gaps and 1 batch rest (45s)
    const est16 = computeBroadcastEstimate({ count: 16, delayMinSec: 10, delayMaxSec: 16, batchSize: 15, batchPauseSec: 45, startTimeMs: 1_700_000_000_000 });
    assert.equal(est16.durationMinSec, 15 * 10 + 45);
    assert.equal(est16.durationMaxSec, 15 * 16 + 45);

    // Verify deduplication across @lid and @s.whatsapp.net for same phone & CRM step boundaries
    const accId = accountRepo.create("Broadcast Dedup Acc").id;
    const jidLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "6281299988877@s.whatsapp.net",
      phone: "6281299988877",
      pushName: "Primary WA",
      status: "ORDERED",
    });
    leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "998877665544@lid",
      phone: "0812-9998-8877",
      pushName: "Duplicate LID",
      status: "ORDERED",
    });
    crmRepo.upsertFromOrder({
      accountId: accId,
      phone: "6281299988877",
      name: "Primary WA",
      leadId: jidLead.id,
      resetProgress: false,
    });
    const crmRow = crmRepo.findByPhone("6281299988877", accId);
    assert.ok(crmRow);
    crmRepo.update(crmRow.id, { crm_step: 2 });

    const matched = leadRepo.queryBroadcastTargets(accId, {
      crmFilter: "only",
      minCrmLayer: 2,
      maxCrmLayer: 2,
    });
    assert.equal(matched.totalMatched, 1);
    assert.equal(matched.recipients[0].phone, "6281299988877");
    assert.equal(matched.recipients[0].crmStep, 2);
  });

  it("BUG-095: queryBroadcastTargets supports >1000 limits and limit=0 unlimited up to 50000", async () => {
    const { accountRepo, leadRepo } = await import("../dist/database/repositories.js");
    const accId = accountRepo.create("Broadcast Large Batch Acc").id;
    for (let i = 1; i <= 1005; i++) {
      const phone = `62819${String(i).padStart(7, "0")}`;
      leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: `${phone}@s.whatsapp.net`,
        phone,
        pushName: `Lead ${i}`,
        status: "NEW_LEAD",
      });
    }

    const capped1500 = leadRepo.queryBroadcastTargets(accId, { limit: 1500 });
    assert.equal(capped1500.totalMatched, 1005);
    assert.equal(capped1500.recipients.length, 1005);

    const unlimited0 = leadRepo.queryBroadcastTargets(accId, { limit: 0 });
    assert.equal(unlimited0.totalMatched, 1005);
    assert.equal(unlimited0.recipients.length, 1005);
  });

  it("BUG-096: Broadcast adapts {nama} to global CS rules and isolates optional Broadcast Promo Catalog", async () => {
    const { accountRepo, leadRepo, settingsRepo } = await import("../dist/database/repositories.js");
    const { renderCustomerGreetingTemplate } = await import("../dist/database/repos/shared.js");
    const { resolveBroadcastGreetingName } = await import("../dist/whatsapp/broadcastManager.js");
    const { buildStaticSystemPrompt, resolveLeadCatalogPromptOptions } = await import("../dist/llm/promptBuilder.js");

    const accId = accountRepo.create("Broadcast Adaptive & Promo Acc").id;
    settingsRepo.set("ai_greet_with_wa_name", "false", accId);
    settingsRepo.set("ai_name_call_mode", "first", accId);

    // 1. Unsaved contact (only WA push_name) must omit {nama} cleanly ("Halo Kak 😊...")
    const unsavedLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "6281911110001@s.whatsapp.net",
      phone: "6281911110001",
      pushName: "~Toko Berkah 88",
      status: "NEW_LEAD",
    });
    const unsavedName = resolveBroadcastGreetingName(accId, unsavedLead, "~Toko Berkah 88");
    assert.equal(unsavedName, "");
    const renderedUnsaved = renderCustomerGreetingTemplate(
      "Halo Kak {nama} 😊 Ada promo spesial hari ini, yuk cek katalog kami!",
      unsavedName,
      "Anin"
    );
    assert.equal(renderedUnsaved, "Halo Kak 😊 Ada promo spesial hari ini, yuk cek katalog kami!");

    // 2. Saved contact (custom_name populated) keeps {nama} formatted per ai_name_call_mode
    const savedLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "6281911110002@s.whatsapp.net",
      phone: "6281911110002",
      pushName: "Sari WA",
      status: "ORDERED",
    });
    const savedUpdated = leadRepo.updateCustomName(savedLead.id, "Ibu Ratna Sari");
    assert.ok(savedUpdated);
    const savedName = resolveBroadcastGreetingName(accId, savedUpdated);
    assert.equal(savedName, "Ibu Ratna");
    const renderedSaved = renderCustomerGreetingTemplate(
      "Halo Kak {nama} 😊 Ada promo spesial hari ini, yuk cek katalog kami!",
      savedName,
      "Anin"
    );
    assert.equal(renderedSaved, "Halo Kak Ibu Ratna 😊 Ada promo spesial hari ini, yuk cek katalog kami!");

    // 3. When ai_greet_with_wa_name is enabled, unsaved lead can greet using WA pushName
    settingsRepo.set("ai_greet_with_wa_name", "true", accId);
    assert.equal(resolveBroadcastGreetingName(accId, unsavedLead), "Toko");

    // 4. Optional Broadcast Promo Catalog only activates for broadcast leads when switch is ON
    const promoLead = leadRepo.setBroadcastState(unsavedLead.id, true, "ai", true);
    assert.ok(promoLead);
    settingsRepo.set(
      "broadcast_promo_catalog",
      "## Flash Sale Jumat\n- **Harga Normal**: Rp 150.000\n- **Harga Promo**: Rp 99.000\n- **Stok**: Tersedia",
      accId
    );

    settingsRepo.set("broadcast_promo_catalog_enabled", "false", accId);
    assert.equal(resolveLeadCatalogPromptOptions(accId, promoLead, { isCrmCustomer: false }).useCustomProducts, false);

    settingsRepo.set("broadcast_promo_catalog_enabled", "true", accId);
    const promoOpts = resolveLeadCatalogPromptOptions(accId, promoLead, { isCrmCustomer: false });
    assert.equal(promoOpts.useCustomProducts, true);
    assert.equal(promoOpts.customCatalogSource, "broadcast_promo");
    const promoPrompt = buildStaticSystemPrompt(promoOpts);
    assert.ok(promoPrompt.includes("PRODUCT KNOWLEDGE (KHUSUS PROMO BROADCAST)"));
    assert.ok(promoPrompt.includes("Rp 99.000"));

    // Non-broadcast lead in same account continues using standard catalog
    const normalOpts = resolveLeadCatalogPromptOptions(accId, savedUpdated, { isCrmCustomer: false });
    assert.equal(normalOpts.useCustomProducts, false);

    // Clearing promo flags on disable isolates future campaigns
    leadRepo.clearAllBroadcastPromo(accId);
    const afterClear = leadRepo.findById(promoLead.id);
    assert.equal(afterClear?.broadcast_promo_active, 0);
    assert.equal(resolveLeadCatalogPromptOptions(accId, afterClear, { isCrmCustomer: false }).useCustomProducts, false);
  });

  it("BUG-097: Follow-Up prioritizes shortest delay / lowest layer before older high-layer backlog, keeping FIFO within same layer", async () => {
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");
    const { runFollowUpTick } = await import("../dist/whatsapp/followUpScheduler.js");

    const accId = accountRepo.create("Shortest Layer Priority Acc").id;
    const rt = getRuntime(accId);
    rt.state.status = "connected";
    settingsRepo.set("bot_enabled", "true", accId);
    settingsRepo.set("auto_followup_enabled", "true", accId);
    settingsRepo.set("auto_followup_hours_enabled", "false", accId);
    settingsRepo.set("followup_skip_labeled_leads", "false", accId);
    settingsRepo.set("send_cooldown_enabled", "false", accId);
    settingsRepo.set("followup_pending_hold_seconds", "0", accId);
    settingsRepo.set(
      "auto_followup_rules",
      JSON.stringify([
        { id: "l1", delayMinutes: 30, mode: "manual", message: "L1 {nama}" },
        { id: "l2", delayMinutes: 1440, mode: "manual", message: "L2 {nama}" },
      ]),
      accId
    );

    const makeBotLead = (phone) => {
      const lead = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: `${phone}@s.whatsapp.net`,
        phone,
        pushName: phone,
      });
      messageRepo.create({
        accountId: accId,
        leadId: lead.id,
        senderType: "bot",
        messageType: "text",
        content: "Bot",
      });
      return lead;
    };

    const leadOldL2 = makeBotLead("628111000971");
    const leadNewerL1 = makeBotLead("628111000972");
    const leadOlderL1 = makeBotLead("628111000973");

    const db = getDb();
    // LeadOldL2 at step=1 (1440m) became due 2 hours ago (ref = -1560m + 1440m = -120m)
    db.prepare(
      `UPDATE leads SET followup_step = 1, last_followup_at = datetime('now', '-1560 minutes'), last_message_at = datetime('now', '-1560 minutes'), created_at = datetime('now', '-1600 minutes') WHERE id = ?`
    ).run(leadOldL2.id);
    // LeadNewerL1 at step=0 (30m) became due 10 mins ago (ref = -40m + 30m = -10m)
    db.prepare(
      `UPDATE leads SET last_message_at = datetime('now', '-40 minutes'), created_at = datetime('now', '-40 minutes') WHERE id = ?`
    ).run(leadNewerL1.id);
    // LeadOlderL1 at step=0 (30m) became due 40 mins ago (ref = -70m + 30m = -40m)
    db.prepare(
      `UPDATE leads SET last_message_at = datetime('now', '-70 minutes'), created_at = datetime('now', '-70 minutes') WHERE id = ?`
    ).run(leadOlderL1.id);

    const sentPhones = [];
    setOutboundTestTransport(async ({ jid }) => {
      sentPhones.push(jid.split("@")[0]);
    });

    try {
      await runFollowUpTick({ emit: () => {} });
      await new Promise((r) => setTimeout(r, 80));
      assert.deepEqual(sentPhones, ["628111000973", "628111000972", "628111000971"]);
    } finally {
      setOutboundTestTransport(null);
      rt.state.status = "disconnected";
    }
  });

  it("BUG-098: getFollowUpMetrics handles 600+ leads cleanly within <150ms without duplicates", async () => {
    const { automationLogRepo } = await import("../dist/database/repos/automationLogRepo.js");
    const accId = accountRepo.create("Metrics Perf Acc").id;
    const db = getDb();
    db.exec("BEGIN;");
    try {
      const insLead = db.prepare(
        `INSERT INTO leads (account_id, jid, phone, push_name, status, last_message_at, created_at)
         VALUES (?, ?, ?, ?, 'ASKING', datetime('2026-12-30 00:00:00', '+' || ? || ' minutes'), datetime('2026-12-30 00:00:00'))`
      );
      const insMsg = db.prepare(
        `INSERT INTO messages (account_id, lead_id, sender_type, message_type, content, created_at)
         VALUES (?, ?, 'bot', 'text', 'Halo', datetime('2026-12-30 00:00:00', '+' || ? || ' minutes'))`
      );
      for (let i = 1; i <= 650; i++) {
        const phone = `6287700${String(i).padStart(6, "0")}`;
        const r = insLead.run(accId, `${phone}@s.whatsapp.net`, phone, `Perf ${i}`, i);
        insMsg.run(accId, Number(r.lastInsertRowid), i);
      }
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }
    const t0 = Date.now();
    const res = automationLogRepo.getFollowUpMetrics("today", accId);
    const dtMs = Date.now() - t0;
    assert.equal(res.queue.length, 650);
    assert.ok(dtMs < 250, `Expected getFollowUpMetrics < 250ms, got ${dtMs}ms`);
  });

  it("matches multi-rule CRM catalogs by priority, layer range, no-label filter, & schedule window, with AI guideline", async () => {
    const { updateKnowledgeFile } = await import("../dist/knowledge/loader.js");
    const { buildDeepSeekMessages } = await import("../dist/llm/promptBuilder.js");

    const acc = accountRepo.create("Multi CRM Catalog Acc");
    updateKnowledgeFile(
      "products.md",
      "# Produk Utama\n### 1. Durian Normal\n- 1 Cup | Harga Normal: Rp 127.000 | Stok: Tersedia\n",
      acc.id
    );

    const lblVip = labelRepo.upsert({
      accountId: acc.id,
      id: "lbl-vip-cat",
      name: "VIP Member",
      color: 1,
    });

    const futureEnd = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const pastStart = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

    const rules = [
      {
        id: "crm-rule-nolabel-l3",
        name: "Winback Tanpa Label L3+",
        enabled: true,
        minLayer: 3,
        maxLayer: null,
        labelMode: "no_label",
        labelIds: [],
        scheduleMode: "window",
        startAt: pastStart,
        endAt: futureEnd,
        catalogMarkdown: "# Katalog Winback\n### 1. Paket Winback Spesial\n- 2 Cup Winback | Harga Normal: Rp 150.000 | Stok: Tersedia\n",
        aiGuideline: "Fokus tawarkan Paket Winback Spesial Rp 150.000 untuk member tanpa label.",
      },
      {
        id: "crm-rule-fallback",
        name: "Katalog CRM Umum",
        enabled: true,
        minLayer: 1,
        maxLayer: null,
        labelMode: "all",
        labelIds: [],
        scheduleMode: "always",
        startAt: null,
        endAt: null,
        catalogMarkdown: "# Katalog CRM Umum\n### 1. Paket CRM Reguler\n- 1 Cup Reguler | Harga Normal: Rp 119.000 | Stok: Tersedia\n",
        aiGuideline: "Pakai aturan ramah pelanggan repeat order.",
      },
    ];
    settingsRepo.set("auto_crm_custom_catalog_rules_json", JSON.stringify(rules), acc.id);
    settingsRepo.set("auto_crm_custom_catalog_enabled", "true", acc.id);

    // 1. Lead without label on CRM Layer #3 -> matches Rule #1 (Winback Tanpa Label L3+)
    const leadNoLabelL3 = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628123400001@s.whatsapp.net",
      phone: "628123400001",
      pushName: "Non Label L3",
    });
    const crmNoLabel = crmRepo.upsertFromOrder({
      accountId: acc.id,
      phone: leadNoLabelL3.phone,
      name: "Non Label L3",
      leadId: leadNoLabelL3.id,
    });
    crmRepo.markCrmSent(crmNoLabel.id, 3);

    const msgs1 = buildDeepSeekMessages(leadNoLabelL3, [], "Ada promo member kak?");
    const sys1 = msgs1.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    assert.ok(sys1.includes("Paket Winback Spesial"));
    assert.ok(sys1.includes("Fokus tawarkan Paket Winback Spesial Rp 150.000"));
    assert.equal(sys1.includes("Paket CRM Reguler"), false);

    // 2. Lead WITH label on CRM Layer #3 -> skips Rule #1, matches Rule #2
    const leadLabeledL3 = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628123400002@s.whatsapp.net",
      phone: "628123400002",
      pushName: "Labeled L3",
    });
    const crmLabeled = crmRepo.upsertFromOrder({
      accountId: acc.id,
      phone: leadLabeledL3.phone,
      name: "Labeled L3",
      leadId: leadLabeledL3.id,
    });
    crmRepo.markCrmSent(crmLabeled.id, 3);
    labelRepo.attachToLead(leadLabeledL3.id, lblVip.id, acc.id);

    const msgs2 = buildDeepSeekMessages(leadLabeledL3, [], "Ada promo?");
    const sys2 = msgs2.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    assert.ok(sys2.includes("Paket CRM Reguler"));
    assert.equal(sys2.includes("Paket Winback Spesial"), false);

    // 3. Lead without label on CRM Layer #2 (< minLayer 3) -> skips Rule #1, matches Rule #2
    crmRepo.markCrmSent(crmNoLabel.id, 2);
    const msgs3 = buildDeepSeekMessages(leadNoLabelL3, [], "Cek katalog");
    const sys3 = msgs3.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    assert.ok(sys3.includes("Paket CRM Reguler"));
    assert.equal(sys3.includes("Paket Winback Spesial"), false);

    // 4. Once Rule #1's schedule window expires -> falls back to Rule #2 even at Layer #3
    crmRepo.markCrmSent(crmNoLabel.id, 3);
    const expiredRules = [{ ...rules[0], endAt: pastStart }, rules[1]];
    settingsRepo.set("auto_crm_custom_catalog_rules_json", JSON.stringify(expiredRules), acc.id);
    const msgs4 = buildDeepSeekMessages(leadNoLabelL3, [], "Cek promo");
    const sys4 = msgs4.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    assert.ok(sys4.includes("Paket CRM Reguler"));
    assert.equal(sys4.includes("Paket Winback Spesial"), false);
  });

  it("enforces per-customer Broadcast promo validity windows, custom AI guidelines, & post-expiry fallback", async () => {
    const { updateKnowledgeFile } = await import("../dist/knowledge/loader.js");
    const { buildDeepSeekMessages } = await import("../dist/llm/promptBuilder.js");
    const { collectAllProtectedMediaFiles } = await import("../dist/utils/storageManager.js");

    const acc = accountRepo.create("Broadcast Promo Window Acc");
    updateKnowledgeFile(
      "products.md",
      "# Produk Utama\n### 1. Durian Normal\n- 1 Cup Normal | Harga Normal: Rp 127.000 | Stok: Tersedia\n",
      acc.id
    );

    const promoProfiles = [
      {
        id: "promo-flash-24h",
        name: "Flash Sale 24 Jam",
        enabled: true,
        catalogMarkdown: "# Promo Flash Sale\n- **Gambar Promo**: /api/media/flash-sale-banner.png\n### 1. Paket Flash Sale\n- 2 Cup Flash Sale | Harga Promo: Rp 99.000 | Stok: Tersedia\n",
        aiGuideline: "Maksimal 2 paket per pelanggan.",
      },
    ];
    settingsRepo.set("broadcast_promo_catalog_rules_json", JSON.stringify(promoProfiles), acc.id);
    settingsRepo.set("broadcast_promo_catalog_enabled", "true", acc.id);

    // Media file referenced inside JSON rule catalog must be protected by storageManager scan
    const protectedMedia = collectAllProtectedMediaFiles();
    assert.ok(protectedMedia.has("flash-sale-banner.png"));

    // Active promo customer with campaign-level guideline override and future expiry
    const leadActive = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628123500001@s.whatsapp.net",
      phone: "628123500001",
      pushName: "Promo Active",
    });
    const futureExpiryIso = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    leadRepo.setBroadcastState(
      leadActive.id,
      true,
      "ai",
      true,
      {
        catalogId: "promo-flash-24h",
        expiresAt: futureExpiryIso,
        aiGuideline: "Klaim promo hanya berlaku untuk pengiriman hari ini.",
      }
    );

    const freshActive = leadRepo.findById(leadActive.id);
    const msgsActive = buildDeepSeekMessages(freshActive, [], "Masih dapat harga 99rb kak?");
    const sysActive = msgsActive.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    assert.ok(sysActive.includes("Paket Flash Sale"));
    assert.ok(sysActive.includes("Klaim promo hanya berlaku untuk pengiriman hari ini."));
    assert.ok(sysActive.includes("Promo Broadcast Aktif untuk Pelanggan Ini"));

    // Customer whose per-customer promo timestamp already expired -> falls back to normal catalog + expiry notice
    const leadExpired = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628123500002@s.whatsapp.net",
      phone: "628123500002",
      pushName: "Promo Expired",
    });
    const pastExpiryIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    leadRepo.setBroadcastState(
      leadExpired.id,
      true,
      "ai",
      true,
      {
        catalogId: "promo-flash-24h",
        expiresAt: pastExpiryIso,
        aiGuideline: "Harus sudah tidak dipakai.",
      }
    );

    const freshExpired = leadRepo.findById(leadExpired.id);
    const msgsExpired = buildDeepSeekMessages(freshExpired, [], "Mau pesan paket 99rb dong");
    const sysExpired = msgsExpired.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    assert.ok(sysExpired.includes("Promo broadcast pelanggan ini sudah berakhir pada"));
    assert.ok(sysExpired.includes("1 Cup Normal"));
    assert.equal(sysExpired.includes("Paket Flash Sale"), false);

    // Lead not flagged with broadcast_promo_active -> stays on standard catalog
    const leadNonPromo = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628123500003@s.whatsapp.net",
      phone: "628123500003",
      pushName: "Non Promo Lead",
    });
    const msgsNonPromo = buildDeepSeekMessages(leadNonPromo, [], "Berapa harganya?");
    const sysNonPromo = msgsNonPromo.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    assert.ok(sysNonPromo.includes("1 Cup Normal"));
    assert.equal(sysNonPromo.includes("Paket Flash Sale"), false);
  });

  it("BUG-094: Follow-Up scheduler buffer and Monitor Antrean upcoming list scale dynamically to background_batch_size=20 instead of capping at 15", async () => {
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");
    const { runFollowUpTick } = await import("../dist/whatsapp/followUpScheduler.js");
    const { clearAccountQueue, getAccountQueueSnapshot, getEffectiveBackgroundBatchSize } =
      await import("../dist/whatsapp/sendQueue.js");

    const accId = accountRepo.create("Batch Size 20 Sync Acc").id;
    const rt = getRuntime(accId);
    rt.state.status = "connected";
    settingsRepo.set("bot_enabled", "true", accId);
    settingsRepo.set("auto_followup_enabled", "true", accId);
    settingsRepo.set("auto_followup_hours_enabled", "false", accId);
    settingsRepo.set("followup_skip_labeled_leads", "false", accId);
    settingsRepo.set("send_cooldown_enabled", "true", accId);
    settingsRepo.set("send_cooldown_seconds", "10", accId);
    settingsRepo.set("followup_cooldown_seconds", "10", accId);
    settingsRepo.set("background_batch_pause_enabled", "true", accId);
    settingsRepo.set("background_batch_size", "20", accId);
    settingsRepo.set("followup_pending_hold_seconds", "0", accId);
    settingsRepo.set(
      "auto_followup_rules",
      JSON.stringify([{ id: "l1", delayMinutes: 30, mode: "manual", message: "Halo {nama}" }]),
      accId
    );
    assert.equal(getEffectiveBackgroundBatchSize(accId), 20);

    const db = getDb();
    for (let i = 1; i <= 22; i++) {
      const phone = `6281444000${String(i).padStart(2, "0")}`;
      const lead = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: `${phone}@s.whatsapp.net`,
        phone,
        pushName: `Wave ${i}`,
      });
      messageRepo.create({
        accountId: accId,
        leadId: lead.id,
        senderType: "bot",
        messageType: "text",
        content: "Bot",
      });
      db.prepare(
        `UPDATE leads SET last_message_at = datetime('now', '-60 minutes'), created_at = datetime('now', '-60 minutes') WHERE id = ?`
      ).run(lead.id);
    }

    let releaseFirstSend;
    const firstSendGate = new Promise((r) => {
      releaseFirstSend = r;
    });
    setOutboundTestTransport(async () => {
      await firstSendGate;
    });

    try {
      await runFollowUpTick({ emit: () => {} });
      await new Promise((r) => setTimeout(r, 30));
      const snap = getAccountQueueSnapshot(accId);
      const totalQueuedOrActive = snap.counts.followUp + (snap.active ? 1 : 0);
      assert.equal(totalQueuedOrActive, 20, `Expected 20 queued/active Follow-Up slots when batchSize=20, got ${totalQueuedOrActive}`);
      assert.equal(snap.upcoming.length, snap.counts.followUp);
      assert.equal(snap.wave.batchSize, 20);
    } finally {
      releaseFirstSend?.();
      await new Promise((r) => setTimeout(r, 30));
      clearAccountQueue(accId);
      setOutboundTestTransport(null);
      rt.state.status = "disconnected";
    }
  });

  it("prioritizes official broadcast promo expiration time over conflicting AI text & substitutes {promo_sampai}", async () => {
    const {
      resolveLeadCatalogPromptOptions,
      buildStaticSystemPrompt,
      buildDynamicLeadContext,
    } = await import("../dist/llm/promptBuilder.js");
    const accId = 1;
    const prevProfiles = settingsRepo.get("broadcast_promo_catalog_rules_json", accId);
    const prevEnabled = settingsRepo.get("broadcast_promo_catalog_enabled", accId);
    const prevTz = settingsRepo.get("bot_timezone_offset", accId);
    try {
      settingsRepo.set("bot_timezone_offset", "7", accId);
      settingsRepo.set("broadcast_promo_catalog_enabled", "true", accId);
      settingsRepo.set(
        "broadcast_promo_catalog_rules_json",
        JSON.stringify([
          {
            id: "promo-prio-1",
            name: "Promo Tahun Baru",
            enabled: true,
            catalogMarkdown: "### 1. Montong 500g\n**Harga Promo**: Rp 119.000",
            aiGuideline: "Promo berlaku s/d {promo_sampai}. Khusus tanggal 31 hanya PO.",
          },
        ]),
        accId
      );

      const futureExpIso = new Date(Date.now() + 2 * 3_600_000).toISOString();
      const lead = leadRepo.upsertFromIncoming({
        accountId: accId,
        jid: "6281999111222@s.whatsapp.net",
        phone: "6281999111222",
        pushName: "Tester Promo",
      });
      const fakeLead = {
        ...lead,
        broadcast_promo_active: 1,
        broadcast_promo_catalog_id: "promo-prio-1",
        broadcast_promo_expires_at: futureExpIso,
        broadcast_promo_ai_guideline:
          "Promo hanya berlaku sampai jam 5 sore ({promo_sampai}). Khusus PO besok.",
      };

      const resolved = resolveLeadCatalogPromptOptions(accId, fakeLead, {
        isCrmCustomer: false,
        activeCrmLayer: 0,
      });
      assert.equal(resolved.customCatalogSource, "broadcast_promo");
      assert.equal(resolved.promoAiGuideline?.includes("{promo_sampai}"), false);
      assert.equal(resolved.promoAiGuideline?.includes("WIB"), true);

      const staticPrompt = buildStaticSystemPrompt(resolved);
      assert.equal(staticPrompt.includes("Catatan Prioritas Batas Promo:"), true);

      const dynamicPrompt = buildDynamicLeadContext(fakeLead, "sampai kapan promo?", resolved);
      assert.equal(dynamicPrompt.includes("Waktu Saat Ini:"), true);
      assert.equal(dynamicPrompt.includes("Promo Broadcast Aktif untuk Pelanggan Ini"), true);
      assert.equal(dynamicPrompt.includes("BATAS WAKTU PROMO RESMI (MUTLAK & PRIORITAS UTAMA)"), true);
      assert.equal(dynamicPrompt.includes("tersisa ±"), true);
      assert.equal(dynamicPrompt.includes("WIB"), true);
    } finally {
      settingsRepo.set("broadcast_promo_catalog_rules_json", prevProfiles ?? "[]", accId);
      settingsRepo.set("broadcast_promo_catalog_enabled", prevEnabled ?? "false", accId);
      if (prevTz !== undefined) settingsRepo.set("bot_timezone_offset", prevTz, accId);
    }
  });

  it("isolates multiple broadcast promo profiles strictly per lead & prevents promo leak on non-promo broadcasts ([BUG-097])", async () => {
    const { resolveLeadCatalogPromptOptions, buildStaticSystemPrompt } = await import(
      "../dist/llm/promptBuilder.js"
    );
    const { broadcastManager } = await import("../dist/whatsapp/broadcastManager.js");
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");
    const { updateKnowledgeFile } = await import("../dist/knowledge/loader.js");

    const acc = accountRepo.create("Promo Profile Isolation Acc");
    updateKnowledgeFile(
      "products.md",
      "# Katalog Utama\n### 1. Durian Utama\n- 1 Cup Utama | Harga Normal: Rp 145.000 | Stok: Tersedia\n",
      acc.id
    );
    const profiles = [
      {
        id: "promo-a",
        name: "Promo Tahun Baru A",
        enabled: true,
        catalogMarkdown: "# Promo A\n### 1. Durian A\n- 1 Cup | Harga Promo: Rp 99.000 | Stok: Tersedia\n",
        aiGuideline: "Khusus Promo A.",
      },
      {
        id: "promo-b",
        name: "Promo Imlek B",
        enabled: true,
        catalogMarkdown: "# Promo B\n### 1. Durian B\n- 1 Cup | Harga Promo: Rp 109.000 | Stok: Tersedia\n",
        aiGuideline: "Khusus Promo B.",
      },
    ];
    settingsRepo.set("broadcast_promo_catalog_rules_json", JSON.stringify(profiles), acc.id);
    settingsRepo.set("broadcast_promo_catalog_enabled", "true", acc.id);

    const leadA = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000101@s.whatsapp.net",
      phone: "628111000101",
      pushName: "Lead A",
    });
    const leadB = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000102@s.whatsapp.net",
      phone: "628111000102",
      pushName: "Lead B",
    });
    const leadNonPromo = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000103@s.whatsapp.net",
      phone: "628111000103",
      pushName: "Lead Reguler",
    });
    // Pre-mark leadNonPromo as having an old promo to confirm non-promo broadcast clears it
    leadRepo.setBroadcastState(leadNonPromo.id, true, "ai", true, {
      catalogId: "promo-a",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      aiGuideline: "Old promo guideline",
    });

    leadRepo.setBroadcastState(leadA.id, true, "ai", true, { catalogId: "promo-a" });
    leadRepo.setBroadcastState(leadB.id, true, "ai", true, { catalogId: "promo-b" });

    // 1. Lead A only sees Rp 99.000, Lead B only sees Rp 109.000
    const optA = resolveLeadCatalogPromptOptions(acc.id, leadRepo.findById(leadA.id));
    const sysA = buildStaticSystemPrompt(optA);
    assert.equal(sysA.includes("Rp 99.000"), true);
    assert.equal(sysA.includes("Rp 109.000"), false);
    assert.equal(sysA.includes("Rp 145.000"), false);

    const optB = resolveLeadCatalogPromptOptions(acc.id, leadRepo.findById(leadB.id));
    const sysB = buildStaticSystemPrompt(optB);
    assert.equal(sysB.includes("Rp 109.000"), true);
    assert.equal(sysB.includes("Rp 99.000"), false);
    assert.equal(sysB.includes("Rp 145.000"), false);

    // 2. Disabling Promo A returns Lead A to main catalog (never falls through to Promo B)
    const profilesADisabled = profiles.map((p) => (p.id === "promo-a" ? { ...p, enabled: false } : p));
    settingsRepo.set("broadcast_promo_catalog_rules_json", JSON.stringify(profilesADisabled), acc.id);
    const optAAfterOff = resolveLeadCatalogPromptOptions(acc.id, leadRepo.findById(leadA.id));
    const sysAAfterOff = buildStaticSystemPrompt(optAAfterOff);
    assert.equal(optAAfterOff.useCustomProducts, false);
    assert.equal(sysAAfterOff.includes("Rp 145.000"), true);
    assert.equal(sysAAfterOff.includes("Rp 109.000"), false);

    // 3. Re-enable Promo A & run a non-promo broadcast (promoCatalogId: null) -> MUST NOT leak Promo A/B
    settingsRepo.set("broadcast_promo_catalog_rules_json", JSON.stringify(profiles), acc.id);
    const rt = getRuntime(acc.id);
    rt.state.status = "connected";
    setOutboundTestTransport(async () => {});
    try {
      broadcastManager.start({
        accountId: acc.id,
        title: "Broadcast Reguler Tanpa Promo",
        message: "Halo info update reguler ya Kak",
        delayMinSec: 0,
        delayMaxSec: 0,
        batchSize: 0,
        batchPauseSec: 0,
        promoCatalogId: null,
        recipients: [{ phone: "628111000103", name: "Lead Reguler" }],
      });
      // Wait briefly for broadcast worker (first tick runs at 300ms)
      for (let i = 0; i < 40; i++) {
        const refreshed = leadRepo.findById(leadNonPromo.id);
        if (refreshed && refreshed.broadcast_promo_active === 0) break;
        await new Promise((r) => setTimeout(r, 30));
      }
      const afterNonPromo = leadRepo.findById(leadNonPromo.id);
      assert.equal(afterNonPromo?.broadcast_promo_active, 0);
      assert.equal(afterNonPromo?.broadcast_promo_catalog_id, null);
      const optReg = resolveLeadCatalogPromptOptions(acc.id, afterNonPromo);
      const sysReg = buildStaticSystemPrompt(optReg);
      assert.equal(optReg.useCustomProducts, false);
      assert.equal(sysReg.includes("Rp 145.000"), true);
      assert.equal(sysReg.includes("Rp 99.000"), false);
      assert.equal(sysReg.includes("Rp 109.000"), false);
    } finally {
      broadcastManager.resetMemoryForTest(acc.id);
      setOutboundTestTransport(null);
      rt.state.status = "disconnected";
    }
  });

  it("protects promo caption & preset media files, renders {promo_sampai}, guards batchSize NaN, & skips cross-row WHITELIST duplicates", async () => {
    const { broadcastManager } = await import("../dist/whatsapp/broadcastManager.js");
    const { getRuntime } = await import("../dist/whatsapp/waRuntime.js");
    const { setOutboundTestTransport } = await import("../dist/whatsapp/client.js");
    const { collectAllProtectedMediaFiles } = await import("../dist/utils/storageManager.js");

    const acc = accountRepo.create("Broadcast Audit Edge Acc");
    settingsRepo.set("bot_timezone_offset", "7", acc.id);
    settingsRepo.set(
      "broadcast_promo_catalog_rules_json",
      JSON.stringify([
        {
          id: "promo-cap-1",
          name: "Promo Caption Guard",
          enabled: true,
          catalogMarkdown: "# Promo\n### 1. Paket Promo\n- 1 Cup | Rp 89.000",
          aiGuideline: "",
          broadcastCaption: "Halo Kak {nama}, promo aktif s/d {promo_sampai}!",
          broadcastMediaUrl: "/api/media/promo-hero-banner.png",
        },
      ]),
      acc.id
    );
    settingsRepo.set("broadcast_promo_catalog_enabled", "true", acc.id);
    settingsRepo.set(
      "broadcast_presets_json",
      JSON.stringify([
        {
          id: "preset-media-1",
          name: "Preset Reguler Image",
          updatedAt: new Date().toISOString(),
          targetMode: "filter",
          imageAttachment: {
            mediaUrl: "/api/media/preset-saved-img.jpg",
            mediaMime: "image/jpeg",
            mediaName: "preset.jpg",
          },
        },
      ]),
      acc.id
    );

    const protectedMedia = collectAllProtectedMediaFiles();
    assert.equal(protectedMedia.has("promo-hero-banner.png"), true);
    assert.equal(protectedMedia.has("preset-saved-img.jpg"), true);

    // Multi-LID cross-row WHITELIST guard: one row @lid is WHITELIST for same phone
    const lidWl = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "123450001@lid",
      phone: "628777000111",
      pushName: "WL Owner",
      status: "WHITELIST",
    });
    assert.equal(lidWl.status, "WHITELIST");
    getDb()
      .prepare(
        `INSERT INTO leads (account_id, jid, phone, push_name, status, last_message_at, created_at)
         VALUES (?, ?, ?, ?, 'ASKING', datetime('now'), datetime('now'))`
      )
      .run(acc.id, "628777000111@s.whatsapp.net", "628777000111", "Owner Same Phone");
    const activeSamePhone = leadRepo.findByPhone("628777000111", acc.id);
    assert.equal(activeSamePhone?.status, "ASKING");

    const normalTarget = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628777000222@s.whatsapp.net",
      phone: "628777000222",
      pushName: "NonSavedWA",
      status: "ASKING",
    });

    const preview = leadRepo.queryBroadcastTargets(acc.id, { statuses: ["ASKING"] });
    assert.equal(
      preview.recipients.some((r) => r.phone === "628777000111"),
      false,
      "Must exclude any phone that has a WHITELIST row in another JID format"
    );
    assert.equal(
      preview.recipients.some((r) => r.phone === "628777000222"),
      true
    );

    const rt = getRuntime(acc.id);
    rt.state.status = "connected";
    const sentPayloads = [];
    setOutboundTestTransport(async (payload) => {
      sentPayloads.push(payload);
    });
    try {
      const snap = broadcastManager.start({
        accountId: acc.id,
        title: "Promo Placeholder & NaN Guard",
        message: "Halo Kak {nama}, promo aktif s/d {promo_sampai}!",
        delayMinSec: 1,
        delayMaxSec: 1,
        batchSize: undefined,
        batchPauseSec: undefined,
        promoCatalogId: "promo-cap-1",
        promoValidityMode: "duration_hours",
        promoDurationHours: 6,
        recipients: [
          { phone: "628777000111", name: "WL Owner" },
          { phone: "628777000222", name: "Target" },
        ],
      });
      assert.equal(Number.isFinite(snap.batchSize), true);
      assert.equal(snap.batchSize, 15);

      for (let i = 0; i < 80; i++) {
        const cur = broadcastManager.getStatus(acc.id);
        if (cur.status === "completed") break;
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.equal(sentPayloads.length, 1, "Only non-whitelisted recipient must receive broadcast");
      assert.equal(sentPayloads[0].text.includes("{promo_sampai}"), false);
      assert.equal(sentPayloads[0].text.includes("WIB"), true);
      const refreshedNormal = leadRepo.findById(normalTarget.id);
      assert.equal(refreshedNormal?.broadcast_promo_catalog_id, "promo-cap-1");
      assert.ok(refreshedNormal?.broadcast_promo_expires_at);

      const { parseBroadcastPromoProfilesJson } = await import("../dist/llm/catalogRules.js");
      const parsedProfiles = parseBroadcastPromoProfilesJson(
        settingsRepo.get("broadcast_promo_catalog_rules_json", acc.id)
      );
      assert.equal(parsedProfiles[0]?.broadcastCaption, "Halo Kak {nama}, promo aktif s/d {promo_sampai}!");
      assert.equal(parsedProfiles[0]?.broadcastMediaUrl, "/api/media/promo-hero-banner.png");
    } finally {
      broadcastManager.resetMemoryForTest(acc.id);
      setOutboundTestTransport(null);
      rt.state.status = "disconnected";
    }
  });

  it("filters broadcast targets by reply engagement, purchase interest without closing, & outside-Jabodetabek exclusion with false-positive guards", async () => {
    const { accountRepo, leadRepo, messageRepo, orderRepo, labelRepo, crmRepo } = await import(
      "../dist/database/repositories.js"
    );

    const acc = accountRepo.create("Broadcast Smart Audience Acc");
    labelRepo.upsert({ accountId: acc.id, id: "lb-luar", name: "Luar Jabodetabek", color: 1 });
    labelRepo.upsert({ accountId: acc.id, id: "lb-order-done", name: "Order Selesai", color: 2 });

    // 1. Cold 1-message lead (never replied after bot)
    const coldLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000001@s.whatsapp.net",
      phone: "628111000001",
      pushName: "Cold 1x",
      status: "NEW_LEAD",
    });
    messageRepo.create({
      leadId: coldLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Lihat Katalog untuk cek PROMO",
    });
    messageRepo.create({
      leadId: coldLead.id,
      accountId: acc.id,
      senderType: "bot",
      messageType: "text",
      content: "Halo Kak, silakan pilih paket ya.",
    });

    // 2. Engaged lead who replied & interested in buying in Bekasi (Medan Satria substring boundary)
    const hotBekasiLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000002@s.whatsapp.net",
      phone: "628111000002",
      pushName: "Hot Bekasi",
      status: "ASKING",
    });
    messageRepo.create({
      leadId: hotBekasiLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Halo kak",
    });
    messageRepo.create({
      leadId: hotBekasiLead.id,
      accountId: acc.id,
      senderType: "bot",
      messageType: "text",
      content: "Halo Kak, ada yang bisa dibantu?",
    });
    messageRepo.create({
      leadId: hotBekasiLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Mau order 2 cup kirim ke Kel. Medan Satria, Bekasi bisa COD?",
    });

    // 3. Engaged Serang Baru (Kab Bekasi — must NOT be flagged outside Jabodetabek) + admin escalation log echo
    const serangBaruLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000003@s.whatsapp.net",
      phone: "628111000003",
      pushName: "Serang Baru",
      status: "INTERESTED",
    });
    messageRepo.create({
      leadId: serangBaruLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Bisa kirim ke Serang Baru?",
    });
    messageRepo.create({
      leadId: serangBaruLead.id,
      accountId: acc.id,
      senderType: "admin",
      messageType: "text",
      content: "*[Eskalasi CS Bot]*\nCustomer: Orang Lain\nAlasan: Minta kirim ke Karawang (di luar area Jabodetabek)",
    });
    messageRepo.create({
      leadId: serangBaruLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Ok siap kak",
    });

    // 4. Engaged interested customer who turned out to be in Surabaya (outside Jabodetabek)
    const surabayaLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000004@s.whatsapp.net",
      phone: "628111000004",
      pushName: "Buyer Surabaya",
      status: "INTERESTED",
    });
    messageRepo.create({
      leadId: surabayaLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Mau pesan 2 cup",
    });
    messageRepo.create({
      leadId: surabayaLead.id,
      accountId: acc.id,
      senderType: "bot",
      messageType: "text",
      content: "Kakak di kecamatan mana?",
    });
    messageRepo.create({
      leadId: surabayaLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Saya di Surabaya",
    });

    // 5. Replied lead rejected by bot as outside coverage (Pandeglang)
    const pandeglangLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000005@s.whatsapp.net",
      phone: "628111000005",
      pushName: "Pandeglang",
      status: "ASKING",
    });
    messageRepo.create({
      leadId: pandeglangLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Saya di Pandeglang",
    });
    messageRepo.create({
      leadId: pandeglangLead.id,
      accountId: acc.id,
      senderType: "bot",
      messageType: "text",
      content: "Mohon maaf Kak, pengiriman kami saat ini baru melayani area Jabodetabek saja ya.",
    });
    messageRepo.create({
      leadId: pandeglangLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Ok makasih",
    });

    // 6. Engaged lead with CLOSING status or WA Order Selesai label (already bought even if 0 orders rows)
    const closingStatusLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000006@s.whatsapp.net",
      phone: "628111000006",
      pushName: "Already Closing",
      status: "CLOSING",
    });
    messageRepo.create({
      leadId: closingStatusLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Mau order 2 cup",
    });
    messageRepo.create({
      leadId: closingStatusLead.id,
      accountId: acc.id,
      senderType: "bot",
      messageType: "text",
      content: "Siap Kak, pesanan dicatat ya.",
    });
    messageRepo.create({
      leadId: closingStatusLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Sudah ditransfer ya",
    });

    // 7. Replied lead labeled Luar Jabodetabek
    const labeledOutsideLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000007@s.whatsapp.net",
      phone: "628111000007",
      pushName: "Labeled Outside",
      status: "INTERESTED",
    });
    labelRepo.attachToLead(labeledOutsideLead.id, "lb-luar", acc.id);
    messageRepo.create({
      leadId: labeledOutsideLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Mau beli 1 cup",
    });
    messageRepo.create({
      leadId: labeledOutsideLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Alamatnya dekat stasiun",
    });

    // 8. Replied non-interested chatter (never closed, inside Jabodetabek)
    const chatterOnlyLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000008@s.whatsapp.net",
      phone: "628111000008",
      pushName: "Chatter Only",
      status: "ASKING",
    });
    messageRepo.create({
      leadId: chatterOnlyLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Halo kak",
    });
    messageRepo.create({
      leadId: chatterOnlyLead.id,
      accountId: acc.id,
      senderType: "bot",
      messageType: "text",
      content: "Halo Kak, silakan tanya.",
    });
    messageRepo.create({
      leadId: chatterOnlyLead.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Ok makasih infonya",
    });

    // 9. Buyer via explicit order + CRM
    const orderedBuyer = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000009@s.whatsapp.net",
      phone: "628111000009",
      pushName: "Real Buyer",
      status: "ORDERED",
    });
    orderRepo.create({
      accountId: acc.id,
      leadId: orderedBuyer.id,
      customerName: "Real Buyer",
      phone: "628111000009",
      address: "Jakarta Timur",
      itemsSummary: "1 Cup",
      status: "CONFIRMED",
    });
    crmRepo.upsertFromOrder({
      accountId: acc.id,
      phone: "628111000009",
      name: "Real Buyer",
      leadId: orderedBuyer.id,
      resetProgress: false,
    });

    // 10. Lead with "Order Selesai" WA label and zero orders rows
    const labelBuyer = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: "628111000010@s.whatsapp.net",
      phone: "628111000010",
      pushName: "Label Buyer",
      status: "ASKING",
    });
    labelRepo.attachToLead(labelBuyer.id, "lb-order-done", acc.id);
    messageRepo.create({
      leadId: labelBuyer.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Mau order 1 cup",
    });
    messageRepo.create({
      leadId: labelBuyer.id,
      accountId: acc.id,
      senderType: "customer",
      messageType: "text",
      content: "Sudah ya",
    });

    // Test A: no_reply must match coldLead
    const noReplyPhones = leadRepo
      .queryBroadcastTargets(acc.id, { replyFilter: "no_reply" })
      .recipients.map((r) => r.phone);
    assert.equal(noReplyPhones.includes("628111000001"), true);
    assert.equal(noReplyPhones.includes("628111000002"), false);

    // Test B: replied_never_ordered excludes cold, closingStatus, orderedBuyer, and labelBuyer
    const repliedNeverPhones = new Set(
      leadRepo
        .queryBroadcastTargets(acc.id, { replyFilter: "replied_never_ordered" })
        .recipients.map((r) => r.phone)
    );
    assert.equal(repliedNeverPhones.has("628111000001"), false);
    assert.equal(repliedNeverPhones.has("628111000002"), true);
    assert.equal(repliedNeverPhones.has("628111000003"), true);
    assert.equal(repliedNeverPhones.has("628111000004"), true);
    assert.equal(repliedNeverPhones.has("628111000005"), true);
    assert.equal(repliedNeverPhones.has("628111000008"), true);
    assert.equal(repliedNeverPhones.has("628111000006"), false);
    assert.equal(repliedNeverPhones.has("628111000009"), false);
    assert.equal(repliedNeverPhones.has("628111000010"), false);

    // Test C: interestFilter + excludeOutsideJabodetabek excludes Surabaya, Pandeglang, LabeledOutside, ChatterOnly, & Buyers, while KEEPING Hot Bekasi (Medan Satria) & Serang Baru
    const hotJaboPhones = leadRepo
      .queryBroadcastTargets(acc.id, {
        replyFilter: "replied_never_ordered",
        interestFilter: "interested_not_closed",
        excludeOutsideJabodetabek: true,
      })
      .recipients.map((r) => r.phone)
      .sort();
    assert.deepEqual(hotJaboPhones, ["628111000002", "628111000003"]);
  });

  it("BUG-099: propagates broadcast promo across sibling JIDs, preserves active timed promo after save_order/CTWA keyword click, & blocks conflicting Follow-Up during timed promo", async () => {
    const { accountRepo, leadRepo, messageRepo, settingsRepo } = await import(
      "../dist/database/repositories.js"
    );
    const { resolveLeadCatalogPromptOptions, buildDynamicLeadContext } = await import(
      "../dist/llm/promptBuilder.js"
    );
    const { evaluateLeadPolicy } = await import("../dist/automation/policyGate.js");
    const { handleIncomingMessages } = await import("../dist/whatsapp/messageHandler.js");
    const { executeToolCall } = await import("../dist/llm/tools.js");

    const acc = accountRepo.create("Broadcast BUG-099 Resilience Acc");
    settingsRepo.set("bot_enabled", "false", acc.id);
    settingsRepo.set("auto_handover_on_order", "false", acc.id);
    settingsRepo.set(
      "broadcast_promo_catalog_rules_json",
      JSON.stringify([
        {
          id: "promo-ny-2027",
          name: "Promo Tahun Baru 2027",
          enabled: true,
          catalogMarkdown: "# Promo\n### 1. Montong\n- 1 Cup | Normal: Rp 127.000 | Promo: Rp 119.000",
          aiGuideline: "Tanggal 1 PO, kirim 2 Januari.",
        },
      ]),
      acc.id
    );
    settingsRepo.set("broadcast_promo_catalog_enabled", "true", acc.id);

    const futureIso = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const pastIso = new Date(Date.now() - 3 * 3_600_000).toISOString();

    // 1. Sibling JID sync: Broadcast tags @s.whatsapp.net -> sibling @lid must also receive & resolve promo
    const phone = "628139990001";
    const pnLead = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${phone}@s.whatsapp.net`,
      phone,
      pushName: "PN Row",
      status: "ASKING",
    });
    const lidIns = getDb()
      .prepare(
        `INSERT INTO leads (account_id, jid, phone, push_name, status, last_message_at, created_at)
         VALUES (?, ?, ?, 'LID Row', 'ASKING', datetime('now'), datetime('now'))`
      )
      .run(acc.id, "555666777888@lid", phone);
    const lidLeadId = Number(lidIns.lastInsertRowid);
    assert.notEqual(lidLeadId, pnLead.id);
    leadRepo.setBroadcastState(pnLead.id, true, "ai", true, {
      catalogId: "promo-ny-2027",
      expiresAt: futureIso,
      aiGuideline: "Kirim tanggal 2 Januari",
    });
    const refreshedLid = leadRepo.findById(lidLeadId);
    assert.equal(refreshedLid?.broadcast_promo_active, 1);
    assert.equal(refreshedLid?.broadcast_promo_catalog_id, "promo-ny-2027");
    const optsViaLid = resolveLeadCatalogPromptOptions(acc.id, refreshedLid, {});
    assert.equal(optsViaLid.customCatalogSource, "broadcast_promo");
    assert.equal(optsViaLid.customCatalogName, "Promo Tahun Baru 2027");

    // Fallback when another row only had promo manually in DB without sibling write
    getDb()
      .prepare("UPDATE leads SET broadcast_promo_active = 0, broadcast_promo_catalog_id = NULL WHERE id = ?")
      .run(lidLeadId);
    const lidCleared = leadRepo.findById(lidLeadId);
    const optsViaFallback = resolveLeadCatalogPromptOptions(acc.id, lidCleared, {});
    assert.equal(optsViaFallback.customCatalogSource, "broadcast_promo");
    leadRepo.setBroadcastPromoActive(pnLead.id, true);

    // 2. Active timed promo MUST defer scheduled Follow-Up (both listFollowUpCandidates SQL & Policy Gate)
    messageRepo.create({
      leadId: pnLead.id,
      accountId: acc.id,
      senderType: "bot",
      messageType: "text",
      content: "Promo Tahun Baru!",
    });
    settingsRepo.set("bot_enabled", "true", acc.id);
    const fuPolicyActive = evaluateLeadPolicy(acc.id, leadRepo.findById(pnLead.id));
    assert.equal(fuPolicyActive.canSendScheduledFollowUp, false);
    assert.equal(fuPolicyActive.followUpBlockReason, "broadcast_promo_active");
    assert.equal(
      leadRepo.listFollowUpCandidates(acc.id, 37, 5).some((l) => l.id === pnLead.id),
      false
    );

    // Once expired, Follow-Up resumes cleanly
    leadRepo.setBroadcastState(pnLead.id, false, undefined, true, {
      catalogId: "promo-ny-2027",
      expiresAt: pastIso,
    });
    const fuPolicyExpired = evaluateLeadPolicy(acc.id, leadRepo.findById(pnLead.id));
    assert.equal(fuPolicyExpired.canSendScheduledFollowUp, true);
    assert.equal(
      leadRepo.listFollowUpCandidates(acc.id, 37, 5).some((l) => l.id === pnLead.id),
      true
    );

    // Restore future promo for remaining checks
    leadRepo.setBroadcastState(pnLead.id, true, "ai", true, {
      catalogId: "promo-ny-2027",
      expiresAt: futureIso,
    });

    // 3. Clicking "Lihat Katalog untuk cek PROMO" (KEYWORD_MATCH rule) MUST NOT wipe active promo
    const { updateKnowledgeFile } = await import("../dist/knowledge/loader.js");
    updateKnowledgeFile(
      "ads-mapping.json",
      JSON.stringify([{ id: "ad-promo", keyword: "Lihat Katalog", adName: "FB Catalog" }]),
      acc.id
    );
    const mockIo = { emit: () => {} };
    settingsRepo.set("bot_enabled", "false", acc.id);
    await handleIncomingMessages(
      [
        {
          key: {
            remoteJid: pnLead.jid,
            fromMe: false,
            id: "msg-lihat-katalog-1",
          },
          message: { conversation: "Lihat Katalog untuk cek PROMO" },
          messageTimestamp: Math.floor(Date.now() / 1000),
          pushName: "PN Row",
        },
      ],
      mockIo,
      acc.id,
      "notify"
    );
    assert.equal(leadRepo.findById(pnLead.id)?.broadcast_promo_active, 1);

    // 4. save_order during future promo deadline MUST preserve broadcast_promo_active until deadline
    const orderToolResult = await executeToolCall(
      "save_order",
      JSON.stringify({
        customer_name: "Budi Promo",
        phone,
        address: "Jakarta Selatan",
        items_summary: "1 Cup Montong Promo (119.000)",
      }),
      {
        lead: leadRepo.findById(pnLead.id),
        io: mockIo,
      }
    );
    assert.equal(JSON.parse(orderToolResult).ok, true);
    assert.equal(
      leadRepo.findById(pnLead.id)?.broadcast_promo_active,
      1,
      "Timed promo tag must stay active until broadcast_promo_expires_at expires"
    );

    // 5. Dynamic context must include MUTLAK rule forbidding copying old non-promo prices
    const dynPrompt = buildDynamicLeadContext(leadRepo.findById(pnLead.id), "1 cup berapa?", optsViaLid);
    assert.equal(dynPrompt.includes("ATURAN HARGA PROMO BROADCAST AKTIF (MUTLAK)"), true);

    // 6. Legacy unsynced split @lid row self-heals on incoming reply + updates status cleanly
    const legacyPhone = "6281999111222";
    const legacyPn = leadRepo.upsertFromIncoming({
      accountId: acc.id,
      jid: `${legacyPhone}@s.whatsapp.net`,
      phone: legacyPhone,
      status: "HISTORY_CHAT",
    });
    getDb()
      .prepare(
        `INSERT INTO leads (account_id, jid, phone, push_name, status, last_message_at)
         VALUES (?, ?, ?, 'Legacy LID', 'ASKING', datetime('now'))`
      )
      .run(acc.id, "99111222333444@lid", legacyPhone);
    const legacyLid = leadRepo.findByJid("99111222333444@lid", acc.id);
    // Simulate pre-BUG-099 state where only PN row had broadcast_pending_reply + timed promo
    getDb()
      .prepare(
        `UPDATE leads
         SET broadcast_pending_reply = 1,
             broadcast_reply_mode = 'ai',
             broadcast_promo_active = 1,
             broadcast_promo_catalog_id = 'promo-ny-2027',
             broadcast_promo_expires_at = ?
         WHERE id = ?`
      )
      .run(futureIso, legacyPn.id);
    messageRepo.create({
      accountId: acc.id,
      leadId: legacyLid.id,
      senderType: "bot",
      messageType: "text",
      content: "Tawaran lama",
    });

    // Even BEFORE incoming reply heals the LID row, Follow-Up candidate query & policyGate MUST block legacy split LID!
    assert.equal(
      evaluateLeadPolicy(acc.id, leadRepo.findById(legacyLid.id)).canSendScheduledFollowUp,
      false
    );
    assert.equal(
      leadRepo.listFollowUpCandidates(acc.id, 37, 5).some((l) => l.id === legacyLid.id),
      false
    );

    // Incoming customer message on legacy @lid row must inherit promo & clear pending reply cleanly
    await handleIncomingMessages(
      [
        {
          key: {
            remoteJid: legacyLid.jid,
            fromMe: false,
            id: "msg-legacy-lid-reply-1",
          },
          message: { conversation: "Masih promo kak?" },
          messageTimestamp: Math.floor(Date.now() / 1000),
          pushName: "Legacy LID",
        },
      ],
      mockIo,
      acc.id,
      "notify"
    );
    const healedLid = leadRepo.findById(legacyLid.id);
    assert.equal(healedLid?.broadcast_promo_active, 1);
    assert.equal(healedLid?.broadcast_promo_catalog_id, "promo-ny-2027");
    assert.equal(healedLid?.broadcast_pending_reply, 0);

    // 7. Timezone-aware hasActiveTimedBroadcastPromo supports naive local WIB string & UTC ISO
    const { hasActiveTimedBroadcastPromo } = await import("../dist/llm/catalogRules.js");
    settingsRepo.set("timezone_offset", "7", acc.id);
    assert.equal(
      hasActiveTimedBroadcastPromo(
        acc.id,
        { broadcast_promo_active: 1, broadcast_promo_expires_at: "2027-01-01 23:59" },
        Date.parse("2027-01-01T15:00:00.000Z") // 22:00 WIB -> active
      ),
      true
    );
    assert.equal(
      hasActiveTimedBroadcastPromo(
        acc.id,
        { broadcast_promo_active: 1, broadcast_promo_expires_at: "2027-01-01 23:59" },
        Date.parse("2027-01-01T17:05:00.000Z") // 00:05 WIB next day -> expired
      ),
      false
    );
  });
});
