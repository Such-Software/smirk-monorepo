import './_chrome-stub';
import test from 'node:test';
import assert from 'node:assert/strict';
import {h,render} from 'preact';
import {NativeFollowerRecoveryPanel} from '../native-follower-recovery-panel';
import {byTestId,click,installMiniDom,isDisabled,miniDocument} from '../../../../ui/src/components/__tests__/mini-dom';

test('a reopened recovery re-checks the chain before any payment action is offered',()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div');const actions:string[]=[];
 const view={pair:{utxoAsset:"btc",privacyAsset:"xmr"},closed:false,busy:false,foregroundSuspended:false,mode:'same-profile',phase:'restored',metadata:{signedDeposit:{transaction32:'bb'.repeat(32)}},effect:null,claimCredit:null,messages:[],listening:false,messageScan:'idle'};
 const props={available:true,busy:false,activeSession:false,onClaimCredit:()=>actions.push('credit'),view,relays:['wss://r'],onOpen(){},onAction:(a:string)=>actions.push(a),onMessage(){},onScan(){},onResume(){},onClose(){}};
 try{
  render(h(NativeFollowerRecoveryPanel,props as never),root as never);
  assert.ok(byTestId(root,'native-saved-check-first'));
  assert.ok(isDisabled(byTestId(root,'native-saved-claim-credit')!));click(byTestId(root,'native-saved-claim-credit')!);
  assert.match(root.textContent,/no verifiable BTC claim receipt yet/);assert.deepEqual(actions,[]);
  render(h(NativeFollowerRecoveryPanel,{...props,view:{...view,claimCreditAvailable:true}} as never),root as never);
  assert.ok(!isDisabled(byTestId(root,'native-saved-claim-credit')!));
  render(h(NativeFollowerRecoveryPanel,{...props,view:{...view,receiptOnly:true,claimCreditAvailable:true}} as never),root as never);
  assert.ok(!isDisabled(byTestId(root,'native-saved-claim-credit')!));
  assert.equal(byTestId(root,'native-saved-dispatch-claim'),null);assert.equal(byTestId(root,'native-saved-scan'),null);
  assert.equal(byTestId(root,'native-saved-steps'),null);assert.match(root.textContent,/BTC claim receipt/);
  render(h(NativeFollowerRecoveryPanel,props as never),root as never);

  assert.match(root.textContent,/XMR for BTC recovery/);
  assert.match(byTestId(root,'native-saved-observe-deposit')!.textContent,/XMR/);
  assert.match(byTestId(root,'native-saved-dispatch-claim')!.textContent,/BTC/);
  for(const id of ['native-saved-dispatch-claim','native-saved-retry-claim','native-saved-dispatch-wow-sweep','native-saved-sign-sweep'])assert.ok(isDisabled(byTestId(root,id)!),id);
  assert.ok(!isDisabled(byTestId(root,'native-saved-observe-deposit')!));click(byTestId(root,'native-saved-observe-deposit')!);assert.deepEqual(actions,['observe-deposit']);
  for (const [confirmations, label] of [[null,'Waiting for confirmation evidence for the XMR deposit.'], [0,'XMR deposit: 0 of 10 confirmations.'], [9,'XMR deposit: 9 of 10 confirmations.']] as const) {
   render(h(NativeFollowerRecoveryPanel,{...props,view:{...view,depositWait:{state:'pending',confirmations,checkedAt:null}}} as never),root as never);
   assert.equal(byTestId(root,'native-saved-deposit-wait')!.textContent,label);
   assert.ok(isDisabled(byTestId(root,'native-saved-dispatch-claim')!));
  }
  render(h(NativeFollowerRecoveryPanel,{...props,view:{...view,phase:'deposit-verified'}} as never),root as never);
  assert.equal(byTestId(root,'native-saved-check-first'),null);assert.ok(!isDisabled(byTestId(root,'native-saved-retry-claim')!));
 }finally{render(null,root as never);restore();}
});

test('Saved swaps says how many other-swap releases were skipped and warns when several candidates remain',()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div');
 const view={pair:{utxoAsset:"btc",privacyAsset:"xmr"},closed:false,busy:false,foregroundSuspended:false,mode:'same-profile',phase:'deposit-verified',metadata:{signedDeposit:{transaction32:'bb'.repeat(32)}},effect:null,claimCredit:null,
  messages:[{digest32:'01'.repeat(32)},{digest32:'02'.repeat(32)}],listening:false,messageScan:'elapsed',skippedForeign:2};
 try{
  render(h(NativeFollowerRecoveryPanel,{available:true,busy:false,activeSession:false,view,relays:['wss://r'],onOpen(){},onAction(){},onMessage(){},onScan(){},onResume(){},onClose(){}} as never),root as never);
  assert.match(byTestId(root,'native-saved-skipped-foreign')!.textContent,/Skipped 2 release messages from other swaps/);
  assert.ok(byTestId(root,'native-saved-release-hint'));
 }finally{render(null,root as never);restore();}
});
