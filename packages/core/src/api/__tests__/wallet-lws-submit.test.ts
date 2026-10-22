import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ApiClient, ApiResponse, WalletApiStyle } from '../client';
import { createWalletLwsMethods } from '../wallet-lws';

function fixture(style: WalletApiStyle, response: ApiResponse<unknown>) {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const client = {
    getWalletApiStyle: () => style,
    async request(path: string, init: { method: string; body: string }) {
      calls.push({ path, method: init.method, body: JSON.parse(init.body) });
      return response;
    },
  } as unknown as ApiClient;
  return { methods: createWalletLwsMethods(client), calls };
}

for (const asset of ['xmr', 'wow'] as const) {
  test(`${asset} namespaced submission normalizes the backend acknowledgement`, async () => {
    const { methods, calls } = fixture('namespaced', { data: { ok: true }, status: 200 });
    const result = await methods.submitLwsTx(asset, 'deadbeef');
    assert.equal(result.error, undefined);
    assert.equal(result.data?.success, true);
    assert.equal(result.data?.status, 'OK');
    assert.equal(result.status, 200);
    assert.deepEqual(calls, [{ path: '/wallet/lws/submit_tx', method: 'POST', body: { asset, tx_hex: 'deadbeef' } }]);
  });
}

test('namespaced submission requires an explicit positive acknowledgement', async () => {
  for (const data of [undefined, null, {}, { ok: false }, { ok: 'true' }, { success: true }, { status: 'OK' }]) {
    const { methods, calls } = fixture('namespaced', { data, status: 200 });
    const result = await methods.submitLwsTx('wow', 'deadbeef');
    assert.ok(result.error);
    assert.equal(result.data, undefined);
    assert.equal(result.status, 200);
    assert.equal(calls.length, 1, 'a missing acknowledgement never triggers another submission');
  }
});

test('backend rejection preserves error metadata and never becomes success', async () => {
  const response = { error: 'Node unavailable', status: 503, code: 'UPSTREAM_UNAVAILABLE', data: { ok: true } };
  const { methods, calls } = fixture('namespaced', response);
  const result = await methods.submitLwsTx('wow', 'deadbeef');
  assert.equal(result.error, response.error);
  assert.equal(result.status, response.status);
  assert.equal(result.code, response.code);
  assert.equal(result.data, undefined);
  assert.equal(calls.length, 1);
});

test('legacy submission retains its response and route', async () => {
  const response = { data: { success: true, status: 'OK' }, status: 200 };
  const { methods, calls } = fixture('flat', response);
  assert.deepEqual(await methods.submitLwsTx('xmr', 'deadbeef'), response);
  assert.deepEqual(calls, [{ path: '/wallet/lws/submit', method: 'POST', body: { asset: 'xmr', tx_hex: 'deadbeef' } }]);
});
