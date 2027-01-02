import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "minai-matrix-"));
process.env.DB_PATH = path.join(tmpDir, "matrix.db");
process.env.ACTIVITY_LOGS_DIR = path.join(tmpDir, "logs");

const serverDir = path.resolve(import.meta.dirname, "..");
const distDir = path.join(serverDir, "dist");

const dbMod = await import(pathToFileURL(path.join(distDir, "database", "db.js")).href);
const repoMod = await import(pathToFileURL(path.join(distDir, "database", "repositories.js")).href);
const policyMod = await import(pathToFileURL(path.join(distDir, "automation", "policyGate.js")).href);
const clientMod = await import(pathToFileURL(path.join(distDir, "whatsapp", "client.js")).href);
const activityMod = await import(pathToFileURL(path.join(distDir, "utils", "activityLogger.js")).href);

const { initDatabase } = dbMod;
const { accountRepo, crmRepo, labelRepo, leadRepo, orderRepo, settingsRepo } = repoMod;
const { evaluateLeadPolicy, PolicyBlockedError } = policyMod;
const { sendWhatsAppText, setOutboundTestTransport } = clientMod;
const { flushActivityLogs, queryActivityLogs } = activityMod;

describe("MinAI Exhaustive State-Matrix & Fail-Safe Policy Gate Suite", () => {
  const sentWaMessages = [];

  before(() => {
    initDatabase();
    setOutboundTestTransport((msg) => {
      sentWaMessages.push(msg);
      return `mock-wa-${sentWaMessages.length}`;
    });
  });

  after(() => {
    setOutboundTestTransport(null);
    try {
      dbMod.getDb().close();
    } catch {}
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it("evaluates all 640 combinations (switches x pause x require_label x 10 archetypes) with zero policy drift", () => {
    const accId = accountRepo.create("Matrix Account").id;

    // Provision trigger label "Order Selesai"
    const triggerLabel = labelRepo.upsert({
      accountId: accId,
      id: "lbl-matrix-selesai",
      name: "Order Selesai",
      color: 2,
    });

    const mkPhone = (idx) => `6285500010${String(idx).padStart(2, "0")}`;

    // 1. NEW_LEAD (Acquisition)
    const acqLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${mkPhone(1)}@s.whatsapp.net`,
      phone: mkPhone(1),
    });

    // 2. ORDER_UNLABELED (Ordered, enrolled while requireLabel="" OR before trigger label attached)
    const orderUnlabeled = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${mkPhone(2)}@s.whatsapp.net`,
      phone: mkPhone(2),
    });
    orderRepo.create({
      accountId: accId,
      leadId: orderUnlabeled.id,
      customerName: "Order Unlabeled",
      phone: mkPhone(2),
      address: "Jl Test 2",
      itemsSummary: "1 Cup",
    });
    crmRepo.upsertFromOrder({
      accountId: accId,
      leadId: orderUnlabeled.id,
      phone: mkPhone(2),
      name: "Order Unlabeled",
      respectRequireLabel: false,
    });
    leadRepo.updateStatus(orderUnlabeled.id, "ORDERED");

    // 3. CRM_LABELED (Ordered + "Order Selesai" label attached)
    const crmLabeled = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${mkPhone(3)}@s.whatsapp.net`,
      phone: mkPhone(3),
    });
    orderRepo.create({
      accountId: accId,
      leadId: crmLabeled.id,
      customerName: "CRM Labeled",
      phone: mkPhone(3),
      address: "Jl Test 3",
      itemsSummary: "2 Cup",
    });
    crmRepo.upsertFromOrder({
      accountId: accId,
      leadId: crmLabeled.id,
      phone: mkPhone(3),
      name: "CRM Labeled",
      respectRequireLabel: false,
    });
    labelRepo.attachToLead(crmLabeled.id, triggerLabel.id, accId);
    leadRepo.updateStatus(crmLabeled.id, "ORDERED");

    // 4. CRM_MANUAL (imported/manual CRM contact, even if lead status is ASKING)
    const crmManual = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${mkPhone(4)}@s.whatsapp.net`,
      phone: mkPhone(4),
    });
    leadRepo.updateStatus(crmManual.id, "ASKING");
    crmRepo.upsertBulk([{ phone: mkPhone(4), name: "CRM Manual" }], "manual", accId);

    // 5. CRM_PAUSED (CRM labeled, crm_enabled = 0)
    const crmPaused = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${mkPhone(5)}@s.whatsapp.net`,
      phone: mkPhone(5),
    });
    crmRepo.upsertFromOrder({
      accountId: accId,
      leadId: crmPaused.id,
      phone: mkPhone(5),
      name: "CRM Paused",
      respectRequireLabel: false,
    });
    labelRepo.attachToLead(crmPaused.id, triggerLabel.id, accId);
    const crmPausedRow = crmRepo.findByPhone(mkPhone(5), accId);
    crmRepo.update(crmPausedRow.id, { crm_enabled: false });
    leadRepo.updateStatus(crmPaused.id, "ORDERED");

    // 6. NEED_HUMAN (Acquisition escalated)
    const acqHuman = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${mkPhone(6)}@s.whatsapp.net`,
      phone: mkPhone(6),
    });
    leadRepo.updateStatus(acqHuman.id, "NEED_HUMAN");

    // 7. CRM_NEED_HUMAN (CRM escalated)
    const crmHuman = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${mkPhone(7)}@s.whatsapp.net`,
      phone: mkPhone(7),
    });
    crmRepo.upsertFromOrder({
      accountId: accId,
      leadId: crmHuman.id,
      phone: mkPhone(7),
      name: "CRM Human",
      respectRequireLabel: false,
    });
    labelRepo.attachToLead(crmHuman.id, triggerLabel.id, accId);
    leadRepo.updateStatus(crmHuman.id, "CRM_NEED_HUMAN");

    // 8. WHITELIST_WITH_CRM (Even if stale crm_contacts row exists, WHITELIST overrides EVERYTHING)
    const wlLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${mkPhone(8)}@s.whatsapp.net`,
      phone: mkPhone(8),
    });
    crmRepo.upsertBulk([{ phone: mkPhone(8), name: "WL Stale CRM" }], "manual", accId);
    leadRepo.updateStatus(wlLead.id, "WHITELIST");

    // 9. GROUP_CHAT (@g.us)
    const groupLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "1203639990001@g.us",
      phone: "1203639990001",
      status: "WHITELIST",
    });

    // 10. MULTI_LID_CRM (Secondary @lid sharing phone with labeled primary CRM lead #3)
    const multiLidLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: "99887766554433@lid",
      phone: mkPhone(3),
    });
    leadRepo.updateStatus(multiLidLead.id, "ORDERED");

    // 11. CLOSING_WITH_ORDER (New order recorded -> CLOSING status, PENDING order, no Order Selesai label yet)
    const closingOrderLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${mkPhone(11)}@s.whatsapp.net`,
      phone: mkPhone(11),
    });
    orderRepo.create({
      accountId: accId,
      leadId: closingOrderLead.id,
      customerName: "Closing Order",
      phone: mkPhone(11),
      address: "Jl Test 11",
      itemsSummary: "2 Cup",
    });
    crmRepo.upsertFromOrder({
      accountId: accId,
      leadId: closingOrderLead.id,
      phone: mkPhone(11),
      name: "Closing Order",
      respectRequireLabel: false,
    });
    leadRepo.updateStatus(closingOrderLead.id, "CLOSING");

    const archetypes = [
      { key: "NEW_LEAD", id: acqLead.id },
      { key: "ORDER_UNLABELED", id: orderUnlabeled.id },
      { key: "CRM_LABELED", id: crmLabeled.id },
      { key: "CRM_MANUAL", id: crmManual.id },
      { key: "CRM_PAUSED", id: crmPaused.id },
      { key: "NEED_HUMAN", id: acqHuman.id },
      { key: "CRM_NEED_HUMAN", id: crmHuman.id },
      { key: "WHITELIST_WITH_CRM", id: wlLead.id },
      { key: "GROUP_CHAT", id: groupLead.id },
      { key: "MULTI_LID_CRM", id: multiLidLead.id },
      { key: "CLOSING_WITH_ORDER", id: closingOrderLead.id },
    ];

    let cellsChecked = 0;

    for (const botEnabled of [true, false]) {
      for (const crmAiEnabled of [true, false]) {
        for (const isPaused of [0, 1]) {
          for (const fuPaused of [0, 1]) {
            for (const allowWhenPaused of [false, true]) {
              for (const requireLabel of ["", "Order Selesai"]) {
                settingsRepo.set("bot_enabled", String(botEnabled), accId);
                settingsRepo.set("crm_ai_enabled", String(crmAiEnabled), accId);
                settingsRepo.set("followup_allow_when_paused", String(allowWhenPaused), accId);
                settingsRepo.set("auto_crm_require_label", requireLabel, accId);
                settingsRepo.set("auto_crm_escalate_on_reply", "true", accId);
                settingsRepo.set("auto_crm_resume_ai", "true", accId);

                for (const arch of archetypes) {
                  leadRepo.setPaused(arch.id, Boolean(isPaused));
                  leadRepo.setFollowUpPaused(arch.id, Boolean(fuPaused));
                  const freshLead = leadRepo.findById(arch.id);
                  const policy = evaluateLeadPolicy(accId, freshLead);
                  const tag = `[bot=${botEnabled},crmAi=${crmAiEnabled},paused=${isPaused},fuPaused=${fuPaused},allow=${allowWhenPaused},req=${requireLabel || "none"},arch=${arch.key}]`;

                  const isHardBlocked = arch.key === "WHITELIST_WITH_CRM" || arch.key === "GROUP_CHAT";
                  const expectedIsCrm =
                    !isHardBlocked &&
                    (arch.key === "CRM_LABELED" ||
                      arch.key === "CRM_MANUAL" ||
                      arch.key === "CRM_PAUSED" ||
                      arch.key === "CRM_NEED_HUMAN" ||
                      arch.key === "MULTI_LID_CRM" ||
                      ((arch.key === "ORDER_UNLABELED" || arch.key === "CLOSING_WITH_ORDER") && requireLabel === ""));

                  assert.equal(policy.isCrm, expectedIsCrm, `isCrm mismatch ${tag}`);

                  const expectedSwitch = expectedIsCrm ? crmAiEnabled : botEnabled;
                  const expectedAi = !isHardBlocked && expectedSwitch && !isPaused;
                  assert.equal(policy.canAutoReplyAi, expectedAi, `canAutoReplyAi mismatch ${tag}`);

                  // Scheduled Follow-Up MUST NEVER leak to CRM, WHITELIST, GROUP, ORDERED, NEED_HUMAN, CRM_NEED_HUMAN, or fuPaused
                  const expectedFollowUp =
                    arch.key === "NEW_LEAD" &&
                    !fuPaused &&
                    (allowWhenPaused || (botEnabled && !isPaused));
                  assert.equal(
                    policy.canSendScheduledFollowUp,
                    expectedFollowUp,
                    `canSendScheduledFollowUp mismatch ${tag}`
                  );

                  const expectedCrmLayer =
                    expectedIsCrm &&
                    arch.key !== "CRM_PAUSED";
                  assert.equal(policy.canSendCrmLayer, expectedCrmLayer, `canSendCrmLayer mismatch ${tag}`);

                  const expectedEscalate =
                    !isHardBlocked &&
                    expectedIsCrm &&
                    !expectedAi &&
                    arch.key !== "CRM_NEED_HUMAN";
                  assert.equal(
                    policy.shouldEscalateCrmOnReply,
                    expectedEscalate,
                    `shouldEscalateCrmOnReply mismatch ${tag}`
                  );

                  const expectedUnpause =
                    !isHardBlocked &&
                    crmAiEnabled &&
                    arch.key !== "NEED_HUMAN" &&
                    arch.key !== "CRM_NEED_HUMAN";
                  assert.equal(
                    policy.canUnpauseCrmAfterLayer,
                    expectedUnpause,
                    `canUnpauseCrmAfterLayer mismatch ${tag}`
                  );

                  cellsChecked++;
                }
              }
            }
          }
        }
      }
    }

    assert.equal(cellsChecked, 704);
  });

  it("Fail-Safe Outbound Gate blocks forbidden WhatsApp sends and logs policy_blocked", async () => {
    const accId = accountRepo.create("FailSafe Gate Account").id;
    settingsRepo.set("bot_enabled", "false", accId);
    settingsRepo.set("crm_ai_enabled", "true", accId);
    settingsRepo.set("followup_allow_when_paused", "true", accId);

    const acqPhone = "628559900001";
    const acqLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${acqPhone}@s.whatsapp.net`,
      phone: acqPhone,
    });

    const crmPhone = "628559900002";
    const crmLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${crmPhone}@s.whatsapp.net`,
      phone: crmPhone,
    });
    crmRepo.upsertBulk([{ phone: crmPhone, name: "CRM Blocked FU" }], "manual", accId);

    const wlPhone = "628559900003";
    const wlLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${wlPhone}@s.whatsapp.net`,
      phone: wlPhone,
      status: "WHITELIST",
    });

    sentWaMessages.length = 0;

    // 1. ai_reply for Acq when bot_enabled=false MUST throw PolicyBlockedError
    await assert.rejects(
      () =>
        sendWhatsAppText(acqLead.jid, "Harusnya diblok", false, accId, undefined, {
          channel: "ai_reply",
          leadId: acqLead.id,
        }),
      PolicyBlockedError
    );

    // 2. followup_scheduled for CRM contact MUST throw PolicyBlockedError even if followup_allow_when_paused=true
    await assert.rejects(
      () =>
        sendWhatsAppText(crmLead.jid, "FU bocor ke CRM", false, accId, undefined, {
          channel: "followup_scheduled",
          leadId: crmLead.id,
        }),
      PolicyBlockedError
    );

    // 3. ai_reply / followup_scheduled / crm_scheduled for WHITELIST MUST throw PolicyBlockedError
    await assert.rejects(
      () =>
        sendWhatsAppText(wlLead.jid, "Bocor WL", false, accId, undefined, {
          channel: "crm_scheduled",
          leadId: wlLead.id,
        }),
      PolicyBlockedError
    );

    // 4. Group JID MUST throw PolicyBlockedError for ai_reply
    await assert.rejects(
      () =>
        sendWhatsAppText("120363000888@g.us", "Bocor Grup", false, accId, undefined, {
          channel: "ai_reply",
        }),
      PolicyBlockedError
    );

    // Zero messages reached transport from blocked calls!
    assert.equal(sentWaMessages.length, 0);

    // 5. Allowed ai_reply for CRM when crm_ai_enabled=true & unpaused MUST succeed cleanly
    const id = await sendWhatsAppText(crmLead.jid, "Halo Kak CRM!", false, accId, undefined, {
      channel: "ai_reply",
      leadId: crmLead.id,
    });
    assert.ok(id);
    assert.equal(sentWaMessages.length, 1);
    assert.equal(sentWaMessages[0].jid, crmLead.jid);
    assert.equal(sentWaMessages[0].channel, "ai_reply");

    await flushActivityLogs(accId);
    const blockedLogs = queryActivityLogs(accId, { date: "all", search: "policy_blocked", limit: 20 });
    assert.equal(blockedLogs.logs.length >= 4, true, "Blocked outbound sends must be recorded in activity logs");

    // 6. Active timed Broadcast Promo must block followup_scheduled cleanly inside Policy Gate
    const promoPhone = "628559900099";
    const promoLead = leadRepo.upsertFromIncoming({
      accountId: accId,
      jid: `${promoPhone}@s.whatsapp.net`,
      phone: promoPhone,
    });
    settingsRepo.set("bot_enabled", "true", accId);
    leadRepo.setBroadcastState(promoLead.id, true, "ai", true, {
      catalogId: "promo-ny",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    sentWaMessages.length = 0;
    await assert.rejects(
      () =>
        sendWhatsAppText(promoLead.jid, "Followup harga normal 197k", false, accId, undefined, {
          channel: "followup_scheduled",
          leadId: promoLead.id,
        }),
      PolicyBlockedError
    );
    assert.equal(sentWaMessages.length, 0);
  });
});
