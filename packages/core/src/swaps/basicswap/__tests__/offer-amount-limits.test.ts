import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '@smirk/assets';
import { nativePairFromAssets } from '../chain-pair';
import { BASICSWAP_DECIMALS, BASICSWAP_MIN_AMOUNT_ATOMS, basicSwapMinAmountAtoms, basicSwapSmallestAmountAtoms, nativeOfferAmountIssues,
  nativeOfferAmountsAccepted, swapAmountLabel, swapAmountText, swapMinimumHint, swapPeerMinimumHint } from '../offer-amount-limits';

test('floors mirror stock BasicSwap 0.19.2 mainnet chainparams: 0.001 coin on every chain', () => {
  // basicswap/interface/<coin>/chainparams.py, key min_amount.
  assert.deepEqual({ ...BASICSWAP_MIN_AMOUNT_ATOMS }, { btc: 100000n, ltc: 100000n, part: 100000n, xmr: 1000000000n, wow: 100000000n });
  for (const asset of ['btc', 'ltc', 'xmr', 'wow', 'part'] as const) assert.equal(swapAmountText(basicSwapMinAmountAtoms(asset), asset), '0.001');
  for (const asset of ['btc', 'ltc', 'xmr', 'wow'] as const) assert.equal(BASICSWAP_DECIMALS[asset], registry.mustGet(asset).decimals);
  assert.throws(() => basicSwapMinAmountAtoms('grin'));
});
test('the stock check is strict: the floor itself is refused and one atom more passes', () => {
  for (const [utxo, privacy] of [['ltc', 'wow'], ['btc', 'xmr'], ['btc', 'wow'], ['ltc', 'xmr']] as const) {
    const pair = nativePairFromAssets(utxo, privacy), u = basicSwapMinAmountAtoms(utxo), p = basicSwapMinAmountAtoms(privacy);
    assert.equal(nativeOfferAmountsAccepted(pair, u + 1n, p + 1n), true);
    assert.deepEqual(nativeOfferAmountIssues(pair, u, p + 1n).map(issue => [issue.side, issue.reason]), [['utxo', 'too-small']]);
    assert.deepEqual(nativeOfferAmountIssues(pair, u + 1n, p).map(issue => [issue.side, issue.reason]), [['privacy', 'too-small']]);
    assert.deepEqual(nativeOfferAmountIssues(pair, 0n, 0n).map(issue => issue.side), ['utxo', 'privacy']);
    assert.equal(nativeOfferAmountIssues(pair, u, p + 1n)[0]!.smallestAtoms, basicSwapSmallestAmountAtoms(utxo));
  }
});
test('0.0001 XMR is refused: the XMR floor is ten times the WOW floor in atomic units', () => {
  const xmr = nativePairFromAssets('btc', 'xmr'), wow = nativePairFromAssets('ltc', 'wow');
  // 0.0005 XMR passed the old WOW-sized constant and every stock peer dropped the offer.
  assert.equal(nativeOfferAmountsAccepted(xmr, 200000n, 500000000n), false);
  assert.equal(nativeOfferAmountsAccepted(wow, 200000n, 500000000n), true);
});
test('the tester report: 100 WOW at 21 sats is a 0.000021 LTC total and names the LTC side', () => {
  const pair = nativePairFromAssets('ltc', 'wow');
  const [issue, ...rest] = nativeOfferAmountIssues(pair, 2100n, 100n * 10n ** 11n);
  assert.equal(rest.length, 0); assert.equal(issue!.side, 'utxo'); assert.equal(issue!.asset, 'ltc');
  assert.equal(issue!.message, 'The LTC amount is too small. BasicSwap 0.19.2 rejects offers at or below 0.001 LTC (100,000 sats). The smallest LTC amount for this version is 0.00100001 LTC (100,001 sats).');
  assert.match(nativeOfferAmountIssues(pair, 200000n, 1n)[0]!.message, /smallest WOW amount for this version is 0\.00100000001 WOW\.$/);
});
test('ceilings stay exclusive and say so', () => {
  const pair = nativePairFromAssets('ltc', 'wow');
  assert.equal(nativeOfferAmountsAccepted(pair, 10n ** 15n - 1n, 10n ** 18n - 1n), true);
  assert.deepEqual(nativeOfferAmountIssues(pair, 10n ** 15n, 10n ** 18n).map(issue => [issue.side, issue.reason]), [['utxo', 'too-large'], ['privacy', 'too-large']]);
  assert.equal(nativeOfferAmountIssues(pair, 10n ** 15n, 10n ** 9n)[0]!.message, 'The LTC amount is too large. Enter less than 10000000 LTC.');
});
test('amount text trims trailing zeros and sats appear only for Bitcoin-style coins', () => {
  assert.equal(swapAmountText(110000n, 'ltc'), '0.0011'); assert.equal(swapAmountText(11000000000n, 'wow'), '0.11');
  assert.equal(swapAmountText(100000000n, 'btc'), '1'); assert.equal(swapAmountText(0n, 'xmr'), '0');
  assert.equal(swapAmountLabel(1234567n, 'btc'), '0.01234567 BTC (1,234,567 sats)'); assert.equal(swapAmountLabel(11000000000n, 'wow'), '0.11 WOW');
  assert.equal(swapMinimumHint('btc'), 'Minimum: more than 0.001 BTC (100,000 sats)'); assert.equal(swapMinimumHint('xmr'), 'Minimum: more than 0.001 XMR');
});

test('draft guidance distinguishes the proposed exclusive floors from tagged admission', () => {
  const pair = nativePairFromAssets('ltc', 'wow');
  const ltc = 1_000_000n, wow = 100_000_000_000n;
  assert.ok(nativeOfferAmountsAccepted(pair, 110000n, 11000000000n));
  assert.match(swapPeerMinimumHint(pair, ltc, wow)!, /0\.01 LTC.*1 WOW/);
  assert.doesNotMatch(swapPeerMinimumHint(pair, ltc + 1n, wow)!, /LTC/);
  assert.doesNotMatch(swapPeerMinimumHint(pair, ltc, wow + 1n)!, /WOW/);
  assert.equal(swapPeerMinimumHint(pair, ltc + 1n, wow + 1n), null);
  const btc = nativePairFromAssets('btc','xmr');
  assert.equal(swapPeerMinimumHint(btc, 100001n, 1000000001n), null);
  assert.equal(nativeOfferAmountsAccepted(btc, 10000n + 1n, 1000000001n), false);
});
