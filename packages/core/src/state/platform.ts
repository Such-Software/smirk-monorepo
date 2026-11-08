/**
 * Platform-storage abstraction.
 *
 * Different runtimes have different "ephemeral state" stores with
 * different lifetime semantics. The session-state store sits on top
 * of this interface: pick the right backend at boot, the rest of
 * `@smirk/core/state/` doesn't care which platform it's on.
 *
 * | Platform               | Backend                          | Lifetime                          |
 * |------------------------|----------------------------------|-----------------------------------|
 * | Browser ext (popup)    | `chrome.storage.session`         | Survives popup close, dies on browser close |
 * | Browser ext (prefs)    | `chrome.storage.local`           | Survives browser close            |
 * | Capacitor (mobile)     | `@capacitor/preferences`         | Survives app close (until uninstall) |
 * | Tauri / web / tests    | `localStorage` / in-memory       | Survives unless explicitly cleared |
 *
 * The semantic difference between "session" (extension) and "preferences"
 * (mobile/desktop) is real: on iOS/Android, killing an app and
 * relaunching is the closest analog to "browser close," and platform
 * convention is that ephemeral UI state survives that gracefully.
 * Document the difference at the call site if it matters.
 */

/** Presence is distinct from a stored null or malformed value. */
export type StoragePresence = { readonly present: false } | { readonly present: true; readonly value: unknown };

/**
 * Common storage operations, without a cross-context freshness guarantee.
 * The LTC ledger admits the fixed ChromeLocalStorage application host only.
 * Its extension/Tauri API must serve shared reads and complete persistent writes;
 * replacing that trusted same-realm host is outside the adapter boundary.
 */
export interface PlatformStorage {
  /** Optional because older/custom adapters cannot prove own-property presence. */
  readPresence?(key: string): Promise<StoragePresence>;
  /** Read a typed value; returns `null` if the key doesn't exist. */
  get<T>(key: string): Promise<T | null>;

  /** Write a typed value. JSON-serializable types only. */
  set<T>(key: string, value: T): Promise<void>;

  /** Delete a key. No-op if it doesn't exist. */
  remove(key: string): Promise<void>;

  /**
   * Subscribe to cross-context changes. Fires when *another* document
   * (popup → pop-out, or two extension contexts) writes to the same
   * storage. Returns an unsubscribe function.
   *
   * Backends without cross-context change notification (in-memory,
   * naive localStorage) implement a no-op subscribe: the local
   * context will see its own writes via direct mutation, just not
   * remote-context writes.
   */
  subscribe(listener: (key: string) => void): () => void;
}

// ============================================================================
// In-memory backend: for tests + as a fallback
// ============================================================================

/**
 * In-memory storage. Survives nothing: useful for tests, fallback
 * when no other backend is available. The LTC ledger permits only coherent
 * never-enrolled legacy use; this adapter cannot enroll or retain ledger authority.
 */
export class InMemoryStorage implements PlatformStorage {
  private readonly map = new Map<string, unknown>();
  private readonly listeners = new Set<(key: string) => void>();

  async readPresence(key: string): Promise<StoragePresence> {
    return this.map.has(key) ? { present: true, value: this.map.get(key) } : { present: false };
  }

  async get<T>(key: string): Promise<T | null> {
    return (this.map.get(key) as T | undefined) ?? null;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.map.set(key, value);
    for (const l of this.listeners) l(key);
  }

  async remove(key: string): Promise<void> {
    this.map.delete(key);
    for (const l of this.listeners) l(key);
  }

  subscribe(listener: (key: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

// ============================================================================
// Chrome extension backends
// ============================================================================

/**
 * Type-narrow shim for the bits of `chrome.storage.*` we use, so this
 * module compiles in non-extension TS contexts without pulling
 * `@types/chrome` into `@smirk/core`'s dependencies.
 */
interface ChromeStorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

interface ChromeStorageOnChanged {
  addListener(
    cb: (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string,
    ) => void,
  ): void;
  removeListener(
    cb: (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string,
    ) => void,
  ): void;
}

interface ChromeStorageGlobal {
  storage?: {
    session?: ChromeStorageArea;
    local?: ChromeStorageArea;
    onChanged?: ChromeStorageOnChanged;
  };
}

/**
 * Backend backed by `chrome.storage.session`: survives popup close,
 * dies on browser close. Right tier for ephemeral UI state (current
 * route, mid-wizard form values, scroll position).
 */
export class ChromeSessionStorage implements PlatformStorage {
  private readonly area: ChromeStorageArea;
  private readonly onChanged: ChromeStorageOnChanged;
  private readonly areaName = 'session';

  constructor(chromeApi: ChromeStorageGlobal = (globalThis as { chrome?: ChromeStorageGlobal }).chrome ?? {}) {
    if (!chromeApi.storage?.session || !chromeApi.storage.onChanged) {
      throw new Error(
        'ChromeSessionStorage: chrome.storage.session is unavailable. ' +
          'Are you running in a browser-extension context with the "storage" permission?',
      );
    }
    this.area = chromeApi.storage.session;
    this.onChanged = chromeApi.storage.onChanged;
  }

  async readPresence(key: string): Promise<StoragePresence> {
    const result = await this.area.get(key);
    if (!result || typeof result !== 'object' || Array.isArray(result)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(result))) {
      throw new Error('Chrome storage returned an invalid presence result.');
    }
    return Object.prototype.hasOwnProperty.call(result, key)
      ? { present: true, value: result[key] } : { present: false };
  }

  async get<T>(key: string): Promise<T | null> {
    const result = await this.area.get(key);
    return (result[key] as T | undefined) ?? null;
  }

  async set<T>(key: string, value: T): Promise<void> {
    await this.area.set({ [key]: value });
  }

  async remove(key: string): Promise<void> {
    await this.area.remove(key);
  }

  subscribe(listener: (key: string) => void): () => void {
    const handler = (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName !== this.areaName) return;
      for (const key of Object.keys(changes)) {
        listener(key);
      }
    };
    this.onChanged.addListener(handler);
    return () => {
      this.onChanged.removeListener(handler);
    };
  }
}

type CapturedMethods=readonly Readonly<{name:string;value:unknown}>[];
const capturedMethods=(target:object,names:readonly string[]):CapturedMethods=>names.map(name=>Object.freeze({name,value:Object.getOwnPropertyDescriptor(target,name)?.value}));
const methodsMatch=(target:object,methods:CapturedMethods):boolean=>methods.every(({name,value})=>typeof value==='function'&&Object.getOwnPropertyDescriptor(target,name)?.value===value);
const localStorageMethods=['assertEmpty','readPresence','get','set','remove','subscribe'] as const;
const capturedLocalStorage = new WeakMap<object, {area:ChromeStorageArea;events:ChromeStorageOnChanged;areaMethods:CapturedMethods;eventMethods:CapturedMethods;methods:CapturedMethods}>();
/** Live adapter identity only: no storage values, setters, or spending authority escape. */
export function capturedChromeLocalStorageMatches(storage:PlatformStorage,area:object,events:object):boolean {
  const captured=capturedLocalStorage.get(storage);if(!captured)return false;
  try{
    return Object.getPrototypeOf(storage)===ChromeLocalStorage.prototype&&captured.area===area&&captured.events===events
      &&Object.getOwnPropertyDescriptor(storage,'area')?.value===captured.area&&Object.getOwnPropertyDescriptor(storage,'onChanged')?.value===captured.events
      &&Object.getOwnPropertyDescriptor(storage,'areaName')?.value==='local'&&!localStorageMethods.some(name=>Object.hasOwn(storage,name))
      &&methodsMatch(ChromeLocalStorage.prototype,captured.methods)&&methodsMatch(captured.area,captured.areaMethods)&&methodsMatch(captured.events,captured.eventMethods);
  }catch{return false;}
}

/**
 * Backend backed by `chrome.storage.local`: survives browser close.
 * Right tier for user preferences (denomination, theme, spam mode,
 * RPC-server overrides). Don't use for sensitive state (seed lives
 * elsewhere, encrypted).
 */
export class ChromeLocalStorage implements PlatformStorage {
  private readonly area: ChromeStorageArea;
  private readonly onChanged: ChromeStorageOnChanged;
  private readonly areaName = 'local';

  constructor(chromeApi: ChromeStorageGlobal = (globalThis as { chrome?: ChromeStorageGlobal }).chrome ?? {}) {
    if (!chromeApi.storage?.local || !chromeApi.storage.onChanged) {
      throw new Error(
        'ChromeLocalStorage: chrome.storage.local is unavailable. ' +
          'Are you running in a browser-extension context with the "storage" permission?',
      );
    }
    this.area = chromeApi.storage.local;
    this.onChanged = chromeApi.storage.onChanged;
    capturedLocalStorage.set(this,{area:this.area,events:this.onChanged,
      areaMethods:capturedMethods(this.area,['get','set','remove']),eventMethods:capturedMethods(this.onChanged,['addListener','removeListener']),
      methods:originalLocalStorageMethods});
    // These fields were already readonly in TypeScript; retain that contract in emitted JavaScript.
    for(const name of ['area','onChanged','areaName'])Object.defineProperty(this,name,{writable:false,configurable:false});
  }

  /** Fixed empty-target proof over this captured area. No keys or values escape. */
  async assertEmpty(): Promise<void> {
    const result = await this.area.get(null);
    if (!result || typeof result !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(result))
      || Reflect.ownKeys(result).length !== 0) throw new Error('Chrome local storage is unknown or occupied.');
  }

  async readPresence(key: string): Promise<StoragePresence> {
    const result = await this.area.get(key);
    if (!result || typeof result !== 'object' || Array.isArray(result)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(result))) {
      throw new Error('Chrome storage returned an invalid presence result.');
    }
    return Object.prototype.hasOwnProperty.call(result, key)
      ? { present: true, value: result[key] } : { present: false };
  }

  async get<T>(key: string): Promise<T | null> {
    const result = await this.area.get(key);
    return (result[key] as T | undefined) ?? null;
  }

  async set<T>(key: string, value: T): Promise<void> {
    await this.area.set({ [key]: value });
  }

  async remove(key: string): Promise<void> {
    await this.area.remove(key);
  }

  subscribe(listener: (key: string) => void): () => void {
    const handler = (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName !== this.areaName) return;
      for (const key of Object.keys(changes)) {
        listener(key);
      }
    };
    this.onChanged.addListener(handler);
    return () => {
      this.onChanged.removeListener(handler);
    };
  }
}

// Capture module-defined implementations once, before any adapter can adopt substituted methods.
const originalLocalStorageMethods=capturedMethods(ChromeLocalStorage.prototype,localStorageMethods);

// ============================================================================
// Web localStorage backend
// ============================================================================

/**
 * Backend backed by `localStorage`. Useful for Tauri (uses webview
 * localStorage), web testbeds, and as a fallback when chrome.storage
 * isn't available.
 *
 * This adapter does not guarantee authoritative cross-context absence for the
 * LTC enrollment latch or a fresh read after another context writes.
 * The LTC ledger therefore refuses this adapter, including legacy fallback.
 *
 * Cross-context notification works via the `storage` event: fires in
 * other tabs/windows of the same origin when localStorage changes.
 * (Doesn't fire in the same tab that wrote the value, which is fine
 * for our subscribe-to-remote-changes use case.)
 */
export class WebLocalStorage implements PlatformStorage {
  constructor(private readonly storage: Storage = globalThis.localStorage) {
    if (!storage) {
      throw new Error('WebLocalStorage: localStorage is unavailable in this context.');
    }
  }

  async readPresence(key: string): Promise<StoragePresence> {
    const raw = this.storage.getItem(key);
    if (raw === null) return { present: false };
    try { return { present: true, value: JSON.parse(raw) }; }
    catch { throw new Error('Persistent storage value has invalid JSON.'); }
  }

  async get<T>(key: string): Promise<T | null> {
    const raw = this.storage.getItem(key);
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.storage.setItem(key, JSON.stringify(value));
  }

  async remove(key: string): Promise<void> {
    this.storage.removeItem(key);
  }

  subscribe(listener: (key: string) => void): () => void {
    const handler = (e: StorageEvent) => {
      if (e.key !== null) listener(e.key);
    };
    if (typeof addEventListener === 'function') {
      addEventListener('storage', handler);
      return () => removeEventListener('storage', handler);
    }
    return () => {};
  }
}

// ============================================================================
// Auto-detect helper
// ============================================================================

/**
 * Pick the most appropriate ephemeral-state backend for the current
 * runtime. Prefers `chrome.storage.session` if available; falls back
 * to `localStorage`; falls back to in-memory.
 *
 * Capacitor (mobile) callers should construct the appropriate backend
 * directly from `@capacitor/preferences`: that's a future
 * `CapacitorPreferencesStorage` once mobile lands.
 */
export function autoDetectEphemeralStorage(): PlatformStorage {
  const g = globalThis as { chrome?: ChromeStorageGlobal };
  if (g.chrome?.storage?.session && g.chrome.storage.onChanged) {
    return new ChromeSessionStorage(g.chrome);
  }
  if (typeof globalThis.localStorage !== 'undefined') {
    return new WebLocalStorage();
  }
  return new InMemoryStorage();
}

// ============================================================================
// WalletTimers: abstract scheduled-callback surface
// ============================================================================

/**
 * Persistent scheduler: fires the registered callback even when the
 * wallet UI surface is closed / backgrounded. Used by auto-lock and
 * any future "wake up the wallet at time T" flow.
 *
 * Implementations exist per surface:
 *  - **Extension** wraps `chrome.alarms`. The SW receives the alarm
 *    and routes to whichever handler the popup registered.
 *  - **Desktop** would wrap a Tauri-side scheduler that survives
 *    window close. Not implemented in v0.3.0 by design: the desktop
 *    surface launches with a popup-level `setTimeout` that dies with
 *    the window. See `packages/desktop/README.md` "Known limitations".
 *  - **Mobile** will wrap an iOS/Android background-task scheduler
 *    exposed through a Capacitor plugin.
 *
 * The public name is `WalletTimers` rather than `Alarms` because
 * "alarm" carries chrome.* baggage that doesn't map cleanly to
 * either Tauri or Capacitor.
 */
export interface WalletTimers {
  /**
   * Schedule `name` to fire once after `delayMs`. Replaces any
   * existing timer with the same name. Firing is delivered through
   * a handler registered via `onTimer`.
   */
  scheduleOnce(name: string, delayMs: number): Promise<void>;

  /** Cancel a scheduled timer. No-op if `name` isn't scheduled. */
  cancel(name: string): Promise<void>;

  /**
   * Register the handler invoked when any timer fires. Returns an
   * unsubscribe. Implementations may dispatch multiple firings to a
   * single listener: the listener inspects `name` and routes.
   */
  onTimer(listener: (name: string) => void): () => void;
}

// ============================================================================
// WalletNotifications: abstract OS-notification surface
// ============================================================================

/**
 * OS-level notification surface: the bell the user sees when a tip
 * arrives or a confirmation lands. Implementations:
 *  - **Extension** wraps `chrome.notifications`.
 *  - **Desktop** would wrap Tauri's `notification` plugin. Not
 *    implemented in v0.3.0 by design: desktop tip-arrival is silent.
 *    See `packages/desktop/README.md` "Known limitations".
 *  - **Mobile** will wrap iOS / Android native notifications via
 *    Capacitor's `@capacitor/local-notifications`.
 *
 * Failures here are non-fatal: a wallet that can't show a
 * notification should still write the row to the in-wallet inbox.
 * Implementations should swallow + log rather than throw.
 */
export interface WalletNotifications {
  /**
   * Show a single notification. `id` is opaque to the user; it lets
   * the caller replace or dismiss a specific notification later.
   * Icons are absolute URLs or `chrome.runtime.getURL`-style paths
   * that the implementation resolves.
   */
  show(input: {
    id: string;
    title: string;
    body: string;
    iconUrl?: string;
  }): Promise<void>;

  /** Dismiss a previously-shown notification, if still visible. */
  dismiss(id: string): Promise<void>;
}
