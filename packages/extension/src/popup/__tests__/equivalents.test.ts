import { test } from 'node:test';
import assert from 'node:assert/strict';
import { available, equivalent, displayUnit, units } from '../equivalents';

const prices = { quotedAt: Date.now(), btc: 50000, ltc: 50, xmr: 250, wow: null, grin: 0 };
test('off and unknown units never expose a USD fallback', () => {
  for (const unit of ['Off', displayUnit('not-supported')]) {
    assert.equal(equivalent(unit, prices, [['btc', 123n]]), null);
  }
  for (const unit of ['USD', 'BTC', 'XMR', 'WOW', 'GRIN', 'LTC', 'Off']) assert.ok(units.includes(unit));
});
test('cross rates, mixed totals and tiny amounts', () => {
  assert.equal(equivalent('BTC', prices, [['xmr', 1000000000000n]]), '0.005 BTC');
  assert.equal(equivalent('XMR', prices, [['btc', 100000000n], ['xmr', 1000000000000n]]), '201 XMR');
  assert.equal(equivalent('USD', prices, [['btc', 1n]]), '<$0.01');
  assert.equal(equivalent('BTC', null, [['btc', 1n]]), '0.00000001 BTC');
});
test('missing coin, zero denominator and stale quote cannot become a partial total', () => {
  assert.equal(equivalent('USD', prices, [['btc', 1n], ['wow', 1n]]), null);
  assert.equal(equivalent('GRIN', prices, [['btc', 1n]]), null);
  assert.equal(equivalent('USD', { ...prices, quotedAt: 1 }, [['btc', 1n]]), null);
  assert.equal(equivalent('USD', prices, [['btc', 0n], ['wow', 0n]]), '$0.00');
});
test('a measured zero is distinct from an unfinished or failed read', () => {
  const b = { confirmed: 0n, pending: 0n, observedAt: Date.now() };
  assert.equal(available(b), true);
  assert.equal(available(undefined), false);
  assert.equal(available({ ...b, error: 'offline' }), false);
  assert.equal(available({ ...b, stale: true }), false);
  assert.equal(available({ ...b, observedAt: 1 }), false);
});

test('XMR portfolio and row estimates use at most three decimals', () => {
  const rates = { ...prices, btc: 80000, ltc: 80, xmr: 380, wow: 0.05, grin: 0.125 };
  const wallet = [
    ['btc', 835000n], ['ltc', 55000000n], ['xmr', 250000000000n],
    ['wow', 42000000000000n], ['grin', 16000000000n],
  ] as const;
  assert.equal(equivalent('XMR', rates, wallet, false), '2.184');
  assert.deepEqual(wallet.map(row => equivalent('XMR', rates, [row])),
    ['1.758 XMR', '0.116 XMR', '0.25 XMR', '0.055 XMR', '0.005 XMR']);
  assert.equal(equivalent('XMR', null, [['xmr', 1n]]), '<0.001 XMR');
  assert.equal(equivalent('XMR', null, [['xmr', 999999999n]], false), '<0.001');
  assert.equal(equivalent('XMR', null, [['xmr', 1000000000n]]), '0.001 XMR');
  assert.equal(equivalent('XMR', null, [['xmr', 0n]]), '0 XMR');
});
