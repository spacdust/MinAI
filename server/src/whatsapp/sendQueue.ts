import { settingsRepo } from "../database/repositories.js";
import { logger } from "../utils/logger.js";

export type QueuePriority = "high" | "normal" | "crm";

export interface QueueItemMeta {
  label?: string;
  phone?: string;
  detail?: string;
}

interface QueueItem {
  priority: QueuePriority;
  meta?: QueueItemMeta;
  task: () => Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

const accountQueues = new Map<
  number,
  {
    highQueue: QueueItem[];
    normalQueue: QueueItem[];
    crmQueue: QueueItem[];
    isDraining: boolean;
    lastBackgroundPriority: "normal" | "crm";
    lastCompletedAtMs: number;
    lastFollowUpCompletedAtMs: number;
    lastCrmCompletedAtMs: number;
    lastBackgroundCompletedAtMs: number;
    backgroundSentInBatch: number;
    batchPauseUntilMs: number;
    waitingReason: "idle" | "cooldown" | "wave_pause" | "executing";
    waitingUntilMs: number;
    activeItem: {
      priority: QueuePriority;
      meta?: QueueItemMeta;
      startedAtMs: number;
    } | null;
    wakeHighPriorityWaiter: (() => void) | null;
  }
>();

function getAccountQueue(accountId: number) {
  let q = accountQueues.get(accountId);
  if (!q) {
    q = {
      highQueue: [],
      normalQueue: [],
      crmQueue: [],
      isDraining: false,
      lastBackgroundPriority: "crm",
      lastCompletedAtMs: 0,
      lastFollowUpCompletedAtMs: 0,
      lastCrmCompletedAtMs: 0,
      lastBackgroundCompletedAtMs: 0,
      backgroundSentInBatch: 0,
      batchPauseUntilMs: 0,
      waitingReason: "idle",
      waitingUntilMs: 0,
      activeItem: null,
      wakeHighPriorityWaiter: null,
    };
    accountQueues.set(accountId, q);
  }
  return q;
}

function sleepInterruptibleForHigh(accountId: number, ms: number): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(false);
  const q = getAccountQueue(accountId);
  if (q.highQueue.length > 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const finish = (interrupted: boolean) => {
      clearTimeout(timer);
      if (q.wakeHighPriorityWaiter === onWake) {
        q.wakeHighPriorityWaiter = null;
      }
      resolve(interrupted);
    };
    const onWake = () => finish(true);
    const timer = setTimeout(() => finish(false), ms);
    q.wakeHighPriorityWaiter = onWake;
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getEffectiveBackgroundBatchSize(accountId = 1): number {
  const rawBatchSize = Number(settingsRepo.get("background_batch_size", accountId) ?? 15);
  return Number.isFinite(rawBatchSize)
    ? Math.min(100, Math.max(3, Math.round(rawBatchSize)))
    : 15;
}

export function hasActiveQueueTasks(): boolean {
  for (const q of accountQueues.values()) {
    if (q.isDraining || q.highQueue.length > 0 || q.normalQueue.length > 0 || q.crmQueue.length > 0) {
      return true;
    }
  }
  return false;
}

function getCooldownMs(accountId: number, priority: QueuePriority): number {
  if (settingsRepo.get("send_cooldown_enabled", accountId) === "false") {
    return 0;
  }

  const q = getAccountQueue(accountId);
  const now = Date.now();
  const baseSec = Math.min(
    60,
    Math.max(0, Number(settingsRepo.get("send_cooldown_seconds", accountId) ?? 3) || 0)
  );
  const baseWait = Math.max(0, q.lastCompletedAtMs + baseSec * 1000 - now);

  const fuSec = Math.min(
    120,
    Math.max(0, Number(settingsRepo.get("followup_cooldown_seconds", accountId) ?? 8) || 0)
  );
  const crmSec = Math.min(
    120,
    Math.max(5, Number(settingsRepo.get("auto_crm_cooldown_seconds", accountId) ?? 12) || 12)
  );

  let extraWait = 0;
  let crossBackgroundWait = 0;
  let batchPauseWait = 0;
  if (priority === "normal") {
    extraWait = Math.max(0, q.lastFollowUpCompletedAtMs + fuSec * 1000 - now);
  } else if (priority === "crm") {
    extraWait = Math.max(0, q.lastCrmCompletedAtMs + crmSec * 1000 - now);
  }
  if (priority === "normal" || priority === "crm") {
    // Prevent Follow-Up and CRM from alternating every few seconds when both channels are enabled
    const crossBgSec = Math.max(baseSec, Math.min(fuSec, crmSec));
    crossBackgroundWait = Math.max(0, q.lastBackgroundCompletedAtMs + crossBgSec * 1000 - now);
    if (
      settingsRepo.get("background_batch_pause_enabled", accountId) !== "false" &&
      q.batchPauseUntilMs > now
    ) {
      batchPauseWait = q.batchPauseUntilMs - now;
    }
  }

  const needed = Math.max(baseWait, extraWait, crossBackgroundWait, batchPauseWait);
  if (needed <= 0) return 0;

  // Natural jitter to avoid robotic fixed-interval bursts (wider on background Follow-Up/CRM)
  const jitter =
    priority === "high"
      ? 150 + Math.floor(Math.random() * 500)
      : 300 + Math.floor(Math.random() * 1200);
  return needed + jitter;
}

async function drainQueue(accountId: number): Promise<void> {
  const q = getAccountQueue(accountId);
  if (q.isDraining) return;
  q.isDraining = true;

  try {
    while (q.highQueue.length > 0 || q.normalQueue.length > 0 || q.crmQueue.length > 0) {
      let peekPriority: QueuePriority;
      if (q.highQueue.length > 0) {
        peekPriority = "high";
      } else if (q.normalQueue.length > 0 && q.crmQueue.length > 0) {
        peekPriority = q.lastBackgroundPriority === "normal" ? "crm" : "normal";
      } else if (q.normalQueue.length > 0) {
        peekPriority = "normal";
      } else {
        peekPriority = "crm";
      }

      const waitMs = getCooldownMs(accountId, peekPriority);
      if (waitMs > 0) {
        const nowWait = Date.now();
        q.waitingReason =
          (peekPriority === "normal" || peekPriority === "crm") &&
          q.batchPauseUntilMs > nowWait &&
          settingsRepo.get("background_batch_pause_enabled", accountId) !== "false"
            ? "wave_pause"
            : "cooldown";
        q.waitingUntilMs = nowWait + waitMs;
        logger.debug(
          {
            accountId,
            priority: peekPriority,
            waitMs,
            highPending: q.highQueue.length,
            normalPending: q.normalQueue.length,
            crmPending: q.crmQueue.length,
          },
          "Send cooldown active — waiting before next AI/WA action"
        );
        if (peekPriority === "high") {
          await sleep(waitMs);
        } else {
          const interrupted = await sleepInterruptibleForHigh(accountId, waitMs);
          if (interrupted) {
            q.waitingReason = "idle";
            q.waitingUntilMs = 0;
            continue;
          }
        }
        q.waitingReason = "idle";
        q.waitingUntilMs = 0;
      }

      let next: QueueItem | undefined;
      if (q.highQueue.length > 0) {
        next = q.highQueue.shift();
      } else if (q.normalQueue.length > 0 && q.crmQueue.length > 0) {
        if (q.lastBackgroundPriority === "normal") {
          next = q.crmQueue.shift();
          q.lastBackgroundPriority = "crm";
        } else {
          next = q.normalQueue.shift();
          q.lastBackgroundPriority = "normal";
        }
      } else if (q.normalQueue.length > 0) {
        next = q.normalQueue.shift();
        q.lastBackgroundPriority = "normal";
      } else {
        next = q.crmQueue.shift();
        q.lastBackgroundPriority = "crm";
      }
      if (!next) break;

      try {
        q.waitingReason = "executing";
        q.waitingUntilMs = 0;
        q.activeItem = {
          priority: next.priority,
          meta: next.meta,
          startedAtMs: Date.now(),
        };
        await next.task();
        const finishedAt = Date.now();
        q.lastCompletedAtMs = finishedAt;
        if (next.priority === "normal" || next.priority === "crm") {
          q.lastBackgroundCompletedAtMs = finishedAt;
          if (next.priority === "normal") {
            q.lastFollowUpCompletedAtMs = finishedAt;
          } else {
            q.lastCrmCompletedAtMs = finishedAt;
          }
          if (
            settingsRepo.get("send_cooldown_enabled", accountId) !== "false" &&
            settingsRepo.get("background_batch_pause_enabled", accountId) !== "false"
          ) {
            const batchSize = getEffectiveBackgroundBatchSize(accountId);
            const rawPauseMin = Number(
              settingsRepo.get("background_batch_pause_minutes", accountId) ?? 4
            );
            const pauseMinutes = Number.isFinite(rawPauseMin)
              ? Math.min(30, Math.max(0.001, rawPauseMin))
              : 4;
            q.backgroundSentInBatch += 1;
            if (q.backgroundSentInBatch >= batchSize) {
              q.backgroundSentInBatch = 0;
              q.batchPauseUntilMs = finishedAt + Math.round(pauseMinutes * 60_000);
              logger.info(
                { accountId, batchSize, pauseMinutes },
                "Background wave limit reached — pausing Follow-Up/CRM batch"
              );
            }
          } else {
            q.backgroundSentInBatch = 0;
          }
        }
        next.resolve();
      } catch (err) {
        next.reject(err);
      } finally {
        q.activeItem = null;
        q.waitingReason = "idle";
        q.waitingUntilMs = 0;
      }
    }
  } finally {
    q.activeItem = null;
    q.waitingReason = "idle";
    q.waitingUntilMs = 0;
    q.isDraining = false;
  }
}

export function enqueueAutoReply(
  task: () => Promise<void>,
  accountId = 1,
  meta?: QueueItemMeta
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const q = getAccountQueue(accountId);
    q.highQueue.push({ priority: "high", meta, task, resolve, reject });
    q.wakeHighPriorityWaiter?.();
    void drainQueue(accountId);
  });
}

export function enqueueFollowUp(
  task: () => Promise<void>,
  accountId = 1,
  meta?: QueueItemMeta
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    getAccountQueue(accountId).normalQueue.push({ priority: "normal", meta, task, resolve, reject });
    void drainQueue(accountId);
  });
}

export function enqueueCrm(
  task: () => Promise<void>,
  accountId = 1,
  meta?: QueueItemMeta
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    getAccountQueue(accountId).crmQueue.push({ priority: "crm", meta, task, resolve, reject });
    void drainQueue(accountId);
  });
}

export interface QueueMonitorItemSnapshot {
  priority: QueuePriority;
  label: string;
  phone?: string;
  detail?: string;
}

export interface SendQueueEstimateSummary {
  totalItems: number;
  durationMinSec: number;
  durationMaxSec: number;
  finishMinAt: string | null;
  finishMaxAt: string | null;
}

export interface SendQueueConfigSummary {
  cooldownEnabled: boolean;
  baseCooldownSec: number;
  followUpCooldownSec: number;
  crmCooldownSec: number;
  waveEnabled: boolean;
  batchSize: number;
  pauseMinutes: number;
}

export interface AccountSendQueueSnapshot {
  accountId: number;
  nowMs: number;
  isDraining: boolean;
  waitingReason: "idle" | "cooldown" | "wave_pause" | "executing";
  waitingRemainingMs: number;
  counts: {
    aiReply: number;
    followUp: number;
    crm: number;
    totalPending: number;
  };
  wave: {
    cooldownEnabled: boolean;
    enabled: boolean;
    sentInBatch: number;
    batchSize: number;
    pauseMinutes: number;
    pauseRemainingMs: number;
  };
  switches: {
    botEnabled: boolean;
    crmAiEnabled: boolean;
    followUpEnabled: boolean;
    crmEnabled: boolean;
  };
  estimate: {
    sendQueue: SendQueueEstimateSummary;
    config: SendQueueConfigSummary;
  };
  active: (QueueMonitorItemSnapshot & { elapsedMs: number }) | null;
  upcoming: QueueMonitorItemSnapshot[];
}

function toMonitorItem(
  priority: QueuePriority,
  meta?: QueueItemMeta
): QueueMonitorItemSnapshot {
  const defaultLabel =
    priority === "high"
      ? "Balasan AI"
      : priority === "normal"
        ? "Pesan Follow-Up"
        : "Pesan CRM";
  return {
    priority,
    label: meta?.label?.trim() || meta?.phone?.trim() || defaultLabel,
    ...(meta?.phone ? { phone: meta.phone } : {}),
    ...(meta?.detail ? { detail: meta.detail } : {}),
  };
}

function estimateSendQueue(
  accountId: number,
  nowMs: number,
  q: ReturnType<typeof getAccountQueue> | undefined,
  cfg: SendQueueConfigSummary,
  backlog?: { followUpDueTotal?: number; crmDueTotal?: number; followUpEnabled?: boolean; crmEnabled?: boolean }
): SendQueueEstimateSummary {
  const highCount = q?.highQueue.length ?? 0;
  const liveNormalCount = q?.normalQueue.length ?? 0;
  const liveCrmCount = q?.crmQueue.length ?? 0;
  const normalCount = backlog?.followUpEnabled
    ? Math.max(liveNormalCount, backlog.followUpDueTotal ?? 0)
    : liveNormalCount;
  const crmCount = backlog?.crmEnabled
    ? Math.max(liveCrmCount, backlog.crmDueTotal ?? 0)
    : liveCrmCount;
  const hasActive = Boolean(q?.activeItem);
  const totalItems = highCount + normalCount + crmCount + (hasActive ? 1 : 0);
  if (totalItems === 0) {
    return {
      totalItems: 0,
      durationMinSec: 0,
      durationMaxSec: 0,
      finishMinAt: null,
      finishMaxAt: null,
    };
  }

  // Build ordered priority list mirroring drainQueue()
  const priorities: QueuePriority[] = [];
  for (let i = 0; i < highCount; i++) priorities.push("high");
  let remFu = normalCount;
  let remCrm = crmCount;
  let nextBg: "normal" | "crm" = q?.lastBackgroundPriority === "normal" ? "crm" : "normal";
  while (remFu > 0 || remCrm > 0) {
    if (nextBg === "normal" && remFu > 0) {
      priorities.push("normal");
      remFu--;
      nextBg = "crm";
    } else if (nextBg === "crm" && remCrm > 0) {
      priorities.push("crm");
      remCrm--;
      nextBg = "normal";
    } else if (remFu > 0) {
      priorities.push("normal");
      remFu--;
    } else {
      priorities.push("crm");
      remCrm--;
    }
  }

  let tMin = nowMs;
  let tMax = nowMs;
  let lastCompMin = q?.lastCompletedAtMs ?? 0;
  let lastCompMax = q?.lastCompletedAtMs ?? 0;
  let lastFuMin = q?.lastFollowUpCompletedAtMs ?? 0;
  let lastFuMax = q?.lastFollowUpCompletedAtMs ?? 0;
  let lastCrmMin = q?.lastCrmCompletedAtMs ?? 0;
  let lastCrmMax = q?.lastCrmCompletedAtMs ?? 0;
  let lastBgMin = q?.lastBackgroundCompletedAtMs ?? 0;
  let lastBgMax = q?.lastBackgroundCompletedAtMs ?? 0;
  let sentInBatch = q?.backgroundSentInBatch ?? 0;
  let waveUntilMin = q?.batchPauseUntilMs ?? 0;
  let waveUntilMax = q?.batchPauseUntilMs ?? 0;

  // Account for any item currently executing right now
  if (q?.activeItem) {
    const elapsed = Math.max(0, nowMs - q.activeItem.startedAtMs);
    const remExecMin = Math.max(500, 1500 - elapsed);
    const remExecMax = Math.max(1000, 3000 - elapsed);
    tMin += remExecMin;
    tMax += remExecMax;
    lastCompMin = tMin;
    lastCompMax = tMax;
    if (q.activeItem.priority === "normal" || q.activeItem.priority === "crm") {
      lastBgMin = tMin;
      lastBgMax = tMax;
      if (q.activeItem.priority === "normal") {
        lastFuMin = tMin;
        lastFuMax = tMax;
      } else {
        lastCrmMin = tMin;
        lastCrmMax = tMax;
      }
      if (cfg.cooldownEnabled && cfg.waveEnabled) {
        sentInBatch += 1;
        if (sentInBatch >= cfg.batchSize) {
          sentInBatch = 0;
          const pauseMs = Math.round(cfg.pauseMinutes * 60_000);
          waveUntilMin = tMin + pauseMs;
          waveUntilMax = tMax + pauseMs;
        }
      }
    }
  }

  for (const priority of priorities) {
    let waitMin = 0;
    let waitMax = 0;
    if (cfg.cooldownEnabled) {
      if (priority === "high") {
        const needMin = Math.max(0, lastCompMin + cfg.baseCooldownSec * 1000 - tMin);
        const needMax = Math.max(0, lastCompMax + cfg.baseCooldownSec * 1000 - tMax);
        waitMin = needMin > 0 ? needMin + 150 : 0;
        waitMax = needMax > 0 ? needMax + 650 : 0;
      } else {
        const crossSec = Math.max(
          cfg.baseCooldownSec,
          Math.min(cfg.followUpCooldownSec, cfg.crmCooldownSec)
        );
        const extraSec = priority === "normal" ? cfg.followUpCooldownSec : cfg.crmCooldownSec;
        const needMin = Math.max(
          Math.max(0, lastCompMin + cfg.baseCooldownSec * 1000 - tMin),
          Math.max(0, (priority === "normal" ? lastFuMin : lastCrmMin) + extraSec * 1000 - tMin),
          Math.max(0, lastBgMin + crossSec * 1000 - tMin),
          cfg.waveEnabled && waveUntilMin > tMin ? waveUntilMin - tMin : 0
        );
        const needMax = Math.max(
          Math.max(0, lastCompMax + cfg.baseCooldownSec * 1000 - tMax),
          Math.max(0, (priority === "normal" ? lastFuMax : lastCrmMax) + extraSec * 1000 - tMax),
          Math.max(0, lastBgMax + crossSec * 1000 - tMax),
          cfg.waveEnabled && waveUntilMax > tMax ? waveUntilMax - tMax : 0
        );
        waitMin = needMin > 0 ? needMin + 300 : 0;
        waitMax = needMax > 0 ? needMax + 1500 : 0;
      }
    }

    const execMin = priority === "high" ? 1500 : 1200;
    const execMax = priority === "high" ? 3000 : 2500;
    tMin += waitMin + execMin;
    tMax += waitMax + execMax;
    lastCompMin = tMin;
    lastCompMax = tMax;

    if (priority === "normal" || priority === "crm") {
      lastBgMin = tMin;
      lastBgMax = tMax;
      if (priority === "normal") {
        lastFuMin = tMin;
        lastFuMax = tMax;
      } else {
        lastCrmMin = tMin;
        lastCrmMax = tMax;
      }
      if (cfg.cooldownEnabled && cfg.waveEnabled) {
        sentInBatch += 1;
        if (sentInBatch >= cfg.batchSize) {
          sentInBatch = 0;
          const pauseMs = Math.round(cfg.pauseMinutes * 60_000);
          waveUntilMin = tMin + pauseMs;
          waveUntilMax = tMax + pauseMs;
        }
      }
    }
  }

  return {
    totalItems,
    durationMinSec: Math.max(1, Math.round((tMin - nowMs) / 1000)),
    durationMaxSec: Math.max(1, Math.round((tMax - nowMs) / 1000)),
    finishMinAt: new Date(tMin).toISOString(),
    finishMaxAt: new Date(Math.max(tMin, tMax)).toISOString(),
  };
}

export function getAccountQueueSnapshot(
  accountId = 1,
  backlog?: { followUpDueTotal?: number; crmDueTotal?: number }
): AccountSendQueueSnapshot {
  const q = accountQueues.get(accountId);
  const nowMs = Date.now();
  const cooldownEnabled = settingsRepo.get("send_cooldown_enabled", accountId) !== "false";
  const waveEnabled = settingsRepo.get("background_batch_pause_enabled", accountId) !== "false";
  const batchSize = getEffectiveBackgroundBatchSize(accountId);
  const rawPauseMin = Number(settingsRepo.get("background_batch_pause_minutes", accountId) ?? 4);
  const pauseMinutes = Number.isFinite(rawPauseMin)
    ? Math.min(30, Math.max(0.001, rawPauseMin))
    : 4;
  const baseCooldownSec = Math.min(
    60,
    Math.max(0, Number(settingsRepo.get("send_cooldown_seconds", accountId) ?? 3) || 0)
  );
  const followUpCooldownSec = Math.min(
    120,
    Math.max(0, Number(settingsRepo.get("followup_cooldown_seconds", accountId) ?? 8) || 0)
  );
  const crmCooldownSec = Math.min(
    120,
    Math.max(5, Number(settingsRepo.get("auto_crm_cooldown_seconds", accountId) ?? 12) || 12)
  );
  const config: SendQueueConfigSummary = {
    cooldownEnabled,
    baseCooldownSec,
    followUpCooldownSec,
    crmCooldownSec,
    waveEnabled,
    batchSize,
    pauseMinutes,
  };

  const pauseRemainingMs =
    cooldownEnabled && waveEnabled && q && q.batchPauseUntilMs > nowMs
      ? q.batchPauseUntilMs - nowMs
      : 0;
  const waitingRemainingMs =
    q && q.waitingUntilMs > nowMs ? q.waitingUntilMs - nowMs : 0;
  const effectiveReason: AccountSendQueueSnapshot["waitingReason"] = !q?.isDraining
    ? pauseRemainingMs > 0
      ? "wave_pause"
      : "idle"
    : q.waitingReason;

  const aiReplyCount = q?.highQueue.length ?? 0;
  const followUpCount = q?.normalQueue.length ?? 0;
  const crmCount = q?.crmQueue.length ?? 0;

  const upcomingLimit = Math.max(15, batchSize);
  const upcoming: QueueMonitorItemSnapshot[] = [];
  if (q) {
    for (const item of q.highQueue) {
      if (upcoming.length >= upcomingLimit) break;
      upcoming.push(toMonitorItem(item.priority, item.meta));
    }
    const maxLen = Math.max(q.normalQueue.length, q.crmQueue.length);
    for (let i = 0; i < maxLen && upcoming.length < upcomingLimit; i++) {
      const firstBg = q.lastBackgroundPriority === "normal" ? q.crmQueue[i] : q.normalQueue[i];
      const secondBg = q.lastBackgroundPriority === "normal" ? q.normalQueue[i] : q.crmQueue[i];
      if (firstBg && upcoming.length < upcomingLimit) {
        upcoming.push(toMonitorItem(firstBg.priority, firstBg.meta));
      }
      if (secondBg && upcoming.length < upcomingLimit) {
        upcoming.push(toMonitorItem(secondBg.priority, secondBg.meta));
      }
    }
  }

  const followUpEnabled = settingsRepo.get("auto_followup_enabled", accountId) === "true";
  const crmEnabled = settingsRepo.get("auto_crm_enabled", accountId) === "true";

  return {
    accountId,
    nowMs,
    isDraining: Boolean(q?.isDraining),
    waitingReason: effectiveReason,
    waitingRemainingMs,
    counts: {
      aiReply: aiReplyCount,
      followUp: followUpCount,
      crm: crmCount,
      totalPending: aiReplyCount + followUpCount + crmCount,
    },
    wave: {
      cooldownEnabled,
      enabled: waveEnabled,
      sentInBatch: q?.backgroundSentInBatch ?? 0,
      batchSize,
      pauseMinutes,
      pauseRemainingMs,
    },
    switches: {
      botEnabled: settingsRepo.get("bot_enabled", accountId) !== "false",
      crmAiEnabled: settingsRepo.get("crm_ai_enabled", accountId) !== "false",
      followUpEnabled,
      crmEnabled,
    },
    estimate: {
      sendQueue: estimateSendQueue(accountId, nowMs, q, config, {
        followUpDueTotal: backlog?.followUpDueTotal,
        crmDueTotal: backlog?.crmDueTotal,
        followUpEnabled,
        crmEnabled,
      }),
      config,
    },
    active: q?.activeItem
      ? {
          ...toMonitorItem(q.activeItem.priority, q.activeItem.meta),
          elapsedMs: Math.max(0, nowMs - q.activeItem.startedAtMs),
        }
      : null,
    upcoming,
  };
}

export function resetAccountBatchPause(accountId = 1): void {
  const q = accountQueues.get(accountId);
  if (!q) return;
  q.backgroundSentInBatch = 0;
  q.batchPauseUntilMs = 0;
  q.waitingUntilMs = 0;
  q.wakeHighPriorityWaiter?.();
}

export function clearAccountQueue(accountId: number): void {
  const q = accountQueues.get(accountId);
  if (!q) return;
  for (const item of [...q.highQueue, ...q.normalQueue, ...q.crmQueue]) {
    item.resolve();
  }
  q.highQueue.length = 0;
  q.normalQueue.length = 0;
  q.crmQueue.length = 0;
  q.wakeHighPriorityWaiter?.();
  accountQueues.delete(accountId);
}
