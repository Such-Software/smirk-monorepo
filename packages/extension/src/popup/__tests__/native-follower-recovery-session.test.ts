import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR','nativePairFromAssets','nativeChainPair','nativePairCompletionBudgetSeconds',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds,...values);};
import {MAX_NATIVE_SETTLEMENT_BACKUP_BYTES} from '../../../../core/dist/swaps/basicswap/settlement-backup-format.js';
/** Actual manager body with modeled custody ports, without Vite or native cryptographic claims. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
const flush=()=>new Promise<void>(yes=>setImmediate(yes));
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(yes=>{resolve=yes;});return {promise,resolve};}
async function fixture(pair=LEGACY_NATIVE_CHAIN_PAIR){
 const source=await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('manager.ts',source,ts.ScriptTarget.Latest,true);
 const body=tree.statements.filter(node=>!ts.isImportDeclaration(node)&&!ts.isInterfaceDeclaration(node)&&!ts.isTypeAliasDeclaration(node)).map(node=>node.getText(tree).replace(/^export /,'')).join('\n');
 const code=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const controller=new AbortController(),calls:string[]=[],wallet={seed:new Uint8Array(64),sessionExpiresAtMs:Date.now()+120000};
 let generation=1,allowed=true,gate:ReturnType<typeof deferred>|undefined,retirement:ReturnType<typeof deferred>|undefined,scope:any,bytes:Uint8Array|undefined;
 const provider={asset:pair.utxo},api={getWalletApiStyle:()=> 'namespaced',getBackendGeneration:()=>generation},binding={asset:pair.utxo,client:api};
 const backend={url:'https://selected.invalid',current:()=>generation===1};
 const recovery={view:()=>({closed:false,busy:false,foregroundSuspended:false,phase:'restored',metadata:{},effect:null,messages:[],listening:false}),subscribe(){calls.push('subscribe');return()=>{calls.push('unsubscribe');};},
  async close(){calls.push('recovery-close');await retirement?.promise;},async suspendForeground(){calls.push('suspend');},resumeForeground(){calls.push('resume');},async request(){calls.push('request');},addMessage(){calls.push('message');},scanMessages(){calls.push('scan');}};
 const context={MAX_NATIVE_SETTLEMENT_BACKUP_BYTES,document:{visibilityState:'visible',hasFocus:()=>true,addEventListener(){},removeEventListener(){}},window:{addEventListener(){},removeEventListener(){}},
  crypto,performance,api,chainProviders:{utxo:()=>provider},utxoProviderGeneration:()=>1,smirkBackendBinding:()=>binding,backendScope:()=>backend,BACKEND_CONFIG_KEY:'backend',
  storage:{subscribe:()=>()=>{}},walletKeystore:{assertUnlockedWallet(value:any){assert.equal(value,wallet);if(controller.signal.aborted)throw Error('Locked');},captureSessionSignal:()=>controller.signal,captureSessionGeneration:()=>1},
  ordinaryLeaderPresentation:()=>({settlementPreparation:'unavailable',settlementActions:[]}),NativeReverseRefusal:class extends Error{},
  FIRST_ORIGINAL_LEADER_SURFACE:'browser',readFirstDesktopLeaderTerms:()=>null,
  isActionPopup:()=>false,readFirstNativeLeaderTerms:()=>null,readNativeSwapRecoverySourcePolicy:()=>({followerRecovery:allowed?'available':'unavailable'}),readNativeSwapSourcePolicy:()=>({makerAuthoring:'unavailable',takerAuthoring:'unavailable',followerRecovery:pair===LEGACY_NATIVE_CHAIN_PAIR&&allowed?'available':'unavailable',settlementPreparation:'unavailable',settlementActions:[]}),
  NativeFollowerRecoveryController:{async open(actual:any,archive:Uint8Array,actualScope:any){assert.equal(actual,wallet);scope=actualScope;bytes=archive;calls.push('open');await gate?.promise;return recovery;}},
  ProtocolOwnerRefusal:class extends Error{},NativeFollowerCoordinatorRefusal:class extends Error{},NativeMakerSettlementPolicyRefusal:class extends Error{},settlementBackendIdentity:()=> '0'.repeat(64),
 };
 const Constructor=compileWithPair(...Object.keys(context),code+';return NativeSwapSession;')(...Object.values(context));const manager=new Constructor(wallet,pair);
 const signal=new AbortController();
 return {manager,calls,signal,recovery,open:(file=new File([new Uint8Array(40).fill(7)],'synthetic.bin'))=>manager.openFollowerRecoveryFile(file,signal.signal),
  holdOpen(){gate=deferred();return gate;},holdClose(){retirement=deferred();return retirement;},lock(){controller.abort();},backendChange(){generation++;},disabled(){allowed=false;},getBytes:()=>bytes,getScope:()=>scope};
}
test('manager construction and Saved view do not load a file, native custody or services',async()=>{const f=await fixture();assert.equal(f.manager.view().followerRecovery,null);assert.equal(f.manager.view().firstMaker,null);await assert.rejects(f.manager.initializeFirstMaker(),{cause:'unavailable'});assert.deepEqual(f.calls,[]);f.disabled();await assert.rejects(f.open());assert.deepEqual(f.calls,[]);await f.manager.close();});
test('actual manager owns the selected file buffer and clears it after native custody handoff',async()=>{const f=await fixture();await f.open();assert.deepEqual(f.calls,['open','subscribe']);assert(f.getBytes()!.every(value=>value===0));assert(f.manager.view().followerRecovery);assert.throws(()=>f.manager.followerRecoveryMessage('{}',{scopeKey:'old',revision:0}));const view=f.manager.view();f.manager.followerRecoveryMessage('{}',{scopeKey:view.scopeKey,revision:view.revision});assert(f.calls.includes('message'));await f.manager.close();assert(f.calls.includes('recovery-close'));});
test('file read finishing after route cancellation cannot acquire native custody',async()=>{const f=await fixture(),gate=deferred(),file=new File([new Uint8Array(40)],'synthetic.bin');Object.defineProperty(file,'arrayBuffer',{value:async()=>{await gate.promise;return new ArrayBuffer(40);}});
 const pending=f.open(file),rejected=assert.rejects(pending);await flush();f.signal.abort();gate.resolve();await rejected;assert(!f.calls.includes('open'));await f.manager.close();});
test('cancellation during native restore retires the late acquired owner before returning',async()=>{const f=await fixture(),gate=f.holdOpen(),close=f.holdClose(),pending=f.open(),rejected=assert.rejects(pending);await flush();f.signal.abort();gate.resolve();await flush();assert(f.calls.includes('recovery-close'));assert.equal(f.manager.view().followerRecovery,null);let done=false;void rejected.then(()=>{done=true;});await flush();assert.equal(done,false);close.resolve();await rejected;assert(f.getBytes()!.every(value=>value===0));await f.manager.close();});
test('captured wallet lock joins a late native restore and suppresses the public owner',async()=>{const f=await fixture(),gate=f.holdOpen(),pending=f.open(),rejected=assert.rejects(pending);await flush();f.lock();let closed=false;const closing=f.manager.close().then(()=>{closed=true;});await flush();assert.equal(closed,false);gate.resolve();await rejected;await closing;assert(f.calls.includes('recovery-close'));assert.equal(f.manager.view().followerRecovery,null);});
test('backend replacement before file admission cannot grant recovery authority',async()=>{const f=await fixture(),gate=f.holdOpen(),pending=f.open(),rejected=assert.rejects(pending);await flush();f.backendChange();gate.resolve();await rejected;await f.manager.close();assert.equal(f.manager.view().followerRecovery,null);assert(f.calls.includes('recovery-close'));});
test('route cancellation after successful handoff does not retire the wallet-owned recovery actor',async()=>{const f=await fixture();await f.open();f.signal.abort();assert.doesNotThrow(()=>f.getScope().assertCurrent());assert(!f.calls.includes('recovery-close'));await f.manager.suspendForeground();assert(f.calls.includes('suspend'));const view=f.manager.view();await f.manager.closeFollowerRecovery({scopeKey:view.scopeKey,revision:view.revision});assert.equal(f.manager.view().followerRecovery,null);await f.manager.close();});

test('recovery admission uses the Core file capacity before reading an oversized selection',async()=>{
 const f=await fixture(),large=new File([new Uint8Array(8*1024*1024+1)],'recovery.bin');
 await f.open(large);assert(f.calls.includes('open'));await f.manager.close();
 const g=await fixture(),tooLarge=new File([new Uint8Array(40)],'oversized.bin');let reads=0;
 Object.defineProperty(tooLarge,'size',{value:MAX_NATIVE_SETTLEMENT_BACKUP_BYTES+1});
 Object.defineProperty(tooLarge,'arrayBuffer',{value:async()=>{reads++;throw Error('Unexpected file read');}});
 await assert.rejects(g.open(tooLarge));assert.equal(reads,0);assert(!g.calls.includes('open'));await g.manager.close();
});

test('closed BTC/XMR draft does not hide an authenticated legacy follower recovery file',async()=>{
 const f=await fixture(nativePairFromAssets('btc','xmr'));await f.open();
 assert(f.calls.includes('open'));const view=f.manager.view();
 await f.manager.requestFollowerRecovery('refund',{scopeKey:view.scopeKey,revision:view.revision});assert(f.calls.includes('request'));
 await f.manager.close();assert(f.calls.includes('recovery-close'));
});
