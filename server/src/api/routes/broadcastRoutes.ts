import type { Router } from "express";
import type { Server as SocketIOServer } from "socket.io";
import { leadRepo } from "../../database/repositories.js";
import type { LeadStatus } from "../../database/repos/types.js";
import { broadcastManager, setBroadcastIo, type BroadcastRecipientInput } from "../../whatsapp/broadcastManager.js";
import { parseAccountId } from "./helpers.js";

export function registerBroadcastRoutes(apiRouter: Router, io: SocketIOServer): void {
  setBroadcastIo(io);

  apiRouter.get("/broadcast/status", (req, res) => {
    const accountId = parseAccountId(req);
    res.json(broadcastManager.getStatus(accountId));
  });

  apiRouter.post("/broadcast/start", (req, res) => {
    try {
      const accountId = parseAccountId(req);
      const body = req.body as {
        title?: string;
        message?: string;
        replyMode?: "ai" | "admin";
        delayMinSec?: number;
        delayMaxSec?: number;
        targetType?: "manual" | "all" | "status" | "label";
        targetStatus?: LeadStatus;
        targetLabelId?: string;
        recipients?: BroadcastRecipientInput[];
      };

      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!message) {
        res.status(400).json({ error: "Isi pesan broadcast wajib diisi." });
        return;
      }

      let recipients: BroadcastRecipientInput[] = Array.isArray(body.recipients)
        ? body.recipients
        : [];

      if (recipients.length === 0 && body.targetType && body.targetType !== "manual") {
        const { leads } = leadRepo.query({
          accountId,
          excludeGroups: true,
          status: body.targetType === "status" ? body.targetStatus : undefined,
          labelId: body.targetType === "label" ? body.targetLabelId : undefined,
          forExport: true,
          page: 1,
          limit: 10000,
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
        replyMode: body.replyMode === "admin" ? "admin" : "ai",
        delayMinSec: body.delayMinSec,
        delayMaxSec: body.delayMaxSec,
        recipients,
      });

      res.json(snapshot);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Gagal memulai broadcast" });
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
