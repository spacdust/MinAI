import fs from "node:fs";
import path from "node:path";
import { Router, type Request } from "express";
import multer from "multer";
import type { Server as SocketIOServer } from "socket.io";
import { env } from "../config/env.js";
import {
  accountRepo,
  automationLogRepo,
  crmRepo,
  historySyncRepo,
  labelRepo,
  leadRepo,
  messageRepo,
  orderRepo,
  settingsRepo,
  type LeadStatus,
  type MetricsDateRange,
  type OrderStatus,
} from "../database/repositories.js";
import {
  ALLOWED_KNOWLEDGE_FILES,
  deleteAccountKnowledge,
  getKnowledge,
  initAccountKnowledge,
  isAllowedKnowledgeFile,
  updateKnowledgeFile,
} from "../knowledge/loader.js";
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  generateCrmMessage,
  generateFollowUpMessage,
  scanAvailableModels,
  testKnowledgeChat,
} from "../llm/deepseek.js";
import {
  getAllWaStates,
  getHistorySyncState,
  getWaState,
  isWaLabelSyncReady,
  logoutWhatsApp,
  requestPairingCode,
  resyncWaLabels,
  sendWhatsAppImage,
  sendWhatsAppText,
  startWhatsApp,
  syncAssignChatLabel,
  syncCreateOrUpdateWaLabel,
  syncDeleteWaLabel,
} from "../whatsapp/client.js";
import { applyAutoLabelRules, setAutoLabelerIo } from "../whatsapp/autoLabeler.js";
import {
  formatWhatsAppContactName,
  maybeAutoSaveLeadContact,
  syncLeadToWhatsAppContact,
} from "../whatsapp/contactSync.js";
import { parseCrmRules, sendCrmLayerToContact } from "../whatsapp/crmScheduler.js";
import { parseFollowUpRules, sendFollowUpToLead } from "../whatsapp/followUpScheduler.js";
import { createBackupZipBuffer, getBackupInfo } from "../utils/backup.js";
import { getMediaDir, saveOutgoingMediaBuffer } from "../whatsapp/media.js";

const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

function parseAccountId(req: Request): number {
  const fromQuery = (req.query as Record<string, unknown> | undefined)?.accountId;
  const fromBody = (req.body as Record<string, unknown> | undefined)?.accountId;
  const raw = Number(fromQuery ?? fromBody ?? 1);
  return Number.isInteger(raw) && raw > 0 ? raw : 1;
}

export function createApiRouter(io: SocketIOServer): Router {
  setAutoLabelerIo(io);
  const apiRouter = Router();

  apiRouter.get("/health", (_req, res) => {
    res.json({
      ok: true,
      service: "minai-server",
      timestamp: new Date().toISOString(),
    });
  });

  apiRouter.get("/media/:filename", (req, res) => {
    const safeName = path.basename(req.params.filename);
    const fullPath = path.join(getMediaDir(), safeName);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: "Media tidak ditemukan" });
      return;
    }
    res.sendFile(fullPath);
  });

  // === Multi-Account WhatsApp Management ===
  apiRouter.get("/accounts", (_req, res) => {
    const accounts = accountRepo.list().map((acc) => ({
      ...acc,
      waState: getWaState(acc.id),
    }));
    res.json({ accounts });
  });

  apiRouter.post("/accounts", (req, res) => {
    const { name, mode, copyFromAccountId } = req.body as {
      name?: string;
      mode?: "fresh" | "copy";
      copyFromAccountId?: number;
    };
    const cleanName = name?.trim();
    if (!cleanName) {
      res.status(400).json({ error: "Nama akun wajib diisi" });
      return;
    }
    const created = accountRepo.create(cleanName, {
      mode: mode === "copy" ? "copy" : "fresh",
      copyFromAccountId:
        typeof copyFromAccountId === "number" && copyFromAccountId > 0
          ? copyFromAccountId
          : undefined,
    });
    initAccountKnowledge(created.id, {
      mode: mode === "copy" ? "copy" : "fresh",
      copyFromAccountId:
        typeof copyFromAccountId === "number" && copyFromAccountId > 0
          ? copyFromAccountId
          : undefined,
    });
    void startWhatsApp(io, created.id);
    const account = { ...created, waState: getWaState(created.id) };
    io.emit("accounts:updated", {
      accounts: accountRepo.list().map((acc) => ({ ...acc, waState: getWaState(acc.id) })),
    });
    res.json({ account });
  });

  apiRouter.patch("/accounts/:id", (req, res) => {
    const id = Number(req.params.id);
    const { name } = req.body as { name?: string };
    if (!name?.trim()) {
      res.status(400).json({ error: "Nama akun tidak boleh kosong" });
      return;
    }
    const updated = accountRepo.rename(id, name);
    if (!updated) {
      res.status(404).json({ error: "Akun tidak ditemukan" });
      return;
    }
    io.emit("accounts:updated", {
      accounts: accountRepo.list().map((acc) => ({ ...acc, waState: getWaState(acc.id) })),
    });
    res.json({ account: { ...updated, waState: getWaState(updated.id) } });
  });

  apiRouter.post("/accounts/:id/copy-from", (req, res) => {
    const targetId = Number(req.params.id);
    const { sourceAccountId } = req.body as { sourceAccountId?: number };
    const sourceId = Number(sourceAccountId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: "Akun sumber tidak valid" });
      return;
    }
    if (sourceId === targetId) {
      res.status(400).json({ error: "Akun sumber dan tujuan tidak boleh sama" });
      return;
    }
    try {
      const copiedCount = accountRepo.copySettings(sourceId, targetId);
      const settings = settingsRepo.getAll(targetId);
      io.emit("settings:updated", { accountId: targetId, settings });
      res.json({ ok: true, copiedCount, settings });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menyalin pengaturan akun",
      });
    }
  });

  apiRouter.delete("/accounts/:id", async (req, res) => {
    const id = Number(req.params.id);
    try {
      await logoutWhatsApp(id);
      const ok = accountRepo.deleteById(id);
      if (!ok) {
        res.status(404).json({ error: "Akun tidak ditemukan" });
        return;
      }
      deleteAccountKnowledge(id);
      io.emit("accounts:updated", {
        accounts: accountRepo.list().map((acc) => ({ ...acc, waState: getWaState(acc.id) })),
      });
      res.json({ ok: true, id });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menghapus akun WhatsApp",
      });
    }
  });

  apiRouter.get("/whatsapp/statuses", (_req, res) => {
    res.json({ states: getAllWaStates() });
  });

  apiRouter.get("/whatsapp/status", (req, res) => {
    const accountId = parseAccountId(req);
    res.json(getWaState(accountId));
  });

  apiRouter.get("/whatsapp/history-sync", (req, res) => {
    const accountId = parseAccountId(req);
    res.json(getHistorySyncState(accountId));
  });

  apiRouter.post("/whatsapp/connect", (req, res) => {
    const accountId = parseAccountId(req);
    void startWhatsApp(io, accountId, true);
    res.json({ ok: true, accountId, status: getWaState(accountId).status });
  });

  apiRouter.post("/whatsapp/pairing-code", async (req, res) => {
    const accountId = parseAccountId(req);
    const { phone } = req.body as { phone?: string };
    if (!phone?.trim()) {
      res.status(400).json({ error: "Nomor WhatsApp wajib diisi" });
      return;
    }
    try {
      const code = await requestPairingCode(accountId, phone, io);
      res.json({ ok: true, accountId, code });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal meminta Pairing Code WhatsApp",
      });
    }
  });

  apiRouter.post("/whatsapp/logout", async (req, res) => {
    const accountId = parseAccountId(req);
    const clearData = Boolean((req.body as { clearData?: boolean } | undefined)?.clearData);
    await logoutWhatsApp(accountId);
    if (clearData) {
      const result = historySyncRepo.clearContactsAndChats(accountId);
      io.emit("data:cleared", { accountId, scope: "contacts_chats" });
      res.json({ ok: true, cleared: result });
      return;
    }
    res.json({ ok: true });
  });

  apiRouter.get("/stats", (req, res) => {
    const accountId = parseAccountId(req);
    res.json(leadRepo.getStats(accountId));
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
      fbOnly: q.fbOnly === "true",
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
      fbOnly: q.fbOnly === "true",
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
    const q = req.query as Record<string, string | undefined>;
    const accountId = parseAccountId(req);
    const result = leadRepo.query({
      accountId,
      search: q.search,
      status: q.status,
      labelId: q.labelId,
      contactSaved:
        q.contactSaved === "saved" || q.contactSaved === "unsaved" ? q.contactSaved : "all",
      pausedOnly: q.pausedOnly === "true",
      fbOnly: q.fbOnly === "true",
      dateRange: (q.dateRange as "today" | "7d" | "30d" | "all" | "custom") ?? "all",
      startDate: q.startDate,
      endDate: q.endDate,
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

  apiRouter.patch("/leads/:id/status", (req, res) => {
    const leadId = Number(req.params.id);
    const { status } = req.body as { status?: LeadStatus };
    const allowed: LeadStatus[] = [
      "HISTORY_CHAT",
      "NEW_LEAD",
      "ASKING",
      "INTERESTED",
      "CLOSING",
      "ORDERED",
      "NEED_HUMAN",
      "CRM_NEED_HUMAN",
    ];
    if (!status || !allowed.includes(status)) {
      res.status(400).json({ error: "Status funnel tidak valid" });
      return;
    }
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    leadRepo.updateStatus(leadId, status);
    void applyAutoLabelRules(leadId, "on_status", { status });
    const updated = leadRepo.findById(leadId);
    if (updated) {
      io.emit("lead:updated", { accountId: updated.account_id, lead: updated });
    }
    res.json({ lead: updated });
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
      if (updated.custom_name) {
        void maybeAutoSaveLeadContact(leadId, "on_name_known", {
          overrideName: updated.custom_name,
          io,
        });
      }
    }
    res.json({ lead: updated });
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
    io.emit("lead:updated", { accountId: updated.account_id, lead: updated });
    io.emit("crm:updated", { accountId: updated.account_id, leadId });
    res.json({ lead: updated });
  });

  apiRouter.post("/leads/:id/save-contact", async (req, res) => {
    const leadId = Number(req.params.id);
    try {
      const result = await syncLeadToWhatsAppContact(leadId, { io });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menyimpan kontak ke WhatsApp",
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
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal menghapus daftar WA",
      });
    }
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
      res.json({ ok: true, labels });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal memperbarui daftar chat WA",
      });
    }
  });

  apiRouter.get("/leads/:id/messages", (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }
    res.json({ lead, messages: messageRepo.listByLeadId(leadId) });
  });

  apiRouter.post("/leads/:id/reply", async (req, res) => {
    const leadId = Number(req.params.id);
    const lead = leadRepo.findById(leadId);
    if (!lead) {
      res.status(404).json({ error: "Lead tidak ditemukan" });
      return;
    }

    const { content } = req.body as { content?: string };
    const text = content?.trim();
    if (!text) {
      res.status(400).json({ error: "Pesan tidak boleh kosong" });
      return;
    }

    const accountId = lead.account_id ?? 1;
    try {
      const waMessageId = await sendWhatsAppText(lead.jid, text, false, accountId);
      const savedMsg = messageRepo.create({
        accountId,
        leadId: lead.id,
        waMessageId,
        senderType: "admin",
        content: text,
      });

      const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
      leadRepo.resolveCrmNeedHumanAfterReply(lead.id);
      const updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;

      io.emit("chat:message", { accountId, leadId: lead.id, message: savedMsg });
      io.emit("lead:updated", { accountId, lead: updatedLead });

      res.json({ ok: true, message: savedMsg, lead: updatedLead });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim pesan WhatsApp",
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

    try {
      const waMessageId = await sendWhatsAppImage(lead.jid, file.buffer, caption, accountId);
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
      });

      const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
      leadRepo.resolveCrmNeedHumanAfterReply(lead.id);
      const updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;

      io.emit("chat:message", { accountId, leadId: lead.id, message: savedMsg });
      io.emit("lead:updated", { accountId, lead: updatedLead });

      res.json({ ok: true, message: savedMsg, lead: updatedLead });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim gambar WhatsApp",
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
      io.emit("lead:updated", { accountId: updated.account_id, lead: updated });
    }
    res.json({ lead: updated });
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

  apiRouter.patch("/orders/:id", (req, res) => {
    const orderId = Number(req.params.id);
    const { status } = req.body as { status?: OrderStatus };
    if (!status || !["PENDING", "CONFIRMED", "CANCELLED"].includes(status)) {
      res.status(400).json({ error: "Status order tidak valid" });
      return;
    }
    const updated = orderRepo.updateStatus(orderId, status);
    if (!updated) {
      res.status(404).json({ error: "Order tidak ditemukan" });
      return;
    }
    io.emit("order:updated", { accountId: updated.account_id, order: updated });
    res.json({ order: updated });
  });

  // === CRM Pelanggan (1-30 Hari) ===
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
      const sampleLead =
        (leadId ? leadRepo.findById(Number(leadId)) : undefined) ??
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
      const updated = await sendFollowUpToLead(lead, step, rules[step], io);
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
    }
    res.json({ ok: true, lead: updated });
  });

  apiRouter.post("/crm/preview-ai", async (req, res) => {
    const accountId = parseAccountId(req);
    const { dayNumber, guideline, contactId } = req.body as {
      dayNumber?: number;
      guideline?: string;
      contactId?: number;
    };
    try {
      const sampleContact =
        (contactId ? crmRepo.findById(Number(contactId)) : undefined) ??
        crmRepo.list({ accountId, filter: "all" })[0];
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
        linkedLead
      );
      res.json({
        ok: true,
        text: result.text,
        tokensUsed: result.tokensUsed,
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
    res.json({ ok: true, ...result });
  });

  apiRouter.post("/crm/contacts/import", (req, res) => {
    const accountId = parseAccountId(req);
    const { contacts } = req.body as {
      contacts?: Array<{ phone: string; name?: string }>;
    };
    if (!Array.isArray(contacts)) {
      res.status(400).json({ error: "Payload contacts harus berupa array" });
      return;
    }
    const result = crmRepo.upsertBulk(contacts, "import", accountId);
    io.emit("crm:updated", { accountId, source: "import" });
    res.json({ ok: true, ...result });
  });

  apiRouter.post("/crm/contacts/sync-orders", (req, res) => {
    const accountId = parseAccountId(req);
    const synced = crmRepo.syncFromExistingOrders(accountId);
    io.emit("crm:updated", { accountId, source: "sync" });
    res.json({ ok: true, synced });
  });

  apiRouter.patch("/crm/contacts/:id", (req, res) => {
    const id = Number(req.params.id);
    const { name, crm_enabled, crm_step } = req.body as {
      name?: string;
      crm_enabled?: boolean;
      crm_step?: number;
    };
    const updated = crmRepo.update(id, { name, crm_enabled, crm_step });
    if (!updated) {
      res.status(404).json({ error: "Kontak CRM tidak ditemukan" });
      return;
    }
    io.emit("crm:updated", { accountId: updated.account_id, contact: updated });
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
    res.json({ ok: true, updated });
  });

  apiRouter.delete("/crm/contacts/:id", (req, res) => {
    const id = Number(req.params.id);
    const existing = crmRepo.findById(id);
    const ok = crmRepo.deleteById(id);
    if (!ok) {
      res.status(404).json({ error: "Kontak CRM tidak ditemukan" });
      return;
    }
    io.emit("crm:updated", { accountId: existing?.account_id ?? 1, deletedId: id });
    res.json({ ok: true, id });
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
      await sendCrmLayerToContact(contact.id, step, rules[step], io);
      res.json({ ok: true, contact: crmRepo.findById(contact.id) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengirim pesan CRM",
      });
    }
  });

  apiRouter.get("/knowledge", (req, res) => {
    const accountId = parseAccountId(req);
    const bundle = getKnowledge(accountId);
    res.json({
      files: ALLOWED_KNOWLEDGE_FILES,
      rawFiles: bundle.rawFiles,
    });
  });

  apiRouter.put("/knowledge/:filename", (req, res) => {
    const accountId = parseAccountId(req);
    const { filename } = req.params;
    if (!isAllowedKnowledgeFile(filename)) {
      res.status(400).json({ error: "Nama file knowledge tidak diizinkan" });
      return;
    }
    const { content } = req.body as { content?: string };
    if (typeof content !== "string") {
      res.status(400).json({ error: "Field content harus berupa string" });
      return;
    }

    try {
      const bundle = updateKnowledgeFile(filename, content, accountId);
      io.emit("knowledge:updated", { accountId, filename, rawFiles: bundle.rawFiles });
      res.json({ ok: true, filename, rawFiles: bundle.rawFiles });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menyimpan file knowledge",
      });
    }
  });

  apiRouter.post("/knowledge/upload-image", uploadImage.single("image"), (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "File gambar tidak ditemukan" });
      return;
    }
    const imageUrl = saveOutgoingMediaBuffer(file.buffer, file.mimetype, file.originalname);
    res.json({ ok: true, imageUrl });
  });

  apiRouter.get("/settings", (req, res) => {
    const accountId = parseAccountId(req);
    const hasEnvDefaultKey = Boolean(
      env.deepseekApiKey && !env.deepseekApiKey.includes("your-deepseek-api-key")
    );
    res.json({
      settings: settingsRepo.getAll(accountId),
      meta: {
        hasEnvDefaultKey,
        defaultBaseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        defaultModel: env.deepseekModel,
      },
    });
  });

  apiRouter.put("/settings", (req, res) => {
    const accountId = parseAccountId(req);
    const { settings } = req.body as { settings?: Record<string, string> };
    if (!settings || typeof settings !== "object") {
      res.status(400).json({ error: "Payload settings tidak valid" });
      return;
    }
    for (const [key, value] of Object.entries(settings)) {
      settingsRepo.set(key, String(value), accountId);
    }
    const allSettings = settingsRepo.getAll(accountId);
    io.emit("settings:updated", { accountId, settings: allSettings });
    res.json({ settings: allSettings });
  });

  apiRouter.get("/backup/info", (_req, res) => {
    res.json(getBackupInfo());
  });

  apiRouter.get("/backup/config", (req, res) => {
    const accountId = parseAccountId(req);
    const dateStr = new Date().toISOString().slice(0, 10);
    const payload = {
      app: "MinAI",
      type: "settings_and_knowledge",
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: settingsRepo.getAll(accountId),
      knowledge: getKnowledge(accountId).rawFiles,
    };
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="minai-config-${dateStr}.json"`
    );
    res.send(JSON.stringify(payload, null, 2));
  });

  apiRouter.post("/backup/restore-config", (req, res) => {
    const accountId = parseAccountId(req);
    const body = req.body as {
      type?: string;
      settings?: Record<string, unknown>;
      knowledge?: Record<string, unknown>;
    };
    if (
      !body ||
      typeof body !== "object" ||
      (!body.settings && !body.knowledge)
    ) {
      res.status(400).json({ error: "File backup konfigurasi tidak valid" });
      return;
    }

    let restoredSettingsCount = 0;
    if (body.settings && typeof body.settings === "object") {
      for (const [key, value] of Object.entries(body.settings)) {
        if (!key.trim()) continue;
        settingsRepo.set(key, value == null ? "" : String(value), accountId);
        restoredSettingsCount += 1;
      }
      io.emit("settings:updated", { accountId, settings: settingsRepo.getAll(accountId) });
    }

    const restoredKnowledgeFiles: string[] = [];
    if (body.knowledge && typeof body.knowledge === "object") {
      let latestRawFiles: Record<string, string> | null = null;
      for (const [filename, content] of Object.entries(body.knowledge)) {
        if (!isAllowedKnowledgeFile(filename) || typeof content !== "string") continue;
        const bundle = updateKnowledgeFile(filename, content, accountId);
        latestRawFiles = bundle.rawFiles;
        restoredKnowledgeFiles.push(filename);
      }
      if (latestRawFiles) {
        io.emit("knowledge:updated", {
          accountId,
          filename: restoredKnowledgeFiles[restoredKnowledgeFiles.length - 1],
          rawFiles: latestRawFiles,
        });
      }
    }

    res.json({
      ok: true,
      restoredSettingsCount,
      restoredKnowledgeFiles,
    });
  });

  apiRouter.post("/data/clear-contacts-chats", (req, res) => {
    const accountId = parseAccountId(req);
    const result = historySyncRepo.clearContactsAndChats(accountId);
    io.emit("data:cleared", { accountId, scope: "contacts_chats" });
    res.json({ ok: true, ...result });
  });

  apiRouter.get("/backup/download", (req, res) => {
    const includeMedia = req.query.includeMedia !== "false";
    try {
      const { buffer, filename } = createBackupZipBuffer(includeMedia);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.setHeader("Content-Length", String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal membuat file backup",
      });
    }
  });

  apiRouter.post("/llm/models", async (req, res) => {
    const { apiKey, baseUrl, useDefaultKey } = req.body as {
      apiKey?: string;
      baseUrl?: string;
      useDefaultKey?: boolean;
    };

    try {
      const models = await scanAvailableModels({
        apiKey,
        baseUrl,
      });
      res.json({ models });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : "Gagal melakukan scan model dari endpoint LLM",
      });
    }
  });

  apiRouter.post("/llm/test", async (req, res) => {
    const accountId = parseAccountId(req);
    const { message, adTitle } = req.body as {
      message?: string;
      adTitle?: string;
    };
    const text = message?.trim();
    if (!text) {
      res.status(400).json({ error: "Pesan simulasi tidak boleh kosong" });
      return;
    }

    try {
      const result = await testKnowledgeChat(text, adTitle, accountId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menjalankan simulasi AI",
      });
    }
  });

  return apiRouter;
}
