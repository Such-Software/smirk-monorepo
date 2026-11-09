/** These tests model the native owner and exercise coordinator ordering and retirement. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {NativeReverseLeaderCoordinator} from '../native-reverse-leader-coordinator';
import type {NativeReverseLeaderContinuation} from '../native-reverse-coordinators';
import type {ReverseRelayIo} from '../native-reverse-coordinator-base';

function fixture(){
 const now=Math.floor(Date.now()/1000),controller=new AbortController(),calls:string[]=[],sends:Uint8Array[][]=[];let receive:((wire:Uint8Array)=>void)|undefined,settlementWork:()=>Promise<any>=async()=>Object.freeze({async close(){calls.push('settlement-close');}});
 let finish!:()=>void;const done=new Promise<'closed'>(resolve=>{finish=()=>resolve('closed');});
 const envelopes=[0,1,2,3,4].map(index=>({wire:new TextEncoder().encode(`frame-${index}`),id:String(index).repeat(56),eventId:String(index).repeat(64),sent:now,expires:now+600,validUntil:now+600}));
 const owner=Object.freeze({async close(){calls.push('close');},async preview(){throw Error('Not requested');},async authorizePublication(){},
  async materializeLeader(){calls.push('materialize');return{schema:1,tag:'leader-committed',fundingReady:false,validUntil:now+600,envelopes};},
  inspectLeaderRecovery(wire:Uint8Array){calls.push('inspect');if(wire[0]!==1)throw Error('Wrong peer reply');return{schema:1,kind:'msg3',digest32:bytesToHex(sha256(wire)),validUntil:now+600};},
  async prepareLeaderRecovery(){calls.push('recovery');return{schema:1,tag:'leader-recovery-prepared',fundingReady:false};},
  async openExistingRecoveryCatalog(){calls.push('open-catalog');},async enrollRecoveryCatalog(){calls.push('enroll-catalog');},
  async openExistingSettlementStore(){calls.push('open-store');},async enrollSettlementStore(){calls.push('enroll-store');},async prepareSettlement(){calls.push('settlement');return settlementWork();},
 }) as unknown as NativeReverseLeaderContinuation;
 const io:ReverseRelayIo={signal:controller.signal,assertCurrent:()=>now,subscribeForegroundSuspension:()=>()=>{},async suspendForeground(){},resumeForeground(){},async close(){finish();},
  async publish(frames){sends.push(frames.map(frame=>new Uint8Array(frame.wire)));return frames.map(frame=>({eventId:frame.eventId,outcome:'unknown' as const,relayAcknowledgements:0}));},
  listen(next){receive=next;return{done,async close(){finish();}};}};
 const presentation={tradeDeadline:now+1000,economicAmounts:{ltcAtoms:'1',wowAtoms:'2'},offerAmounts:{coinFrom:'9' as const,coinTo:'3' as const,amountFrom:'2',amountTo:'1'}};
 const coordinator=new NativeReverseLeaderCoordinator(owner,io,presentation,['wss://example.invalid']);return{coordinator,calls,sends,deliver:(wire:Uint8Array)=>receive?.(wire),setSettlement:(work:()=>Promise<any>)=>{settlementWork=work;}};
}
test('reverse leader retains exact publication, inspects replies, and requires explicit recovery',async()=>{
 const f=fixture();await f.coordinator.openExistingRecoveryCatalog();await f.coordinator.materializeLeader();await f.coordinator.publishAccept();await f.coordinator.publishAccept();
 assert.deepEqual(f.sends[0],f.sends[1]);assert.equal(f.calls.filter(value=>value==='materialize').length,1);
 f.coordinator.listen();f.deliver(new Uint8Array([2,2,3]));assert.deepEqual(f.coordinator.view().replies,[]);f.deliver(new Uint8Array([1,2,3]));const reply=f.coordinator.view().replies[0]!;assert.ok(reply.validUntil);assert.equal(f.calls.includes('recovery'),false);
 await f.coordinator.prepareRecovery(reply.digest32);await f.coordinator.openExistingSettlementStore();await f.coordinator.prepareSettlement('1');
 const settlement=f.coordinator.takeHandoff();assert.ok(settlement);await f.coordinator.close();assert.ok(f.calls.includes('settlement-close'));
});
test('reverse leader cannot create a settlement before recovery and enrolled stores',async()=>{
 const f=fixture();assert.throws(()=>f.coordinator.prepareSettlement('1'));assert.equal(f.calls.includes('settlement'),false);await f.coordinator.close();
});
test('a settlement returned after revocation is retired and never escapes',async()=>{
 const f=fixture();await f.coordinator.openExistingRecoveryCatalog();await f.coordinator.materializeLeader();await f.coordinator.publishAccept();f.coordinator.listen();f.deliver(new Uint8Array([1,2,3]));
 await f.coordinator.prepareRecovery(f.coordinator.view().replies[0]!.digest32);await f.coordinator.openExistingSettlementStore();
 let release!:(value:unknown)=>void;f.setSettlement(()=>new Promise(yes=>{release=yes;}));const pending=f.coordinator.prepareSettlement('1');await new Promise<void>(yes=>setImmediate(yes));
 let closed=false;const closing=f.coordinator.close().then(()=>{closed=true;});await new Promise<void>(yes=>setImmediate(yes));assert.equal(closed,false);
 release(Object.freeze({async close(){f.calls.push('late-close');}}));await assert.rejects(pending);await closing;assert.ok(f.calls.includes('late-close'));assert.throws(()=>f.coordinator.takeHandoff());
});
test('reverse leader bounds unauthenticated recovery-message inspections and never prepares on receipt',async()=>{
 const f=fixture();await f.coordinator.openExistingRecoveryCatalog();await f.coordinator.materializeLeader();await f.coordinator.publishAccept();f.coordinator.listen();
 for(let index=0;index<140;index++)f.deliver(new Uint8Array([2,index]));
 assert.equal(f.coordinator.view().inboxLimited,true);assert.ok(f.calls.filter(value=>value==='inspect').length<=128);assert.equal(f.calls.includes('recovery'),false);await f.coordinator.close();
});
