/** Synthetic legacy-admission adapters. They prove terminal absence only in tests. */
import type { TestContext } from 'node:test';
import { api, chainProviders, SmirkLwsProvider, writeBackendConfig } from '@smirk/core';
import { storage } from '../singletons';
import { installFixtureWebLocks } from './web-locks';

export async function prepareSyntheticWowSpendFixture(t: TestContext): Promise<void> {
  return prepareSyntheticPrivacySpendFixture(t, ['wow']);
}

export async function prepareSyntheticPrivacySpendFixture(t: TestContext, assets: readonly ('wow' | 'xmr')[]): Promise<void> {
  const originalProviders = assets.map(asset => [asset, chainProviders.lws(asset)] as const);
  const webLocks = installFixtureWebLocks();
  const originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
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

  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: indexedDB });
  const selected = { url: api.getBaseUrl(), apiStyle: api.getWalletApiStyle(), chosenAt: Date.now() };
  await writeBackendConfig(storage, selected);
  for (const asset of assets) chainProviders.setLws(asset, new SmirkLwsProvider(asset, api));

  t.after(async () => {
    for (const [asset, provider] of originalProviders) chainProviders.setLws(asset, provider);
    for (const [name, descriptor] of [['indexedDB', originalIndexedDb]] as const) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    await webLocks.restore();
  });
}
