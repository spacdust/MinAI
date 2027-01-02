import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import type { Server as SocketIOServer } from "socket.io";
import { leadRepo } from "../../database/repositories.js";
import type {
  BroadcastFilterCriteria,
  BroadcastPromoValidityMode,
  LeadStatus,
} from "../../database/repos/types.js";
import { broadcastManager, setBroadcastIo, type BroadcastRecipientInput } from "../../whatsapp/broadcastManager.js";
import { getAccountBroadcastPromoProfiles } from "../../llm/catalogRules.js";
import { getMediaDir, saveOutgoingMediaBuffer } from "../../whatsapp/media.js";
import { parseAccountId, uploadImage } from "./helpers.js";

export function registerBroadcastRoutes(apiRouter: Router, io: SocketIOServer): void {
  setBroadcastIo(io);

  apiRouter.get("/broadcast/status", (req, res) => {
    const accountId = parseAccountId(req);
    res.json(broadcastManager.getStatus(accountId));
  });

  apiRouter.post("/broadcast/preview-targets", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      const body = (req.body ?? {}) as BroadcastFilterCriteria;
      const result = leadRepo.queryBroadcastTargets(accountId, body);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal memfilter target broadcast" });
    }
  });

  apiRouter.post("/broadcast/upload-image", uploadImage.single("image"), (req, res) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: "File gambar wajib dipilih." });
        return;
      }
      if (!file.mimetype.startsWith("image/")) {
        res.status(400).json({ error: "Hanya file gambar (JPG/PNG/WebP) yang didukung." });
        return;
      }
      const mediaUrl = saveOutgoingMediaBuffer(file.buffer, file.mimetype, file.originalname);
      res.json({
        ok: true,
        mediaUrl,
        mediaMime: file.mimetype,
        mediaName: file.originalname,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal mengunggah gambar" });
    }
  });

  apiRouter.post("/broadcast/start", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      const body = req.body as {
        title?: string;
        message?: string;
        mediaUrl?: string | null;
        mediaMime?: string | null;
        mediaName?: string | null;
        replyMode?: "ai" | "admin";
        delayMinSec?: number;
        delayMaxSec?: number;
        batchSize?: number;
        batchPauseSec?: number;
        scheduledAt?: string | null;
        promoCatalogId?: string | null;
        promoValidityMode?: BroadcastPromoValidityMode | null;
        promoExpiresAt?: string | null;
        promoDurationHours?: number | null;
        promoAiGuideline?: string | null;
        targetType?: "manual" | "all" | "status" | "label" | "filter";
        targetStatus?: LeadStatus;
        targetLabelId?: string;
        filterCriteria?: BroadcastFilterCriteria;
        recipients?: BroadcastRecipientInput[];
      };

      let message = typeof body.message === "string" ? body.message.trim() : "";
      let mediaUrl =
        typeof body.mediaUrl === "string" && body.mediaUrl.trim() ? body.mediaUrl.trim() : null;
      let mediaMime = body.mediaMime ?? null;
      let mediaName = body.mediaName ?? null;
      const rawPromoId =
        typeof body.promoCatalogId === "string" ? body.promoCatalogId.trim() : "";
      if (rawPromoId && rawPromoId !== "__none__") {
        const promoProfiles = getAccountBroadcastPromoProfiles(accountId);
        const matchedProfile =
          rawPromoId === "__legacy__"
            ? promoProfiles.find((p) => p.enabled) ?? promoProfiles[0]
            : promoProfiles.find((p) => p.id === rawPromoId);
        if (matchedProfile && !message && !mediaUrl) {
          message = (matchedProfile.broadcastCaption ?? "").trim();
          mediaUrl = matchedProfile.broadcastMediaUrl?.trim() || null;
          mediaMime = matchedProfile.broadcastMediaMime ?? null;
          mediaName = matchedProfile.broadcastMediaName ?? null;
        }
      }

      let imageBuffer: Buffer | null = null;
      if (mediaUrl) {
        const filename = path.basename(mediaUrl);
        const fullPath = path.join(getMediaDir(), filename);
        if (!fs.existsSync(fullPath)) {
          res.status(400).json({ error: "File gambar broadcast tidak ditemukan di server. Silakan unggah ulang." });
          return;
        }
        imageBuffer = fs.readFileSync(fullPath);
      }

      if (!message && !imageBuffer) {
        res.status(400).json({ error: "Isi pesan atau gambar broadcast wajib diisi." });
        return;
      }

      let recipients: BroadcastRecipientInput[] = Array.isArray(body.recipients)
        ? body.recipients
        : [];

      if (recipients.length === 0 && body.targetType === "filter" && body.filterCriteria) {
        const preview = leadRepo.queryBroadcastTargets(accountId, body.filterCriteria);
        recipients = preview.recipients.map((r) => ({ name: r.name, phone: r.phone }));
      } else if (recipients.length === 0 && body.targetType && body.targetType !== "manual") {
        const { leads } = leadRepo.query({
          accountId,
          excludeGroups: true,
          status: body.targetType === "status" ? body.targetStatus : undefined,
          labelId: body.targetType === "label" ? body.targetLabelId : undefined,
          forExport: true,
          page: 1,
          limit: 50000,
        });
        recipients = leads
          .filter((l) => l.status !== "WHITELIST" && Boolean(l.phone))
          .map((l) => ({
            name: l.custom_name || l.push_name || "",
            phone: l.phone,
          }));
      }

      const snapshot = broadcastManager.start({
        accountId,
        title: typeof body.title === "string" ? body.title : "",
        message,
        mediaUrl,
        mediaMime,
        mediaName,
        imageBuffer,
        replyMode: body.replyMode === "admin" ? "admin" : "ai",
        delayMinSec: body.delayMinSec,
        delayMaxSec: body.delayMaxSec,
        batchSize: body.batchSize,
        batchPauseSec: body.batchPauseSec,
        scheduledAt: body.scheduledAt ?? null,
        promoCatalogId: body.promoCatalogId ?? null,
        promoValidityMode: body.promoValidityMode ?? null,
        promoExpiresAt: body.promoExpiresAt ?? null,
        promoDurationHours: body.promoDurationHours ?? null,
        promoAiGuideline: body.promoAiGuideline ?? null,
        recipients,
      });

      res.json(snapshot);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal memulai broadcast" });
    }
  });

  apiRouter.post("/broadcast/start-now", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      const scheduleId = typeof req.body?.scheduleId === "string" ? req.body.scheduleId : undefined;
      res.json(broadcastManager.startNow(accountId, scheduleId));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal memulai broadcast terjadwal" });
    }
  });

  apiRouter.post("/broadcast/scheduled/:id/start-now", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      res.json(broadcastManager.startNow(accountId, String(req.params.id)));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal memulai jadwal broadcast" });
    }
  });

  apiRouter.patch("/broadcast/scheduled/:id", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      const scheduledAt = typeof req.body?.scheduledAt === "string" ? req.body.scheduledAt : "";
      res.json(broadcastManager.rescheduleJob(accountId, String(req.params.id), scheduledAt));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal mengubah jadwal broadcast" });
    }
  });

  apiRouter.delete("/broadcast/scheduled/:id", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      res.json(broadcastManager.cancelScheduled(accountId, String(req.params.id)));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal membatalkan jadwal broadcast" });
    }
  });

  apiRouter.post("/broadcast/pause", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      res.json(broadcastManager.pause(accountId));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal menjeda broadcast" });
    }
  });

  apiRouter.post("/broadcast/resume", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      res.json(broadcastManager.resume(accountId));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal melanjutkan broadcast" });
    }
  });

  apiRouter.post("/broadcast/stop", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      res.json(broadcastManager.stop(accountId));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal menghentikan broadcast" });
    }
  });

  apiRouter.post("/broadcast/clear", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      res.json(broadcastManager.clear(accountId));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal membersihkan antrian" });
    }
  });
}
