import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ordinarySourceFixture} from './ordinary-source-fixture';
const source={nativeInputsDigest32:'12'.repeat(32),productWasmDigest32:'23'.repeat(32),productGlueDigest32:'34'.repeat(32),walletWasmDigest32:'45'.repeat(32)};
const common={schema:1,reviewSha256:'56'.repeat(32),extensionId:'a'.repeat(32)};
const limits={ltcPrincipalAtoms:'110000',wowPrincipalAtoms:'11000000000',ltcFundingFeeAtoms:'1000',wowDepositFeeAtoms:'2000',wowSweepFeeAtoms:'3000'};
test('browser source fixtures can open each reviewed role independently while desktop remains closed',async()=>{
 const leader={...common,network:'mainnet',role:'leader',coinFrom:'LTC',coinTo:'WOW',protocol:7,swapType:5,surface:'persistent-browser-mv3',source:{...source,algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'}};
 await ordinarySourceFixture('leader',{
  reviewedOrdinaryLeaderAdmission:{...leader,purpose:'ordinary-native-ltc-leader',limits:{ltcPrincipalAtoms:limits.ltcPrincipalAtoms,wowPrincipalAtoms:limits.wowPrincipalAtoms,ltcFundingFeeAtoms:limits.ltcFundingFeeAtoms,wowSweepFeeAtoms:limits.wowSweepFeeAtoms}},
  reviewedHistoricalLeaderSupport:{...leader,purpose:'historical-native-ltc-leader'},
 },owner=>{assert.equal(owner.currentOrdinaryLeaderAdmission().purpose,'ordinary-native-ltc-leader');assert.equal(owner.currentHistoricalLeaderSupport().purpose,'historical-native-ltc-leader');assert.equal(owner.currentOrdinaryLeaderAdmission('desktop'),null);assert.equal(owner.currentHistoricalLeaderSupport('desktop'),null);});
 const follower={...common,surface:'browser',source:{...source,algorithmId:'BasicSwap/LTC-WOW/follower-recovery/v1'}};
 await ordinarySourceFixture('follower',{
  reviewedOrdinaryBrowserFollowerAdmission:{...follower,purpose:'ordinary-forward-follower',limits:{ltcPrincipalAtoms:limits.ltcPrincipalAtoms,wowPrincipalAtoms:limits.wowPrincipalAtoms,wowDepositFeeAtoms:limits.wowDepositFeeAtoms}},
  reviewedHistoricalBrowserFollowerSupport:{...follower,purpose:'historical-forward-follower'},
 },owner=>{assert.equal(owner.currentOrdinaryFollowerAdmission('browser').purpose,'ordinary-forward-follower');assert.equal(owner.currentHistoricalFollowerSupport('browser').purpose,'historical-forward-follower');assert.equal(owner.currentOrdinaryFollowerAdmission('desktop'),null);assert.equal(owner.currentHistoricalFollowerSupport('desktop'),null);});
 const reverse={...common,surface:'browser',source:{...source,algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'}};
 await ordinarySourceFixture('reverse',{
  reviewedOrdinaryBrowserReverseMakerAdmission:{...reverse,purpose:'ordinary-reverse-maker',limits},
  reviewedHistoricalBrowserReverseMakerSupport:{...reverse,purpose:'historical-reverse-maker'},
  reviewedOrdinaryBrowserReverseRequesterAdmission:{...reverse,purpose:'ordinary-reverse-requester',limits},
  reviewedHistoricalBrowserReverseRequesterSupport:{...reverse,purpose:'historical-reverse-requester'},
 },owner=>{for(const name of ['currentOrdinaryReverseMakerAdmission','currentHistoricalReverseMakerSupport','currentOrdinaryReverseRequesterAdmission','currentHistoricalReverseRequesterSupport']){assert.equal(owner[name]('browser').surface,'browser');assert.equal(owner[name]('desktop'),null);}});
 // Separate physical modules cannot inherit a prior fixture's admitted selector.
 for(const kind of ['leader','follower','reverse'] as const)await ordinarySourceFixture(kind,{},owner=>{
  for(const [name,value] of Object.entries(owner))if(name.startsWith('current')&&typeof value==='function')for(const surface of ['browser','desktop'])assert.equal(value(surface),null);
 });
});
