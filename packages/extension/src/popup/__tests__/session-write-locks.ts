/** Scoped lock host for the session writers and legacy sweep reached by these fixtures. */
import assert from 'node:assert/strict';

type RequestOptions = { mode?: 'exclusive' | 'shared'; signal?: AbortSignal };
type Granted = { name: string; mode: 'exclusive' | 'shared' };

export function installSessionWriteLocks(): () => Promise<void> {
  const globalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const navigator = globalThis.navigator ?? {};
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
  const tails = new Map<string, Promise<void>>();
  let unsupported = false;
  const locks = {
    request<T>(name: string, options: RequestOptions, operation: (lock: Granted) => Promise<T> | T): Promise<T> {
      const keys = Object.keys(options);
      const protectedWrite = name.startsWith('smirk:session-state:protected:')
        && options.mode === 'exclusive' && keys.every(key => key === 'mode');
      const sessionWrite = name.startsWith('smirk:session-state:')
        && !name.startsWith('smirk:session-state:protected:')
        && options.mode === undefined && keys.every(key => key === 'signal');
      const legacySweep = name === 'smirk-wallet-ltc-spend-profile-transition-v1'
        && options.mode === 'shared' && keys.every(key => key === 'mode' || key === 'signal');
      if (!(protectedWrite || sessionWrite || legacySweep)
        || (options.signal !== undefined && !(options.signal instanceof AbortSignal))) {
        unsupported = true;
        return Promise.reject(new Error('session fixture received an unsupported lock request'));
      }
      const prior = tails.get(name) ?? Promise.resolve();
      let granted = false;
      let abort: (() => void) | undefined;
      const work = prior.then(async () => {
        options.signal?.throwIfAborted();
        granted = true;
        return await operation({ name, mode: options.mode ?? 'exclusive' });
      });
      const settled = work.then(() => undefined, () => undefined);
      tails.set(name, settled);
      void settled.then(() => { if (tails.get(name) === settled) tails.delete(name); });
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => { if (!granted) reject(options.signal?.reason); };
        if (options.signal?.aborted) abort();
        else options.signal?.addEventListener('abort', abort, { once: true });
      });
      return Promise.race([work, cancelled]).finally(() => {
        if (abort) options.signal?.removeEventListener('abort', abort);
      });
    },
  };
  if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navigator });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  return async () => {
    try {
      await Promise.all(tails.values());
      assert.equal(tails.size, 0, 'session fixture locks must drain');
      assert.equal(unsupported, false, 'session fixture must support every reached lock request');
    } finally {
      if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
      else Reflect.deleteProperty(navigator, 'locks');
      if (globalDescriptor) Object.defineProperty(globalThis, 'navigator', globalDescriptor);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  };
}
