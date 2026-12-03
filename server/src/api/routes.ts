import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import type { Server as SocketIOServer } from "socket.io";
import { env } from "../config/env.js";
import {
  labelRepo,
  leadRepo,
  messageRepo,
  orderRepo,
  settingsRepo,
  type LeadStatus,
  type OrderStatus,
} from "../database/repositories.js";
import {
  ALLOWED_KNOWLEDGE_FILES,
  getKnowledge,
  isAllowedKnowledgeFile,
  updateKnowledgeFile,
} from "../knowledge/loader.js";
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  scanAvailableModels,
  testKnowledgeChat,
} from "../llm/deepseek.js";
import {
  getWaState,
  logoutWhatsApp,
  resyncWaLabels,
  sendWhatsAppImage,
  sendWhatsAppText,
  startWhatsApp,
  syncAssignChatLabel,
  syncCreateOrUpdateWaLabel,
  syncDeleteWaLabel,
} from "../whatsapp/client.js";
import {
  formatWhatsAppContactName,
  maybeAutoSaveLeadContact,
  syncLeadToWhatsAppContact,
} from "../whatsapp/contactSync.js";
import { getMediaDir, saveOutgoingMediaBuffer } from "../whatsapp/media.js";

const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

export function createApiRouter(io: SocketIOServer): Router {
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

  apiRouter.get("/whatsapp/status", (_req, res) => {
    res.json(getWaState());
  });

  apiRouter.post("/whatsapp/connect", (_req, res) => {
    void startWhatsApp(io);
    res.json({ ok: true, status: getWaState().status });
  });

  apiRouter.post("/whatsapp/logout", async (_req, res) => {
    await logoutWhatsApp();
    res.json({ ok: true });
  });

  apiRouter.get("/stats", (_req, res) => {
    res.json(leadRepo.getStats());
  });

  apiRouter.get("/leads", (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const result = leadRepo.query({
      search: q.search,
      status: q.status,
      pausedOnly: q.pausedOnly === "true",
      fbOnly: q.fbOnly === "true",
      dateRange: (q.dateRange as "today" | "7d" | "all") ?? "all",
      page: q.page ? Number(q.page) : 1,
      limit: q.limit ? Number(q.limit) : 100,
    });
    res.json(result);
  });

  apiRouter.get("/leads/export", (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const csv = leadRepo.exportCsv({
      search: q.search,
      status: q.status,
      pausedOnly: q.pausedOnly === "true",
      fbOnly: q.fbOnly === "true",
      dateRange: (q.dateRange as "today" | "7d" | "all") ?? "all",
    });
    const dateStr = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="leads-${dateStr}.csv"`);
    res.send(csv);
  });

  apiRouter.get("/leads/export-vcf", (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const result = leadRepo.query({
      search: q.search,
      status: q.status,
      pausedOnly: q.pausedOnly === "true",
      fbOnly: q.fbOnly === "true",
      dateRange: (q.dateRange as "today" | "7d" | "all") ?? "all",
      page: 1,
      limit: 5000,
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
      "NEW_LEAD",
      "ASKING",
      "INTERESTED",
      "CLOSING",
      "ORDERED",
      "NEED_HUMAN",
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
    const updated = leadRepo.findById(leadId);
    if (updated) {
      io.emit("lead:updated", { lead: updated });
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
      io.emit("lead:updated", { lead: updated });
      if (updated.custom_name) {
        void maybeAutoSaveLeadContact(leadId, "on_name_known", {
          overrideName: updated.custom_name,
          io,
        });
      }
    }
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
    const deleted = leadRepo.deleteById(leadId);
    if (!deleted) {
      res.status(404).json({ error: "Prospek tidak ditemukan" });
      return;
    }
    io.emit("lead:deleted", { leadId });
    res.json({ ok: true, leadId });
  });

  // === WA Labels / Daftar ===
  apiRouter.get("/labels", (_req, res) => {
    res.json({ labels: labelRepo.listActive() });
  });

  apiRouter.post("/labels/sync", async (_req, res) => {
    try {
      const labels = await resyncWaLabels();
      res.json({ ok: true, labels });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal sinkronisasi daftar dari WA",
      });
    }
  });

  apiRouter.post("/labels", async (req, res) => {
    const { name, color } = req.body as { name?: string; color?: number };
    const cleanName = name?.trim();
    if (!cleanName) {
      res.status(400).json({ error: "Nama daftar wajib diisi" });
      return;
    }
    try {
      const label = await syncCreateOrUpdateWaLabel({
        name: cleanName,
        color: color ?? 0,
      });
      res.json({ label });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal membuat daftar WA",
      });
    }
  });

  apiRouter.put("/labels/:id", async (req, res) => {
    const { id } = req.params;
    const { name, color } = req.body as { name?: string; color?: number };
    const existing = labelRepo.findById(id);
    if (!existing) {
      res.status(404).json({ error: "Daftar tidak ditemukan" });
      return;
    }
    try {
      const label = await syncCreateOrUpdateWaLabel({
        id,
        name: name?.trim() || existing.name,
        color: color ?? existing.color,
      });
      res.json({ label });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengubah daftar WA",
      });
    }
  });

  apiRouter.delete("/labels/:id", async (req, res) => {
    const { id } = req.params;
    const existing = labelRepo.findById(id);
    if (!existing) {
      res.status(404).json({ error: "Daftar tidak ditemukan" });
      return;
    }
    try {
      await syncDeleteWaLabel(existing);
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
    try {
      const labels = await syncAssignChatLabel(lead.jid, lead.id, labelId, Boolean(assign));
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

    try {
      const waMessageId = await sendWhatsAppText(lead.jid, text, false);
      const savedMsg = messageRepo.create({
        leadId: lead.id,
        waMessageId,
        senderType: "admin",
        content: text,
      });

      const pauseMinutes = Number(settingsRepo.get("auto_pause_minutes") ?? 60);
      const updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;

      io.emit("chat:message", { leadId: lead.id, message: savedMsg });
      io.emit("lead:updated", { lead: updatedLead });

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

    try {
      const waMessageId = await sendWhatsAppImage(lead.jid, file.buffer, caption);
      const mediaUrl = saveOutgoingMediaBuffer(file.buffer, file.mimetype, file.originalname);
      const savedMsg = messageRepo.create({
        leadId: lead.id,
        waMessageId,
        senderType: "admin",
        messageType: "image",
        content: caption || "📷 Foto",
        mediaUrl,
        mediaMime: file.mimetype,
        mediaName: file.originalname,
      });

      const pauseMinutes = Number(settingsRepo.get("auto_pause_minutes") ?? 60);
      const updatedLead = leadRepo.setPaused(lead.id, true, pauseMinutes) ?? lead;

      io.emit("chat:message", { leadId: lead.id, message: savedMsg });
      io.emit("lead:updated", { lead: updatedLead });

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
      io.emit("lead:updated", { lead: updated });
    }
    res.json({ lead: updated });
  });

  apiRouter.get("/orders", (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const result = orderRepo.query({
      search: q.search,
      status: q.status,
      dateRange: (q.dateRange as "today" | "7d" | "all") ?? "all",
      page: q.page ? Number(q.page) : 1,
      limit: q.limit ? Number(q.limit) : 100,
    });
    res.json(result);
  });

  apiRouter.get("/orders/export", (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const csv = orderRepo.exportCsv({
      search: q.search,
      status: q.status,
      dateRange: (q.dateRange as "today" | "7d" | "all") ?? "all",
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
    res.json({ order: updated });
  });

  apiRouter.get("/knowledge", (_req, res) => {
    const bundle = getKnowledge();
    res.json({
      files: ALLOWED_KNOWLEDGE_FILES,
      rawFiles: bundle.rawFiles,
    });
  });

  apiRouter.put("/knowledge/:filename", (req, res) => {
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
      const bundle = updateKnowledgeFile(filename, content);
      res.json({ ok: true, filename, rawFiles: bundle.rawFiles });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menyimpan file knowledge",
      });
    }
  });

  apiRouter.get("/settings", (_req, res) => {
    const hasEnvDefaultKey = Boolean(
      env.deepseekApiKey && !env.deepseekApiKey.includes("your-deepseek-api-key")
    );
    res.json({
      settings: settingsRepo.getAll(),
      meta: {
        hasEnvDefaultKey,
        defaultBaseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        defaultModel: env.deepseekModel,
      },
    });
  });

  apiRouter.put("/settings", (req, res) => {
    const { settings } = req.body as { settings?: Record<string, string> };
    if (!settings || typeof settings !== "object") {
      res.status(400).json({ error: "Payload settings tidak valid" });
      return;
    }
    for (const [key, value] of Object.entries(settings)) {
      settingsRepo.set(key, String(value));
    }
    res.json({ settings: settingsRepo.getAll() });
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
      const result = await testKnowledgeChat(text, adTitle);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menjalankan simulasi AI",
      });
    }
  });

  return apiRouter;
}
