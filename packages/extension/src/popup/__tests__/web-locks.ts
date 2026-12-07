/** In-memory Web Locks scheduling for Node fixtures, without browser persistence claims. */
import assert from 'node:assert/strict';

type Mode = 'exclusive' | 'shared';
type Options = { mode?: Mode; signal?: AbortSignal; ifAvailable?: boolean };
type Granted = { name: string; mode: Mode };
type Request = {
  mode: Mode; signal?: AbortSignal; abort?: () => void;
  grant(): void; cancel(reason: unknown): void;
};

export function createFixtureWebLocks() {
  const held = new Map<string, Set<Request>>(), queues = new Map<string, Request[]>();
  const pending = new Set<Promise<void>>();
  let unsupported = false;
  const releaseObserver = (request: Request) => {
    if (request.abort) request.signal?.removeEventListener('abort', request.abort);
  };
  const drain = (name: string) => {
    const queue = queues.get(name);
    while (queue?.length) {
      const first = queue[0]!, owners = held.get(name);
      if (owners?.size && (first.mode === 'exclusive' || [...owners].some(owner => owner.mode === 'exclusive'))) return;
      queue.shift();
      if (!queue.length) queues.delete(name);
      const active = owners ?? new Set<Request>();
      held.set(name, active); active.add(first);
      releaseObserver(first); first.grant();
    }
  };
  const track = <T>(result: Promise<T>): Promise<T> => {
    const settled = result.then(() => undefined, () => undefined);
    pending.add(settled);
    void settled.then(() => pending.delete(settled));
    return result;
  };
  return {
    request<T>(name: string, optionsOrOperation: Options | ((lock: Granted | null) => Promise<T> | T), callback?: (lock: Granted | null) => Promise<T> | T): Promise<T> {
      const options = typeof optionsOrOperation === 'function' ? {} : optionsOrOperation;
      const operation = typeof optionsOrOperation === 'function' ? optionsOrOperation : callback;
      const mode = options.mode ?? 'exclusive';
      if (typeof name !== 'string' || typeof operation !== 'function' || !['shared', 'exclusive'].includes(mode)
        || Object.keys(options).some(key => !['mode', 'signal', 'ifAvailable'].includes(key))
        || (options.signal !== undefined && !(options.signal instanceof AbortSignal))
        || (options.ifAvailable !== undefined && typeof options.ifAvailable !== 'boolean')
        || (options.signal !== undefined && options.ifAvailable)) {
        unsupported = true;
        return Promise.reject(new Error('Web Locks fixture received unsupported request options.'));
      }
      if (options.signal?.aborted) return Promise.reject(options.signal.reason);
      const owners = held.get(name);
      if (options.ifAvailable && (queues.has(name)
        || (owners?.size && (mode === 'exclusive' || [...owners].some(owner => owner.mode === 'exclusive')))))
        return track(Promise.resolve().then(() => operation(null)));
      return track(new Promise<T>((resolve, reject) => {
        const retire = () => {
          const owners = held.get(name)!;
          owners.delete(request);
          if (!owners.size) held.delete(name);
          drain(name);
        };
        const request: Request = {
          mode, ...(options.signal ? { signal: options.signal } : {}),
          grant() {
            void Promise.resolve().then(() => operation({ name, mode })).then(
              value => { retire(); resolve(value); }, error => { retire(); reject(error); },
            );
          },
          cancel(reason) {
            const queue = queues.get(name)!;
            queue.splice(queue.indexOf(request), 1);
            if (!queue.length) queues.delete(name);
            releaseObserver(request); reject(reason); drain(name);
          },
        };
        request.abort = () => request.cancel(options.signal!.reason);
        options.signal?.addEventListener('abort', request.abort, { once: true });
        const queue = queues.get(name) ?? [];
        queues.set(name, queue); queue.push(request); drain(name);
      }));
    },
    async assertDrained() {
      while (pending.size) await Promise.all(pending);
      assert.equal(held.size, 0, 'fixture callbacks retire every held lock');
      assert.equal(queues.size, 0, 'fixture requests leave no queued locks');
      assert.equal(unsupported, false, 'fixtures use supported Web Locks options');
    },
  };
}

export function installFixtureWebLocks() {
  const globalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const navigator = globalThis.navigator ?? {};
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
  const locks = createFixtureWebLocks();
  if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navigator });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  return { locks, async restore() {
    try { await locks.assertDrained(); }
    finally {
      if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
      else Reflect.deleteProperty(navigator, 'locks');
      if (globalDescriptor) Object.defineProperty(globalThis, 'navigator', globalDescriptor);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  } };
}
