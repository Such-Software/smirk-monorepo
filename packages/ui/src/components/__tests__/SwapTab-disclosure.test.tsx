/**
 * The Swap tab's honesty about third parties and fees.
 *
 * - The THORChain choice discloses who sees the live availability request.
 *   Opening the chooser sends no request to THORChain.
 * - The WOW/GRIN panel offers prices on a tap that names neroswap.com.
 * - The quote's fee row is in the asset the provider charges, marked as part of
 *   the estimate, never "≈ 0 BTC" for a THORChain fee taken in LTC.
 * - The deposit step shows the binding receive estimate before the user signs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h } from 'preact';
import { render } from 'preact-render-to-string';
import { InMemoryStorage, RouteController, SessionStateStore } from '@smirk/core';

import { StateProvider } from '../../state/hooks';
import { DepositStep, QuoteStep, SwapTab, type SwapQuoteSummary, type ThorchainHandlers } from '../SwapTab';

const noop = async () => {
  throw new Error('not in this test');
};

function swapTab(thorchain: Partial<ThorchainHandlers> | undefined) {
  const store = new SessionStateStore(new InMemoryStorage());
  const router = new RouteController(store);
  const html = render(
    h(
      StateProvider,
      { store, router },
      h(SwapTab, {
        fromAssets: [],
        toAssets: [],
        resolveBalance: () => null,
        parseAmount: () => null,
        onTrocadorQuote: noop,
        onTrocadorConfirm: noop,
        onOpenSend: () => {},
        ...(thorchain
          ? { thorchain: { fromAssets: [], toAssets: [], onQuote: noop, onConfirm: noop, ...thorchain } }
          : {}),
      }),
    ),
  );
  store.destroy();
  return html;
}

test('configured THORChain appears in the chooser with its gateway disclosure', () => {
  let checks = 0;
  const html = swapTab({ discovery: {
    scope: 'wallet',
    disclosure: 'Opening THORChain contacts gateway.example, which sees your IP address.',
    check: async () => { checks++; return { fromAssets: [], toAssets: [], chains: [] }; },
  } });
  assert.match(html, /data-testid="swap-provider-thorchain"/);
  assert.match(html, /gateway\.example/);
  assert.match(html, /IP address/);
  assert.doesNotMatch(html, /swap-check-thorchain|swap-thorchain-retry/);
  assert.equal(checks, 0, 'rendering the chooser asks nothing');
});

test('THORChain without configured routes does not appear in the chooser', () => {
  for (const state of [{ offered: false }, { unavailableReason: 'No configured route.' }]) {
    assert.doesNotMatch(swapTab(state), /data-testid="swap-provider-thorchain"/);
  }
});

const thorQuote: SwapQuoteSummary = {
  tradeId: '',
  fromAsset: 'btc',
  toAsset: 'ltc',
  fromAmountAtomic: '1000000',
  toAmountEstimateAtomic: '1245633282',
  feeEstimateAtomic: '3164706',
  feeAssetId: 'ltc',
  feeIncludedInEstimate: true,
  provider: 'thorchain',
  etaSeconds: 600,
  expiresAtMs: Date.now() + 600_000,
};

function quoteStep(quote: SwapQuoteSummary): string {
  return render(
    h(QuoteStep, {
      quote,
      toAddress: '',
      refundAddress: '',
      refundAddressAutoFilledFor: undefined,
      onPatch: () => {},
      onReQuote: async () => quote,
      onConfirm: async () => {},
    }),
  );
}

function feeRow(html: string): string {
  const start = html.indexOf('data-testid="swap-quote-fee"');
  assert.ok(start >= 0);
  return html.slice(start, html.indexOf('</span>', start)).replace(/<!--.*?-->/g, '');
}

test('a THORChain fee reads in LTC, as part of the estimate, never as zero BTC', () => {
  const fee = feeRow(quoteStep(thorQuote));
  assert.match(fee, /0\.03164706/);
  assert.match(fee, /LTC/);
  assert.doesNotMatch(fee, /BTC/);
  assert.match(fee, /included/);
});

test('a provider that charges in the source asset keeps its fee row as it was', () => {
  const { feeAssetId: _a, feeIncludedInEstimate: _b, ...rest } = thorQuote;
  const fee = feeRow(quoteStep({ ...rest, provider: 'trocador', feeEstimateAtomic: '1500' }));
  assert.match(fee, /BTC/);
  assert.doesNotMatch(fee, /included/);
});

test('the deposit step shows what this deposit was quoted to deliver', () => {
  const html = render(
    h(DepositStep, {
      swap: {
        id: 'thorchain:1',
        fromAsset: 'btc',
        toAsset: 'ltc',
        fromAmountAtomic: '1000000',
        toAmountEstimateAtomic: '1145982619',
        depositAddress: 'bc1qvault',
        provider: 'thorchain',
        memo: '=:l:ltc1qdest:1111603140',
        depositBeforeMs: Date.now() + 600_000,
        state: { state: 'pending', reason: 'awaiting_deposit' },
      },
      onOpenSend: () => {},
      onContinue: () => {},
    }),
  );
  const start = html.indexOf('data-testid="swap-deposit-receive"');
  assert.ok(start >= 0, 'receive row rendered');
  assert.match(html.slice(start, html.indexOf('</span>', start)), /11\.45982619\s*LTC/);
});

test('restored quotes distinguish usable terms from an expired draft', () => {
  const expired = quoteStep({ ...thorQuote, expiresAtMs: Date.now() - 1000 });
  assert.match(expired, />Expired</);
  assert.match(expired, /Get a new quote/);
  assert.doesNotMatch(expired, /Confirm swap/);
  assert.match(quoteStep(thorQuote), /Valid until/);
});
