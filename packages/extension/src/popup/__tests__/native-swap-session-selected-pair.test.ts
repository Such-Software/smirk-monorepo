/** Actual Session pair checks and timing boundaries, with inert availability only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';

test('each selected pair uses its actual completion budget and emits the offer-bound public direction',async()=>{
 const text=await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('session.ts',text,ts.ScriptTarget.Latest,true);
 const owner=tree.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeSwapSession');assert(owner&&ts.isClassDeclaration(owner));
 const methods=['#matchesPair','#publicDirection','#reverseReady','#takerAvailability'].map(name=>{const member=owner.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(tree)===name);assert(member);return member.getText(tree);}).join('\n');
 const code=ts.transpileModule(`class Model {
  #closing=false;#reverseMaker;#taker;#wallet={seed:new Uint8Array(64)};#walletExpiry;
  constructor(pair,remaining){this.pair=pair;this.#walletExpiry=Date.now()+remaining;}
  #forwardFollowerHistorical(){return false;}
  ${methods}
  readiness(){return {forward:this.#takerAvailability(),reverse:this.#reverseReady('requester')};}
  direction(proposal,forward){return this.#publicDirection(proposal,forward);}
 }`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 let expected:ReturnType<typeof nativePairFromAssets>;
 const policy=(pair:unknown)=>{assert.equal(pair,expected);return {takerAuthoring:'available',requester:true,historicalMaker:false};};
 const Model=new Function('Date','nativeChainPair','nativePairCompletionBudgetSeconds','readNativeSwapSourcePolicy','readNativeReverseSourcePolicy','isActionPopup','refuse',code+';return Model;')(
  {now:()=>1700000000000},nativeChainPair,nativePairCompletionBudgetSeconds,policy,policy,()=>false,()=>{throw Error('Pair refused');});
 for(const [u,p] of [['btc','xmr'],['btc','wow'],['ltc','xmr'],['ltc','wow']] as const){
  const pair=nativePairFromAssets(u,p);expected=pair;const bound=nativePairCompletionBudgetSeconds(pair)*1000;
  assert.deepEqual(new Model(pair,bound).readiness(),{forward:'needs-duration',reverse:false});
  const ready=new Model(pair,bound+1);assert.deepEqual(ready.readiness(),{forward:'available',reverse:true});
  const forward={coin_from:pair.utxoCoinId,coin_to:pair.privacyCoinId},reverse={coin_from:pair.privacyCoinId,coin_to:pair.utxoCoinId};
  const label=(v:string)=>v[0]!.toUpperCase()+v.slice(1);
  assert.equal(ready.direction(forward,true),`${label(u)}For${label(p)}`);assert.equal(ready.direction(reverse,false),`${label(p)}For${label(u)}`);
  assert.throws(()=>ready.direction(forward,false));assert.throws(()=>ready.direction({...forward,coin_to:u==='btc'?'2':'3'},true));
  const other=nativePairFromAssets(u==='btc'?'ltc':'btc',p);assert.throws(()=>ready.direction({coin_from:other.utxoCoinId,coin_to:other.privacyCoinId},true));
 }
});
