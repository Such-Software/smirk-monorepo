import {beforeEach,afterEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {h,render} from 'preact';
import {act} from 'preact/test-utils';
import {installMiniDom,miniDocument,byTestId,click,isDisabled,type MiniElement} from '../../../../ui/src/components/__tests__/mini-dom';
import {NativeReverseLeaderPanel} from '../native-reverse-leader-panel';
import type {NativeReverseLeaderView} from '../native-reverse-leader-coordinator';
let root:MiniElement,restore:()=>void;
const flush=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
beforeEach(()=>{restore=installMiniDom();root=miniDocument.createElement('div');});
afterEach(()=>{render(null,root as unknown as Element);restore();});
test('leader panel states the correct amounts and gates explicit recovery when source is closed or the view changes',async()=>{
 const calls:string[]=[],onAction=(action:string)=>calls.push(action);
 const view:NativeReverseLeaderView={phase:'awaiting-msg3',busy:false,listening:true,foregroundSuspended:false,inboxLimited:false,recoveryCatalogEnrolled:true,settlementStoreEnrolled:false,
  economicAmounts:{ltcAtoms:'200000000',wowAtoms:'300000000000'},offerAmounts:{coinFrom:'9',coinTo:'3',amountFrom:'300000000000',amountTo:'200000000'},tradeDeadline:10000,
  replies:[{digest32:'12'.repeat(32),validUntil:9000}],deliveries:[]};
 act(()=>render(h(NativeReverseLeaderPanel,{sourceAvailable:false,view,onAction}),root as unknown as Element));await flush();
 assert.match(root.textContent,/Pay 2 LTC and receive 3 WOW/);const closed=byTestId(root,'reverse-leader-prepare-recovery')!;assert(isDisabled(closed));click(closed);assert.deepEqual(calls,[]);
 act(()=>render(h(NativeReverseLeaderPanel,{sourceAvailable:true,view,onAction}),root as unknown as Element));await flush();const stale=byTestId(root,'reverse-leader-prepare-recovery')!;assert(!isDisabled(stale));
 act(()=>render(h(NativeReverseLeaderPanel,{sourceAvailable:true,view:{...view,phase:'recovery-prepared'},onAction}),root as unknown as Element));await flush();click(stale);assert.deepEqual(calls,[]);
});
