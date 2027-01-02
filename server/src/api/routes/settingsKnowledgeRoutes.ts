import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Router } from "express";
import type { Server as SocketIOServer } from "socket.io";
import { env } from "../../config/env.js";
import { historySyncRepo, leadRepo, settingsRepo } from "../../database/repositories.js";
import type { ClearDataScope } from "../../database/repos/historySyncRepo.js";
import { ALLOWED_KNOWLEDGE_FILES, getKnowledge, isAllowedKnowledgeFile, updateKnowledgeFile } from "../../knowledge/loader.js";
import { DEFAULT_DEEPSEEK_BASE_URL, fetchLlmBalance, scanAvailableModels, testKnowledgeChat } from "../../llm/deepseek.js";
import {
  createBackupZipFile,
  createConfigZipBuffer,
  getBackupInfo,
  parseZipBuffer,
  restoreFullBackupZipFromFile,
  restoreMediaFilesFromZip,
} from "../../utils/backup.js";
import {
  checkRemoteUpdate,
  getCachedUpdateStatus,
  readUpdateProgress,
  requestGracefulUpdateRestart,
  writeUpdateProgress,
} from "../../utils/autoUpdater.js";
import { logActivity, maskSensitiveValue, queryActivityLogs } from "../../utils/activityLogger.js";
import {
  cleanupChatMedia,
  cleanupOldLogs,
  cleanupTempFiles,
  getStorageOverview,
  invalidateStorageBreakdownCache,
  optimizeDatabase,
  type MediaCategory,
} from "../../utils/storageManager.js";
import { saveOutgoingMediaBuffer } from "../../whatsapp/media.js";
import { resetAccountBatchPause } from "../../whatsapp/sendQueue.js";
import { parseAccountId, uploadBackupChunk, uploadBackupZip, uploadFullBackupZip, uploadImage } from "./helpers.js";

export function registerSettingsKnowledgeRoutes(apiRouter: Router, io: SocketIOServer): void {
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
      logActivity({
        accountId,
        actor: "admin",
        category: "knowledge",
        action: "update_knowledge",
        summary: `Admin memperbarui file knowledge "${filename}"`,
        target: filename,
      });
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
    const changedDetails: string[] = [];
    for (const [key, value] of Object.entries(settings)) {
      const strVal = String(value);
      settingsRepo.set(key, strVal, accountId);
      changedDetails.push(`${key}=${maskSensitiveValue(key, strVal)}`);
    }
    if (
      settings.background_batch_pause_enabled === "false" ||
      settings.send_cooldown_enabled === "false"
    ) {
      resetAccountBatchPause(accountId);
    }
    if (settings.broadcast_promo_catalog_enabled === "false") {
      leadRepo.clearAllBroadcastPromo(accountId);
    }
    const allSettings = settingsRepo.getAll(accountId);
    io.emit("settings:updated", { accountId, settings: allSettings });
    logActivity({
      accountId,
      actor: "admin",
      category: "settings",
      action: "update_settings",
      summary: `Admin menyimpan ${changedDetails.length} pengaturan`,
      detail: changedDetails.slice(0, 12).join(", "),
    });
    res.json({ settings: allSettings });
  });

  apiRouter.get("/backup/info", (_req, res) => {
    res.json(getBackupInfo());
  });

  apiRouter.get("/storage/overview", (_req, res) => {
    try {
      res.json(getStorageOverview());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal memuat informasi storage",
      });
    }
  });

  apiRouter.post("/storage/cleanup-media", (req, res) => {
    const body = (req.body ?? {}) as {
      mode?: "older_than_days" | "orphans_only" | "all_chat_media" | "specific_files";
      days?: number;
      types?: MediaCategory[];
      fileNames?: string[];
      dryRun?: boolean;
    };
    const allowedModes = new Set([
      "older_than_days",
      "orphans_only",
      "all_chat_media",
      "specific_files",
    ]);
    if (!body.mode || !allowedModes.has(body.mode)) {
      res.status(400).json({ error: "Mode pembersihan media tidak valid" });
      return;
    }
    try {
      const result = cleanupChatMedia({
        mode: body.mode,
        days: body.days,
        types: Array.isArray(body.types) ? body.types : undefined,
        fileNames: Array.isArray(body.fileNames) ? body.fileNames : undefined,
        dryRun: Boolean(body.dryRun),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal membersihkan media",
      });
    }
  });

  apiRouter.post("/storage/cleanup-logs", (req, res) => {
    const body = (req.body ?? {}) as { olderThanDays?: number; dryRun?: boolean };
    const olderThanDays = Math.max(0, Math.floor(Number(body.olderThanDays ?? 14)));
    try {
      res.json(cleanupOldLogs({ olderThanDays, dryRun: Boolean(body.dryRun) }));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal membersihkan log lama",
      });
    }
  });

  apiRouter.post("/storage/cleanup-temp", (req, res) => {
    const body = (req.body ?? {}) as { dryRun?: boolean };
    try {
      res.json(cleanupTempFiles({ dryRun: Boolean(body.dryRun) }));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal membersihkan file temp",
      });
    }
  });

  apiRouter.post("/storage/optimize-db", (_req, res) => {
    try {
      const result = optimizeDatabase();
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal mengoptimasi database",
      });
    }
  });

  apiRouter.put("/storage/config", (req, res) => {
    const body = (req.body ?? {}) as {
      autoCleanupEnabled?: boolean;
      mediaRetentionDays?: number;
      logsRetentionDays?: number;
      emergencyThresholdPercent?: number;
      maxIncomingMediaMb?: number;
    };
    const updates: Record<string, string> = {};
    if (typeof body.autoCleanupEnabled === "boolean") {
      updates.storage_auto_cleanup_enabled = String(body.autoCleanupEnabled);
    }
    if (body.mediaRetentionDays !== undefined) {
      const val = Math.min(3650, Math.max(1, Math.floor(Number(body.mediaRetentionDays) || 30)));
      updates.storage_media_retention_days = String(val);
    }
    if (body.logsRetentionDays !== undefined) {
      const val = Math.min(3650, Math.max(1, Math.floor(Number(body.logsRetentionDays) || 14)));
      updates.storage_logs_retention_days = String(val);
    }
    if (body.emergencyThresholdPercent !== undefined) {
      const val = Math.min(99, Math.max(50, Math.floor(Number(body.emergencyThresholdPercent) || 85)));
      updates.storage_emergency_threshold_percent = String(val);
    }
    if (body.maxIncomingMediaMb !== undefined) {
      const val = Math.min(500, Math.max(0, Math.floor(Number(body.maxIncomingMediaMb) || 0)));
      updates.storage_max_incoming_media_mb = String(val);
    }
    for (const [key, value] of Object.entries(updates)) {
      settingsRepo.set(key, value, 1);
    }
    logActivity({
      accountId: 1,
      actor: "admin",
      category: "settings",
      action: "update_storage_config",
      summary: "Admin memperbarui pengaturan manajemen storage VPS",
    });
    res.json({ ok: true, overview: getStorageOverview() });
  });

  apiRouter.get("/system/update-status", async (req, res) => {
    const forceRefresh = req.query.refresh === "1";
    let status = forceRefresh
      ? await checkRemoteUpdate(true, true)
      : getCachedUpdateStatus() ?? (await checkRemoteUpdate(false, false));

    if (!forceRefresh) {
      const checkedMs = Date.parse(status.checkedAt || "");
      const isStale = Number.isNaN(checkedMs) || Date.now() - checkedMs > 60_000;
      if (isStale) {
        void checkRemoteUpdate(true, true);
      }
    }
    const intervalMinutes = Math.min(
      1440,
      Math.max(1, Number(settingsRepo.get("auto_update_interval_minutes", 1) ?? 5) || 5)
    );
    const updateLogs = queryActivityLogs(1, {
      date: "all",
      category: "settings",
      limit: 50,
    }).logs.filter((entry) => entry.action === "auto_update_restart");
    res.json({
      ...status,
      autoUpdateEnabled: settingsRepo.get("auto_update_enabled", 1) === "true",
      intervalMinutes,
      updateLogs,
      activeUpdate: readUpdateProgress(),
    });
  });

  apiRouter.get("/system/update-progress", (_req, res) => {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    const progress = readUpdateProgress();
    if (!progress) {
      res.json({
        active: false,
        phase: "idle",
        step: 0,
        progress: 0,
        label: "Tidak ada proses update aktif",
        startedAt: 0,
        updatedAt: 0,
      });
      return;
    }
    res.json(progress);
  });

  apiRouter.post("/system/apply-update", async (_req, res) => {
    if (process.env.MINAI_SUPERVISED !== "1") {
      res.status(400).json({
        error: "Server tidak dijalankan lewat start-minai.bat. Jalankan lewat start-minai.bat untuk update otomatis.",
      });
      return;
    }
    const status = await checkRemoteUpdate(true);
    if (!status.supported || status.error) {
      res.status(400).json({ error: status.error || "Update GitHub tidak tersedia" });
      return;
    }
    if (status.dirtyWorkingTree) {
      res.status(400).json({
        error: `Ada perubahan lokal yang belum di-commit di server${status.dirtyFiles.length > 0 ? `: ${status.dirtyFiles.slice(0, 3).join(", ")}` : "."}`,
      });
      return;
    }
    if (status.behindCount <= 0) {
      res.json({ ok: true, updated: false, message: "Aplikasi sudah versi terbaru." });
      return;
    }

    const startedAt = Date.now();
    const updateId = `upd-${startedAt}`;
    writeUpdateProgress({
      id: updateId,
      startedAt,
      active: true,
      trigger: "manual",
      phase: "stopping",
      step: 1,
      progress: 5,
      label: "Memulai proses pembaruan di server...",
      detail: "Menjadwalkan penghentian aman antrean WA...",
      ...(status.currentCommit ? { fromCommit: status.currentCommit } : {}),
      ...(status.remoteCommit ? { targetCommit: status.remoteCommit } : {}),
    });

    res.json({
      ok: true,
      updated: true,
      updateId,
      startedAt,
      behindCount: status.behindCount,
      message: "Pembaruan dimulai. Server akan restart aman dalam beberapa detik...",
    });
    setTimeout(() => {
      void requestGracefulUpdateRestart("manual", undefined, { id: updateId, startedAt });
    }, 250);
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

  const applyRestoredConfig = (
    accountId: number,
    settings?: Record<string, unknown>,
    knowledge?: Record<string, unknown>
  ): { restoredSettingsCount: number; restoredKnowledgeFiles: string[] } => {
    let restoredSettingsCount = 0;
    if (settings && typeof settings === "object") {
      for (const [key, value] of Object.entries(settings)) {
        if (!key.trim()) continue;
        settingsRepo.set(key, value == null ? "" : String(value), accountId);
        restoredSettingsCount += 1;
      }
      io.emit("settings:updated", { accountId, settings: settingsRepo.getAll(accountId) });
    }

    const restoredKnowledgeFiles: string[] = [];
    if (knowledge && typeof knowledge === "object") {
      let latestRawFiles: Record<string, string> | null = null;
      for (const [filename, content] of Object.entries(knowledge)) {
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
    return { restoredSettingsCount, restoredKnowledgeFiles };
  };

  apiRouter.get("/backup/config-zip", (req, res) => {
    const accountId = parseAccountId(req);
    try {
      const { buffer, filename } = createConfigZipBuffer(
        accountId,
        settingsRepo.getAll(accountId),
        getKnowledge(accountId).rawFiles
      );
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal membuat file template backup",
      });
    }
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

    const { restoredSettingsCount, restoredKnowledgeFiles } = applyRestoredConfig(
      accountId,
      body.settings,
      body.knowledge
    );

    res.json({
      ok: true,
      restoredSettingsCount,
      restoredKnowledgeFiles,
    });
    logActivity({
      accountId,
      actor: "admin",
      category: "data",
      action: "restore_config",
      summary: `Admin me-restore konfigurasi (${restoredSettingsCount} setingan, ${restoredKnowledgeFiles.length} knowledge)`,
      detail: restoredKnowledgeFiles.join(", "),
    });
  });

  apiRouter.post("/backup/restore-config-zip", uploadBackupZip.single("file"), (req, res) => {
    const accountId = parseAccountId(req);
    if (!req.file?.buffer) {
      res.status(400).json({ error: "File .zip backup tidak ditemukan" });
      return;
    }

    try {
      const entries = parseZipBuffer(req.file.buffer);
      const configEntry = entries.find((e) => e.name.replace(/\\/g, "/") === "config.json");
      if (!configEntry) {
        const hasBotDb = entries.some((e) => {
          const n = e.name.replace(/\\/g, "/").replace(/^\/+/, "");
          return n === "data/bot.db" || n === "bot.db";
        });
        res.status(400).json({
          error: hasBotDb
            ? "File ini adalah Full Backup (berisi data/bot.db), bukan Template Pengaturan. Gunakan tombol Restore Full Backup (.zip) di kartu sebelah kanan."
            : "File config.json tidak ditemukan di dalam ZIP",
        });
        return;
      }

      const parsed = JSON.parse(configEntry.data.toString("utf8")) as {
        settings?: Record<string, unknown>;
        knowledge?: Record<string, unknown>;
      };
      if (!parsed || typeof parsed !== "object" || (!parsed.settings && !parsed.knowledge)) {
        res.status(400).json({ error: "Isi config.json di dalam ZIP tidak valid" });
        return;
      }

      const restoredMediaFiles = restoreMediaFilesFromZip(entries);
      const { restoredSettingsCount, restoredKnowledgeFiles } = applyRestoredConfig(
        accountId,
        parsed.settings,
        parsed.knowledge
      );

      res.json({
        ok: true,
        restoredSettingsCount,
        restoredKnowledgeFiles,
        restoredMediaCount: restoredMediaFiles.length,
      });
      logActivity({
        accountId,
        actor: "admin",
        category: "data",
        action: "restore_config_zip",
        summary: `Admin me-restore template ZIP (${restoredSettingsCount} setingan, ${restoredKnowledgeFiles.length} knowledge, ${restoredMediaFiles.length} foto)`,
        detail: restoredKnowledgeFiles.join(", "),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "File ZIP backup konfigurasi tidak valid",
      });
    }
  });

  const VALID_CLEAR_SCOPES = new Set<ClearDataScope>([
    "all",
    "non_crm",
    "non_crm_messages_only",
    "history_chat",
  ]);
  const CLEAR_SCOPE_LABELS: Record<ClearDataScope, string> = {
    all: "Semua kontak & chat",
    non_crm: "Pelanggan Non-CRM (kontak & chat)",
    non_crm_messages_only: "Riwayat chat Non-CRM saja",
    history_chat: "Arsip chat pra-bot (HISTORY_CHAT)",
  };

  apiRouter.get("/data/clear-preview", (req, res) => {
    const accountId = parseAccountId(req);
    const rawScope = String(req.query.scope ?? "all").trim() as ClearDataScope;
    if (!VALID_CLEAR_SCOPES.has(rawScope)) {
      res.status(400).json({ error: "Parameter scope tidak valid" });
      return;
    }
    const preview = historySyncRepo.previewClearContactsAndChats(accountId, rawScope);
    res.json({ ok: true, ...preview });
  });

  apiRouter.post("/data/clear-contacts-chats", (req, res) => {
    const accountId = parseAccountId(req);
    const rawScope = String((req.body as { scope?: string })?.scope ?? "all").trim() as ClearDataScope;
    if (!VALID_CLEAR_SCOPES.has(rawScope)) {
      res.status(400).json({ error: "Parameter scope tidak valid" });
      return;
    }
    const result = historySyncRepo.clearContactsAndChats(accountId, rawScope);
    invalidateStorageBreakdownCache();
    io.emit("data:cleared", { accountId, scope: rawScope });
    logActivity({
      accountId,
      actor: "admin",
      category: "data",
      action: "clear_contacts_chats",
      summary: `Admin membersihkan ${CLEAR_SCOPE_LABELS[rawScope]} (${result.leadsDeleted} lead, ${result.messagesDeleted} pesan)`,
    });
    res.json({ ok: true, ...result });
  });

  apiRouter.get("/backup/download", (req, res) => {
    const includeMedia = req.query.includeMedia !== "false";
    let zipFilePath = "";
    try {
      const { filePath, filename, sizeBytes } = createBackupZipFile(includeMedia);
      zipFilePath = filePath;
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.setHeader("Content-Length", String(sizeBytes));
      const cleanup = () => {
        if (zipFilePath && fs.existsSync(zipFilePath)) {
          try {
            fs.unlinkSync(zipFilePath);
          } catch {
            // ignore
          }
          zipFilePath = "";
        }
      };
      res.on("finish", cleanup);
      res.on("close", cleanup);
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      if (zipFilePath && fs.existsSync(zipFilePath)) {
        try {
          fs.unlinkSync(zipFilePath);
        } catch {
          // ignore
        }
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal membuat file backup",
      });
    }
  });

  apiRouter.post("/backup/restore-full/chunk", uploadBackupChunk.single("file"), (req, res) => {
    const uploadId = String((req.body as { uploadId?: string })?.uploadId ?? "").trim();
    const chunkIndex = Number((req.body as { chunkIndex?: string | number })?.chunkIndex ?? -1);
    const totalChunks = Number((req.body as { totalChunks?: string | number })?.totalChunks ?? 0);
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
      res.status(400).json({ error: "uploadId tidak valid" });
      return;
    }
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || !Number.isInteger(totalChunks) || totalChunks < 1) {
      res.status(400).json({ error: "Parameter chunk tidak valid" });
      return;
    }
    if (!req.file?.buffer) {
      res.status(400).json({ error: "Data chunk tidak ditemukan" });
      return;
    }
    const targetPath = path.join(os.tmpdir(), `minai-chunked-${uploadId}.zip`);
    try {
      if (chunkIndex === 0) {
        fs.writeFileSync(targetPath, req.file.buffer);
      } else {
        fs.appendFileSync(targetPath, req.file.buffer);
      }
      res.json({ ok: true, chunkIndex, totalChunks });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Gagal menyimpan chunk backup",
      });
    }
  });

  apiRouter.post("/backup/restore-full/commit", (req, res) => {
    const accountId = parseAccountId(req);
    const uploadId = String((req.body as { uploadId?: string })?.uploadId ?? "").trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
      res.status(400).json({ error: "uploadId tidak valid" });
      return;
    }
    const targetPath = path.join(os.tmpdir(), `minai-chunked-${uploadId}.zip`);
    if (!fs.existsSync(targetPath)) {
      res.status(404).json({ error: "File chunk backup tidak ditemukan di server" });
      return;
    }
    try {
      const result = restoreFullBackupZipFromFile(targetPath);
      io.emit("data:cleared", { accountId, scope: "full_restore" });
      logActivity({
        accountId,
        actor: "admin",
        category: "data",
        action: "restore_full_backup",
        summary: `Admin me-restore Full Backup ZIP (DB ${(result.dbSizeBytes / 1024).toFixed(0)} KB, ${result.knowledgeFilesCount} knowledge, ${result.mediaFilesCount} media)`,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal memulihkan Full Backup ZIP",
      });
    } finally {
      if (fs.existsSync(targetPath)) {
        try {
          fs.unlinkSync(targetPath);
        } catch {
          // ignore
        }
      }
    }
  });

  apiRouter.post("/backup/restore-full", uploadFullBackupZip.single("file"), (req, res) => {
    const accountId = parseAccountId(req);
    const uploadedPath = req.file?.path;
    if (!uploadedPath) {
      res.status(400).json({ error: "File .zip full backup tidak ditemukan" });
      return;
    }
    try {
      const result = restoreFullBackupZipFromFile(uploadedPath);
      io.emit("data:cleared", { accountId, scope: "full_restore" });
      logActivity({
        accountId,
        actor: "admin",
        category: "data",
        action: "restore_full_backup",
        summary: `Admin me-restore Full Backup ZIP (DB ${(result.dbSizeBytes / 1024).toFixed(0)} KB, ${result.knowledgeFilesCount} knowledge, ${result.mediaFilesCount} media)`,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal memulihkan Full Backup ZIP",
      });
    } finally {
      if (fs.existsSync(uploadedPath)) {
        try {
          fs.unlinkSync(uploadedPath);
        } catch {
          // ignore cleanup error
        }
      }
    }
  });

  apiRouter.get("/llm/balance", async (req, res) => {
    const accountId = parseAccountId(req);
    try {
      const balance = await fetchLlmBalance({ accountId });
      res.json(balance);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal memeriksa saldo API Key AI",
      });
    }
  });

  apiRouter.post("/llm/balance", async (req, res) => {
    const accountId = parseAccountId(req);
    const { apiKey, baseUrl } = req.body as {
      apiKey?: string;
      baseUrl?: string;
    };
    try {
      const balance = await fetchLlmBalance({ apiKey, baseUrl, accountId });
      res.json(balance);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal memeriksa saldo API Key AI",
      });
    }
  });

  apiRouter.post("/llm/models", async (req, res) => {
    const accountId = parseAccountId(req);
    const { apiKey, baseUrl } = req.body as {
      apiKey?: string;
      baseUrl?: string;
      useDefaultKey?: boolean;
    };

    try {
      const models = await scanAvailableModels({
        apiKey,
        baseUrl,
        accountId,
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
    const { message, adTitle, history } = req.body as {
      message?: string;
      adTitle?: string;
      history?: Array<{ role?: string; text?: string }>;
    };
    const text = message?.trim();
    if (!text) {
      res.status(400).json({ error: "Pesan simulasi tidak boleh kosong" });
      return;
    }

    const cleanHistory = Array.isArray(history)
      ? history
          .filter(
            (h): h is { role: "user" | "bot" | "assistant"; text: string } =>
              Boolean(h) &&
              (h.role === "user" || h.role === "bot" || h.role === "assistant") &&
              typeof h.text === "string" &&
              h.text.trim().length > 0
          )
          .slice(-20)
      : undefined;

    try {
      const result = await testKnowledgeChat(text, adTitle, accountId, cleanHistory);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal menjalankan simulasi AI",
      });
    }
  });
}
