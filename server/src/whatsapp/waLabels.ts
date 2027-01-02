import { crmRepo, labelRepo, leadRepo, orderRepo, settingsRepo, type WaLabel } from "../database/repositories.js";
import { logger } from "../utils/logger.js";
import { applyAutoLabelRules } from "./autoLabeler.js";
import { hasUsableAppStateKey, resolveLidLocalOrNetwork } from "./client.js";
import { type AccountRuntime, getRuntime, ioRef, runtimes } from "./waRuntime.js";

function stripBidiChars(raw: string): string {
  return raw.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim();
}

const appPatchChainByAccount = new Map<number, Promise<void>>();
const deferredLabelOpsByAccount = new Map<
  number,
  Map<string, { jid: string; leadId: number; labelId: string; assign: boolean }>
>();
const deferredRetryTimers = new Map<number, NodeJS.Timeout>();

function enqueueAppPatchSerial<T>(accountId: number, fn: () => Promise<T>): Promise<T> {
  const prev = appPatchChainByAccount.get(accountId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  appPatchChainByAccount.set(
    accountId,
    next.then(
      () => undefined,
      () => undefined
    )
  );
  return next;
}

function scheduleDeferredLabelFlush(accountId: number, delayMs = 20_000): void {
  if (deferredRetryTimers.has(accountId)) return;
  const timer = setTimeout(() => {
    deferredRetryTimers.delete(accountId);
    const rt = getRuntime(accountId);
    const pendingMap = deferredLabelOpsByAccount.get(accountId);
    if (!pendingMap || pendingMap.size === 0) return;
    if (!rt.sock || rt.state.status !== "connected") return;
    if (rt.appStateBlockedUntilMs > Date.now() || rt.rateLimitUntilMs > Date.now()) {
      scheduleDeferredLabelFlush(accountId, 30_000);
      return;
    }
    const entries = Array.from(pendingMap.entries());
    pendingMap.clear();
    void (async () => {
      for (const [, op] of entries) {
        if (!rt.sock || rt.state.status !== "connected") break;
        if (rt.appStateBlockedUntilMs > Date.now() || rt.rateLimitUntilMs > Date.now()) {
          const map = deferredLabelOpsByAccount.get(accountId) ?? new Map();
          map.set(`${op.leadId}|${op.labelId}`, op);
          deferredLabelOpsByAccount.set(accountId, map);
          scheduleDeferredLabelFlush(accountId, 30_000);
          break;
        }
        try {
          await enqueueAppPatchSerial(accountId, async () => {
            if (!rt.sock || rt.state.status !== "connected") return;
            if (op.assign) {
              await rt.sock.addChatLabel(op.jid, op.labelId);
            } else {
              await rt.sock.removeChatLabel(op.jid, op.labelId);
            }
          });
        } catch {
          rt.appStateBlockedUntilMs = Math.max(rt.appStateBlockedUntilMs, Date.now() + 2 * 60_000);
        }
        await new Promise<void>((r) => setTimeout(r, 400));
      }
    })();
  }, delayMs);
  timer.unref();
  deferredRetryTimers.set(accountId, timer);
}

export function isOrderCompletionLabel(labelName: string, accountId = 1): boolean {
  const clean = labelName.replace(/[\u200e\u200f]/g, "").trim().toLowerCase();
  if (!clean) return false;
  const crmTrigger = settingsRepo
    .get("auto_crm_require_label", accountId)
    ?.replace(/[\u200e\u200f]/g, "")
    .trim()
    .toLowerCase();
  if (crmTrigger && clean === crmTrigger) return true;
  const rawList =
    settingsRepo.get("order_completion_labels", accountId) ?? "Order Selesai, RO 1, RO 2, RO 3";
  const configured = rawList
    .split(",")
    .map((s) => s.replace(/[\u200e\u200f]/g, "").trim().toLowerCase())
    .filter(Boolean);
  return configured.includes(clean);
}

export function isNewOrderLabel(labelName: string, accountId = 1): boolean {
  const clean = labelName.replace(/[\u200e\u200f]/g, "").trim().toLowerCase();
  if (!clean) return false;
  if (["order baru", "new order", "order masuk", "orderan baru"].includes(clean)) {
    return true;
  }
  try {
    const rawRules = settingsRepo.get("auto_labeling_rules", accountId);
    if (rawRules) {
      const parsed = JSON.parse(rawRules) as Array<{ trigger?: string; labelName?: string }>;
      if (Array.isArray(parsed)) {
        return parsed.some(
          (r) =>
            r.trigger === "on_order" &&
            String(r.labelName ?? "")
              .replace(/[\u200e\u200f]/g, "")
              .trim()
              .toLowerCase() === clean
        );
      }
    }
  } catch {
    // ignore invalid JSON
  }
  return false;
}

export const STANDARD_WA_LABELS: Array<{ name: string; color: number }> = [
  { name: "Order baru", color: 1 },
  { name: "Order Selesai", color: 2 },
  { name: "CRM", color: 4 },
  { name: "RO 1", color: 5 },
  { name: "RO 2", color: 6 },
  { name: "RO 3", color: 7 },
];

export function getConfiguredStandardWaLabels(
  accountId = 1
): Array<{ name: string; color: number }> {
  if (settingsRepo.get("auto_provision_standard_labels", accountId) === "false") {
    return [];
  }
  const defaultColorMap = new Map(
    STANDARD_WA_LABELS.map((l) => [l.name.trim().toLowerCase(), l.color])
  );
  const rawList =
    settingsRepo.get("standard_wa_labels", accountId) ??
    STANDARD_WA_LABELS.map((l) => l.name).join(", ");
  const names = rawList
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const result: Array<{ name: string; color: number }> = [];
  names.forEach((name, idx) => {
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push({
      name,
      color: defaultColorMap.get(key) ?? ((idx % 19) + 1),
    });
  });
  return result;
}

export async function ensureStandardWaLabels(accountId = 1): Promise<number> {
  const rt = getRuntime(accountId);
  if (!rt.sock || rt.state.status !== "connected") return 0;
  if (rt.hasProvisionedStandardLabelsSinceConnect) return 0;
  if (rt.resyncBlockedOrFailed || rt.appStateBlockedUntilMs > Date.now() || rt.rateLimitUntilMs > Date.now()) {
    return 0;
  }
  if (!(await hasUsableAppStateKey(accountId))) {
    return 0;
  }
  rt.hasProvisionedStandardLabelsSinceConnect = true;

  const targetLabels = getConfiguredStandardWaLabels(accountId);
  if (targetLabels.length === 0) return 0;

  if (targetLabels.some((l) => stripBidiChars(l.name).toLowerCase() === "order baru")) {
    const obsoleteNames = new Set(["order masuk"]);
    for (const lb of labelRepo.listActive(accountId)) {
      if (obsoleteNames.has(stripBidiChars(lb.name).toLowerCase())) {
        try {
          await syncDeleteWaLabel(lb, accountId);
          logger.info(
            { accountId, labelId: lb.id, name: lb.name },
            "Removed obsolete WA label automatically"
          );
          await new Promise((r) => setTimeout(r, 600));
        } catch (err) {
          logger.warn({ err, accountId, labelName: lb.name }, "Failed to remove obsolete WA label");
        }
      }
    }
  }

  const existingByLower = new Map(
    labelRepo.listActive(accountId).map((l) => [stripBidiChars(l.name).toLowerCase(), l])
  );

  let created = 0;
  for (const std of targetLabels) {
    if (rt.appStateBlockedUntilMs > Date.now() || rt.rateLimitUntilMs > Date.now()) break;
    const key = stripBidiChars(std.name).toLowerCase();
    const existing = existingByLower.get(key);
    if (existing) {
      // Sudah ada di HP (termasuk jika punya prefix karakter bidi \u200e); jangan kirim addLabel ekstra saat boot
      continue;
    }
    try {
      const saved = await syncCreateOrUpdateWaLabel({ name: std.name, color: std.color }, accountId);
      existingByLower.set(key, saved);
      created += 1;
      await new Promise((r) => setTimeout(r, 1000));
    } catch (err) {
      logger.warn({ err, accountId, labelName: std.name }, "Failed to create standard WA label");
      if (/missing key|not present|blocked|500/i.test(err instanceof Error ? err.message : String(err))) {
        rt.appStateBlockedUntilMs = Math.max(rt.appStateBlockedUntilMs, Date.now() + 2 * 60_000);
        break;
      }
    }
  }

  if (created > 0) {
    logger.info({ accountId, created }, "Standard WA labels provisioned automatically");
  }
  return created;
}

export async function syncCreateOrUpdateWaLabel(
  input: {
    id?: string;
    name: string;
    color: number;
  },
  accountId = 1
): Promise<WaLabel> {
  const id = input.id?.trim() || String(Date.now());
  const cleanName = input.name.trim();
  const color = Math.max(0, Math.min(19, Number(input.color) || 0));

  const rt = getRuntime(accountId);
  if (rt.inFlightLabelSync) {
    await rt.inFlightLabelSync.catch(() => {});
  }
  if (rt.sock && rt.state.status === "connected") {
    const sock = rt.sock;
    const selfJid = sock.user?.id ?? "";
    await enqueueAppPatchSerial(accountId, () =>
      sock.addLabel(selfJid, {
        id,
        name: cleanName,
        color,
        deleted: false,
      })
    );
  }

  const saved = labelRepo.upsert({ accountId, id, name: cleanName, color, deleted: false });
  ioRef?.emit("labels:updated", { accountId, labels: labelRepo.listActive(accountId) });
  return saved;
}

export async function syncDeleteWaLabel(label: WaLabel, accountId?: number): Promise<void> {
  const targetAccountId = accountId ?? label.account_id ?? 1;
  const rt = getRuntime(targetAccountId);
  if (rt.inFlightLabelSync) {
    await rt.inFlightLabelSync.catch(() => {});
  }
  if (rt.sock && rt.state.status === "connected") {
    const sock = rt.sock;
    const selfJid = sock.user?.id ?? "";
    await enqueueAppPatchSerial(targetAccountId, () =>
      sock.addLabel(selfJid, {
        id: label.id,
        name: label.name,
        color: label.color,
        deleted: true,
      })
    );
  }

  labelRepo.upsert({
    accountId: targetAccountId,
    id: label.id,
    name: label.name,
    color: label.color,
    deleted: true,
  });
  const affectedLeadIds = labelRepo.purgeLabelAssignments(targetAccountId, label.id);
  for (const leadId of affectedLeadIds) {
    const lead = leadRepo.findById(leadId);
    if (lead) {
      ioRef?.emit("lead:updated", {
        accountId: targetAccountId,
        lead: { ...lead, labels: labelRepo.getForLead(lead.id) },
      });
    }
  }
  ioRef?.emit("labels:updated", { accountId: targetAccountId, labels: labelRepo.listActive(targetAccountId) });
}

export async function syncAssignChatLabel(
  jid: string,
  leadId: number,
  labelId: string,
  assign: boolean,
  skipLabelRules = false,
  accountId?: number
): Promise<WaLabel[]> {
  const leadInitial = leadRepo.findById(leadId);
  const resolvedAccountId = accountId ?? leadInitial?.account_id ?? 1;
  const rt = getRuntime(resolvedAccountId);

  const chatKeysSet = new Set<string>();
  const addKey = (k?: string | null) => {
    if (!k) return;
    chatKeysSet.add(k);
    chatKeysSet.add(k.replace(/:\d+@/, "@"));
  };
  addKey(jid);
  addKey(leadInitial?.jid);
  const knownLids = rt.knownLidsByLeadId.get(leadId);
  if (knownLids) {
    for (const knownLid of knownLids) {
      addKey(knownLid);
    }
  }
  for (const persistedLid of labelRepo.getLeadLids(resolvedAccountId, leadId)) {
    addKey(persistedLid);
  }
  const cleanPhone = (leadInitial?.phone ?? "").replace(/\D/g, "");
  if (cleanPhone.length >= 7) {
    chatKeysSet.add(cleanPhone);
    chatKeysSet.add(`${cleanPhone}@s.whatsapp.net`);
  }
  const normalized = jid.replace(/:\d+@/, "@");
  if (normalized.endsWith("@s.whatsapp.net")) {
    const lid = await resolveLidLocalOrNetwork(resolvedAccountId, normalized, true);
    addKey(lid);
  } else if (normalized.endsWith("@lid") && rt.sock?.signalRepository?.lidMapping) {
    try {
      const pn = await rt.sock.signalRepository.lidMapping.getPNForLID(normalized);
      addKey(pn);
      if (pn) {
        const pnDigits = pn.split("@")[0]?.replace(/\D/g, "");
        if (pnDigits && pnDigits.length >= 7) chatKeysSet.add(pnDigits);
      }
    } catch {
      // ignore
    }
  }
  if (cleanPhone.length >= 7) {
    const lidFromPhone = await resolveLidLocalOrNetwork(
      resolvedAccountId,
      `${cleanPhone}@s.whatsapp.net`,
      true
    );
    addKey(lidFromPhone);
  }
  const chatKeys = Array.from(chatKeysSet);
  const candidateJids = Array.from(
    new Set(
      [
        leadInitial?.jid?.replace(/:\d+@/, "@") ?? "",
        normalized,
        ...chatKeys,
      ].filter(
        (k) => (k.endsWith("@s.whatsapp.net") || k.endsWith("@lid")) && !k.includes(":")
      )
    )
  );
  // Jalankan secara serial via enqueueAppPatchSerial untuk semua alias PN/@lid agar [BUG-070] tetap sinkron di HP Utama tanpa bentrok paralel
  const primaryJid =
    candidateJids.find((k) => k === (leadInitial?.jid?.replace(/:\d+@/, "@") ?? "")) ??
    candidateJids.find((k) => k.endsWith("@s.whatsapp.net")) ??
    candidateJids[0] ??
    normalized;
  const jidsToPatch = candidateJids.length > 0 ? candidateJids : [primaryJid];
  rt.appPendingLabelOps.set(`${leadId}|${labelId}`, Date.now() + 30_000);

  if (rt.sock && rt.state.status === "connected") {
    const appStateReady =
      rt.appStateBlockedUntilMs <= Date.now() &&
      rt.rateLimitUntilMs <= Date.now() &&
      (await hasUsableAppStateKey(resolvedAccountId));
    if (!appStateReady) {
      if (rt.appStateBlockedUntilMs <= Date.now()) {
        rt.appStateBlockedUntilMs = Date.now() + 2 * 60_000;
      }
      rt.appPendingLabelOps.set(`${leadId}|${labelId}`, Date.now() + 120_000);
      const map = deferredLabelOpsByAccount.get(resolvedAccountId) ?? new Map();
      map.set(`${leadId}|${labelId}`, { jid: primaryJid, leadId, labelId, assign });
      deferredLabelOpsByAccount.set(resolvedAccountId, map);
      scheduleDeferredLabelFlush(resolvedAccountId, 20_000);
      logger.debug(
        { accountId: resolvedAccountId, leadId, labelId },
        "WA appState unavailable before label sync — saved locally & queued background WA retry"
      );
    } else {
      if (rt.inFlightLabelSync) {
        await Promise.race([
          rt.inFlightLabelSync.catch(() => {}),
          new Promise<void>((r) => setTimeout(r, 1500)),
        ]);
      }
      const sock = rt.sock;
      const runPatch = () =>
        enqueueAppPatchSerial(resolvedAccountId, async () => {
          const results: Array<PromiseSettledResult<void>> = [];
          for (const targetJid of jidsToPatch) {
            try {
              await (assign
                ? sock.addChatLabel(targetJid, labelId)
                : sock.removeChatLabel(targetJid, labelId));
              results.push({ status: "fulfilled", value: undefined });
            } catch (err) {
              results.push({ status: "rejected", reason: err });
            }
          }
          return results;
        });
      const patchResults = await runPatch();
      const syncedAny = patchResults.some((r) => r.status === "fulfilled");
      const firstErr = patchResults.find((r): r is PromiseRejectedResult => r.status === "rejected")?.reason;
      if (!syncedAny && firstErr) {
        const errMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        const statusCode = (firstErr as { output?: { statusCode?: number } })?.output?.statusCode;
        const missingKeyMatch = errMsg.match(
          /(?:myAppStateKey|failed to find key)\s*\(?\s*"([^"]+)"\s*\)?/i
        );
        const isAppStateKeyError =
          Boolean(missingKeyMatch) ||
          statusCode === 500 ||
          /app.?state|not present|failed to find key|blocked/i.test(errMsg);
        if (isAppStateKeyError) {
          rt.appStateBlockedUntilMs = Math.max(rt.appStateBlockedUntilMs, Date.now() + 2 * 60_000);
          // Simpan label di MinAI seketika dan antrekan sync WA di latar belakang setelah backoff reda
          rt.appPendingLabelOps.set(`${leadId}|${labelId}`, Date.now() + 120_000);
          const map = deferredLabelOpsByAccount.get(resolvedAccountId) ?? new Map();
          map.set(`${leadId}|${labelId}`, { jid: primaryJid, leadId, labelId, assign });
          deferredLabelOpsByAccount.set(resolvedAccountId, map);
          scheduleDeferredLabelFlush(resolvedAccountId, 30_000);
          logger.warn(
            { err: firstErr, accountId: resolvedAccountId, leadId, labelId, keyId: missingKeyMatch?.[1] },
            "WA appState unavailable during label sync — saved locally & queued background WA retry"
          );
        } else {
          throw firstErr;
        }
      }
    }
  }

  if (assign) {
    labelRepo.upsertChatLabelMapping(resolvedAccountId, chatKeys, labelId);
    labelRepo.attachToLead(leadId, labelId, resolvedAccountId);
    const leadForCrm = leadRepo.findById(leadId);
    const addedLabel = labelRepo.listActive(resolvedAccountId).find((l) => l.id === labelId);
    if (leadForCrm && addedLabel && leadForCrm.status !== "WHITELIST" && !leadForCrm.jid.endsWith("@g.us")) {
      if (crmRepo.enrollOnTriggerLabel(leadForCrm, addedLabel.name)) {
        ioRef?.emit("crm:updated", { accountId: resolvedAccountId, phone: leadForCrm.phone });
      }
      if (isOrderCompletionLabel(addedLabel.name, resolvedAccountId)) {
        const confirmed = orderRepo.confirmPendingForLead(leadId);
        for (const ord of confirmed) {
          ioRef?.emit("order:updated", { accountId: resolvedAccountId, order: ord });
        }
        if (["NEW_LEAD", "ASKING", "INTERESTED", "CLOSING"].includes(leadForCrm.status)) {
          leadRepo.updateStatus(leadId, "ORDERED");
          if (!skipLabelRules) {
            await applyAutoLabelRules(leadId, "on_status", { status: "ORDERED" });
          }
        }
      }
      if (!skipLabelRules) {
        await applyAutoLabelRules(leadId, "on_label_assigned", { labelName: addedLabel.name });
      }
    }
  } else {
    labelRepo.removeChatLabelMapping(resolvedAccountId, chatKeys, labelId);
    labelRepo.detachFromLead(leadId, labelId, resolvedAccountId);
    const leadForCrm = leadRepo.findById(leadId);
    const removedLabel = labelRepo.findById(labelId, resolvedAccountId);
    if (leadForCrm && removedLabel && crmRepo.unenrollOnTriggerLabel(leadForCrm, removedLabel.name)) {
      ioRef?.emit("crm:updated", { accountId: resolvedAccountId, phone: leadForCrm.phone });
    }
    if (
      leadForCrm &&
      removedLabel &&
      !skipLabelRules &&
      isNewOrderLabel(removedLabel.name, resolvedAccountId)
    ) {
      const remainingLabels = labelRepo.getForLead(leadId);
      const hasCompletion = remainingLabels.some((lb) =>
        isOrderCompletionLabel(lb.name, resolvedAccountId)
      );
      if (!hasCompletion) {
        const cancelled = orderRepo.cancelPendingForLead(leadId);
        for (const ord of cancelled) {
          ioRef?.emit("order:updated", { accountId: resolvedAccountId, order: ord });
        }
        if (
          cancelled.length > 0 &&
          leadForCrm.status === "CLOSING" &&
          orderRepo.countForLead(leadId) === 0
        ) {
          leadRepo.updateStatus(leadId, "INTERESTED");
        }
      }
    }
  }

  const labels = labelRepo.getForLead(leadId);
  const lead = leadRepo.findById(leadId);
  if (lead) {
    ioRef?.emit("lead:updated", { accountId: resolvedAccountId, lead: { ...lead, labels } });
  }
  return labels;
}

async function executeWaLabelResync(rt: AccountRuntime, accountId: number, force = false): Promise<WaLabel[]> {
  if (!rt.sock || rt.state.status !== "connected") {
    throw new Error("WhatsApp belum terhubung");
  }
  if (rt.rateLimitUntilMs > Date.now()) {
    const waitSec = Math.max(1, Math.ceil((rt.rateLimitUntilMs - Date.now()) / 1000));
    throw new Error(`Sinkronisasi label sedang jeda sementara (${waitSec} detik) karena rate-limit/antre kunci WhatsApp.`);
  }
  const shouldForceSnapshot = force || !rt.hasSyncedLabelsSinceConnect;
  let resyncPromise: Promise<void> | null = null;
  let resyncSettled = true;
  try {
    const existingActiveLabelsCount = labelRepo.listActive(accountId).length;
    if (shouldForceSnapshot) {
      rt.resyncSnapshotAssocs = new Set<string>();
      rt.resyncSnapshotLabels = new Set<string>();
      rt.resyncSnapshotActiveLabelCount = 0;
      rt.resyncAssocEventsCount = 0;
      rt.resyncBlockedOrFailed = false;
      // Only wipe app-state-sync-version.regular on explicit forced resyncs (manual sync or initial connect),
      // never on the 5-minute background loop, to avoid racing with Baileys' own server_sync / appPatch.
      if (rt.authKeysRef && force) {
        await rt.authKeysRef.set({ "app-state-sync-version": { regular: null } });
      }
    }
    const RESYNC_TIMEOUT_MS = 25_000;
    let resyncTimer: NodeJS.Timeout | undefined;
    resyncSettled = false;
    resyncPromise = rt.sock.resyncAppState(["regular"], shouldForceSnapshot).finally(() => {
      resyncSettled = true;
    });
    try {
      await Promise.race([
        resyncPromise,
        new Promise<never>((_, reject) => {
          resyncTimer = setTimeout(
            () => reject(new Error("Sinkronisasi label WhatsApp timeout (>25 detik). Coba lagi beberapa saat.")),
            RESYNC_TIMEOUT_MS
          );
        }),
      ]);
    } finally {
      if (resyncTimer) clearTimeout(resyncTimer);
    }
    while (rt.pendingAssocPromises.size > 0) {
      await Promise.allSettled(Array.from(rt.pendingAssocPromises));
    }
    rt.hasSyncedLabelsSinceConnect = true;

    if (shouldForceSnapshot) {
      const snapshotLabelIds = rt.resyncSnapshotLabels ?? new Set<string>();
      const snapshotActiveLabelCount = rt.resyncSnapshotActiveLabelCount;
      const snapshotAssocs = rt.resyncSnapshotAssocs ?? new Set<string>();
      const assocEventsCount = rt.resyncAssocEventsCount;
      const existingChatLabelCount = labelRepo.countChatLabels(accountId);

      const isSnapshotUsable =
        !rt.resyncBlockedOrFailed &&
        (snapshotActiveLabelCount > 0 || (existingActiveLabelsCount === 0 && snapshotLabelIds.size > 0)) &&
        (existingChatLabelCount <= 20 || assocEventsCount > 0);

      if (!isSnapshotUsable) {
        if (rt.resyncBlockedOrFailed) {
          // Backoff 5 minutes so WA phone can deliver missing app-state-sync-key without hitting 429 rate-overlimit
          rt.rateLimitUntilMs = Date.now() + 5 * 60_000;
        }
        logger.warn(
          {
            accountId,
            blockedOrFailed: rt.resyncBlockedOrFailed,
            snapshotLabels: snapshotLabelIds.size,
            snapshotActiveLabels: snapshotActiveLabelCount,
            assocEventsCount,
            assocKeys: snapshotAssocs.size,
            existingActiveLabelsCount,
            existingChatLabelCount,
          },
          "Skipped WA label reconciliation because regular app-state snapshot was incomplete or blocked"
        );
      } else {
        const labelReconciled = labelRepo.reconcileAccountLabels(accountId, snapshotLabelIds);
        const chatReconciled = labelRepo.reconcileAccountChatLabels(accountId, snapshotAssocs);

        logger.info(
          {
            accountId,
            snapshotLabels: snapshotLabelIds.size,
            snapshotActiveLabels: snapshotActiveLabelCount,
            assocEventsCount,
            assocKeys: snapshotAssocs.size,
            removedLabels: labelReconciled.removedLabels,
            removedLabelNames: labelReconciled.removedNames,
            ...chatReconciled,
          },
          "Completed WA label & chat-label resync reconciliation"
        );

        const allAffectedLeadIds = Array.from(
          new Set([...labelReconciled.affectedLeadIds, ...chatReconciled.affectedLeadIds])
        );
        let emittedIdx = 0;
        for (const leadId of allAffectedLeadIds) {
          emittedIdx += 1;
          if (emittedIdx % 25 === 0) {
            await new Promise<void>((r) => setImmediate(r));
          }
          const lead = leadRepo.findById(leadId);
          if (lead) {
            const labels = labelRepo.getForLead(lead.id);
            ioRef?.emit("lead:updated", { accountId, lead: { ...lead, labels } });
          }
        }
        if (chatReconciled.crmUnenrolled || labelReconciled.affectedLeadIds.length > 0) {
          ioRef?.emit("crm:updated", { accountId, source: "label_reconcile" });
        }
      }
    }

    const newlyLabeledIds = labelRepo.sweepPendingChatLabelsForAccount(accountId);
    let sweptIdx = 0;
    for (const leadId of newlyLabeledIds) {
      sweptIdx += 1;
      if (sweptIdx % 25 === 0) {
        await new Promise<void>((r) => setImmediate(r));
      }
      const lead = leadRepo.findById(leadId);
      if (lead) {
        const labels = labelRepo.getForLead(lead.id);
        ioRef?.emit("lead:updated", { accountId, lead: { ...lead, labels } });
      }
    }

    const labels = labelRepo.listActive(accountId);
    ioRef?.emit("labels:updated", { accountId, labels });
    return labels;
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    const status = Number((err as { output?: { statusCode?: number }; data?: number })?.output?.statusCode ?? (err as { data?: number })?.data ?? 0);
    if (status === 429 || msg.includes("429") || msg.includes("rate")) {
      rt.rateLimitUntilMs = Date.now() + 60_000;
      logger.warn({ accountId }, "WA label sync hit rate-limit (429), backing off 60s");
    }
    throw err;
  } finally {
    const clearResyncBuffers = () => {
      rt.resyncSnapshotAssocs = null;
      rt.resyncSnapshotLabels = null;
      rt.resyncSnapshotActiveLabelCount = 0;
      rt.resyncAssocEventsCount = 0;
      rt.resyncBlockedOrFailed = false;
    };
    if (!resyncSettled && resyncPromise) {
      void resyncPromise
        .catch(() => {})
        .finally(async () => {
          while (rt.pendingAssocPromises.size > 0) {
            await Promise.allSettled(Array.from(rt.pendingAssocPromises));
          }
          clearResyncBuffers();
        });
    } else {
      clearResyncBuffers();
    }
  }
}

export async function resyncWaLabels(accountId = 1, force = false): Promise<WaLabel[]> {
  const rt = getRuntime(accountId);
  if (rt.inFlightLabelSync) {
    if (force) {
      rt.pendingForcedLabelResync = true;
    }
    const existingLabels = await rt.inFlightLabelSync;
    if (force && rt.pendingForcedLabelResync) {
      rt.pendingForcedLabelResync = false;
      return resyncWaLabels(accountId, false);
    }
    return existingLabels;
  }

  const run = executeWaLabelResync(rt, accountId, force).finally(() => {
    if (rt.inFlightLabelSync === run) {
      rt.inFlightLabelSync = null;
    }
  });
  rt.inFlightLabelSync = run;
  return run;
}

let labelSyncTimer: NodeJS.Timeout | null = null;

export function startWaLabelSyncLoop(): void {
  if (labelSyncTimer) clearInterval(labelSyncTimer);
  labelSyncTimer = setInterval(() => {
    const now = Date.now();
    for (const [accountId, rt] of runtimes.entries()) {
      if (!rt.sock || rt.state.status !== "connected") continue;
      if (rt.rateLimitUntilMs > now || rt.appStateBlockedUntilMs > now || rt.inFlightLabelSync) continue;
      // Lewati polling periodik jika baru ada pembaruan app-state realtime (server_sync) < 10 menit lalu
      if (rt.lastAppStateEventAtMs > 0 && now - rt.lastAppStateEventAtMs < 10 * 60_000) continue;
      void resyncWaLabels(accountId).catch((err) => {
        logger.debug({ err, accountId }, "Periodic WA label sync skipped");
      });
    }
  }, 15 * 60_000);
}

