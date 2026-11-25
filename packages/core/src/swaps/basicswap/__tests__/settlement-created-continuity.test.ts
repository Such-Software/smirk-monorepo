import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {bytesToHex} from '@noble/hashes/utils';
import {createdColdTag,newCreatedColdChallenge,readCreatedColdChallenge,verifyCreatedColdTag} from '../settlement-created-continuity';

async function body(path:string,names:string[],bindings:Record<string,unknown>){
  const source=await readFile(new URL(path,import.meta.url),'utf8'),tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true);
  const functions=names.map(name=>{
    const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);
    return node.getText(tree).replace(/^export /,'');
  });
  const js=ts.transpileModule(functions.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  return new Function(...Object.keys(bindings),js+';return {'+names.join(',')+'};')(...Object.values(bindings));
}
test('a fresh origin challenge authenticates one exact saved file under its wallet backup key',()=>{
  const key=crypto.getRandomValues(new Uint8Array(32)),file32='12'.repeat(32),first=newCreatedColdChallenge(file32),next=newCreatedColdChallenge(file32);
  const tag=bytesToHex(createdColdTag(key,first));verifyCreatedColdTag(key,JSON.parse(JSON.stringify(first)),tag);
  for(const wrong of [next,{...first,file32:'14'.repeat(32)}])assert.throws(()=>verifyCreatedColdTag(key,wrong,tag));
  assert.throws(()=>verifyCreatedColdTag(crypto.getRandomValues(new Uint8Array(32)),first,tag));
  assert.throws(()=>verifyCreatedColdTag(key,first,'00'.repeat(32)));
  assert.throws(()=>readCreatedColdChallenge({...first,extra:false}));
  assert.throws(()=>readCreatedColdChallenge(Object.defineProperty({...first},'nonce32',{get(){assert.fail('getter accessed');}})));
});
test('only the completed original cold ref with all native cases and post-close freshness releases the challenge, once',async()=>{
 const wallet={},ref={},restartReferences=new WeakMap(),backupFail=(cause:string):never=>{throw Error(cause);};
 const {consumeCompletedCreatedChallenge:claim}=await body('../settlement-restore.ts',['consumeCompletedCreatedChallenge'],{restartReferences,backupFail});
 const challenge=newCreatedColdChallenge('11'.repeat(32)),cases=[{caseId:'ready'},{caseId:'refunded'},{caseId:'expired'}];
 const good=()=>({wallet,bundle:{schema:5},coldChallenge:challenge,phase:'completed',completionRechecked:true,secondPassStarted:true,
  multiCases:cases,verifiedCases:new Set(cases.map(x=>x.caseId)),owner:{assertUnlockedWallet(w:unknown){assert.equal(w,wallet);}}});
 assert.throws(()=>claim(ref,wallet));
 for(const mutation of [{phase:'verified'},{completionRechecked:false},{secondPassStarted:false},{activeCase:'ready'},
   {verifiedCases:new Set(['ready','refunded','other'])},{bundle:{schema:4}},{coldChallenge:undefined}]){
   restartReferences.set(ref,{...good(),...mutation});assert.throws(()=>claim(ref,wallet));
 }
 restartReferences.set(ref,good());assert.throws(()=>claim({...ref},wallet));assert.throws(()=>claim(ref,{}));
 assert.deepEqual(claim(ref,wallet),challenge);assert.throws(()=>claim(ref,wallet));
});
test('V5 cannot use a release for another case, schema, surface, source or algorithm',async()=>{
 const stamp={state:{id:'selected',wallet:{},original:{leader:{parent:{host:{}},trade:{reverseOriginal:{}}}}},source:{algorithmId:'leader'},sourceDigest:'source'},file={closed:false,ownerSignal:{aborted:false},flow:{}};
 const row={schema:5,offerWireDigest32:'accepted-offer',algorithm:'leader',sourceDigest32:'source',surface:'browser'},initialFundingReleases:object[]=[];
 const {assertCreatedFundingRelease:check}=await body('../protocol-bridge-host.ts',['assertCreatedFundingRelease'],{
   initialFundingReleases,selectedPrivateC8ReadyHistory:()=>null,reverseLeaderOriginalOfferDigest:()=> 'accepted-offer',readyBackupFilePlatform:()=> 'browser',refused:()=>Error('closed')});
 assert.throws(()=>check(stamp,file));
 for(const delta of [{schema:4},{offerWireDigest32:'another'},{algorithm:'other'},{sourceDigest32:'other'},{surface:'desktop'}]){
   initialFundingReleases[0]={...row,...delta};assert.throws(()=>check(stamp,file));
 }
 initialFundingReleases[0]=row;check(stamp,file);
 file.closed=true;assert.throws(()=>check(stamp,file));file.closed=false;file.ownerSignal.aborted=true;assert.throws(()=>check(stamp,file));
});

test('four-history funding requires the actual original wire, active Alice pin and existing browser source release',async()=>{
 const old='216563a36fbc471fd3318427e2c1c667a58e4db59d8311db4c9a86c5612962c8',next='22'.repeat(32),evidence='33'.repeat(32);
 const stamp={state:{wallet:{fingerprint:'alice'},original:{leader:{parent:{host:{}},trade:{reverseOriginal:{}}}}},
   source:{algorithmId:'leader'},sourceDigest:'source'};
 const file={closed:false,ownerSignal:{aborted:false},flow:{}};
 let wire=next,active=evidence;
 const history:{evidenceSha256:string;fundingOfferWireDigest32?:string}={evidenceSha256:evidence};
 const release={schema:5,offerWireDigest32:old,algorithm:'leader',sourceDigest32:'source',surface:'browser'};
 const {assertCreatedFundingRelease:check}=await body('../protocol-bridge-host.ts',['assertCreatedFundingRelease'],{
   initialFundingReleases:[release],selectedPrivateC8ReadyHistory:(wallet:string)=>{assert.equal(wallet,'alice');return history;},
   activePrivateBrowserCandidate:()=>({evidenceSha256:active}),reverseLeaderOriginalOfferDigest:()=>wire,
   readyBackupFilePlatform:()=> 'browser',refused:()=>Error('closed')});
 assert.throws(()=>check(stamp,file));
 history.fundingOfferWireDigest32=next;check(stamp,file);
 release.offerWireDigest32='44'.repeat(32);assert.throws(()=>check(stamp,file));release.offerWireDigest32=old;
 wire=old;assert.throws(()=>check(stamp,file));history.fundingOfferWireDigest32=old;assert.throws(()=>check(stamp,file));history.fundingOfferWireDigest32=next;
 wire=next;active='other';assert.throws(()=>check(stamp,file));
 active=evidence;release.sourceDigest32='other';assert.throws(()=>check(stamp,file));
 release.sourceDigest32='source';history.fundingOfferWireDigest32=wire='00'.repeat(32);assert.throws(()=>check(stamp,file));
});

test('a held funding cursor retains and rechecks the original Created operation without treating it as the selected spend',async()=>{
 const wallet={},created={},descriptor={},proofs=[{},{}],state={};
 const old={operation32:'old',planDigest32:'plan',session32:'session',graphDigest32:'graph',child:{namespace32:'namespace',record:{digest32:'checkpoint'}}};
 const matching={operation32:'old',planDigest32:'plan',association:{session:'session',graph:'graph',namespace:'namespace',checkpoint:'checkpoint',checkpointRevision:'1'}};
 let observed=structuredClone(matching);
 const {assertCreatedLedgerPredecessor:check}=await body('../../../payments/utxo-spend-ledger.ts',['assertCreatedLedgerPredecessor'],{
   createdFundingPredecessor(p:unknown,w:unknown,d:unknown){assert.equal(p,created);assert.equal(w,wallet);assert.equal(d,descriptor);return old;},
   matchCreatedArchiveRow(s:unknown,w:unknown,p:unknown,d:unknown){assert.equal(s,state);assert.equal(w,wallet);assert.equal(p,proofs);assert.equal(d,descriptor);return observed;},
   fail:(cause:string)=>{throw Error(cause);}});
 const recheck=()=>check(state,descriptor,wallet,proofs,created);recheck();
 for(const name of ['operation32','planDigest32'] as const){observed=structuredClone(matching);observed[name]='selected';assert.throws(recheck);}
 for(const name of ['session','graph','namespace','checkpoint','checkpointRevision'] as const){
   observed=structuredClone(matching);observed.association[name]='changed';assert.throws(recheck);
 }
});

test('verification only consumes a file produced by the same native host and never calls a structural substitute',async()=>{
 const host={},other={},codec={},source={},bundle={},stamp={},createdArchiveFiles=new WeakMap(),createdArchiveOrigins=new WeakMap();
 let calls=0;
 const file=Object.freeze({async verify(){calls++;return {financialAuthority:false};}});
 const {verifyLeaderCreatedArchiveFile:verify}=await body('../protocol-bridge-host.ts',['verifyLeaderCreatedArchiveFile'],{
   createdArchiveFiles,createdArchiveOrigins,refused:()=>Error('foreign file'),
   withLeaderCreatedArchive:async(...args:any[])=>args.at(-1)(bundle,{},stamp),readyBackupOwner:()=>{},
 });
 const run=(owner:object,input:object)=>verify(owner,input,codec,source,'',[]);
 await assert.rejects(run(host,file));
 createdArchiveFiles.set(file,host);
 await assert.rejects(run(other,file));await assert.rejects(run(host,{...file}));
 assert.equal(calls,0);await run(host,file);assert.equal(calls,1);
 assert.equal(createdArchiveOrigins.get(file).host,host);
 await assert.rejects(run(host,file));
});

test('the original Ready owner supplies the descriptor and metadata on the saved file challenge',async()=>{
 const createdArchiveOrigins=new WeakMap(),host={},file={challenge:()=>({file32:'original',nonce32:'fresh'})};
 const stamp={metadataDigest:'metadata',source:{algorithmId:'leader'}},api={getBaseUrl:()=>'https://api.smirk.cash/api/v1',getWalletApiStyle:()=>'namespaced'};
 let backend='bound';
 const {leaderCreatedRecoveryRequest:request}=await body('../protocol-bridge-host.ts',['leaderCreatedRecoveryRequest'],{
   createdArchiveOrigins,api,refused:()=>Error('refused'),settlementBackendIdentity:()=>backend,
   readyBackupOwner:(h:unknown,s:unknown)=>{assert.equal(h,host);assert.equal(s,stamp);return{descriptor:{backendIdentity32:'bound'}};},
 });
 assert.throws(()=>request(host,file));
 createdArchiveOrigins.set(file,{host,stamp,bundle:{selected:{caseId:'ready',descriptorDigest32:'descriptor'}}});
 assert.throws(()=>request({},file));
 assert.deepEqual(request(host,file),{...file.challenge(),expected:{caseId:'ready',descriptorDigest32:'descriptor',metadataDigest32:'metadata',source:stamp.source,
   backendUrl:api.getBaseUrl(),apiStyle:api.getWalletApiStyle()}});
 backend='changed';assert.throws(()=>request(host,file));
});
