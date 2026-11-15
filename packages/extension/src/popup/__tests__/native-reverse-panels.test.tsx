import {beforeEach,afterEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {h,render} from 'preact';
import {act} from 'preact/test-utils';
import {installMiniDom,miniDocument,byTestId,click,isDisabled,type MiniElement} from '../../../../ui/src/components/__tests__/mini-dom';
import {NativeReverseMakerPanel,NativeReverseRequesterPanel} from '../native-reverse-panels';
import type {NativeReverseMakerView,NativeReverseRequesterView} from '../native-reverse-coordinators';
let root:MiniElement,restore:()=>void;
const base={phase:'local',busy:false,listening:false,foregroundSuspended:false,inboxLimited:false,listenOutcome:'idle' as const,economicAmounts:{ltcAtoms:'200000000',wowAtoms:'300000000000'},offerAmounts:{coinFrom:'9' as const,coinTo:'3' as const,amountFrom:'300000000000',amountTo:'200000000'},tradeDeadline:10000,deliveries:[]};
const flush=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
beforeEach(()=>{restore=installMiniDom();root=miniDocument.createElement('div');});
afterEach(()=>{render(null,root as unknown as Element);restore();});
test('reverse maker describes the WOW-paying follower and source closure prevents actions',async()=>{
 const calls:string[]=[],view:NativeReverseMakerView={...base,connects:[],intents:[]};
 const props={sourceAvailable:false,view,onAction:(action:string)=>calls.push(action)};act(()=>render(h(NativeReverseMakerPanel,props),root as unknown as Element));await flush();
 assert.match(root.textContent,/Give 3 WOW and receive 2 LTC/);assert.match(root.textContent,/protocol role is follower/);const button=byTestId(root,'reverse-maker-prepare-offer')!;assert(isDisabled(button));click(button);assert.deepEqual(calls,[]);
});
test('reverse requester describes the LTC-paying leader and requires explicit complete response action',async()=>{
 const calls:string[]=[],view:NativeReverseRequesterView={...base,phase:'awaiting-accept',acks:[],accepts:[{parentId28:'12'.repeat(28),parts:[0,1],state:'incomplete',validUntil:700}]};
 const props={sourceAvailable:true,view,onAction:(action:string)=>calls.push(action)};act(()=>render(h(NativeReverseRequesterPanel,props),root as unknown as Element));await flush();
 assert.match(root.textContent,/Receive 3 WOW and pay 2 LTC/);assert.match(root.textContent,/protocol role is leader/);const pending=byTestId(root,'reverse-requester-accept-reverse')!;assert(isDisabled(pending));click(pending);assert.deepEqual(calls,[]);
 const complete={...view,accepts:[{...view.accepts[0]!,parts:[0,1,2,3,4],state:'complete-unverified' as const}]};act(()=>render(h(NativeReverseRequesterPanel,{...props,view:complete}),root as unknown as Element));await flush();assert.deepEqual(calls,[]);const accept=byTestId(root,'reverse-requester-accept-reverse')!;assert(!isDisabled(accept));click(accept);assert.deepEqual(calls,['accept-reverse']);
});
test('a stale detached action and a closed suspended resume cannot call the new owner',async()=>{
 const calls:string[]=[],view:NativeReverseMakerView={...base,connects:[],intents:[]},onAction=(action:string)=>calls.push(action);
 act(()=>render(h(NativeReverseMakerPanel,{sourceAvailable:true,view,onAction}),root as unknown as Element));await flush();const stale=byTestId(root,'reverse-maker-prepare-offer')!;
 const next={...view,phase:'awaiting-connect'};act(()=>render(h(NativeReverseMakerPanel,{sourceAvailable:true,view:next,onAction}),root as unknown as Element));await flush();click(stale);assert.deepEqual(calls,[]);
 const suspended={...view,foregroundSuspended:true};act(()=>render(h(NativeReverseMakerPanel,{sourceAvailable:false,view:suspended,onAction}),root as unknown as Element));await flush();const resume=byTestId(root,'reverse-maker-resume')!;assert(isDisabled(resume));click(resume);assert.deepEqual(calls,[]);
});

test('requester explains each listening state without triggering actions',async()=>{
 const calls:string[]=[], view:NativeReverseRequesterView={...base,phase:'awaiting-ack',acks:[],accepts:[]};
 const show=(v:NativeReverseRequesterView)=>act(()=>render(h(NativeReverseRequesterPanel,{sourceAvailable:true,view:v,onAction:(action:string)=>calls.push(action)}),root as unknown as Element));
 show(view);await flush();assert.match(root.textContent,/Select Listen for maker/);assert.deepEqual(calls,[]);
 show({...view,listening:true});await flush();assert.match(root.textContent,/Listening for the maker/);assert.deepEqual(calls,[]);
 show({...view,acks:[{schema:1,kind:'ack',digest32:'12'.repeat(32),validUntil:10000}]});await flush();assert.match(root.textContent,/maker replied/i);assert.deepEqual(calls,[]);
});
