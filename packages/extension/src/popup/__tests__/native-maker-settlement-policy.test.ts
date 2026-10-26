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

import {currentFirstNativeLeaderAdmission,firstNativeLeaderClientSourceIdentity,validateFirstNativeLeaderAdmission,assertFirstNativeLeaderPlan,nativeLeaderApprovalCommitment} from '../../../../core/src/internal/native-first-leader-admission';
import {assertFirstMakerConstraints,assertFirstMakerFundingCaps} from '../native-maker-settlement-policy';
function firstPolicyData(){return{schema:1,purpose:'first-native-ltc-leader',campaign32:h(1),case32:h(2),allocationDigest32:h(3),walletFingerprint:h(4),extensionId:'a'.repeat(32),surface:'persistent-browser-mv3',
 ltcAllocationAtoms:'203100',wowAllocationAtoms:'50000000100',proposal:{protocol_version:'7',coin_from:'3',coin_to:'9',amount_from:'101000',amount_to:'50000000000',min_bid_amount:'101000',time_valid:'900',lock_type:'2',lock_value:'172800',swap_type:'5',fee_from:'1000',fee_to:'260000000',deadline:'2000000000',message_nets:'nostr'},
 relayUrls:['wss://relay.example.invalid/'],discoveryRecipient33:'02'+'11'.repeat(32),backend:{url:'https://backend.example.invalid/api/v1',dialect:'namespaced',identity32:h(5)},
 source:{sourceCommit40:'1'.repeat(40),nativeInputsDigest32:h(6),productWasmDigest32:h(7),productGlueDigest32:h(8),walletWasmDigest32:h(9),algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'},clientSourceCommit40:'2'.repeat(40),
 fees:{fundingAtoms:'100',successAtoms:'1000',refundAtoms:'101000',refundSpendAtoms:'101000',wowSweepAtoms:'100'}};}
test('real-maker policy remains unavailable without full source provenance and pure validation grants nothing',()=>{
 assert.equal(firstNativeLeaderClientSourceIdentity(),null);assert.throws(()=>currentFirstNativeLeaderAdmission());
 const input=firstPolicyData(),policy=validateFirstNativeLeaderAdmission(input);assert(Object.isFrozen(policy));assert(Object.isFrozen(policy.proposal));
 assertFirstMakerConstraints(policy,policy.proposal,policy.backend.url,policy.backend.dialect,policy.relayUrls,policy.walletFingerprint,Number(policy.proposal.deadline));
 assert.throws(()=>assertMakerInitialFundingAdmission());
 for(const changed of [{...input,approval:true},{...input,fees:{...input.fees,refundAtoms:'100999'}},{...input,ltcAllocationAtoms:'203099'},
   {...input,proposal:{...input.proposal,lock_value:'7680'}},{...input,proposal:{...input.proposal,message_nets:'smsg'}},
   {...input,proposal:{...input.proposal,min_bid_amount:'100001'}}])assert.throws(()=>validateFirstNativeLeaderAdmission(changed));
 let reads=0;assert.throws(()=>validateFirstNativeLeaderAdmission({...input,get source(){reads++;throw Error('PRIVATE_CANARY');}}));assert.equal(reads,0);
 const altered={...policy.proposal,amount_to:'50000000001'};assert.throws(()=>assertFirstMakerConstraints(policy,altered,policy.backend.url,policy.backend.dialect,policy.relayUrls,policy.walletFingerprint,2000000000));
 for(const [url,dialect,relays,wallet,until] of [[policy.backend.url,'flat',policy.relayUrls,policy.walletFingerprint,2000000000],['https://other.invalid/',policy.backend.dialect,policy.relayUrls,policy.walletFingerprint,2000000000],[policy.backend.url,policy.backend.dialect,['wss://other.invalid/'],policy.walletFingerprint,2000000000],[policy.backend.url,policy.backend.dialect,policy.relayUrls,h(10),2000000000],[policy.backend.url,policy.backend.dialect,policy.relayUrls,policy.walletFingerprint,2000000001]] as const)
  assert.throws(()=>assertFirstMakerConstraints(policy,policy.proposal,url,dialect,relays,wallet,until));
});
test('actual lock amount reserves a conservative combined recovery bound separately from fee rates',()=>{
 const policy=validateFirstNativeLeaderAdmission(firstPolicyData());
 assertFirstNativeLeaderPlan(policy,{amountAtoms:'101000',feeAtoms:'100'});assertFirstMakerFundingCaps(policy,'101000','100','100');
 for(const plan of [{amountAtoms:'101001',feeAtoms:'100'},{amountAtoms:'101000',feeAtoms:'101'}])assert.throws(()=>assertFirstNativeLeaderPlan(policy,plan));
 assert.throws(()=>assertFirstMakerFundingCaps(policy,'101000','101'));assert.throws(()=>assertFirstMakerFundingCaps(policy,'101000','100','101'));
 assert.throws(()=>assertFirstNativeLeaderPlan({...policy,fees:{...policy.fees,refundSpendAtoms:'100999'}},{amountAtoms:'101000',feeAtoms:'100'}));
 const same=nativeLeaderApprovalCommitment(h(1),h(2),policy.proposal);assert.equal(same,nativeLeaderApprovalCommitment(h(1),h(2),{...policy.proposal}));
 assert.notEqual(same,nativeLeaderApprovalCommitment(h(1),h(2),{...policy.proposal,amount_to:'50000000001'}));
});

test('actual compiled client getter is unavailable absent producer and recognizes only fixed full source metadata',async()=>{
 const {build}=await import('esbuild'),{fileURLToPath}=await import('node:url');
 for(const value of [undefined,null,'display-short','0'.repeat(40),'A'.repeat(40),'2'.repeat(40)]){
  const result=await build({entryPoints:[fileURLToPath(new URL('../../../../core/dist/internal/native-first-leader-admission.js',import.meta.url))],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent',
   ...(value===undefined?{}:{define:{'import.meta.__SMIRK_FIRST_NATIVE_LEADER_CLIENT_SOURCE_COMMIT40__':JSON.stringify(value)}})});
  const entry=result.outputFiles[0];assert(entry);const module=await import('data:text/javascript;base64,'+Buffer.from(entry.contents).toString('base64'));
  assert.equal(module.firstNativeLeaderClientSourceIdentity(),value==='2'.repeat(40)?value:null);assert.throws(()=>module.currentFirstNativeLeaderAdmission());
 }
});

/** Actual private selectors with inert case data; this cannot create a wallet or funding grant. */
async function firstCaseSelectionModel(template:unknown,source:unknown){
 const {readFile}=await import('node:fs/promises'),ts=await import('typescript');
 const text=await readFile(new URL('../../../../core/src/internal/native-first-leader-admission.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('native-first-leader-admission.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const functions=['firstNativeLeaderClientSourceIdentity','selectedFirstNativeLeaderAdmission','currentFirstNativeLeaderAdmission','firstNativeLeaderRequiresLedger','data','hash'];
 const declarations=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name&&functions.includes(node.name.text)
  ||ts.isVariableStatement(node)&&node.declarationList.declarations.some(value=>ts.isIdentifier(value.name)&&['caseFields','validatedPolicies'].includes(value.name.text)));
 for(const name of functions)assert(declarations.some(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name));
 const body=ts.transpileModule(declarations.map(node=>node.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 return new Function('firstNativeLeaderAdmission','clientSourceIdentity','validateFirstNativeLeaderAdmission','refuse',body+';return {current:currentFirstNativeLeaderAdmission,managed:firstNativeLeaderRequiresLedger};')(
  template,source,validateFirstNativeLeaderAdmission,(cause:string):never=>{throw new Error(cause);}) as {current():ReturnType<typeof validateFirstNativeLeaderAdmission>;managed(fingerprint:string):boolean};
}
test('one fixed case template resolves different actual client builds without a containing-commit literal',async()=>{
 const {clientSourceCommit40:_previous,...template}=firstPolicyData();
 const first=await firstCaseSelectionModel(template,'a'.repeat(40)),second=await firstCaseSelectionModel(template,'b'.repeat(40));
 const a=first.current(),b=second.current();assert.equal(a.clientSourceCommit40,'a'.repeat(40));assert.equal(b.clientSourceCommit40,'b'.repeat(40));
 assert.deepEqual({...a,clientSourceCommit40:undefined},{...b,clientSourceCommit40:undefined});
 assert.equal(a.source.sourceCommit40,template.source.sourceCommit40);assert.notEqual(a.source.sourceCommit40,a.clientSourceCommit40);
 assert.equal(first.current(),a);assert(Object.isFrozen(a));assert(Object.isFrozen(a.source));
 assert.equal(first.managed(template.walletFingerprint),true);assert.equal(first.managed(h(99)),false);
 assert(!Object.hasOwn(template,'clientSourceCommit40'));assert.throws(()=>currentFirstNativeLeaderAdmission());assert.throws(()=>assertMakerInitialFundingAdmission());
});
test('unavailable producer identity keeps the configured wallet managed and never accepts a caller commit',async()=>{
 const {clientSourceCommit40:_previous,...template}=firstPolicyData();
 for(const source of [undefined,null,'display-short','0'.repeat(40),'A'.repeat(40)]){
  const owner=await firstCaseSelectionModel(template,source);assert.throws(()=>owner.current());assert.equal(owner.managed(template.walletFingerprint),true);assert.equal(owner.managed(h(99)),false);
 }
 const closed=await firstCaseSelectionModel(null,'a'.repeat(40));assert.throws(()=>closed.current());assert.equal(closed.managed(template.walletFingerprint),false);
 const injected=await firstCaseSelectionModel({...template,clientSourceCommit40:'a'.repeat(40)},'a'.repeat(40));assert.throws(()=>injected.current());assert.throws(()=>injected.managed(template.walletFingerprint));
 let reads=0;const accessor=await firstCaseSelectionModel({...template,get walletFingerprint(){reads++;throw Error('PRIVATE_CANARY');}},'a'.repeat(40));
 assert.throws(()=>accessor.current());assert.throws(()=>accessor.managed(template.walletFingerprint));assert.equal(reads,0);
 const data=validateFirstNativeLeaderAdmission({...template,clientSourceCommit40:'a'.repeat(40)});assert.equal(data.clientSourceCommit40,'a'.repeat(40));
 assert.throws(()=>currentFirstNativeLeaderAdmission());assert.throws(()=>assertMakerInitialFundingAdmission());
});
