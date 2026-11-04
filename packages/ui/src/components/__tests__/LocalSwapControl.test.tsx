import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { localSwapCanSubmit, localSwapReportText, localSwapExpiryText, type LocalSwapView, type LocalSwapHandlers } from '../LocalSwapControl';
import { swapProviderCards } from '../SwapTab';

const view = (): LocalSwapView => ({ caseId: '12'.repeat(32), reviewId: 'ab'.repeat(32), walletFingerprint: 'public-wallet-scope', peerAddress: 'public-peer-address', network: 'mainnet', backend: 'https://api.smirk.cash/api/v1',
  side: 'maker', give: { assetId: 'ltc', atoms: '100000' }, receive: { assetId: 'wow', atoms: '1000000000000' },
  exposure: { ltc: '200000', wow: '0' }, feeRateLimits: { ltc: '1000', wow: '100000' }, selectedFeeRates: { ltc: '500', wow: '50000' },
  validUntil: 2000, admissionValidUntil: 2000, control: 'authoring', peerReport: 'pending' });
const bid = '34'.repeat(28);

test('local commands require bounded exact review terms and current authoring', () => {
  assert.ok(localSwapCanSubmit(view(), 'publish', '', 1000));
  for (const changed of [
    { ...view(), control: 'recovery_only' as const }, { ...view(), control: 'quarantined' as const },
    { ...view(), control: 'disabled' as const }, { ...view(), admissionValidUntil: 1000 },
    { ...view(), reviewId: '' }, { ...view(), peerAddress: '' }, { ...view(), walletFingerprint: '' }, { ...view(), validUntil: 1000 },
    { ...view(), feeRateLimits: { ltc: '0', wow: '1' } },
    { ...view(), feeRateLimits: { ltc: 'unknown', wow: '1' } },
    { ...view(), exposure: { ltc: '99999', wow: '0' } },
    { ...view(), give: { assetId: 'ltc' as const, atoms: '1e6' } },
    { ...view(), exposure: { ltc: '18446744073709551616', wow: '0' } },
    { ...view(), backend: 'https://fixture:public-only@localhost' },
  ]) assert.equal(localSwapCanSubmit(changed, 'publish', '', 1000), false);
});

test('maker publication and bid approval remain separate operations', () => {
  assert.equal(localSwapCanSubmit(view(), 'accept', bid, 1000), false);
  const published = { ...view(), offerId: '56'.repeat(28) };
  assert.equal(localSwapCanSubmit(published, 'publish', '', 1000), false);
  assert.ok(localSwapCanSubmit(published, 'accept', bid, 1000));
  assert.equal(localSwapCanSubmit(published, 'accept', 'invalid', 1000), false);
  assert.equal(localSwapCanSubmit({ ...published, bidId: bid }, 'accept', bid, 1000), false);
});

test('taking requires the actual outgoing asset exposure and an exact offer identifier', () => {
  const taking = { ...view(), side: 'taker' as const, give: { assetId: 'wow' as const, atoms: '1000000000000' },
    receive: { assetId: 'ltc' as const, atoms: '100000' }, exposure: { ltc: '0', wow: '1100000000000' } };
  assert.ok(localSwapCanSubmit(taking, 'take', bid, 1000));
  assert.equal(localSwapCanSubmit(taking, 'publish', '', 1000), false);
  assert.equal(localSwapCanSubmit(taking, 'take', '', 1000), false);
  assert.equal(localSwapCanSubmit({ ...taking, bidId: bid }, 'take', bid, 1000), false);
});

test('peer terminal reports retain confirmation or recovery checks and never echo unknown text', () => {
  assert.match(localSwapReportText('settled'), /pending/);
  for (const state of ['refunded', 'compensated']) assert.match(localSwapReportText(state), /Confirm/);
  const canary = 'PUBLIC_UNTRUSTED_RESPONSE_MARKER';
  assert.equal(localSwapReportText(canary), localSwapReportText('unknown'));
  assert.equal(localSwapReportText('__proto__'), localSwapReportText('unknown'));
  assert.ok(!localSwapReportText(canary).includes(canary));
});

test('local-case controls require an explicitly wired adapter and use one P2P entry', () => {
  const closed = swapProviderCards(undefined, undefined);
  assert.ok(closed.filter((card) => card.id === 'native_atomic' || card.id === 'p2p_nostr').every((card) => card.status !== 'active'));
  const admitted = swapProviderCards(undefined, undefined, true);
  assert.ok(admitted.some((card) => card.id === 'p2p_nostr' && card.status === 'active'));
  assert.ok(!admitted.some((card) => card.id === 'native_atomic'));
});


// Mount the real component so delayed responses exercise Preact state and handlers.
import { h, options, render } from 'preact';
import { LocalSwapControl } from '../LocalSwapControl';
import { byTestId, click, installMiniDom, isDisabled, miniDocument, type MiniElement } from './mini-dom';

const rafOptions = options as { requestAnimationFrame?: (callback: () => void) => void };
let restoreDom: () => void;
let previousRaf: typeof rafOptions.requestAnimationFrame;
let root: MiniElement;
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve)); };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};
const currentView = (): LocalSwapView => ({ ...view(), validUntil: Math.floor(Date.now() / 1000) + 3600,
  admissionValidUntil: Math.floor(Date.now() / 1000) + 3600 });
const unused = async (): Promise<never> => { throw new Error('unexpected test operation'); };
const show = (handlers: LocalSwapHandlers) => render(h(LocalSwapControl, { handlers, onClose: () => undefined }), root as unknown as Element);
const element = (id: string) => { const found = byTestId(root, id); assert.ok(found); return found; };
const change = (id: string, property: 'value' | 'checked', value: string | boolean, type: 'input' | 'change') => {
  const node = element(id);
  Object.assign(node, { [property]: value });
  const event = { type, target: node, currentTarget: node, defaultPrevented: false, preventDefault() {}, stopPropagation() {} };
  for (const listener of node.listeners.get(type) ?? []) listener.call(node, event);
};

beforeEach(() => {
  restoreDom = installMiniDom();
  root = miniDocument.createElement('div');
  previousRaf = rafOptions.requestAnimationFrame;
  rafOptions.requestAnimationFrame = (callback) => { setImmediate(callback); };
});
afterEach(async () => {
  render(null, root as unknown as Element);
  await settle();
  if (previousRaf === undefined) delete rafOptions.requestAnimationFrame;
  else rafOptions.requestAnimationFrame = previousRaf;
  restoreDom();
});

test('handler replacement hides the old mandate and ignores its late command response', async () => {
  const aResult = deferred<LocalSwapView>();
  const bOpen = deferred<LocalSwapView>();
  const a = currentView();
  const b = { ...currentView(), caseId: 'cd'.repeat(32), reviewId: 'ef'.repeat(32), peerAddress: 'second-public-peer' };
  const calls: unknown[] = [];
  const first: LocalSwapHandlers = { open: async () => a, command: async (...args) => { calls.push(args); return aResult.promise; }, refresh: unused };
  const second: LocalSwapHandlers = { open: () => bOpen.promise, command: unused, refresh: unused };
  show(first); await settle();
  change('local-swap-consent', 'checked', true, 'change'); await settle();
  click(element('local-swap-authorize')); await settle();
  assert.deepEqual(calls, [[{ caseId: a.caseId, reviewId: a.reviewId }, 'publish', undefined]]);
  show(second); await settle();
  assert.equal(byTestId(root, 'local-swap-review'), null);
  assert.equal(byTestId(root, 'local-swap-authorize'), null);
  bOpen.resolve(b); await settle();
  assert.ok(element('local-swap-review').textContent.includes(b.peerAddress));
  assert.ok(isDisabled(element('local-swap-authorize')));
  aResult.resolve({ ...a, offerId: '56'.repeat(28) }); await settle();
  assert.ok(element('local-swap-review').textContent.includes(b.peerAddress));
  assert.equal(byTestId(root, 'local-swap-offer'), null);
  assert.ok(isDisabled(element('local-swap-authorize')));
});

test('a stale opening response cannot replace a newer handler case', async () => {
  const old = deferred<LocalSwapView>();
  const a: LocalSwapHandlers = { open: () => old.promise, command: unused, refresh: unused };
  const b = { ...currentView(), peerAddress: 'newer-public-peer' };
  show(a); await settle();
  show({ open: async () => b, command: unused, refresh: unused }); await settle();
  old.resolve(currentView()); await settle();
  assert.ok(element('local-swap-review').textContent.includes(b.peerAddress));
});

test('refresh clears approval before changed terms can be submitted', async () => {
  const a = { ...currentView(), offerId: '56'.repeat(28) };
  const next = { ...a, reviewId: 'ef'.repeat(32), receive: { ...a.receive, atoms: '2000000000000' } };
  const calls: unknown[] = [];
  show({ open: async () => a, command: unused, refresh: async (...args) => { calls.push(args); return next; } });
  await settle();
  change('local-swap-identifier', 'value', bid, 'input'); await settle();
  change('local-swap-consent', 'checked', true, 'change'); await settle();
  assert.equal(isDisabled(element('local-swap-authorize')), false);
  click(element('local-swap-refresh')); await settle();
  assert.deepEqual(calls, [[{ caseId: a.caseId, reviewId: a.reviewId }, bid]]);
  assert.ok(element('local-swap-review').textContent.includes(next.reviewId));
  assert.ok(isDisabled(element('local-swap-authorize')));
});


test('invalid or unrepresentable expiries remain unknown and closed', () => {
  for (const invalid of [NaN, Infinity, -1, Number.MAX_SAFE_INTEGER]) {
    assert.equal(localSwapExpiryText(invalid), 'Unknown');
    assert.equal(localSwapCanSubmit({ ...view(), validUntil: invalid }, 'publish', '', 1000), false);
    assert.equal(localSwapCanSubmit({ ...view(), admissionValidUntil: invalid }, 'publish', '', 1000), false);
  }
  assert.ok(localSwapExpiryText(2000).startsWith('1970-'));
});


test('only new publication requires an explicit positive selected pair within both ceilings', () => {
  for (const selectedFeeRates of [undefined, { ltc: '0', wow: '1' }, { ltc: '1', wow: '0' },
    { ltc: '1001', wow: '1' }, { ltc: '1', wow: '100001' }, { ltc: '01', wow: '1' },
    { ltc: '1e2', wow: '1' }, { ltc: '1', wow: undefined } as unknown as LocalSwapView['selectedFeeRates'],
    { ltc: 0, wow: '1' } as unknown as LocalSwapView['selectedFeeRates']]) {
    // Deliberately malformed native-boundary data is not a typed view.
    assert.equal(localSwapCanSubmit({ ...view(), selectedFeeRates } as LocalSwapView, 'publish', '', 1000), false);
  }
  const legacy = view();
  delete legacy.selectedFeeRates;
  assert.ok(localSwapCanSubmit({ ...legacy, offerId: '56'.repeat(28) }, 'accept', bid, 1000));
  assert.ok(localSwapCanSubmit({ ...legacy, side: 'taker' }, 'take', bid, 1000));
});

test('maker review displays requested rates separately from ceilings and clears approval on a changed pair', async () => {
  const initial = { ...currentView(), offerId: '56'.repeat(28) };
  const next = { ...initial, selectedFeeRates: { ltc: '600', wow: '60000' } };
  show({ open: async () => initial, command: unused, refresh: async () => next });
  await settle();
  const shown = element('local-swap-selected-fees').textContent;
  assert.ok(shown.includes('500 LTC atomic units/kB'));
  assert.ok(shown.includes('50000 WOW atomic units/kB'));
  assert.ok(element('local-swap-review').textContent.includes('1000 LTC atomic units/kB'));
  change('local-swap-identifier', 'value', bid, 'input'); await settle();
  change('local-swap-consent', 'checked', true, 'change'); await settle();
  assert.equal(isDisabled(element('local-swap-authorize')), false);
  click(element('local-swap-refresh')); await settle();
  assert.ok(element('local-swap-selected-fees').textContent.includes('600 LTC atomic units/kB'));
  assert.ok(isDisabled(element('local-swap-authorize')));
});

test('legacy maker terms remain visible but cannot publish without selected rates', async () => {
  const legacy = currentView();
  delete legacy.selectedFeeRates;
  show({ open: async () => legacy, command: unused, refresh: unused });
  await settle();
  assert.match(element('local-swap-selected-fees').textContent, /Not selected/);
  change('local-swap-consent', 'checked', true, 'change'); await settle();
  assert.ok(isDisabled(element('local-swap-authorize')));
});


test('unknown take never treats the offer input as a bid, including a forced refresh event', async () => {
  const taking: LocalSwapView = { ...currentView(), side: 'taker', give: { assetId: 'wow', atoms: '1000000000000' },
    receive: { assetId: 'ltc', atoms: '100000' }, exposure: { ltc: '0', wow: '1100000000000' } };
  const refreshes: unknown[] = [];
  let commands = 0;
  show({ open: async () => taking, command: async () => { commands++; throw new Error('synthetic unknown outcome'); },
    refresh: async (...args) => { refreshes.push(args); return taking; } });
  await settle();
  change('local-swap-identifier', 'value', '56'.repeat(28), 'input'); await settle();
  assert.ok(isDisabled(element('local-swap-refresh')));
  change('local-swap-consent', 'checked', true, 'change'); await settle();
  click(element('local-swap-authorize')); await settle();
  assert.equal(commands, 1);
  assert.ok(byTestId(root, 'local-swap-unknown-bid'));
  assert.ok(isDisabled(element('local-swap-authorize')));
  const refresh = element('local-swap-refresh');
  assert.ok(isDisabled(refresh));
  // Bypass browser disabled suppression so the handler guard itself must refuse.
  refresh.removeAttribute('disabled');
  click(refresh); await settle();
  assert.deepEqual(refreshes, []);
  assert.equal(commands, 1);
});

test('acknowledged taker status uses its retained bid without an offer-input fallback', async () => {
  const acknowledged = { ...currentView(), side: 'taker' as const, offerId: '56'.repeat(28), bidId: bid };
  const calls: unknown[] = [];
  show({ open: async () => acknowledged, command: unused, refresh: async (...args) => { calls.push(args); return acknowledged; } });
  await settle();
  assert.equal(byTestId(root, 'local-swap-identifier'), null);
  assert.equal(isDisabled(element('local-swap-refresh')), false);
  click(element('local-swap-refresh')); await settle();
  assert.deepEqual(calls, [[{ caseId: acknowledged.caseId, reviewId: acknowledged.reviewId }, bid]]);
});

test('a maker must retain a known offer before a typed bid can request observation', async () => {
  for (const offerId of [undefined, 'invalid', '56'.repeat(28)]) {
    const maker = currentView();
    if (offerId !== undefined) maker.offerId = offerId;
    const calls: unknown[] = [];
    show({ open: async () => maker, command: unused, refresh: async (...args) => { calls.push(args); return maker; } });
    await settle();
    if (offerId !== undefined) { change('local-swap-identifier', 'value', bid, 'input'); await settle(); }
    const refresh = element('local-swap-refresh');
    assert.equal(isDisabled(refresh), offerId !== '56'.repeat(28));
    refresh.removeAttribute('disabled'); click(refresh); await settle();
    assert.deepEqual(calls, offerId === '56'.repeat(28) ? [[{ caseId: maker.caseId, reviewId: maker.reviewId }, bid]] : []);
  }
});


test('failed refresh labels the retained observation as last checked, without refreshing its timestamp', async () => {
  const observedAt = Math.floor(Date.now() / 1000) - 120;
  const prior = { ...currentView(), side: 'taker' as const, offerId: '56'.repeat(28), bidId: bid,
    peerReport: 'settled' as const, peerObservation: { state: 8, observedAt } };
  show({ open: async () => prior, command: unused, refresh: unused });
  await settle();
  const before = element('local-swap-observation').textContent;
  assert.match(before, /Peer-reported stage: Protocol completed/);
  assert.ok(before.includes(new Date(observedAt * 1000).toISOString()));
  click(element('local-swap-refresh')); await settle();
  assert.ok(byTestId(root, 'local-swap-error'));
  assert.equal(element('local-swap-observation').textContent, before);
  assert.match(element('local-swap-progress').textContent, /Last known report:/);
  assert.match(element('local-swap-progress').textContent, /Independent confirmation and balance reconciliation are pending/);
});

test('absent and malformed observation metadata never display unknown native text or a future date', async () => {
  for (const peerObservation of [undefined, { state: 35, observedAt: 1000 },
    { state: 'UNTRUSTED_PUBLIC_MARKER', observedAt: 1000 }, { state: 8, observedAt: Number.MAX_SAFE_INTEGER },
    { state: 8, observedAt: Math.floor(Date.now() / 1000) + 3600 }]) {
    const raw = { ...currentView(), peerObservation } as unknown as LocalSwapView;
    show({ open: async () => raw, command: unused, refresh: unused }); await settle();
    assert.match(element('local-swap-observation').textContent, /No checked peer observation/);
    assert.ok(!root.textContent.includes('UNTRUSTED_PUBLIC_MARKER'));
  }
});
