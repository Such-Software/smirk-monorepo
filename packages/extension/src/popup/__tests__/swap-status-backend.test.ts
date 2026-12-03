/**
 * A swap's status is asked only of the backend that recorded the trade.
 *
 * Review of #46: the in-flight swap lives in the wallet's wizard store, which
 * survives a backend switch, and its status poll asked whichever backend the
 * window pointed at. A trade recorded while on one operator was looked up at
 * the next one, with that one's session, disclosing the trade to it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryStorage, SessionStateStore } from '@smirk/core';
import type { SwapInFlight } from '@smirk/ui';

import { mapBackendStatus, fetchTrocadorSwapStatus, startRetainedTrocadorTrade, SWAP_TRACKED_AT, type SwapStatusDeps } from '../swap-status';

const A = 'http://127.0.0.1:18701/api/v1';
const B = 'http://127.0.0.1:18702/api/v1';
const TRADE = 'trade-fixture';

function deps(current: string) {
  const asked: string[] = [];
  const d: SwapStatusDeps = {
    api: {
      getBaseUrl: () => current,
      getSwap: (async (id: string) => {
        asked.push(`${current}#${id}`);
        return {
          status: 200,
          data: {
            trade_id: id,
            from_asset: 'ltc',
            to_asset: 'xmr',
            amount_from_atomic: '100',
            amount_to_atomic: '5',
            deposit_address: 'deposit-fixture',
            status: 'finished',
          },
        };
      }) as unknown as SwapStatusDeps['api']['getSwap'],
    },
    trocador: {
      status: async (): Promise<SwapInFlight['state']> => ({ state: 'pending', reason: 'in_progress' }),
    },
  };
  return { d, asked };
}

test('a trade recorded at another backend is not looked up at this one', async () => {
  const { d, asked } = deps(A);
  const status = await fetchTrocadorSwapStatus(d, TRADE, B);
  assert.deepEqual(asked, [], 'the trade was disclosed to a backend that never recorded it');
  assert.equal(status.state.state, 'pending', 'the provider is still asked directly');
  assert.equal(status.fromAmountAtomic, '');
  assert.equal(status.toAmountEstimateAtomic, '');
});

test('a stale nonterminal mirror cannot report a successful live status check', async () => {
  const {d} = deps(A);
  const get = d.api.getSwap;
  d.api.getSwap = async id => {
    const response = await get(id);
    return {...response, data: {...response.data!, status:'new'}};
  };
  d.trocador.status = async () => {throw Error('provider unavailable');};
  await assert.rejects(fetchTrocadorSwapStatus(d, TRADE, A), /provider unavailable/);
});

test('a terminal mirror record for another trade falls through to the requested provider order', async () => {
  const { d } = deps(A);
  const get = d.api.getSwap;
  d.api.getSwap = () => get('other');
  const status = await fetchTrocadorSwapStatus(d, TRADE, A);
  assert.deepEqual(status.state, {state:'pending', reason:'in_progress'});
});

test('the recording backend can report an actual zero amount', async () => {
  const { d } = deps(A);
  d.api.getSwap = (async () => ({ status: 200, data: { trade_id: TRADE, from_asset: 'btc', to_asset: 'ltc',
    amount_from_atomic: '0', amount_to_atomic: '0', deposit_address: 'synthetic', status: 'finished' } })) as unknown as SwapStatusDeps['api']['getSwap'];
  const status = await fetchTrocadorSwapStatus(d, TRADE, A);
  assert.equal(status.fromAmountAtomic, '0');
  assert.equal(status.toAmountEstimateAtomic, '0');
});

test('a trade with no recorded backend is not looked up at all', async () => {
  const { d, asked } = deps(A);
  await fetchTrocadorSwapStatus(d, TRADE, undefined);
  assert.deepEqual(asked, []);
});

test('the backend that recorded the trade is still consulted', async () => {
  const { d, asked } = deps(B);
  const status = await fetchTrocadorSwapStatus(d, TRADE, B);
  assert.deepEqual(asked, [`${B}#${TRADE}`]);
  assert.equal(status.state.state, 'completed');
  assert.equal(status.depositAddress, 'deposit-fixture');
});

for (const replacement of ['dismissed', 'fresh-form', 'new-live-trade', 'removed'] as const) {
  test(`late provider creation retains original recovery behind ${replacement}`, async () => {
    const store = new SessionStateStore(new InMemoryStorage());
    const id = 'swap-trocador';
    const originalFields = { step: 1, quote: { tradeId: 'original-quote' }, toAddress: 'original-recipient', refundAddress: 'original-refund' };
    await store.update(s => { s.route = { current: 'swap' }; s.wizards[id] = { step: 0, startedAt: 1, fields: originalFields }; });
    let resolve!: (trade: SwapInFlight) => void;
    let entered!: () => void;
    const started = new Promise<void>(done => { entered = done; });
    const response = new Promise<SwapInFlight>(done => { resolve = done; });
    const pending = startRetainedTrocadorTrade(store, id, A, 1, () => { entered(); return response; });
    await started;
    const newerTrade = { id: 'new-live', state: { state: 'pending', reason: 'awaiting_confirmations' } };
    await store.update(s => {
      s.route = { current: 'home' };
      if (replacement === 'removed') { delete s.wizards[id]; return; }
      s.wizards[id] = { step: 0, startedAt: 2, fields: replacement === 'dismissed'
        ? { ...originalFields, viewDismissed: true }
        : { step: replacement === 'new-live-trade' ? 3 : 0, [SWAP_TRACKED_AT]: B,
            ...(replacement === 'new-live-trade' ? { inFlight: newerTrade } : {}) } };
    });
    const trade: SwapInFlight = { id: 'late-original', fromAsset: 'ltc', toAsset: 'xmr', fromAmountAtomic: '100',
      toAmountEstimateAtomic: '5', depositAddress: 'original-deposit', statusUrl: 'https://provider.example/private-original',
      state: { state: 'pending', reason: 'awaiting_deposit' } };
    resolve(trade); assert.deepEqual(await pending, trade);
    const state = await store.load(), view = state.wizards[id]!;
    assert.equal(state.route.current, 'home', 'provider completion cannot restore navigation');
    if (replacement === 'new-live-trade') assert.deepEqual(view.fields.inFlight, newerTrade);
    else assert.equal(view.fields.inFlight, undefined);
    assert.equal(view.fields.step, replacement === 'dismissed' ? 1 : replacement === 'new-live-trade' ? 3 : 0);
    const saved = (view.fields.retainedViews as Record<string, unknown>[]).find(v => (v.inFlight as SwapInFlight).id === trade.id)!;
    assert.deepEqual(saved.inFlight, trade);
    assert.equal(saved[SWAP_TRACKED_AT], A, 'late response retains its initiating backend, never backend B');
    assert.equal(saved.toAddress, originalFields.toAddress); assert.equal(saved.refundAddress, originalFields.refundAddress);
    assert.deepEqual(saved.quote, originalFields.quote);
    store.destroy();
  });
}

test('confirmation losing its initiating generation during load never starts a provider trade', async () => {
  const store = new SessionStateStore(new InMemoryStorage());
  await store.update(s => { s.wizards['swap-trocador'] = { step: 0, startedAt: 2, fields: { step: 0 } }; });
  const originalLoad = store.load.bind(store);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  store.load = async () => { await delayed; return originalLoad(); };
  let starts = 0;
  const confirmation = startRetainedTrocadorTrade(store, 'swap-trocador', A, 1, async () => { starts++; throw new Error('must not start'); });
  release();
  await assert.rejects(confirmation, /no longer active/);
  assert.equal(starts, 0);
  store.destroy();
});

test('resuming a trade with an unfamiliar mirrored status keeps it trackable', () => {
  assert.deepEqual(mapBackendStatus('provider_review'), { state: 'pending', reason: 'status_unknown' });
});
