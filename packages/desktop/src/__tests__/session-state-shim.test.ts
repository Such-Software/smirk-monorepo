/**
 * The session store on desktop, over the chrome shim.
 *
 * Desktop has one window, and its chrome.storage.local is this shim over the
 * native snapshot owner, mocked here at the IPC boundary with each call answered
 * in a later task, as the Rust side answers. The session store tells its own
 * writes from the announcements that follow them, so the shim has to announce
 * a write before the write's promise settles, as Chromium does. The store
 * writes one at a time; how the owner orders replies to concurrent calls is
 * not probed and not relied on here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockIPC } from '@tauri-apps/api/mocks';
import { ChromeLocalStorage } from '../../../core/src/state/platform';
import { SessionStateStore, withoutWriteStamp, type SessionState } from '../../../core/src/state/session-state';
import { installChromeShim } from '../chrome-shim';
import { protectedWriteLocks } from '../../../core/src/state/__tests__/protected-write-locks';

const KEY = 'smirk:popup-state';

/** JSON with object keys sorted, so key order does not count. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]));
  });
}

/** The native owner's file, as the Rust side holds it. */
const file = new Map<string, unknown>();

(globalThis as { window?: unknown }).window ??= globalThis;
mockIPC(async (cmd, payload) => {
  const args = (payload ?? {}) as {
    keys?: string[] | null;
    mutation?: {kind:'set';items:Record<string,unknown>} | {kind:'remove';keys:string[]};
  };
  await new Promise((r) => setImmediate(r));
  if (cmd === 'smirk_wallet_store_read') {
    return Object.fromEntries((args.keys ?? [...file.keys()]).filter(key => file.has(key)).map(key => [key, structuredClone(file.get(key))]));
  }
  if (cmd === 'smirk_wallet_store_mutate' && args.mutation) {
    const mutation = args.mutation;
    const changes: Record<string,chrome.storage.StorageChange> = Object.create(null);
    for (const key of mutation.kind === 'set' ? Object.keys(mutation.items) : mutation.keys) {
      const change:chrome.storage.StorageChange = file.has(key) ? {oldValue:structuredClone(file.get(key))} : {};
      if (mutation.kind === 'set') {
        file.set(key, structuredClone(mutation.items[key]));
        change.newValue = structuredClone(mutation.items[key]);
      } else file.delete(key);
      changes[key] = change;
    }
    return changes;
  }
  throw new Error('Unexpected synthetic IPC command');
});
installChromeShim();

const chromeApi = (globalThis as unknown as { chrome: typeof chrome }).chrome;

test('the shim announces a write before the write settles', async () => {
  const order: string[] = [];
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && 'order-probe' in changes) order.push('announced');
  };
  chromeApi.storage.onChanged.addListener(listener);
  await chromeApi.storage.local.set({ 'order-probe': { b: 2, a: 1 } });
  order.push('settled');
  chromeApi.storage.onChanged.removeListener(listener);
  assert.deepEqual(order, ['announced', 'settled']);
});

test("Open Send's writes on desktop keep the Send draft, and the store holds what the file holds", async (t) => {
  protectedWriteLocks(t);
  const store = new SessionStateStore(new ChromeLocalStorage(chromeApi as never), KEY, null);
  const shown: SessionState[] = [];
  store.subscribe((s) => shown.push(s));
  await store.update((s) => {
    s.route = { current: 'swap' };
    s.wizards['swap-thorchain'] = { step: 0, fields: { step: 2 }, startedAt: 1 };
  });
  await store.update((s) => {
    s.wizards['swap-thorchain']!.fields = { step: 3 };
  });
  await store.update((s) => {
    s.wizards.send = { step: 2, startedAt: 2, fields: { fromAssetId: 'btc', amountText: '0.00015' } };
  });
  await store.update((s) => {
    s.route = { current: 'home/send' };
  });
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  const stored = withoutWriteStamp(file.get(KEY)) as SessionState;
  assert.equal(stored.route.current, 'home/send');
  assert.deepEqual(stored.wizards.send?.fields, { fromAssetId: 'btc', amountText: '0.00015' });
  assert.equal(canonicalJson(await store.load()), canonicalJson(stored), 'the cache holds what the file holds');
  assert.equal(canonicalJson(shown.at(-1)), canonicalJson(stored), 'the last state shown is what the file holds');
  store.destroy();
});
