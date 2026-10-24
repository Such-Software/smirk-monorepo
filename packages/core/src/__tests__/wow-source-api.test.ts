import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ApiClient } from '../api/client';
import { createWalletLwsMethods, type WowSwapWatchRequest } from '../api/wallet-lws';
const hash = (label: string) => createHash('sha256').update(label).digest('hex');
const request = (): WowSwapWatchRequest => ({ preparation_digest: hash('synthetic-preparation'),
  address: 'W'.repeat(97), joint_view_key: hash('synthetic-view-fixture'), restore_origin: 10 });
const ack = (r: WowSwapWatchRequest) => ({ preparation_digest: r.preparation_digest,
  address: r.address, restore_origin: r.restore_origin, start_height: 10,
  scanned_height: 20, tip_height: 20, tip_hash: hash('synthetic-tip') });
const bounded = () => ({ signal: new AbortController().signal, timeoutMs: 1000, maxResponseBytes: 4096 });
function client() { const value = new ApiClient('https://source.invalid/api/v1');
  value.setWalletApiStyle('namespaced'); return value; }

test('WOW methods refuse unbounded and legacy requests before transport', async () => {
  const saved = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('unexpected transport'); };
  try {
    const api = client(); const methods = createWalletLwsMethods(api);
    assert.ok((await methods.registerWowSwapWatch(request())).error);
    assert.ok((await methods.getWowEvidence({ transaction: hash('synthetic-tx') })).error);
    api.setWalletApiStyle('flat');
    assert.ok((await methods.registerWowSwapWatch(request(), bounded())).error);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = saved; }
});
test('WOW watch requires bound positive readback and emits only fixed request fields', async () => {
  const saved = globalThis.fetch; const r = request(); let body: Record<string, unknown> = {};
  let reply: unknown = ack(r);
  globalThis.fetch = async (_url, options) => {
    assert.equal(options?.redirect, 'error'); assert.equal(options?.cache, 'no-store');
    body = JSON.parse(String(options?.body)); return new Response(JSON.stringify(reply)); };
  try {
    const methods = createWalletLwsMethods(client());
    assert.ok((await methods.registerWowSwapWatch(r, bounded())).data);
    assert.deepEqual(Object.keys(body).sort(), ['address', 'joint_view_key', 'preparation_digest', 'restore_origin']);
    for (const change of [{ preparation_digest: hash('other-case') }, { address: 'other-address' },
      { restore_origin: 11 }, { scanned_height: undefined }, { scanned_height: 9 },
      { tip_height: 19 }, { tip_hash: null }, { registration_id: null }]) {
      reply = { ...ack(r), ...change };
      assert.ok((await methods.registerWowSwapWatch(r, bounded())).error);
    }
  } finally { globalThis.fetch = saved; }
});
test('WOW bounded POST never retries ambiguous failure and refuses lost authority', async () => {
  const saved = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('untrusted error payload', { status: 503 }); };
  try {
    const methods = createWalletLwsMethods(client());
    const failed = await methods.registerWowSwapWatch(request(), bounded());
    assert.ok(failed.error); assert.ok(!failed.error.includes('untrusted error payload'));
    assert.equal(calls, 1);
    const revoked = await methods.registerWowSwapWatch(request(), { ...bounded(),
      assertCurrent: () => { throw new Error('fixture revoked'); } });
    assert.ok(revoked.error); assert.equal(calls, 1);
    assert.ok((await methods.getWowEvidence({ transaction: hash('synthetic-tx'), ring_indices: [1] }, bounded())).error);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = saved; }
});

test('WOW source rejects rounded u64 reports before native reserialization', async () => {
  const saved = globalThis.fetch;
  const source = { schema_version: 1, transaction: hash('synthetic-tx'), transaction_blob: '00',
    inclusion_height: 10, tip_height: 20, tip_hash: hash('synthetic-tip'),
    output_indices: [100], blocks: [{ height: 10, hash: hash('synthetic-block'), blob: '00' }],
    outputs: [{ global_index: 100, height: 10 }], ring: [] };
  let reply: unknown = source;
  globalThis.fetch = async () => new Response(JSON.stringify(reply));
  try {
    const methods = createWalletLwsMethods(client());
    const query = { transaction: source.transaction };
    assert.ok((await methods.getWowEvidence(query, bounded())).data);
    for (const delta of [{ tip_height: Number.MAX_SAFE_INTEGER + 1 },
      { output_indices: [Number.MAX_SAFE_INTEGER + 1] },
      { outputs: [{ global_index: Number.MAX_SAFE_INTEGER + 1, height: 10 }] },
      { blocks: [null] }, { ring: [null] }]) {
      reply = { ...source, ...delta };
      assert.ok((await methods.getWowEvidence(query, bounded())).error);
    }
  } finally { globalThis.fetch = saved; }
});
