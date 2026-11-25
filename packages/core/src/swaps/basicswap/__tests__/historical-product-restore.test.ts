import {LEGACY_NATIVE_CHAIN_PAIR,nativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,nativePairDirectionTag} from '../chain-pair';
/** Actual Core owner admission bodies; storage/runtime are synthetic, no native capsule or financial action. */
import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import ts from 'typescript';
import {sha256} from '@noble/hashes/sha256';import {bytesToHex,concatBytes,hexToBytes} from '@noble/hashes/utils';
import {settlementObject,settlementHash,settlementDigest} from '../settlement-record';
import {assertNativeHistoricalProduct,currentNativeHistoricalProduct,NativeHistoricalProductRefusal} from '../../../internal/native-historical-product';
import {currentHistoricalLeaderSupport} from '../../../internal/native-ordinary-leader-admission';
async function model(mode:'exact'|'fresh'|'missing'|'labels'='exact',reverse=false){
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const names=['settlementPair','nativeProductIdentity','nativeProductSurface','nativeProductTuple','followerProductSource','openHistoricalLeaderSettlement','settlementOwnerFromState','settlementOwner','settlementSnapshot','loadLeaderSettlement'];
 const code=ts.transpileModule(tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text??'')).map(n=>n.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const h=(n:number)=>n.toString(16).padStart(64,'0'),old=currentHistoricalLeaderSupport('browser')!.source;let digest=old.walletWasmDigest32;
 const identity=mode==='missing'?undefined:{surface:'browser',sourceCommit40:'a'.repeat(40),nativeInputsDigest32:old.nativeInputsDigest32,productGlueDigest32:old.productGlueDigest32,productWasmDigest32:mode==='exact'?old.productWasmDigest32:'f'.repeat(64),...(mode==='labels'?{publicRoles:{historical:['reviewedHistoricalLeaderSupport']}}:{})};
 const wallet={fingerprint:h(1)},wallet32=settlementDigest(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(wallet.fingerprint),new Uint8Array([1])));
 const descriptor={session32:h(2),graphDigest32:h(3),backendIdentity32:h(4),recoveryDescriptorJson:'synthetic-recovery'};
 const createdColdHistoricalOpeners=new WeakMap();
 let joined=0,live=true;
 const record={phase:'Ready',capsule:{digest32:h(5)},revision:1,descriptor:'synthetic-record'};const states:any[]=[];const hosts=new WeakMap();let reads=0,captures=0,gate=0,checks=0;
 const store={assertCurrent(){checks++;},async readCase(){reads++;return record;}},runtime={assertCurrent(){checks++;},async close(){}};
 const deps={createdColdHistoricalOpeners,LEGACY_NATIVE_CHAIN_PAIR,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,ordinaryBuiltProduct:identity,walletWasmArtifactDigest:()=>({state:'ready',digest32:digest}),assertNativeHistoricalProduct,currentNativeHistoricalProduct,NativeHistoricalProductRefusal,settlementObject,settlementHash,settlementDigest,bytesToHex,concatBytes,hexToBytes,WalletKeystore:{utxoSpendGateFor(_wallet:unknown,asset:unknown){assert.equal(asset,'ltc');gate++;}},validateSettlementDescriptor:()=>descriptor,validateRecoveryDescriptor:()=>({schema:reverse?2:1,session32:h(2),graphDigest32:h(3),ownerDescriptorJson:JSON.stringify({direction:'ltc-for-wow',walletScope32:wallet32,backendIdentity32:h(4)})}),SettlementRuntime:{async capture(){captures++;return runtime;}},settlementHosts:{set(host:object,state:unknown){states.push(state);hosts.set(host,state);},get(host:object){return hosts.get(host);}},checkFirstSettlementState:async()=>{},refused:()=>Error('refused')};
 const api=new Function(...Object.keys(deps),code+';return {openHistoricalLeaderSettlement,settlementOwnerFromState,loadLeaderSettlement};')(...Object.values(deps));
 const id=h(6);
 function coldToken(changes:Record<string,unknown>={}){
  const token={};
  createdColdHistoricalOpeners.set(token,{wallet,store,id,current(){joined++;assert(live);},...changes});
  return token;
 }
 return {api,wallet,store,states,counts:()=>({reads,captures,gate,checks}),change(){digest='f'.repeat(64);},id,
  coldToken,joined:()=>joined,expire(){live=false;}};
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

test('archived Alice Created child uses the exact cold historical tuple without enabling the browser candidate',async()=>{
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const declarations=tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&
  ['assertCreatedColdHistoricalTuple','inspectReleasedCreated'].includes(n.name?.text??''));
 const code=ts.transpileModule(declarations.map(n=>n.getText(tree)).join('\n')
  .replace(/\(import\.meta as[\s\S]*?\)\.__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__/, 'coldSelection')
  .replace("import('@smirk/internal/protocol-owner-wasm')",'loadNative()'),
  {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;

 const {currentPrivateBrowserCandidatePin,activePrivateBrowserCandidate}=await import('../../../internal/native-private-browser-candidate');
 const {reviewedPrivateC8ReadyHistory}=await import('../../../internal/native-private-c8-history');
 const {currentHistoricalReverseRequesterSupport}=await import('../../../internal/native-ordinary-reverse-admission');
 const {sameNativeHistoricalTuple}=await import('../../../internal/native-historical-product');
 const {LEGACY_NATIVE_CHAIN_PAIR,nativePairAlgorithm}=await import('../chain-pair');
 const {backupFail}=await import('../settlement-backup');
 assert.ok(reviewedPrivateC8ReadyHistory,'archived Alice fixture requires reviewed C8 history');
 const pin=currentPrivateBrowserCandidatePin(reviewedPrivateC8ReadyHistory.evidenceSha256);
 assert.ok(pin,'reviewed C8 history must select its exact private browser candidate');
 assert.equal(activePrivateBrowserCandidate(),null);
 const loaded={...pin.historical.source,algorithmId:nativePairAlgorithm(LEGACY_NATIVE_CHAIN_PAIR,'follower-recovery')};
 const old=currentHistoricalReverseRequesterSupport('browser')!.source;
 assert.equal(sameNativeHistoricalTuple(loaded,old),false);
 assert.throws(()=>assertNativeHistoricalProduct('reverse-requester','browser',pin.historical.source,loaded),NativeHistoricalProductRefusal);
 const enteredNative=Error('inert native loader reached');
 const packet=JSON.stringify({bidIdSha256:'a'.repeat(64),offerEventSha256:'b'.repeat(64)});
 // The packet digest is checked after the exact historical tuple and before native import.
 const reviewedPacket=hexToBytes('b83e6e17011458a493172b6c7abf79822e013984b185f1e72f17cd30b4e8ce81');
 for(const [name,coldBuild,archivedFile,current,product,expected] of [
  ['exact cold',true,true,null,loaded,enteredNative],
  ['public tuple',true,true,null,old,NativeHistoricalProductRefusal],
  ['mixed tuple',true,true,null,{...loaded,walletWasmDigest32:old.walletWasmDigest32},NativeHistoricalProductRefusal],
  ['live candidate in cold',true,true,pin,loaded,{cause:'additional_settlement_case'}],
  ['ordinary branch remains generic',false,true,pin,loaded,NativeHistoricalProductRefusal],
  ['non-archive with cold define',true,false,null,loaded,{cause:'additional_settlement_case'}],
 ] as const){
  let reachedNative=false;
  const dependencies={
   activePrivateBrowserCandidate:()=>current,currentPrivateBrowserCandidatePin,
   coldSelection:{createdRecoveryOnly:coldBuild,evidenceSha256:pin.evidenceSha256,createdPacket:packet},
   nativeProductSurface:()=> 'browser',backupFail,assertNativeHistoricalProduct,sameNativeHistoricalTuple,NativeHistoricalProductRefusal,
   followerProductSource:()=>product,nativePairAlgorithm,LEGACY_NATIVE_CHAIN_PAIR,bytesToHex,sha256:()=>reviewedPacket,
   loadNative(){reachedNative=true;throw enteredNative;},
  };
  const inspect=new Function(...Object.keys(dependencies),code+';return inspectReleasedCreated;')(...Object.values(dependencies));
  await assert.rejects(inspect({fingerprint:pin.walletFingerprint},{},new Uint8Array(),packet,()=>{},archivedFile),expected,name);
  assert.equal(reachedNative,expected===enteredNative,name);
 }
 assert.equal(activePrivateBrowserCandidate(),null);
});

test('only the bound cold opener for the current reverse case can bypass the mismatched public tuple',async()=>{
 const f=await model('fresh',true);
 await assert.rejects(f.api.openHistoricalLeaderSettlement(f.wallet,f.store,f.id,[]),NativeHistoricalProductRefusal);
 const before=f.counts().captures;
 for(const token of [{},f.coldToken({id:'foreign'}),f.coldToken({wallet:{}}),f.coldToken({store:{}})])
  await assert.rejects(f.api.openHistoricalLeaderSettlement(f.wallet,f.store,f.id,[],undefined,token));
 await assert.rejects(f.api.openHistoricalLeaderSettlement(f.wallet,f.store,f.id,['foreign'],undefined,f.coldToken()));
 assert.equal(f.counts().captures,before);
 const token=f.coldToken();
 await f.api.openHistoricalLeaderSettlement(f.wallet,f.store,f.id,[],undefined,token);
 assert.equal(f.counts().captures,before+1);
 assert(f.joined()>0);
 await assert.rejects(f.api.openHistoricalLeaderSettlement(f.wallet,f.store,f.id,[],undefined,token));
 f.expire();
 assert.throws(()=>f.api.settlementOwnerFromState(f.states.at(-1)));
 const legacy=await model('fresh');
 await assert.rejects(legacy.api.openHistoricalLeaderSettlement(legacy.wallet,legacy.store,legacy.id,[],undefined,legacy.coldToken()),
  NativeHistoricalProductRefusal);
});

test('challenged V5 cold restart opener claim is one use per exact active owner case',async()=>{
 const text=await readFile(new URL('../settlement-restore.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('restore.ts',text,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='claimCreatedColdRestartCase')!;
 const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const owner={},wallet={},ref={},state:Record<string,unknown>={owner,wallet,bundle:{schema:5},coldChallenge:{},activeCase:'a'};
 let phase='probing';
 const fn=new Function('restart','backupFail',code+';return claimCreatedColdRestartCase;')(
  (actual:object,modes:string[])=>{assert.equal(actual,ref);assert(modes.includes(phase));return state;},
  (cause:string)=>{throw Error(cause);});
 for(const [o,w,id] of [[{},wallet,'a'],[owner,{},'a'],[owner,wallet,'foreign']] as const)
  assert.throws(()=>fn(ref,o,w,id));
 state.coldChallenge=undefined;assert.throws(()=>fn(ref,owner,wallet,'a'));state.coldChallenge={};
 state.bundle={schema:4};assert.throws(()=>fn(ref,owner,wallet,'a'));state.bundle={schema:5};
 const current=fn(ref,owner,wallet,'a');current();
 assert.throws(()=>fn(ref,owner,wallet,'a'));
 state.activeCase='b';assert.throws(current);
 const next=fn(ref,owner,wallet,'b');next();
 phase='ready';assert.throws(next);
});
