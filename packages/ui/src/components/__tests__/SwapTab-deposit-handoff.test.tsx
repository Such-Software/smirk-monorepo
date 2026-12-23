/**
 * The deposit step's "Open Send → pre-filled" moves the swap to its status
 * step only when Send opened.
 *
 * Review of #50: the tap handed the deposit to Send and then moved the swap
 * to its status step unconditionally. A user with a Send draft who answered
 * Cancel to "Replace it with this swap deposit?" kept the draft, and the swap
 * still moved on. The status step has no back button and no pay action at
 * "Waiting for your deposit", and a THORChain memo deposit never shows its
 * vault address, so the quoted deposit could no longer be paid from the
 * wallet: the user had to cancel the swap and get a new quote.
 *
 * These tests mount the real SwapTab in a minimal DOM on a swap's deposit
 * step and press the real button. The consumer's handler is a stub that
 * answers whether Send opened; nothing is sent.
 */

import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import { InMemoryStorage, RouteController, SessionStateStore, Wizard } from '@smirk/core';
import { StateProvider } from '../../state/hooks';
import {
  SwapTab,
  THORCHAIN_WIZARD_ID,
  NONLOGS_WIZARD_ID,
  TROCADOR_WIZARD_ID,
  type OpenSendHandler,
  type SwapInFlight,
  type ThorchainHandlers,
} from '../SwapTab';
import { byTestId, click, installMiniDom, miniDocument, type MiniElement } from './mini-dom';
import { settlePopupForLaunch } from '../../../../extension/src/popup/launch-restore';
import { fetchTrocadorSwapStatus } from '../../../../extension/src/popup/swap-status';

/** Let promise chains, store writes and their re-renders run to rest. */
async function settle(): Promise<void> {
  for (let i = 0; i < 25; i++) await new Promise<void>((r) => setImmediate(r));
}

const notInThisTest = async (): Promise<never> => {
  throw new Error('not in this test');
};

const TROCADOR_DEPOSIT: SwapInFlight = {
  id: 'TrocadorTrade1',
  fromAsset: 'btc',
  toAsset: 'ltc',
  fromAmountAtomic: '300000',
  toAmountEstimateAtomic: '65120000',
  depositAddress: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
  provider: 'trocador',
  state: { state: 'pending', reason: 'awaiting_deposit' },
};

const THORCHAIN_DEPOSIT: SwapInFlight = {
  id: 'ABCDEF0123456789',
  fromAsset: 'btc',
  toAsset: 'ltc',
  fromAmountAtomic: '6201',
  toAmountEstimateAtomic: '1300000',
  depositAddress: 'bc1qjc86s9s508ttkryzsk35agghhv664a6an5eclv',
  provider: 'thorchain',
  memo: '=:l:ltc1qp6r3vr50h7ehdq5qw2k8alzqwjq76xd5ux38mz:1',
  depositBeforeMs: 1_800_000_000_000,
  state: { state: 'pending', reason: 'awaiting_deposit' },
};

const THORCHAIN_LIVE: ThorchainHandlers = {
  fromAssets: ['btc'],
  toAssets: ['ltc'],
  onQuote: notInThisTest,
  onConfirm: notInThisTest,
};

const PROVIDERS = [
  ['Trocador', TROCADOR_WIZARD_ID, TROCADOR_DEPOSIT],
  ['THORChain', THORCHAIN_WIZARD_ID, THORCHAIN_DEPOSIT],
] as const;

interface Mounted {
  root: MiniElement;
  store: SessionStateStore;
  handedOff: SwapInFlight[];
  remount: () => void;
  switchScope: (scope: string) => void;
  reopen: () => Promise<void>;
}

let restoreDom: (() => void) | null = null;
let mounted: Mounted | null = null;
let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => {
  unhandled.push(reason);
};
// Preact runs effects after the next frame, which Node does not have.
const hookOptions = options as { requestAnimationFrame?: (cb: () => void) => void };
let previousRaf: typeof hookOptions.requestAnimationFrame;

beforeEach(() => {
  restoreDom = installMiniDom();
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
  previousRaf = hookOptions.requestAnimationFrame;
  hookOptions.requestAnimationFrame = (cb) => {
    setImmediate(cb);
  };
});

afterEach(async () => {
  if (mounted) {
    render(null, mounted.root as unknown as Element);
    await settle();
    mounted.store.destroy();
    mounted = null;
  }
  await settle();
  hookOptions.requestAnimationFrame = previousRaf;
  process.off('unhandledRejection', onUnhandled);
  restoreDom?.();
  Reflect.deleteProperty(globalThis, 'window');
  assert.deepEqual(unhandled, [], 'no unhandled rejection');
});

/** The Swap tab on `deposit`'s deposit step, with `answer` as the consumer's "did Send open". */
async function mountOnDepositStep(
  wizardId: string,
  deposit: SwapInFlight,
  answer: (deposit: SwapInFlight) => ReturnType<OpenSendHandler>,
  providerConfirm?: () => Promise<SwapInFlight>,
  dismissedThorCheck?: NonNullable<ThorchainHandlers['discovery']>['check'],
  fetchStatus?: (id: string) => Promise<SwapInFlight>,
  fetchQuote?: ThorchainHandlers['onQuote'],
): Promise<Mounted> {
  const storage = new InMemoryStorage();
  let store = new SessionStateStore(storage);
  await store.update((s) => {
    s.route = { current: 'swap' };
    s.wizards[wizardId] = { step: 0, startedAt: 1, fields: { step: 2, inFlight: deposit, ...(dismissedThorCheck ? { viewDismissed: true } : {}) } };
  });
  let scope = deposit.ownerScope;
  const handedOff: SwapInFlight[] = [];
  const root = miniDocument.createElement('div');
  const mount = () => render(
    h(
      StateProvider,
      { store, router: new RouteController(store) },
      h(SwapTab, {
        ...(scope ? { ownerScope: scope } : {}),
        fromAssets: ['btc'],
        toAssets: ['ltc'],
        resolveBalance: () => null,
        parseAmount: () => null,
        onTrocadorQuote: fetchQuote ?? notInThisTest,
        onTrocadorConfirm: notInThisTest,
        ...(fetchStatus ? { onTrocadorFetchStatus: fetchStatus } : {}),
        onOpenSend: (d: SwapInFlight) => {
          handedOff.push(d);
          return answer(d);
        },
        thorchain: { ...THORCHAIN_LIVE, onConfirm: providerConfirm ?? notInThisTest,
          ...(dismissedThorCheck ? { fromAssets: [], toAssets: [], discovery: {
            scope: 'wallet', disclosure: 'Opening THORChain contacts the public gateway.', check: dismissedThorCheck,
          } } : {}) },
        nonlogs: { ...THORCHAIN_LIVE, onConfirm: providerConfirm ?? notInThisTest },
      }),
    ),
    root as unknown as Element,
  );
  await settle();
  mount();
  await settle();
  mounted = { root, store, handedOff, switchScope: next => { scope = next; mounted!.remount(); }, remount: () => { render(null, root as unknown as Element); mount(); },
    reopen: async () => {
      render(null, root as unknown as Element); await settle(); store.destroy();
      store = new SessionStateStore(storage);
      await settlePopupForLaunch(store);
      mounted!.store = store;
      if ((await store.load()).route.current === 'swap') mount();
      await settle();
    },
  };
  return mounted;
}

async function pressOpenSend(m: Mounted): Promise<void> {
  const button = byTestId(m.root, 'swap-deposit-open-send');
  assert.ok(button, 'the deposit step offers Open Send');
  click(button);
  await settle();
}

async function swapStep(m: Mounted, wizardId: string): Promise<unknown> {
  return (await m.store.load()).wizards[wizardId]?.fields.step;
}

for (const [provider, wizardId, deposit] of PROVIDERS) {
  test(`${provider}: when Send does not open, the swap stays on its deposit step`, async () => {
    const m = await mountOnDepositStep(wizardId, deposit, () => Promise.resolve(false));
    await pressOpenSend(m);

    assert.deepEqual(m.handedOff, [deposit], 'the deposit was handed to the consumer once');
    assert.equal(await swapStep(m, wizardId), 2, 'the swap did not move to its status step');
    assert.equal(byTestId(m.root, 'swap-status-state'), null, 'the status step is not showing');
    assert.ok(byTestId(m.root, 'swap-deposit-open-send'), 'the deposit can still be handed to Send');
  });

  test(`${provider}: when Send opens, the swap moves to its status step`, async () => {
    const m = await mountOnDepositStep(wizardId, deposit, () => Promise.resolve(true));
    await pressOpenSend(m);

    assert.deepEqual(m.handedOff, [deposit]);
    assert.equal(await swapStep(m, wizardId), 3);
    assert.ok(byTestId(m.root, 'swap-status-state'), 'the status step is showing');
  });
}

test('a consumer that does not answer is taken as Send having opened', async () => {
  const m = await mountOnDepositStep(TROCADOR_WIZARD_ID, TROCADOR_DEPOSIT, () => undefined);
  await pressOpenSend(m);
  assert.equal(await swapStep(m, TROCADOR_WIZARD_ID), 3);
});

test('a handoff that fails leaves the swap on its deposit step and says why', async () => {
  const warn = mock.method(console, 'warn', () => undefined);
  try {
    const m = await mountOnDepositStep(TROCADOR_WIZARD_ID, TROCADOR_DEPOSIT, () =>
      Promise.reject(new Error('storage is unavailable')),
    );
    await pressOpenSend(m);
    assert.equal(await swapStep(m, TROCADOR_WIZARD_ID), 2);
    assert.ok(byTestId(m.root, 'swap-deposit-open-send'));
    assert.ok(
      warn.mock.calls.some((c) => c.arguments.some((a) => a instanceof Error && /storage is unavailable/.test(a.message))),
      'the failure is reported with its cause',
    );
  } finally {
    warn.mock.restore();
  }
});

for (const outcome of [{ state: 'failed', reason: 'expired' }, { state: 'failed', reason: 'error' }, { state: 'pending', reason: 'awaiting_confirmations' }] as const) {
  test(`closing ${outcome.reason} retains recovery and does not reopen on remount`, async () => {
    const trade = { ...TROCADOR_DEPOSIT, state: outcome } as SwapInFlight;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { confirm: () => false, setInterval, clearInterval } });
    const m = await mountOnDepositStep(TROCADOR_WIZARD_ID, trade, () => false);
    await m.store.update(s => { s.wizards[TROCADOR_WIZARD_ID]!.fields.step = 3; s.wizards[TROCADOR_WIZARD_ID]!.fields.trackedAt = 'https://backend-a.example/api/v1'; });
    await settle();
    // Desktop has no native confirm implementation. Closing is navigation only.
    const leave = byTestId(m.root, outcome.state === 'pending' ? 'swap-wizard-cancel' : 'swap-status-start-another');
    assert.ok(leave); click(leave); await settle();
    assert.ok(byTestId(m.root, 'swap-provider-trocador'));
    const closed = (await m.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
    if (outcome.state === 'pending') assert.deepEqual(closed.inFlight, trade);
    else {
      assert.equal(closed.inFlight, undefined);
      assert.deepEqual((closed.retainedViews as Array<{ inFlight: SwapInFlight }>).map(view => view.inFlight), [trade]);
    }
    m.remount(); await settle();
    assert.ok(byTestId(m.root, 'swap-provider-trocador'), 'persisted dismissal survives remount');
    const oldGeneration = 1;
    const stale = new Wizard<Record<string, unknown>>(m.store, TROCADOR_WIZARD_ID, {});
    await stale.patchFields({ step: 3, inFlight: { ...trade, id: 'stale-refresh' }, viewDismissed: false }, oldGeneration);
    await settle();
    assert.ok(byTestId(m.root, 'swap-provider-trocador'), 'late refresh cannot revive a dismissed view');
    click(byTestId(m.root, 'swap-provider-trocador')!); await settle();
    let fields = (await m.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
    assert.equal(fields.step, 0);
    assert.equal(fields.inFlight, undefined);
    assert.deepEqual((fields.retainedViews as Array<{ inFlight: SwapInFlight }>).map(view => view.inFlight), [trade]);
    await stale.patchFields({ step: 3, inFlight: trade }, oldGeneration);
    await settle();
    assert.equal((await m.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields.step, 0, 'old refresh cannot overwrite new form');
    click(byTestId(m.root, 'swap-wizard-cancel')!); await settle();
    const restore = byTestId(m.root, 'swap-retained-0-0'); assert.ok(restore); click(restore); await settle();
    fields = (await m.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
    assert.equal(fields.step, 3); assert.deepEqual(fields.inFlight, trade);
    assert.equal(fields.trackedAt, 'https://backend-a.example/api/v1', 'explicit resume preserves original backend binding');
    assert.ok(byTestId(m.root, 'swap-status-state'), 'explicit resume restores original trade');
  });
}

for (const [wizardId, providerId] of [[THORCHAIN_WIZARD_ID, 'thorchain']] as const) {
  test(`${providerId} late confirmation keeps recovery behind a fresh form`, async () => {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { setInterval, clearInterval } });
    let resolve!: (trade: SwapInFlight) => void;
    const response = new Promise<SwapInFlight>(done => { resolve = done; });
    let called = false;
    const m = await mountOnDepositStep(wizardId, TROCADOR_DEPOSIT, () => false, () => { called = true; return response; });
    await m.store.update(state => { state.wizards[wizardId]!.fields = {
      step: 1, toAddress: 'original-recipient', refundAddress: 'original-refund', providerContext: 'original-route',
      quote: { tradeId: 'quote', provider: providerId, fromAsset: 'btc', toAsset: 'ltc',
        fromAmountAtomic: '300000', toAmountEstimateAtomic: '65120000', feeEstimateAtomic: '1', etaSeconds: 60, expiresAtMs: Date.now() + 60000 },
    }; });
    await settle(); click(byTestId(m.root, 'swap-quote-confirm')!); await settle(); assert.ok(called);
    click(byTestId(m.root, 'swap-wizard-cancel')!); await settle();
    click(byTestId(m.root, `swap-provider-${providerId}`)!); await settle();
    resolve({ ...TROCADOR_DEPOSIT, id: 'late-trade', provider: providerId, statusUrl: 'https://provider.example/private-fixture' });
    await settle();
    const fields = (await m.store.load()).wizards[wizardId]!.fields;
    assert.equal(fields.step, 0); assert.equal(fields.inFlight, undefined);
    const retained = fields.retainedViews as Array<Record<string, unknown>>;
    const original = retained.find(view => (view.inFlight as SwapInFlight | undefined)?.id === 'late-trade')!;
    assert.ok(original); assert.equal(original.toAddress, 'original-recipient'); assert.equal(original.refundAddress, 'original-refund');
    assert.equal(original.providerContext, 'original-route');
    assert.equal((original.inFlight as SwapInFlight).statusUrl, 'https://provider.example/private-fixture');
  });
}

test('a stale rendered resume preserves a recovery row appended concurrently', async () => {
  const m = await mountOnDepositStep(TROCADOR_WIZARD_ID, TROCADOR_DEPOSIT, () => false);
  click(byTestId(m.root, 'swap-wizard-cancel')!); await settle();
  const staleButton = byTestId(m.root, 'swap-retained-0-0')!;
  const concurrent = { step: 2, trackedAt: 'https://backend-b.example/api/v1', inFlight: { ...TROCADOR_DEPOSIT, id: 'concurrent-trade' } };
  const append = m.store.update(s => { s.wizards[TROCADOR_WIZARD_ID]!.fields.retainedViews = [concurrent]; });
  click(staleButton); await append; await settle();
  const fields = (await m.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
  assert.deepEqual(fields.inFlight, TROCADOR_DEPOSIT);
  assert.deepEqual(fields.retainedViews, [concurrent], 'resume reads latest state instead of replacing history from its render');
});

test('THORChain checks in its wizard, names blocked chains, and retries after the result', async () => {
  let checks = 0;
  let finish!: (result: {
    fromAssets: string[]; toAssets: string[];
    chains: Array<{ asset: string; available: boolean; reason?: string }>;
  }) => void;
  const m = await mountOnDepositStep(THORCHAIN_WIZARD_ID, THORCHAIN_DEPOSIT, () => false, undefined, () => {
    checks++;
    return new Promise(resolve => { finish = resolve; });
  });
  assert.equal(checks, 0, 'opening provider chooser is silent');
  assert.equal(byTestId(m.root, 'swap-check-thorchain'), null);
  click(byTestId(m.root, 'swap-provider-thorchain')!); await settle();
  assert.equal(checks, 1, 'the provider selection starts the check');
  assert.equal(byTestId(m.root, 'swap-thorchain-retry'), null);
  assert.equal(byTestId(m.root, 'swap-pair-get-quote'), null);
  finish({ fromAssets: [], toAssets: [], chains: [
    { asset: 'btc', available: false, reason: 'chain is halted' },
    { asset: 'ltc', available: true },
  ] }); await settle();
  assert.match(m.root.textContent, /BTC.*halted/i);
  assert.match(m.root.textContent, /LTC.*Available/i);
  assert.equal(checks, 1, 'a blocked result does not start another check');
  click(byTestId(m.root, 'swap-thorchain-retry')!); await settle();
  assert.equal(checks, 2);
  assert.equal(byTestId(m.root, 'swap-thorchain-retry'), null);
  finish({ fromAssets: ['btc', 'ltc'], toAssets: ['btc', 'ltc'], chains: [] }); await settle();
  assert.ok(byTestId(m.root, 'swap-pair-get-quote'));
  assert.equal(byTestId(m.root, 'swap-thorchain-retry'), null);
  click(byTestId(m.root, 'swap-wizard-cancel')!); await settle();
  assert.equal(checks, 2);
  assert.ok(byTestId(m.root, 'swap-retained-1-0'), 'the earlier THORChain trade is still retained');
  click(byTestId(m.root, 'swap-retained-1-0')!); await settle();
  assert.equal(checks, 2, 'saved trade status does not request pair availability');
});

async function mountTrocadorStatus(trade: SwapInFlight): Promise<Mounted> {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { confirm: () => false, setInterval, clearInterval } });
  const current = await mountOnDepositStep(TROCADOR_WIZARD_ID, trade, () => false);
  await current.store.update(state => {
    const fields = state.wizards[TROCADOR_WIZARD_ID]!.fields;
    fields.step = 3;
    fields.trackedAt = 'https://backend-a.example/api/v1';
  });
  await settle();
  return current;
}

test('a failed provider refresh preserves the order and clears its warning after reconnection', async () => {
  let tick: (() => void) | undefined;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    setInterval: (fn: () => void) => { tick = fn; return 1; }, clearInterval: () => {},
  } });
  let offline = true;
  const fetch = async () => {
    if (offline) throw Error('offline');
    return TROCADOR_DEPOSIT;
  };
  const m = await mountOnDepositStep(TROCADOR_WIZARD_ID, TROCADOR_DEPOSIT, () => false, undefined, undefined, fetch);
  await m.store.update(s => { s.wizards[TROCADOR_WIZARD_ID]!.fields.step = 3; });
  await settle();
  assert.ok(tick);
  tick(); await settle();
  assert.ok(byTestId(m.root, 'swap-status-unavailable'));
  assert.equal(((await m.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields.inFlight as SwapInFlight).id, TROCADOR_DEPOSIT.id);
  offline = false;
  tick(); await settle();
  assert.equal(byTestId(m.root, 'swap-status-unavailable'), null);
});

test('pending trade polling keeps saved amounts through failure, reset and a late response', async () => {
  let tick: (() => void) | undefined;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    confirm: () => false, setInterval: (fn: () => void) => { tick = fn; return 1; }, clearInterval: () => {},
  } });
  let late!: (state: SwapInFlight['state']) => void;
  const delayed = new Promise<SwapInFlight['state']>(resolve => { late = resolve; });
  let calls = 0;
  const fetch = async (id: string) => {
    const observation = await fetchTrocadorSwapStatus({
      api: { getBaseUrl: () => 'https://other.example', getSwap: notInThisTest },
      trocador: { status: async () => ++calls === 1 ? delayed : { state: 'failed', reason: 'Provider expired' } },
    }, id, undefined);
    return { ...observation, toAmountEstimateAtomic: '0' };
  };
  const m = await mountOnDepositStep(TROCADOR_WIZARD_ID, TROCADOR_DEPOSIT, () => false, undefined, undefined, fetch);
  await m.store.update(s => { s.wizards[TROCADOR_WIZARD_ID]!.fields.step = 3; });
  await settle();
  assert.ok(tick);
  tick(); tick(); await settle();
  assert.equal(calls, 1, 'a slow status read has no overlapping requests in the same view');
  await m.reopen();
  assert.ok(tick, 'pending restored trade starts polling');
  tick(); tick(); await settle();
  const failed = (await m.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields.inFlight as SwapInFlight;
  assert.equal(failed.state.state, 'failed');
  assert.equal(failed.fromAmountAtomic, TROCADOR_DEPOSIT.fromAmountAtomic);
  assert.equal(failed.toAmountEstimateAtomic, TROCADOR_DEPOSIT.toAmountEstimateAtomic);
  click(byTestId(m.root, 'swap-status-start-another')!); await settle();
  late({ state: 'pending', reason: 'awaiting_deposit' }); await settle();
  let fields = (await m.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
  assert.equal(fields.inFlight, undefined);
  assert.deepEqual((fields.retainedViews as Array<{ inFlight: SwapInFlight }>).map(view => view.inFlight), [failed]);
  await m.reopen();
  fields = (await m.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
  assert.equal(fields.viewDismissed, true);
  assert.deepEqual((fields.retainedViews as Array<{ inFlight: SwapInFlight }>).map(view => view.inFlight), [failed]);
});

test('expired Trocador Start another clears persisted resume, keeps history and stays at entry after relaunch/revisit', async () => {
  const trade: SwapInFlight = { ...TROCADOR_DEPOSIT, state: { state: 'failed', reason: 'Quote expired or provider could not complete in time.' } };
  const current = await mountTrocadorStatus(trade);
  const reset = byTestId(current.root, 'swap-status-start-another'); assert.ok(reset);
  click(reset); await settle();
  let fields = (await current.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
  assert.equal(fields.inFlight, undefined, 'the expired result no longer owns active resume');
  assert.equal(fields.viewDismissed, true);
  assert.deepEqual((fields.retainedViews as Array<{ inFlight: SwapInFlight }>).map(view => view.inFlight), [trade]);
  assert.ok(byTestId(current.root, 'swap-provider-trocador'));
  await current.reopen();
  assert.equal((await current.store.load()).route.current, 'home');
  await new RouteController(current.store).navigate('swap'); current.remount(); await settle();
  assert.ok(byTestId(current.root, 'swap-provider-trocador'));
  assert.equal(byTestId(current.root, 'swap-status-start-another'), null);
  const history = byTestId(current.root, 'swap-retained-0-0'); assert.ok(history);
  click(history); await settle();
  fields = (await current.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
  assert.deepEqual(fields.inFlight, trade);
  assert.equal(fields.trackedAt, 'https://backend-a.example/api/v1');
  click(byTestId(current.root, 'swap-status-start-another')!); await settle();
  click(byTestId(current.root, 'swap-provider-trocador')!); await settle();
  fields = (await current.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
  assert.equal(fields.step, 0); assert.equal(fields.inFlight, undefined); assert.equal(fields.quote, undefined);
  await new RouteController(current.store).navigate('home');
  await new RouteController(current.store).navigate('swap'); current.remount(); await settle();
  assert.equal(byTestId(current.root, 'swap-status-start-another'), null, 'revisiting never resurrects the old expired view');
});

test('legacy expired Trocador dismissal is persisted at real launch before revisiting Swap', async () => {
  const trade: SwapInFlight = { ...TROCADOR_DEPOSIT, state: { state: 'failed', reason: 'expired' } };
  const current = await mountTrocadorStatus(trade);
  await current.reopen();
  let state = await current.store.load();
  assert.equal(state.route.current, 'home');
  assert.equal(state.wizards[TROCADOR_WIZARD_ID]!.fields.viewDismissed, true);
  assert.deepEqual(state.wizards[TROCADOR_WIZARD_ID]!.fields.inFlight, trade);
  await new RouteController(current.store).navigate('swap'); current.remount(); await settle();
  assert.ok(byTestId(current.root, 'swap-provider-trocador'));
  assert.equal(byTestId(current.root, 'swap-status-start-another'), null);
  const history = byTestId(current.root, 'swap-retained-0-0'); assert.ok(history);
  click(history); await settle();
  state = await current.store.load();
  assert.deepEqual(state.wizards[TROCADOR_WIZARD_ID]!.fields.inFlight, trade);
  assert.ok(byTestId(current.root, 'swap-status-start-another'), 'recovery remains reachable only by explicit choice');
});

test('pending funded Trocador retains its route, deposit and backend across launch', async () => {
  const trade: SwapInFlight = { ...TROCADOR_DEPOSIT, depositTxid: 'public-fixture-deposit', state: { state: 'pending', reason: 'awaiting_confirmations' } };
  const current = await mountTrocadorStatus(trade);
  await current.reopen();
  const state = await current.store.load();
  assert.equal(state.route.current, 'swap');
  assert.deepEqual(state.wizards[TROCADOR_WIZARD_ID]!.fields.inFlight, trade);
  assert.equal(state.wizards[TROCADOR_WIZARD_ID]!.fields.trackedAt, 'https://backend-a.example/api/v1');
  assert.ok(byTestId(current.root, 'swap-status-state'));
});

test('a stale expired-result button cannot dismiss a newer funded trade', async () => {
  const current = await mountTrocadorStatus({ ...TROCADOR_DEPOSIT, state: { state: 'failed', reason: 'expired' } });
  const stale = byTestId(current.root, 'swap-status-start-another'); assert.ok(stale);
  const funded: SwapInFlight = { ...TROCADOR_DEPOSIT, id: 'new-funded-trade', depositTxid: 'public-fixture-deposit', state: { state: 'pending', reason: 'awaiting_confirmations' } };
  await current.store.update(state => {
    const wizard = state.wizards[TROCADOR_WIZARD_ID]!;
    wizard.startedAt += 1; wizard.fields.inFlight = funded;
  });
  click(stale); await settle();
  const fields = (await current.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
  assert.deepEqual(fields.inFlight, funded);
  assert.notEqual(fields.viewDismissed, true);
});

test('retired provider saved quotes cannot confirm or open a deposit handoff', async () => {
  let confirms = 0;
  const m = await mountOnDepositStep(NONLOGS_WIZARD_ID, { ...TROCADOR_DEPOSIT, provider: 'nonlogs' }, () => false, async () => { confirms++; return TROCADOR_DEPOSIT; });
  assert.ok(byTestId(m.root, 'swap-status-state'), 'an existing trade keeps status access');
  assert.equal(byTestId(m.root, 'swap-deposit-send'), null, 'retired provider cannot request another deposit');
  const original = (await m.store.load()).wizards[NONLOGS_WIZARD_ID]!.fields.inFlight;
  assert.doesNotMatch(m.root.textContent, /NonLogs|CEXSwap|BasicSwap/i);
  click(byTestId(m.root, 'swap-wizard-cancel')!); await settle();
  click(byTestId(m.root, 'swap-retained-2-0')!); await settle();
  assert.deepEqual((await m.store.load()).wizards[NONLOGS_WIZARD_ID]!.fields.inFlight, original);
  assert.ok(byTestId(m.root, 'swap-status-state'));

  await m.store.update(s => { s.wizards[NONLOGS_WIZARD_ID]!.fields = {
    step: 1, quote: { tradeId: 'retired-quote', provider: 'nonlogs', fromAsset: 'btc', toAsset: 'ltc', fromAmountAtomic: '1', toAmountEstimateAtomic: '1', feeEstimateAtomic: '1', etaSeconds: 60, expiresAtMs: Date.now() + 60000 },
  }; });
  await settle();
  assert.equal(byTestId(m.root, 'swap-quote-confirm'), null);
  assert.equal(byTestId(m.root, 'swap-provider-nonlogs'), null);
  assert.equal(confirms, 0);
  assert.deepEqual(m.handedOff, []);
});

for (const scope of [undefined, 'selected wallet/backend']) {
  test('Resume restores the reviewed pending deposit for ' + (scope ? 'a scoped order' : 'a legacy order'), async () => {
    const trade = {...TROCADOR_DEPOSIT, ...(scope ? {ownerScope:scope} : {})};
    const m = await mountOnDepositStep(TROCADOR_WIZARD_ID, trade, () => false);
    click(byTestId(m.root, 'swap-wizard-cancel')!); await settle();
    click(byTestId(m.root, 'swap-retained-0-0')!); await settle();
    assert.equal(await swapStep(m, TROCADOR_WIZARD_ID), 2);
    assert.ok(byTestId(m.root, 'swap-deposit-open-send'));
    assert.equal(byTestId(m.root, 'swap-deposit-address')?.textContent, trade.depositAddress);
  });
}

test('a reopened swap with a deposit transaction shows status without asking for another deposit', async () => {
  const current = await mountTrocadorStatus({ ...TROCADOR_DEPOSIT, ownerScope: 'wallet-a',
    depositTxid: 'recorded-deposit', state: { state: 'pending', reason: 'awaiting_deposit' } });
  assert.equal(byTestId(current.root, 'swap-status-state')?.textContent, 'Deposit recorded · waiting for provider');
  assert.equal(byTestId(current.root, 'swap-deposit-open-send'), null);
  click(byTestId(current.root, 'swap-wizard-cancel')!); await settle();
  assert.equal(byTestId(current.root, 'swap-retained-0-0')?.textContent, 'View status');
  assert.ok(!current.root.textContent.includes('Deposit deadline'));
});

test('unscoped pre-deposit expiry leaves Active swaps and can be hidden for just the selected wallet and backend', async () => {
  const trade: SwapInFlight = { ...TROCADOR_DEPOSIT, fromAmountAtomic: '0', toAmountEstimateAtomic: '0',
    state: { state: 'failed', reason: 'Quote expired before deposit' } };
  const current = await mountTrocadorStatus(trade);
  const scope = JSON.stringify(['wallet-a', 'backend-a', 'v1']);
  current.switchScope(scope); await settle();
  assert.ok(current.root.textContent.includes('Amount unavailable'));
  click(byTestId(current.root, 'swap-wizard-cancel')!); await settle();
  assert.equal(current.root.textContent.includes('Active swaps'), false);
  assert.ok(current.root.textContent.includes('Swap history'));
  click(byTestId(current.root, 'swap-retained-0-0-visibility')!); await settle();
  assert.equal(byTestId(current.root, 'swap-retained-0-0'), null);
  await current.reopen(); current.remount(); await settle();
  assert.equal(byTestId(current.root, 'swap-retained-0-0'), null);
  assert.ok(byTestId(current.root, 'swap-hidden-toggle'));
  const fields = (await current.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
  assert.deepEqual(fields.inFlight, trade, 'the legacy record acquired no wallet identity or altered terms');
  for (const other of [['wallet-b', 'backend-a', 'v1'], ['wallet-a', 'backend-b', 'v1']]) {
    current.switchScope(JSON.stringify(other)); await settle();
    assert.ok(byTestId(current.root, 'swap-retained-0-0'));
    assert.equal(byTestId(current.root, 'swap-hidden-toggle'), null);
  }
  current.switchScope(scope); await settle();
  click(byTestId(current.root, 'swap-hidden-toggle')!); await settle();
  click(byTestId(current.root, 'swap-retained-0-0-visibility')!); await settle();
  assert.ok(byTestId(current.root, 'swap-retained-0-0'));
  assert.equal(byTestId(current.root, 'swap-hidden-toggle'), null);
});

test('expiry with a known deposit stays active and cannot be hidden', async () => {
  const current = await mountTrocadorStatus({ ...TROCADOR_DEPOSIT, ownerScope: 'wallet-a',
    depositTxid: 'original-deposit', state: { state: 'failed', code: 'expired', reason: 'Quote expired.' } });
  click(byTestId(current.root,'swap-status-start-another')!); await settle();
  assert.ok(current.root.textContent.includes('Active swaps'));
  assert.ok(byTestId(current.root, 'swap-retained-0-0'));
  assert.equal(byTestId(current.root, 'swap-retained-0-0-visibility'), null);
});

test('refreshing an expired draft keeps both addresses and waits for a separate confirmation', async () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { setInterval, clearInterval } });
  const terms = { fromAsset: 'btc', toAsset: 'ltc', fromAmountAtomic: '300000' };
  const old = { ...terms, tradeId: 'old', provider: 'trocador', toAmountEstimateAtomic: '61000000',
    feeEstimateAtomic: '10', etaSeconds: 60, expiresAtMs: Date.now() - 1000 };
  const fresh = { ...old, tradeId: 'fresh', toAmountEstimateAtomic: '62000000', expiresAtMs: Date.now() + 60000 };
  const calls: unknown[] = [];
  const m = await mountOnDepositStep(TROCADOR_WIZARD_ID, TROCADOR_DEPOSIT, () => false,
    undefined, undefined, undefined, async request => { calls.push(request); return fresh; });
  await m.store.update(state => { state.wizards[TROCADOR_WIZARD_ID]!.fields = {
    step: 1, quote: old, toAddress: 'saved-recipient', refundAddress: 'saved-refund',
  }; });
  await settle();
  click(byTestId(m.root, 'swap-quote-confirm')!);
  await settle();
  const fields = (await m.store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
  assert.deepEqual(calls, [terms]);
  assert.deepEqual(fields.quote, fresh);
  assert.equal(fields.step, 1);
  assert.equal(fields.toAddress, 'saved-recipient');
  assert.equal(fields.refundAddress, 'saved-refund');
  assert.equal(fields.inFlight, undefined);
  assert.equal(byTestId(m.root, 'swap-quote-confirm')!.textContent, 'Confirm swap');
});

for (const [index,[provider, wizardId, deposit]] of PROVIDERS.entries()) {
  test(provider + ' repeat keeps the receipt and opens an unsigned amount form without old payment details', async () => {
    const trade: SwapInFlight = {...deposit,ownerScope:'same wallet and backend',depositTxid:'old-payment',
      state:{state:'completed',outboundTxId:'old-payout',toAmount:deposit.toAmountEstimateAtomic}};
    const m = await mountOnDepositStep(wizardId,trade,notInThisTest);
    click(byTestId(m.root,'swap-wizard-cancel')!);
    await settle();
    const repeat = byTestId(m.root,'swap-retained-'+index+'-0-repeat');
    assert.ok(repeat);
    click(repeat);
    await settle();
    const fields = (await m.store.load()).wizards[wizardId]!.fields;
    const {retainedViews,...draft} = fields;
    assert.deepEqual(draft,{step:0,fromAsset:'btc',toAsset:'ltc',amountText:index===0?'0.003':'0.00006201'});
    assert.deepEqual((retainedViews as {inFlight:SwapInFlight}[])[0]?.inFlight,trade);
    assert.deepEqual(m.handedOff,[]);
  });
}

test('a saved completion without a payout does not claim zero was sent', async () => {
  const trade: SwapInFlight = {...TROCADOR_DEPOSIT, ownerScope:'same wallet and backend',
    state:{state:'completed',outboundTxId:'',toAmount:'0'}};
  const m = await mountOnDepositStep(PROVIDERS[0]![1],trade,notInThisTest);
  click(byTestId(m.root,'swap-wizard-cancel')!);
  await settle();
  assert.match(m.root.textContent ?? '', /Payout amount unavailable/);
  assert.doesNotMatch(m.root.textContent ?? '', /0 LTC sent/);
});
