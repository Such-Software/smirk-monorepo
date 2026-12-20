import {nativeSwapFees} from '../native-swap-fees';
import {assertNativeEvidenceSupport} from '../native-evidence-backend';
import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR','nativePairFromAssets','nativeChainPair','nativePairCompletionBudgetSeconds','nativeSwapFees',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds,nativeSwapFees,...values);};
/** Actual forward Session scheduling and handoff with modeled owner and transport. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

async function model(factory:(wire:Uint8Array,signal:AbortSignal,context:unknown)=>Promise<unknown>,coins={coin_from:'3',coin_to:'9'},evidenceAvailable=true){
 const text=await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('session.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const original=tree.statements.find(row=>ts.isClassDeclaration(row)&&row.name?.text==='NativeSwapSession');assert(original&&ts.isClassDeclaration(original));
 const extract=(name:string)=>{const row=original.members.find(member=>ts.isMethodDeclaration(member)&&member.name.getText(tree)===name);assert(row);return row.getText(tree);};
 const source=`class Model {
 pair=LEGACY_NATIVE_CHAIN_PAIR;
  #revision=0;#busy=false;#notice=null;#backupPreparationFailure;#jobs=new Set();#cleanupFailed=false;#controller=new AbortController();
  #maker;#taker;#followerRecovery;#fundedRecovery;#settlement;#forwardTakerCapture;#takerTerms;#proposal;#removeTakerListener;
  #offers=new Map([[fixtureOffer.digest32,{offer:fixtureOffer,wire:new Uint8Array([1,2,3])}]]);#relays=['wss://selected.invalid/'];revoked=false;
  #check(){if(this.revoked)throw Error('revoked');} #recordFailure(){} #emit(){return ++this.#revision;} #takerContext(){}
  #takerAvailability(){return 'available';} #hasReverse(){return false;} async #stopDiscovery(){} #takerForeground(){this.#check();}
  revoke(){this.revoked=true;this.#controller.abort();}
  netReceived(){return this.#takerTerms?.terms.receiveUtxoAtoms;}
  ${extract('#assertNativeEvidenceBackend')} ${extract('#matchesPair')} ${extract('#run')} ${extract('takeOffer')}
 }`;
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const offer={digest32:'12'.repeat(32),eventId32:'34'.repeat(32),validUntil:String(Math.floor(Date.now()/1000)+600),proposal:{...coins,amount_from:'101000',amount_to:'50000000000',fee_from:'1000',fee_to:'260000000'}};
 let transports=0;const Model=compileWithPair('assertNativeEvidenceSupport','api','fixtureOffer','NativeSwapSessionRefusal','refuse','inspectNativeFollowerOffer','createInitialActiveOwnedFollower','nativeFollowerTransport','NativeFollowerCoordinator','currentHistoricalFollowerSupport','ordinaryPublicNativeSource',code+';return Model;')(
  assertNativeEvidenceSupport,{getCapabilities:async()=>({data:{features:{native_ltc_evidence:true,native_wow_evidence:evidenceAvailable}}})},offer,class extends Error{},()=>{throw Error('refused');},async()=>offer,factory,()=>{transports++;return {async close(){}};},class{captureOfferEvent(){}subscribe(){return()=>{};}async close(){}},()=>null,async()=>{throw Error('not requested');});
 return {session:new Model(),offer,get transports(){return transports;}};
}
test('actual forward Session passes its selected relays and fee to the genuine owner before transport',async()=>{
 let seen:any,configured='';const f=await model(async(_wire,signal,context)=>{assert.equal(signal.aborted,false);seen=context;return {async configureRecovery(fee:string){configured=fee;},observe(){return {validUntil:'1234'};},async close(){}};});
 await f.session.takeOffer(f.offer.digest32,'42',{});assert.equal(configured,'42');assert.deepEqual(seen,{relayUrls:['wss://selected.invalid/'],maxWowFeeAtoms:'42'});assert.equal(f.transports,1);assert.equal(f.session.netReceived(),'100838');
});
test('actual forward Session retires a late owner and never creates transport after revocation',{timeout:10000},async()=>{
 const entered=Promise.withResolvers<void>(),owner=Promise.withResolvers<unknown>();
 let closed=0;
 const f=await model(()=>{entered.resolve();return owner.promise;});
 const pending=f.session.takeOffer(f.offer.digest32,'42',{});
 // Surface early admission failures immediately instead of polling for a factory that never runs.
 await Promise.race([entered.promise,pending.then(()=>assert.fail('Session skipped the owner factory'))]);
 f.session.revoke();
 owner.resolve({async configureRecovery(){throw Error('unexpected');},async close(){closed++;}});
 await assert.rejects(pending,/revoked/);assert.equal(closed,1);assert.equal(f.transports,0);
});


test('an inspected offer for another pair refuses before any follower owner or transport',async()=>{
 let opens=0;const f=await model(async()=>{opens++;throw Error('Unexpected owner');},{coin_from:'2',coin_to:'6'});
 await assert.rejects(f.session.takeOffer(f.offer.digest32,'42',{}));assert.equal(opens,0);assert.equal(f.transports,0);
});


test('the selected backend must affirm both chains before the session acquires the owner',async()=>{
 let opens=0;
 const f=await model(async()=>{opens++;throw Error('Unexpected owner');},undefined,false);
 await assert.rejects(f.session.takeOffer(f.offer.digest32,'42',{}),/verify LTC\/WOW/);
 assert.equal(opens,0);assert.equal(f.transports,0);
});
