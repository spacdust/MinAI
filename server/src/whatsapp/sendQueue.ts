import { settingsRepo } from "../database/repositories.js";
import { logger } from "../utils/logger.js";

type QueuePriority = "high" | "normal" | "crm";

interface QueueItem {
  priority: QueuePriority;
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
    };
    accountQueues.set(accountId, q);
  }
  return q;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

  let extraWait = 0;
  if (priority === "normal") {
    const fuSec = Math.min(
      120,
      Math.max(0, Number(settingsRepo.get("followup_cooldown_seconds", accountId) ?? 8) || 0)
    );
    extraWait = Math.max(0, q.lastFollowUpCompletedAtMs + fuSec * 1000 - now);
  } else if (priority === "crm") {
    const crmSec = Math.min(
      120,
      Math.max(5, Number(settingsRepo.get("auto_crm_cooldown_seconds", accountId) ?? 12) || 12)
    );
    extraWait = Math.max(0, q.lastCrmCompletedAtMs + crmSec * 1000 - now);
  }

  const needed = Math.max(baseWait, extraWait);
  if (needed <= 0) return 0;

  // Small natural jitter (150-650ms) to avoid robotic intervals
  const jitter = 150 + Math.floor(Math.random() * 500);
  return needed + jitter;
}

async function drainQueue(accountId: number): Promise<void> {
  const q = getAccountQueue(accountId);
  if (q.isDraining) return;
  q.isDraining = true;

  try {
    while (q.highQueue.length > 0 || q.normalQueue.length > 0 || q.crmQueue.length > 0) {
      let next: QueueItem | undefined;
      if (q.highQueue.length > 0) {
        next = q.highQueue.shift();
      } else if (q.normalQueue.length > 0 && q.crmQueue.length > 0) {
        // Alternate fairly between Follow-Up (normal) and CRM so neither starves the other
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

      const waitMs = getCooldownMs(accountId, next.priority);
      if (waitMs > 0) {
        logger.debug(
          {
            accountId,
            priority: next.priority,
            waitMs,
            highPending: q.highQueue.length,
            normalPending: q.normalQueue.length,
            crmPending: q.crmQueue.length,
          },
          "Send cooldown active — waiting before next AI/WA action"
        );
        await sleep(waitMs);
      }

      try {
        await next.task();
        const finishedAt = Date.now();
        q.lastCompletedAtMs = finishedAt;
        if (next.priority === "normal") {
          q.lastFollowUpCompletedAtMs = finishedAt;
        } else if (next.priority === "crm") {
          q.lastCrmCompletedAtMs = finishedAt;
        }
        next.resolve();
      } catch (err) {
        next.reject(err);
      }
    }
  } finally {
    q.isDraining = false;
  }
}

export function enqueueAutoReply(task: () => Promise<void>, accountId = 1): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    getAccountQueue(accountId).highQueue.push({ priority: "high", task, resolve, reject });
    void drainQueue(accountId);
  });
}

export function enqueueFollowUp(task: () => Promise<void>, accountId = 1): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    getAccountQueue(accountId).normalQueue.push({ priority: "normal", task, resolve, reject });
    void drainQueue(accountId);
  });
}

export function enqueueCrm(task: () => Promise<void>, accountId = 1): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    getAccountQueue(accountId).crmQueue.push({ priority: "crm", task, resolve, reject });
    void drainQueue(accountId);
  });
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
  accountQueues.delete(accountId);
}
