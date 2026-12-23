import './_chrome-stub';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InMemoryStorage, type BackendCapabilities, type UnlockedWallet } from '@smirk/core';
import { CoordinatedReceiveIndex } from '../receive-coordination';
import { receiveFallback, receiveLabel } from '../receive-history';

const scope = crypto.randomUUID(), other = crypto.randomUUID();
const backendUrl = 'https://fixture.invalid/api/v1';
const current = () => {};
const fallback = async () => 0;
const assets = ['btc','ltc','xmr','wow'] as const;

for (const asset of assets) test(asset + ' local history survives upgrade, records sparse grants and protects against allocator changes', async () => {
  const max = asset === 'btc' || asset === 'ltc' ? 999 : 199;
  const storage = new InMemoryStorage();
  const book = new CoordinatedReceiveIndex(storage,'wallet',asset);
  const key = 'smirk:receive-coordination:v1:wallet:' + asset;
  await storage.set(key,{version:1,index:4});
  assert.deepEqual(await book.history(fallback),[{index:4}]);
  const caps = {chains:{[asset]:{enabled:true}},receive:{[asset]:{
    allocation_version:1,allocation_scope:scope,allocation_max_index:max,
    activity_multi:true,max_addresses:32,version:1,max_minor:199,
  }}} as BackendCapabilities;
  assert.equal(receiveFallback(caps,asset,{index:4}),undefined);
  const options = {scope,max,backendUrl,assertCurrent:current,readLegacy:fallback,
    reserve:async()=>({allocation_scope:scope,max_index:max,asset,index:9,version:2})};
  await assert.rejects(book.allocate({...options,reserve:async()=>{throw Error('lost');}}),/lost/);
  assert.deepEqual(await book.history(fallback),[{index:4}]);
  await book.allocate(options);
  assert.deepEqual(await book.history(fallback),[{index:4},{index:9,scope}]);
  let touched = false;
  await assert.rejects(book.allocate({...options,scope:other,reserve:async()=>{touched=true;return options.reserve();}}),/another allocator/);
  assert.equal(touched,false);
  assert.ok(receiveFallback(caps,asset,{index:9,scope:other}));
  assert.match(receiveFallback(undefined,asset,{index:4})!, /unknown/);
  assert.match(receiveFallback({...caps,receive:{}},asset,{index:4})!, /original server/);
  assert.equal(receiveFallback(caps,asset,{index:9,scope}),undefined);
  assert.equal(receiveFallback(undefined,asset,{index:0}),undefined);
  const updated = new CoordinatedReceiveIndex(storage,'wallet',asset);
  await updated.allocate({...options,reserve:async()=>({...await options.reserve(),index:14})});
  assert.deepEqual(await updated.history(fallback),[{index:4},{index:9,scope},{index:14,scope}]);
  await storage.set(key,{version:1,index:9,issued:[{index:14,scope},{index:9,scope}]});
  await assert.rejects(updated.history(fallback),/unreadable/);
});

test('receive labels are local ciphertext, bound to each address and refuse stale writes or locked wallets', async () => {
  const wallet = {fingerprint:'fixture',keys:{btc:{privateKey:crypto.getRandomValues(new Uint8Array(32))}}} as UnlockedWallet;
  let unlocked = true;
  const check = () => {if (!unlocked) throw Error('Locked');};
  const a = receiveLabel(wallet,'btc',9,check);
  const b = receiveLabel(wallet,'ltc',9,check);
  const c = receiveLabel(wallet,'btc',5,check);
  assert.equal(await a.read(),'');
  await a.save('Studio sales','');
  assert.equal(await a.read(),'Studio sales');
  const all = await chrome.storage.local.get(null);
  assert.ok(!JSON.stringify(all).includes('Studio sales'));
  const cipher = all['smirk:receive-label:v1:fixture:btc:9'];
  assert.equal(typeof cipher,'string');
  await chrome.storage.local.set({'smirk:receive-label:v1:fixture:ltc:9':cipher,'smirk:receive-label:v1:fixture:btc:5':cipher});
  await assert.rejects(b.read());
  await assert.rejects(c.read());
  await assert.rejects(a.save('Another name',''),/changed/);
  await assert.rejects(a.save('invalid\nlabel','Studio sales'),/invalid/i);
  await a.save('','Studio sales');
  assert.equal(await a.read(),'');
  unlocked = false;
  await assert.rejects(a.save('My address',''),/Locked/);
  await assert.rejects(a.read(),/Locked/);
});
