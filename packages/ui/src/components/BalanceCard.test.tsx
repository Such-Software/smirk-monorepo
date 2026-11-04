import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { BalanceCard } from './BalanceCard';

test('unrestored history renders its status instead of zero, cached amounts or fiat', () => {
  for (const amount of [0n, 12345678900n]) {
    const html = renderToString(h(BalanceCard, { assetId: 'wow', balanceAtomic: amount,
      unavailableLabel: 'Not restored', pendingAtomic: 100000000000n,
      lockedAtomic: 100000000000n, sendingAtomic: 100000000000n, fiatDisplay: '$123.45' }));
    const text = html.replace(/<[^>]+>/g, ' ');
    assert.match(text, /Not restored/);
    assert.doesNotMatch(text, /\b0\b|123\.45|pending|locked|sending/);
  }
});

test('ordinary balances retain numeric display', () => {
  const html = renderToString(h(BalanceCard, { assetId: 'wow', balanceAtomic: 0n }));
  assert.match(html.replace(/<[^>]+>/g, ' '), /\b0\b/);
  assert.doesNotMatch(html, /Not restored/);
});
