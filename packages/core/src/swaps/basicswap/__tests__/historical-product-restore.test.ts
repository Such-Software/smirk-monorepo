import {LEGACY_NATIVE_CHAIN_PAIR,nativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,nativePairDirectionTag} from '../chain-pair';
/** Actual Core owner admission bodies; storage/runtime are synthetic, no native capsule or financial action. */
import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import ts from 'typescript';
import {sha256} from '@noble/hashes/sha256';import {bytesToHex,concatBytes,hexToBytes} from '@noble/hashes/utils';
import {settlementObject,settlementHash,settlementDigest} from '../settlement-record';
import {assertNativeHistoricalProduct,currentNativeHistoricalProduct,NativeHistoricalProductRefusal} from '../../../internal/native-historical-product';
import {currentHistoricalLeaderSupport} from '../../../internal/native-ordinary-leader-admission';
async function model(mode:'exact'|'fresh'|'missing'|'labels'='exact'){
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const names=['settlementPair','nativeProductIdentity','nativeProductSurface','nativeProductTuple','followerProductSource','openHistoricalLeaderSettlement','settlementOwnerFromState','settlementOwner','settlementSnapshot','loadLeaderSettlement'];
 const code=ts.transpileModule(tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text??'')).map(n=>n.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const h=(n:number)=>n.toString(16).padStart(64,'0'),old=currentHistoricalLeaderSupport('browser')!.source;let digest=old.walletWasmDigest32;
 const identity=mode==='missing'?undefined:{surface:'browser',sourceCommit40:'a'.repeat(40),nativeInputsDigest32:old.nativeInputsDigest32,productGlueDigest32:old.productGlueDigest32,productWasmDigest32:mode==='exact'?old.productWasmDigest32:'f'.repeat(64),...(mode==='labels'?{publicRoles:{historical:['reviewedHistoricalLeaderSupport']}}:{})};
 const wallet={fingerprint:h(1)},wallet32=settlementDigest(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(wallet.fingerprint),new Uint8Array([1])));
 const descriptor={session32:h(2),graphDigest32:h(3),backendIdentity32:h(4),recoveryDescriptorJson:'synthetic-recovery'};
 const record={phase:'Ready',capsule:{digest32:h(5)},revision:1,descriptor:'synthetic-record'};const states:any[]=[];const hosts=new WeakMap();let reads=0,captures=0,gate=0,checks=0;
 const store={assertCurrent(){checks++;},async readCase(){reads++;return record;}},runtime={assertCurrent(){checks++;},async close(){}};
 const deps={LEGACY_NATIVE_CHAIN_PAIR,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,ordinaryBuiltProduct:identity,walletWasmArtifactDigest:()=>({state:'ready',digest32:digest}),assertNativeHistoricalProduct,currentNativeHistoricalProduct,NativeHistoricalProductRefusal,settlementObject,settlementHash,settlementDigest,bytesToHex,concatBytes,hexToBytes,WalletKeystore:{utxoSpendGateFor(_wallet:unknown,asset:unknown){assert.equal(asset,'ltc');gate++;}},validateSettlementDescriptor:()=>descriptor,validateRecoveryDescriptor:()=>({schema:1,session32:h(2),graphDigest32:h(3),ownerDescriptorJson:JSON.stringify({direction:'ltc-for-wow',walletScope32:wallet32,backendIdentity32:h(4)})}),SettlementRuntime:{async capture(){captures++;return runtime;}},settlementHosts:{set(host:object,state:unknown){states.push(state);hosts.set(host,state);},get(host:object){return hosts.get(host);}},checkFirstSettlementState:async()=>{},refused:()=>Error('refused')};
 const api=new Function(...Object.keys(deps),code+';return {openHistoricalLeaderSettlement,settlementOwnerFromState,loadLeaderSettlement};')(...Object.values(deps));
 return {api,wallet,store,states,counts:()=>({reads,captures,gate,checks}),change(){digest='f'.repeat(64);},id:h(6)};
}
test('unsupported, missing and copied product labels refuse before leader custody/runtime/native acquisition',async()=>{
 for(const mode of ['fresh','missing','labels'] as const){const f=await model(mode);await assert.rejects(f.api.openHistoricalLeaderSettlement(f.wallet,f.store,f.id,[]));assert.equal(f.counts().reads,1);assert.equal(f.counts().captures,0);assert.equal(f.counts().gate,0);assert.equal(f.states.length,0);}
});
test('exact retained identity may open the modeled owner; drift refuses its actual repeated effect admission',async()=>{
 const f=await model();await f.api.openHistoricalLeaderSettlement(f.wallet,f.store,f.id,[]);assert.equal(f.states.length,1);assert.equal(f.counts().captures,1);f.api.settlementOwnerFromState(f.states[0]);f.change();const before=f.counts();assert.throws(()=>f.api.settlementOwnerFromState(f.states[0]));assert.deepEqual(f.counts(),before);
});

// Leader descriptors do not authenticate an archived product tuple. This tests fixed runtime eligibility and live drift only.
test('exported leader host read refuses product drift before any gate or store access',async()=>{
 const f=await model();const {host}=await f.api.openHistoricalLeaderSettlement(f.wallet,f.store,f.id,[]);f.change();const before=f.counts();await assert.rejects(f.api.loadLeaderSettlement(host),NativeHistoricalProductRefusal);assert.deepEqual(f.counts(),before);
});
