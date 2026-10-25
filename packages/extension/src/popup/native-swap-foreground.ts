/** Revocation of foreground work is separate from the original wallet lifetime. */
export interface NativeSwapForegroundScope {
  readonly signal: AbortSignal;
  assertCurrent(): void;
}
export class NativeSwapForegroundRefusal extends Error {
  constructor() { super('Native swap foreground work was suspended or changed.'); }
}
/** The Session supplies its actual owner and foreground checks, never a route authority flag. */
export class NativeSwapForeground {
  readonly #assertOwner: () => void;
  readonly #assertForeground: () => void;
  #epoch = new AbortController();
  #suspended = false;
  #closed = false;
  #suspending = false;
  #revision = 0;
  readonly #listeners = new Set<() => void>();
  constructor(assertOwner: () => void, assertForeground: () => void) {
    this.#assertOwner = assertOwner; this.#assertForeground = assertForeground;
  }
  assertCurrent(): void {
    if (this.#closed || this.#suspended || this.#epoch.signal.aborted) throw new NativeSwapForegroundRefusal();
    this.#assertOwner(); this.#assertForeground();
    if (this.#closed || this.#suspended || this.#epoch.signal.aborted) throw new NativeSwapForegroundRefusal();
  }
  capture(): NativeSwapForegroundScope {
    this.assertCurrent();
    const epoch = this.#epoch;
    return Object.freeze({ signal: epoch.signal, assertCurrent: () => {
      if (epoch !== this.#epoch || epoch.signal.aborted) throw new NativeSwapForegroundRefusal();
      this.assertCurrent();
      if (epoch !== this.#epoch || epoch.signal.aborted) throw new NativeSwapForegroundRefusal();
    } });
  }
  subscribeSuspension(listener: () => void): () => void {
    if (this.#closed) throw new NativeSwapForegroundRefusal();
    this.#listeners.add(listener);
    if (this.#suspended) listener();
    return () => { this.#listeners.delete(listener); };
  }
  /** Abort first so reentrant callbacks cannot obtain work from the old epoch. */
  suspend(): void {
    this.#suspended = true;
    if (this.#revision === Number.MAX_SAFE_INTEGER) this.#closed = true;
    else this.#revision++;
    if (this.#suspending) return;
    this.#suspending = true;
    try {
      this.#epoch.abort();
      for (const listener of [...this.#listeners]) listener();
    } finally { this.#suspending = false; }
  }
  /** Call only after physical I/O retirement. A new epoch never restores an old scope. */
  resume(): void {
    if (this.#closed || this.#suspending) throw new NativeSwapForegroundRefusal();
    const revision = this.#revision;
    this.#assertOwner(); this.#assertForeground();
    if (this.#closed || this.#suspending || revision !== this.#revision) throw new NativeSwapForegroundRefusal();
    if (!this.#suspended) { this.assertCurrent(); return; }
    this.#epoch = new AbortController(); this.#suspended = false;
    this.assertCurrent();
  }
  close(): void { this.#closed = true; try { this.suspend(); } finally { this.#listeners.clear(); } }
}
