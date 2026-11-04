/** One visible, scoped read at a time. No retries or backgrounded timers. */
export function startVisibleRefresh<T>(options: {
  current: () => boolean;
  canRead: () => boolean;
  read: () => Promise<T>;
  value: (value: T) => void;
  failure: (error: unknown) => void;
  loading: (loading: boolean) => void;
  document: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  window: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  intervalMs?: number;
  focusGapMs?: number;
}): { refresh: () => Promise<void>; stop: () => void } {
  const interval = options.intervalMs ?? 30_000;
  const focusGap = options.focusGapMs ?? 5_000;
  let stopped = false;
  let pending: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastStarted = -Infinity;
  const current = () => !stopped && options.current();
  const clear = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };
  const visible = () => options.document.visibilityState === 'visible';
  const schedule = () => {
    clear();
    if (current() && visible() && options.canRead()) timer = setTimeout(() => { void refresh(); }, interval);
  };
  const refresh = (): Promise<void> => {
    if (pending) return pending;
    clear();
    if (!current() || !visible() || !options.canRead()) return Promise.resolve();
    lastStarted = Date.now();
    options.loading(true);
    // Assign pending before calling read, even if it throws synchronously.
    pending = Promise.resolve().then(() => {
      if (!current() || !visible() || !options.canRead()) return;
      return options.read().then((value) => { if (current()) options.value(value); });
    }).catch((error: unknown) => { if (current()) options.failure(error); }).finally(() => {
      pending = undefined;
      if (current()) options.loading(false);
      schedule();
    });
    return pending;
  };
  const resume = () => {
    clear();
    if (!current() || !visible()) return;
    if (Date.now() - lastStarted >= focusGap) void refresh();
    else schedule();
  };
  options.document.addEventListener('visibilitychange', resume);
  options.window.addEventListener('focus', resume);
  void refresh();
  return {
    refresh,
    stop: () => {
      stopped = true;
      clear();
      options.document.removeEventListener('visibilitychange', resume);
      options.window.removeEventListener('focus', resume);
    },
  };
}
