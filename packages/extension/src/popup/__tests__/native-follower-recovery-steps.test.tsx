import './_chrome-stub';
import test from 'node:test';
import assert from 'node:assert/strict';
import {h,render} from 'preact';
import {NativeFollowerRecoveryPanel,RECOVERY_STEPS,recoveryStep,type NativeFollowerRecoveryPanelProps} from '../native-follower-recovery-panel';
import {byTestId,installMiniDom,miniDocument} from '../../../../ui/src/components/__tests__/mini-dom';

test('the saved-swap happy path is open file, verify deposit, find release, claim',()=>{
 assert.deepEqual(RECOVERY_STEPS.map(row=>row.id),['open','verify','release','claim']);
 assert.equal(recoveryStep(null),0);
 assert.deepEqual((['restored','deposit-verified','claim-ready','broadcast','completed'] as const).map(phase=>recoveryStep({phase})),[1,2,3,3,4]);
 // Refund phases leave the happy path where it was; their controls live under Refund and recovery.
 for(const phase of ['swipe-ready','refund-ready','sweep-prepared','sweep-signed','closed'] as const)assert.equal(recoveryStep({phase}),2);
});
test('before a file is opened the panel marks step one as current and shows what to do',()=>{
 const restore=installMiniDom(),root=miniDocument.createElement('div'),noop=()=>{};
 try{
  const props={available:true,busy:false,activeSession:false,view:null,relays:['wss://r'],onOpen:noop,onAction:noop,onMessage:noop,onScan:noop,onResume:noop,onClose:noop} as unknown as NativeFollowerRecoveryPanelProps;
  render(h(NativeFollowerRecoveryPanel,props),root as never);
  const steps=byTestId(root,'native-saved-steps')!;assert.equal(steps.getAttribute('data-step'),'0');
  assert.match(steps.textContent,/Open your recovery file.*Choose the encrypted recovery file.*Verify your deposit.*Find the release.*Claim your coins/);
  assert.ok(byTestId(root,'native-saved-open'));
 }finally{render(null,root as never);restore();}
});
