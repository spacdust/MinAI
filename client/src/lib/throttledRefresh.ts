/**
 * Coalesces bursts of background Socket.IO events into throttled refreshes
 * with a minimum cooldown and in-flight request deduplication.
 */
export function createThrottledRefresh(
  runFn: () => Promise<void> | void,
  options: { debounceMs?: number; minIntervalMs?: number } = {}
) {
  const debounceMs = options.debounceMs ?? 900;
  const minIntervalMs = options.minIntervalMs ?? 4_500;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let lastStartedAt = 0;
  let pendingAfterFlight = false;
  let disposed = false;

  const scheduleFromCooldown = () => {
    if (disposed || timer) return;
    const elapsed = Date.now() - lastStartedAt;
    const delay = Math.max(debounceMs, minIntervalMs - elapsed);
    timer = setTimeout(() => {
      timer = null;
      void execute(false);
    }, delay);
  };

  const execute = async (force: boolean): Promise<void> => {
    if (disposed) return;
    if (inFlight) {
      pendingAfterFlight = true;
      await inFlight;
      if (force && !disposed) {
        pendingAfterFlight = false;
        return execute(true);
      }
      return;
    }

    if (!force && lastStartedAt > 0 && Date.now() - lastStartedAt < minIntervalMs) {
      scheduleFromCooldown();
      return;
    }

    lastStartedAt = Date.now();
    const p = Promise.resolve(runFn()).finally(() => {
      if (inFlight === p) {
        inFlight = null;
      }
      if (pendingAfterFlight && !disposed) {
        pendingAfterFlight = false;
        scheduleFromCooldown();
      }
    });
    inFlight = p;
    await p;
  };

  return {
    trigger(): void {
      if (disposed) return;
      if (timer) clearTimeout(timer);
      const elapsed = lastStartedAt > 0 ? Date.now() - lastStartedAt : minIntervalMs;
      const delay = Math.max(debounceMs, minIntervalMs - elapsed);
      timer = setTimeout(() => {
        timer = null;
        void execute(false);
      }, delay);
    },
    runImmediate(): Promise<void> {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pendingAfterFlight = false;
      return execute(true);
    },
    cancel(): void {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pendingAfterFlight = false;
    },
    dispose(): void {
      disposed = true;
      this.cancel();
    },
  };
}
