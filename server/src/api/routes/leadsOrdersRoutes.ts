import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import type { Server as SocketIOServer } from "socket.io";
import { getDb } from "../../database/db.js";
import { normalizeIndoPhone } from "../../database/repos/shared.js";
import { crmRepo, labelRepo, leadRepo, messageRepo, orderRepo, settingsRepo, type LeadStatus, type OrderStatus } from "../../database/repositories.js";
import { extractPhoneFromJid } from "../../utils/phone.js";
import { getWaSocket } from "../../whatsapp/waRuntime.js";
import { applyAutoLabelRules } from "../../whatsapp/autoLabeler.js";
import {
  deleteWhatsAppMessage,
  editWhatsAppText,
  getWaState,
  resyncWaLabels,
  sendWhatsAppAudio,
  sendWhatsAppDocument,
  sendWhatsAppImage,
  sendWhatsAppReaction,
  sendWhatsAppText,
  sendWhatsAppTypingPresence,
  sendWhatsAppVideo,
  syncAssignChatLabel,
  syncCreateOrUpdateWaLabel,
  syncDeleteWaLabel,
  syncLeadHistoryFromWa,
  syncRecentAccountChatsFromWa,
} from "../../whatsapp/client.js";
import {
  formatWhatsAppContactName,
  maybeAutoSaveLeadContact,
  syncLeadToWhatsAppContact,
  unsyncLeadFromWhatsAppContact,
} from "../../whatsapp/contactSync.js";
import { logActivity } from "../../utils/activityLogger.js";
import {
  forwardToCourierGroups,
  getConfiguredCourierGroups,
  maybeAutoForwardOrderToCourierGroup,
  renderCourierOrderMessage,
} from "../../whatsapp/courierGroup.js";
import { syncManualOrderAndNameFromText } from "../../whatsapp/manualOrderParser.js";
import { generateInboxReplyDraft } from "../../llm/deepseek.js";
import { formatUsdCost } from "../../llm/pricing.js";
import { getMediaDir, saveOutgoingMediaBuffer } from "../../whatsapp/media.js";
import { parseAccountId, uploadImage } from "./helpers.js";

export function registerLeadsOrdersRoutes(apiRouter: Router, io: SocketIOServer): void {
  const statsCache = new Map<string, { expiresAt: number; data: ReturnType<typeof leadRepo.getStats> }>();
  const invalidateStatsCache = (accountId: number) => {
    const prefix = `${accountId}:`;
    for (const key of statsCache.keys()) {
      if (key.startsWith(prefix)) statsCache.delete(key);
    }
  };

  apiRouter.get("/stats", (req, res) => {
    const accountId = parseAccountId(req);
    const q = req.query as Record<string, string | undefined>;
    const rawRange = String(q.dateRange ?? "all");
    const dateRange =
      rawRange === "today" ||
      rawRange === "7d" ||
      rawRange === "30d" ||
      rawRange === "all" ||
      rawRange === "custom"
        ? rawRange
        : "all";
    const cacheKey = `${accountId}:${dateRange}:${q.startDate ?? ""}:${q.endDate ?? ""}`;
    const now = Date.now();
    const cached = statsCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      res.json(cached.data);
      return;
    }
    const data = leadRepo.getStats(accountId, dateRange, q.startDate, q.endDate);
    if (statsCache.size > 50) statsCache.clear();
    statsCache.set(cacheKey, { expiresAt: now + 5_000, data });
    res.json(data);
  });

  apiRouter.get("/leads", (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const accountId = parseAccountId(req);
    const result = leadRepo.query({
      accountId,
      search: q.search,
      status: q.status,
      labelId: q.labelId,
      contactSaved:
        q.contactSaved === "saved" || q.contactSaved === "unsaved" ? q.contactSaved : "all",
      sortBy:
        q.sortBy === "oldest" || q.sortBy === "name_asc" || q.sortBy === "most_orders"
          ? q.sortBy
          : "newest",
      pausedOnly: q.pausedOnly === "true",
      aiOnly: q.aiOnly === "true",
      followUpOnly: q.followUpOnly === "true",
      nonFbAdsOnly: q.nonFbAdsOnly === "true",
      crmOnly: q.crmOnly === "true",
      excludeCrmOnly: q.excludeCrmOnly === "true",
      unreadOnly: q.unreadOnly === "true",
      groupsOnly: q.groupsOnly === "true",
      broadcastOnly: q.broadcastOnly === "true",
      fbOnly: q.fbOnly === "true",
      excludeGroups: q.excludeGroups === "true",
      compact: q.compact === "1" || q.compact === "true",
      dateRange: (q.dateRange as "today" | "7d" | "30d" | "all" | "custom") ?? "all",
      startDate: q.startDate,
      endDate: q.endDate,
      page: q.page ? Number(q.page) : 1,
      limit: q.limit ? Number(q.limit) : 100,
    });
    res.json(result);
  });

  const parseLeadExportOpts = (req: Parameters<typeof parseAccountId>[0]) => {
    const q = req.query as Record<string, string | undefined>;
    return {
      accountId: parseAccountId(req),
      search: q.search,
      status: q.status,
      labelId: q.labelId,
      contactSaved: (
        q.contactSaved === "saved" || q.contactSaved === "unsaved" ? q.contactSaved : "all"
      ) as "all" | "saved" | "unsaved",
      sortBy: (
        q.sortBy === "oldest" || q.sortBy === "name_asc" || q.sortBy === "most_orders"
          ? q.sortBy
          : "newest"
      ) as "newest" | "oldest" | "name_asc" | "most_orders",
      pausedOnly: q.pausedOnly === "true",
      aiOnly: q.aiOnly === "true",
      followUpOnly: q.followUpOnly === "true",
      nonFbAdsOnly: q.nonFbAdsOnly === "true",
      crmOnly: q.crmOnly === "true",
      excludeCrmOnly: q.excludeCrmOnly === "true",
      unreadOnly: q.unreadOnly === "true",
      groupsOnly: q.groupsOnly === "true",
      broadcastOnly: q.broadcastOnly === "true",
      fbOnly: q.fbOnly === "true",
      excludeGroups: true,
      dateRange: (q.dateRange as "today" | "7d" | "30d" | "all" | "custom") ?? "all",
      startDate: q.startDate,
      endDate: q.endDate,
    };
  };

  apiRouter.get("/leads/export", (req, res) => {
    const dateStr = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="leads-${dateStr}.csv"`);
    leadRepo.streamCsv(parseLeadExportOpts(req), (chunk: string) => res.write(chunk));
    res.end();
  });

  apiRouter.get("/leads/export-chat-csv", (req, res) => {
    const dateStr = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="leads-chat-history-${dateStr}.csv"`);
    leadRepo.streamChatHistoryCsv(parseLeadExportOpts(req), (chunk: string) => res.write(chunk));
    res.end();
  });

  apiRouter.get("/leads/export-full", (req, res) => {
    const dateStr = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="leads-full-backup-${dateStr}.json"`);
    leadRepo.streamFullJson(parseLeadExportOpts(req), (chunk: string) => res.write(chunk));
    res.end();
  });

  apiRouter.get("/leads/export-vcf", (req, res) => {
    const result = leadRepo.query({
      ...parseLeadExportOpts(req),
      forExport: true,
      page: 1,
      limit: 50000,
    });
    const vcards = result.leads
      .filter((l) => Boolean(l.phone))
      .map((l) => {
        const displayName = formatWhatsAppContactName(l).replace(/[;\r\n]/g, " ");
        const tel = l.phone.startsWith("+") ? l.phone : `+${l.phone}`;
        return [
          "BEGIN:VCARD",
          "VERSION:3.0",
          `FN:${displayName}`,
          `TEL;TYPE=CELL:${tel}`,
          "END:VCARD",
        ].join("\r\n");
      })
      .join("\r\n");
    const dateStr = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/vcard; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="contacts-${dateStr}.vcf"`);
    res.send(vcards);
  });

  apiRouter.get("/leads/export-txt", (req, res) => {
    const result = leadRepo.query({
      ...parseLeadExportOpts(req),
      forExport: true,
      page: 1,
      limit: 50000,
    });
    const lines = result.leads
      .filter((l) => Boolean(l.phone))
      .map((l) => {
        const displayName = (l.custom_name || l.push_name || "").replace(/[\r\n]/g, " ").trim();
        const phone = l.phone.replace(/^\+/, "");
        return displayName ? `${displayName}, ${phone}` : phone;
      });
    const dateStr = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="contacts-${dateStr}.txt"`);
    res.send(lines.join("\n"));
  });

  const ALLOWED_LEAD_STATUSES: LeadStatus[] = [
    "HISTORY_CHAT",
    "NEW_LEAD",
    "ASKING",
    "INTERESTED",
    "CLOSING",
    "ORDERED",
    "SCHEDULED",
    "NEED_HUMAN",
    "CRM_NEED_HUMAN",
    "WHITELIST",
  ];

  async function applyLeadStatusChange(
    lead: NonNullable<ReturnType<typeof leadRepo.findById>>,
    status: LeadStatus,
    skipSingleLog = false
  ) {
    const accountId = lead.account_id ?? 1;
    leadRepo.updateStatus(lead.id, status, { allowUnlockWhitelist: true });
    if (status === "WHITELIST") {
      crmRepo.disableForLead(accountId, lead.id, lead.phone);
      io.emit("crm:updated", { accountId, phone: lead.phone });
    }
    await applyAutoLabelRules(lead.id, "on_status", { status });
    const updated = leadRepo.findById(lead.id) ?? lead;
    const leadWithLabels = { ...updated, labels: labelRepo.getForLead(updated.id) };
    invalidateStatsCache(accountId);
    io.emit("lead:updated", { accountId, lead: leadWithLabels });
    if (!skipSingleLog) {
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "update_lead_status",
        summary: `Admin mengubah status ${updated.custom_name || updated.push_name || updated.phone} ke ${status}`,
        target: updated.phone,
      });
    }
    return leadWithLabels;
  }

  apiRouter.patch("/leads/:id/status", async (req, res) => {
    const leadId = Number(req.params.id);
    const { status } = req.body as { status?: LeadStatus };
    if (!status || !ALLOWED_LEAD_STATUSES.includes(status)) {
      res.status(400).json({ error: "Status funnel tidak valid" });
      return;
    }
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const leadWithLabels = await applyLeadStatusChange(lead, status);
    res.json({ lead: leadWithLabels });
  });

  apiRouter.post("/leads/bulk-status", async (req, res) => {
    const accountId = parseAccountId(req);
    const { ids, status } = req.body as { ids?: unknown; status?: LeadStatus };
    if (!Array.isArray(ids) || ids.length === 0) {
      res.status(400).json({ error: "Pilih minimal 1 kontak" });
      return;
    }
    if (!status || !ALLOWED_LEAD_STATUSES.includes(status)) {
      res.status(400).json({ error: "Status funnel tidak valid" });
      return;
    }
    const cleanIds = Array.from(
      new Set(ids.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))
    );
    if (cleanIds.length === 0) {
      res.status(400).json({ error: "Daftar ID kontak tidak valid" });
      return;
    }

    const updatedLeads = [];
    for (const leadId of cleanIds) {
      const lead = leadRepo.findById(leadId);
      if (!lead || (lead.account_id ?? 1) !== accountId) continue;
      updatedLeads.push(await applyLeadStatusChange(lead, status, true));
    }

    if (updatedLeads.length > 0) {
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "bulk_update_lead_status",
        summary: `Admin mengubah status ${updatedLeads.length} kontak menjadi ${status}`,
      });
    }
    res.json({ ok: true, updated: updatedLeads.length, leads: updatedLeads });
  });

  apiRouter.patch("/leads/:id/name", (req, res) => {
    const leadId = Number(req.params.id);
    const { name } = req.body as { name?: string };
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }
    const updated = leadRepo.updateCustomName(leadId, name ?? null);
    if (updated) {
      io.emit("lead:updated", { accountId: updated.account_id, lead: updated });
      io.emit("crm:updated", { accountId: updated.account_id, leadId });
      logActivity({
        accountId: updated.account_id,
        actor: "admin",
        category: "chat",
        action: "rename_lead",
        summary: `Admin mengubah nama kontak ${updated.phone} menjadi "${updated.custom_name || updated.push_name || updated.phone}"`,
        target: updated.phone,
      });
      if (updated.custom_name) {
        void maybeAutoSaveLeadContact(leadId, "on_name_known", {
          overrideName: updated.custom_name,
          io,
        });
      }
    }
    res.json({ lead: updated });
  });

  apiRouter.post("/leads/sync-recent-history", async (req, res) => {
    const accountId = parseAccountId(req);
    const rawHours = Number((req.body as { hours?: unknown })?.hours ?? 24);
    const rawLimit = Number((req.body as { limit?: unknown })?.limit ?? 25);
    const hours = Number.isFinite(rawHours) ? Math.min(168, Math.max(1, Math.floor(rawHours))) : 24;
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : 25;
    try {
      const result = await syncRecentAccountChatsFromWa(accountId, hours, limit);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menyinkronkan chat terbaru dari HP Utama",
      });
    }
  });

  apiRouter.post("/leads/:id/sync-history", async (req, res) => {
    const accountId = parseAccountId(req);
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead || (lead.account_id ?? 1) !== accountId) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const rawCount = Number((req.body as { count?: unknown })?.count ?? 25);
    const count = Number.isFinite(rawCount) ? Math.min(50, Math.max(5, Math.floor(rawCount))) : 25;
    try {
      const result = await syncLeadHistoryFromWa(accountId, lead.id, count);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal meminta sinkronisasi chat dari HP Utama",
      });
    }
  });

  apiRouter.get("/leads/:id/profile", (req, res) => {
    const leadId = Number(req.params.id);
    const detail = leadRepo.getCustomerDetail(leadId);
    if (!detail) {
      res.status(404).json({ error: "Kontak tidak ditemukan" });
      return;
    }
    res.json(detail);
  });

  apiRouter.patch("/leads/:id/profile", (req, res) => {
    const leadId = Number(req.params.id);
    const body = req.body as {
      custom_name?: string | null;
      phone?: string;
      address?: string | null;
      city?: string | null;
      email?: string | null;
      notes?: string | null;
      shareloc_url?: string | null;
    };
    const updated = leadRepo.updateProfile(leadId, body);
    if (!updated) {
      res.status(404).json({ error: "Kontak tidak ditemukan" });
      return;
    }
    const leadWithLabels = { ...updated, labels: labelRepo.getForLead(updated.id) };
    io.emit("lead:updated", { accountId: updated.account_id, lead: leadWithLabels });
    io.emit("crm:updated", { accountId: updated.account_id, leadId });
    logActivity({
      accountId: updated.account_id,
      actor: "admin",
      category: "chat",
      action: "update_lead_profile",
      summary: `Admin memperbarui profil pelanggan ${updated.custom_name || updated.push_name || updated.phone}`,
      target: updated.phone,
    });
    res.json({ lead: leadWithLabels });
  });

  apiRouter.post("/leads/import", (req, res) => {
    const accountId = parseAccountId(req);
    const { contacts } = (req.body ?? {}) as {
      contacts?: Array<{
        name?: string;
        phone?: string;
        city?: string;
        address?: string;
        notes?: string;
      }>;
    };
    if (!Array.isArray(contacts) || contacts.length === 0) {
      res.status(400).json({ error: "Daftar kontak tidak boleh kosong" });
      return;
    }
    if (contacts.length > 2000) {
      res.status(400).json({ error: "Maksimal 2000 kontak per sekali import" });
      return;
    }

    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    for (const item of contacts) {
      const rawPhone = String(item?.phone ?? "").trim();
      const phone = normalizeIndoPhone(rawPhone);
      if (!phone || phone.length < 8 || phone.length > 16) {
        skippedCount += 1;
        continue;
      }
      const jid = `${phone}@s.whatsapp.net`;
      const name = typeof item?.name === "string" ? item.name.trim() : "";
      const city = typeof item?.city === "string" ? item.city.trim() : "";
      const address = typeof item?.address === "string" ? item.address.trim() : "";
      const notes = typeof item?.notes === "string" ? item.notes.trim() : "";

      const existing = leadRepo.findByJid(jid, accountId) ?? leadRepo.findByPhone(phone, accountId);
      if (existing) {
        const patch: {
          custom_name?: string;
          city?: string;
          address?: string;
          notes?: string;
        } = {};
        if (name && !existing.custom_name) patch.custom_name = name;
        if (city && !existing.city) patch.city = city;
        if (address && !existing.address) patch.address = address;
        if (notes && !existing.notes) patch.notes = notes;
        const updated =
          Object.keys(patch).length > 0
            ? leadRepo.updateProfile(existing.id, patch) ?? existing
            : existing;
        updatedCount += 1;
        io.emit("lead:updated", {
          accountId,
          lead: { ...updated, labels: labelRepo.getForLead(updated.id) },
        });
      } else {
        const created = leadRepo.upsertFromIncoming({
          accountId,
          jid,
          phone,
          pushName: name || undefined,
          status: "NEW_LEAD",
        });
        const patch: {
          custom_name?: string;
          city?: string;
          address?: string;
          notes?: string;
        } = {};
        if (name) patch.custom_name = name;
        if (city) patch.city = city;
        if (address) patch.address = address;
        if (notes) patch.notes = notes;
        const finalLead =
          Object.keys(patch).length > 0
            ? leadRepo.updateProfile(created.id, patch) ?? created
            : created;
        importedCount += 1;
        io.emit("lead:updated", {
          accountId,
          lead: { ...finalLead, labels: labelRepo.getForLead(finalLead.id) },
        });
      }
    }

    logActivity({
      accountId,
      actor: "admin",
      category: "data",
      action: "import_leads",
      summary: `Admin mengimport ${importedCount} kontak baru (${updatedCount} diperbarui, ${skippedCount} dilewati)`,
    });

    res.json({ ok: true, importedCount, updatedCount, skippedCount });
  });

  apiRouter.post("/leads/sync-recent-history", async (req, res) => {
    const accountId = parseAccountId(req);
    const rawHours = Number((req.body as { hours?: unknown })?.hours ?? 24);
    const rawLimit = Number((req.body as { limit?: unknown })?.limit ?? 25);
    const hours = Number.isFinite(rawHours) ? Math.min(168, Math.max(1, Math.floor(rawHours))) : 24;
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : 25;
    try {
      const result = await syncRecentAccountChatsFromWa(accountId, hours, limit);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menyinkronkan chat terbaru dari HP Utama",
      });
    }
  });

  apiRouter.post("/leads/:id/sync-history", async (req, res) => {
    const accountId = parseAccountId(req);
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead || (lead.account_id ?? 1) !== accountId) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const rawCount = Number((req.body as { count?: unknown })?.count ?? 25);
    const count = Number.isFinite(rawCount) ? Math.min(50, Math.max(5, Math.floor(rawCount))) : 25;
    try {
      const result = await syncLeadHistoryFromWa(accountId, lead.id, count);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal meminta sinkronisasi chat dari HP Utama",
      });
    }
  });

  apiRouter.post("/leads/:id/save-contact", async (req, res) => {
    const leadId = Number(req.params.id);
    try {
      const result = await syncLeadToWhatsAppContact(leadId, { io });
      const savedLead = leadRepo.findById(leadId);
      if (savedLead) {
        logActivity({
          accountId: savedLead.account_id,
          actor: "admin",
          category: "wa",
          action: "save_lead_contact",
          summary: `Admin menyimpan kontak WA untuk ${savedLead.custom_name || savedLead.push_name || savedLead.phone}`,
          target: savedLead.phone,
        });
      }
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menyimpan kontak ke WhatsApp",
      });
    }
  });

  apiRouter.post("/leads/:id/unsave-contact", async (req, res) => {
    const leadId = Number(req.params.id);
    try {
      const result = await unsyncLeadFromWhatsAppContact(leadId, { io });
      logActivity({
        accountId: result.lead.account_id,
        actor: "admin",
        category: "wa",
        action: "unsave_lead_contact",
        summary: `Admin meng-unsave kontak WA ${result.lead.custom_name || result.lead.push_name || result.lead.phone}`,
        target: result.lead.phone,
        detail: result.removedFromWa ? "Dihapus dari kontak WA & status lokal" : "Dihapus dari status lokal",
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal meng-unsave kontak",
      });
    }
  });

  apiRouter.delete("/leads/:id", (req, res) => {
    const leadId = Number(req.params.id);
    const existingLead = leadRepo.findById(leadId);
    const deleted = leadRepo.deleteById(leadId);
    if (!deleted) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }
    io.emit("lead:deleted", { accountId: existingLead?.account_id ?? 1, leadId });
    if (existingLead) {
      logActivity({
        accountId: existingLead.account_id,
        actor: "admin",
        category: "data",
        action: "delete_lead",
        summary: `Admin menghapus chat/prospek ${existingLead.custom_name || existingLead.push_name || existingLead.phone}`,
        target: existingLead.phone,
      });
    }
    res.json({ ok: true, leadId });
  });

  // === WA Labels / Daftar ===
  apiRouter.get("/labels", (req, res) => {
    const accountId = parseAccountId(req);
    res.json({ labels: labelRepo.listActive(accountId) });
  });

  apiRouter.post("/labels/sync", async (req, res) => {
    const accountId = parseAccountId(req);
    try {
      const labels = await resyncWaLabels(accountId);
      io.emit("labels:updated", { accountId, labels });
      logActivity({
        accountId,
        actor: "admin",
        category: "label",
        action: "sync_wa_labels",
        summary: `Admin menyinkronkan label WhatsApp (${labels.length} label aktif)`,
      });
      res.json({ ok: true, labels });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal sinkronisasi daftar dari WA",
      });
    }
  });

  apiRouter.post("/labels", async (req, res) => {
    const accountId = parseAccountId(req);
    const { name, color } = req.body as { name?: string; color?: number };
    const cleanName = name?.trim();
    if (!cleanName) {
      res.status(400).json({ error: "Nama daftar wajib diisi" });
      return;
    }
    try {
      const label = await syncCreateOrUpdateWaLabel(
        {
          name: cleanName,
          color: color ?? 0,
        },
        accountId
      );
      io.emit("labels:updated", { accountId, labels: labelRepo.listActive(accountId) });
      logActivity({
        accountId,
        actor: "admin",
        category: "label",
        action: "create_wa_label",
        summary: `Admin membuat label WA baru "${label.name}"`,
        target: label.name,
      });
      res.json({ label });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal membuat daftar WA",
      });
    }
  });

  apiRouter.put("/labels/:id", async (req, res) => {
    const accountId = parseAccountId(req);
    const { id } = req.params;
    const { name, color } = req.body as { name?: string; color?: number };
    const existing = labelRepo.findById(id, accountId);
    if (!existing) {
      res.status(404).json({ error: "Daftar tidak ditemukan" });
      return;
    }
    try {
      const label = await syncCreateOrUpdateWaLabel(
        {
          id,
          name: name?.trim() || existing.name,
          color: color ?? existing.color,
        },
        accountId
      );
      io.emit("labels:updated", { accountId, labels: labelRepo.listActive(accountId) });
      logActivity({
        accountId,
        actor: "admin",
        category: "label",
        action: "update_wa_label",
        summary: `Admin mengubah label WA "${existing.name}" -> "${label.name}"`,
        target: label.name,
      });
      res.json({ label });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengubah daftar WA",
      });
    }
  });

  apiRouter.delete("/labels/:id", async (req, res) => {
    const accountId = parseAccountId(req);
    const { id } = req.params;
    const existing = labelRepo.findById(id, accountId);
    if (!existing) {
      res.status(404).json({ error: "Daftar tidak ditemukan" });
      return;
    }
    try {
      await syncDeleteWaLabel(existing, accountId);
      io.emit("labels:updated", { accountId, labels: labelRepo.listActive(accountId) });
      logActivity({
        accountId,
        actor: "admin",
        category: "label",
        action: "delete_wa_label",
        summary: `Admin menghapus label WA "${existing.name}"`,
        target: existing.name,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal menghapus daftar WA",
      });
    }
  });

  apiRouter.post("/leads/bulk-labels", async (req, res) => {
    const accountId = parseAccountId(req);
    const { ids, labelId, assign } = req.body as {
      ids?: unknown;
      labelId?: string;
      assign?: boolean;
    };
    if (!Array.isArray(ids) || ids.length === 0) {
      res.status(400).json({ error: "Pilih minimal 1 kontak" });
      return;
    }
    const cleanLabelId = String(labelId ?? "").trim();
    if (!cleanLabelId) {
      res.status(400).json({ error: "Label WA wajib dipilih" });
      return;
    }
    const targetLabel = labelRepo.findById(cleanLabelId, accountId);
    if (!targetLabel || targetLabel.deleted) {
      res.status(404).json({ error: "Label WA tidak ditemukan" });
      return;
    }
    const cleanIds = Array.from(
      new Set(ids.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))
    );
    if (cleanIds.length === 0) {
      res.status(400).json({ error: "Daftar ID kontak tidak valid" });
      return;
    }

    const shouldAssign = Boolean(assign);
    const updatedLeads = [];
    let failed = 0;

    for (const leadId of cleanIds) {
      const lead = leadRepo.findById(leadId);
      if (!lead || (lead.account_id ?? 1) !== accountId) continue;
      try {
        const labels = await syncAssignChatLabel(
          lead.jid,
          lead.id,
          cleanLabelId,
          shouldAssign,
          false,
          accountId
        );
        const latest = leadRepo.findById(lead.id) ?? lead;
        const leadWithLabels = { ...latest, labels };
        io.emit("lead:updated", { accountId, lead: leadWithLabels });
        updatedLeads.push(leadWithLabels);
      } catch {
        failed += 1;
      }
    }

    if (updatedLeads.length > 0) {
      io.emit("crm:updated", { accountId, source: "bulk_labels" });
      logActivity({
        accountId,
        actor: "admin",
        category: "label",
        action: shouldAssign ? "bulk_attach_lead_label" : "bulk_detach_lead_label",
        summary: `Admin ${shouldAssign ? "memasang" : "melepas"} label "${targetLabel.name}" pada ${updatedLeads.length} kontak`,
        target: targetLabel.name,
      });
    }

    res.json({ ok: true, updated: updatedLeads.length, failed, leads: updatedLeads });
  });

  apiRouter.post("/leads/:id/labels", async (req, res) => {
    const leadId = Number(req.params.id);
    const { labelId, assign } = req.body as { labelId?: string; assign?: boolean };
    const lead = leadRepo.findById(leadId);
    if (!lead || !labelId) {
      res.status(404).json({ error: "Prospek atau daftar tidak ditemukan" });
      return;
    }
    const accountId = lead.account_id ?? 1;
    try {
      const labels = await syncAssignChatLabel(lead.jid, lead.id, labelId, Boolean(assign), false, accountId);
      const updatedLead = leadRepo.findById(lead.id);
      if (updatedLead) {
        io.emit("lead:updated", { accountId, lead: { ...updatedLead, labels } });
      }
      io.emit("crm:updated", { accountId, phone: lead.phone });
      const targetLabel = labelRepo.findById(labelId, accountId);
      logActivity({
        accountId,
        actor: "admin",
        category: "label",
        action: assign ? "attach_lead_label" : "detach_lead_label",
        summary: `Admin ${assign ? "menambahkan" : "melepas"} label "${targetLabel?.name || labelId}" pada ${lead.custom_name || lead.push_name || lead.phone}`,
        target: lead.phone,
      });
      res.json({
        ok: true,
        labels,
        ...(updatedLead ? { lead: { ...updatedLead, labels } } : {}),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal memperbarui daftar chat WA",
      });
    }
  });

  apiRouter.get("/messages/search", (req, res) => {
    const accountId = parseAccountId(req);
    const q = String(req.query.q ?? "").trim();
    if (q.length < 2) {
      res.json({ results: [] });
      return;
    }
    const results = messageRepo.searchGlobal(accountId, q, 40);
    res.json({ results });
  });

  apiRouter.get("/leads/:id/messages", (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const rawLimit = Number((req.query as { limit?: unknown }).limit ?? 150);
    const rawBeforeId = Number((req.query as { beforeId?: unknown }).beforeId ?? 0);
    const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, Math.floor(rawLimit))) : 150;
    const beforeId = Number.isInteger(rawBeforeId) && rawBeforeId > 0 ? rawBeforeId : undefined;
    const page = messageRepo.listPageByLeadId(leadId, { limit, beforeId });
    res.json({ lead, messages: page.messages, hasMore: page.hasMore, total: page.total });
  });

  function resolveQuotedTarget(
    leadId: number,
    customerLabel: string,
    replyToMessageId: unknown,
    requireWaMessageId = true
  ) {
    const idNum = Number(replyToMessageId);
    if (!Number.isFinite(idNum) || idNum <= 0) return null;
    const target = messageRepo.findById(idNum);
    if (!target || !messageRepo.resolveSiblingLeadIds(leadId).includes(target.lead_id) || target.is_deleted) {
      return null;
    }
    if (requireWaMessageId && !target.wa_message_id) {
      return null;
    }
    return {
      waMessageId: target.wa_message_id ?? "",
      fromMe: target.sender_type !== "customer",
      senderType: target.sender_type,
      quotedSender: target.sender_type === "customer" ? customerLabel : "Anda",
      content: target.content,
    };
  }

  apiRouter.post("/leads/:id/reply", async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }

    const { content, replyToMessageId } = req.body as { content?: string; replyToMessageId?: number };
    const text = content?.trim();
    if (!text) {
      res.status(400).json({ error: "Pesan tidak boleh kosong" });
      return;
    }

    const accountId = lead.account_id ?? 1;
    const customerLabel = lead.custom_name || lead.push_name || lead.phone;
    const quotedTarget = resolveQuotedTarget(lead.id, customerLabel, replyToMessageId, false);
    try {
      const waMessageId = await sendWhatsAppText(
        lead.jid,
        text,
        false,
        accountId,
        quotedTarget
          ? {
              waMessageId: quotedTarget.waMessageId,
              fromMe: quotedTarget.fromMe,
              content: quotedTarget.content,
            }
          : undefined,
        { channel: "manual_admin", leadId: lead.id }
      );
      const savedMsg = messageRepo.create({
        accountId,
        leadId: lead.id,
        waMessageId,
        senderType: "admin",
        content: text,
        quotedWaMessageId: quotedTarget?.waMessageId ?? null,
        quotedSender: quotedTarget?.quotedSender ?? null,
        quotedContent: quotedTarget?.content ?? null,
      });

      const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
      leadRepo.setUnread(lead.id, false);
      let updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;
      updatedLead = await syncManualOrderAndNameFromText({
        accountId,
        lead: updatedLead,
        text,
        actor: "admin",
        io,
        detectOrder: true,
      });

      const leadWithLabels = { ...updatedLead, labels: labelRepo.getForLead(updatedLead.id) };
      io.emit("chat:message", { accountId, leadId: lead.id, message: savedMsg });
      io.emit("lead:updated", { accountId, lead: leadWithLabels });
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "send_manual_message",
        summary: `Admin membalas chat ${lead.custom_name || lead.push_name || lead.phone}`,
        target: lead.phone,
        detail: text.slice(0, 120),
      });

      res.json({ ok: true, message: savedMsg, lead: leadWithLabels });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim pesan WhatsApp",
      });
    }
  });

  apiRouter.post("/leads/:id/draft-reply", async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = Number.isInteger(leadId) && leadId > 0 ? leadRepo.findById(leadId) : undefined;
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }

    const explicitAccountId = (req.query as Record<string, unknown>)?.accountId ?? (req.body as Record<string, unknown>)?.accountId;
    if (explicitAccountId !== undefined && parseAccountId(req) !== (lead.account_id ?? 1)) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }

    const { draftInstruction, replyToMessageId } = (req.body ?? {}) as {
      draftInstruction?: string;
      replyToMessageId?: number;
    };
    const accountId = lead.account_id ?? 1;
    const customerLabel = lead.custom_name || lead.push_name || lead.phone;
    const quotedTarget = resolveQuotedTarget(lead.id, customerLabel, replyToMessageId, false);

    try {
      const result = await generateInboxReplyDraft(lead, {
        instructionDraft: typeof draftInstruction === "string" ? draftInstruction : undefined,
        quotedContent: quotedTarget?.content,
        quotedSenderType: quotedTarget?.senderType,
      });
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "ai_draft_reply",
        summary: `Admin membuat draft balasan AI (${result.mode}) untuk ${customerLabel} (${result.tokensUsed} token • ${formatUsdCost(result.costUsd)})`,
        target: lead.phone,
        detail: result.draft.slice(0, 120),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal membuat saran balasan AI",
      });
    }
  });

  apiRouter.patch("/leads/:id/messages/:msgId", async (req, res) => {
    const leadId = Number(req.params.id);
    const msgId = Number(req.params.msgId);
    const { message } = req.body as { message?: string };
    const text = message?.trim();
    if (!text) {
      res.status(400).json({ error: "Isi pesan tidak boleh kosong" });
      return;
    }

    const lead = leadRepo.findById(leadId);
    const msg = messageRepo.findById(msgId);
    if (!lead || !msg || !messageRepo.resolveSiblingLeadIds(lead.id).includes(msg.lead_id)) {
      res.status(404).json({ error: "Pesan tidak ditemukan" });
      return;
    }
    if (msg.is_deleted) {
      res.status(400).json({ error: "Pesan yang sudah ditarik tidak bisa diedit" });
      return;
    }
    if (msg.sender_type === "customer") {
      res.status(400).json({ error: "Hanya pesan yang dikirim admin/bot yang bisa diedit" });
      return;
    }
    if (!msg.wa_message_id) {
      res.status(400).json({ error: "Pesan ini tidak memiliki ID WhatsApp untuk diedit" });
      return;
    }
    const sentAtMs = msg.created_at
      ? Date.parse(msg.created_at.includes("T") ? msg.created_at : `${msg.created_at.replace(" ", "T")}Z`)
      : NaN;
    if (Number.isFinite(sentAtMs) && Date.now() - sentAtMs > 15 * 60 * 1000) {
      res.status(400).json({
        error: "Batas waktu edit pesan WhatsApp (15 menit) sudah lewat",
      });
      return;
    }

    const accountId = lead.account_id ?? 1;
    try {
      await editWhatsAppText(lead.jid, msg.wa_message_id, text, accountId);
      const updated = messageRepo.updateContent(msg.id, text, true) ?? { ...msg, content: text };
      io.emit("chat:message_updated", { accountId, leadId: lead.id, message: updated });
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "edit_message",
        summary: `Admin mengedit pesan ke ${lead.custom_name || lead.push_name || lead.phone}`,
        target: lead.phone,
        detail: text.slice(0, 120),
      });
      res.json({ ok: true, message: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengedit pesan WhatsApp",
      });
    }
  });

  apiRouter.delete("/leads/:id/messages/:msgId", async (req, res) => {
    const leadId = Number(req.params.id);
    const msgId = Number(req.params.msgId);
    const lead = leadRepo.findById(leadId);
    const msg = messageRepo.findById(msgId);
    if (!lead || !msg || !messageRepo.resolveSiblingLeadIds(lead.id).includes(msg.lead_id)) {
      res.status(404).json({ error: "Pesan tidak ditemukan" });
      return;
    }
    if (msg.is_deleted) {
      res.json({ ok: true, message: msg });
      return;
    }
    if (msg.sender_type === "customer") {
      res.status(400).json({ error: "Hanya pesan yang dikirim admin/bot yang bisa ditarik" });
      return;
    }

    const accountId = lead.account_id ?? 1;
    try {
      if (msg.wa_message_id) {
        await deleteWhatsAppMessage(lead.jid, msg.wa_message_id, accountId);
      }
      const updated = messageRepo.markDeleted(msg.id) ?? { ...msg, is_deleted: 1 };
      io.emit("chat:message_updated", { accountId, leadId: lead.id, message: updated });
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "delete_message",
        summary: `Admin menarik/menghapus pesan ke ${lead.custom_name || lead.push_name || lead.phone}`,
        target: lead.phone,
      });
      res.json({ ok: true, message: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal menarik pesan WhatsApp",
      });
    }
  });

  apiRouter.post("/leads/:id/pin", (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const pinned = Boolean((req.body as { pinned?: boolean })?.pinned);
    const updated = leadRepo.setPinned(lead.id, pinned) ?? lead;
    const accountId = updated.account_id ?? 1;
    const leadWithLabels = { ...updated, labels: labelRepo.getForLead(updated.id) };
    io.emit("lead:updated", { accountId, lead: leadWithLabels });
    res.json({ lead: leadWithLabels });
  });

  apiRouter.post("/leads/:id/unread", (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const unread = Boolean((req.body as { unread?: boolean })?.unread);
    const updated = leadRepo.setUnread(lead.id, unread) ?? lead;
    const accountId = updated.account_id ?? 1;
    const leadWithLabels = { ...updated, labels: labelRepo.getForLead(updated.id) };
    invalidateStatsCache(accountId);
    io.emit("lead:updated", { accountId, lead: leadWithLabels });
    res.json({ lead: leadWithLabels });
  });

  apiRouter.post("/leads/:id/orders", async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }

    const body = req.body as {
      customerName?: string;
      phone?: string;
      address?: string;
      itemsSummary?: string;
      notes?: string;
    };
    const itemsSummary = String(body.itemsSummary ?? "").trim();
    const address = String(body.address ?? "").trim();
    if (!itemsSummary || !address) {
      res.status(400).json({ error: "Ringkasan pesanan dan alamat wajib diisi" });
      return;
    }

    const accountId = lead.account_id ?? 1;
    const customerName =
      String(body.customerName ?? "").trim() ||
      lead.custom_name ||
      lead.push_name ||
      lead.phone;
    const phone = String(body.phone ?? "").trim().replace(/\D/g, "") || lead.phone;
    const notes = String(body.notes ?? "").trim();

    const order = orderRepo.create({
      accountId,
      leadId: lead.id,
      customerName,
      phone,
      address,
      itemsSummary,
      notes,
    });

    if (
      lead.status !== "WHITELIST" &&
      customerName &&
      customerName !== lead.phone &&
      customerName !== lead.custom_name
    ) {
      leadRepo.updateCustomName(lead.id, customerName);
    }
    if (lead.status !== "WHITELIST") {
      leadRepo.updateStatus(lead.id, "CLOSING");
    }
    const updatedLead = leadRepo.findById(lead.id) ?? lead;
    if (lead.status !== "WHITELIST") {
      await applyAutoLabelRules(lead.id, "on_order");
      await applyAutoLabelRules(lead.id, "on_status", { status: "CLOSING" });
    }
    void maybeAutoForwardOrderToCourierGroup(accountId, order, updatedLead, io);

    const leadWithLabels = { ...updatedLead, labels: labelRepo.getForLead(updatedLead.id) };
    invalidateStatsCache(accountId);
    io.emit("order:created", { accountId, order, lead: leadWithLabels });
    io.emit("lead:updated", { accountId, lead: leadWithLabels });
    logActivity({
      accountId,
      actor: "admin",
      category: "order",
      action: "save_manual_order",
      summary: `Admin mencatat Order #${order.id} untuk ${customerName} (${itemsSummary})`,
      target: lead.phone,
    });

    res.json({ ok: true, order, lead: leadWithLabels });
  });

  apiRouter.post("/leads/open-from-group", async (req, res) => {
    const accountId = parseAccountId(req);
    const body = (req.body ?? {}) as { query?: unknown; groupJid?: unknown };
    const rawQuery = typeof body.query === "string" ? body.query.trim().replace(/^~+/, "").trim() : "";
    const groupJid = typeof body.groupJid === "string" ? body.groupJid.trim() : "";
    if (!rawQuery) {
      res.status(400).json({ error: "Nama atau nomor pengirim tidak boleh kosong" });
      return;
    }

    const digits = rawQuery.replace(/\D/g, "");
    const looksLikePhone = digits.length >= 8 && /^[\d+\s\-().]+$/.test(rawQuery);

    const openByPhone = (phoneInput: string, displayName?: string) => {
      const normalized = normalizeIndoPhone(phoneInput);
      if (!normalized || normalized.length < 8) return null;
      const existing =
        leadRepo.findByPhone(normalized, accountId) ??
        leadRepo.findByJid(`${normalized}@s.whatsapp.net`, accountId);
      if (existing) {
        return {
          ...existing,
          labels: labelRepo.getForLead(existing.id),
        };
      }
      const created = leadRepo.upsertFromIncoming({
        accountId,
        jid: `${normalized}@s.whatsapp.net`,
        phone: normalized,
        pushName: displayName && displayName !== rawQuery ? displayName : undefined,
        status: "NEW_LEAD",
        markUnread: false,
      });
      const enriched = { ...created, labels: labelRepo.getForLead(created.id) };
      io.emit("lead:updated", { accountId, lead: enriched });
      return enriched;
    };

    if (looksLikePhone) {
      const lead = openByPhone(digits);
      if (lead) {
        res.json({ ok: true, lead });
        return;
      }
    }

    // Search existing private leads by exact name first, then partial name
    const db = getDb();
    const qLower = rawQuery.toLowerCase();
    const exactRow = db
      .prepare(
        `SELECT id FROM leads
         WHERE account_id = ?
           AND jid NOT LIKE '%@g.us'
           AND (lower(trim(COALESCE(custom_name, ''))) = ? OR lower(trim(COALESCE(push_name, ''))) = ?)
         ORDER BY last_message_at DESC, id DESC
         LIMIT 1`
      )
      .get(accountId, qLower, qLower) as { id: number } | undefined;

    if (exactRow) {
      const found = leadRepo.findById(exactRow.id);
      if (found) {
        res.json({ ok: true, lead: { ...found, labels: labelRepo.getForLead(found.id) } });
        return;
      }
    }

    // Try resolving participant from WhatsApp group metadata if connected
    if (groupJid && groupJid.endsWith("@g.us")) {
      const sock = getWaSocket(accountId);
      if (sock) {
        try {
          const meta = await sock.groupMetadata(groupJid);
          const participants = meta?.participants ?? [];
          for (const p of participants as Array<{
            id?: string;
            lid?: string;
            phoneNumber?: string;
            notify?: string;
            name?: string;
          }>) {
            const pName = (p.notify || p.name || "").trim().replace(/^~+/, "").trim();
            if (!pName || pName.toLowerCase() !== qLower) continue;
            let resolvedPhone = p.phoneNumber ? extractPhoneFromJid(p.phoneNumber) : "";
            if (!resolvedPhone && p.id?.endsWith("@s.whatsapp.net")) {
              resolvedPhone = extractPhoneFromJid(p.id);
            }
            if (!resolvedPhone && p.id?.endsWith("@lid")) {
              const lidStore = (
                sock as { signalRepository?: { lidMapping?: { getPNForLID?: (l: string) => Promise<string | null> } } }
              ).signalRepository?.lidMapping;
              if (lidStore?.getPNForLID) {
                const pn = await lidStore.getPNForLID(p.id).catch(() => null);
                if (pn) resolvedPhone = extractPhoneFromJid(pn);
              }
            }
            if (resolvedPhone) {
              const lead = openByPhone(resolvedPhone, pName);
              if (lead) {
                res.json({ ok: true, lead });
                return;
              }
            }
          }
        } catch {
          // ignore groupMetadata error and fall back to 404
        }
      }
    }

    res.status(404).json({
      error: `Nomor WhatsApp untuk "${rawQuery}" belum ditemukan di kontak/grup`,
    });
  });

  apiRouter.post("/leads/:id/forward-courier-group", async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }

    const accountId = lead.account_id ?? 1;
    const body = (req.body ?? {}) as {
      text?: unknown;
      groupJids?: unknown;
      groupJid?: unknown;
    };
    const rawText = typeof body.text === "string" ? body.text.trim() : "";

    let targetGroupJids: string[] = [];
    if (Array.isArray(body.groupJids)) {
      targetGroupJids = body.groupJids
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.endsWith("@g.us"));
      if (targetGroupJids.length === 0) {
        res.status(400).json({ error: "Pilih minimal 1 grup WA Kurir tujuan" });
        return;
      }
    } else if (typeof body.groupJid === "string" && body.groupJid.trim()) {
      const single = body.groupJid.trim();
      if (!single.endsWith("@g.us")) {
        res.status(400).json({ error: "Grup WA Kurir tujuan tidak valid" });
        return;
      }
      targetGroupJids = [single];
    } else {
      const configured = getConfiguredCourierGroups(accountId);
      if (configured.length === 0) {
        res.status(400).json({ error: "Grup WA Kurir belum dipilih di Pengaturan" });
        return;
      }
      targetGroupJids = [configured[0].jid];
    }

    let textToSend = rawText;
    if (!textToSend) {
      const latestOrder = orderRepo.findLatestForLead(lead.id, lead.phone, accountId);
      if (latestOrder) {
        textToSend = renderCourierOrderMessage(accountId, latestOrder, lead);
      } else {
        textToSend = [
          `📦 *INFO ORDER (${lead.custom_name || lead.push_name || lead.phone})*`,
          `No. WA : ${lead.phone}`,
          `Alamat : ${lead.address || "-"}`,
        ].join("\n");
      }
    }

    try {
      const { results, failed } = await forwardToCourierGroups(
        accountId,
        textToSend,
        targetGroupJids,
        io,
        rawText ? undefined : lead.shareloc_url
      );
      res.json({
        ok: true,
        groupJid: results[0].groupJid,
        waMessageId: results[0].waMessageId,
        results,
        failed,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal meneruskan ke Grup Kurir",
      });
    }
  });

  apiRouter.post("/leads/:id/send-image", uploadImage.single("image"), async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }

    const file = req.file;
    if (!file || !file.mimetype.startsWith("image/")) {
      res.status(400).json({ error: "File gambar wajib dilampirkan" });
      return;
    }

    const caption = typeof req.body?.caption === "string" ? req.body.caption.trim() : "";
    const accountId = lead.account_id ?? 1;
    const customerLabel = lead.custom_name || lead.push_name || lead.phone;
    const quotedTarget = resolveQuotedTarget(lead.id, customerLabel, req.body?.replyToMessageId);

    try {
      const waMessageId = await sendWhatsAppImage(
        lead.jid,
        file.buffer,
        caption,
        accountId,
        quotedTarget
          ? {
              waMessageId: quotedTarget.waMessageId,
              fromMe: quotedTarget.fromMe,
              content: quotedTarget.content,
            }
          : undefined,
        { channel: "manual_admin", leadId: lead.id }
      );
      const mediaUrl = saveOutgoingMediaBuffer(file.buffer, file.mimetype, file.originalname);
      const savedMsg = messageRepo.create({
        accountId,
        leadId: lead.id,
        waMessageId,
        senderType: "admin",
        messageType: "image",
        content: caption || "📷 Foto",
        mediaUrl,
        mediaMime: file.mimetype,
        mediaName: file.originalname,
        quotedWaMessageId: quotedTarget?.waMessageId ?? null,
        quotedSender: quotedTarget?.quotedSender ?? null,
        quotedContent: quotedTarget?.content ?? null,
      });

      const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
      leadRepo.setUnread(lead.id, false);
      let updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;
      if (caption) {
        updatedLead = await syncManualOrderAndNameFromText({
          accountId,
          lead: updatedLead,
          text: caption,
          actor: "admin",
          io,
          detectOrder: true,
        });
      }

      const leadWithLabels = { ...updatedLead, labels: labelRepo.getForLead(updatedLead.id) };
      io.emit("chat:message", { accountId, leadId: lead.id, message: savedMsg });
      io.emit("lead:updated", { accountId, lead: leadWithLabels });
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "send_manual_image",
        summary: `Admin mengirim gambar ke ${lead.custom_name || lead.push_name || lead.phone}`,
        target: lead.phone,
        detail: caption ? caption.slice(0, 120) : "(tanpa caption)",
      });

      res.json({ ok: true, message: savedMsg, lead: leadWithLabels });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim gambar WhatsApp",
      });
    }
  });

  apiRouter.post("/leads/:id/send-document", uploadImage.single("file"), async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }

    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "File dokumen wajib dilampirkan" });
      return;
    }

    const caption = typeof req.body?.caption === "string" ? req.body.caption.trim() : "";
    const accountId = lead.account_id ?? 1;
    const customerLabel = lead.custom_name || lead.push_name || lead.phone;
    const quotedTarget = resolveQuotedTarget(lead.id, customerLabel, req.body?.replyToMessageId);
    const fileName = file.originalname || "dokumen";

    try {
      const waMessageId = await sendWhatsAppDocument(
        lead.jid,
        file.buffer,
        fileName,
        file.mimetype,
        caption,
        accountId,
        quotedTarget
          ? {
              waMessageId: quotedTarget.waMessageId,
              fromMe: quotedTarget.fromMe,
              content: quotedTarget.content,
            }
          : undefined
      );
      const mediaUrl = saveOutgoingMediaBuffer(file.buffer, file.mimetype, fileName);
      const savedMsg = messageRepo.create({
        accountId,
        leadId: lead.id,
        waMessageId,
        senderType: "admin",
        messageType: "document",
        content: caption ? `📄 ${fileName}\n${caption}` : `📄 ${fileName}`,
        mediaUrl,
        mediaMime: file.mimetype,
        mediaName: fileName,
        quotedWaMessageId: quotedTarget?.waMessageId ?? null,
        quotedSender: quotedTarget?.quotedSender ?? null,
        quotedContent: quotedTarget?.content ?? null,
      });

      const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
      leadRepo.setUnread(lead.id, false);
      let updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;
      if (caption) {
        updatedLead = await syncManualOrderAndNameFromText({
          accountId,
          lead: updatedLead,
          text: caption,
          actor: "admin",
          io,
          detectOrder: true,
        });
      }

      const leadWithLabels = { ...updatedLead, labels: labelRepo.getForLead(updatedLead.id) };
      io.emit("chat:message", { accountId, leadId: lead.id, message: savedMsg });
      io.emit("lead:updated", { accountId, lead: leadWithLabels });
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "send_manual_document",
        summary: `Admin mengirim dokumen (${fileName}) ke ${customerLabel}`,
        target: lead.phone,
        detail: caption ? caption.slice(0, 120) : fileName,
      });

      res.json({ ok: true, message: savedMsg, lead: leadWithLabels });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim dokumen WhatsApp",
      });
    }
  });

  apiRouter.post("/leads/:id/send-video", uploadImage.single("file"), async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }

    const file = req.file;
    if (!file || !file.mimetype.startsWith("video/")) {
      res.status(400).json({ error: "File video wajib dilampirkan" });
      return;
    }

    const caption = typeof req.body?.caption === "string" ? req.body.caption.trim() : "";
    const accountId = lead.account_id ?? 1;
    const customerLabel = lead.custom_name || lead.push_name || lead.phone;
    const quotedTarget = resolveQuotedTarget(lead.id, customerLabel, req.body?.replyToMessageId);

    try {
      const waMessageId = await sendWhatsAppVideo(
        lead.jid,
        file.buffer,
        file.mimetype,
        caption,
        accountId,
        quotedTarget
          ? {
              waMessageId: quotedTarget.waMessageId,
              fromMe: quotedTarget.fromMe,
              content: quotedTarget.content,
            }
          : undefined,
        { channel: "manual_admin", leadId: lead.id }
      );
      const mediaUrl = saveOutgoingMediaBuffer(file.buffer, file.mimetype, file.originalname);
      const savedMsg = messageRepo.create({
        accountId,
        leadId: lead.id,
        waMessageId,
        senderType: "admin",
        messageType: "video",
        content: caption || "🎥 Video",
        mediaUrl,
        mediaMime: file.mimetype,
        mediaName: file.originalname,
        quotedWaMessageId: quotedTarget?.waMessageId ?? null,
        quotedSender: quotedTarget?.quotedSender ?? null,
        quotedContent: quotedTarget?.content ?? null,
      });

      const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
      leadRepo.setUnread(lead.id, false);
      let updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;
      if (caption) {
        updatedLead = await syncManualOrderAndNameFromText({
          accountId,
          lead: updatedLead,
          text: caption,
          actor: "admin",
          io,
          detectOrder: true,
        });
      }

      const leadWithLabels = { ...updatedLead, labels: labelRepo.getForLead(updatedLead.id) };
      io.emit("chat:message", { accountId, leadId: lead.id, message: savedMsg });
      io.emit("lead:updated", { accountId, lead: leadWithLabels });
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "send_manual_video",
        summary: `Admin mengirim video ke ${customerLabel}`,
        target: lead.phone,
        detail: caption ? caption.slice(0, 120) : file.originalname,
      });

      res.json({ ok: true, message: savedMsg, lead: leadWithLabels });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim video WhatsApp",
      });
    }
  });

  apiRouter.post("/leads/:id/send-audio", uploadImage.single("file"), async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }

    const file = req.file;
    if (!file || !file.mimetype.startsWith("audio/")) {
      res.status(400).json({ error: "File audio / voice note wajib dilampirkan" });
      return;
    }

    const accountId = lead.account_id ?? 1;
    const customerLabel = lead.custom_name || lead.push_name || lead.phone;
    const quotedTarget = resolveQuotedTarget(lead.id, customerLabel, req.body?.replyToMessageId);
    const ptt = String(req.body?.ptt ?? "true") !== "false";

    try {
      const waMessageId = await sendWhatsAppAudio(
        lead.jid,
        file.buffer,
        file.mimetype,
        ptt,
        accountId,
        quotedTarget
          ? {
              waMessageId: quotedTarget.waMessageId,
              fromMe: quotedTarget.fromMe,
              content: quotedTarget.content,
            }
          : undefined,
        { channel: "manual_admin", leadId: lead.id }
      );
      const mediaUrl = saveOutgoingMediaBuffer(file.buffer, file.mimetype, file.originalname || "voice-note.ogg");
      const savedMsg = messageRepo.create({
        accountId,
        leadId: lead.id,
        waMessageId,
        senderType: "admin",
        messageType: "audio",
        content: "🎤 Voice Note",
        mediaUrl,
        mediaMime: file.mimetype,
        mediaName: file.originalname || "voice-note.ogg",
        quotedWaMessageId: quotedTarget?.waMessageId ?? null,
        quotedSender: quotedTarget?.quotedSender ?? null,
        quotedContent: quotedTarget?.content ?? null,
      });

      const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
      leadRepo.setUnread(lead.id, false);
      const updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;
      const leadWithLabels = { ...updatedLead, labels: labelRepo.getForLead(updatedLead.id) };
      io.emit("chat:message", { accountId, leadId: lead.id, message: savedMsg });
      io.emit("lead:updated", { accountId, lead: leadWithLabels });
      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "send_manual_audio",
        summary: `Admin mengirim voice note ke ${customerLabel}`,
        target: lead.phone,
      });

      res.json({ ok: true, message: savedMsg, lead: leadWithLabels });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim voice note WhatsApp",
      });
    }
  });

  apiRouter.post("/leads/:id/forward-messages", async (req, res) => {
    const sourceLeadId = Number(req.params.id);
    const sourceLead = leadRepo.findById(sourceLeadId);
    if (!sourceLead) {
      res.status(404).json({ error: "Prospek sumber tidak ditemukan" });
      return;
    }
    const accountId = sourceLead.account_id ?? 1;

    const { messageIds, targetLeadIds } = (req.body ?? {}) as {
      messageIds?: number[];
      targetLeadIds?: number[];
    };
    const cleanMsgIds = Array.isArray(messageIds)
      ? Array.from(new Set(messageIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)))
      : [];
    const cleanTargetIds = Array.isArray(targetLeadIds)
      ? Array.from(new Set(targetLeadIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)))
      : [];

    if (cleanMsgIds.length === 0 || cleanTargetIds.length === 0) {
      res.status(400).json({ error: "Pilih minimal 1 pesan dan 1 kontak/grup tujuan" });
      return;
    }

    const sourceMessages = messageRepo
      .listByLeadId(sourceLead.id, 500)
      .filter((m) => cleanMsgIds.includes(m.id));
    if (sourceMessages.length === 0) {
      res.status(404).json({ error: "Pesan yang dipilih tidak ditemukan" });
      return;
    }

    const targetLeads = cleanTargetIds
      .map((tid) => leadRepo.findById(tid))
      .filter((l): l is NonNullable<typeof l> => Boolean(l) && (l!.account_id ?? 1) === accountId);

    if (targetLeads.length === 0) {
      res.status(404).json({ error: "Kontak/grup tujuan tidak valid untuk akun ini" });
      return;
    }

    const mediaDir = getMediaDir();
    const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
    let forwardedCount = 0;

    try {
      for (const targetLead of targetLeads) {
        for (const msg of sourceMessages) {
          let waMessageId: string | null = null;
          let sentMediaUrl: string | null = msg.media_url ?? null;
          const caption = msg.content && !["📷 Foto", "🎥 Video", "🎤 Voice Note"].includes(msg.content) ? msg.content : "";

          if (msg.media_url && msg.media_url.startsWith("/api/media/")) {
            const fileName = path.basename(decodeURIComponent(msg.media_url.slice("/api/media/".length)));
            const fullPath = path.join(mediaDir, fileName);
            if (fs.existsSync(fullPath)) {
              const buf = fs.readFileSync(fullPath);
              if (msg.message_type === "image") {
                waMessageId = await sendWhatsAppImage(targetLead.jid, buf, caption, accountId, undefined, {
                  channel: "manual_admin",
                  leadId: targetLead.id,
                });
              } else if (msg.message_type === "video") {
                waMessageId = await sendWhatsAppVideo(
                  targetLead.jid,
                  buf,
                  msg.media_mime || "video/mp4",
                  caption,
                  accountId,
                  undefined,
                  { channel: "manual_admin", leadId: targetLead.id }
                );
              } else if (msg.message_type === "audio") {
                waMessageId = await sendWhatsAppAudio(
                  targetLead.jid,
                  buf,
                  msg.media_mime || "audio/ogg; codecs=opus",
                  true,
                  accountId,
                  undefined,
                  { channel: "manual_admin", leadId: targetLead.id }
                );
              } else {
                waMessageId = await sendWhatsAppDocument(
                  targetLead.jid,
                  buf,
                  msg.media_name || fileName,
                  msg.media_mime || "application/octet-stream",
                  caption,
                  accountId
                );
              }
            }
          }

          if (!waMessageId) {
            sentMediaUrl = null;
            waMessageId = await sendWhatsAppText(
              targetLead.jid,
              msg.content,
              false,
              accountId,
              undefined,
              { channel: "manual_admin", leadId: targetLead.id }
            );
          }

          const savedMsg = messageRepo.create({
            accountId,
            leadId: targetLead.id,
            waMessageId,
            senderType: "admin",
            messageType: sentMediaUrl ? msg.message_type : "text",
            content: msg.content,
            mediaUrl: sentMediaUrl,
            mediaMime: sentMediaUrl ? msg.media_mime : null,
            mediaName: sentMediaUrl ? msg.media_name : null,
          });
          io.emit("chat:message", { accountId, leadId: targetLead.id, message: savedMsg });
          forwardedCount += 1;
        }

        leadRepo.setUnread(targetLead.id, false);
        const updatedTarget = leadRepo.setPaused(targetLead.id, true, pauseMinutes) ?? targetLead;
        const leadWithLabels = { ...updatedTarget, labels: labelRepo.getForLead(updatedTarget.id) };
        io.emit("lead:updated", { accountId, lead: leadWithLabels });
      }

      logActivity({
        accountId,
        actor: "admin",
        category: "chat",
        action: "forward_messages",
        summary: `Admin meneruskan ${sourceMessages.length} pesan ke ${targetLeads.length} chat`,
        target: sourceLead.phone,
      });

      res.json({ ok: true, forwardedCount, targetCount: targetLeads.length });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal meneruskan pesan",
      });
    }
  });

  apiRouter.post("/leads/:id/typing", async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }
    const isTyping = Boolean(req.body?.isTyping);
    const sent = await sendWhatsAppTypingPresence(lead.jid, isTyping, lead.account_id ?? 1);
    res.json({ ok: true, sent });
  });

  apiRouter.post("/leads/:id/messages/:msgId/react", async (req, res) => {
    const leadId = Number(req.params.id);
    const msgId = Number(req.params.msgId);
    const emoji = typeof req.body?.emoji === "string" ? req.body.emoji.trim() : "";

    const lead = leadRepo.findById(leadId);
    const msg = messageRepo.findById(msgId);
    if (!lead || !msg || !messageRepo.resolveSiblingLeadIds(lead.id).includes(msg.lead_id)) {
      res.status(404).json({ error: "Pesan tidak ditemukan" });
      return;
    }
    if (msg.is_deleted || !msg.wa_message_id) {
      res.status(400).json({ error: "Pesan ini tidak dapat diberi reaksi" });
      return;
    }

    const accountId = lead.account_id ?? 1;
    try {
      await sendWhatsAppReaction(
        lead.jid,
        msg.wa_message_id,
        msg.sender_type !== "customer",
        emoji,
        accountId
      );
      const updated =
        messageRepo.upsertReactionByWaId(msg.wa_message_id, accountId, "Anda", emoji) ?? msg;
      io.emit("chat:message_updated", { accountId, leadId: lead.id, message: updated });
      res.json({ ok: true, message: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim reaksi WhatsApp",
      });
    }
  });

  apiRouter.post("/leads/:id/toggle-pause", (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const nextPaused = !leadRepo.isCurrentlyPaused(lead);
    const updated = leadRepo.setPaused(leadId, nextPaused);
    if (updated) {
      const leadWithLabels = { ...updated, labels: labelRepo.getForLead(updated.id) };
      invalidateStatsCache(updated.account_id);
      io.emit("lead:updated", { accountId: updated.account_id, lead: leadWithLabels });
      logActivity({
        accountId: updated.account_id,
        actor: "admin",
        category: "chat",
        action: nextPaused ? "pause_ai" : "resume_ai",
        summary: `Admin ${nextPaused ? "menjeda" : "mengaktifkan"} AI untuk ${updated.custom_name || updated.push_name || updated.phone}`,
        target: updated.phone,
      });
      res.json({ lead: leadWithLabels });
      return;
    }
    res.json({ lead: updated });
  });

  apiRouter.post("/leads/:id/toggle-crm-pause", (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const accountId = lead.account_id ?? 1;
    const existingCrm = crmRepo.findForLead(lead.id, lead.phone, accountId);
    const currentlyPaused =
      Boolean(lead.crm_paused) || (existingCrm ? !existingCrm.crm_enabled : false);
    const bodyPaused = (req.body as { paused?: unknown })?.paused;
    const nextPaused = typeof bodyPaused === "boolean" ? bodyPaused : !currentlyPaused;

    const updatedLead = leadRepo.setCrmPaused(lead.id, nextPaused) ?? lead;
    const updatedCrm = existingCrm
      ? crmRepo.update(existingCrm.id, { crm_enabled: !nextPaused })
      : undefined;

    if (updatedCrm) {
      io.emit("crm:updated", { accountId, contact: updatedCrm });
    }
    const enrichedLead = {
      ...updatedLead,
      labels: labelRepo.getForLead(updatedLead.id),
      crmInfo: updatedCrm
        ? {
            crm_step: updatedCrm.crm_step,
            crm_enabled: updatedCrm.crm_enabled,
            last_order_at: updatedCrm.last_order_at,
            last_crm_at: updatedCrm.last_crm_at,
            source: updatedCrm.source,
          }
        : undefined,
    };
    io.emit("lead:updated", { accountId, lead: enrichedLead });
    logActivity({
      accountId,
      actor: "admin",
      category: "crm",
      action: nextPaused ? "pause_crm" : "resume_crm",
      summary: `Admin ${nextPaused ? "menjeda" : "mengaktifkan"} CRM untuk ${updatedLead.custom_name || updatedLead.push_name || updatedLead.phone}`,
      target: updatedLead.phone,
    });
    res.json({ contact: updatedCrm ?? null, paused: nextPaused, lead: enrichedLead });
  });

  apiRouter.post("/leads/sync-recent-history", async (req, res) => {
    const accountId = parseAccountId(req);
    const rawHours = Number((req.body as { hours?: unknown })?.hours ?? 24);
    const rawLimit = Number((req.body as { limit?: unknown })?.limit ?? 25);
    const hours = Number.isFinite(rawHours) ? Math.min(168, Math.max(1, Math.floor(rawHours))) : 24;
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : 25;
    try {
      const result = await syncRecentAccountChatsFromWa(accountId, hours, limit);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menyinkronkan chat terbaru dari HP Utama",
      });
    }
  });

  apiRouter.post("/leads/:id/sync-history", async (req, res) => {
    const accountId = parseAccountId(req);
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead || (lead.account_id ?? 1) !== accountId) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const rawCount = Number((req.body as { count?: unknown })?.count ?? 25);
    const count = Number.isFinite(rawCount) ? Math.min(50, Math.max(5, Math.floor(rawCount))) : 25;
    try {
      const result = await syncLeadHistoryFromWa(accountId, lead.id, count);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal meminta sinkronisasi chat dari HP Utama",
      });
    }
  });

  apiRouter.post("/leads/:id/toggle-followup-pause", (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const bodyPaused = (req.body as { paused?: unknown })?.paused;
    const nextPaused =
      typeof bodyPaused === "boolean" ? bodyPaused : !Boolean(lead.followup_paused);
    const updated = leadRepo.setFollowUpPaused(leadId, nextPaused);
    if (updated) {
      const leadWithLabels = { ...updated, labels: labelRepo.getForLead(updated.id) };
      invalidateStatsCache(updated.account_id);
      io.emit("lead:updated", { accountId: updated.account_id, lead: leadWithLabels });
      logActivity({
        accountId: updated.account_id,
        actor: "admin",
        category: "followup",
        action: nextPaused ? "pause_followup" : "resume_followup",
        summary: `Admin ${nextPaused ? "menjeda" : "mengaktifkan"} Follow-Up untuk ${updated.custom_name || updated.push_name || updated.phone}`,
        target: updated.phone,
      });
      res.json({ lead: leadWithLabels });
      return;
    }
    res.json({ lead: updated });
  });

  apiRouter.post("/leads/:id/toggle-crm-pause", (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const accountId = lead.account_id ?? 1;
    const existingCrm = crmRepo.findForLead(lead.id, lead.phone, accountId);
    const currentlyPaused =
      Boolean(lead.crm_paused) || (existingCrm ? !existingCrm.crm_enabled : false);
    const bodyPaused = (req.body as { paused?: unknown })?.paused;
    const nextPaused = typeof bodyPaused === "boolean" ? bodyPaused : !currentlyPaused;

    const updatedLead = leadRepo.setCrmPaused(lead.id, nextPaused) ?? lead;
    const updatedCrm = existingCrm
      ? crmRepo.update(existingCrm.id, { crm_enabled: !nextPaused })
      : undefined;

    if (updatedCrm) {
      io.emit("crm:updated", { accountId, contact: updatedCrm });
    }
    const enrichedLead = {
      ...updatedLead,
      labels: labelRepo.getForLead(updatedLead.id),
      crmInfo: updatedCrm
        ? {
            crm_step: updatedCrm.crm_step,
            crm_enabled: updatedCrm.crm_enabled,
            last_order_at: updatedCrm.last_order_at,
            last_crm_at: updatedCrm.last_crm_at,
            source: updatedCrm.source,
          }
        : undefined,
    };
    io.emit("lead:updated", { accountId, lead: enrichedLead });
    logActivity({
      accountId,
      actor: "admin",
      category: "crm",
      action: nextPaused ? "pause_crm" : "resume_crm",
      summary: `Admin ${nextPaused ? "menjeda" : "mengaktifkan"} CRM untuk ${updatedLead.custom_name || updatedLead.push_name || updatedLead.phone}`,
      target: updatedLead.phone,
    });
    res.json({ contact: updatedCrm ?? null, paused: nextPaused, lead: enrichedLead });
  });

  apiRouter.post("/leads/sync-recent-history", async (req, res) => {
    const accountId = parseAccountId(req);
    const rawHours = Number((req.body as { hours?: unknown })?.hours ?? 24);
    const rawLimit = Number((req.body as { limit?: unknown })?.limit ?? 25);
    const hours = Number.isFinite(rawHours) ? Math.min(168, Math.max(1, Math.floor(rawHours))) : 24;
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : 25;
    try {
      const result = await syncRecentAccountChatsFromWa(accountId, hours, limit);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menyinkronkan chat terbaru dari HP Utama",
      });
    }
  });

  apiRouter.post("/leads/:id/sync-history", async (req, res) => {
    const accountId = parseAccountId(req);
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead || (lead.account_id ?? 1) !== accountId) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    const rawCount = Number((req.body as { count?: unknown })?.count ?? 25);
    const count = Number.isFinite(rawCount) ? Math.min(50, Math.max(5, Math.floor(rawCount))) : 25;
    try {
      const result = await syncLeadHistoryFromWa(accountId, lead.id, count);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal meminta sinkronisasi chat dari HP Utama",
      });
    }
  });

  apiRouter.get("/orders", (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const accountId = parseAccountId(req);
    const result = orderRepo.query({
      accountId,
      search: q.search,
      status: q.status,
      dateRange: (q.dateRange as "today" | "7d" | "30d" | "all" | "custom") ?? "all",
      startDate: q.startDate,
      endDate: q.endDate,
      page: q.page ? Number(q.page) : 1,
      limit: q.limit ? Number(q.limit) : 100,
    });
    res.json(result);
  });

  apiRouter.get("/orders/export", (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const accountId = parseAccountId(req);
    const csv = orderRepo.exportCsv({
      accountId,
      search: q.search,
      status: q.status,
      dateRange: (q.dateRange as "today" | "7d" | "30d" | "all" | "custom") ?? "all",
      startDate: q.startDate,
      endDate: q.endDate,
    });
    const dateStr = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="orders-${dateStr}.csv"`);
    res.send(csv);
  });

  apiRouter.patch("/orders/:id", async (req, res) => {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      res.status(400).json({ error: "ID order tidak valid" });
      return;
    }
    const existing = orderRepo.findById(orderId);
    if (!existing) {
      res.status(404).json({ error: "Order tidak ditemukan" });
      return;
    }
    if (req.query.accountId !== undefined && Number(req.query.accountId) !== (existing.account_id ?? 1)) {
      res.status(404).json({ error: "Order tidak ditemukan" });
      return;
    }

    const body = (req.body ?? {}) as {
      status?: OrderStatus;
      customerName?: string;
      phone?: string;
      address?: string;
      itemsSummary?: string;
      notes?: string;
    };

    if (body.status !== undefined && !["PENDING", "CONFIRMED", "CANCELLED"].includes(body.status)) {
      res.status(400).json({ error: "Status order tidak valid" });
      return;
    }

    const patch: {
      status?: OrderStatus;
      customerName?: string;
      phone?: string;
      address?: string;
      itemsSummary?: string;
      notes?: string;
    } = {};

    if (body.status !== undefined) patch.status = body.status;
    if (body.customerName !== undefined) {
      const cleanName = String(body.customerName).trim();
      if (!cleanName) {
        res.status(400).json({ error: "Nama pemesan tidak boleh kosong" });
        return;
      }
      patch.customerName = cleanName;
    }
    if (body.phone !== undefined) {
      const cleanPhone = String(body.phone).trim().replace(/\D/g, "");
      if (cleanPhone.length < 7) {
        res.status(400).json({ error: "Nomor WhatsApp tidak valid" });
        return;
      }
      patch.phone = cleanPhone;
    }
    if (body.itemsSummary !== undefined) {
      const cleanItems = String(body.itemsSummary).trim();
      if (!cleanItems) {
        res.status(400).json({ error: "Ringkasan pesanan wajib diisi" });
        return;
      }
      patch.itemsSummary = cleanItems;
    }
    if (body.address !== undefined) {
      const cleanAddr = String(body.address).trim();
      if (!cleanAddr) {
        res.status(400).json({ error: "Alamat pengiriman wajib diisi" });
        return;
      }
      patch.address = cleanAddr;
    }
    if (body.notes !== undefined) {
      patch.notes = String(body.notes).trim();
    }

    if (Object.keys(patch).length === 0) {
      res.status(400).json({ error: "Tidak ada perubahan data order" });
      return;
    }

    const updated = orderRepo.update(orderId, patch);
    if (!updated) {
      res.status(404).json({ error: "Order tidak ditemukan" });
      return;
    }
    const accountId = updated.account_id ?? 1;
    io.emit("order:updated", { accountId, order: updated });
    const leadBeforePromo = leadRepo.findById(updated.lead_id);
    if (
      updated.status === "CONFIRMED" &&
      leadBeforePromo &&
      ["NEW_LEAD", "ASKING", "INTERESTED", "CLOSING"].includes(leadBeforePromo.status)
    ) {
      leadRepo.updateStatus(leadBeforePromo.id, "ORDERED");
      await applyAutoLabelRules(leadBeforePromo.id, "on_status", { status: "ORDERED" });
    }
    const lead = leadRepo.findById(updated.lead_id);
    if (lead) {
      io.emit("lead:updated", {
        accountId,
        lead: {
          ...lead,
          labels: labelRepo.getForLead(lead.id),
          order_count: orderRepo.countForLead(lead.id),
        },
      });
    }
    const isStatusOnly = Object.keys(patch).length === 1 && patch.status !== undefined;
    logActivity({
      accountId,
      actor: "admin",
      category: "order",
      action: isStatusOnly ? "update_order_status" : "update_order",
      summary: isStatusOnly
        ? `Admin mengubah status Order #${updated.id} (${updated.customer_name}) menjadi ${updated.status}`
        : `Admin memperbarui detail Order #${updated.id} (${updated.customer_name} — ${updated.items_summary})`,
      target: updated.phone,
    });
    res.json({ ok: true, order: updated });
  });

  apiRouter.delete("/orders/:id", (req, res) => {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      res.status(400).json({ error: "ID order tidak valid" });
      return;
    }
    const existing = orderRepo.findById(orderId);
    if (!existing) {
      res.status(404).json({ error: "Order tidak ditemukan" });
      return;
    }
    if (req.query.accountId !== undefined && Number(req.query.accountId) !== (existing.account_id ?? 1)) {
      res.status(404).json({ error: "Order tidak ditemukan" });
      return;
    }

    const deleted = orderRepo.delete(orderId);
    if (!deleted) {
      res.status(404).json({ error: "Order tidak ditemukan" });
      return;
    }
    const accountId = deleted.account_id ?? 1;
    invalidateStatsCache(accountId);
    io.emit("order:deleted", {
      accountId,
      orderId: deleted.id,
      leadId: deleted.lead_id,
    });
    const lead = leadRepo.findById(deleted.lead_id);
    if (lead) {
      io.emit("lead:updated", {
        accountId,
        lead: {
          ...lead,
          labels: labelRepo.getForLead(lead.id),
          order_count: orderRepo.countForLead(lead.id),
        },
      });
    }
    logActivity({
      accountId,
      actor: "admin",
      category: "order",
      action: "delete_order",
      summary: `Admin menghapus Order #${deleted.id} (${deleted.customer_name} — ${deleted.items_summary})`,
      target: deleted.phone,
    });
    res.json({ ok: true, deleted });
  });

}
