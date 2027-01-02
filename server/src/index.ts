import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import cors from "cors";
import express from "express";
import { Server as SocketIOServer } from "socket.io";
import { extractBearerToken, isAuthEnabled, verifySessionCookie, verifySessionToken } from "./api/auth.js";
import { createApiRouter } from "./api/routes.js";
import { env } from "./config/env.js";
import { getDb, initDatabase } from "./database/db.js";
import { leadRepo } from "./database/repositories.js";
import { loadKnowledge } from "./knowledge/loader.js";
import { processCustomerMessage } from "./llm/deepseek.js";
import { flushActivityLogs } from "./utils/activityLogger.js";
import { markUpdateStartupComplete, startAutoUpdateLoop } from "./utils/autoUpdater.js";
import { logger } from "./utils/logger.js";
import { startStorageScheduler } from "./utils/storageManager.js";
import { waitForPendingAuthWrites } from "./whatsapp/sqliteAuthState.js";
import {
  closeAllWaSocketsForShutdown,
  getAllWaStates,
  startAllWhatsApp,
  startWaLabelSyncLoop,
} from "./whatsapp/client.js";
import { startBroadcastScheduler } from "./whatsapp/broadcastManager.js";
import { startCrmScheduler } from "./whatsapp/crmScheduler.js";
import { startFollowUpScheduler } from "./whatsapp/followUpScheduler.js";
import { registerMessageProcessor } from "./whatsapp/messageHandler.js";
import { enqueueAutoReply } from "./whatsapp/sendQueue.js";

const LIBSIGNAL_INFO_NOISE_PREFIXES = [
  "Closing session:",
  "Opening session:",
  "Removing old closed session:",
];

const LIBSIGNAL_WARN_NOISE_PREFIXES = [
  "Closing open session in favor of incoming prekey bundle",
  "Session already closed",
  "Session already open",
  "Decrypted message with closed session.",
];

function installLibsignalConsoleFilter(): void {
  const origInfo = console.info.bind(console);
  const origWarn = console.warn.bind(console);

  console.info = (...args: unknown[]) => {
    const first = args[0];
    if (typeof first === "string" && LIBSIGNAL_INFO_NOISE_PREFIXES.some((p) => first.startsWith(p))) {
      logger.debug({ msg: first }, "libsignal: suppressed verbose session info log");
      return;
    }
    origInfo(...args);
  };

  console.warn = (...args: unknown[]) => {
    const first = args[0];
    if (typeof first === "string" && LIBSIGNAL_WARN_NOISE_PREFIXES.some((p) => first.startsWith(p))) {
      logger.debug({ msg: first }, "libsignal: suppressed benign session lifecycle warn log");
      return;
    }
    origWarn(...args);
  };
}

installLibsignalConsoleFilter();
initDatabase();
loadKnowledge();
registerMessageProcessor((payload, socketIo) => {
  const lead = leadRepo.findById(payload.leadId);
  return enqueueAutoReply(() => processCustomerMessage(payload, socketIo), payload.accountId, {
    phone: lead?.phone,
    label: lead?.custom_name || lead?.push_name || lead?.phone || payload.jid.split("@")[0],
    detail: "Reply AI",
  });
});

const app = express();
const server = http.createServer(app);
// Prevent 5s Node default keepAliveTimeout from racing with Chrome's 60s idle socket pool (ERR_CONNECTION_RESET / Failed to fetch)
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 30 * 60_000;

export const io = new SocketIOServer(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  },
});

app.use(cors({ origin: true, credentials: true }));
app.use("/api", (req, res, next) => {
  const acceptEncoding = String(req.headers["accept-encoding"] ?? "");
  if (!acceptEncoding.includes("gzip")) {
    next();
    return;
  }
  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.headersSent) return origJson(body);
    const jsonBuf = Buffer.from(JSON.stringify(body), "utf8");
    if (jsonBuf.length < 1024) {
      return origJson(body);
    }
    if (jsonBuf.length < 16384) {
      const gz = zlib.gzipSync(jsonBuf, { level: zlib.constants.Z_BEST_SPEED });
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Vary", "Accept-Encoding");
      res.removeHeader("Content-Length");
      return res.end(gz);
    }
    zlib.gzip(jsonBuf, { level: zlib.constants.Z_BEST_SPEED }, (err, gz) => {
      if (res.headersSent) return;
      if (err) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(jsonBuf);
        return;
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Vary", "Accept-Encoding");
      res.removeHeader("Content-Length");
      res.end(gz);
    });
    return res;
  }) as typeof res.json;
  next();
});
app.use(express.json({ limit: "10mb" }));
app.use("/api", createApiRouter(io));

io.use((socket, next) => {
  if (!isAuthEnabled()) {
    next();
    return;
  }
  const authToken =
    (typeof socket.handshake.auth?.token === "string" ? socket.handshake.auth.token : "") ||
    extractBearerToken(socket.handshake.headers.authorization);
  const check = authToken
    ? verifySessionToken(authToken)
    : verifySessionCookie(socket.handshake.headers.cookie);
  if (!check.valid) {
    next(new Error("AUTH_REQUIRED"));
    return;
  }
  next();
});

io.on("connection", (socket) => {
  logger.info({ socketId: socket.id }, "Dashboard client connected");
  for (const waState of getAllWaStates()) {
    socket.emit("wa:status", {
      accountId: waState.accountId,
      status: waState.status,
      phone: waState.phone,
      name: waState.name,
      pairingCode: waState.pairingCode,
    });
    if (waState.status === "qr" && waState.qr) {
      socket.emit("wa:qr", { accountId: waState.accountId, qr: waState.qr });
    }
  }

  socket.on("disconnect", () => {
    logger.debug({ socketId: socket.id }, "Dashboard client disconnected");
  });
});

// Serve React Vite static build in production with gzip + immutable asset caching
const clientDistPath = path.join(env.rootDir, "client", "dist");
if (env.nodeEnv === "production" && fs.existsSync(clientDistPath)) {
  const staticGzipCache = new Map<string, { mtimeMs: number; gz: Buffer; contentType: string }>();
  const STATIC_TYPES: Record<string, string> = {
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".html": "text/html; charset=utf-8",
  };

  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api/") || req.path.startsWith("/socket.io")) {
      next();
      return;
    }
    const acceptEncoding = String(req.headers["accept-encoding"] ?? "");
    const relPath = req.path === "/" ? "index.html" : req.path.replace(/^\/+/, "");
    const ext = path.extname(relPath).toLowerCase();
    const contentType = STATIC_TYPES[ext];
    if (!contentType || !acceptEncoding.includes("gzip")) {
      next();
      return;
    }
    const filePath = path.resolve(clientDistPath, relPath);
    if (!filePath.startsWith(path.resolve(clientDistPath)) || !fs.existsSync(filePath)) {
      next();
      return;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 1024) {
      next();
      return;
    }
    let cached = staticGzipCache.get(filePath);
    if (!cached || cached.mtimeMs !== stat.mtimeMs) {
      const raw = fs.readFileSync(filePath);
      cached = { mtimeMs: stat.mtimeMs, gz: zlib.gzipSync(raw, { level: zlib.constants.Z_BEST_SPEED }), contentType };
      if (staticGzipCache.size > 200) staticGzipCache.clear();
      staticGzipCache.set(filePath, cached);
    }
    if (relPath.startsWith("assets/")) {
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    } else {
      res.setHeader("Cache-Control", "no-cache");
    }
    res.setHeader("Content-Type", cached.contentType);
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Vary", "Accept-Encoding");
    res.end(cached.gz);
  });

  app.use(
    express.static(clientDistPath, {
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else if (filePath.endsWith(".html")) {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    })
  );
  app.get("*", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(clientDistPath, "index.html"));
  });
}

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    logger.fatal({ port: env.port }, "Port sudah dipakai proses lain — server berhenti");
    process.exit(1);
  }
  logger.error({ err }, "HTTP server error");
});

process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "Unhandled promise rejection caught (server tetap berjalan)");
});

process.on("uncaughtException", (err) => {
  logger.error({ err }, "Uncaught exception caught (server tetap berjalan)");
});

server.listen(env.port, () => {
  logger.info(`Server running on http://localhost:${env.port}`);
  void startAllWhatsApp(io);
  startWaLabelSyncLoop();
  startFollowUpScheduler(io);
  startCrmScheduler(io);
  startBroadcastScheduler(io);
  startStorageScheduler();
  void markUpdateStartupComplete();
  startAutoUpdateLoop((exitCode) => gracefulShutdown("auto-update", exitCode));
});

let isShuttingDown = false;
async function gracefulShutdown(signal: string, exitCode = 0): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.info({ signal, exitCode }, "Shutting down MinAI gracefully...");
  const forceTimer = setTimeout(() => process.exit(exitCode), 3000);
  forceTimer.unref();
  try {
    closeAllWaSocketsForShutdown();
  } catch {
    // ignore
  }
  await new Promise((r) => setTimeout(r, 350));
  try {
    await waitForPendingAuthWrites(1500);
  } catch {
    // ignore
  }
  try {
    await flushActivityLogs();
  } catch {
    // ignore
  }
  try {
    getDb().close();
  } catch {
    // ignore
  }
  server.close(() => {
    clearTimeout(forceTimer);
    process.exit(exitCode);
  });
}

process.on("SIGINT", () => {
  void gracefulShutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void gracefulShutdown("SIGTERM");
});
