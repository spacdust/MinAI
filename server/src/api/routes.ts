import { Router } from "express";
import type { Server as SocketIOServer } from "socket.io";
import { setActivityLoggerIo } from "../utils/activityLogger.js";
import { setAutoLabelerIo } from "../whatsapp/autoLabeler.js";
import { registerAuthRoutes, requireAuthMiddleware } from "./auth.js";
import { registerAccountsRoutes } from "./routes/accountsRoutes.js";
import { registerActivityLogsRoutes } from "./routes/activityLogsRoutes.js";
import { registerAutomationRoutes } from "./routes/automationRoutes.js";
import { registerBroadcastRoutes } from "./routes/broadcastRoutes.js";
import { registerLeadsOrdersRoutes } from "./routes/leadsOrdersRoutes.js";
import { registerSettingsKnowledgeRoutes } from "./routes/settingsKnowledgeRoutes.js";

export function createApiRouter(io: SocketIOServer): Router {
  setAutoLabelerIo(io);
  setActivityLoggerIo(io);
  const apiRouter = Router();

  registerAuthRoutes(apiRouter);
  apiRouter.use(requireAuthMiddleware);

  registerAccountsRoutes(apiRouter, io);
  registerLeadsOrdersRoutes(apiRouter, io);
  registerAutomationRoutes(apiRouter, io);
  registerBroadcastRoutes(apiRouter, io);
  registerSettingsKnowledgeRoutes(apiRouter, io);
  registerActivityLogsRoutes(apiRouter, io);

  return apiRouter;
}
