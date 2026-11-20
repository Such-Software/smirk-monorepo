import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {canonicalBytes, hash, pairScope} from './native-p8-live-policy.mjs';
import {savePrivateP8StockViews} from './native-p8-stock-view.mjs';

function fixture(t, pairId) {
  const out = mkdtempSync(join(tmpdir(), 'smirk-p8-stock-view-'));
  t.after(() => rmSync(out, {recursive: true, force: true}));
  const case32 = 'c'.repeat(64);
  const offerId28 = 'a'.repeat(56);
  const bidId28 = 'b'.repeat(56);
  const observedAt = 1700000000;
  const review = {pairId, case32, out, offer: {offerId28}, validUntil: (observedAt + 120) * 1000};
  const privacyLock = {
    schema: 1, phase: 'bid-status', case32,
    sourceCommit: 'd9313b20fc131251b50a4cf1cbcabeefbb006656',
    protocol: 8, pairId, direction: pairScope(pairId).direction, offerId28, bidId28,
    observedAt, stateUpdatedAt: observedAt, bidState: 11, privacyLockObserved: true,
    completed: false, confirmationDepth: null, stockAssertionOnly: true,
    financialAuthority: false, settlementVerified: false,
  };
  const completed = {...privacyLock, bidState: 8, completed: true, observedAt: observedAt + 60};
  const completion = {
    offerId28, bidId28, utxoFundingTxid32: 'd'.repeat(64),
    stockStatusSha256: hash(canonicalBytes(completed)),
  };
  return {review, completion, privacyLock, completed};
}

for (const [pairId, label] of [['ltc-wow', 'LTC / WOW'], ['btc-xmr', 'BTC / XMR']]) {
  test(`renders only same-case peer status for ${pairId}`, t => {
    const input = fixture(t, pairId);
    savePrivateP8StockViews(input);
    const out = join(input.review.out, 'stock-status');
    const result = JSON.parse(readFileSync(join(out, 'observations.json'), 'utf8'));
    assert.equal(result.fundingTxid32, input.completion.utxoFundingTxid32);
    assert.deepEqual(result.frames.map(frame => frame.observedAt),
      [input.privacyLock.observedAt, input.completed.observedAt]);
    for (const frame of result.frames) {
      const html = readFileSync(join(out, frame.file), 'utf8');
      assert.equal(hash(Buffer.from(html)), frame.htmlSha256);
      assert.ok(html.includes(label));
      assert.ok(html.includes("default-src 'none'"));
      assert.doesNotMatch(html, /<script|<form|https?:/);
      assert.ok(!html.includes(result.bidId28));
    }
    assert.throws(() => savePrivateP8StockViews(input), {code: 'EEXIST'});
  });
}

test('refuses unexpected fields or a mismatched case before creating output', t => {
  const input = fixture(t, 'ltc-wow');
  for (const privacyLock of [
    {...input.privacyLock, privateMaterial: 'private sentinel'},
    {...input.privacyLock, bidId28: 'a'.repeat(56)},
    {...input.privacyLock, observedAt: input.completed.observedAt + 1},
    {...input.privacyLock, settlementVerified: true},
  ]) {
    assert.throws(() => savePrivateP8StockViews({...input, privacyLock}), /p8-stock-view-/);
    assert.deepEqual(readdirSync(input.review.out), []);
  }
});

test('an already completed first observation yields one completed view', t => {
  const input = fixture(t, 'btc-xmr');
  savePrivateP8StockViews({...input, privacyLock: input.completed});
  const out = join(input.review.out, 'stock-status');
  assert.ok(existsSync(join(out, 'completed.html')));
  assert.ok(!existsSync(join(out, 'privacy-lock.html')));
});
