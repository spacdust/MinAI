import { settingsRepo } from "../database/repositories.js";
import { logger } from "../utils/logger.js";

export interface DebouncedPayload {
  accountId: number;
  jid: string;
  leadId: number;
  combinedText: string;
  messageCount: number;
}

interface BufferEntry {
  accountId: number;
  jid: string;
  leadId: number;
  texts: string[];
  timer: ReturnType<typeof setTimeout>;
}

export class MessageDebouncer {
  private buffers = new Map<string, BufferEntry>();
  private onFlush: (payload: DebouncedPayload) => Promise<void> | void;

  constructor(onFlush: (payload: DebouncedPayload) => Promise<void> | void) {
    this.onFlush = onFlush;
  }

  hasPending(jid: string, accountId = 1): boolean {
    return this.buffers.has(`${accountId}:${jid}`);
  }

  hasAnyPending(): boolean {
    return this.buffers.size > 0;
  }

  enqueue(jid: string, leadId: number, text: string, accountId = 1): void {
    const key = `${accountId}:${jid}`;
    const existing = this.buffers.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      existing.texts.push(text);
    } else {
      this.buffers.set(key, {
        accountId,
        jid,
        leadId,
        texts: [text],
        timer: setTimeout(() => {}, 0),
      });
    }

    const entry = this.buffers.get(key)!;
    const rawMs = Number(settingsRepo.get("debounce_ms", accountId) ?? 2800);
    const delayMs = Number.isFinite(rawMs) && rawMs >= 0 ? rawMs : 2800;

    entry.timer = setTimeout(() => {
      this.buffers.delete(key);
      const combinedText = entry.texts.join("\n");
      void Promise.resolve(
        this.onFlush({
          accountId: entry.accountId,
          jid: entry.jid,
          leadId: entry.leadId,
          combinedText,
          messageCount: entry.texts.length,
        })
      ).catch((err) => {
        logger.error(
          { err, accountId: entry.accountId, leadId: entry.leadId },
          "Debounced message flush failed"
        );
      });
    }, delayMs);
  }

  clear(jid: string, accountId = 1): void {
    const key = `${accountId}:${jid}`;
    const existing = this.buffers.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      this.buffers.delete(key);
    }
  }
}
