import type { Router } from "express";
import type { Server as SocketIOServer } from "socket.io";
import {
  clearAccountActivityLogs,
  exportActivityLogs,
  logActivity,
  queryActivityLogs,
  type ActivityActor,
  type ActivityCategory,
} from "../../utils/activityLogger.js";
import { parseAccountId } from "./helpers.js";

export function registerActivityLogsRoutes(apiRouter: Router, io: SocketIOServer): void {
  apiRouter.get("/activity-logs", (req, res) => {
    const accountId = parseAccountId(req);
    const q = req.query as Record<string, string | undefined>;
    const actor = q.actor as ActivityActor | "all" | undefined;
    const category = q.category as ActivityCategory | "all" | undefined;
    const result = queryActivityLogs(accountId, {
      date: q.date,
      actor,
      category,
      search: q.search,
      limit: q.limit ? Number(q.limit) : 300,
    });
    res.json(result);
  });

  apiRouter.get("/activity-logs/export", (req, res) => {
    const accountId = parseAccountId(req);
    const q = req.query as Record<string, string | undefined>;
    const format = q.format === "json" ? "json" : "csv";
    const { content, contentType, filename } = exportActivityLogs(
      accountId,
      {
        date: q.date,
        actor: q.actor as ActivityActor | "all" | undefined,
        category: q.category as ActivityCategory | "all" | undefined,
        search: q.search,
      },
      format
    );
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(content);
  });

  apiRouter.delete("/activity-logs", async (req, res) => {
    const accountId = parseAccountId(req);
    const removedFiles = await clearAccountActivityLogs(accountId);
    io.emit("activity:cleared", { accountId });
    logActivity({
      accountId,
      actor: "admin",
      category: "data",
      action: "clear_activity_logs",
      summary: `Admin membersihkan ${removedFiles} file log aktivitas`,
    });
    res.json({ ok: true, removedFiles });
  });
}
