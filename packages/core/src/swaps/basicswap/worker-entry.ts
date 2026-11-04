import { workerMethods, type WorkerMethod } from './worker-module';
import type { WasmOutbox } from './session';

// This entry is bundled explicitly. It is not installed by a wallet entry point.
const scope = globalThis as unknown as {
  location: Location;
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
};
let outbox: WasmOutbox | undefined;
let initialized = false;
let busy = false;
let sequence = 0;
let storage: { id: number; resolve(value: any): void; reject(error: Error): void } | undefined;
function store(method: string, expected?: Uint8Array | null, bytes?: Uint8Array): Promise<any> {
  if (storage) return Promise.reject(new Error('BasicSwap worker storage is already pending.'));
  return new Promise((resolve, reject) => {
    const id = ++sequence; storage = { id, resolve, reject };
    scope.postMessage({ type: 'store', id, method, expected, bytes });
  });
}
async function receive(data: any): Promise<void> {
  if (data?.type === 'stored' && storage && storage.id === data.id) {
    const pending = storage; storage = undefined;
    if (data.failed) pending.reject(new Error('BasicSwap checkpoint operation refused.'));
    else pending.resolve(data.value);
    return;
  }
  if (data?.type === 'init' && !initialized) {
    initialized = true;
    try {
      const url = new URL(data.wasm);
      if (url.protocol !== scope.location.protocol || url.host !== scope.location.host || url.username || url.password || url.search || url.hash) {
        throw new Error('BasicSwap worker module origin is invalid.');
      }
      const module = await import(/* @vite-ignore */ url.href);
      await module.default();
      outbox = new module.BrowserOutbox({ load: () => store('load'),
        replace: (expected: Uint8Array | null, bytes: Uint8Array) => store('replace', expected, bytes), close() {} },
        data.storage, data.messaging, data.scope, true, 'regtest');
      scope.postMessage({ type: 'ready' });
    } finally { data.storage?.fill(0); data.messaging?.fill(0); }
    return;
  }
  if (data?.type === 'call' && outbox && !busy && workerMethods.includes(data.method)
    && Number.isSafeInteger(data.id) && Array.isArray(data.args)) {
    busy = true;
    try {
      const method = data.method as WorkerMethod;
      const value = await (outbox[method] as (...args: any[]) => Promise<unknown>)(...data.args);
      scope.postMessage({ type: 'result', id: data.id, value });
    } catch (error) {
      scope.postMessage({ type: 'result', id: data.id, failed: true,
        recoverable: error instanceof Error && error.name === 'BasicSwapRejected',
        reason: error instanceof Error ? error.message.slice(0, 200) : 'BasicSwap worker operation failed.' });
    } finally {
      for (const arg of data.args) if (arg instanceof Uint8Array) arg.fill(0);
      busy = false;
    }
    return;
  }
  throw new Error('BasicSwap worker protocol refused the message.');
}
scope.onmessage = (event) => { void receive(event.data).catch(() => {
  outbox?.close(); outbox?.free(); scope.postMessage({ type: 'failed' }); scope.close();
}); };
