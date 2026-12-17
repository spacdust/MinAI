import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "minai-switch-e2e-"));
process.env.DB_PATH = path.join(tmpDir, "switch-e2e.db");
process.env.ACTIVITY_LOGS_DIR = path.join(tmpDir, "logs");

const serverDir = path.resolve(import.meta.dirname, "..");
const distDir = path.join(serverDir, "dist");

const dbMod = await import(pathToFileURL(path.join(distDir, "database", "db.js")).href);
const repoMod = await import(pathToFileURL(path.join(distDir, "database", "repositories.js")).href);
const knowledgeMod = await import(pathToFileURL(path.join(distDir, "knowledge", "loader.js")).href);
const deepseekMod = await import(pathToFileURL(path.join(distDir, "llm", "deepseek.js")).href);
const handlerMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "messageHandler.js")).href);
const followUpMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "followUpScheduler.js")).href);
const crmSchedMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "crmScheduler.js")).href);
const clientMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "client.js")).href);
const activityMod = await import(pathToFileURL(path.join(distDir, "utils", "activityLogger.js")).href);

const { initDatabase } = dbMod;
const { accountRepo, crmRepo, labelRepo, leadRepo, orderRepo, settingsRepo } = repoMod;
const { loadKnowledge } = knowledgeMod;
const { processCustomerMessage } = deepseekMod;
const { handleIncomingMessages, registerMessageProcessor } = handlerMod;
const { isEligibleForScheduledFollowUp } = followUpMod;
const { sendCrmLayerToContact } = crmSchedMod;
const { setOutboundTestTransport } = clientMod;
const { flushActivityLogs, queryActivityLogs } = activityMod;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForCount(getter, expected, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (getter() >= expected) return;
    await sleep(25);
  }
}

function makeWaTextMessage(phoneOrJid, text, id, extra = {}) {
  const jid = phoneOrJid.includes("@") ? phoneOrJid : `${phoneOrJid}@s.whatsapp.net`;
  return {
    key: {
      remoteJid: jid,
      fromMe: false,
      id,
      ...(extra.participant ? { participant: extra.participant } : {}),
    },
    pushName: extra.pushName ?? `User ${phoneOrJid}`,
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: {
      conversation: text,
    },
  };
}

describe("MinAI End-to-End & Stress Switch Isolation Suite (AI Akuisisi vs AI CRM)", () => {
  let mockLlmServer;
  let mockLlmBaseUrl = "";
  const llmRequests = [];
  const emittedEvents = [];
  const sentWaMessages = [];
  const mockIo = {
    emit(event, payload) {
      emittedEvents.push({ event, payload });
    },
  };

  before(async () => {
    mockLlmServer = http.createServer((req, res) => {
      if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
        res.writeHead(404);
        res.end();
        return;
      }
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const sysPrompt = messages
          .filter((m) => m.role === "system")
          .map((m) => String(m.content ?? ""))
          .join("\n");
        const phoneMatch = sysPrompt.match(/Nomor WA:\s*(\S+)/);
        const userText = messages
          .filter((m) => m.role === "user")
          .map((m) => String(m.content ?? ""))
          .join("\n");

        const hasToolMsg = messages.some((m) => m.role === "tool");
        const shouldSaveOrder = userText.includes("TRIGGER_SAVE_ORDER") && !hasToolMsg;

        llmRequests.push({
          phone: phoneMatch?.[1] ?? "",
          sysPrompt,
          userText,
          isCrmPrompt: sysPrompt.includes("ATURAN KHUSUS PELANGGAN CRM / AFTER-SALES (WAJIB)"),
          isAcqPrompt: sysPrompt.includes("CLOSING EFEKTIF"),
        });

        res.writeHead(200, { "Content-Type": "application/json" });
        if (shouldSaveOrder) {
          res.end(
            JSON.stringify({
              id: `chatcmpl-e2e-${llmRequests.length}`,
              choices: [
                {
                  index: 0,
                  finish_reason: "tool_calls",
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: `call_order_${llmRequests.length}`,
                        type: "function",
                        function: {
                          name: "save_order",
                          arguments: JSON.stringify({
                            customer_name: "Budi Closing",
                            address: "Jl Merdeka No 9 Depok",
                            items_summary: "2 Cup Montong",
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
              usage: { total_tokens: 35 },
            })
          );
          return;
        }

        res.end(
          JSON.stringify({
            id: `chatcmpl-e2e-${llmRequests.length}`,
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: hasToolMsg
                    ? "Terima kasih Kak Budi, pesanan sudah kami catat ya!"
                    : "Halo Kak 😊 Baik, siap dibantu ya.",
                },
              },
            ],
            usage: { total_tokens: 42 },
          })
        );
      });
    });

    await new Promise((resolve) => {
      mockLlmServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = mockLlmServer.address();
    mockLlmBaseUrl = `http://127.0.0.1:${addr.port}/v1`;

    initDatabase();
    loadKnowledge();
    registerMessageProcessor((payload, io) => processCustomerMessage(payload, io));
    setOutboundTestTransport((msg) => {
      sentWaMessages.push(msg);
      return `e2e-wa-${sentWaMessages.length}`;
    });

    settingsRepo.set("llm_api_key", "sk-e2e-mock-key", 1);
    settingsRepo.set("llm_base_url", mockLlmBaseUrl, 1);
    settingsRepo.set("llm_model", "deepseek-chat", 1);
    settingsRepo.set("debounce_ms", "15", 1);
  });

  after(async () => {
    setOutboundTestTransport(null);
    await new Promise((resolve) => mockLlmServer.close(() => resolve()));
    try {
      dbMod.getDb().close();
    } catch {}
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it("isolates live incoming WA chats across Akuisisi OFF/CRM ON, Akuisisi ON/CRM OFF, mid-debounce races, & auto_crm_require_label transitions", async () => {
    const accId = accountRepo.create("Switch E2E Isolated").id;
    settingsRepo.set("debounce_ms", "15", accId);
    settingsRepo.set("auto_crm_escalate_on_reply", "true", accId);
    settingsRepo.set("auto_crm_resume_ai", "true", accId);

    const acqPhone = "628110001001";
    const crmPhone = "628110001002";

    const acqLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${acqPhone}@s.whatsapp.net`,
      phone: acqPhone,
      pushName: "Lead Akuisisi E2E",
    });
    const crmLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${crmPhone}@s.whatsapp.net`,
      phone: crmPhone,
      pushName: "Pelanggan CRM E2E",
    });
    crmRepo.upsertFromOrder({
      accountId: accId,
      leadId: crmLead.id,
      phone: crmPhone,
      name: "Pelanggan CRM E2E",
    });
    // Simulate post-CRM layer #1 active state (is_paused = 0)
    leadRepo.setPaused(crmLead.id, false);

    // 1. Akuisisi OFF, CRM AI ON
    llmRequests.length = 0;
    settingsRepo.set("bot_enabled", "false", accId);
    settingsRepo.set("crm_ai_enabled", "true", accId);

    await handleIncomingMessages(
      [makeWaTextMessage(acqPhone, "Cek harga duriannya kak", "e2e-msg-1")],
      mockIo,
      accId,
      "notify"
    );
    await handleIncomingMessages(
      [makeWaTextMessage(crmPhone, "Alhamdulillah puas ni. Makasi y", "e2e-msg-2")],
      mockIo,
      accId,
      "notify"
    );
    await waitForCount(() => llmRequests.length, 1, 2000);
    await sleep(60);

    assert.equal(llmRequests.length, 1, "Only CRM lead may reach LLM when Akuisisi is OFF");
    assert.equal(llmRequests[0].phone, crmPhone);
    assert.equal(llmRequests[0].isCrmPrompt, true);
    assert.equal(llmRequests[0].isAcqPrompt, false);

    // 2. Akuisisi ON, CRM AI OFF -> Acq gets FB prompt, CRM escalates to CRM_NEED_HUMAN with 0 LLM calls
    llmRequests.length = 0;
    emittedEvents.length = 0;
    settingsRepo.set("bot_enabled", "true", accId);
    settingsRepo.set("crm_ai_enabled", "false", accId);

    await handleIncomingMessages(
      [makeWaTextMessage(acqPhone, "Mau tanya varian cup kak", "e2e-msg-3")],
      mockIo,
      accId,
      "notify"
    );
    await handleIncomingMessages(
      [makeWaTextMessage(crmPhone, "Mau pesan lagi dong", "e2e-msg-4")],
      mockIo,
      accId,
      "notify"
    );
    await waitForCount(() => llmRequests.length, 1, 2000);
    await sleep(60);

    assert.equal(llmRequests.length, 1, "Only Acq lead may reach LLM when AI CRM is OFF");
    assert.equal(llmRequests[0].phone, acqPhone);
    assert.equal(llmRequests[0].isAcqPrompt, true);
    assert.equal(llmRequests[0].isCrmPrompt, false);
    assert.equal(leadRepo.findById(crmLead.id)?.status, "CRM_NEED_HUMAN");
    assert.equal(
      emittedEvents.some((e) => e.event === "bot:escalation" && e.payload?.phone === crmPhone),
      true
    );

    // Verify CRM scheduler does NOT unpause when crm_ai_enabled=false even if auto_crm_resume_ai=true
    const crmRow = crmRepo.findByPhone(crmPhone, accId);
    leadRepo.updateStatus(crmLead.id, "ORDERED");
    leadRepo.setPaused(crmLead.id, true);
    await sendCrmLayerToContact(
      crmRow.id,
      0,
      { id: "c1", delayDays: 1, mode: "manual", message: "Halo {nama}" },
      mockIo
    ).catch(() => {});
    // Even if WhatsApp wasn't connected (throws before markCrmSent), ensure non-paused CRM state respects crm_ai_enabled
    assert.equal(leadRepo.findById(crmLead.id)?.is_paused, 1);

    // 3. Mid-debounce race test (debounce_ms = 120ms; flip switch OFF at 30ms before timer fires)
    llmRequests.length = 0;
    settingsRepo.set("debounce_ms", "120", accId);
    settingsRepo.set("bot_enabled", "true", accId);
    settingsRepo.set("crm_ai_enabled", "true", accId);
    leadRepo.updateStatus(crmLead.id, "ORDERED");
    leadRepo.setPaused(crmLead.id, false);
    leadRepo.setPaused(acqLead.id, false);

    await handleIncomingMessages(
      [
        makeWaTextMessage(acqPhone, "Halo kak", "e2e-race-1"),
        makeWaTextMessage(crmPhone, "Mantap duriannya", "e2e-race-2"),
      ],
      mockIo,
      accId,
      "notify"
    );
    await sleep(30);
    // Admin turns BOTH OFF mid-debounce
    settingsRepo.set("bot_enabled", "false", accId);
    settingsRepo.set("crm_ai_enabled", "false", accId);
    await sleep(220);
    assert.equal(llmRequests.length, 0, "Mid-debounce toggle OFF must abort before any LLM API call");

    // 4. auto_crm_require_label dynamic transition
    llmRequests.length = 0;
    settingsRepo.set("debounce_ms", "15", accId);
    settingsRepo.set("auto_crm_require_label", "Order Selesai", accId);
    settingsRepo.set("bot_enabled", "false", accId);
    settingsRepo.set("crm_ai_enabled", "true", accId);

    const transPhone = "628110001003";
    const transLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${transPhone}@s.whatsapp.net`,
      phone: transPhone,
      pushName: "Transition Customer",
    });
    orderRepo.create({
      accountId: accId,
      leadId: transLead.id,
      customerName: "Transition Customer",
      phone: transPhone,
      address: "Jl Sudirman 10",
      itemsSummary: "2 Cup",
    });
    // Without "Order Selesai" label -> governed by AI Akuisisi (OFF) -> 0 LLM calls
    await handleIncomingMessages(
      [makeWaTextMessage(transPhone, "Min stok aman?", "e2e-trans-1")],
      mockIo,
      accId,
      "notify"
    );
    await sleep(80);
    assert.equal(llmRequests.length, 0, "Unlabeled order lead must respect AI Akuisisi (OFF)");

    // Attach "Order Selesai" label -> immediately governed by AI CRM (ON)
    const lbl = labelRepo.upsert({
      accountId: accId,
      id: "lbl-order-selesai",
      name: "Order Selesai",
      color: 1,
    });
    labelRepo.attachToLead(transLead.id, lbl.id, accId);
    crmRepo.enrollOnTriggerLabel(leadRepo.findById(transLead.id), "Order Selesai");
    await handleIncomingMessages(
      [makeWaTextMessage(transPhone, "Enak banget duriannya!", "e2e-trans-2")],
      mockIo,
      accId,
      "notify"
    );
    await waitForCount(() => llmRequests.length, 1, 2000);
    assert.equal(llmRequests.length, 1, "Labeled CRM lead must immediately follow AI CRM (ON)");
    assert.equal(llmRequests[0].phone, transPhone);
    assert.equal(llmRequests[0].isCrmPrompt, true);
  });

  it("handles 200 concurrent mixed WhatsApp messages (Acq, CRM, WHITELIST, Groups) across 2 accounts with zero switch leakage", async () => {
    const acc1 = accountRepo.create("Stress Switch Acc 1").id;
    const acc2 = accountRepo.create("Stress Switch Acc 2").id;

    // Acc 1: Akuisisi OFF, AI CRM ON
    settingsRepo.set("bot_enabled", "false", acc1);
    settingsRepo.set("crm_ai_enabled", "true", acc1);
    settingsRepo.set("debounce_ms", "10", acc1);
    settingsRepo.set("auto_crm_escalate_on_reply", "false", acc1);

    // Acc 2: Akuisisi ON, AI CRM OFF
    settingsRepo.set("bot_enabled", "true", acc2);
    settingsRepo.set("crm_ai_enabled", "false", acc2);
    settingsRepo.set("debounce_ms", "10", acc2);
    settingsRepo.set("auto_crm_escalate_on_reply", "false", acc2);

    const acc1ExpectedPhones = new Set();
    const acc2ExpectedPhones = new Set();
    const forbiddenPhones = new Set();

    const seedMixedForAccount = (accountId, prefix, expectAcq, expectCrm) => {
      const batch = [];
      for (let i = 0; i < 25; i++) {
        // 25 Acquisition Leads
        const acqP = `6289${prefix}1${String(i).padStart(4, "0")}`;
        leadRepo.upsertFromIncoming({ accountId, jid: `${acqP}@s.whatsapp.net`, phone: acqP });
        if (expectAcq) acc2ExpectedPhones.add(acqP);
        else forbiddenPhones.add(acqP);
        batch.push(makeWaTextMessage(acqP, `Tanya harga ${i}`, `st-${accountId}-acq-${i}`));

        // 25 CRM Customers (is_paused = 0 to prove switch alone protects them!)
        const crmP = `6289${prefix}2${String(i).padStart(4, "0")}`;
        const crmL = leadRepo.upsertFromIncoming({ accountId, jid: `${crmP}@s.whatsapp.net`, phone: crmP });
        crmRepo.upsertFromOrder({ accountId, leadId: crmL.id, phone: crmP, name: `CRM ${i}` });
        leadRepo.setPaused(crmL.id, false);
        assert.equal(
          isEligibleForScheduledFollowUp(leadRepo.findById(crmL.id), accountId, true),
          false,
          "CRM contact must never enter Follow-Up eligibility"
        );
        if (expectCrm) acc1ExpectedPhones.add(crmP);
        else forbiddenPhones.add(crmP);
        batch.push(makeWaTextMessage(crmP, `Testimoni puas ${i}`, `st-${accountId}-crm-${i}`));

        // 25 Whitelist Contacts
        const wlP = `6289${prefix}3${String(i).padStart(4, "0")}`;
        leadRepo.upsertFromIncoming({ accountId, jid: `${wlP}@s.whatsapp.net`, phone: wlP, status: "WHITELIST" });
        forbiddenPhones.add(wlP);
        batch.push(makeWaTextMessage(wlP, `Chat pribadi ${i}`, `st-${accountId}-wl-${i}`));

        // 25 WhatsApp Groups
        const grpJ = `120363000${prefix}${String(i).padStart(4, "0")}@g.us`;
        forbiddenPhones.add(grpJ.split("@")[0]);
        batch.push(
          makeWaTextMessage(grpJ, `Info kurir ${i}`, `st-${accountId}-grp-${i}`, {
            participant: "628123450000@s.whatsapp.net",
          })
        );
      }
      return batch;
    };

    const msgsAcc1 = seedMixedForAccount(acc1, "11", false, true);
    const msgsAcc2 = seedMixedForAccount(acc2, "22", true, false);
    assert.equal(msgsAcc1.length + msgsAcc2.length, 200);

    llmRequests.length = 0;
    sentWaMessages.length = 0;
    await Promise.all([
      handleIncomingMessages(msgsAcc1, mockIo, acc1, "notify"),
      handleIncomingMessages(msgsAcc2, mockIo, acc2, "notify"),
    ]);

    // Expected: 25 Acc1 CRM + 25 Acc2 Acq = 50 total LLM calls & 50 WA replies; 150 blocked cleanly
    await waitForCount(() => sentWaMessages.length, 50, 8000);
    await sleep(120);

    assert.equal(llmRequests.length, 50, `Expected exactly 50 LLM calls out of 200, got ${llmRequests.length}`);
    for (const call of llmRequests) {
      assert.equal(forbiddenPhones.has(call.phone), false, `Leak detected for phone ${call.phone}`);
      if (acc1ExpectedPhones.has(call.phone)) {
        assert.equal(call.isCrmPrompt, true, `Acc1 CRM ${call.phone} must receive CRM After-Sales prompt`);
      } else if (acc2ExpectedPhones.has(call.phone)) {
        assert.equal(call.isAcqPrompt, true, `Acc2 Acq ${call.phone} must receive Acquisition prompt`);
      } else {
        assert.fail(`Unexpected LLM call phone: ${call.phone}`);
      }
    }

    const deliveredPhones = new Set(sentWaMessages.map((m) => m.jid.split("@")[0]));
    assert.equal(deliveredPhones.size, 50, "Expected exactly 50 unique WA recipients");
    for (const m of sentWaMessages) {
      const p = m.jid.split("@")[0];
      assert.equal(forbiddenPhones.has(p), false, `Outbound WA leak to forbidden phone ${p}`);
      assert.equal(m.channel, "ai_reply");
    }
  });

  it("preserves save_order closing confirmation when AI Akuisisi is ON & AI CRM is OFF ([BUG-068]), and resolves multi-LID CRM labels", async () => {
    const accId = accountRepo.create("Order Transition + Multi-LID").id;
    settingsRepo.set("debounce_ms", "15", accId);
    settingsRepo.set("bot_enabled", "true", accId);
    settingsRepo.set("crm_ai_enabled", "false", accId);
    settingsRepo.set("auto_crm_require_label", "", accId);
    settingsRepo.set("auto_handover_on_order", "false", accId);
    settingsRepo.set("auto_crm_escalate_on_reply", "false", accId);

    // 1. Acquisition lead places order -> becomes CRM immediately (no required label).
    // Closing turn confirmation MUST still attempt WA delivery (not silently aborted),
    // and the VERY NEXT message from this customer MUST be blocked by AI CRM = OFF.
    const buyerPhone = "6287712345601";
    const buyerLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${buyerPhone}@s.whatsapp.net`,
      phone: buyerPhone,
      pushName: "Budi Closing",
    });

    llmRequests.length = 0;
    sentWaMessages.length = 0;
    await handleIncomingMessages(
      [makeWaTextMessage(buyerPhone, "TRIGGER_SAVE_ORDER", "bug068-order-1")],
      mockIo,
      accId,
      "notify"
    );
    await waitForCount(() => sentWaMessages.length, 1, 3000);
    await sleep(80);

    // Round 1 (tool_call) + Round 2 (closing text generation) both executed
    assert.equal(llmRequests.length, 2);
    assert.equal(llmRequests[0].isAcqPrompt, true);
    assert.equal(orderRepo.countForLead(buyerLead.id), 1);
    assert.equal(crmRepo.isCrmLead(buyerLead.id, buyerPhone, accId), true);

    // Verify actual outbound closing WA message WAS delivered to buyer rather than silently aborted
    assert.equal(sentWaMessages.length, 1);
    assert.equal(sentWaMessages[0].jid, `${buyerPhone}@s.whatsapp.net`);
    assert.equal(sentWaMessages[0].channel, "ai_reply");
    assert.equal(
      String(sentWaMessages[0].text || "").includes("pesanan sudah kami catat"),
      true
    );

    // Next chat from same customer (even though is_paused=0 & bot_enabled=true) MUST now be blocked by crm_ai_enabled=false
    llmRequests.length = 0;
    sentWaMessages.length = 0;
    await handleIncomingMessages(
      [makeWaTextMessage(buyerPhone, "Oke ditunggu ya min!", "bug068-next-msg")],
      mockIo,
      accId,
      "notify"
    );
    await sleep(90);
    assert.equal(llmRequests.length, 0, "Subsequent message after save_order must be governed by AI CRM (OFF)");
    assert.equal(sentWaMessages.length, 0);
    await flushActivityLogs(accId);
    void queryActivityLogs;

    // 2. Multi-LID consistency: trigger label attached to primary phone lead must protect secondary @lid lead for same phone
    settingsRepo.set("auto_crm_require_label", "Order Selesai", accId);
    const sharedPhone = "6287712345602";
    const pnLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${sharedPhone}@s.whatsapp.net`,
      phone: sharedPhone,
      pushName: "Multi LID Primary",
    });
    const lidLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "12345678901234@lid",
      phone: sharedPhone,
      pushName: "Multi LID Secondary",
    });
    const selesaiLbl = labelRepo.upsert({
      accountId: accId,
      id: "lbl-selesai-multilid",
      name: "Order Selesai",
      color: 2,
    });
    labelRepo.attachToLead(pnLead.id, selesaiLbl.id, accId);
    crmRepo.enrollOnTriggerLabel(pnLead, "Order Selesai");

    assert.equal(crmRepo.isCrmLead(pnLead.id, sharedPhone, accId), true);
    assert.equal(
      crmRepo.isCrmLead(lidLead.id, sharedPhone, accId),
      true,
      "Secondary LID lead sharing same phone/CRM contact must be recognized as CRM lead"
    );
  });
});
