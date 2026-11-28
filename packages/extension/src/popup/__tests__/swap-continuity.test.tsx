import './_chrome-stub';
import test from 'node:test';
import assert from 'node:assert/strict';
import {h,render} from 'preact';
import {ACTIVE_SWAP_KEY,ACTIVE_SWAP_STALE_MS,clearActiveSwap,focusActiveSwap,publishActiveSwap,readActiveSwap,type ActiveSwapPresenceApi} from '../active-swap-presence';
import {SWAP_RESUME_KEY,clearSwapResume,readSwapResume,resumeDecision,writeSwapResume,type SwapResumeStorage} from '../swap-resume-marker';
import {SwapContinuityBanner} from '../swap-continuity-banner';
import {NativeFollowerRecoveryPanel} from '../native-follower-recovery-panel';
import {byTestId,click,installMiniDom,isDisabled,miniDocument} from '../../../../ui/src/components/__tests__/mini-dom';

function memory(){const rows=new Map<string,unknown>();return {rows,async get(key:string){return rows.get(key);},async set(key:string,value:unknown){rows.set(key,JSON.parse(JSON.stringify(value)));},async remove(key:string){rows.delete(key);}};}
function presence(tab:{id:number;windowId:number}|null,now={t:1_000_000}){
 const store=memory(),focused:Array<[number,number]>=[];let missing=false;
 const api:ActiveSwapPresenceApi={...store,currentTab:async()=>tab,async focus(tabId,windowId){if(missing)throw Error('No tab with id');focused.push([tabId,windowId]);},now:()=>now.t};
 return {api,store,focused,now,gone(){missing=true;}};
}

test('View active swap focuses the existing swap tab and its window, never a stale or foreign one',async()=>{
 const shared=memory(),clock={t:1_000_000};
 const swapTab={...presence({id:41,windowId:7},clock).api,...shared},popup={...presence(null,clock),api:{...presence(null,clock).api,...shared}};
 const focused:Array<[number,number]>=[];popup.api.focus=async(tabId,windowId)=>{focused.push([tabId,windowId]);};
 assert.equal(await publishActiveSwap(swapTab,'wallet_a'),true);
 const record=await readActiveSwap(popup.api,'wallet_a');assert.ok(record);
 assert.equal(await readActiveSwap(popup.api,'wallet_b'),null,'another wallet sees nothing');
 assert.equal(await focusActiveSwap(popup.api,record!),true);assert.deepEqual(focused,[[41,7]]);
 clock.t+=ACTIVE_SWAP_STALE_MS+1;assert.equal(await readActiveSwap(popup.api,'wallet_a'),null,'a window that stopped heartbeating is not offered');
 assert.equal(await publishActiveSwap(popup.api,'wallet_a'),false,'the popup is not a tab and publishes nothing');
 await clearActiveSwap(swapTab);assert.equal(shared.rows.has(ACTIVE_SWAP_KEY),false);
});

test('a swap tab that no longer exists drops its record instead of failing silently',async()=>{
 const p=presence({id:3,windowId:1});await publishActiveSwap(p.api,'wallet_a');const record=await readActiveSwap(p.api,'wallet_a');
 p.gone();assert.equal(await focusActiveSwap(p.api,record!),false);assert.equal(p.store.rows.has(ACTIVE_SWAP_KEY),false);
});

test('the resume reminder survives a restart, never weakens once funds may have left, and clears on completion',async()=>{
 const storage:SwapResumeStorage=memory();
 const base={phase:'awaiting-accept',busy:false,listening:true,foregroundSuspended:false,tradeDeadline:null,acks:[],accepts:[],messages:[],deliveries:[],backupFile:{phase:'not-prepared',platform:null},backupVersion:'none',signedDeposit:null,depositOutcome:'none',economic:null,claimCredit:null,lockWait:null} as never;
 assert.equal(resumeDecision(null,'WOW',false,100,null),'none');
 assert.equal(resumeDecision({...(base as object),phase:'selected'} as never,'WOW',false,100,200),'none');
 assert.equal(resumeDecision(base,'WOW',false,100,200),'keep');
 assert.equal(resumeDecision({...(base as object),phase:'closed',closedFrom:'awaiting-accept'} as never,'WOW',true,300,200),'clear','an expired request that never locked needs no reminder');
 assert.equal(resumeDecision({...(base as object),phase:'closed',closedFrom:'deposit-submitted',depositOutcome:'submitted'} as never,'WOW',true,300,200),'keep');
 assert.equal(resumeDecision({...(base as object),phase:'completed',claimCredit:{state:'verified'}} as never,'WOW',false,300,200),'clear');
 await writeSwapResume(storage,'wallet_a','ltc-wow',true,1);await writeSwapResume(storage,'wallet_a','ltc-wow',false,2);
 const marker=await readSwapResume(storage,'wallet_a');assert.equal(marker?.fundsMayHaveLeft,true);
 assert.equal(await readSwapResume(storage,'wallet_b'),null);
 assert.doesNotMatch(JSON.stringify(await storage.get(SWAP_RESUME_KEY)),/txid|amount|[0-9a-f]{64}/,'no swap identifiers or amounts');
 await clearSwapResume(storage,'wallet_b');assert.ok(await readSwapResume(storage,'wallet_a'));
 await clearSwapResume(storage,'wallet_a');assert.equal(await readSwapResume(storage,'wallet_a'),null);
});

test('the banner offers View active swap or Resume swap',()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div');let viewed=0,resumed=0;
 try{
  render(h(SwapContinuityBanner,{onViewActive:()=>{viewed++;}}),root as never);click(byTestId(root,'native-view-active-swap')!);assert.equal(viewed,1);
  render(h(SwapContinuityBanner,{resume:{fundsMayHaveLeft:true,onResume:()=>{resumed++;}}}),root as never);
  assert.match(root.textContent,/Your coin may be locked in it/);click(byTestId(root,'native-resume-swap')!);assert.equal(resumed,1);
  render(h(SwapContinuityBanner,{}),root as never);assert.equal(byTestId(root,'swap-continuity'),null);
 }finally{render(null,root as never);restore();}
});

test('a reopened recovery re-checks the chain before any payment action is offered',()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div');const actions:string[]=[];
 const view={closed:false,busy:false,foregroundSuspended:false,mode:'same-profile',phase:'restored',metadata:{signedDeposit:{transaction32:'bb'.repeat(32)}},effect:null,claimCredit:null,messages:[],listening:false,messageScan:'idle'};
 const props={available:true,busy:false,activeSession:false,view,relays:['wss://r'],onOpen(){},onAction:(a:string)=>actions.push(a),onMessage(){},onScan(){},onResume(){},onClose(){}};
 try{
  render(h(NativeFollowerRecoveryPanel,props as never),root as never);
  assert.ok(byTestId(root,'native-saved-check-first'));
  for(const id of ['native-saved-dispatch-claim','native-saved-retry-claim','native-saved-dispatch-wow-sweep','native-saved-sign-sweep'])assert.ok(isDisabled(byTestId(root,id)!),id);
  assert.ok(!isDisabled(byTestId(root,'native-saved-observe-deposit')!));click(byTestId(root,'native-saved-observe-deposit')!);assert.deepEqual(actions,['observe-deposit']);
  render(h(NativeFollowerRecoveryPanel,{...props,view:{...view,phase:'deposit-verified'}} as never),root as never);
  assert.equal(byTestId(root,'native-saved-check-first'),null);assert.ok(!isDisabled(byTestId(root,'native-saved-retry-claim')!));
 }finally{render(null,root as never);restore();}
});

test('Saved swaps says how many other-swap releases were skipped and warns when several candidates remain',()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div');
 const view={closed:false,busy:false,foregroundSuspended:false,mode:'same-profile',phase:'deposit-verified',metadata:{signedDeposit:{transaction32:'bb'.repeat(32)}},effect:null,claimCredit:null,
  messages:[{digest32:'01'.repeat(32)},{digest32:'02'.repeat(32)}],listening:false,messageScan:'elapsed',skippedForeign:2};
 try{
  render(h(NativeFollowerRecoveryPanel,{available:true,busy:false,activeSession:false,view,relays:['wss://r'],onOpen(){},onAction(){},onMessage(){},onScan(){},onResume(){},onClose(){}} as never),root as never);
  assert.match(byTestId(root,'native-saved-skipped-foreign')!.textContent,/Skipped 2 release messages from other swaps/);
  assert.ok(byTestId(root,'native-saved-release-hint'));
 }finally{render(null,root as never);restore();}
});
