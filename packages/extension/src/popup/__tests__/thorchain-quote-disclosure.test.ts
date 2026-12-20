/**
 * What a THORChain quote tells the user, and what Confirm will sign.
 *
 * THORChain takes its fees in the destination asset, out of the estimate. The
 * quote screen used to read "Network/provider fee ≈ 0 BTC", said nothing about
 * the 3 percent price limit written into the memo, and Confirm signed a second,
 * binding quote it never compared with the one on screen: an 8 percent worse
 * market went straight to a deposit.
 *
 * Runs the real ThorchainSwap against the recorded mainnet fixture.
 */
import './_chrome-stub';
import { swapDepositDraft } from '../swap-handoff';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ThorchainSwap, type SwapError } from '@smirk/swap';
import { api, invalidateCapabilities, type BackendCapabilities, type PendingOutgoingContext } from '@smirk/core';

import {
  MAX_REQUOTE_DRIFT_BPS,
  checkMemoDeposit,
  confirmThorchainSwap,
  thorchainGatewayHost,
  thorchainQuoteSummary,
  thorchainSwap,
} from '../thorchain';

const MAIN = JSON.parse(
  readFileSync(new URL('../../../../swap/src/__tests__/fixtures/thorchain/mainnet-btc-ltc.json', import.meta.url), 'utf8'),
);
const LTC_DEST: string = MAIN._meta.ltc_destination;
// Just before the recorded quote's expiry.
const NOW = MAIN.quote_btc_to_ltc.expiry * 1000 - 5 * 60_000;
const SHOWN_OUT = BigInt(MAIN.quote_btc_to_ltc.expected_amount_out);

/** A ThorchainSwap whose market moves by `bps` (negative is worse) once the destination is known. */
function market(bindingDriftBps: number) {
  const calls: string[] = [];
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const fetchImpl = (async (url: string) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    if (u.pathname.endsWith('/thorchain/pools')) return reply(MAIN.pools);
    if (u.pathname.endsWith('/thorchain/inbound_addresses')) return reply(MAIN.inbound_addresses);
    if (u.pathname.endsWith('/thorchain/quote/swap')) {
      const binding = u.searchParams.has('destination');
      const out = binding ? (SHOWN_OUT * BigInt(10_000 + bindingDriftBps)) / 10_000n : SHOWN_OUT;
      return reply({
        ...MAIN.quote_btc_to_ltc,
        inbound_address: MAIN.inbound_addresses[0].address,
        expected_amount_out: out.toString(),
        memo: `=:l:${LTC_DEST}:${((out * 97n) / 100n).toString()}`,
      });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  let clock = NOW;
  const swap = new ThorchainSwap({ fetch: fetchImpl, now: () => clock, sleep: async (ms) => { clock += ms; } });
  return { swap, calls };
}

async function indicative(swap: ThorchainSwap) {
  return thorchainQuoteSummary(await swap.quote({ fromAsset: 'btc', toAsset: 'ltc', fromAmount: '1000000' }));
}

test('chooser and wizard retries read the current wallet-server THORChain switch', async (t) => {
  invalidateCapabilities();
  t.after(invalidateCapabilities);
  let enabled = true;
  let reachable = true;
  t.mock.method(api, 'getCapabilities', async () => {
    if (!reachable) throw new Error('wallet server unavailable');
    return { data: { swaps: { thorchain: { enabled } } } as BackendCapabilities };
  });
  const gatewayReads: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname;
    gatewayReads.push(path);
    if (path.endsWith('/thorchain/pools')) return Response.json(MAIN.pools);
    if (path.endsWith('/thorchain/inbound_addresses')) return Response.json(MAIN.inbound_addresses);
    throw new Error('unexpected gateway request');
  });

  const swap = thorchainSwap();
  assert.ok((await swap.configuredPairs(['btc', 'ltc'])).length > 0);
  enabled = false;
  assert.deepEqual(await swap.configuredPairs(['btc', 'ltc']), []);
  assert.deepEqual(gatewayReads, [], 'first-party discovery never contacts the gateway');

  enabled = true;
  assert.ok((await swap.configuredPairs(['btc', 'ltc'])).length > 0);
  assert.deepEqual(gatewayReads, []);
  assert.equal((await swap.availability(true)).btc.available, true);
  const enabledReads = gatewayReads.length;
  assert.ok(enabledReads > 0);

  enabled = false;
  const disabled = await swap.availability(true);
  assert.equal(disabled.btc.available, false);
  assert.equal(disabled.ltc.available, false);
  assert.match(disabled.btc.reason!, /turned off/);
  assert.equal(gatewayReads.length, enabledReads, 'a switched-off retry sends no gateway request');

  reachable = false;
  assert.equal((await swap.availability(true)).btc.available, false, 'an unreadable refresh cannot erase a known disabled policy');
  assert.equal(gatewayReads.length, enabledReads);

  reachable = true;
  enabled = true;
  const recovered = await swap.availability(true);
  assert.ok(recovered.btc.available && recovered.ltc.available, 'a newly enabled retry restores the route');
  assert.ok(gatewayReads.slice(enabledReads).some((read) => read.endsWith('/thorchain/inbound_addresses')));
});

test('a late enabled response cannot contact the gateway after a newer disabled policy', async (t) => {
  const initialBackend = api.getBaseUrl();
  api.setBaseUrl('https://policy-race.example/api/v1');
  t.after(() => { api.setBaseUrl(initialBackend); invalidateCapabilities(); });
  const policyResponse = (enabled: boolean) => ({ data: { swaps: { thorchain: { enabled } } } as BackendCapabilities });
  let finish!: (response: ReturnType<typeof policyResponse>) => void;
  let delayed = true;
  t.mock.method(api, 'getCapabilities', () => delayed
    ? new Promise<ReturnType<typeof policyResponse>>((resolve) => { finish = resolve; })
    : Promise.resolve(policyResponse(false)));
  const gateway = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected gateway request'); });
  const swap = thorchainSwap();

  const stale = swap.availability(true);
  delayed = false;
  assert.equal((await swap.availability(true)).btc.available, false);
  finish(policyResponse(true));
  await assert.rejects(stale, /newer THORChain policy check/);

  delayed = true;
  const beforeSwitch = api.getBaseUrl();
  const detached = swap.availability(true);
  api.setBaseUrl('https://other-policy-race.example/api/v1');
  api.setBaseUrl(beforeSwitch);
  finish(policyResponse(true));
  await assert.rejects(detached, /wallet server changed/);
  assert.equal(gateway.mock.callCount(), 0);
});

test('a wallet server keeps its own disabled policy across a switch and unavailable read', async (t) => {
  const initialBackend = api.getBaseUrl();
  const serverA = 'https://closed-policy.example/api/v1';
  const serverB = 'https://open-policy.example/api/v1';
  t.after(() => { api.setBaseUrl(initialBackend); invalidateCapabilities(); });
  let reachable = true;
  t.mock.method(api, 'getCapabilities', async () => {
    if (!reachable) throw new Error('wallet server unavailable');
    return { data: { swaps: { thorchain: { enabled: api.getBaseUrl() === serverB } } } as BackendCapabilities };
  });
  const gateway = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected gateway request'); });
  const swap = thorchainSwap();

  api.setBaseUrl(serverA);
  assert.deepEqual(await swap.configuredPairs(['btc', 'ltc']), []);
  api.setBaseUrl(serverB);
  assert.ok((await swap.configuredPairs(['btc', 'ltc'])).length > 0);
  api.setBaseUrl(serverA);
  reachable = false;
  assert.equal((await swap.availability(true)).btc.available, false);
  assert.deepEqual(await swap.configuredPairs(['btc', 'ltc']), []);
  assert.equal(gateway.mock.callCount(), 0);
});

test('the fee row carries THORChain\'s own fees, in the destination asset, as part of the estimate', async () => {
  const shown = await indicative(market(0).swap);
  assert.equal(shown.feeAssetId, 'ltc');
  assert.equal(shown.feeIncludedInEstimate, true);
  assert.equal(shown.feeEstimateAtomic, MAIN.quote_btc_to_ltc.fees.total);
  assert.notEqual(shown.feeEstimateAtomic, '0');
});

test('the notices state the price limit, the re-quote rule, the deadline and who sees the request', async () => {
  const shown = await indicative(market(0).swap);
  const text = (shown.notices ?? []).join('\n');
  const data = shown.providerData as { toleranceBps: number };
  assert.ok(text.includes(`${data.toleranceBps / 100}%`), 'states the price limit the memo carries');
  assert.match(text, /refund/i);
  assert.ok(text.includes(`${MAX_REQUOTE_DRIFT_BPS / 100}%`), 'states the re-quote bound');
  assert.match(text, /expire/i);
  assert.ok(text.includes(thorchainGatewayHost()), 'names the gateway host');
  assert.match(text, /\bIP\b/);
});

test('Confirm refuses a binding quote materially worse than the one shown, before any deposit is prepared', async () => {
  const { swap, calls } = market(-800);
  const shown = await indicative(swap);
  const before = calls.length;
  await assert.rejects(
    confirmThorchainSwap({ swap, quote: shown, toAddress: LTC_DEST, ownAddress: () => undefined }),
    (e: SwapError) => {
      assert.equal(e.code, 'quote_expired');
      assert.ok(e.message.includes('12.45633282'), 'names the figure the user saw');
      assert.ok(e.message.includes(String(Number((SHOWN_OUT * 9_200n) / 10_000n) / 1e8)), 'and the binding one');
      return true;
    },
  );
  const after = calls.slice(before);
  assert.ok(after.some((c) => c.includes('destination=')), 'the binding quote was asked for');
  assert.ok(after.every((c) => c.includes('/quote/swap')), 'and nothing toward a deposit followed');
});

test('a Smirk affiliate fee is shown on its own line, and only when the quote names one', async () => {
  const TNS = JSON.parse(
    readFileSync(new URL('../../../../swap/src/__tests__/fixtures/thorchain/thorname.json', import.meta.url), 'utf8'),
  );
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const fetchImpl = (async (url: string) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/thorchain/pools')) return reply(MAIN.pools);
    if (u.pathname.endsWith('/thorchain/inbound_addresses')) return reply(MAIN.inbound_addresses);
    if (u.pathname.endsWith('/thorchain/thorname/smirk')) return reply({ ...TNS.thorname_existing, name: 'smirk' });
    if (u.pathname.endsWith('/thorchain/lastblock')) return reply(TNS.lastblock);
    if (u.pathname.endsWith('/thorchain/quote/swap')) {
      return reply({ ...MAIN.quote_btc_to_ltc_affiliate, inbound_address: MAIN.inbound_addresses[0].address });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  let clock = NOW;
  const swap = new ThorchainSwap({
    fetch: fetchImpl,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    affiliateSource: () => ({ name: 'smirk', bps: 25 }),
  });
  const withFee = (await indicative(swap)).notices ?? [];
  const line = withFee.find((n) => n.startsWith('Smirk fee 0.25%'));
  assert.ok(line, 'the Smirk fee has its own line');
  assert.ok(!withFee[0]!.includes('affiliate'), 'and is not folded into THORChain\'s fees');

  const without = (await indicative(market(0).swap)).notices ?? [];
  assert.ok(!without.some((n) => n.startsWith('Smirk fee')), 'no line when no affiliate was named');
});

test('Confirm goes ahead within the drift bound, and with a better market', async () => {
  for (const drift of [-20, 0, 150]) {
    const { swap } = market(drift);
    const shown = await indicative(swap);
    const sw = await confirmThorchainSwap({ swap, quote: shown, toAddress: LTC_DEST, ownAddress: () => undefined });
    assert.equal(sw.provider, 'thorchain');
    assert.equal(sw.depositAddress, MAIN.inbound_addresses[0].address);
    assert.equal(BigInt(sw.toAmountEstimateAtomic), (SHOWN_OUT * BigInt(10_000 + drift)) / 10_000n, `drift ${drift}`);
    assert.ok(sw.memo?.startsWith(`=:l:${LTC_DEST}:`));
  }
});

test('the approved THORChain memo survives a restored Send draft and cannot be changed or dropped', async () => {
  const { swap } = market(0);
  const quote = await indicative(swap);
  const trade = await confirmThorchainSwap({ swap, quote, toAddress: LTC_DEST, ownAddress: () => undefined });
  const restored = JSON.parse(JSON.stringify(swapDepositDraft(trade, NOW).fields));
  const ctx = restored.pendingContext as Extract<PendingOutgoingContext, { kind: 'swap-deposit' }>;
  const args = {
    swap: market(0).swap,
    seed: restored.pendingContextSeed,
    fields: { fromAssetId: 'btc', toAddress: trade.depositAddress, amountAtomic: BigInt(trade.fromAmountAtomic), sweep: false },
  };
  assert.deepEqual(await checkMemoDeposit({ ...args, ctx }), { kind: 'send-with-memo', memo: trade.memo });
  for (const memo of [undefined, '', `=:l:${LTC_DEST}:1`, `=:l:${LTC_DEST}/refund:1212699958`]) {
    assert.equal((await checkMemoDeposit({ ...args, ctx: { ...ctx, memo } })).kind, 'refuse');
  }
});
