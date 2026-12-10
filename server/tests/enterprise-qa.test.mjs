import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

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

    // Reconcile with empty snapshot prunes label & unenrolls from CRM
    const reconciled = labelRepo.reconcileAccountChatLabels(tempAccountId, new Set());
    assert.equal(reconciled.removedChatLabels, 2);
    assert.equal(reconciled.crmUnenrolled, true);
    assert.equal(crmRepo.list({ accountId: tempAccountId }).length, 0);
  });
});
