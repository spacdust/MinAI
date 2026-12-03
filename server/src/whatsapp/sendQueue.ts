import { settingsRepo } from "../database/repositories.js";
import { logger } from "../utils/logger.js";

type QueuePriority = "high" | "normal" | "crm";

interface QueueItem {
  priority: QueuePriority;
  task: () => Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

const highQueue: QueueItem[] = [];
const normalQueue: QueueItem[] = [];
const crmQueue: QueueItem[] = [];

let isDraining = false;
let lastCompletedAtMs = 0;
let lastFollowUpCompletedAtMs = 0;
let lastCrmCompletedAtMs = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getCooldownMs(priority: QueuePriority): number {
  if (settingsRepo.get("send_cooldown_enabled") === "false") {
    return 0;
  }

  const now = Date.now();
  const baseSec = Math.min(60, Math.max(0, Number(settingsRepo.get("send_cooldown_seconds") ?? 3) || 0));
  const baseWait = Math.max(0, lastCompletedAtMs + baseSec * 1000 - now);

  let extraWait = 0;
  if (priority === "normal") {
    const fuSec = Math.min(
      120,
      Math.max(0, Number(settingsRepo.get("followup_cooldown_seconds") ?? 8) || 0)
    );
    extraWait = Math.max(0, lastFollowUpCompletedAtMs + fuSec * 1000 - now);
  } else if (priority === "crm") {
    const crmSec = Math.min(
      120,
      Math.max(5, Number(settingsRepo.get("auto_crm_cooldown_seconds") ?? 12) || 12)
    );
    extraWait = Math.max(0, lastCrmCompletedAtMs + crmSec * 1000 - now);
  }

  const needed = Math.max(baseWait, extraWait);
  if (needed <= 0) return 0;

  // Small natural jitter (150-650ms) to avoid robotic intervals
  const jitter = 150 + Math.floor(Math.random() * 500);
  return needed + jitter;
}

async function drainQueue(): Promise<void> {
  if (isDraining) return;
  isDraining = true;

  try {
    while (highQueue.length > 0 || normalQueue.length > 0 || crmQueue.length > 0) {
      const next = highQueue.shift() ?? normalQueue.shift() ?? crmQueue.shift();
      if (!next) break;

      const waitMs = getCooldownMs(next.priority);
      if (waitMs > 0) {
        logger.debug(
          {
            priority: next.priority,
            waitMs,
            highPending: highQueue.length,
            normalPending: normalQueue.length,
            crmPending: crmQueue.length,
          },
          "Send cooldown active — waiting before next AI/WA action"
        );
        await sleep(waitMs);
      }

      try {
        await next.task();
        const finishedAt = Date.now();
        lastCompletedAtMs = finishedAt;
        if (next.priority === "normal") {
          lastFollowUpCompletedAtMs = finishedAt;
        } else if (next.priority === "crm") {
          lastCrmCompletedAtMs = finishedAt;
        }
        next.resolve();
      } catch (err) {
        next.reject(err);
      }
    }
  } finally {
    isDraining = false;
  }
}

export function enqueueAutoReply(task: () => Promise<void>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    highQueue.push({ priority: "high", task, resolve, reject });
    void drainQueue();
  });
}

export function enqueueFollowUp(task: () => Promise<void>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    normalQueue.push({ priority: "normal", task, resolve, reject });
    void drainQueue();
  });
}

export function enqueueCrm(task: () => Promise<void>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    crmQueue.push({ priority: "crm", task, resolve, reject });
    void drainQueue();
  });
}
