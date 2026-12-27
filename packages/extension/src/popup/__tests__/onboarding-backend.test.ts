import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMUNITY_SERVERS } from '../server-directory';
import { advanceBackendGeneration, backendScope } from '../backend-generation';
import { currentOnboardingBackend, resolveOnboardingBackend, selectOnboardingBackend, usableOnboardingPolicy, readOnboardingCapabilities, onboardingRestorePolicy, createOnboardingWorkGuard, assertOnboardingWorkScope, retainOnboardingInvoice, onboardingSelectionFailure, onboardingImportPolicy } from '../onboarding-backend';

const DEFAULT = 'https://default.example/api/v1';
const OTHER = 'https://community.example/api/v1';
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function info(url = OTHER): Parameters<typeof selectOnboardingBackend>[0] {
  return { url, apiStyle: 'namespaced', chains: [], relay: false, instanceName: 'Community', restorePolicy: 'create-only' };
}

test('boot and bundled directory remain network-free and resolve the effective selection only after apply', async () => {
  const applied = deferred<void>();
  let url = DEFAULT, reads = 0, requests = 0;
  const prior = globalThis.fetch;
  globalThis.fetch = (async () => { requests++; throw new Error('unexpected network'); }) as typeof fetch;
  try {
    const current = resolveOnboardingBackend(applied.promise, { getBaseUrl: () => { reads++; return url; }, getWalletApiStyle: () => 'namespaced' }, { url: DEFAULT, apiStyle: 'namespaced' }, async () => ({ url: OTHER, apiStyle: 'namespaced', chosenAt: 1 }));
    await Promise.resolve();
    assert.equal(reads, 0);
    assert(COMMUNITY_SERVERS.some(server => server.name === 'moon.vote' && server.url === 'https://api.moon.vote/api/v1'));
    assert(COMMUNITY_SERVERS.every(server => Object.keys(server).every(key => key === 'name' || key === 'url')));
    url = OTHER; applied.resolve();
    assert.deepEqual(await current, { url: OTHER, isDefault: false });
    assert.equal(requests, 0);
  } finally { globalThis.fetch = prior; }
});

test('unresolved or rejected backend application cannot report a ready default', async () => {
  let read = false;
  await assert.rejects(resolveOnboardingBackend(Promise.reject(new Error('storage unavailable')), { getBaseUrl: () => { read = true; return DEFAULT; }, getWalletApiStyle: () => 'namespaced' }, { url: DEFAULT, apiStyle: 'namespaced' }, async () => null));
  assert.equal(read, false);
  assert.deepEqual(currentOnboardingBackend({ getBaseUrl: () => DEFAULT }, DEFAULT), { url: DEFAULT, isDefault: true });
});

test('selection persists supported exact metadata before invalidating old policy and applying', async () => {
  const events: unknown[] = [];
  let url = DEFAULT;
  const api = { getBaseUrl: () => url }, old = backendScope(api), selected = info();
  await selectOnboardingBackend(selected, {
    async write(config) { events.push(config); assert.equal(url, DEFAULT); },
    invalidatePolicy() { events.push('invalidate'); advanceBackendGeneration(); },
    apply(config) { assert.equal(old.current(), false); events.push(config); url = config.url; },
    now: () => 123,
  });
  assert.deepEqual(events, [{ url: OTHER, apiStyle: 'namespaced', instanceName: 'Community', chosenAt: 123 }, 'invalidate', { url: OTHER, apiStyle: 'namespaced' }]);
  assert.deepEqual(currentOnboardingBackend(api, DEFAULT, selected), { url: OTHER, isDefault: false, instanceName: 'Community', restorePolicy: 'create-only' });
});

test('failed persistence leaves the previous effective selection and policy untouched', async () => {
  let touched = false;
  const api = { getBaseUrl: () => DEFAULT }, scope = backendScope(api);
  await assert.rejects(selectOnboardingBackend(info(), { async write() { throw new Error('storage failed'); }, apply() { touched = true; }, invalidatePolicy() { touched = true; }, now: () => 1 }));
  assert.equal(touched, false);
  assert.equal(scope.current(), true);
  assert.deepEqual(currentOnboardingBackend(api, DEFAULT, info()), { url: DEFAULT, isDefault: true });
});

for (const cycleBack of [false, true]) test(`old capabilities cannot resolve policy after a backend switch${cycleBack ? ' and return' : ''}`, async () => {
  let url = DEFAULT;
  const api = { getBaseUrl: () => url }, scope = backendScope(api), response = deferred<{ policy: string }>();
  const read = readOnboardingCapabilities(scope, () => response.promise, () => true);
  url = OTHER;
  advanceBackendGeneration();
  if (cycleBack) url = DEFAULT;
  response.resolve({ policy: 'old-policy' });
  assert.deepEqual(await read, { stale: true });
});

test('unmounted onboarding cannot adopt a capabilities response', async () => {
  const response = deferred<string>();
  let mounted = true;
  const read = readOnboardingCapabilities(backendScope({ getBaseUrl: () => DEFAULT }), () => response.promise, () => mounted);
  mounted = false; response.resolve('late');
  assert.deepEqual(await read, { stale: true });
});

test('restore-policy summaries only adopt matching current capabilities and clear absent policy', async () => {
  let url = DEFAULT;
  const api = { getBaseUrl: () => url }, scope = backendScope(api), current = currentOnboardingBackend(api, DEFAULT);
  assert.deepEqual(await readOnboardingCapabilities(scope, async () => 'fresh', () => true), { stale: false, response: 'fresh' });
  const known = onboardingRestorePolicy(current, scope, 'create-only');
  assert.equal(known?.restorePolicy, 'create-only');
  assert.equal(onboardingRestorePolicy(known, scope, undefined)?.restorePolicy, undefined);
  url = OTHER;
  assert.equal(onboardingRestorePolicy(known, scope, 'full'), known);
  assert.equal(currentOnboardingBackend(api, DEFAULT, known).restorePolicy, undefined);
});

test('fulfilled real boot cannot hide a subsequent durable config read failure or mismatch', async () => {
  let url = DEFAULT;
  const api = { getBaseUrl: () => url, getWalletApiStyle: () => 'namespaced' as const };
  const fallback = { url: DEFAULT, apiStyle: 'namespaced' as const };
  await assert.rejects(resolveOnboardingBackend(Promise.resolve(), api, fallback, async () => { throw new Error('storage read failed'); }));
  const saved = { url: OTHER, apiStyle: 'namespaced' as const, instanceName: 'Saved server', chosenAt: 1 };
  await assert.rejects(resolveOnboardingBackend(Promise.resolve(), api, fallback, async () => saved));
  url = OTHER;
  assert.deepEqual(await resolveOnboardingBackend(Promise.resolve(), api, fallback, async () => saved), { url: OTHER, instanceName: 'Saved server', isDefault: false });
});

test('existing durable keystore refuses a selection before any persist or apply', async () => {
  let changed = false;
  const guard = createOnboardingWorkGuard({ getBaseUrl: () => DEFAULT }, async () => ({ kind: 'locked' }));
  await assert.rejects(guard.select(async () => { changed = true; }));
  assert.equal(changed, false);
});

test('cached payment wallet and invoice cannot be reused after a backend generation changes', async () => {
  let url = DEFAULT, polls = 0;
  const guard = createOnboardingWorkGuard({ getBaseUrl: () => url }, async () => ({ kind: 'empty' }));
  const original = guard.begin();
  const cached = { wallet: 'public-fixture-wallet', invoice: 'public-invoice-A' };
  assert.equal(guard.begin(), original);
  assert.equal(cached.invoice, 'public-invoice-A');
  await assert.rejects(guard.select(async () => { url = OTHER; }));
  assert.equal(url, DEFAULT);
  url = OTHER; advanceBackendGeneration();
  assert.throws(() => { guard.begin(); polls++; });
  assert.equal(polls, 0);
  assert.equal(cached.invoice, 'public-invoice-A');
});

test('late minted invoice remains durably associated with A before rejecting its B-window result', async () => {
  let url = DEFAULT;
  const guard = createOnboardingWorkGuard({ getBaseUrl: () => url }, async () => ({ kind: 'empty' }));
  const scope = guard.begin(), response = deferred<string>(), retained: unknown[] = [];
  let adopted = false;
  const mint = (async () => {
    const invoice = await response.promise;
    await retainOnboardingInvoice(scope, async () => { retained.push({ backendUrl: scope.url, invoice }); });
    adopted = true;
  })();
  url = OTHER; advanceBackendGeneration(); response.resolve('public-invoice-A');
  await assert.rejects(mint);
  assert.deepEqual(retained, [{ backendUrl: DEFAULT, invoice: 'public-invoice-A' }]);
  assert.equal(adopted, false);
  assert.throws(() => assertOnboardingWorkScope(scope));
});

test('wallet setup cannot race a durable selection check', async () => {
  const state = deferred<{ kind: string }>();
  const guard = createOnboardingWorkGuard({ getBaseUrl: () => DEFAULT }, () => state.promise);
  let changed = false;
  const selection = guard.select(async () => { changed = true; });
  assert.throws(() => guard.begin());
  state.resolve({ kind: 'empty' }); await selection;
  assert.equal(changed, true);
});


test('local retry cannot apply a selection once payment work has begun', async () => {
  const api = { getBaseUrl: () => DEFAULT, getWalletApiStyle: () => 'namespaced' as const };
  const guard = createOnboardingWorkGuard(api, async () => ({ kind: 'empty' }));
  guard.begin();
  let applies = 0, reads = 0;
  const retry = guard.select(async () => { applies++; });
  await assert.rejects(resolveOnboardingBackend(retry, api, { url: DEFAULT, apiStyle: 'namespaced' }, async () => { reads++; return null; }), (error: unknown) => {
    assert.match(onboardingSelectionFailure(error), /locked/i);
    return true;
  });
  assert.equal(applies, 0);
  assert.equal(reads, 0);
});

test('selection errors retain known local causes without exposing arbitrary storage error text', async () => {
  const api = { getBaseUrl: () => DEFAULT, getWalletApiStyle: () => 'namespaced' as const };
  const fallback = { url: DEFAULT, apiStyle: 'namespaced' as const };
  const canary = 'private-storage-error-canary';
  const failures: string[] = [];
  for (const read of [
    async () => { throw new Error(canary); },
    async () => ({ url: '', apiStyle: 'namespaced' as const, chosenAt: 1 }),
    async () => ({ url: OTHER, apiStyle: 'namespaced' as const, chosenAt: 1 }),
  ]) {
    await assert.rejects(resolveOnboardingBackend(Promise.resolve(), api, fallback, read), (error: unknown) => {
      failures.push(onboardingSelectionFailure(error));
      return true;
    });
  }
  assert.match(failures[0]!, /read/);
  assert.match(failures[1]!, /invalid/);
  assert.match(failures[2]!, /not been applied/);
  assert(failures.every(message => !message.includes(canary)));
  assert(!onboardingSelectionFailure(new Error(canary)).includes(canary));
});


test('restore UI projects enabled per-asset overrides and legacy Grin restrictions', () => {
  const base = {
    chains: { xmr: { enabled: true }, wow: { enabled: true }, grin: { enabled: true } },
    restore: { policy: 'create-only', max_depth_days: null,
      planning: { version: 1, deferred_import: true, date_selection: false },
      assets: { xmr: { policy: 'existing-only', max_depth_days: null },
        wow: { policy: 'bounded', max_depth_days: 365 }, grin: { policy: 'unlimited', max_depth_days: null } } },
  } as unknown as import('@smirk/core').BackendCapabilities;
  const policy = onboardingImportPolicy(base);
  assert.equal(policy.planningSupported, true);
  assert.equal(policy.assets.find(a => a.asset === 'wow')?.maxDepthDays, 365);
  assert.equal(policy.assets.find(a => a.asset === 'xmr')?.policy, 'existing-only');
  assert.equal(policy.assets.find(a => a.asset === 'grin')?.policy, 'unlimited');
  const legacy = onboardingImportPolicy({ ...base, restore: { policy: 'bounded', max_depth_days: 365 } });
  assert.equal(legacy.planningSupported, false);
  assert.equal(legacy.assets.find(a => a.asset === 'grin')?.resumeSupported, false);
  const unavailable = onboardingImportPolicy({ ...base, chains: { ...base.chains, wow: { ...base.chains.wow, enabled: false } } });
  assert.equal(unavailable.assets.some(a => a.asset === 'wow'), false);
});

test('narrow Grin retained-origin capability enables resume without enabling custom planning', () => {
  const policy = onboardingImportPolicy({ chains: { grin: { enabled: true, network: null } },
    features: { grin_retained_origin_v2: true }, restore: { policy: 'bounded', max_depth_days: 365 } } as unknown as import('@smirk/core').BackendCapabilities);
  assert.equal(policy.planningSupported, false);
  assert.notEqual(policy.assets.find(asset => asset.asset === 'grin')?.resumeSupported, false);
});


test('sign-up ignores portal pages, partial gates and malformed chains while allowing legacy servers', () => {
  const valid = (value: unknown) => usableOnboardingPolicy(value as Parameters<typeof usableOnboardingPolicy>[0]);
  const chains = { btc: { enabled: true } };
  const gate = { invite_required: true, payment_required: false };
  for (const value of [undefined, null, '<html>', {}, { chains: [] }, { chains: {} },
    { chains: { btc: null } }, { chains, registration: null },
    { chains, registration: { invite_required: false } },
    { chains, registration: { ...gate, payment_required: 'false' } },
    { chains, registration: { ...gate, registration_mode: 'bogus' } }]) {
    assert.equal(valid(value), false);
  }
  assert.equal(valid({ chains }), true);
  assert.equal(valid({ chains, registration: gate }), true);
  assert.equal(valid({ chains, registration: { ...gate, payment_required: true, registration_mode: 'any' } }), true);
});
