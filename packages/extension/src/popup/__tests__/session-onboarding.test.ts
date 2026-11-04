import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BACKEND_CONFIG_KEY, InMemoryStorage, SmirkApi, type ImportIntent } from '@smirk/core';
import { readSessionOnboarding, SessionOnboardingError } from '../session-onboarding';
import { pendingOnboardingKey } from '../pending-onboarding-scope';
import { writePendingImport } from '../pending-import';
import { writePendingCreate } from '../pending-create';

const fallback = { url: 'https://selected.invalid/api', apiStyle: 'namespaced' as const };
const fingerprint = 'public-restored-unlocked-wallet';
const choices: ImportIntent = { kind: 'import', assets: { xmr: { kind: 'skip' }, wow: { kind: 'height', startHeight: 0 }, grin: { kind: 'skip' } } };
class Storage extends InMemoryStorage {
  failKey: string | null = null;
  onRead: ((key: string) => void) | undefined;
  override async get<T>(key: string): Promise<T | null> {
    this.onRead?.(key);
    if (key === this.failKey) throw new Error('PUBLIC_STORAGE_FAILURE_NOT_FOR_DISPLAY');
    return super.get<T>(key);
  }
}
function harness() {
  const storage = new Storage(), api = new SmirkApi(fallback.url);
  api.setWalletApiStyle(fallback.apiStyle);
  const effects: string[] = [];
  // Same host boundary: the restored unlocked wallet already exists before this
  // gate. No effect can start until the real local gate has returned its scope.
  const start = async () => {
    const selected = await readSessionOnboarding(storage, api, fallback, fingerprint);
    assert.equal(selected.scope.current(), true);
    for (const name of ['capabilities', 'auth', 'prices']) effects.push(name);
    return selected;
  };
  return { storage, api, effects, start };
}

test('restored unlocked sessions perform zero network effects when selection or either pending record is unreadable', async () => {
  for (const key of [BACKEND_CONFIG_KEY, pendingOnboardingKey('import', fallback.url, fingerprint), pendingOnboardingKey('create', fallback.url, fingerprint)]) {
    const h = harness(); h.storage.failKey = key;
    await assert.rejects(h.start(), error => error instanceof SessionOnboardingError
      && error.kind === (key === BACKEND_CONFIG_KEY ? 'selection' : 'pending')
      && !error.message.includes('PUBLIC_STORAGE_FAILURE_NOT_FOR_DISPLAY'));
    assert.deepEqual(h.effects, []);
    // A corrected local read admits a later start; no rejected startup promise
    // is reused and no silent default was contacted while it was unavailable.
    h.storage.failKey = null;
    await h.start(); assert.deepEqual(h.effects, ['capabilities', 'auth', 'prices']);
  }
});

test('malformed or conflicting retained choices block a restored wallet before all session effects', async () => {
  const h = harness();
  const importKey = pendingOnboardingKey('import', fallback.url, fingerprint);
  await h.storage.set(importKey, { version: 999 });
  await assert.rejects(h.start(), error => error instanceof SessionOnboardingError && error.kind === 'pending');
  assert.deepEqual(h.effects, []);
  await h.storage.remove(importKey);
  await writePendingCreate(h.storage, fallback.url, fingerprint);
  await h.storage.set(importKey, { version: 1, backendUrl: fallback.url, fingerprint, intent: choices, phase: 'pending' });
  await assert.rejects(h.start(), error => error instanceof SessionOnboardingError && error.kind === 'pending');
  assert.deepEqual(h.effects, []);
});

test('admission returns exact retained public choices and rejects a backend A-B-A during storage reads', async () => {
  const h = harness(); await writePendingImport(h.storage, fallback.url, fingerprint, choices);
  const admitted = await h.start(); assert.deepEqual(admitted.pendingImport?.intent, choices);
  assert.equal(admitted.pendingCreate, null);
  h.effects.length = 0;
  h.storage.onRead = key => {
    if (key === pendingOnboardingKey('import', fallback.url, fingerprint)) {
      h.api.setBaseUrl('https://other.invalid/api'); h.api.setBaseUrl(fallback.url);
    }
  };
  await assert.rejects(h.start(), error => error instanceof SessionOnboardingError && error.kind === 'selection');
  assert.deepEqual(h.effects, []); assert.equal(admitted.scope.current(), false);
});
