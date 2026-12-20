import assert from 'node:assert/strict';
import test from 'node:test';
import {installEigenSetup,submitEigenSetup} from '../eigenswap-setup';
import {eigenLockAuthorization,type EigenCheckpointReader} from '../eigenswap-checkpoint';

for (const afterProofs of [false, true]) {
  test(`interrupted setup ${afterProofs ? 'after' : 'before'} input proofs never signs or retries`, async () => {
    const calls: string[] = [];
    const failure = afterProofs ? 'eigen-stream-after-proofs' : 'eigen-setup-stream';
    const reader = {
      async walletSetupTerms() {
        return { checkpointKey: new Uint8Array(32), assertCurrent() {},
          async authorizeLock() { calls.push('authorize'); } };
      },
      async withReservedBitcoinFunding(_terms: unknown, _payout: unknown, _signal: unknown,
        work: (funding: unknown) => Promise<void>) {
        calls.push('reserve');
        try {
          await work({ txid: '00'.repeat(32), unsignedTx: 'draft', prevouts: [],
            ownershipProofs() { calls.push('proofs'); return []; },
            async commit() { calls.push('sign'); } });
        } finally { calls.push('release'); }
      },
    } as unknown as EigenCheckpointReader;
    installEigenSetup(async (order, handle) => {
      calls.push('setup');
      if (afterProofs) {
        const draft = Promise.withResolvers<void>();
        void handle({action: 'fund', id: String(order.id), makerKey: 'm', takerKey: 't',
          principal: '20000', ratePerKvb: '1011'}, async () => draft.resolve()).catch(draft.reject);
        await draft.promise;
      }
      throw failure;
    });
    const quote = {makerPeer:'peer', priceSatPerXmr:'848619', minSat:'10000', maxSat:'7100000', depositRatio:'0'};
    await assert.rejects(submitEigenSetup(reader, 'maker', 'peer', quote, 20000, 500,
      new AbortController().signal, async () => { calls.push('review'); return true; },
      () => calls.push('intent')), reason => reason === failure);
    assert.deepEqual(calls, afterProofs ? ['setup','reserve','proofs','release'] : ['setup']);
  });
}

test('ordinary order waits for native recovery before relay and releases its wallet lease',async()=>{
 const events:string[]=[],txid='12'.repeat(32);
 const quote={makerPeer:'peer',priceSatPerXmr:'10000',minSat:'1000',maxSat:'100000',depositRatio:'0'};
 const reader={
  async walletSetupTerms(){return {async authorizeLock(){events.push('authorize');},checkpointKey:new Uint8Array(32),assertCurrent(){},returnPath:'path',tipHeight:12,payout:'payout'};},
  async withReservedBitcoinFunding(_terms:unknown,_payout:unknown,_signal:unknown,work:(funding:unknown)=>Promise<void>){
   events.push('reserve');
   await work({txid,unsignedTx:'draft',prevouts:[],ownershipProofs:()=>[],async commit(id:string,finish:(wire:string)=>Promise<{archive:Uint8Array}>){
    assert.equal(id,txid);events.push('sign');const sealed=await finish('wire');
    assert.deepEqual([...sealed.archive],[1]);events.push('relay');return {ok:true,txid};
   }});events.push('close');
  },
 } as unknown as EigenCheckpointReader;
 installEigenSetup(async(order,handle)=>{
  let ready!:()=>void;const drafted=new Promise<void>(r=>ready=r);
  void handle({action:'fund',id:order.id as string,principal:'20000',makerKey:'m',takerKey:'t',ratePerKvb:'1000'},async()=>{events.push('draft');ready();});
  await drafted;
  let signed!:()=>void;const wire=new Promise<void>(r=>signed=r);
  void handle({action:'approve',txid,principal:'20000',fee:'500',deposit:'0',xmr:'2000000000000',redeemFee:'100',refundFee:'200',earlyRefundFee:'100',punishFee:'200'},async v=>{assert.equal(v,true);events.push('confirmed');void handle({action:'sign',txid},async wire=>{assert.equal(wire,'wire');signed();});});
  await wire;events.push('seal');return {archive:'AQ==',context:'Ag=='};
 });
 const result=await submitEigenSetup(reader,'maker','peer',quote,20000,500,new AbortController().signal,async()=>{events.push('review');return true;});
 assert.equal(result.txid,txid);assert.deepEqual(events,['reserve','draft','review','authorize','confirmed','sign','seal','relay','close']);
});

import {authorizeOperationWith} from '../operation-auth-policy';
import type {UnlockedWallet} from '@smirk/core';

for (const [policy, sends, signing] of [
  ['no password',false,false], ['send',true,false], ['signing',false,true], ['both',true,true],
] as const) {
  for (const outcome of sends || signing ? ['accept','refuse','cancel','lock'] : ['accept','lock']) {
    test('EigenSwap authorization · '+policy+' · '+outcome, async () => {
      const result = await exercise({sends, signing, outcome});
      const expected = outcome === 'accept' ? 1 : 0;
      assert.equal(result.prompts, sends || signing ? 1 : 0);
      assert.equal(result.signatures, expected);
      assert.equal(result.relays, expected);
      assert.equal(result.rejected, expected === 0);
    });
  }
}

test('a lost maker confirmation never signs or relays a Bitcoin lock', async () => {
  const result=await exercise({sends:false,signing:false,outcome:'lost'});
  assert.equal(result.rejected,true);
  assert.equal(result.signatures,0);
  assert.equal(result.relays,0);
  assert.equal(result.intent,'');
});

async function exercise({sends,signing,outcome}:{sends:boolean;signing:boolean;outcome:string}) {
  const events={signatures:0,relays:0,prompts:0,rejected:false,intent:'',id:''};
  const controller=new AbortController();
  let active=true;
  const assertCurrent=()=>{if(!active)throw Error('Stale wallet');};
  const txid='01'.repeat(32);
  const reader={
    async walletSetupTerms(){
      const wallet={} as UnlockedWallet;
      const authorizeLock=eigenLockAuthorization(wallet,'123456789',controller.signal,assertCurrent,async()=>({
       async authorizeOperation(operation,captured,description,signal){
        assert.equal(operation,'send');assert.equal(captured,wallet);assert.equal(signal,controller.signal);
        assert.match(description,/20000 sat.*500 sat.*12345678/);
        await authorizeOperationWith({
          assertActive:assertCurrent,
          async readPolicy(){return {requirePasswordForSends:sends,requirePasswordForSigning:signing};},
          async prompt(_message,verify){
            events.prompts++;
            if(outcome!=='cancel')await verify(crypto.randomUUID());
          },
          async verifyPassword(){if(outcome==='refuse')throw Error('Refused');},
        },operation,captured,description);
        if(outcome==='lock')active=false;
       }
      }));
      return {checkpointKey:new Uint8Array(32),assertCurrent,authorizeLock};
    },
    async withReservedBitcoinFunding(_terms:unknown,_payout:unknown,_signal:unknown,work:(funding:unknown)=>Promise<void>){
      await work({txid,prevouts:[],ownershipProofs:()=>[],async commit(_id:string,finish:(wire:string)=>Promise<unknown>){
        events.signatures++;
        await finish('synthetic');
        events.relays++;
        return {ok:true,txid};
      }});
    },
  } as unknown as EigenCheckpointReader;
  installEigenSetup(async(order,handle)=>{
    events.id=String(order.id);
    const draft=Promise.withResolvers<void>(),signed=Promise.withResolvers<void>();
    void handle({action:'fund',id:events.id,makerKey:'m',takerKey:'t',principal:'20000',ratePerKvb:'2000'},
      async()=>draft.resolve()).catch(draft.reject);
    await draft.promise;
    void handle({action:'approve',txid,principal:'20000',fee:'500',deposit:'0',xmr:'20000000000',
      redeemFee:'300',refundFee:'400',earlyRefundFee:'200',punishFee:'400'},async()=>signed.resolve()).catch(signed.reject);
    await signed.promise;
    if(outcome==='lost')throw Error('Maker confirmation lost');
    const handed=Promise.withResolvers<void>();
    void handle({action:'sign',txid},async()=>handed.resolve()).catch(handed.reject);
    await handed.promise;
    return {archive:'AQ==',context:'Ag=='};
  });
  try {
    await submitEigenSetup(reader,'maker','peer',{makerPeer:'peer',priceSatPerXmr:'1000000',minSat:'20000',maxSat:'20000',depositRatio:'0'},
      20000,500,controller.signal,async()=>true,order=>{events.intent=order.id;});
  } catch {events.rejected=true;}
  return events;
}
