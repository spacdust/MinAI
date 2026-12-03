import { settingsRepo } from "../database/repositories.js";

export interface DebouncedPayload {
  jid: string;
  leadId: number;
  combinedText: string;
  messageCount: number;
}

interface BufferEntry {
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

  enqueue(jid: string, leadId: number, text: string): void {
    const existing = this.buffers.get(jid);
    if (existing) {
      clearTimeout(existing.timer);
      existing.texts.push(text);
    } else {
      this.buffers.set(jid, {
        leadId,
        texts: [text],
        timer: setTimeout(() => {}, 0),
      });
    }

    const entry = this.buffers.get(jid)!;
    const rawMs = Number(settingsRepo.get("debounce_ms") ?? 2800);
    const delayMs = Number.isFinite(rawMs) && rawMs >= 0 ? rawMs : 2800;

    entry.timer = setTimeout(() => {
      this.buffers.delete(jid);
      const combinedText = entry.texts.join("\n");
      void this.onFlush({
        jid,
        leadId: entry.leadId,
        combinedText,
        messageCount: entry.texts.length,
      });
    }, delayMs);
  }

  clear(jid: string): void {
    const existing = this.buffers.get(jid);
    if (existing) {
      clearTimeout(existing.timer);
      this.buffers.delete(jid);
    }
  }
}
