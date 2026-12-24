import '../../extension/src/popup/__tests__/_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryStorage, UtxoAddressBook, type BackendCapabilities } from '@smirk/core';
import { CoordinatedReceiveIndex, type CoordinatedReceiveAsset as Coin } from '../../extension/src/popup/receive-coordination';
import { fromAtomic, toAtomic } from '../fixtures/live-send';
import { coins, examples, replay, requireAllocator, type Evidence } from './replay';

const scope = '0596bc83-d10a-4393-9a70-d1d018f26d37';
const recipient = 'empty-fixture';
const funded = 'a1'.repeat(32), returned = 'b2'.repeat(32);

async function rehearsal(coin: Coin): Promise<Evidence> {
  const utxo = coin === 'btc' || coin === 'ltc';
  const grant = {allocation_version:2, allocation_scope:scope, allocation_max_index:utxo ? 999 : 199};
  const capabilities = {
    chains:{[coin]:{enabled:true, network:'mainnet'}},
    restore:{planning:{version:1,privacy_view_key:true}},
    receive:{[coin]:utxo ? {...grant,activity_multi:true,max_addresses:32} : {...grant,version:1,max_minor:199}},
  } as unknown as BackendCapabilities;
  const policy = requireAllocator(capabilities,coin,scope);
  const grants = new Map<string,number>();
  async function issue(storage: InMemoryStorage) {
    const book = utxo ? new UtxoAddressBook(storage,recipient,coin) : undefined;
    const address = new CoordinatedReceiveIndex(storage,recipient,coin);
    const assertCurrent = () => { requireAllocator(capabilities,coin,scope); };
    return address.allocate({
      ...policy, backendUrl:'http://127.0.0.1:19742/api/v1', assertCurrent,
      readLegacy:async()=>book ? book.currentReceiveIndex() : 0,
      registerLocally:async index=>book ? book.recordAllocatedReceive(index,assertCurrent) : index <= 199,
      reserve:async ({requestId,localFloor}) => {
        if (!grants.has(requestId)) grants.set(requestId, Math.max(localFloor,...grants.values()) + 1);
        return {asset:coin,version:2,index:grants.get(requestId)!,max_index:policy.max,allocation_scope:scope};
      },
    });
  }
  const index = await issue(new InMemoryStorage());
  const nextIndex = await issue(new InMemoryStorage());
  assert.deepEqual([index,nextIndex],[1,2]);
  const amount = toAtomic(coin,examples[coin].amount);
  const fee = toAtomic(coin,examples[coin].feeCap);
  const input = utxo ? funded + ':0' : 'c3'.repeat(32);
  const displayed = coin + '-fixture-' + index, returnAddress = coin + '-fixture-source';
  function leg(txid:string, destination:string, amount:bigint) {
    const ticker = coin.toUpperCase();
    const message = 'Send ' + fromAtomic(coin,amount) + ' ' + ticker + ' to ' + destination +
      '\nMaximum network fee: ' + examples[coin].feeCap + ' ' + ticker +
      '\nTotal debit: ' + fromAtomic(coin,amount+fee) + ' ' + ticker;
    return {coin,txid,destination,amount,fee,message,confirmations:12,submissions:1};
  }
  const scan = (profile:string) => ({profile,wallet:recipient,capabilities:structuredClone(capabilities),
    complete:true,outputs:[{txid:funded,input,account:0,index,amount,unlocked:true}]});
  return {scope,recipient,grant:{index,primary:coin+'-fixture-0',displayed,derived:coin+'-fixture-1'},
    openingBalance:0n,returnAddress,funding:leg(funded,displayed,amount),before:scan('initial'),
    restored:scan('restored'),sweep:{...leg(returned,returnAddress,amount-fee),profile:'restored',inputs:[input]},
    returned:{txid:returned,credit:amount-fee,recipientRemainder:0n},nextIndex};
}

for (const coin of coins) {
  test(coin + ' synthetic only: independent grants and exact-output round trip', async () => {
    const e = await rehearsal(coin);
    replay(coin,e);
    const refuse = (mutate:(bad:Evidence)=>void, reason:RegExp) => {
      const bad = structuredClone(e);
      mutate(bad);
      assert.throws(()=>replay(coin,bad),reason);
    };
    refuse(b=>{delete b.before.capabilities.receive;},/allocator/);
    refuse(b=>{b.restored.capabilities.receive![coin]!.allocation_version=1;},/allocator/);
    refuse(b=>{b.restored.capabilities.receive![coin]!.allocation_scope='00000000-0000-0000-0000-000000000000';},/allocator/);
    refuse(b=>{b.restored.capabilities.chains[coin].network=null;},/network/);
    if (coin === 'btc' || coin === 'ltc') {
      refuse(b=>{b.before.capabilities.receive![coin]!.activity_multi=false;},/activity/);
    } else {
      refuse(b=>{delete b.before.capabilities.restore.planning;},/planning/);
      refuse(b=>{b.before.capabilities.receive![coin]!.max_minor=198;},/coverage/);
    }
    refuse(b=>{b.grant.displayed=b.grant.primary;},/destination/);
    refuse(b=>{b.grant.derived='unrelated';},/destination/);
    refuse(b=>{b.openingBalance=1n;},/empty/);
    refuse(b=>{b.funding.message+=' ';},/consent/);
    refuse(b=>{b.funding.submissions++;},/submission/);
    refuse(b=>{b.funding.confirmations=0;},/Unconfirmed/);
    refuse(b=>{b.before.outputs[0]!.unlocked=false;},/locked/);
    refuse(b=>{b.restored.profile=b.before.profile;},/separate/);
    refuse(b=>{b.restored.complete=false;},/Incomplete/);
    refuse(b=>{b.restored.outputs.push(b.before.outputs[0]!);},/ambiguous/);
    refuse(b=>{b.restored.outputs[0]!.account=1;},/receipt/);
    refuse(b=>{b.restored.outputs[0]!.index=0;},/receipt/);
    refuse(b=>{b.restored.outputs[0]!.txid=returned;},/receipt/);
    refuse(b=>{b.restored.outputs[0]!.input='';},/Unbound/);
    refuse(b=>{b.sweep.inputs=['different'];},/exact funded output/);
    refuse(b=>{b.sweep.inputs.push('additional');},/exact funded output/);
    refuse(b=>{b.sweep.fee++;},/fee mismatch/);
    refuse(b=>{b.sweep.amount--;},/fee mismatch/);
    refuse(b=>{b.sweep.destination=b.grant.primary;},/destination/);
    refuse(b=>{b.sweep.message=b.funding.message;},/consent/);
    refuse(b=>{b.sweep.submissions=0;},/submission/);
    refuse(b=>{b.returned.credit--;},/reconciled/);
    refuse(b=>{b.returned.recipientRemainder=1n;},/reconciled/);
    refuse(b=>{b.nextIndex=b.grant.index;},/Reused/);
  });
}
