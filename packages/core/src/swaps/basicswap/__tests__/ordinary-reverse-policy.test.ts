import {ordinarySourceFixture} from '../../../__tests__/ordinary-source-fixture';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseOrdinaryReverseSupport,assertOrdinaryReverseMakerTerms,assertOrdinaryReverseRequesterTerms,type OrdinaryReverseAdmission} from '../../../internal/native-ordinary-reverse-admission';
const source={nativeInputsDigest32:'1'.repeat(64),productWasmDigest32:'2'.repeat(64),productGlueDigest32:'3'.repeat(64),walletWasmDigest32:'4'.repeat(64),algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'};
const limits={ltcPrincipalAtoms:'10000000',wowPrincipalAtoms:'50000000000',ltcFundingFeeAtoms:'2000',wowDepositFeeAtoms:'300000000',wowSweepFeeAtoms:'500000000'};
const policy=(purpose:string)=>({schema:1,purpose,reviewSha256:'5'.repeat(64),surface:'browser',extensionId:'a'.repeat(32),source,...(purpose.startsWith('ordinary-')?{limits}:{})});
test('closed reverse source fixture refuses each participant and history purpose',async()=>ordinarySourceFixture('reverse',{},async({currentOrdinaryReverseMakerAdmission,currentHistoricalReverseMakerSupport,currentOrdinaryReverseRequesterAdmission,currentHistoricalReverseRequesterSupport})=>{
 for(const surface of ['browser','desktop'] as const)for(const current of [currentOrdinaryReverseMakerAdmission,currentHistoricalReverseMakerSupport,currentOrdinaryReverseRequesterAdmission,currentHistoricalReverseRequesterSupport])assert.equal(current(surface),null);
 for(const current of [currentOrdinaryReverseMakerAdmission,currentHistoricalReverseMakerSupport,currentOrdinaryReverseRequesterAdmission,currentHistoricalReverseRequesterSupport])assert.throws(()=>current('other' as never));
}));
test('reverse source parser keeps initial and historical participant domains separate',()=>{
 for(const purpose of ['ordinary-reverse-maker','historical-reverse-maker','ordinary-reverse-requester','historical-reverse-requester'] as const){
  const parsed=parseOrdinaryReverseSupport(policy(purpose),purpose);assert.equal(parsed.purpose,purpose);assert.ok(Object.isFrozen(parsed)&&Object.isFrozen(parsed.source));
  for(const other of ['ordinary-reverse-maker','historical-reverse-maker','ordinary-reverse-requester','historical-reverse-requester'] as const)if(other!==purpose)assert.throws(()=>parseOrdinaryReverseSupport(policy(purpose),other));
  assert.throws(()=>parseOrdinaryReverseSupport({...policy(purpose),source:{...source,sourceCommit40:'a'.repeat(40)}},purpose));
 }
});
test('reverse limits retain WOW-first offer order and each chain fee cap',()=>{
 const maker=parseOrdinaryReverseSupport(policy('ordinary-reverse-maker'),'ordinary-reverse-maker') as OrdinaryReverseAdmission,requester=parseOrdinaryReverseSupport(policy('ordinary-reverse-requester'),'ordinary-reverse-requester') as OrdinaryReverseAdmission;
 const terms={protocol_version:'8',coin_from:'9',coin_to:'3',swap_type:'5',amount_from:'50000000000',amount_to:'10000000',fee_from:'260000000',fee_to:'1000'};
 assert.doesNotThrow(()=>assertOrdinaryReverseMakerTerms(maker,terms,'300000000'));assert.doesNotThrow(()=>assertOrdinaryReverseRequesterTerms(requester,terms,'2000'));
 assert.throws(()=>assertOrdinaryReverseMakerTerms(requester,terms,'1'));assert.throws(()=>assertOrdinaryReverseRequesterTerms(maker,terms,'1'));
 assert.throws(()=>assertOrdinaryReverseRequesterTerms(requester,{...terms,protocol_version:'7'},'1'));
 assert.throws(()=>assertOrdinaryReverseMakerTerms(maker,terms,'300000001'));assert.throws(()=>assertOrdinaryReverseRequesterTerms(requester,terms,'2001'));
 for(const change of [{protocol_version:'7'},{coin_from:'3',coin_to:'9'},{amount_from:'50000000001'},{amount_to:'10000001'},{fee_from:'0'},{fee_to:'18446744073709551616'}])assert.throws(()=>assertOrdinaryReverseMakerTerms(maker,{...terms,...change},'1'));
});
test('desktop reverse support rejects accessor, sparse and foreign platform surfaces',()=>{
 const purpose='historical-reverse-maker' as const,base={...policy(purpose),surface:'desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleTypes:['app']};delete (base as {extensionId?:string}).extensionId;
 assert.equal(parseOrdinaryReverseSupport(base,purpose).surface,'desktop');let invoked=false;
 const bad=Object.defineProperty({...base},'source',{get(){invoked=true;return source;}});assert.throws(()=>parseOrdinaryReverseSupport(bad,purpose));assert.equal(invoked,false);
 const sparse=Array(2);sparse[1]='app';assert.throws(()=>parseOrdinaryReverseSupport({...base,bundleTypes:sparse},purpose));
 assert.throws(()=>parseOrdinaryReverseSupport({...base,appIdentifier:'example.invalid'},purpose));assert.throws(()=>parseOrdinaryReverseSupport({...base,extensionId:'a'.repeat(32)},purpose));
});
