import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { LocalSwapHandlers, LocalSwapView } from '@smirk/ui';
import { createLocalSwapHandlers, installDesktopLocalSwaps } from '../local-swaps';

const selection = { backend: 'https://api.smirk.cash/api/v1', walletFingerprint: 'public-wallet-scope' };
const binding = { caseId: '12'.repeat(32), reviewId: '34'.repeat(32) };
const view = (): LocalSwapView => ({ ...selection, ...binding, peerAddress: 'public-peer', network: 'mainnet', side: 'maker',
  give: { assetId: 'ltc', atoms: '100000' }, receive: { assetId: 'wow', atoms: '1000000000000' },
  exposure: { ltc: '200000', wow: '0' }, feeRateLimits: { ltc: '1000', wow: '100000' },
  validUntil: 2000, admissionValidUntil: 2000, control: 'authoring', peerReport: 'pending' });
const host = globalThis as typeof globalThis & { __smirk_local_swaps__?: (scope: typeof selection) => LocalSwapHandlers };
afterEach(() => { delete host.__smirk_local_swaps__; });

test('unavailable native capability leaves the desktop factory absent', async () => {
  for (const value of [false, undefined, 'true', { available: true }]) {
    await installDesktopLocalSwaps(async () => value);
    assert.equal(host.__smirk_local_swaps__, undefined);
  }
  await installDesktopLocalSwaps(async () => { throw new Error('unsupported build'); });
  assert.equal(host.__smirk_local_swaps__, undefined);
});

test('availability and handler construction never open a case or engine', async () => {
  const calls: unknown[] = [];
  await installDesktopLocalSwaps(async (...args) => { calls.push(args); return true; });
  assert.ok(host.__smirk_local_swaps__);
  host.__smirk_local_swaps__(selection);
  assert.deepEqual(calls, [['smirk_local_swap_available']]);
});

test('only named native commands receive public scope and reviewed bindings', async () => {
  const calls: unknown[] = [];
  const handlers = createLocalSwapHandlers(async (...args) => { calls.push(args); return view(); }, selection);
  await assert.rejects(handlers.command(binding, 'publish'));
  await handlers.open();
  await handlers.command(binding, 'publish');
  await handlers.refresh(binding, '56'.repeat(28));
  assert.deepEqual(calls, [
    ['smirk_local_swap_open', { selection }],
    ['smirk_local_swap_command', { binding, operation: 'publish' }],
    ['smirk_local_swap_refresh', { binding, bidId: '56'.repeat(28) }],
  ]);
  await assert.rejects(handlers.command({ ...binding, reviewId: 'ab'.repeat(32) }, 'publish'));
  assert.equal(calls.length, 3, 'foreign review never reaches IPC');
});

test('returned wallet or backend mismatches cannot establish command authority', async () => {
  for (const altered of [{ ...view(), backend: 'https://moon.vote/api/v1' }, { ...view(), walletFingerprint: 'other-public-wallet' },
    { ...view(), network: 'testnet' }, { ...view(), caseId: '' }, { ...view(), reviewId: '' }]) {
    const calls: unknown[] = [];
    const handlers = createLocalSwapHandlers(async (...args) => { calls.push(args); return altered; }, selection);
    await assert.rejects(handlers.open());
    await assert.rejects(handlers.command(binding, 'publish'));
    assert.equal(calls.length, 1);
  }
});

test('a new native review invalidates the earlier binding without retries', async () => {
  const calls: unknown[] = [];
  const next = { ...view(), reviewId: 'ef'.repeat(32) };
  const handlers = createLocalSwapHandlers(async (...args) => { calls.push(args); return calls.length === 1 ? view() : next; }, selection);
  await handlers.open();
  await handlers.refresh(binding, '56'.repeat(28));
  await assert.rejects(handlers.command(binding, 'publish'));
  await handlers.command({ caseId: next.caseId, reviewId: next.reviewId }, 'publish');
  assert.equal(calls.length, 3);
});


test('stale open, command and refresh replies cannot replace a reopened review', async () => {
  for (const operation of ['open', 'command', 'refresh'] as const) {
    let resolve!: (value: LocalSwapView) => void;
    const delayed = new Promise<LocalSwapView>((done) => { resolve = done; });
    let delay = false;
    const newer = { ...view(), reviewId: 'ef'.repeat(32) };
    const calls: string[] = [];
    const handlers = createLocalSwapHandlers(async (name) => {
      calls.push(name);
      if (delay) { delay = false; return delayed; }
      return calls.length === 1 ? view() : newer;
    }, selection);
    await handlers.open();
    delay = true;
    const old = operation === 'open' ? handlers.open() : operation === 'command'
      ? handlers.command(binding, 'publish') : handlers.refresh(binding, '56'.repeat(28));
    await handlers.open();
    resolve(view());
    await old;
    await handlers.command({ caseId: newer.caseId, reviewId: newer.reviewId }, 'publish');
    assert.equal(calls.at(-1), 'smirk_local_swap_command');
  }
});


test('optional observations are bounded and unknown data cannot become progress text', async () => {
  const at = Math.floor(Date.now() / 1000) - 120;
  for (const peerObservation of [undefined, { state: 35, observedAt: at }, { state: 'UNTRUSTED_PUBLIC_MARKER', observedAt: at },
    { state: 8, observedAt: at + 3600 }, { state: 8, observedAt: Infinity }, { state: 8, observedAt: '1000' }]) {
    const handlers = createLocalSwapHandlers(async () => ({ ...view(), peerObservation }), selection);
    const loaded = await handlers.open();
    assert.equal(Object.hasOwn(loaded, 'peerObservation'), false);
  }
  const handlers = createLocalSwapHandlers(async () => ({ ...view(), peerObservation: { state: 8, observedAt: at, text: 'UNTRUSTED_PUBLIC_MARKER' } }), selection);
  assert.deepEqual((await handlers.open()).peerObservation, { state: 8, observedAt: at });
});

test('failed refresh does not manufacture a newer observation or change the retained binding', async () => {
  const at = Math.floor(Date.now() / 1000) - 120;
  let refuse = false;
  const handlers = createLocalSwapHandlers(async () => {
    if (refuse) throw new Error('synthetic unavailable observation');
    return { ...view(), peerObservation: { state: 28, observedAt: at } };
  }, selection);
  const loaded = await handlers.open(); refuse = true;
  await assert.rejects(handlers.refresh(binding, '56'.repeat(28)));
  assert.deepEqual(loaded.peerObservation, { state: 28, observedAt: at });
});
