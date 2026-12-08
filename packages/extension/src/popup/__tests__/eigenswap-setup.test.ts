import assert from 'node:assert/strict';
import test from 'node:test';
import {installEigenSetup,submitIsolatedEigenSetup} from '../eigenswap-setup';
import type {EigenCheckpointReader} from '../eigenswap-checkpoint';

test('ordinary order waits for native recovery before relay and releases its wallet lease',async()=>{
 const events:string[]=[],txid='12'.repeat(32);
 const quote={makerPeer:'peer',priceSatPerXmr:'10000',minSat:'1000',maxSat:'100000',depositRatio:'0'};
 const reader={
  async isolatedSetupTerms(){return {checkpointKey:new Uint8Array(32),assertCurrent(){},returnPath:'path',tipHeight:12,payout:'payout'};},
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
  void handle({action:'approve',txid,principal:'20000',fee:'100',deposit:'0',xmr:'2000000000000',redeemFee:'100',refundFee:'200',earlyRefundFee:'100',punishFee:'200'},async v=>{assert.equal(v,'wire');signed();});
  await wire;events.push('seal');return {archive:'AQ==',context:'Ag=='};
 });
 const result=await submitIsolatedEigenSetup(reader,'maker','peer',quote,20000,100,new AbortController().signal,async()=>{events.push('review');return true;});
 assert.equal(result.txid,txid);assert.deepEqual(events,['reserve','draft','review','sign','seal','relay','close']);
});
