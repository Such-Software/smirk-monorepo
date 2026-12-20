import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grinChainStatus } from '../grin-history';
import type { GrinTxJournalEntry } from '../grin-tx-journal';

const route = { backendUrl: 'https://wallet.example', apiStyle: 'flat' as const };
const entry: GrinTxJournalEntry = { slateId: 's', direction: 'send', amountNanogrin: 1,
  kernelExcess: '08' + '11'.repeat(32), status: 'finalized', origin: route, createdAt: 0 };

test('inclusion, absence after reorg, read failure and later re-mining', async () => {
  const record = { ...entry };
  let seen = 0;
  const read = (height: number | null, tip: number) => grinChainStatus(record, route,
    async excess => { assert.equal(excess, entry.kernelExcess); return { kernel_height: height, tip_height: tip, search_start_height: 0 }; },
    async height => { seen++; record.lastMinedHeight = height; });
  assert.equal(await read(null, 10), 'No kernel found in blocks 0–10');
  assert.equal(await read(9, 10), '2 confirmations · block 9');
  assert.equal(await read(null, 10), 'Previously mined at block 9 · inclusion no longer verified');
  assert.equal(await read(12, 10), 'Confirmation unavailable');
  assert.equal(await grinChainStatus(record, route, async () => { throw Error(); }, async () => {}), 'Confirmation unavailable');
  assert.equal(await read(13, 13), '1 confirmation · block 13');
  assert.equal(seen, 2);
});

test('unscoped, invalid, cancelled and differently routed records stay local', async () => {
  const { origin, ...unscoped } = entry;
  let calls = 0;
  const lookup = async () => { calls++; return undefined; };
  const remember = async () => {};
  assert.equal(await grinChainStatus(unscoped, route, lookup, remember), 'Confirmation unknown');
  assert.equal(await grinChainStatus({ ...entry, kernelExcess: '' }, route, lookup, remember), 'Confirmation unknown');
  assert.equal(await grinChainStatus({ ...entry, status: 'cancelled' }, route, lookup, remember), undefined);
  assert.match((await grinChainStatus(entry, { ...route, apiStyle: 'namespaced' }, lookup, remember))!, /original backend/);
  assert.equal(calls, 0);
});

test('a recent-block search cannot rule out an older confirmed kernel', async () => {
  assert.match((await grinChainStatus(entry, route,
    async () => ({ kernel_height: null, tip_height: 3000, search_start_height: 1600 }),
    async () => {}))!, /Confirmation unknown/);
});
