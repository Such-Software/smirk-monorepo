import {LEGACY_NATIVE_CHAIN_PAIR,nativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,nativePairDirectionTag} from '../chain-pair';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

async function fixture(){
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
 const ast=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const names=['settledSourceProofs','settledSourceIoUnknown','observeHistoricalSettledSources','assertNativeSettledSourceProof','closeNativeSettledSourceProof'];
 const parts=ast.statements.filter(n=>ts.isFunctionDeclaration(n)?!!n.name&&names.includes(n.name.text):ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&names.includes(d.name.text))).map(n=>n.getText(ast).replace(/^export /,''));
 const text=parts.join('\n').replace("await import('@smirk/internal/protocol-owner-wasm')",'await Promise.resolve(mockProduct)');
 const js=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const id=(n:string)=>n.repeat(64), host={},binding={},hash=id('a');let live=true,freed=false,bad=false,sourceMissing=false,cleanupFails=false;
 const funding={operation32:id('b'),planDigest32:id('c'),authorityHistory32:id('d'),capsuleDigest32:id('e'),fundingTxid32:id('f'),fundingWireDigest32:id('1')};
 const descriptor={session32:id('2'),graphDigest32:id('3'),recoveryDescriptorJson:'descriptor'};
 const runtime={client:{},signal:new AbortController().signal,assertCurrent(){if(!live)throw Error('revoked');},trackTerminal() {},hasPendingIo(){return false;}};
 const wallet={},state={wallet,wallet32:id('4'),descriptor,runtime,readback:id('5'),committed:id('5'),revision:3};
 const metadata=JSON.stringify({capsuleDigest32:funding.capsuleDigest32});
 const facts={schema:1,kind:'native-settled-sources',wallet32:state.wallet32,protocolNamespace32:id('6'),session32:descriptor.session32,graphDigest32:descriptor.graphDigest32,
  reservationOperation32:funding.operation32,planDigest32:funding.planDigest32,authorityHistory32:funding.authorityHistory32,capsuleDigest32:funding.capsuleDigest32,
  checkpointDigest32:state.readback,checkpointRevision:'3',originalChildDigest32:id('9'),fundingWireDigest32:funding.fundingWireDigest32,fundingTxid32:funding.fundingTxid32,
  claimTxid32:id('7'),ltcSource32:id('8'),ltcTipHeight:'105',ltcTipHash32:id('9'),ltcEvidenceDigest32:id('a'),wowTransaction32:hash,
  wowEvidenceDigest32:id('b'),wowTipHeight:'400',wowTipHash32:id('c'),chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false};
 class Proof{inspect(){if(bad)throw Error('stale owner');return JSON.stringify(facts);}free(){freed=true;if(cleanupFails)throw Error('cleanup');}}
 class Actor{metadata(){return metadata;}ltcEvidenceRequest(){return JSON.stringify({lock_txid:funding.fundingTxid32});}sweepInclusionRequest(){return JSON.stringify({transaction:hash,prior_tip_height:350});}
  observeSettledSources(actual:unknown){assert.equal(actual,host);return new Proof();}}
 Object.freeze(Actor.prototype);Object.freeze(Actor);Object.freeze(Proof.prototype);Object.freeze(Proof);
 const product={default:async()=>{},PlatformLeaderSettlement:Actor,PlatformSettledSources:Proof};
 const historicalRecipients=new WeakMap([[binding,{state,funding}]]),historicalRecipientHosts=new WeakMap([[state,binding]]);
 const settlementOwner=(v:unknown)=>{if(v!==host||!live)throw Error('refused');return state;};
 const api=new Function('settlementPair','mockProduct','historicalRecipients','historicalRecipientHosts','settlementOwner','settlementOwnerFromState','historicalRecipientMetadata','settlementObject','validateRecoveryDescriptor','transportLtc','transportWow','canonicalJson','refused',js+';return {observeHistoricalSettledSources,assertNativeSettledSourceProof,closeNativeSettledSourceProof,settledSourceProofs};')(
  (value:unknown)=>{assert.equal(value,state);return LEGACY_NATIVE_CHAIN_PAIR;},product,historicalRecipients,historicalRecipientHosts,settlementOwner,()=>runtime.assertCurrent(),(_state:unknown,text:string)=>JSON.parse(text),
  (v:any,fields:string[])=>{if(!v||Object.keys(v).length!==fields.length||fields.some(k=>!Object.hasOwn(v,k)))throw Error('shape');return v;},
  ()=>({protocolNamespace32:id('6')}),async(scope:any)=>{scope.trackTerminal(Promise.resolve());return sourceMissing?{error:'unavailable'}:{data:{source_id:id('8')}};},
  async(scope:any)=>{scope.trackTerminal(Promise.resolve());return {data:{}};},JSON.stringify,()=>Error('refused'));
 const expected={operation32:funding.operation32,planDigest32:funding.planDigest32,authorityHistory32:funding.authorityHistory32,
  session32:descriptor.session32,graphDigest32:descriptor.graphDigest32,protocolNamespace32:id('6'),
  fundingTxid32:funding.fundingTxid32,fundingWireDigest32:funding.fundingWireDigest32};
 return {api,host,binding,wallet,expected,actor:new Actor(),revoke(){live=false;},invalidate(){bad=true;},failCleanup(){cleanupFails=true;},missing(){sourceMissing=true;},wrongWire(){facts.fundingWireDigest32=id('f');},wasFreed(){return freed;}};
}
test('settlement proof is opaque, owned, and rejects stale native observations',async()=>{
 const f=await fixture();const proof=await f.api.observeHistoricalSettledSources(f.binding,f.host,f.actor);
 assert.deepEqual(proof,{type:'native-settled-source-proof'});
 f.api.assertNativeSettledSourceProof(proof,f.wallet,f.expected);
 assert.throws(()=>f.api.assertNativeSettledSourceProof({...proof},f.wallet,f.expected));
 assert.throws(()=>f.api.assertNativeSettledSourceProof(proof,{},f.expected));
 assert.throws(()=>f.api.assertNativeSettledSourceProof(proof,f.wallet,{...f.expected,fundingWireDigest32:'f'.repeat(64)}));
 f.invalidate();assert.throws(()=>f.api.settledSourceProofs.get(proof).current());
 f.api.closeNativeSettledSourceProof(proof);assert(f.wasFreed());assert.throws(()=>f.api.closeNativeSettledSourceProof(proof));
});
test('copied binding, wrong host, and nongenuine actor cannot create proof',async()=>{
 const f=await fixture();await assert.rejects(f.api.observeHistoricalSettledSources({},f.host,f.actor));
 await assert.rejects(f.api.observeHistoricalSettledSources(f.binding,{},f.actor));
 await assert.rejects(f.api.observeHistoricalSettledSources(f.binding,f.host,{}));
 f.revoke();await assert.rejects(f.api.observeHistoricalSettledSources(f.binding,f.host,f.actor));
});

test('unavailable source and a different retained funding wire never mint proof',async()=>{
 const missing=await fixture();missing.missing();await assert.rejects(missing.api.observeHistoricalSettledSources(missing.binding,missing.host,missing.actor));
 await assert.rejects(missing.api.observeHistoricalSettledSources(missing.binding,missing.host,missing.actor));
 const different=await fixture();different.wrongWire();await assert.rejects(different.api.observeHistoricalSettledSources(different.binding,different.host,different.actor));
 assert(different.wasFreed());
});

test('native inspection refusal retires its handle and preserves cleanup failure',async()=>{
 const f=await fixture();f.invalidate();await assert.rejects(f.api.observeHistoricalSettledSources(f.binding,f.host,f.actor),/stale owner/);assert(f.wasFreed());
 const g=await fixture();g.invalidate();g.failCleanup();await assert.rejects(g.api.observeHistoricalSettledSources(g.binding,g.host,g.actor),(e:unknown)=>e instanceof AggregateError&&e.errors.length===2);assert(g.wasFreed());
});

test('original action cancellation invalidates the as-of proof and prevents stale reuse',async()=>{
 const f=await fixture(),controller=new AbortController();let current=true;
 const guard={signal:controller.signal,assertCurrent(){if(!current)throw Error('original action revoked');}};
 const proof=await f.api.observeHistoricalSettledSources(f.binding,f.host,f.actor,guard);
 f.api.assertNativeSettledSourceProof(proof,f.wallet,f.expected);
 current=false;controller.abort();assert.throws(()=>f.api.assertNativeSettledSourceProof(proof,f.wallet,f.expected));
 f.api.closeNativeSettledSourceProof(proof);assert(f.wasFreed());
 const g=await fixture();await assert.rejects(g.api.observeHistoricalSettledSources(g.binding,g.host,g.actor,guard));
});

test('retained owner proof joins exact refund evidence or the fixed original unsigned observation', async () => {
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const names=['observeNativeRetainedHistory','assertNativeRetainedHistoryProof','assertNativeRestartHistory','closeNativeSettledSourceProof'];
 const bodies=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name&&names.includes(node.name.text))
  .map(node=>node.getText(tree).replace(/^export /,'').replace("await import('@smirk/internal/protocol-owner-wasm')",'await Promise.resolve(mockProduct)'));
 const code=ts.transpileModule(bodies.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const h=(i:number)=>i.toString(16).padStart(64,'0');
 const host={},wallet={},id=h(1),checkpoint=h(2),namespace32=h(3),originalChildDigest32=h(4),sourceId=h(5),fundingWireDigest32=h(6);
 const descriptor={session32:h(7),graphDigest32:h(8),reservationOperation32:h(9),planDigest32:h(10),authorityHistory32:h(11),unsignedLockTxid:h(12)};
 const original={unsignedLockTxid:descriptor.unsignedLockTxid,unsignedLockWireSha256:h(13),originalInputSha256:h(14)};
 const receipt=JSON.stringify(original),other={},unsignedIdentityProofs=new Map(),proofs=new WeakMap();
 const identity={protocolNamespace32:namespace32,checkpointDigest32:checkpoint,originalChildDigest32,capsuleDigest32:h(15)};
 const request={lock_txid:descriptor.unsignedLockTxid,refund_txid:h(16),refund_spend_txid:h(17),swipe_txid:h(18)};
 let live=true,calls=0,bad=false;
 const current=()=>{if(!live)throw Error('stale');};
 const guard={signal:new AbortController().signal,assertCurrent:current};
 const state={id,wallet,wallet32:h(19),readback:checkpoint,committed:checkpoint,revision:3,descriptor,
  runtime:{signal:guard.signal,assertCurrent:current,hasPendingIo:()=>false,trackTerminal() {}}};
 class Actor{
  refundHistoryRequest(value:unknown){assert.equal(value,host);return JSON.stringify(request);}
  observeRefundHistory(value:unknown,evidence:string){assert.equal(value,host);assert.equal(JSON.parse(evidence).source_id,sourceId);return JSON.stringify({
   schema:1,kind:'native-confirmed-ltc-refund-spend',wallet32:state.wallet32,session32:descriptor.session32,graphDigest32:descriptor.graphDigest32,
   protocolNamespace32:namespace32,reservationOperation32:descriptor.reservationOperation32,planDigest32:descriptor.planDigest32,
   authorityHistory32:descriptor.authorityHistory32,capsuleDigest32:identity.capsuleDigest32,originalChildDigest32,
   fundingWireDigest32:bad?'bad':fundingWireDigest32,checkpointDigest32:checkpoint,checkpointRevision:'3',fundingTxid32:descriptor.unsignedLockTxid,
   refundTxid32:request.refund_txid,refundSpendTxid32:request.refund_spend_txid,ltcSource32:sourceId,ltcTipHeight:'10',ltcTipHash32:h(20),
   ltcEvidenceDigest32:h(21),chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false,
  });}
 }
 const actor=new Actor(),product={default:async()=>{},PlatformLeaderSettlement:Actor};
 const bindings={settlementOwner(value:unknown){if(value!==host)throw Error('host');current();return state;},settlementPair:()=>LEGACY_NATIVE_CHAIN_PAIR,
  LEGACY_NATIVE_CHAIN_PAIR,mockProduct:product,settlementDigest:(bytes:Uint8Array)=>new TextDecoder().decode(bytes)===receipt?h(22):h(99),
  selectedPrivateC8ReadyHistory:()=>null,originalLtcInputReceiptSha256:h(22),settledSourceIoUnknown:new WeakSet(),settledSourceProofs:proofs,
  transportLtc:async(scope:any,lookup:unknown)=>{calls++;assert.deepEqual(lookup,request);scope.trackTerminal(Promise.resolve());return {data:{source_id:sourceId}};},
  canonicalJson:JSON.stringify,refused:()=>Error('refused'),
  captureNativeOriginalChildProof:async(_host:unknown,value:unknown)=>{if(value!==actor)throw Error('actor');const proof={};unsignedIdentityProofs.set(proof,{facts:identity,current});return proof;},
  nativeOriginalChildProofs:unsignedIdentityProofs,closeNativeOriginalChildProof:(proof:object)=>{assert(unsignedIdentityProofs.delete(proof));},
  settlementObject:(facts:Record<string,unknown>,fields:string[])=>{assert.deepEqual(Object.keys(facts).sort(),[...fields].sort());return facts;}};
 const api=new Function(...Object.keys(bindings),code+'\nreturn {'+names.join(',')+'};')(...Object.values(bindings));
 const expected={operation32:descriptor.reservationOperation32,planDigest32:descriptor.planDigest32,session32:descriptor.session32,graphDigest32:descriptor.graphDigest32,protocolNamespace32:namespace32};
 const sameCase={caseId:id,namespace32,checkpointDigest32:checkpoint,originalChildDigest32};
 await assert.rejects(api.observeNativeRetainedHistory(host,other,{disposition:'confirmed-refund'},guard));
 await assert.rejects(api.observeNativeRetainedHistory(host,actor,{disposition:'retained-unsigned',receipt:receipt+'\n'},guard));
 const unsigned=await api.observeNativeRetainedHistory(host,actor,{disposition:'retained-unsigned',receipt},guard);
 assert.equal(calls,0);
 const unsignedFacts=api.assertNativeRetainedHistoryProof(unsigned,wallet,expected);
 assert.deepEqual(unsignedFacts.history,{caseId:id,disposition:'retained-unsigned',original});
 api.assertNativeRestartHistory(unsigned,wallet,{...sameCase,history:unsignedFacts.history});
 assert.throws(()=>api.assertNativeRestartHistory(unsigned,wallet,{...sameCase,history:{...unsignedFacts.history,original:{...original,originalInputSha256:h(99)}}}));
 assert.throws(()=>api.assertNativeRetainedHistoryProof({...unsigned},wallet,expected));
 api.closeNativeSettledSourceProof(unsigned);
 const refunded=await api.observeNativeRetainedHistory(host,actor,{disposition:'confirmed-refund'},guard);
 const refundFacts=api.assertNativeRetainedHistoryProof(refunded,wallet,expected);
 assert.equal(calls,1);
 assert.equal(refundFacts.history.refundSpendTxid32,request.refund_spend_txid);
 assert.equal(refundFacts.history.fundingWireDigest32,fundingWireDigest32);
 api.assertNativeRestartHistory(refunded,wallet,{...sameCase,history:refundFacts.history});
 live=false;
 assert.throws(()=>api.assertNativeRetainedHistoryProof(refunded,wallet,expected));
 api.closeNativeSettledSourceProof(refunded);
 live=true;bad=true;
 await assert.rejects(api.observeNativeRetainedHistory(host,actor,{disposition:'confirmed-refund'},guard));
 assert.equal(unsignedIdentityProofs.size,0);
});
