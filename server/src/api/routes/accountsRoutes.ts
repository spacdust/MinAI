import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import type { Server as SocketIOServer } from "socket.io";
import { env } from "../../config/env.js";
import { accountRepo, historySyncRepo, settingsRepo } from "../../database/repositories.js";
import { deleteAccountKnowledge, initAccountKnowledge } from "../../knowledge/loader.js";
import { deleteAccountActivityLogs, logActivity } from "../../utils/activityLogger.js";
import {
  fetchWaGroups,
  getAllWaStates,
  getEffectiveWaEngine,
  getHistorySyncState,
  getWaState,
  logoutWhatsApp,
  requestPairingCode,
  startWhatsApp,
  switchWaEngine,
} from "../../whatsapp/client.js";
import { isWhatsmeowBinaryAvailable } from "../../whatsapp/whatsmeowBridge.js";
import { getMediaDir } from "../../whatsapp/media.js";
import { clearAccountQueue } from "../../whatsapp/sendQueue.js";
import { parseAccountId } from "./helpers.js";

export function registerAccountsRoutes(apiRouter: Router, io: SocketIOServer): void {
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
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.sendFile(fullPath);
  });

  // === Multi-Account WhatsApp Management ===
  apiRouter.get("/accounts", (_req, res) => {
    const accounts = accountRepo.list().map((acc) => {
      const st = getWaState(acc.id);
      return {
        ...acc,
        waState: {
          ...st,
          engine: st.engine ?? getEffectiveWaEngine(acc.id),
        },
      };
    });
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
    logActivity({
      accountId: created.id,
      actor: "admin",
      category: "wa",
      action: "create_account",
      summary: `Admin menambah akun WhatsApp "${created.name}" (mode: ${mode === "copy" ? "copy" : "fresh"})`,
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
    logActivity({
      accountId: id,
      actor: "admin",
      category: "wa",
      action: "rename_account",
      summary: `Admin mengubah nama akun menjadi "${updated.name}"`,
    });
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
      logActivity({
        accountId: targetId,
        actor: "admin",
        category: "settings",
        action: "copy_settings",
        summary: `Admin menyalin ${copiedCount} pengaturan dari Akun #${sourceId}`,
      });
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
      const allAccounts = accountRepo.list();
      if (allAccounts.length <= 1) {
        res.status(400).json({ error: "Minimal harus ada 1 akun WhatsApp aktif." });
        return;
      }
      if (!allAccounts.some((a) => a.id === id)) {
        res.status(404).json({ error: "Akun tidak ditemukan" });
        return;
      }
      clearAccountQueue(id);
      await logoutWhatsApp(id);
      const ok = accountRepo.deleteById(id);
      if (!ok) {
        res.status(404).json({ error: "Akun tidak ditemukan" });
        return;
      }
      deleteAccountKnowledge(id);
      deleteAccountActivityLogs(id);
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
    const states = getAllWaStates().map((st) => ({
      ...st,
      engine: st.engine ?? getEffectiveWaEngine(st.accountId),
    }));
    res.json({ states });
  });

  apiRouter.get("/whatsapp/status", (req, res) => {
    const accountId = parseAccountId(req);
    const st = getWaState(accountId);
    res.json({
      ...st,
      engine: st.engine ?? getEffectiveWaEngine(accountId),
    });
  });

  apiRouter.get("/whatsapp/engine", (req, res) => {
    const accountId = parseAccountId(req);
    const rawConfigured = (settingsRepo.get("wa_engine", accountId) ?? "").trim().toLowerCase();
    const configuredEngine =
      rawConfigured === "whatsmeow" || rawConfigured === "baileys" ? rawConfigured : "auto";
    const st = getWaState(accountId);
    res.json({
      accountId,
      configuredEngine,
      effectiveEngine: getEffectiveWaEngine(accountId),
      runningEngine: st.engine ?? null,
      whatsmeowReady: isWhatsmeowBinaryAvailable(),
      envDefault: env.waEngine,
    });
  });

  apiRouter.post("/whatsapp/engine", (req, res) => {
    const accountId = parseAccountId(req);
    const acc = accountRepo.findById(accountId);
    if (!acc) {
      res.status(404).json({ error: "Akun WhatsApp tidak ditemukan" });
      return;
    }
    const { engine, reconnect } = (req.body ?? {}) as { engine?: string; reconnect?: boolean };
    const normalized = String(engine ?? "").trim().toLowerCase();
    if (normalized !== "whatsmeow" && normalized !== "baileys") {
      res.status(400).json({ error: "Engine harus bernilai 'whatsmeow' atau 'baileys'" });
      return;
    }
    try {
      const result = switchWaEngine(accountId, normalized, io, reconnect !== false);
      io.emit("wa:engine_updated", result);
      logActivity({
        accountId,
        actor: "admin",
        category: "wa",
        action: "wa_engine_switch",
        summary: `Admin mengubah WhatsApp engine ke ${normalized === "whatsmeow" ? "Whatsmeow (Go Sidecar)" : "Baileys (Node.js)"}`,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const status =
        typeof (err as { statusCode?: unknown })?.statusCode === "number"
          ? ((err as { statusCode: number }).statusCode)
          : 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : "Gagal mengganti WhatsApp engine",
      });
    }
  });

  apiRouter.get("/whatsapp/history-sync", (req, res) => {
    const accountId = parseAccountId(req);
    res.json(getHistorySyncState(accountId));
  });

  apiRouter.get("/whatsapp/groups", async (req, res) => {
    const accountId = parseAccountId(req);
    try {
      const groups = await fetchWaGroups(accountId);
      res.json({ groups });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Gagal memuat daftar grup WhatsApp",
      });
    }
  });

  apiRouter.post("/whatsapp/connect", (req, res) => {
    const accountId = parseAccountId(req);
    logActivity({
      accountId,
      actor: "admin",
      category: "wa",
      action: "wa_connect",
      summary: "Admin memulai koneksi / QR WhatsApp",
    });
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
      logActivity({
        accountId,
        actor: "admin",
        category: "wa",
        action: "wa_pairing_code",
        summary: `Admin meminta Pairing Code untuk nomor ${phone}`,
        target: phone,
      });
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
    logActivity({
      accountId,
      actor: "admin",
      category: "wa",
      action: "wa_logout",
      summary: clearData
        ? "Admin memutuskan WhatsApp & menghapus data kontak/chat"
        : "Admin memutuskan koneksi WhatsApp",
    });
    if (clearData) {
      const result = historySyncRepo.clearContactsAndChats(accountId);
      io.emit("data:cleared", { accountId, scope: "contacts_chats" });
      res.json({ ok: true, cleared: result });
      return;
    }
    res.json({ ok: true });
  });
}
