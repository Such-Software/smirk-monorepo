import './_chrome-stub';
import assert from 'node:assert/strict';
import test from 'node:test';
import { bytesToHex } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { api, deriveBip84AccountXpub, type UnlockedWallet, type WalletKeystore } from '@smirk/core';
import { eigenCheckpointReader, installEigenCheckpointReader } from '../eigenswap-checkpoint';
import { installEigenSetup, submitEigenSetup } from '../eigenswap-setup';

const genesis = '01000000' + '00'.repeat(32) +
  '3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a' +
  '29ab5f49ffff001d1dac2b7c';

test('Desktop preflight reaches the actual bounded transport before reserving a swap ID', async t => {
  const seed = new Uint8Array(64).fill(0x45);
  const wallet = {
    seed, fingerprint:bytesToHex(sha256(sha256(seed))),
    keys:{btc:{accountXpub:deriveBip84AccountXpub(seed, 0)}},
    addresses:{btc:'fixture-refund',xmr:'fixture-payout'},
  } as unknown as UnlockedWallet;
  const owner = {assertUnlockedWallet() {}} as WalletKeystore;
  const original = globalThis.fetch, url = api.getBaseUrl(), style = api.getWalletApiStyle();
  t.after(() => { globalThis.fetch = original; api.setBaseUrl(url); api.setWalletApiStyle(style); });
  api.setBaseUrl('https://wallet.invalid/api/v1');
  api.setWalletApiStyle('namespaced');
  installEigenCheckpointReader(async () => { throw Error('Unexpected native request'); });
  const reader = eigenCheckpointReader(owner, wallet)!;
  const run = (signal = new AbortController().signal) => reader.walletSetupTerms('01'.repeat(16),signal,'Mainnet');
  const paths:string[] = [];
  let header = genesis, status = 200;
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    paths.push(path);
    if (path === '/api/v1/wallet/btc/header') {
      assert.equal(init?.body, '{"height":0}');
      assert.equal(init?.redirect,'error');
      assert.equal(init?.cache,'no-store');
      return Response.json({height:0,header},{status});
    }
    if (path === '/api/v1/wallet/heights') {
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.cache, 'no-store');
      return Response.json({btc:981101, xmr:3833029});
    }
    if (path === '/api/v1/wallet/utxo/fee') return Response.json({asset:'btc',sat_per_vb:1.25});
    throw Error('Unexpected route');
  };
  const result = await run();
  result.checkpointKey.fill(0);
  assert.equal(result.tipHeight,981101);
  assert.equal(result.restoreHeight,3833029);
  assert.equal(result.ratePerKvb,1250);
  assert.equal(paths[0],'/api/v1/wallet/btc/header');
  assert.ok(paths.includes('/api/v1/wallet/heights'));
  // Follow the exact Review swap path up to (but never into) native setup.
  let handoffs = 0;
  installEigenSetup(async order => {
    handoffs++;
    assert.equal(order.amount, 20728);
    assert.equal(order.feeCap, 500);
    assert.equal(order.minXmr, 23500441030);
    assert.equal(order.ratePerKvb, 1250);
    assert.equal(order.restoreHeight, 3833029);
    throw Error('Stopped at native boundary');
  });
  const review = () => submitEigenSetup(reader, 'offline', 'fixture', {
    makerPeer: 'fixture', priceSatPerXmr: '882026', minSat: '10000', maxSat: '7100000', depositRatio: '0',
  }, 20728, 500, new AbortController().signal, async () => false);
  await assert.rejects(review(), /Stopped at native boundary/);
  assert.equal(handoffs, 1);
  paths.length = 0;
  header = '00'.repeat(80);
  await assert.rejects(review(), /different chain/);
  header = 'ff';
  await assert.rejects(review(), /could not verify|unavailable/i);
  status = 503;
  await assert.rejects(review(), /could not verify|unavailable/i);
  assert.equal(handoffs, 1);
  assert.deepEqual(paths, Array(3).fill('/api/v1/wallet/btc/header'));
  await assert.rejects(run(AbortSignal.abort()));
  assert.equal(paths.length,3);
});
