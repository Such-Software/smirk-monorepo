import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nativeRefundTiming,nextAutoRecoveryAction,nativeSwapDeadlineObservation} from '../deadline-observation';
const h=(c:string)=>c.repeat(64);
const obs=(median:number,matures:number|null,observedAt:number|null)=>nativeSwapDeadlineObservation({schema:1,source32:h('1'),anchorHeight:'100',anchorHash32:h('2'),
 chainMedianTime:String(median),observedAt:observedAt===null?null:String(observedAt),refundMaturesAtMtp:matures===null?null:String(matures),releaseBeforeMtp:null,
 peerRecoveryMaturesAtMtp:null,refundSpendMaturesAtHeight:null,trust:'selected-backend-node',financialAuthority:false});
test('refund timing is unknown without a snapshot and counts down with elapsed time',()=>{
 assert.equal(nativeRefundTiming(null,1e12).state,'unknown');
 const o=obs(1000,1600,1000);
 assert.deepEqual({...nativeRefundTiming(o,1000_000)},{refundMaturesAtMs:1_600_000,state:'pending',secondsRemaining:600});
 assert.equal(nativeRefundTiming(o,1300_000).secondsRemaining,300);
 assert.equal(nativeRefundTiming(o,1600_000).state,'due');
});
test('auto recovery fires the completion step first and the refund only when due',()=>{
 const o=obs(1000,1600,1000);
 assert.equal(nextAutoRecoveryAction(['publish-refund'],o,1000_000),null);
 assert.equal(nextAutoRecoveryAction(['publish-refund'],o,1700_000),'publish-refund');
 assert.equal(nextAutoRecoveryAction(['publish-refund','publish-refund-spend'],o,1000_000),null);
 assert.equal(nextAutoRecoveryAction(['publish-refund','publish-refund-spend'],null,1000_000),null);
 assert.equal(nextAutoRecoveryAction(['publish-refund','publish-refund-spend'],o,1700_000),'publish-refund');
 assert.equal(nextAutoRecoveryAction(['publish-refund-spend'],o,1000_000,true),'publish-refund-spend');
 assert.equal(nextAutoRecoveryAction(['publish-refund-spend'],{...o,refundSpendMaturesAtHeight:'115'},1000_000),'publish-refund-spend');
 assert.equal(nextAutoRecoveryAction(['publish-wow-sweep'],o,1700_000),null);
 assert.equal(nextAutoRecoveryAction(['publish-refund'],null,1700_000),null);
});
