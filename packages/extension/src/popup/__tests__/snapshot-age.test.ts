import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SessionStateStore, type Balances } from '@smirk/core';

test('cached amounts retain independent ages, failures and wallet scope on reopen', async () => {
  const data: Record<string, unknown> = {};
  const area = { get: async () => structuredClone(data), set: async (values: object) => {
    Object.assign(data, structuredClone(values));
  } };
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    storage: { local: area, session: area, onChanged: { addListener() {}, removeListener() {} } },
  } });
  const { readBalanceSnapshot, writeBalanceSnapshot } = await import('../balance-snapshot');
  const { storage, store } = await import('../singletons');
  const now = Date.now() - 1000;
  const zero = { confirmed: 0n, pending: 0n, observedAt: now };
  const rows: Balances = { btc: zero, ltc: { ...zero, stale:true, observedAt: now - 601000 },
    wow: { ...zero, confirmed: 150n, stale: true, observedAt: now - 12000 },
    xmr: { ...zero, error: 'offline' }, grin: {confirmed: 0n, pending: 0n} };
  await writeBalanceSnapshot('one', 'server', rows, null);
  assert.equal(await readBalanceSnapshot('two', 'server'), null);
  assert.equal(await readBalanceSnapshot('one', 'elsewhere'), null);
  const cached = await readBalanceSnapshot('one', 'server');
  assert.equal(cached?.cachedAt, now);
  assert.equal(cached?.balances.wow.confirmed, 150n);
  assert.equal(cached?.balances.wow.stale, true);
  assert.equal(cached?.balances.wow.observedAt, now - 12000);
  assert.equal(cached?.balances.ltc.error, 'Balance expired');
  assert.equal(cached?.balances.grin.error, 'Not observed');
  assert.equal(cached?.balances.btc.confirmed, 0n);
  for (const b of Object.values(rows)) b.observedAt = now - 601000;
  await writeBalanceSnapshot('one', 'server', rows, null);
  assert.equal(await readBalanceSnapshot('one','server'), null);
  for (const denomination of ['Off', 'XMR']) {
    await store.update(s => { s.ui.denomination = denomination; s.ui.balanceHidden = true; });
    const reopened = await new SessionStateStore(storage).load();
    assert.equal(reopened.ui.denomination, denomination);
    assert.equal(reopened.ui.balanceHidden, true);
  }
});
