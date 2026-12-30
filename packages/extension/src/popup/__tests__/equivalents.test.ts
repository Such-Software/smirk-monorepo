import { test } from 'node:test';
import assert from 'node:assert/strict';
import { available, balanceState, equivalent, displayUnit, homeTotal, homeTotalLabel, units } from '../equivalents';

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

test('a coin the server is still scanning reads as scanning, not as broken', () => {
  const now = Date.now();
  const good = { confirmed: 5n, pending: 0n, observedAt: now };
  assert.equal(balanceState(good), 'observed');
  assert.equal(balanceState(good, true), 'last-known');
  assert.equal(balanceState({ ...good, stale: true }), 'last-known');
  assert.equal(balanceState({ ...good, observedAt: now - 11 * 60_000 }), 'last-known');
  assert.equal(balanceState({ confirmed: 0n, pending: 0n, error: 'offline' }), 'unknown');
  assert.equal(balanceState({ confirmed: 0n, pending: 0n }), 'unknown');
  assert.equal(balanceState(undefined), 'unknown');
  // The server said "still reading your history", with and without a progress figure.
  assert.equal(balanceState({ confirmed: 0n, pending: 0n, error: 'scanning', syncing: true }), 'scanning');
  assert.equal(balanceState({ confirmed: 0n, pending: 0n, error: 'scanning',
    scanProgress: { scannedHeight: 1, blockchainHeight: 2, fraction: 0.5 } }), 'scanning');
});

test('the Home total adds the rows that show a number and names the ones that do not', () => {
  const now = Date.now();
  const row = (id: string, balance: Parameters<typeof balanceState>[0]) =>
    ({ id, ticker: id.toUpperCase(), balance });
  const ltc = row('ltc', { confirmed: 1090000n, pending: 0n, observedAt: now });
  const xmr = row('xmr', { confirmed: 7800000000n, pending: 0n, observedAt: now, stale: true });
  const grin = row('grin', { confirmed: 0n, pending: 0n, error: 'scanning', syncing: true });
  const wow = row('wow', { confirmed: 0n, pending: 0n, error: 'offline' });

  const all = homeTotal([ltc, xmr, grin]);
  assert.deepEqual(all.amounts, [['ltc', 1090000n], ['xmr', 7800000000n]]);
  assert.deepEqual(all.without, ['GRIN']);
  assert.equal(all.lastKnown, true);
  assert.equal(homeTotalLabel('USD', true, false, all), 'USD · last known · without GRIN');

  assert.equal(homeTotalLabel('USD', true, false, homeTotal([ltc])), 'USD');
  assert.equal(homeTotalLabel('USD', true, false, homeTotal([ltc, grin])), 'USD · without GRIN');
  assert.equal(homeTotalLabel('USD', true, false, homeTotal([ltc], true)), 'USD · last known');
  assert.equal(homeTotalLabel('USD', true, false, homeTotal([ltc, grin, wow, row('btc', undefined)])),
    'USD · without 3 coins');

  // No row has a number: there is no total to show, and the label says so.
  const none = homeTotal([grin, wow]);
  assert.deepEqual(none.amounts, []);
  assert.equal(equivalent('USD', prices, none.amounts, false), null);
  assert.equal(homeTotalLabel('USD', false, false, none), 'USD total unavailable');
  assert.equal(homeTotalLabel('USD', false, true, none), 'Updating USD');
});
