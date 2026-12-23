import './_chrome-stub';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api, InMemoryStorage, type BackendCapabilities } from '@smirk/core';
import { CoordinatedReceiveIndex, receiveAllocationPolicy, requestCoordinatedReceive } from '../receive-coordination';

const assets = ['btc', 'ltc', 'xmr', 'wow'] as const;
const backendUrl = 'https://receive-fixture.invalid/api/v1';
const scope = '0f73b8a0-f3ae-4db1-aceb-6c4bf948e301';
const assertCurrent = () => undefined;

for (const asset of assets) test(`${asset} two devices reserve independently and replay a lost reply with the original floor`, async () => {
  const max = asset === 'btc' || asset === 'ltc' ? 999 : 199;
  const firstStorage = new InMemoryStorage(), secondStorage = new InMemoryStorage();
  const first = new CoordinatedReceiveIndex(firstStorage, 'wallet', asset);
  const second = new CoordinatedReceiveIndex(secondStorage, 'wallet', asset);
  const ledger = new Map<string, { floor: number; issued: number }>();
  let loseReply = true;
  const requests: string[] = [];
  const reserve = async ({ requestId, localFloor }: { requestId: string; localFloor: number }) => {
    requests.push(requestId);
    let entry = ledger.get(requestId);
    if (entry) assert.equal(entry.floor, localFloor);
    else {
      entry = { floor: localFloor, issued: Math.max(localFloor, ...[...ledger.values()].map(row => row.issued)) + 1 };
      ledger.set(requestId, entry);
    }
    if (loseReply) { loseReply = false; throw new Error('lost acknowledgement'); }
    return { asset, version: 2, allocation_scope: scope, max_index: max, index: entry.issued };
  };
  const options = { backendUrl, scope, max, assertCurrent, readLegacy: async () => 0, reserve };
  const devices = await Promise.allSettled([first.allocate(options), second.allocate(options)]);
  assert.equal(devices[0]?.status, 'rejected');
  assert.deepEqual(devices[1], { status: 'fulfilled', value: 2 });
  assert.equal(await first.current(options.readLegacy), 0);
  const restarted = new CoordinatedReceiveIndex(firstStorage, 'wallet', asset);
  await assert.rejects(restarted.allocate({ ...options, backendUrl: 'https://another-fixture.invalid/api/v1' }), /pending on another allocator/);
  await assert.rejects(restarted.allocate({ ...options, scope: '9f73b8a0-f3ae-4db1-aceb-6c4bf948e301' }), /pending on another allocator/);
  assert.equal(await restarted.allocate({ ...options, readLegacy: async () => 7 }), 1);
  assert.equal(requests[2], requests[0]);
  assert.equal(ledger.size, 2);
  assert.equal(await second.current(options.readLegacy), 2);
});

test('only an enabled per-coin allocator version and a supported cap activate issuance', () => {
  const caps = {
    chains: { btc: { enabled: true }, ltc: { enabled: false }, xmr: { enabled: true }, wow: { enabled: true } },
    receive: {
      btc: { activity_multi: true, max_addresses: 32, allocation_version: 1, allocation_max_index: 999, allocation_scope: scope },
      ltc: { activity_multi: true, max_addresses: 32, allocation_version: 1, allocation_max_index: 999, allocation_scope: scope },
      xmr: { version: 1, max_minor: 199, allocation_version: 1, allocation_max_index: 200, allocation_scope: scope },
      wow: { version: 1, max_minor: 199 },
    },
  } as BackendCapabilities;
  assert.deepEqual(receiveAllocationPolicy(caps, 'btc'), {max:999,scope});
  assert.equal(receiveAllocationPolicy(caps, 'ltc'), undefined);
  assert.equal(receiveAllocationPolicy(caps, 'xmr'), undefined);
  assert.equal(receiveAllocationPolicy(caps, 'wow'), undefined);
});

test('gateway success cannot publish before the local scan book confirms the reservation', async () => {
  const issuer = new CoordinatedReceiveIndex(new InMemoryStorage(), 'wallet', 'btc');
  const opts = {
    backendUrl, scope, max: 999, assertCurrent, readLegacy: async () => 6,
    reserve: async () => ({ asset: 'btc', version: 2, allocation_scope: scope, max_index: 999, index: 26 }),
    registerLocally: async () => { throw new Error('Independent wallet scan gap refused the reservation'); },
  };
  await assert.rejects(issuer.allocate(opts), /scan gap/);
  assert.equal(await issuer.current(opts.readLegacy), 6);
});


test('an allocator response cannot substitute a different scope', async () => {
  const issuer = new CoordinatedReceiveIndex(new InMemoryStorage(), 'wallet', 'xmr');
  const options = {
    backendUrl, scope, max: 199, assertCurrent, readLegacy: async () => 12,
    reserve: async () => ({ asset: 'xmr', version: 2, allocation_scope: '9f73b8a0-f3ae-4db1-aceb-6c4bf948e301', max_index: 199, index: 13 }),
  };
  await assert.rejects(issuer.allocate(options), /invalid receive address reservation/);
  assert.equal(await issuer.current(options.readLegacy), 12);
  assert.equal(await issuer.allocate({ ...options, reserve: async () => ({ ...await options.reserve(), allocation_scope: scope }) }), 13);
});

test('a scanner catching up explains how to retry the same receive request', async t => {
  t.mock.method(api, 'request', async () => ({
    status: 503, code: 'SCAN_SYNCING', error: 'Scanner is catching up',
  }));
  const issuer = new CoordinatedReceiveIndex(new InMemoryStorage(), 'wallet', 'xmr');
  const options = {
    backendUrl, scope, max: 199, assertCurrent, readLegacy: async () => 0,
    reserve: (pending: Parameters<typeof requestCoordinatedReceive>[1]) =>
      requestCoordinatedReceive({ asset: 'xmr', address: 'fixture', view_key: 'fixture' }, pending),
  };
  await assert.rejects(issuer.allocate(options), /still scanning your wallet history/);
  assert.equal(await issuer.current(options.readLegacy), 0);
});

test('a grant overtaken by local history retires its request so the next press can advance', async () => {
  const issuer = new CoordinatedReceiveIndex(new InMemoryStorage(), 'wallet', 'btc');
  const requests: string[] = [];
  let localFloor = 0;
  const options = {
    backendUrl, scope, max: 999, assertCurrent, readLegacy: async () => localFloor,
    reserve: async (pending: { localFloor: number; requestId: string }) => {
      requests.push(pending.requestId);
      return { asset: 'btc', version: 2, allocation_scope: scope, max_index: 999, index: pending.localFloor + 1 };
    },
    registerLocally: async (index: number) => { localFloor = Math.max(3, localFloor); return index > localFloor; },
  };
  await assert.rejects(issuer.allocate(options), /history has passed/);
  assert.equal(await issuer.current(options.readLegacy), 0);
  assert.equal(await issuer.allocate(options), 4);
  assert.notEqual(requests[0], requests[1]);
});

test('both deployed allocation versions use scoped grants, unknown versions stay unavailable', () => {
  for (const asset of assets) {
    const max = asset === 'btc' || asset === 'ltc' ? 999 : 199;
    for (const version of [1, 2, 3, 0, undefined]) {
      const caps = {
        chains: { [asset]: { enabled: true } },
        receive: { [asset]: { allocation_version: version, allocation_scope: scope, allocation_max_index: max } },
      } as unknown as BackendCapabilities;
      assert.deepEqual(receiveAllocationPolicy(caps, asset),
        version === 1 || version === 2 ? { max, scope } : undefined);
    }
  }
});
