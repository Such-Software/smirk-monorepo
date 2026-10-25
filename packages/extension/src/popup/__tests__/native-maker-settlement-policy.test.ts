/** Pure public calculations and closed DTO checks, not wallet, source or funding authority. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateSettlementPolicy} from '@smirk/core/internal/wallet-authority';
import {makerWowTip,makerWowFeeQuote,assertMakerOrigin,makerSweepFeeCap,makerSettlementPolicy,makerSettlementRequest,
  makerSettlementViewContext,makerSettlementContext,assertMakerSettlementContext,assertMakerInitialFundingAdmission,NativeMakerSettlementPolicyRefusal} from '../native-maker-settlement-policy';
const denied=(error:unknown)=>error instanceof NativeMakerSettlementPolicyRefusal;
const h=(n:number)=>n.toString(16).padStart(64,'0');
const input=()=>({destination:'W'.repeat(97),maxFeeAtoms:'100',amountWowAtoms:'100000000000',feePerWeight:'4',feeMask:'1000',
  restoreOrigin:100,currentTip:103,nowSeconds:1000,ownerDeadlineSeconds:3000,peerDeadlineSeconds:2500});
test('daemon count converts to a positive zero-based tip without null or unsafe fallbacks',()=>{
  assert.equal(makerWowTip(1001),1000);
  for(const value of [undefined,null,0,1,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1001'])assert.throws(()=>makerWowTip(value),denied);
});
test('a fee quote needs positive exact integers but not owned WOW outputs',()=>{
  assert.deepEqual(makerWowFeeQuote({outputs:[],per_byte_fee:4,fee_mask:1000}),{feePerWeight:'4',feeMask:'1000'});
  for(const value of [null,{}, {outputs:[],per_byte_fee:0,fee_mask:1},{outputs:[],per_byte_fee:1,fee_mask:0},
    {outputs:[],per_byte_fee:1.5,fee_mask:1},{outputs:[],per_byte_fee:Number.MAX_SAFE_INTEGER+1,fee_mask:1},
    {outputs:[],per_byte_fee:'4',fee_mask:1},{outputs:null,per_byte_fee:4,fee_mask:1}])assert.throws(()=>makerWowFeeQuote(value),denied);
  let accessed=false;assert.throws(()=>makerWowFeeQuote({outputs:[],get per_byte_fee(){accessed=true;return 4;},fee_mask:1}),denied);assert.equal(accessed,false);
});
test('origin is retained across later observations and rejects rollback or excess backfill',()=>{
  assertMakerOrigin(100,100);assertMakerOrigin(100,132,131);
  for(const [origin,tip,previous] of [[100,133,100],[100,100,101],[100,99,100],[100,101,99],[0,1,1]])assert.throws(()=>assertMakerOrigin(origin!,tip!,previous!),denied);
});
test('canonical policy uses the explicit cap and fee quote with all fixed chain floors',()=>{
  const text=makerSettlementPolicy(input()),value=validateSettlementPolicy(text);
  assert.equal(value.wowMaxFee,'100');assert.equal(value.wowFeePerWeight,'4');assert.equal(value.wowFeeMask,'1000');
  assert.equal(value.wowRestoreOrigin,'100');assert.equal(value.fundingValidUntil,'1600');assert.equal(value.wowDestination,input().destination);
  assert.equal(value.wowMinConfirmations,10);assert.equal(value.ltcLockMinConfirmations,6);assert.equal(value.ltcReleaseMarginSeconds,3600);assert.equal(value.refundSpendMinConfirmations,6);
  assert.equal(JSON.stringify(value),text);
});
test('funding cutoff never exceeds the original owner, peer or original wallet lifetime',()=>{
  for(const [change,until] of [[{ownerDeadlineSeconds:1300},'1300'],[{peerDeadlineSeconds:1200},'1200'],[{originalWalletExpiryMs:1100999},'1100']] as const)
    assert.equal(validateSettlementPolicy(makerSettlementPolicy({...input(),...change})).fundingValidUntil,until);
  for(const change of [{ownerDeadlineSeconds:1000},{peerDeadlineSeconds:999},{originalWalletExpiryMs:1000000},{nowSeconds:NaN},{nowSeconds:Number.MAX_SAFE_INTEGER+1}])
    assert.throws(()=>makerSettlementPolicy({...input(),...change}),denied);
});
test('a cap is canonical, positive and strictly below the negotiated WOW amount',()=>{
  assert.equal(makerSweepFeeCap('1','2'),'1');
  for(const maximum of ['0','01','1.0','-1','100000000000','100000000001','18446744073709551616'])assert.throws(()=>makerSweepFeeCap(maximum,input().amountWowAtoms),denied);
  assert.throws(()=>makerSettlementPolicy({...input(),destination:'not a WOW address'}),denied);
});
test('all request forms are copied and frozen, without granting any execution',()=>{
  const requests=[{action:'register-wow-watch'},{action:'fund-lock'},{action:'retry-funding-intent'},{action:'prepare-wow-sweep'},
    {action:'observe-wow',transaction32:h(1)},{action:'publish-msg4',retry:false},{action:'release-msg5',retry:true},
    ...(['refund','refund-spend','wow-sweep'] as const).map(kind=>({action:'publish-recovery',kind,retry:false}))];
  for(const request of requests){const copy=makerSettlementRequest(request);assert.deepEqual(copy,request);assert.notEqual(copy,request);assert(Object.isFrozen(copy));}
});
test('unknown actions, arbitrary fields and getters cannot cross the closed request boundary',()=>{
  for(const request of [null,[],{}, {action:'sign'},{action:'fund-lock',approved:true},{action:'observe-wow',transaction32:'x'},
    {action:'publish-msg4',retry:1},{action:'publish-recovery',kind:'anything',retry:false},{action:'publish-recovery',kind:{toString(){throw Error('must not coerce');}},retry:false}])
    assert.throws(()=>makerSettlementRequest(request),denied);
  let accessed=false;assert.throws(()=>makerSettlementRequest({get action(){accessed=true;return 'fund-lock';}}),denied);assert.equal(accessed,false);
});
test('view contexts retain exact case/revision labels as immutable stale-callback checks only',()=>{
  const metadata={session32:h(1),graphDigest32:h(2),capsuleDigest32:h(3),checkpointDigest32:h(4),checkpointRevision:'7',unsignedLockTxid:h(5)};
  const value=makerSettlementContext('actual-manager',4,metadata as never);assert.equal(value.revision,4);assert.equal(value.checkpointRevision,'7');assert(Object.isFrozen(value));
  metadata.checkpointRevision='8';assert.equal(value.checkpointRevision,'7');
  for(const change of [{revision:-1},{revision:1.5},{checkpointRevision:'18446744073709551616'},{scopeKey:''},{session32:'x'},{approved:true}])
    assert.throws(()=>makerSettlementViewContext({...value,...change}),denied);
});
test('new maker LTC funding remains closed without genuine backup/inventory/monitor/case admission',()=>{
  assert.throws(()=>assertMakerInitialFundingAdmission(),error=>denied(error)&&(error as NativeMakerSettlementPolicyRefusal).cause==='funding');
});

test('the final public context predicate rejects any intervening revision or case change',()=>{
 const context=makerSettlementViewContext({scopeKey:'case',revision:4,session32:h(1),graphDigest32:h(2),capsuleDigest32:h(3),checkpointDigest32:h(4),checkpointRevision:'7',unsignedLockTxid:h(5)});
 assertMakerSettlementContext(context,{...context});
 for(const change of [{revision:5},{scopeKey:'other'},{session32:h(6)},{graphDigest32:h(6)},{capsuleDigest32:h(6)},{checkpointDigest32:h(6)},{checkpointRevision:'8'},{unsignedLockTxid:h(6)}])
  assert.throws(()=>assertMakerSettlementContext(context,{...context,...change}),denied);
});
