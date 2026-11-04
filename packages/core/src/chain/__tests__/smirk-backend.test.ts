/**
 * The default chain providers must be pure delegators: each method forwards to
 * the exact api.* method (preserving retry policy + response envelope), and the
 * two synthesised reads (getHeight, estimateFee) wrap existing data. These tests
 * lock that in so a reroute (later PRs) is provably behaviour-identical.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SmirkGrinProvider, SmirkLwsProvider, SmirkUtxoProvider } from '../smirk-backend';
import { createChainProviders } from '../registry';
import type { SmirkApi } from '../../api';

interface Call {
  method: string;
  args: unknown[];
}

function mockApi(): { api: SmirkApi; calls: Call[] } {
  const calls: Call[] = [];
  const ok = (data: unknown) => ({ data, status: 200 });
  const stub =
    (method: string, ret: unknown) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
      return Promise.resolve(ret);
    };
  const api = {
    // utxo
    getUtxoBalance: stub('getUtxoBalance', ok({ asset: 'btc', address: 'a', confirmed: 1, unconfirmed: 0, total: 1 })),
    getUtxos: stub('getUtxos', ok({ asset: 'btc', address: 'a', utxos: [] })),
    broadcastTx: stub('broadcastTx', ok({ asset: 'btc', txid: 'tx1' })),
    getHistory: stub('getHistory', ok({ asset: 'btc', address: 'a', transactions: [] })),
    estimateFee: stub('estimateFee', ok({ asset: 'btc', fast: 3, normal: 2, slow: 1 })),
    getBlockchainHeights: stub('getBlockchainHeights', ok({ btc: 100, ltc: 200, xmr: null, wow: null, grin: 50 })),
    // lws
    getLwsBalance: stub('getLwsBalance', ok({ total_received: 0, locked_balance: 0, pending_balance: 0, transaction_count: 0, blockchain_height: 0, start_height: 0, scanned_height: 0, spent_outputs: [] })),
    getUnspentOuts: stub('getUnspentOuts', ok({ outputs: [], per_byte_fee: 1, fee_mask: 1 })),
    submitLwsTx: stub('submitLwsTx', ok({ success: true, status: 'ok' })),
    getLwsHistory: stub('getLwsHistory', ok({ asset: 'xmr', transactions: [], scanned_height: 0, blockchain_height: 0 })),
    getRandomOuts: stub('getRandomOuts', ok({ outputs: [] })),
    registerLws: stub('registerLws', ok({ success: true, message: 'ok' })),
    deactivateLws: stub('deactivateLws', ok({ success: true, message: 'ok' })),
    // grin (non-custodial: scan + broadcast only)
    scanGrin: stub('scanGrin', ok({ outputs: [], total_balance: 0, last_pmmr_index: 0 })),
    broadcastGrinTransaction: stub('broadcastGrinTransaction', ok({ success: true })),
  } as unknown as SmirkApi;
  return { api, calls };
}

test('utxo provider delegates to the exact api methods and passes results through', async () => {
  const { api, calls } = mockApi();
  const p = new SmirkUtxoProvider('btc', api);
  const bal = await p.getBalance('addr1');
  await p.listOutputs('addr1');
  await p.broadcast('deadbeef');
  await p.getHistory('addr1');
  assert.deepEqual(
    calls.map((c) => c.method),
    ['getUtxoBalance', 'getUtxos', 'broadcastTx', 'getHistory'],
  );
  assert.deepEqual(calls[0].args, ['btc', 'addr1']); // asset threaded through
  assert.deepEqual(calls[2].args, ['btc', 'deadbeef']);
  assert.equal(bal.data?.total, 1); // pure passthrough of the envelope
});

test('utxo estimateFee maps the endpoint to the rate-estimate model', async () => {
  const { api } = mockApi();
  const r = await new SmirkUtxoProvider('ltc', api).estimateFee();
  assert.deepEqual(r.data, { model: 'rate-estimate', fast: 3, normal: 2, slow: 1 });
});

test('getHeight selects this chain from the shared heights map', async () => {
  const { api } = mockApi();
  assert.equal((await new SmirkUtxoProvider('btc', api).getHeight()).data?.height, 100);
  assert.equal((await new SmirkGrinProvider(api).getHeight()).data?.height, 50);
  assert.equal((await new SmirkLwsProvider('xmr', api).getHeight()).data?.height, null);
});

test('lws provider delegates with asset + view key, declares param-derived fee', async () => {
  const { api, calls } = mockApi();
  const p = new SmirkLwsProvider('xmr', api);
  await p.getBalance('addr', 'vk');
  await p.registerAccount('user1', 'addr', 'vk', 12345);
  assert.deepEqual(calls[0], { method: 'getLwsBalance', args: ['xmr', 'addr', 'vk'] });
  assert.deepEqual(calls[1], { method: 'registerLws', args: ['user1', 'xmr', 'addr', 'vk', 12345] });
  assert.deepEqual((await p.estimateFee()).data, { model: 'param-derived' });
});

test('grin provider delegates scan + broadcast, declares formula fee', async () => {
  const { api, calls } = mockApi();
  const p = new SmirkGrinProvider(api);
  await p.scan({ rewindHash: 'rh' });
  await p.broadcast({ tx: {} });
  assert.deepEqual(
    calls.map((c) => c.method),
    ['scanGrin', 'broadcastGrinTransaction'],
  );
  assert.deepEqual(calls[0]?.args, [{ rewindHash: 'rh' }]);
  assert.deepEqual((await p.estimateFee()).data, { model: 'formula' });
});

test('capabilities reflect each chain model', () => {
  const { api } = mockApi();
  assert.equal(new SmirkUtxoProvider('btc', api).capabilities.model, 'utxo');
  assert.equal(new SmirkLwsProvider('wow', api).capabilities.requiresViewKey, true);
  assert.equal(new SmirkGrinProvider(api).capabilities.hasRecoveryScan, true);
});

test('registry returns per-chain providers and supports server-options swaps', () => {
  const { api } = mockApi();
  const reg = createChainProviders(api);
  assert.equal(reg.utxo('btc').asset, 'btc');
  assert.equal(reg.lws('xmr').asset, 'xmr');
  assert.equal(reg.grin().asset, 'grin');
  const custom = new SmirkUtxoProvider('btc', api);
  reg.setUtxo('btc', custom);
  assert.equal(reg.utxo('btc'), custom);
});

test('bounded UTXO reads forward options only when explicitly supplied', async () => {
  const { api, calls } = mockApi();
  const provider = new SmirkUtxoProvider('ltc', api);
  const options = { signal: new AbortController().signal, timeoutMs: 1000, maxResponseBytes: 4096 };
  await provider.listOutputs('public-address', options);
  await provider.getHistory('public-address', options);
  await provider.getHeight(options);
  assert.deepEqual(calls, [
    { method: 'getUtxos', args: ['ltc', 'public-address', options] },
    { method: 'getHistory', args: ['ltc', 'public-address', options] },
    { method: 'getBlockchainHeights', args: [options] },
  ]);
});

test('SDK registry epochs are independent, identity-based, and retain A to B to A changes', async () => {
  const { utxoProviderGeneration } = await import('../registry');
  const { api } = mockApi();
  const registry = createChainProviders(api);
  const original = registry.utxo('ltc');
  const start = utxoProviderGeneration(registry, 'ltc')!;
  registry.setUtxo('ltc', original);
  assert.equal(utxoProviderGeneration(registry, 'ltc'), start);
  registry.setUtxo('ltc', new SmirkUtxoProvider('ltc', api));
  assert.ok(utxoProviderGeneration(registry, 'ltc')! > start);
  const changed = utxoProviderGeneration(registry, 'ltc')!;
  registry.setUtxo('ltc', original);
  assert.ok(utxoProviderGeneration(registry, 'ltc')! > changed);
  assert.equal(utxoProviderGeneration(registry, 'btc'), 0);
  assert.equal(utxoProviderGeneration({ ...registry }, 'ltc'), undefined);
});

test('registry generations stay outside chain and core barrels while prior exports remain', async () => {
  const ts = (await import('typescript')).default;
  const { fileURLToPath } = await import('node:url');
  const { resolve } = await import('node:path');
  const coreRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const repositoryRoot = resolve(coreRoot, '../..');
  const source = (path: string) => resolve(coreRoot, 'src', path);
  const configPath = resolve(coreRoot, 'tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(config.error, undefined);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, coreRoot);
  const program = ts.createProgram([source('index.ts'), source('chain/index.ts'), source('chain/registry.ts')], {
    ...parsed.options, noEmit: true, baseUrl: repositoryRoot,
    paths: {
      '@smirk/assets': [resolve(repositoryRoot, 'packages/assets/src/index.ts')],
      '@smirk/core': [source('index.ts')],
      '@smirk/wasm': [resolve(repositoryRoot, 'packages/wasm/src/index.ts')],
    },
  });
  const checker = program.getTypeChecker();
  const exported = (path: string) => {
    const file = program.getSourceFile(source(path)); assert.ok(file);
    const symbol = checker.getSymbolAtLocation(file); assert.ok(symbol);
    return new Set(checker.getExportsOfModule(symbol).map(value => value.name));
  };
  const registry = exported('chain/registry.ts');
  const chain = exported('chain/index.ts');
  const core = exported('index.ts');
  for (const prior of ['createChainProviders', 'chainProviders', 'ChainProviderRegistry']) {
    assert.ok(registry.has(prior)); assert.ok(chain.has(prior)); assert.ok(core.has(prior));
  }
  assert.ok(registry.has('utxoProviderGeneration'));
  for (const barrel of [chain, core]) {
    assert.equal(barrel.has('utxoProviderGeneration'), false);
    assert.equal(barrel.has('observeLtcLock'), false);
  }
});


test('bounded LWS delegation appends original read scope only when present', async () => {
  const { api, calls } = mockApi();
  const provider = new SmirkLwsProvider('wow', api);
  const options = { signal: new AbortController().signal, timeoutMs: 1000, maxResponseBytes: 4096 };
  await provider.listOutputs('synthetic-address', 'synthetic-view');
  await provider.getRandomOutputs(21);
  await provider.broadcast('deadbeef');
  await provider.listOutputs('synthetic-address', 'synthetic-view', options);
  await provider.getRandomOutputs(21, options);
  await provider.broadcast('deadbeef', options);
  assert.deepEqual(calls, [
    { method: 'getUnspentOuts', args: ['wow', 'synthetic-address', 'synthetic-view'] },
    { method: 'getRandomOuts', args: ['wow', 21] },
    { method: 'submitLwsTx', args: ['wow', 'deadbeef'] },
    { method: 'getUnspentOuts', args: ['wow', 'synthetic-address', 'synthetic-view', options] },
    { method: 'getRandomOuts', args: ['wow', 21, options] },
    { method: 'submitLwsTx', args: ['wow', 'deadbeef', options] },
  ]);
});
