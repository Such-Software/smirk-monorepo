/** Synthetic legacy-admission adapters. They prove terminal absence only in tests. */
import type { TestContext } from 'node:test';
import { api, chainProviders, SmirkLwsProvider, writeBackendConfig } from '@smirk/core';
import { storage } from '../singletons';

export async function prepareSyntheticWowSpendFixture(t: TestContext): Promise<void> {
  const originalProvider = chainProviders.lws('wow');
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  let held = 0;

  const locks = {
    request: async (_name: string, _options: { mode: 'shared' | 'exclusive'; signal: AbortSignal }, callback: (lock: object) => Promise<void>) => {
      held++;
      try {
        await callback({});
      } finally {
        held--;
      }
    },
  };
  const database = {
    version: 1,
    objectStoreNames: { length: 1, contains: (name: string) => name === 'wallets' },
    close() {},
  };
  const indexedDB = {
    open() {
      const request: {
        result: typeof database;
        error: DOMException | null;
        transaction: { abort(): void };
        onupgradeneeded: ((event: { oldVersion: number }) => void) | null;
        onerror: (() => void) | null;
      } = {
        result: database,
        error: null,
        transaction: {
          abort() {
            queueMicrotask(() => {
              request.error = new DOMException('Synthetic absence probe completed', 'AbortError');
              request.onerror?.();
            });
          },
        },
        onupgradeneeded: null,
        onerror: null,
      };
      queueMicrotask(() => request.onupgradeneeded?.({ oldVersion: 0 }));
      return request;
    },
  };

  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: indexedDB });
  const selected = { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() };
  await writeBackendConfig(storage, selected);
  chainProviders.setLws('wow', new SmirkLwsProvider('wow', api));

  t.after(async () => {
    chainProviders.setLws('wow', originalProvider);
    for (const [name, descriptor] of [['navigator', originalNavigator], ['indexedDB', originalIndexedDb]] as const) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    if (held !== 0) throw new Error('Synthetic Web Lock lease remained held after the fixture');
  });
}
