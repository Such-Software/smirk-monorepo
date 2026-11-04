/** Scoped Web Locks host for synthetic Chrome wallet creation. */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { WALLET_SPEND_PROFILE_LOCK } from '../payments/utxo-spend-ledger';

type Granted = { name: string; mode: 'exclusive' };

export function profileWriteLocks(t: TestContext) {
  const globalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const navigator = globalThis.navigator ?? {};
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
  const pending = new Set<Promise<unknown>>();
  let held = false, unsupported = false;
  const locks = {
    request<T>(name: string, options: { mode: 'exclusive'; ifAvailable: true }, operation: (lock: Granted | null) => Promise<T> | T): Promise<T> {
      if (name !== WALLET_SPEND_PROFILE_LOCK || options.mode !== 'exclusive' || options.ifAvailable !== true
        || Object.keys(options).some(key => key !== 'mode' && key !== 'ifAvailable')) {
        unsupported = true;
        return Promise.reject(new Error('The profile fixture received an unsupported lock request.'));
      }
      const granted = !held;
      if (granted) held = true;
      const result = Promise.resolve().then(() => operation(granted ? { name, mode: 'exclusive' } : null))
        .finally(() => { if (granted) held = false; });
      const settled = result.then(() => undefined, () => undefined);
      pending.add(settled);
      void settled.then(() => pending.delete(settled));
      return result;
    },
  };
  if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navigator });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  t.after(async () => {
    try {
      await Promise.all(pending);
      assert.equal(held, false, 'profile ownership retires after its callback settles');
      assert.equal(unsupported, false, 'only supported profile lock requests entered this fixture');
    } finally {
      if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
      else Reflect.deleteProperty(navigator, 'locks');
      if (globalDescriptor) Object.defineProperty(globalThis, 'navigator', globalDescriptor);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  });
  return locks;
}
