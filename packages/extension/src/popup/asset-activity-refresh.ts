/** Coalesce refresh completions while one activity read is in flight.
 *  Stopped or replaced owners can neither commit nor start queued work. */
export function createActivityRefresh<T>(deps: {
  current(): boolean;
  load(): Promise<T>;
  commit(value: T): void;
  failed(error: unknown): void;
  busy(value: boolean): void;
}): { request(): void; stop(): void } {
  let stopped = false;
  let running = false;
  let queued = false;
  const current = () => !stopped && deps.current();
  async function drain(): Promise<void> {
    running = true;
    try {
      while (queued && current()) {
        queued = false;
        deps.busy(true);
        try {
          const value = await deps.load();
          if (current()) deps.commit(value);
        } catch (error) {
          if (current()) deps.failed(error);
        }
      }
    } finally {
      running = false;
      if (current()) deps.busy(false);
    }
  }
  return {
    request() {
      if (!current()) return;
      queued = true;
      if (!running) void drain();
    },
    stop() { stopped = true; queued = false; },
  };
}
