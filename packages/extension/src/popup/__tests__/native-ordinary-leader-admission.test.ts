import {ordinarySourceFixture} from '../../../../core/src/__tests__/ordinary-source-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseOrdinaryLeaderSupport,assertOrdinaryLeaderTerms,ordinaryLeaderActionProjection,type OrdinaryLeaderAdmission} from '../native-ordinary-leader-admission';
import type {NativeSwapSettlementMetadata} from '@smirk/ui';
const h=(n:number)=>n.toString(16).padStart(64,'0');
function support(historical=false){return {schema:1,purpose:historical?'historical-native-ltc-leader':'ordinary-native-ltc-leader',reviewSha256:h(1),network:'mainnet',role:'leader',coinFrom:'LTC',coinTo:'WOW',protocol:8,swapType:5,surface:'persistent-browser-mv3',extensionId:'a'.repeat(32),source:{nativeInputsDigest32:h(2),productWasmDigest32:h(3),productGlueDigest32:h(4),walletWasmDigest32:h(5),algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'},...historical?{}:{limits:{ltcPrincipalAtoms:'1000000',wowPrincipalAtoms:'11000000000',ltcFundingFeeAtoms:'10000',wowSweepFeeAtoms:'1000000000'}}};}
const metadata=(fundingObserved=false):NativeSwapSettlementMetadata=>({schema:1,tag:'leader-settlement',session32:h(1),graphDigest32:h(2),preparationDigest32:h(3),capsuleDigest32:h(4),checkpointDigest32:h(5),unsignedLockTxid:h(6),checkpointRevision:'2',fundingReady:false,fundingObserved,watchAcknowledged:true,messageExpiresAt:{msg4:'100',msg5:'100'},fundingValidUntil:'100',wowWatchAddress:'W',wowRestoreOrigin:'1',effects:([ 'msg4','msg5','refund','refund-spend'] as const).map(kind=>({kind,digest32:h(7),attempts:0,state:'prepared'}))});
test('closed leader source fixture remains closed independently of valid caller data',async()=>ordinarySourceFixture('leader',{},async({currentOrdinaryLeaderAdmission,currentHistoricalLeaderSupport})=>{
 assert.equal(currentOrdinaryLeaderAdmission(),null);assert.equal(currentHistoricalLeaderSupport(),null);
 const parsed=parseOrdinaryLeaderSupport(support(),false);assert(Object.isFrozen(parsed));assert.equal(currentOrdinaryLeaderAdmission(),null);
}));
test('support binds exact reviewed cell, surface and artifact fields with no getters or extensions',()=>{
 for(const patch of [{role:'follower'},{coinFrom:'WOW'},{network:'testnet'},{protocol:7},{protocol:9},{swapType:1},{surface:'desktop'},{extensionId:'x'}, {reviewSha256:'0'.repeat(64)},{approved:true}])assert.throws(()=>parseOrdinaryLeaderSupport({...support(),...patch},false));
 for(const field of ['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'])assert.throws(()=>parseOrdinaryLeaderSupport({...support(),source:{...support().source,[field]:'0'.repeat(64)}},false));
 let read=false;const value={...support()};Object.defineProperty(value,'source',{get(){read=true;throw Error('private');}});assert.throws(()=>parseOrdinaryLeaderSupport(value,false));assert.equal(read,false);
 assert.throws(()=>parseOrdinaryLeaderSupport({...support(true),limits:support().limits},true));
});
test('initial trade ceilings do not become historical recovery limits',()=>{
 const policy=parseOrdinaryLeaderSupport(support(),false) as OrdinaryLeaderAdmission;
 const proposal={protocol_version:'8',coin_from:'3',coin_to:'9',swap_type:'5',amount_from:'100000',amount_to:'10000000000'};
 assertOrdinaryLeaderTerms(policy,proposal);assert.throws(()=>assertOrdinaryLeaderTerms(policy,{...proposal,amount_from:'1000001'}));
 assert.throws(()=>assertOrdinaryLeaderTerms(policy,{...proposal,coin_from:'9'}));
 assert.throws(()=>assertOrdinaryLeaderTerms(policy,{...proposal,protocol_version:'7'}));
 const historical=parseOrdinaryLeaderSupport(support(true),true);assert.equal('limits'in historical,false);
 const afterFunding=ordinaryLeaderActionProjection(metadata(true),'Submitted',false,false);
 assert(afterFunding.includes('publish-recovery:refund'));assert(!afterFunding.includes('fund-lock'));assert(!afterFunding.includes('retry-funding-intent'));
});
test('unsigned cold records never gain initial or retry authority, original requires saved backup and watch',()=>{
 assert.deepEqual(ordinaryLeaderActionProjection(metadata(),'ReservedUnsigned',false,true),[]);
 assert(!ordinaryLeaderActionProjection(metadata(),'ReservedUnsigned',true,false).includes('fund-lock'));
 assert(!ordinaryLeaderActionProjection({...metadata(),watchAcknowledged:false},'ReservedUnsigned',true,true).includes('fund-lock'));
 assert(ordinaryLeaderActionProjection(metadata(),'ReservedUnsigned',true,true).includes('fund-lock'));
});
test('signed unknown exposes exact retry separately from funding and native phase drives fixed effects',()=>{
 for(const state of ['Unknown','ExactBroadcastIntent'] as const){const actions=ordinaryLeaderActionProjection(metadata(),state,false,false);assert(actions.includes('retry-funding-intent'));assert(!actions.includes('fund-lock'));assert(!actions.includes('release-msg5'));}
 let m:NativeSwapSettlementMetadata={...metadata(true),effects:metadata(true).effects.map(e=>e.kind==='msg5'?{...e,state:'submitted',attempts:1}:e)};
 const actions=ordinaryLeaderActionProjection(m,'Submitted',false,false);assert(actions.includes('prepare-wow-sweep'));assert(!actions.includes('release-msg5'));
 m={...m,effects:[...m.effects,{kind:'wow-sweep',digest32:h(9),attempts:1,state:'unknown'}]};
 const retained=ordinaryLeaderActionProjection(m,'Submitted',false,false);assert(retained.includes('publish-recovery:wow-sweep'));assert(!retained.includes('prepare-wow-sweep'));
});

test('reviewed content is independent of producer commit, while the caller source still requires exact provenance shape',async()=>{
 const {ordinaryLeaderArtifactMatches}=await import('../native-ordinary-leader-admission');const selected=parseOrdinaryLeaderSupport(support(),false);
 for(const commit of ['a'.repeat(40),'b'.repeat(40)])assert(ordinaryLeaderArtifactMatches(selected,{...selected.source,sourceCommit40:commit}));
 assert(!ordinaryLeaderArtifactMatches(selected,{...selected.source,sourceCommit40:'0'.repeat(40)}));
 assert(!ordinaryLeaderArtifactMatches(selected,{...selected.source,sourceCommit40:'a'.repeat(40),productWasmDigest32:h(98)}));
 assert.throws(()=>parseOrdinaryLeaderSupport({...support(),source:{...support().source,sourceCommit40:'a'.repeat(40)}},false));
});
