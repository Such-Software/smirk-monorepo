import type { BrowserModule, WasmOutbox } from './session';
import type { CheckpointStore } from './indexeddb';

export const workerMethods = [
  'initialize', 'messaging_public_key', 'begin_request', 'begin_ack', 'advance_work',
  'discard_draft', 'commit_draft', 'next_delivery', 'relay_accepted', 'accept_ack',
  'sessions', 'prune_expired',
] as const;
export type WorkerMethod = typeof workerMethods[number];

type Deferred = { resolve(value: unknown): void; reject(error: Error): void };
const failure = (): Error => new Error('BasicSwap worker stopped; explicit recovery is required.');

/** A dedicated worker owns WASM keys. The host retains transactional storage and custody. */
export function basicSwapWorkerModule(workerUrl: URL, wasmModuleUrl: URL): BrowserModule {
  for (const url of [workerUrl, wasmModuleUrl]) {
    if (url.protocol !== globalThis.location.protocol || url.host !== globalThis.location.host || url.username || url.password || url.search || url.hash) {
      throw new Error('BasicSwap worker artifacts must use the current origin without URL credentials or parameters.');
    }
  }
  // Snapshot URLs before a caller can mutate either object.
  const workerLocation = workerUrl.href;
  const wasmLocation = wasmModuleUrl.href;
  class WorkerOutbox {
    private readonly worker: Worker;
    private readonly ready: Promise<unknown>;
    private boot: Deferred | undefined;
    private pending: Deferred | undefined;
    private closed = false;
    private sequence = 0;
    private storageBusy = false;
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly store: CheckpointStore, key: Uint8Array, messaging: Uint8Array,
      scope: Uint8Array, enabled: boolean, network: string) {
      if (!enabled || network !== 'regtest') throw new Error('BasicSwap worker requires explicit regtest admission.');
      this.worker = new Worker(workerLocation, { type: 'module', name: 'basicswap-regtest' });
      this.ready = new Promise((resolve, reject) => { this.boot = { resolve, reject }; });
      void this.ready.catch(() => {});
      this.worker.onerror = (event) => { event.preventDefault(); this.close(); };
      this.worker.onmessageerror = () => this.close();
      this.worker.onmessage = (event) => { void this.receive(event.data).catch(() => this.close()); };
      this.arm();
      const storage = key.slice(); const message = messaging.slice();
      try {
        this.worker.postMessage({ type: 'init', wasm: wasmLocation, storage, messaging: message, scope: scope.slice() },
          [storage.buffer, message.buffer]);
      } catch { this.close(); throw failure(); }
      finally { if (storage.byteLength) storage.fill(0); if (message.byteLength) message.fill(0); }
    }
    private arm(): void {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.close(), 30_000);
    }
    private async receive(data: any): Promise<void> {
      if (this.closed) return;
      if (data?.type === 'ready' && this.boot) {
        clearTimeout(this.timer); const boot = this.boot; this.boot = undefined; boot.resolve(undefined); return;
      }
      if (data?.type === 'store' && this.pending && !this.storageBusy && Number.isSafeInteger(data.id)) {
        this.storageBusy = true;
        try {
          let value: unknown;
          if (data.method === 'load') value = await this.store.load();
          else if (data.method === 'replace' && data.bytes instanceof Uint8Array && data.bytes.length <= 2 * 1024 * 1024
            && (data.expected === null || (data.expected instanceof Uint8Array && data.expected.length === 32))) {
            value = await this.store.replace(data.expected, data.bytes);
          } else throw failure();
          if (!this.closed) this.worker.postMessage({ type: 'stored', id: data.id, value });
        } catch { if (!this.closed) this.worker.postMessage({ type: 'stored', id: data.id, failed: true }); }
        finally { this.storageBusy = false; }
        return;
      }
      if (data?.type === 'result' && this.pending && data.id === this.sequence) {
        const pending = this.pending; this.pending = undefined; clearTimeout(this.timer);
        if (data.failed) {
          const error = new Error(typeof data.reason === 'string' ? data.reason.slice(0, 200) : 'BasicSwap worker refused the operation.');
          if (data.recoverable === true) error.name = 'BasicSwapRejected';
          else this.close();
          pending.reject(error);
        } else pending.resolve(data.value);
        return;
      }
      this.close();
    }
    async call(method: WorkerMethod, args: unknown[]): Promise<any> {
      if (this.closed || this.pending) {
        for (const arg of args) if (arg instanceof Uint8Array) arg.fill(0);
        throw failure();
      }
      const id = ++this.sequence;
      const result = new Promise((resolve, reject) => { this.pending = { resolve, reject }; });
      // Register rejection handling before startup can fail.
      void result.catch(() => {});
      try {
        await this.ready;
        if (this.closed) throw failure();
        this.arm(); this.worker.postMessage({ type: 'call', id, method, args });
      } catch { this.close(); }
      finally { for (const arg of args) if (arg instanceof Uint8Array) arg.fill(0); }
      return result;
    }
    close(): void {
      if (this.closed) return;
      this.closed = true; clearTimeout(this.timer);
      this.worker.terminate(); this.store.close();
      this.boot?.reject(failure()); this.boot = undefined;
      this.pending?.reject(failure()); this.pending = undefined;
    }
    free(): void { this.close(); }
  }
  // Methods have the exact Rust ABI; structured cloning snapshots call inputs.
  for (const method of workerMethods) Object.defineProperty(WorkerOutbox.prototype, method, {
    value: function(this: WorkerOutbox, ...args: unknown[]) { return this.call(method, structuredClone(args)); },
  });
  return { BrowserOutbox: WorkerOutbox as unknown as new (...args: ConstructorParameters<BrowserModule['BrowserOutbox']>) => WasmOutbox };
}
