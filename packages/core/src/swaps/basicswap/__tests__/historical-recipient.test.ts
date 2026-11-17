import {LEGACY_NATIVE_CHAIN_PAIR,nativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,nativePairDirectionTag} from '../chain-pair';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {fixture} from './backup-archive-fixtures';
import {backupMetadata} from '../settlement-backup';
import {canonicalJson} from '../../../state/session-state';
import {settlementHash,settlementDigest,validateSettlementPolicy} from '../settlement-record';
import {validateRecoveryDescriptor} from '../protocol-recovery';
import {firstNativeCreditFixture} from '../../../../../e2e/fixtures/native-first-leader-credit-fixture';
import {hexToBytes} from '@noble/hashes/utils';
import {Transaction} from '@scure/btc-signer';
async function model(){
 const f=await fixture(),source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
 const ast=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const names=['readLeaderSettlementFundingPhase','historicalClaimRequests','observeHistoricalLeaderClaim','observeSettlementLtc','historicalRecipients','historicalRecipientHosts','historicalSweepAttempts','historicalSweepDispatches','historicalRecipientMetadata','bindHistoricalLeaderRecipient','observeHistoricalLeaderSweep','observeHistoricalLeaderFunding','dispatchSettlementEffect'];
 const parts=ast.statements.filter(n=>ts.isFunctionDeclaration(n)?!!n.name&&names.includes(n.name.text):ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&names.includes(d.name.text))).map(n=>n.getText(ast).replace(/^export /,''));
 const js=ts.transpileModule(parts.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const descriptor=JSON.parse(f.bundle.selected.descriptorJson),recovery=JSON.parse(descriptor.recoveryDescriptorJson);
 recovery.publicContextJson=JSON.stringify({maker:{numbers:[7,3,9,1000,11000000000,1000,3600,2,7680,5]}});
 descriptor.recoveryDescriptorJson=JSON.stringify(recovery);descriptor.recoveryDescriptorDigest32=settlementDigest(new TextEncoder().encode(descriptor.recoveryDescriptorJson));
 const policy=JSON.parse(descriptor.policyJson);policy.wowDestination=f.wallet.addresses.wow;descriptor.policyJson=JSON.stringify(policy);
 const metadata={...f.bundle.nativeMetadata,fundingObserved:true,watchAcknowledged:true};
 const descriptorJson=JSON.stringify(descriptor);let live=true,reads=0,closes=0,posts=0,outcome='submitted',mutateSecond=false;
 const inventory={},funding={operation32:descriptor.reservationOperation32,planDigest32:descriptor.planDigest32,authorityHistory32:descriptor.authorityHistory32,
 capsuleDigest32:metadata.capsuleDigest32,fundingTxid32:descriptor.unsignedLockTxid,fundingWireDigest32:'ad'.repeat(32),fundingState:'Submitted',amountAtoms:'1000'};
 const record={phase:'Ready',descriptor:descriptorJson,revision:Number(metadata.checkpointRevision),capsule:{digest32:metadata.checkpointDigest32}};
 const state={wallet:f.wallet,id:f.caseId,descriptor,descriptorJson,readback:metadata.checkpointDigest32,committed:metadata.checkpointDigest32,revision:record.revision,
 relayUrls:[],runtime:{observe(){current();},client:{},signal:new AbortController().signal,trackTerminal(){}},store:{async readCase(){return record;}}};const host={},grant={};
 const current=(s=state)=>{if(s!==state||!live)throw Error('refused');};
 const owner=(h:unknown)=>{if(h!==host)throw Error('refused');current();return state;};
 const keyStore={utxoSpendGateFor(wallet:unknown,asset:unknown){assert.equal(wallet,f.wallet);assert.equal(asset,'ltc');return{async openBackupSnapshot(){return{async read(){reads++;return inventory;},async close(){closes++;}};}};}};
 const readFunding=(i:unknown)=>{assert.equal(i,inventory);return {...funding,...(mutateSecond&&reads===2?{fundingWireDigest32:'ef'.repeat(32)}:{})};};
 const scope=(h:unknown,g:unknown)=>{owner(h);if(g!==grant)throw Error('refused');return{assertCurrent:current};};
 const readsLtc:unknown[]=[];let ltcResponse:any={data:{source_id:'ac'.repeat(32),tip:{height:'100'},claim:null}};
 const api=new Function('settlementPair','leaderSettlementFundingPhase','settlementOwner','settlementOwnerFromState','refused','backupMetadata','validateSettlementPolicy','validateRecoveryDescriptor','WalletKeystore','historicalSettlementFunding','canonicalJson','settlementDigest','settlementHash','settlementTransport','firstNativeLeaderHosts','dispatchSettlementWire','transportLtc','fundingWatchCall','settlementGrant','Transaction','hexToBytes','refreshSettlementTransportNative',js+';return {readLeaderSettlementFundingPhase,bindHistoricalLeaderRecipient,observeHistoricalLeaderSweep,observeHistoricalLeaderFunding,observeHistoricalLeaderClaim,observeSettlementLtc,dispatchSettlementEffect};')(
 (value:unknown)=>{assert.equal(value,state);return LEGACY_NATIVE_CHAIN_PAIR;},
 (i:unknown)=>{const f=readFunding(i);return {state:f.fundingState,capsuleDigest32:f.capsuleDigest32};},owner,current,()=>Error('refused'),backupMetadata,validateSettlementPolicy,validateRecoveryDescriptor,keyStore,readFunding,canonicalJson,settlementDigest,settlementHash,scope,new WeakMap(),async()=>{posts++;return{schema:1,kind:'wow-sweep',localId:'aa'.repeat(32),outcome};},async(sc:any,r:unknown)=>{sc.assertCurrent();readsLtc.push(r);return ltcResponse;},()=>{},(h:unknown,g:unknown)=>{scope(h,g);return{state,action:'release-msg5'};},Transaction,hexToBytes,async(sc:any)=>sc.assertCurrent());
 return{...f,api,host,grant,state,metadata,record,funding,readsLtc,setLtc:(v:unknown)=>{ltcResponse=v;},get reads(){return reads;},get closes(){return closes;},get posts(){return posts;},unknown(){outcome='unknown';},submitted(){outcome='submitted';},changeSecond(){mutateSecond=true;},revoke(){live=false;}};
}
test('historical recipient binds exact retained funded session and only actual native sweep wire',async()=>{
 const f=await model();try{
  const binding=await f.api.bindHistoricalLeaderRecipient(f.host,JSON.stringify(f.metadata));assert.equal(f.reads,2);assert.equal(f.closes,1);
  const identity=f.api.observeHistoricalLeaderFunding(binding,JSON.stringify(f.metadata));
  assert.equal(identity.fundingTxid32,f.funding.fundingTxid32);assert.equal(identity.offerId28,JSON.parse(f.state.descriptor.recoveryDescriptorJson).session.offerId28);assert.equal(identity.canFund,false);
  assert.throws(()=>f.api.observeHistoricalLeaderFunding({...binding},JSON.stringify(f.metadata)));
  assert.throws(()=>f.api.observeHistoricalLeaderFunding(binding,JSON.stringify({...f.metadata,capsuleDigest32:'af'.repeat(32)})));
  await assert.rejects(f.api.observeHistoricalLeaderSweep({...binding},JSON.stringify(f.metadata)));
  await assert.rejects(f.api.observeHistoricalLeaderSweep(binding,JSON.stringify(f.metadata)));
  const credit=firstNativeCreditFixture(),wire=hexToBytes(credit.evidence.transaction_blob),txid=credit.identity.transaction32;
  await f.api.dispatchSettlementEffect(f.host,f.grant,'wow-sweep',wire,txid);
  const final={...f.metadata,effects:[...f.metadata.effects,{kind:'wow-sweep',digest32:settlementDigest(wire),state:'submitted',attempts:1}]};
  const result=await f.api.observeHistoricalLeaderSweep(binding,JSON.stringify(final));
  assert.equal(result.kind,'historical-native-wow-sweep');assert.equal(result.canFund,false);assert.equal(result.financialAuthority,false);
  assert.equal(result.transaction32,txid);assert.equal(result.wireDigest32,settlementDigest(wire));assert.equal(result.session32,f.state.descriptor.session32);
  assert.equal('case32'in result,false);assert.equal('clientSourceCommit40'in result,false);
  await assert.rejects(f.api.dispatchSettlementEffect(f.host,f.grant,'wow-sweep',new Uint8Array([...wire,1]),txid));assert.equal(f.posts,1);
  for(const change of [{...final,capsuleDigest32:'af'.repeat(32)},{...final,session32:'af'.repeat(32)},{...final,checkpointDigest32:'af'.repeat(32)}])await assert.rejects(f.api.observeHistoricalLeaderSweep(binding,JSON.stringify(change)));
  f.revoke();await assert.rejects(f.api.observeHistoricalLeaderSweep(binding,JSON.stringify(final)));
 }finally{f.close();}
});
test('changed capsule, session, funding origin, source lifetime and readback cannot bind a historical recipient',async()=>{
 for(const change of [
  (f:Awaited<ReturnType<typeof model>>)=>{f.metadata.capsuleDigest32='af'.repeat(32);},
  (f:Awaited<ReturnType<typeof model>>)=>{f.metadata.session32='af'.repeat(32);},
  (f:Awaited<ReturnType<typeof model>>)=>{f.metadata.fundingObserved=false;},
  (f:Awaited<ReturnType<typeof model>>)=>{f.record.capsule.digest32='af'.repeat(32);},
  (f:Awaited<ReturnType<typeof model>>)=>{f.record.descriptor=JSON.stringify({...f.state.descriptor,backendIdentity32:'af'.repeat(32)});},
  (f:Awaited<ReturnType<typeof model>>)=>{f.changeSecond();},
  (f:Awaited<ReturnType<typeof model>>)=>{f.revoke();},
 ]){const f=await model();try{change(f);await assert.rejects(f.api.bindHistoricalLeaderRecipient(f.host,JSON.stringify(f.metadata)));assert.equal(f.posts,0);}finally{f.close();}}
});
test('unknown historical sweep dispatch retains wire identity without falsely granting recipient proof',async()=>{
 const f=await model();try{
  const binding=await f.api.bindHistoricalLeaderRecipient(f.host,JSON.stringify(f.metadata));f.unknown();
  await f.api.dispatchSettlementEffect(f.host,f.grant,'wow-sweep',new Uint8Array([1,2,3]),'aa'.repeat(32));
  await assert.rejects(f.api.observeHistoricalLeaderSweep(binding,JSON.stringify(f.metadata)));
  await assert.rejects(f.api.dispatchSettlementEffect(f.host,f.grant,'wow-sweep',new Uint8Array([1,2,4]),'aa'.repeat(32)));assert.equal(f.posts,1);
 }finally{f.close();}
});

test('historical claim polling uses only the captured native request and never grants a financial action',async()=>{
 const f=await model();try{
  const binding=await f.api.bindHistoricalLeaderRecipient(f.host,JSON.stringify(f.metadata));
  const metadata={...f.metadata,effects:f.metadata.effects.map(e=>e.kind==='msg5'?{...e,state:'submitted',attempts:1}:e)};
  assert.equal((await f.api.observeHistoricalLeaderClaim(binding,JSON.stringify(metadata))).cause,'request-unavailable');assert.equal(f.readsLtc.length,0);
  const raw='0200000001'+'00'.repeat(32)+'ffffffff0151ffffffff010100000000000000015100000000',txid=Transaction.fromRaw(hexToBytes(raw),{allowUnknownInputs:true,allowUnknownOutputs:true}).id;
  const request={lock_txid:f.funding.fundingTxid32,claim_txid:txid,refund_txid:'dd'.repeat(32),lock_script_pubkey:'0020'+'ab'.repeat(32),refund_script_pubkey:'0020'+'cd'.repeat(32)};
  await f.api.observeSettlementLtc(f.host,f.grant,JSON.stringify(request));
  let result=await f.api.observeHistoricalLeaderClaim(binding,JSON.stringify(metadata));assert.equal(result.status,'waiting');assert.equal(result.cause,'claim-unobserved');
  for(const [inclusion,height,status]of [[null,'100','waiting'],[{height:'100'},'104','waiting'],[{height:'100'},'105','ready']] as const){
   f.setLtc({data:{source_id:'ac'.repeat(32),tip:{height},claim:{transaction:txid,raw,inclusion}}});
   result=await f.api.observeHistoricalLeaderClaim(binding,JSON.stringify(metadata));assert.equal(result.status,status);assert.equal(result.canFund,false);assert.equal(result.financialAuthority,false);assert.equal(result.nativeVerificationRequired,true);
  }
  assert(f.readsLtc.every(r=>canonicalJson(r)===canonicalJson(request)));assert.equal(f.posts,0);
  f.setLtc({error:'inert unavailable'});assert.equal((await f.api.observeHistoricalLeaderClaim(binding,JSON.stringify(metadata))).status,'unknown');
  for(const edit of [{source_id:'ff'.repeat(32)},{claim:{transaction:txid,raw:raw.slice(0,-2)+'01',inclusion:{height:'100'}}}]){
   f.setLtc({data:{source_id:'ac'.repeat(32),tip:{height:'105'},claim:{transaction:txid,raw,inclusion:{height:'100'}},...edit}});await assert.rejects(f.api.observeHistoricalLeaderClaim(binding,JSON.stringify(metadata)));
  }
  await assert.rejects(f.api.observeHistoricalLeaderClaim({...binding},JSON.stringify(metadata)));f.revoke();await assert.rejects(f.api.observeHistoricalLeaderClaim(binding,JSON.stringify(metadata)));
 }finally{f.close();}
});

test('cold submitted MSG5 derives the native request without dispatch and rejects changed checkpoint or graph',async()=>{
 const f=await model();try{
  const metadata={...f.metadata,effects:f.metadata.effects.map(e=>e.kind==='msg5'?{...e,state:'submitted',attempts:1}:e)};
  const raw='0200000001'+'00'.repeat(32)+'ffffffff0151ffffffff010100000000000000015100000000',txid=Transaction.fromRaw(hexToBytes(raw),{allowUnknownInputs:true,allowUnknownOutputs:true}).id;
  let request={lock_txid:f.funding.fundingTxid32,claim_txid:txid,refund_txid:'dd'.repeat(32),lock_script_pubkey:'0020'+'ab'.repeat(32),refund_script_pubkey:'0020'+'cd'.repeat(32)};
  let nativeMetadata=JSON.stringify(metadata),calls=0;
  const checkpoint=JSON.stringify(f.record),effects=JSON.stringify(metadata.effects);
  const binding=await f.api.bindHistoricalLeaderRecipient(f.host,nativeMetadata,()=>{calls++;return{metadata:nativeMetadata,request:JSON.stringify(request)};});
  f.setLtc({data:{source_id:'ac'.repeat(32),tip:{height:'105'},claim:{transaction:txid,raw,inclusion:{height:'100'}}}});
  const result=await f.api.observeHistoricalLeaderClaim(binding,nativeMetadata);
  assert.equal(result.status,'ready');assert.equal(result.claimTxid32,txid);assert.equal(result.canFund,false);assert.equal(result.financialAuthority,false);
  assert.equal(calls,1);assert.equal(f.posts,0);assert.equal(JSON.stringify(f.record),checkpoint);assert.equal(JSON.stringify(metadata.effects),effects);
  const reads=f.readsLtc.length;nativeMetadata=JSON.stringify({...metadata,checkpointDigest32:'ee'.repeat(32)});
  await assert.rejects(f.api.observeHistoricalLeaderClaim(binding,JSON.stringify(metadata)));assert.equal(f.readsLtc.length,reads);
  nativeMetadata=JSON.stringify(metadata);request={...request,claim_txid:'ff'.repeat(32)};
  await assert.rejects(f.api.observeHistoricalLeaderClaim(binding,nativeMetadata));assert.equal(f.readsLtc.length,reads);
  request={...request,claim_txid:txid};f.setLtc({data:{source_id:'af'.repeat(32),tip:{height:'105'},claim:null}});
  await assert.rejects(f.api.observeHistoricalLeaderClaim(binding,nativeMetadata));
 }finally{f.close();}
});


test('cold submitted sweep authenticates retained public identity without dispatch or checkpoint mutation',async()=>{
 const f=await model();try{
  const credit=firstNativeCreditFixture(),wireDigest32=settlementDigest(hexToBytes(credit.evidence.transaction_blob));
  const metadata={...f.metadata,effects:[...f.metadata.effects,{kind:'wow-sweep',digest32:wireDigest32,state:'submitted',attempts:1}]};
  const text=JSON.stringify(metadata),before=JSON.stringify(f.record);
  const original={schema:1,kind:'retained-wow-sweep',session32:metadata.session32,graphDigest32:metadata.graphDigest32,
   capsuleDigest32:metadata.capsuleDigest32,checkpointDigest32:metadata.checkpointDigest32,checkpointRevision:metadata.checkpointRevision,
   transaction32:credit.identity.transaction32,wireDigest32,state:'submitted',attempts:1};
  let identity={...original},nativeMetadata=text;
  const binding=await f.api.bindHistoricalLeaderRecipient(f.host,text,undefined,()=>({metadata:nativeMetadata,identity:JSON.stringify(identity)}));
  const result=await f.api.observeHistoricalLeaderSweep(binding,text);
  assert.equal(result.transaction32,credit.identity.transaction32);assert.equal(result.wireDigest32,wireDigest32);
  assert.equal(result.canFund,false);assert.equal(result.financialAuthority,false);assert.equal(f.posts,0);
  assert.deepEqual(await f.api.observeHistoricalLeaderSweep(binding,text),result);assert.equal(JSON.stringify(f.record),before);
  await assert.rejects(f.api.observeHistoricalLeaderSweep({...binding},text));
  for(const change of [{session32:'ef'.repeat(32)},{graphDigest32:'ef'.repeat(32)},{capsuleDigest32:'ef'.repeat(32)},
   {checkpointDigest32:'ef'.repeat(32)},{checkpointRevision:'999'},{wireDigest32:'ef'.repeat(32)},
   {transaction32:'00'.repeat(32)},{attempts:0},{state:'unknown'},{kind:'foreign'}]){
   identity={...original,...change};await assert.rejects(f.api.observeHistoricalLeaderSweep(binding,text));
  }
  identity={...original};nativeMetadata=JSON.stringify({...metadata,checkpointDigest32:'ef'.repeat(32)});
  await assert.rejects(f.api.observeHistoricalLeaderSweep(binding,text));nativeMetadata=text;
  for(const state of ['prepared','intent','unknown'])await assert.rejects(f.api.observeHistoricalLeaderSweep(binding,JSON.stringify({...metadata,effects:[{...metadata.effects.at(-1),state}]})));
  f.record.capsule.digest32='ef'.repeat(32);await assert.rejects(f.api.observeHistoricalLeaderSweep(binding,text));
  assert.equal(f.posts,0);
 }finally{f.close();}
});

test('ordinary phase collector binds native checkpoint and authenticates ledger twice without changing stored state',async()=>{
 const f=await model();try{
  const before=JSON.stringify({record:f.record,funding:f.funding});
  const phase=await f.api.readLeaderSettlementFundingPhase(f.host,JSON.stringify(f.metadata));assert.equal(phase.state,'Submitted');assert.equal(f.closes,1);assert.equal(f.reads,2);assert.equal(f.posts,0);
  assert.equal(JSON.stringify({record:f.record,funding:f.funding}),before);
  await assert.rejects(f.api.readLeaderSettlementFundingPhase({...f.host},JSON.stringify(f.metadata)));
  await assert.rejects(f.api.readLeaderSettlementFundingPhase(f.host,JSON.stringify({...f.metadata,checkpointRevision:'999'})));
  await assert.rejects(f.api.readLeaderSettlementFundingPhase(f.host,JSON.stringify({...f.metadata,capsuleDigest32:'ab'.repeat(32)})));
  f.revoke();await assert.rejects(f.api.readLeaderSettlementFundingPhase(f.host,JSON.stringify(f.metadata)));
 }finally{f.wallet.seed?.fill(0);}
});
