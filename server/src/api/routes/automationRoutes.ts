import type { Router } from "express";
import type { Server as SocketIOServer } from "socket.io";
import { automationLogRepo, crmRepo, labelRepo, leadRepo, settingsRepo, type MetricsDateRange } from "../../database/repositories.js";
import { generateCrmMessage, generateFollowUpMessage } from "../../llm/deepseek.js";
import { logActivity } from "../../utils/activityLogger.js";
import { logger } from "../../utils/logger.js";
import { getWaState, isWaLabelSyncReady, resyncWaLabels, syncAssignChatLabel } from "../../whatsapp/client.js";
import { parseCrmRules, sendCrmLayerToContact } from "../../whatsapp/crmScheduler.js";
import { parseFollowUpRules, sendFollowUpToLead } from "../../whatsapp/followUpScheduler.js";
import { broadcastManager } from "../../whatsapp/broadcastManager.js";
import { getCrmQueueBacklogSummary } from "../../whatsapp/crmScheduler.js";
import { getFollowUpQueueBacklogSummary } from "../../whatsapp/followUpScheduler.js";
import { getAccountQueueSnapshot, resetAccountBatchPause } from "../../whatsapp/sendQueue.js";
import { parseAccountId } from "./helpers.js";

export function registerAutomationRoutes(apiRouter: Router, io: SocketIOServer): void {
  apiRouter.get("/crm/metrics", (req, res) => {
    const accountId = parseAccountId(req);
    const q = req.query as Record<string, string | undefined>;
    const rawRange = String(q.dateRange ?? "30d");
    const dateRange: MetricsDateRange =
      rawRange === "today" ||
      rawRange === "7d" ||
      rawRange === "30d" ||
      rawRange === "all" ||
      rawRange === "custom"
        ? rawRange
        : "30d";
    res.json(automationLogRepo.getCrmMetrics(dateRange, accountId, q.startDate, q.endDate));
  });

  apiRouter.post("/followup/preview-ai", async (req, res) => {
    const accountId = parseAccountId(req);
    const { layerIndex, guideline, leadId } = req.body as {
      layerIndex?: number;
      guideline?: string;
      leadId?: number;
    };
    try {
      const requestedLead = leadId ? leadRepo.findById(Number(leadId)) : undefined;
      const sampleLead =
        (requestedLead && (requestedLead.account_id ?? 1) === accountId ? requestedLead : undefined) ??
        leadRepo.listAll(1, accountId)[0] ?? {
          id: 0,
          account_id: accountId,
          jid: "6281234567890@s.whatsapp.net",
          phone: "6281234567890",
          push_name: "Budi",
          custom_name: "Budi",
          avatar_url: null,
          address: null,
          city: null,
          email: null,
          notes: null,
          shareloc_url: null,
          ad_source: null,
          ad_title: null,
          status: "ASKING" as const,
          is_paused: 0,
          paused_until: null,
          contact_saved_at: null,
          followup_step: 0,
          last_followup_at: null,
          last_message_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
        };
      const result = await generateFollowUpMessage(
        sampleLead,
        Math.max(0, Number(layerIndex ?? 0) || 0),
        guideline
      );
      res.json({
        ok: true,
        text: result.text,
        tokensUsed: result.tokensUsed,
        costUsd: result.costUsd,
        leadName: sampleLead.custom_name || sampleLead.push_name || sampleLead.phone,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal membuat preview AI follow-up",
      });
    }
  });

  apiRouter.get("/followup/metrics", (req, res) => {
    const accountId = parseAccountId(req);
    const q = req.query as Record<string, string | undefined>;
    const rawRange = String(q.dateRange ?? "30d");
    const dateRange: MetricsDateRange =
      rawRange === "today" ||
      rawRange === "7d" ||
      rawRange === "30d" ||
      rawRange === "all" ||
      rawRange === "custom"
        ? rawRange
        : "30d";
    res.json({
      ...automationLogRepo.getFollowUpMetrics(dateRange, accountId, q.startDate, q.endDate),
      waLabelSyncReady: isWaLabelSyncReady(accountId),
    });
  });

  apiRouter.post("/leads/:id/followup-now", async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }
    const accountId = lead.account_id ?? 1;
    if (getWaState(accountId).status !== "connected") {
      res.status(400).json({ error: "WhatsApp belum terhubung" });
      return;
    }
    const rules = parseFollowUpRules(settingsRepo.get("auto_followup_rules", accountId));
    if (rules.length === 0) {
      res.status(400).json({ error: "Belum ada layer Follow-Up yang dikonfigurasi" });
      return;
    }
    const step = Math.min(lead.followup_step ?? 0, rules.length - 1);
    try {
      const updated = await sendFollowUpToLead(lead, step, rules[step], io, { manual: true });
      logActivity({
        accountId,
        actor: "admin",
        category: "followup",
        action: "manual_followup_now",
        summary: `Admin mengirim Follow-Up Layer #${step + 1} secara manual ke ${lead.custom_name || lead.push_name || lead.phone}`,
        target: lead.phone,
      });
      res.json({ ok: true, lead: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim follow-up",
      });
    }
  });

  apiRouter.post("/leads/:id/followup-reset", (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }
    const updated = leadRepo.resetFollowUpStep(leadId);
    if (updated) {
      io.emit("lead:updated", { accountId: updated.account_id, lead: updated });
      logActivity({
        accountId: updated.account_id,
        actor: "admin",
        category: "followup",
        action: "reset_followup_step",
        summary: `Admin mereset tahap Follow-Up untuk ${updated.custom_name || updated.push_name || updated.phone}`,
        target: updated.phone,
      });
    }
    res.json({ ok: true, lead: updated });
  });

  apiRouter.patch("/leads/:id/followup-step", (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }
    const rawStep = (req.body as { followup_step?: unknown })?.followup_step;
    const parsedStep = Number(rawStep);
    if (rawStep === undefined || rawStep === null || !Number.isFinite(parsedStep) || parsedStep < 0) {
      res.status(400).json({ error: "Nilai followup_step tidak valid" });
      return;
    }
    const safeStep = Math.floor(parsedStep);
    const updated = leadRepo.setFollowUpStep(leadId, safeStep);
    if (updated) {
      io.emit("lead:updated", {
        accountId: updated.account_id,
        lead: { ...updated, labels: labelRepo.getForLead(updated.id) },
      });
      logActivity({
        accountId: updated.account_id,
        actor: "admin",
        category: "followup",
        action: "update_followup_step",
        summary: `Admin mengubah tahap Follow-Up ${updated.custom_name || updated.push_name || updated.phone} ke Layer #${safeStep}`,
        target: updated.phone,
      });
    }
    res.json({ ok: true, lead: updated });
  });

  apiRouter.post("/leads/followup-bulk-step", (req, res) => {
    const accountId = parseAccountId(req);
    const { ids, followup_step } = req.body as { ids?: number[]; followup_step?: unknown };
    if (!Array.isArray(ids) || ids.length === 0) {
      res.status(400).json({ error: "Pilih minimal 1 kontak follow-up" });
      return;
    }
    const parsedStep = Number(followup_step);
    if (followup_step === undefined || followup_step === null || !Number.isFinite(parsedStep) || parsedStep < 0) {
      res.status(400).json({ error: "Nilai followup_step tidak valid" });
      return;
    }
    const safeStep = Math.floor(parsedStep);
    const updated = leadRepo.bulkUpdateFollowUpStep(ids, safeStep, accountId);
    io.emit("followup:updated", { accountId, source: "bulk_step" });
    logActivity({
      accountId,
      actor: "admin",
      category: "followup",
      action: "bulk_update_followup_step",
      summary: `Admin mengubah tahap ${updated} kontak Follow-Up ke Layer #${safeStep}`,
    });
    res.json({ ok: true, updated });
  });

  apiRouter.post("/crm/preview-ai", async (req, res) => {
    const accountId = parseAccountId(req);
    const { dayNumber, guideline, contactId, layerNumber } = req.body as {
      dayNumber?: number;
      guideline?: string;
      contactId?: number;
      layerNumber?: number;
    };
    try {
      const requestedSample = contactId ? crmRepo.findById(Number(contactId)) : undefined;
      const sampleContact =
        (requestedSample && (requestedSample.account_id ?? 1) === accountId
          ? requestedSample
          : undefined) ?? crmRepo.list({ accountId, filter: "all" })[0];
      const contactName = sampleContact?.name || "Kak Budi";
      const phone = sampleContact?.phone || "6281234567890";
      const linkedLead =
        (sampleContact?.lead_id ? leadRepo.findById(sampleContact.lead_id) : undefined) ??
        leadRepo.findByPhone(phone, accountId);

      const result = await generateCrmMessage(
        contactName,
        phone,
        Math.max(1, Number(dayNumber ?? 1) || 1),
        guideline,
        linkedLead,
        accountId,
        Math.max(1, Math.floor(Number(layerNumber ?? 1) || 1))
      );
      res.json({
        ok: true,
        text: result.text,
        tokensUsed: result.tokensUsed,
        costUsd: result.costUsd,
        contactName,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal membuat preview AI CRM",
      });
    }
  });

  apiRouter.get("/crm/contacts", (req, res) => {
    const accountId = parseAccountId(req);
    const q = req.query as Record<string, string | undefined>;
    const filter =
      q.filter === "active" || q.filter === "paused" ? q.filter : "all";
    const contacts = crmRepo.list({ accountId, search: q.search, filter });
    res.json({ contacts });
  });

  apiRouter.post("/crm/contacts", (req, res) => {
    const accountId = parseAccountId(req);
    const { name, phone } = req.body as { name?: string; phone?: string };
    if (!phone || phone.replace(/\D/g, "").length < 9) {
      res.status(400).json({ error: "Nomor WhatsApp tidak valid" });
      return;
    }
    const result = crmRepo.upsertBulk([{ phone, name }], "manual", accountId);
    io.emit("crm:updated", { accountId, source: "manual" });
    logActivity({
      accountId,
      actor: "admin",
      category: "crm",
      action: "add_crm_contact",
      summary: `Admin menambah kontak CRM "${name || phone}"`,
      target: phone,
    });
    res.json({ ok: true, ...result });
  });

  apiRouter.post("/crm/contacts/import", (req, res) => {
    const accountId = parseAccountId(req);
    const { contacts } = req.body as {
      contacts?: Array<{ phone: string; name?: string; crm_step?: number; last_order_at?: string }>;
    };
    if (!Array.isArray(contacts)) {
      res.status(400).json({ error: "Payload contacts harus berupa array" });
      return;
    }
    const result = crmRepo.upsertBulk(contacts, "import", accountId);
    io.emit("crm:updated", { accountId, source: "import" });
    logActivity({
      accountId,
      actor: "admin",
      category: "crm",
      action: "import_crm_contacts",
      summary: `Admin mengimpor kontak CRM (+${result.added} baru, ${result.updated} diperbarui)`,
    });
    res.json({ ok: true, ...result });
  });

  apiRouter.post("/crm/contacts/sync-orders", async (req, res) => {
    const accountId = parseAccountId(req);
    if (getWaState(accountId).status === "connected") {
      try {
        await resyncWaLabels(accountId, true);
      } catch (err) {
        logger.warn({ err, accountId }, "WA label resync before CRM sync skipped/failed");
      }
    }
    const synced = crmRepo.syncFromExistingOrders(accountId);
    io.emit("crm:updated", { accountId, source: "sync" });
    logActivity({
      accountId,
      actor: "admin",
      category: "crm",
      action: "sync_crm_orders",
      summary: `Admin menyinkronkan CRM dari Order Selesai (${synced} kontak baru)`,
    });
    res.json({ ok: true, synced });
  });

  apiRouter.patch("/crm/contacts/:id", (req, res) => {
    const id = Number(req.params.id);
    const { name, crm_enabled, crm_step, last_order_at } = req.body as {
      name?: string;
      crm_enabled?: boolean;
      crm_step?: number;
      last_order_at?: string;
    };
    if (last_order_at !== undefined && typeof last_order_at === "string" && last_order_at.trim() !== "") {
      const normalized = /^\d{4}-\d{2}-\d{2}$/.test(last_order_at.trim())
        ? new Date(`${last_order_at.trim()}T00:00:00Z`)
        : new Date(last_order_at.trim().replace(" ", "T"));
      if (Number.isNaN(normalized.getTime())) {
        res.status(400).json({ error: "Format last_order_at tidak valid" });
        return;
      }
    }
    const updated = crmRepo.update(id, { name, crm_enabled, crm_step, last_order_at });
    if (!updated) {
      res.status(404).json({ error: "Kontak CRM tidak ditemukan" });
      return;
    }
    io.emit("crm:updated", { accountId: updated.account_id, contact: updated });
    logActivity({
      accountId: updated.account_id,
      actor: "admin",
      category: "crm",
      action: "update_crm_contact",
      summary: `Admin memperbarui kontak CRM ${updated.name || updated.phone} (aktif: ${updated.crm_enabled ? "ya" : "jeda"}, layer: #${updated.crm_step})`,
      target: updated.phone,
    });
    res.json({ contact: updated });
  });

  apiRouter.post("/crm/contacts/bulk-step", (req, res) => {
    const accountId = parseAccountId(req);
    const { ids, crm_step } = req.body as { ids?: number[]; crm_step?: number };
    if (!Array.isArray(ids) || ids.length === 0) {
      res.status(400).json({ error: "Pilih minimal 1 kontak CRM" });
      return;
    }
    const updated = crmRepo.bulkUpdateStep(ids, Number(crm_step ?? 0));
    io.emit("crm:updated", { accountId, source: "bulk" });
    logActivity({
      accountId,
      actor: "admin",
      category: "crm",
      action: "bulk_update_crm_step",
      summary: `Admin mengubah tahap ${updated} kontak CRM ke Layer #${Number(crm_step ?? 0)}`,
    });
    res.json({ ok: true, updated });
  });

  apiRouter.post("/crm/contacts/bulk-enabled", (req, res) => {
    const accountId = parseAccountId(req);
    const { ids, crm_enabled } = req.body as { ids?: number[]; crm_enabled?: boolean };
    if (!Array.isArray(ids) || ids.length === 0 || typeof crm_enabled !== "boolean") {
      res.status(400).json({ error: "Pilih minimal 1 kontak CRM dan tentukan status aktif/jeda" });
      return;
    }
    const updated = crmRepo.bulkUpdateEnabled(ids, crm_enabled, accountId);
    io.emit("crm:updated", { accountId, source: "bulk_enabled" });
    logActivity({
      accountId,
      actor: "admin",
      category: "crm",
      action: crm_enabled ? "bulk_resume_crm" : "bulk_pause_crm",
      summary: `Admin ${crm_enabled ? "melanjutkan" : "menjeda"} CRM untuk ${updated} kontak terpilih`,
    });
    res.json({ ok: true, updated, crm_enabled });
  });

  async function unenrollCrmContactsWithLabelCleanup(
    ids: number[],
    removeTriggerLabel = true
  ): Promise<number> {
    let deleted = 0;
    for (const rawId of ids) {
      const id = Number(rawId);
      if (!Number.isFinite(id) || id <= 0) continue;
      const contact = crmRepo.findById(id);
      if (!contact) continue;
      const accId = contact.account_id ?? 1;

      if (removeTriggerLabel) {
        const requireLabel = settingsRepo.get("auto_crm_require_label", accId)?.trim();
        const triggerLabel = requireLabel ? labelRepo.findByName(requireLabel, accId) : undefined;
        if (triggerLabel) {
          const lead =
            (contact.lead_id ? leadRepo.findById(contact.lead_id) : undefined) ??
            leadRepo.findByPhone(contact.phone, accId);
          if (lead) {
            await syncAssignChatLabel(
              lead.jid,
              lead.id,
              triggerLabel.id,
              false,
              true,
              accId
            ).catch((err) =>
              logger.warn(
                { err, accountId: accId, contactId: id },
                "Failed to remove WA trigger label while unenrolling CRM contact"
              )
            );
          }
          const cleanPhone = contact.phone.replace(/\D/g, "");
          const keys = [
            lead?.jid ?? "",
            contact.phone,
            cleanPhone,
            cleanPhone ? `${cleanPhone}@s.whatsapp.net` : "",
          ].filter(Boolean);
          labelRepo.removeChatLabelMapping(accId, keys, triggerLabel.id);
        }
      }

      if (crmRepo.deleteById(id)) {
        deleted += 1;
        io.emit("crm:updated", { accountId: accId, deletedId: id });
        const refreshedLead =
          (contact.lead_id ? leadRepo.findById(contact.lead_id) : undefined) ??
          leadRepo.findByPhone(contact.phone, accId);
        if (refreshedLead) {
          io.emit("lead:updated", {
            accountId: accId,
            lead: { ...refreshedLead, labels: labelRepo.getForLead(refreshedLead.id) },
          });
        }
      }
    }
    return deleted;
  }

  apiRouter.post("/crm/contacts/bulk-unenroll", async (req, res) => {
    const accountId = parseAccountId(req);
    const { ids, removeLabel } = req.body as { ids?: number[]; removeLabel?: boolean };
    if (!Array.isArray(ids) || ids.length === 0) {
      res.status(400).json({ error: "Pilih minimal 1 kontak CRM" });
      return;
    }
    const deleted = await unenrollCrmContactsWithLabelCleanup(ids, removeLabel !== false);
    io.emit("crm:updated", { accountId, source: "bulk_unenroll" });
    logActivity({
      accountId,
      actor: "admin",
      category: "crm",
      action: "bulk_unenroll_crm",
      summary: `Admin mengeluarkan ${deleted} kontak dari daftar CRM`,
    });
    res.json({ ok: true, deleted });
  });

  apiRouter.delete("/crm/contacts/:id", async (req, res) => {
    const id = Number(req.params.id);
    const existingCrm = crmRepo.findById(id);
    const removeLabel = req.query.removeLabel !== "false";
    const deleted = await unenrollCrmContactsWithLabelCleanup([id], removeLabel);
    if (deleted === 0) {
      res.status(404).json({ error: "Kontak CRM tidak ditemukan" });
      return;
    }
    if (existingCrm) {
      logActivity({
        accountId: existingCrm.account_id ?? 1,
        actor: "admin",
        category: "crm",
        action: "unenroll_crm_contact",
        summary: `Admin menghapus ${existingCrm.name || existingCrm.phone} dari daftar CRM`,
        target: existingCrm.phone,
      });
    }
    res.json({ ok: true, id, deleted });
  });

  apiRouter.post("/crm/contacts/:id/send-now", async (req, res) => {
    const id = Number(req.params.id);
    const contact = crmRepo.findById(id);
    if (!contact) {
      res.status(404).json({ error: "Kontak CRM tidak ditemukan" });
      return;
    }
    const accountId = contact.account_id ?? 1;
    if (getWaState(accountId).status !== "connected") {
      res.status(400).json({ error: "WhatsApp belum terhubung" });
      return;
    }
    const rules = parseCrmRules(settingsRepo.get("auto_crm_rules", accountId));
    if (rules.length === 0) {
      res.status(400).json({ error: "Belum ada layer pesan CRM yang dikonfigurasi" });
      return;
    }
    const step = Math.min(contact.crm_step ?? 0, rules.length - 1);
    try {
      await sendCrmLayerToContact(contact.id, step, rules[step], io, { manual: true });
      logActivity({
        accountId,
        actor: "admin",
        category: "crm",
        action: "manual_crm_send_now",
        summary: `Admin mengirim CRM Layer #${step + 1} secara manual ke ${contact.name || contact.phone}`,
        target: contact.phone,
      });
      res.json({ ok: true, contact: crmRepo.findById(contact.id) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim pesan CRM",
      });
    }
  });

  apiRouter.get("/queue/status", (req, res) => {
    const accountId = parseAccountId(req);
    const fuBacklog = getFollowUpQueueBacklogSummary(accountId);
    const crmBacklog = getCrmQueueBacklogSummary(accountId);
    const queue = getAccountQueueSnapshot(accountId, {
      followUpDueTotal: fuBacklog.dueTotal,
      crmDueTotal: crmBacklog.dueTotal,
    });
    const bc = broadcastManager.getStatus(accountId);
    const waState = getWaState(accountId);

    const activeBroadcastPending =
      bc.status === "running" || bc.status === "paused" || bc.status === "scheduled"
        ? Math.max(0, bc.total - bc.sent - bc.failed - bc.skipped)
        : 0;
    const scheduledPending = (bc.scheduledJobs ?? []).reduce((sum, sj) => sum + (sj.total ?? 0), 0);
    const totalBroadcastPending = activeBroadcastPending + scheduledPending;

    const lastScheduled =
      bc.scheduledJobs && bc.scheduledJobs.length > 0
        ? bc.scheduledJobs[bc.scheduledJobs.length - 1]
        : null;
    const bcFinishMinIso =
      lastScheduled?.estimatedFinishMinAt ??
      (activeBroadcastPending > 0 ? bc.estimatedFinishMinAt : null);
    const bcFinishMaxIso =
      lastScheduled?.estimatedFinishMaxAt ??
      (activeBroadcastPending > 0 ? bc.estimatedFinishMaxAt : null);
    const bcFinishMinMs = bcFinishMinIso ? Date.parse(bcFinishMinIso) : NaN;
    const bcFinishMaxMs = bcFinishMaxIso ? Date.parse(bcFinishMaxIso) : NaN;

    const sqFinishMinMs = queue.estimate.sendQueue.finishMinAt
      ? Date.parse(queue.estimate.sendQueue.finishMinAt)
      : NaN;
    const sqFinishMaxMs = queue.estimate.sendQueue.finishMaxAt
      ? Date.parse(queue.estimate.sendQueue.finishMaxAt)
      : NaN;

    const validMinEnds = [sqFinishMinMs, bcFinishMinMs].filter((ms) => Number.isFinite(ms));
    const validMaxEnds = [sqFinishMaxMs, bcFinishMaxMs].filter((ms) => Number.isFinite(ms));
    const overallMinMs = validMinEnds.length > 0 ? Math.max(...validMinEnds) : null;
    const overallMaxMs = validMaxEnds.length > 0 ? Math.max(...validMaxEnds) : null;
    const totalAllItems = queue.estimate.sendQueue.totalItems + totalBroadcastPending;

    res.json({
      ...queue,
      waStatus: waState.status,
      backlog: {
        followUp: fuBacklog,
        crm: crmBacklog,
      },
      broadcast: {
        status: bc.status,
        title: bc.title,
        sent: bc.sent,
        failed: bc.failed,
        skipped: bc.skipped,
        total: bc.total,
        pending: totalBroadcastPending,
        scheduledCount: bc.scheduledJobs?.length ?? 0,
        scheduledAt: bc.scheduledAt,
        delayMinSec: bc.delayMinSec,
        delayMaxSec: bc.delayMaxSec,
        batchSize: bc.batchSize,
        batchPauseSec: bc.batchPauseSec,
        estimatedFinishMinAt: bcFinishMinIso,
        estimatedFinishMaxAt: bcFinishMaxIso,
      },
      estimate: {
        ...queue.estimate,
        broadcast: {
          pendingItems: totalBroadcastPending,
          durationMinSec:
            Number.isFinite(bcFinishMinMs) ? Math.max(0, Math.round((bcFinishMinMs - queue.nowMs) / 1000)) : 0,
          durationMaxSec:
            Number.isFinite(bcFinishMaxMs) ? Math.max(0, Math.round((bcFinishMaxMs - queue.nowMs) / 1000)) : 0,
          finishMinAt: bcFinishMinIso,
          finishMaxAt: bcFinishMaxIso,
        },
        overall: {
          totalItems: totalAllItems,
          durationMinSec:
            overallMinMs !== null ? Math.max(0, Math.round((overallMinMs - queue.nowMs) / 1000)) : 0,
          durationMaxSec:
            overallMaxMs !== null ? Math.max(0, Math.round((overallMaxMs - queue.nowMs) / 1000)) : 0,
          finishMinAt: overallMinMs !== null ? new Date(overallMinMs).toISOString() : null,
          finishMaxAt: overallMaxMs !== null ? new Date(overallMaxMs).toISOString() : null,
        },
      },
    });
  });

  apiRouter.post("/queue/skip-wave-pause", (req, res) => {
    const accountId = parseAccountId(req);
    resetAccountBatchPause(accountId);
    logActivity({
      accountId,
      actor: "admin",
      category: "settings",
      action: "skip_wave_pause",
      summary: "Admin melewati jeda istirahat gelombang antrean Follow-Up/CRM",
    });
    const queue = getAccountQueueSnapshot(accountId);
    res.json({ ok: true, ...queue });
  });
}
