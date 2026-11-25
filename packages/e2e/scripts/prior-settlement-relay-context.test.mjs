import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromDirection} from '../../core/src/swaps/basicswap/chain-pair.ts';

/** Exercise the actual private collector, historical opener and relay validator with inert custody collaborators. */
async function fixture(){
 const source=ts.createSourceFile('owner.tsx',await readFile(new URL('../../extension/src/popup/protocol-owner.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const wanted=['settlementRelaySelection','selectedRetainedHistory','retainedHistoryForCase','openNativeSettlementOwned','capturePriorSettledProofs'];
 const nodes=wanted.map(name=>source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.body&&node.name?.text===name));assert(nodes.every(Boolean));
 const code=ts.transpileModule(nodes.map(node=>node.getText(source)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const state={relays:['wss://relay.example.invalid'],opened:[],closed:0,hostClosed:0,freed:0,observed:0,relayIo:0,recoveryAvailable:true,onOpen:undefined,onObserve:undefined};
 const signal=new AbortController(),wallet={sessionExpiresAtMs:900000,seed:new Uint8Array(64),fingerprint:'aa'.repeat(32)},session={pair:LEGACY_NATIVE_CHAIN_PAIR,checkOwner(){},dispose(){},async drain(){}};
 const native={metadata:()=>'',ltcEvidenceRequest:()=>'',retainedWowSweep:()=>'',async close(){},free(){}};
 const historicalProofHandles=new WeakMap(),historicalSettlements=new WeakMap(),historicalSettlementSources=new WeakMap();
 // This fixture models ordinary historical recovery with no private retained-history selection.
 const dependencies={admittedRetainedHistory:null,historicalProofHandles,historicalSettlements,historicalSettlementSources,readNativeSwapSourcePolicy:()=>assert.fail('initial swap policy cannot grant historical recovery'),readNativeSwapRecoverySourcePolicy:()=>({historicalRecovery:state.recoveryAvailable?'available':'unavailable'}),readHistoricalSettlementPair:async()=>LEGACY_NATIVE_CHAIN_PAIR,nativePairFromDirection,h32:()=>new Uint8Array(32),walletKeystore:{getUnlocked:()=>wallet,captureSettlementCodec:async()=>({})},capture:async()=>session,clock:()=>1000,foreground(){},SettlementStore:class{async close(){}},
  openHistoricalLeaderSettlement:async(_wallet,_store,_id,relays)=>{state.opened.push(relays);await state.onOpen?.();return {host:{},descriptor:'{}',wallet32:'aa'.repeat(32)};},bytesToHex:()=>wallet.fingerprint,sha256:()=>new Uint8Array(32),hkdf:()=>new Uint8Array(32),concatBytes:()=>new Uint8Array(0),d:()=>new Uint8Array(0),artifact:async()=>({PlatformLeaderSettlement:{open:async()=>native}}),bindHistoricalLeaderRecipient:async()=>({}),validateSettlementDescriptor:()=>({recoveryDescriptorJson:'{}'}),validateRecoveryDescriptor:()=>({schema:1,ownerDescriptorJson:JSON.stringify({direction:'ltc-for-wow'})}),ownedSettlement:()=>({async close(){state.closed++;}}),registerLeaderSettlementIn:async()=>{},registerOrdinarySettlement:async()=>{},reverseLeaderOwners:{settlements:new WeakMap()},ordinarySettlementOwners:new WeakMap(),captureReverseHistoricalSource:async()=>{},closeLeaderSettlement:async()=>{state.hostClosed++;},refusal:error=>error,
  observeHistoricalSettledSources:async(_recipient,_host,_native,scope)=>{state.observed++;scope.assertCurrent();await state.onObserve?.();return {};},closeNativeSettledSourceProof:()=>{state.freed++;},fail:cause=>{throw Object.assign(new Error('finite refusal'),{cause});},
  NativeMakerRelay:class{constructor(){state.relayIo++;throw Error('relay I/O forbidden');}},WebSocket:class{constructor(){state.relayIo++;throw Error('relay I/O forbidden');}}};
 const build=new Function(...Object.keys(dependencies),'const unknownPriorRetirements=new Set();let priorRetirementUnknown=false;'+code+';return capturePriorSettledProofs;');
 const collect=build(...Object.values(dependencies));let ownerCurrent=true;
 let wrapperNode;function visit(node){if(ts.isVariableDeclaration(node)&&node.name.getText(source)==='withPriorProofs')wrapperNode=node;ts.forEachChild(node,visit);}visit(source);assert(wrapperNode?.initializer);
 const wrapperCode=ts.transpileModule('const withPriorProofs='+wrapperNode.initializer.getText(source)+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const original={get settlementRelays(){return state.relays;}};
 const withPriorProofs=new Function('original','capturePriorSettledProofs','fail',wrapperCode+';return withPriorProofs;')(original,collect,dependencies.fail);
 return {state,signal,collect,withPriorProofs,run:()=>collect(['ab'.repeat(32)],()=>state.relays,()=>{if(!ownerCurrent)dependencies.fail('owner');},signal.signal),revoke:()=>{ownerCurrent=false;}};
}

test('actual collector passes frozen validated selected relays through the actual historical opener',async()=>{
 const x=await fixture();const result=await x.run();assert.equal(x.state.opened.length,1);assert.deepEqual(x.state.opened[0],['wss://relay.example.invalid/']);assert(Object.isFrozen(x.state.opened[0]));assert.equal(x.state.observed,1);const proofs=result.transfer();assert.equal(proofs.length,1);assert.throws(()=>result.transfer());await result.close();assert.equal(x.state.closed,1);assert.equal(x.state.relayIo,0);
});

test('missing, malformed and canceled relay context refuses before historical opening',async()=>{
 for(const relays of [undefined,null,[],['not a URL'],['ws://foreign.example.invalid'],['wss://user:password@example.invalid'],['wss://a.invalid','wss://a.invalid']]){const x=await fixture();x.state.relays=relays;await assert.rejects(x.run());assert.equal(x.state.opened.length,0);assert.equal(x.state.relayIo,0);}
 const x=await fixture();x.signal.abort();await assert.rejects(x.run());assert.equal(x.state.opened.length,0);
});

test('relay drift and owner revocation refuse and retire acquired proof owners',async()=>{
 for(const fault of ['drift-open','abort-open','drift-observe','abort-observe','owner-observe']){const x=await fixture();if(fault==='drift-open')x.state.onOpen=()=>{x.state.relays=['wss://other.example.invalid'];};else if(fault==='abort-open')x.state.onOpen=()=>x.signal.abort();else x.state.onObserve=()=>{if(fault==='drift-observe')x.state.relays=['wss://other.example.invalid'];else if(fault==='abort-observe')x.signal.abort();else x.revoke();};await assert.rejects(x.run());assert.equal(x.state.relayIo,0);if(fault==='drift-open'||fault==='abort-open')assert.equal(x.state.hostClosed,1);else assert.equal(x.state.closed,1);}
 const x=await fixture(),holder=await x.run();x.state.relays=['wss://other.example.invalid'];assert.throws(()=>holder.transfer());await holder.close();assert.equal(x.state.freed,1);assert.equal(x.state.closed,1);
});

test('actual shared backup wrapper forwards original relays and retires its holder',async()=>{
 const x=await fixture();const value=await x.withPriorProofs(['ab'.repeat(32)],()=>{},x.signal.signal,async holder=>holder.transfer().length);
 assert.equal(value,1);assert.deepEqual(x.state.opened[0],['wss://relay.example.invalid/']);assert.equal(x.state.closed,1);assert.equal(x.state.relayIo,0);
 const missing=await fixture();missing.state.relays=undefined;await assert.rejects(missing.withPriorProofs(['ab'.repeat(32)],()=>{},missing.signal.signal,async()=>assert.fail('must not run')));assert.equal(missing.state.opened.length,0);
});

test('closed historical recovery refuses before opening or observing despite an initial source policy',async()=>{
 const x=await fixture();x.state.recoveryAvailable=false;await assert.rejects(x.run());assert.equal(x.state.opened.length,0);assert.equal(x.state.observed,0);assert.equal(x.state.relayIo,0);
});
