import test from 'node:test';import assert from 'node:assert/strict';
import {nativeSwapDeadlineObservation,swapReminderState,changedSwapAnchor,type NativeSwapDeadlineObservation} from '../deadline-observation';
const row=():NativeSwapDeadlineObservation=>({schema:1,source32:'11'.repeat(32),anchorHeight:'100',anchorHash32:'22'.repeat(32),chainMedianTime:'100000',observedAt:'100000',refundMaturesAtMtp:'115360',releaseBeforeMtp:'111760',peerRecoveryMaturesAtMtp:null,refundSpendMaturesAtHeight:null,trust:'selected-backend-node',financialAuthority:false});
test('strict public projection keeps absent history unknown and rejects forged authority or unsafe fields',()=>{
 assert.equal(nativeSwapDeadlineObservation(undefined),null);assert.equal(nativeSwapDeadlineObservation(null),null);assert.deepEqual(nativeSwapDeadlineObservation(row()),row());
 for(const invalid of [{...row(),financialAuthority:true},{...row(),releaseBeforeMtp:'115360'},{...row(),privateKey:'fixture'},{...row(),peerRecoveryMaturesAtMtp:'120000',refundSpendMaturesAtHeight:'101'},{...row(),anchorHeight:'01'}])assert.throws(()=>nativeSwapDeadlineObservation(invalid));
 let touched=false;const invalid={...row(),get observedAt(){touched=true;throw Error('must not invoke getter');}};assert.throws(()=>nativeSwapDeadlineObservation(invalid));assert.equal(touched,false);
});
test('wall countdown never upgrades source evidence and age, pause, offline and clock errors stay explicit',()=>{
 const until=200000000,clock={wall:100001000,monotonic:1000};
 assert.equal(swapReminderState(row(),clock,{until}),'fresh');assert.equal(swapReminderState(row(),{...clock,wall:100121000},{until}),'stale');
 assert.equal(swapReminderState({...row(),observedAt:null},clock,{until}),'unknown');
 for(const [flag,state]of [['offline','offline'],['suspended','suspended'],['reorg','reorg']]as const)assert.equal(swapReminderState(row(),clock,{until,[flag]:true}),state);
 assert.equal(swapReminderState(row(),clock,{until,notifications:false}),'notifications-unavailable');
 assert.equal(swapReminderState(row(),clock,{until,previous:{wall:100002000,monotonic:0}}),'clock-changed');
 assert.equal(swapReminderState(row(),{wall:110000000,monotonic:1001},{until,previous:clock}),'clock-changed');
 assert.equal(swapReminderState(row(),{wall:200000000,monotonic:1000},{until}),'expired');
 assert.equal(changedSwapAnchor(row(),{...row(),anchorHeight:'99'}),true);assert.equal(changedSwapAnchor(row(),{...row(),anchorHash32:'33'.repeat(32)}),true);
 assert.equal(changedSwapAnchor(row(),{...row(),anchorHeight:'101'}),false);
});
