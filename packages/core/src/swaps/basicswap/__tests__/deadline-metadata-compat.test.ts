import test from 'node:test';import assert from 'node:assert/strict';
import {backupMetadata,NativeSettlementBackupRefusal} from '../settlement-backup';
import {nativeFollowerRecoveryMetadata,NativeFollowerBackupRefusal} from '../follower-backup';
const hash=(n:number)=>n.toString(16).padStart(64,'0');
const deadlines={schema:1,source32:hash(1),anchorHeight:'100',anchorHash32:hash(2),chainMedianTime:'100000',observedAt:'100000',refundMaturesAtMtp:'115360',releaseBeforeMtp:'111760',peerRecoveryMaturesAtMtp:null,refundSpendMaturesAtHeight:'110',trust:'selected-backend-node',financialAuthority:false};
const leader=()=>({schema:1,tag:'leader-settlement',session32:hash(1),graphDigest32:hash(2),preparationDigest32:hash(3),capsuleDigest32:hash(4),checkpointDigest32:hash(5),unsignedLockTxid:hash(6),checkpointRevision:'1',fundingReady:false,fundingObserved:false,watchAcknowledged:false,messageExpiresAt:{msg4:'2000000000',msg5:'2000000001'},fundingValidUntil:'1999999000',wowWatchAddress:'SyntheticJointAddress',wowRestoreOrigin:'10',effects:['msg4','msg5','refund','refund-spend'].map((kind,i)=>({kind,digest32:hash(i+10),attempts:0,state:'prepared'}))});
const follower=()=>({schema:1,kind:'follower-recovery',...Object.fromEntries(['wallet32','session32','graph32','source32','artifact32','v4Digest32','msg4Receipt32','baseCapsuleDigest32','checkpointDigest32','policyDigest32','watchReceiptDigest32','targetDigest32','originalLtcProof32'].map((key,i)=>[key,hash(i+1)])),v4Revision:'1',revision:'1',c1:null,signedDeposit:null});
test('both metadata owners retain historical absent-field identity and strictly copy optional public timing',()=>{
 for(const [parse,make]of [[backupMetadata,leader],[nativeFollowerRecoveryMetadata,follower]]as const){const previous=make();assert.deepEqual(parse(previous),previous);assert.equal(Object.hasOwn(parse(previous),'deadlines'),false);assert.deepEqual(parse({...previous,deadlines}).deadlines,deadlines);}
});
test('malformed optional timing keeps each owning refusal type and cannot add financial authority',()=>{
 for(const [parse,make,Refusal]of [[backupMetadata,leader,NativeSettlementBackupRefusal],[nativeFollowerRecoveryMetadata,follower,NativeFollowerBackupRefusal]]as const)
  for(const bad of [undefined,{...deadlines,financialAuthority:true},{...deadlines,releaseBeforeMtp:'1'}])assert.throws(()=>parse({...make(),deadlines:bad}),Refusal);
});
