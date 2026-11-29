import {swapApprovalDescription} from '../native-swap-approval-copy';
import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,type NativeChainPair} from '../../../../core/src/swaps/basicswap/chain-pair';
import {UnrelatedFollowerRelease} from '../../../../core/dist/swaps/basicswap/protocol-bridge-host.js';
import {MAX_NATIVE_SETTLEMENT_BACKUP_BYTES} from '../../../../core/dist/swaps/basicswap/settlement-backup-format.js';
/** Actual controller body with modeled wallet/native ports. This does not prove native cryptography. */
import {beforeEach,afterEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {h,Fragment,render} from 'preact';
import {NativeSwapForeground} from '../native-swap-foreground';
import {operationCanceled,isOperationCanceled} from '../operation-cancellation';
import {nativeFollowerRecoveryMetadata} from '../../../../core/dist/swaps/basicswap/follower-backup.js';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {installMiniDom,miniDocument,byTestId,click} from '../../../../ui/src/components/__tests__/mini-dom';
import type {NativeFollowerRecoveryController} from '../native-follower-recovery-controller';
const flush=()=>new Promise<void>(yes=>setImmediate(yes));
function deferred(){let resolve!:()=>void,reject!:(error:unknown)=>void;const promise=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
let probeResult:"ready"|"pending"|"unreachable"|"refused"="ready";const foreign=new Set<string>();let restore:()=>void;let body:ReturnType<typeof miniDocument.createElement>;
beforeEach(()=>{restore=installMiniDom();body=miniDocument.createElement('body');Object.defineProperty(document,'body',{configurable:true,value:body});Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>true});});
afterEach(()=>{render(null,body as unknown as Element);restore();});
const hash=(n:number)=>n.toString(16).padStart(64,'0');
function metadata(){return nativeFollowerRecoveryMetadata({schema:1,kind:'follower-recovery',wallet32:hash(1),session32:hash(2),graph32:hash(3),source32:hash(4),artifact32:hash(5),v4Digest32:hash(6),v4Revision:'1',msg4Receipt32:hash(7),baseCapsuleDigest32:hash(8),checkpointDigest32:hash(9),revision:'1',policyDigest32:hash(10),watchReceiptDigest32:hash(11),targetDigest32:hash(12),originalLtcProof32:hash(13),c1:{operation32:hash(14),planDigest32:hash(15),purposeDigest32:hash(16)},signedDeposit:{transaction32:hash(17),wireDigest32:hash(18)}});}
async function fixture(reverse=false,pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR){
 const text=await readFile(new URL('../native-follower-recovery-controller.tsx',import.meta.url),'utf8');
 const tree=ts.createSourceFile('controller.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const statements=tree.statements.filter(node=>!ts.isImportDeclaration(node)&&!ts.isInterfaceDeclaration(node));
 const source=statements.map(node=>node.getText(tree).replace(/^export /,'')).join('\n');
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React,jsxFactory:'h',jsxFragmentFactory:'Fragment'}}).outputText;
 const abort=new AbortController(),calls:string[]=[],host={model:true},wallet={sessionExpiresAtMs:Date.now()+120000,addresses:{ltc:'SyntheticLtc',wow:'SyntheticWow',btc:'SyntheticBtc',xmr:'SyntheticXmr'}};
 let claimRetained=true;
 let reverseAvailable=true,available=true,live=true,opening:ReturnType<typeof deferred>|undefined,executing:ReturnType<typeof deferred>|undefined,auth:ReturnType<typeof deferred>|undefined,relayHook:(()=>void)|undefined;
 let authCanceled=false,foreignPreview=false;
 let portablePassword='synthetic-password',portableCanceled=false,portablePasswordGate:ReturnType<typeof deferred>|undefined,clock=Date.now();
 let scope:any,portableScope:any,actionScope:any,resultOverride:any,dispatchOutcome='unknown',executionFailure:unknown=false,relayDone:ReturnType<typeof deferred>|undefined;const terminals:Promise<void>[]=[];
 const codec={close(){calls.push('codec-close');}},handle={host,metadata:metadata(),async close(){calls.push('native-close');}};
 const historical={addresses:wallet.addresses,metadata:metadata(),validUntil:Math.floor(Date.now()/1000)+120,
  assertCurrent(){if(!live)throw Error('Historical custody revoked');portableScope?.assertCurrent();},
  prepare(action:string,frame?:Uint8Array){calls.push('historical-prepare-'+action);if(foreignPreview)throw new UnrelatedFollowerRelease();return {reference:{action,frame},preview:{wireDigest32:hash(21),localId:hash(22)}};},
  async execute(reference:any,password:string){calls.push('historical-execute-'+reference.action);assert.equal(password,'synthetic-password');actionScope=portableScope.action();actionScope.assertCurrent();await executing?.promise;
   const next={...metadata(),revision:'2',checkpointDigest32:hash(23)};
   return reference.action.startsWith('dispatch-')?JSON.stringify({schema:1,kind:reference.action.slice(9),wireDigest32:hash(21),localId:hash(22),outcome:'unknown',metadataJson:JSON.stringify(next)}):JSON.stringify(next);
  },async close(){calls.push('historical-close');}};
 const env={swapApprovalDescription,UnrelatedFollowerRelease,NATIVE_PEER_LISTEN_SECONDS:300,MAX_NATIVE_SETTLEMENT_BACKUP_BYTES,h,Fragment,render,sha256,bytesToHex,nativeFollowerRecoveryMetadata,NativeSwapForeground,operationCanceled,isOperationCanceled,probePrivacyEvidence:async()=>({state:probeResult,confirmations:null}),isForeignRelease:(session32:string,digest32:string)=>foreign.has(session32+':'+digest32),rememberForeignRelease:(session32:string,digest32:string)=>{foreign.add(session32+':'+digest32);},releaseNotForThisSwap:(error:any)=>/SMSG authentication failed/.test(String(error?.cause??error?.message??'')),
  Date:class extends Date{static override now(){return clock;}},
  readNativeSwapRecoverySourcePolicy:()=>({followerRecovery:available?'available':'unavailable'}),api:{},
  currentPortableFollowerImportSource:()=>({algorithmId:"fixture"}), nativePairFromAlgorithm:()=>pair,
  restoredFollowerOrigin(value:unknown){assert.equal(value,host);return reverse?'reverse-maker-follower-v1':'forward-requester';},
  restoredFollowerClaimCreditAvailable(value:unknown){assert.equal(value,host);return claimRetained;},
  restoredFollowerPair(value:unknown){assert.equal(value,host);return pair;},
  async captureReverseHistoricalSource(value:unknown,participant:string,actualPair:unknown){assert.equal(actualPair,pair);assert.equal(value,wallet);assert.equal(participant,'maker');calls.push('reverse-support');if(!reverseAvailable)throw Error('Historical reverse source unavailable');return {initial:null,check(initial:boolean){assert.equal(initial,false);if(!reverseAvailable)throw Error('Historical reverse source changed');}};},
  walletKeystore:{assertUnlockedWallet(value:any){assert.equal(value,wallet);if(!live)throw Error('Wallet locked');},async captureNativeFollowerBackupCodec(){calls.push('codec');return codec;},
   async restorePortableFollowerRecovery(){calls.push('historical-import');return {async close(){calls.push('historical-import-close');}};},
   async reopenPortableFollowerRecovery(_password:string,_archive:Uint8Array,actualScope:any){calls.push('historical-reopen');portableScope=actualScope;return historical;}},
  async promptOperationPassword(_label:string,verify:(password:string)=>Promise<void>){calls.push('historical-password');await portablePasswordGate?.promise;if(portableCanceled)throw operationCanceled('Password canceled');await verify(portablePassword);},
  async restoreFollowerRecovery(value:any,actualCodec:any,bytes:Uint8Array,actualScope:any){assert.equal(value,wallet);assert.equal(actualCodec,codec);assert.equal(bytes.length,40);scope=actualScope;calls.push('restore');await opening?.promise;return handle;},
  async observeFollowerClaimCredit(actualHost:any){assert.equal(actualHost,host);calls.push('observe-claim-credit');const action=scope.action();action.assertCurrent();await executing?.promise;action.assertCurrent();if(executionFailure)throw Error('Synthetic observation failure');return {state:'verified',transaction32:hash(22),receivedAtoms:'100',feeAtoms:'1',confirmations:6,minimumConfirmations:6,chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false};},
  captureFollowerRecoveryAction(actualHost:any,action:string,frame?:Uint8Array){assert.equal(actualHost,host);calls.push('capture-'+action);if(foreignPreview)throw new UnrelatedFollowerRelease();return {reference:{action,frame:frame?new Uint8Array(frame):undefined},preview:{wireDigest32:hash(21),localId:hash(22)}};},
  async executeFollowerRecoveryAction(actualHost:any,reference:any){assert.equal(actualHost,host);actionScope=scope.action();actionScope.assertCurrent();assert.equal(actionScope.kind,reference.action);calls.push('execute-'+reference.action);await executing?.promise;actionScope.assertCurrent();if(executionFailure)throw executionFailure===true?Error('Synthetic native refusal'):executionFailure;
   const next={...metadata(),revision:'2',checkpointDigest32:hash(23),...resultOverride};return reference.action.startsWith('dispatch-')?JSON.stringify({schema:1,kind:reference.action.slice(9),wireDigest32:hash(21),localId:hash(22),outcome:dispatchOutcome,metadataJson:JSON.stringify(next)}):JSON.stringify(next);
  },
  async authorizeOperation(){calls.push('authorize');await auth?.promise;if(authCanceled)throw operationCanceled('Password canceled');},
  nativeMakerRelaySelection:(urls:any)=>{if(!urls.length)throw Error('No relay');return urls;},
  NativeMakerRelay:class{done=deferred();closed=false;constructor(){calls.push('relay');relayDone=this.done;}listen(){calls.push('listen');relayHook?.();return {done:this.done.promise.then(()=>'closed'),close:async()=>{calls.push('listener-close');this.done.resolve();}};}async close(){calls.push('relay-close');this.closed=true;this.done.resolve();}},
 };
 const Constructor=new Function(...Object.keys(env),code+';return NativeFollowerRecoveryController;')(...Object.values(env)) as typeof NativeFollowerRecoveryController;
 return {abort,calls,Constructor,wallet,terminals,handle,open:()=>Constructor.open(wallet as any,new Uint8Array(40),{signal:abort.signal,assertCurrent(){if(!live)throw Error('Wallet changed');},trackTerminal(p){terminals.push(p);}}),
  openPortable:(mode:'fresh-import'|'historical-reopen'='historical-reopen')=>Constructor.openPortable('synthetic-password',new Uint8Array(52),mode,{signal:abort.signal,assertCurrent(){if(!live)throw Error('Historical owner changed');},trackTerminal(p){terminals.push(p);}}),
  claimRetained(value:boolean){claimRetained=value;},foreignPreview(value:boolean){foreignPreview=value;},cancelAuth(value:boolean){authCanceled=value;},cancelPortablePassword(value=true){portableCanceled=value;},badPortablePassword(){portablePassword='wrong';},holdPortablePassword(){portablePasswordGate=deferred();return portablePasswordGate;},advanceClock(ms:number){clock+=ms;},now(){return clock;},
  revokeReverse(){reverseAvailable=false;},disabled(){available=false;},lock(){live=false;abort.abort();},holdOpen(){opening=deferred();return opening;},holdExecute(){executing=deferred();return executing;},holdAuth(){auth=deferred();return auth;},relayHook(hook:()=>void){relayHook=hook;},failRelay(){relayDone!.reject(new Error('Relay outcome unavailable'));},getAction:()=>actionScope,override(value:any){resultOverride=value;},outcome(value:'submitted'|'unknown'){dispatchOutcome=value;},failExecution(error?:unknown){executionFailure=error===undefined?true:error;}};
}
async function approve(){await flush();const button=byTestId(body,'native-recovery-confirm');assert(button);click(button);await flush();}
test('opening uses the fixed wallet codec and restore host without network, signing or funding',async()=>{const f=await fixture(),controller=await f.open();assert.deepEqual(f.calls,['codec','restore']);assert.equal(controller.view().phase,'restored');assert.equal((controller as any).fund,undefined);await assert.rejects(controller.request('fund-wow' as any));await controller.close();assert.deepEqual(f.calls.slice(-2),['native-close','codec-close']);});
test('default-closed recovery refuses before codec or native loading',async()=>{const f=await fixture();f.disabled();await assert.rejects(f.open(),/unavailable/);assert.deepEqual(f.calls,[]);});
test('close retains a late restore result and joins actual native retirement',async()=>{const f=await fixture(),gate=f.holdOpen(),pending=f.open();await flush();f.lock();await flush();assert(!f.calls.includes('native-close'));gate.resolve();await assert.rejects(pending);assert(f.calls.includes('native-close'));assert.equal(f.calls.filter(call=>call==='codec-close').length,1);});
test('release messages remain bounded unverified data until an explicit approved native action',async()=>{const f=await fixture(),controller=await f.open();for(let n=0;n<8;n++)controller.addMessage(JSON.stringify({id:hash(30+n)}));assert.throws(()=>controller.addMessage(JSON.stringify({id:hash(50)})),/capacity/);assert.equal(controller.view().messages.length,8);assert(!f.calls.some(call=>call.startsWith('capture')));const digest=controller.view().messages[0]!.digest32,pending=controller.request('prepare-claim',digest);await approve();await pending;assert.equal(controller.view().phase,'claim-ready');const action=f.getAction();assert(action.deadline-Date.now()<=30000);assert(action.monotonicDeadline-performance.now()<=30000);assert.throws(()=>action.assertCurrent());await controller.close();});
test('foreground suspension during password authorization prevents native execution',async()=>{const f=await fixture(),controller=await f.open(),gate=f.holdAuth(),pending=controller.request('prepare-swipe');await approve();await controller.suspendForeground();gate.resolve();await assert.rejects(pending);assert(!f.calls.includes('execute-prepare-swipe'));await controller.close();});
test('close waits for an in-flight economic action and suppresses its late success',async()=>{const f=await fixture(),controller=await f.open(),gate=f.holdExecute(),pending=controller.request('prepare-swipe');await approve();let ended=false;const closing=controller.close().then(()=>{ended=true;});await flush();assert.equal(ended,false);gate.resolve();await assert.rejects(pending);await closing;assert.equal(controller.view().phase,'closed');});
test('native result drift cannot be promoted to a prepared claim or broadcast success',async()=>{const f=await fixture(),controller=await f.open();f.override({signedDeposit:{transaction32:hash(90),wireDigest32:hash(18)}});const pending=controller.request('prepare-swipe'),rejected=assert.rejects(pending,/association/);await approve();await rejected;assert.equal(controller.view().effect,null);assert.equal(controller.view().closed,true);await controller.close();});
test('unknown dispatch retains the exact preview identity and never reports confirmation',async()=>{const f=await fixture(),controller=await f.open();const pending=controller.request('dispatch-claim');await approve();await pending;assert.deepEqual(controller.view().effect,{kind:'claim',wireDigest32:hash(21),localId:hash(22),outcome:'unknown'});await controller.close();});
test('relay acquisition during revocation remains owned and physically retired',async()=>{const f=await fixture(),controller=await f.open();f.relayHook(()=>f.lock());assert.throws(()=>controller.scanMessages(['wss://selected.invalid/']));await controller.close();assert(f.calls.includes('relay-close'));await Promise.allSettled(f.terminals);});

test('failed release scan reports unknown and retains retirement failure instead of claiming an empty healthy scan',async()=>{const f=await fixture(),controller=await f.open();controller.scanMessages(['wss://selected.invalid/']);assert.equal(controller.view().messageScan,'listening');f.failRelay();await flush();assert.equal(controller.view().messageScan,'unknown');assert.equal(controller.view().listening,false);assert(f.calls.includes('relay-close'));await assert.rejects(controller.close(),/retirement/);});


test('a dispatch attempt is single use while held and after submitted or unknown outcomes',async()=>{
 for(const outcome of ['submitted','unknown'] as const){
  const f=await fixture(),controller=await f.open(),gate=f.holdExecute();f.outcome(outcome);
  const pending=controller.request('dispatch-claim');await approve();
  const before=f.calls.slice();await assert.rejects(controller.request('dispatch-claim'));assert.deepEqual(f.calls,before);
  gate.resolve();await pending;assert.equal(controller.view().effect?.outcome,outcome);
  const finished=f.calls.slice();await assert.rejects(controller.request('dispatch-claim'));assert.deepEqual(f.calls,finished);
  const other=controller.request('dispatch-swipe');await approve();await other;
  assert(f.calls.includes('execute-dispatch-swipe'));await controller.close();assert(f.calls.includes('native-close'));
 }
});
test('pre-entry approval and password cancellation preserve the initial dispatch for a later approval',async()=>{
 for(const cancellation of ['approval','password','portable'] as const){
  const f=await fixture(),controller=cancellation==='portable'?await f.openPortable():await f.open();
  if(cancellation==='password')f.cancelAuth(true);if(cancellation==='portable')f.cancelPortablePassword();
  const pending=controller.request('dispatch-wow-sweep'),rejected=assert.rejects(pending);await flush();
  await assert.rejects(controller.request('dispatch-wow-sweep'),/busy/);
  if(cancellation==='approval')click(byTestId(body,'native-recovery-cancel')!);else await approve();
  await rejected;assert.equal(controller.view().closed,false);assert(!f.calls.some(call=>call.includes('execute-dispatch-wow-sweep')));
  f.cancelAuth(false);f.cancelPortablePassword(false);
  const again=controller.request('dispatch-wow-sweep');await approve();await again;
  assert.equal(f.calls.filter(call=>call.includes('execute-dispatch-wow-sweep')).length,1);
  await assert.rejects(controller.request('dispatch-wow-sweep'));await controller.close();
 }
});
test('post-entry failure retires and stale pre-entry owner cannot reach native execution',async()=>{
 const f=await fixture(),controller=await f.open();f.failExecution();
 const pending=controller.request('dispatch-wow-sweep'),rejected=assert.rejects(pending);await approve();await rejected;
 assert.equal(controller.view().closed,true);assert.equal(f.calls.filter(call=>call==='execute-dispatch-wow-sweep').length,1);
 assert.throws(()=>controller.request('dispatch-wow-sweep'));await controller.close();
 const g=await fixture(),other=await g.open(),gate=g.holdAuth(),stale=other.request('dispatch-claim'),failed=assert.rejects(stale);
 await approve();g.lock();gate.resolve();await failed;assert(!g.calls.includes('execute-dispatch-claim'));await other.close();
});
test('portable historical action uses only the password-bound Core handle and joins retirement',async()=>{
 const f=await fixture(),controller=await f.openPortable('fresh-import');
 assert.deepEqual(f.calls.slice(0,3),['historical-import','historical-import-close','historical-reopen']);
 assert.equal(controller.view().mode,'historical-only');const gate=f.holdExecute();
 const pending=controller.request('dispatch-claim');await approve();await flush();
 assert(f.calls.includes('historical-password'));assert(f.calls.includes('historical-execute-dispatch-claim'));
 assert(!f.calls.includes('authorize'));assert(!f.calls.some(call=>call.startsWith('capture-')));
 await assert.rejects(controller.request('dispatch-claim'));let closed=false;const closing=controller.close().then(()=>{closed=true;});
 await flush();assert.equal(closed,false);gate.resolve();await assert.rejects(pending);await closing;
 assert(f.calls.includes('historical-close'));
});
test('portable password cancellation never reaches Core execution',async()=>{
 const f=await fixture(),controller=await f.openPortable();f.cancelPortablePassword();
 const pending=controller.request('prepare-swipe'),rejected=assert.rejects(pending);await approve();await rejected;
 assert(!f.calls.some(call=>call.startsWith('historical-execute-')));assert.equal(controller.view().closed,true);
});
test('historical action clock starts at password submission while the owner remains bounded',async()=>{
 const f=await fixture(),controller=await f.openPortable(),gate=f.holdPortablePassword();
 const pending=controller.request('prepare-swipe');await approve();
 assert(f.calls.includes('historical-password'));assert.equal(f.getAction(),undefined);
 f.advanceClock(45000);gate.resolve();await pending;
 const action=f.getAction();assert(action);assert(action.deadline-f.now()>29000&&action.deadline-f.now()<=30000);
 assert.equal(controller.view().phase,'swipe-ready');await controller.close();
});

test('same-profile cold recovery checks a retained claim without signing or publishing',async()=>{
 const f=await fixture(),controller=await f.open();await controller.observeClaimCredit();
 assert.equal(controller.view().phase,'completed');assert.equal(controller.view().claimCredit?.state,'verified');
 assert(f.calls.includes('observe-claim-credit'));assert(!f.calls.includes('authorize'));assert(!f.calls.some(call=>call.startsWith('execute-')));
 await controller.suspendForeground();assert.equal(controller.view().claimCredit,null);assert.equal(controller.view().phase,'broadcast');await controller.close();
});

test('cold claim observation suppresses late results and retires on failure',async()=>{
 const f=await fixture(),controller=await f.open(),gate=f.holdExecute(),pending=controller.observeClaimCredit();await flush();
 const closing=controller.close();gate.resolve();await assert.rejects(pending);await closing;assert.equal(controller.view().claimCredit,null);assert(f.calls.includes('native-close'));
 const g=await fixture(),other=await g.open();g.failExecution();await assert.rejects(other.observeClaimCredit());assert.equal(other.view().closed,true);assert(g.calls.includes('native-close'));
});


test('reverse authenticated restore uses historical support without new funding and rechecks it before actions',async()=>{
 const f=await fixture(true),controller=await f.open();assert(f.calls.includes('reverse-support'));
 assert.equal((controller as any).fund,undefined);assert.equal(controller.view().phase,'restored');
 // A mempool deposit (503) or no answer defers the check: no native call, recovery stays open.
 for(const state of ['pending','unreachable'] as const){probeResult=state;await controller.request('observe-deposit');
  assert(!f.calls.includes('execute-observe-deposit'));assert.equal(controller.view().closed,false);assert.equal(controller.view().depositWait?.state,state);}
 probeResult='ready';
 await controller.request('observe-deposit');assert(f.calls.includes('execute-observe-deposit'));assert.equal(controller.view().depositWait,null);
 f.revokeReverse();const before=f.calls.slice();assert.throws(()=>controller.request('observe-deposit'));assert.deepEqual(f.calls,before);
 await controller.close();assert(f.calls.includes('native-close'));
});
test('reverse source refusal after native restore joins the retained child and codec',async()=>{
 const f=await fixture(true);f.revokeReverse();await assert.rejects(f.open());
 assert(f.calls.includes('restore'));assert(f.calls.includes('native-close'));assert(f.calls.includes('codec-close'));
 assert(!f.calls.some(value=>value.startsWith('execute-')||value.startsWith('capture-')));
});


test('reverse recovery uses the authenticated restored pair for historical source selection',async()=>{
 for(const utxo of ['btc','ltc'] as const)for(const privacy of ['xmr','wow'] as const){const f=await fixture(true,nativePairFromAssets(utxo,privacy));const controller=await f.open();assert(f.calls.includes('reverse-support'));assert(!f.calls.some(call=>call.startsWith('execute-')));await controller.close();assert(f.calls.includes('native-close'));}
});

test('a scan keeps the newest releases, lists them newest first, and a reopened recovery skips one that failed for this swap',async()=>{
 const f=await fixture(),controller=await f.open();
 const text=(n:number)=>JSON.stringify({id:hash(60+n),created_at:1_000+n});
 for(let n=0;n<12;n++)controller.addMessage(text(n));
 const listed=controller.view().messages.map(row=>row.digest32);
 assert.equal(listed.length,8,'the oldest are evicted, not the newest');
 assert.deepEqual(listed,[11,10,9,8,7,6,5,4].map(n=>bytesToHex(sha256(new TextEncoder().encode(text(n))))),'newest first');
 // The newest is another swap's release: authentication fails, native recovery closes.
 f.failExecution({kind:'Refused',cause:'SMSG authentication failed'});
 const pending=controller.request('prepare-claim',listed[0]),rejected=assert.rejects(pending);await approve();await rejected;
 assert.equal(controller.view().closed,true);
 f.failExecution(false);
 const reopened=await f.open();
 for(let n=0;n<12;n++)reopened.addMessage(text(n));
 assert.equal(reopened.view().skippedForeign,1);
 assert(!reopened.view().messages.some(row=>row.digest32===listed[0]),'the failed release is not offered again');
 await reopened.close();
});

test('same-profile and portable recovery skip an unrelated preview before approval and retain the funded owner',async()=>{
 for (const portable of [false,true]) {
  const f=await fixture(), controller=portable?await f.openPortable():await f.open();
  const text=(n:number)=>JSON.stringify({id:hash(n),created_at:2200+n});
  controller.addMessage(text(portable?142:141));
  const unrelated=controller.view().messages[0]!.digest32;
  f.foreignPreview(true);await controller.request('prepare-claim',unrelated);
  assert.equal(controller.view().closed,false);assert.equal(controller.view().messages.length,0);
  assert.ok(!f.calls.includes('authorize')&&!f.calls.includes('historical-password'));
  assert.equal(byTestId(body,'native-recovery-confirm'),null);
  f.foreignPreview(false);controller.addMessage(text(143));
  const action=controller.request('prepare-claim',controller.view().messages[0]!.digest32);
  await approve();await action;assert.equal(controller.view().phase,'claim-ready');
  await controller.close();
 }
});

test('the consent dialog names the chains and wallet addresses authenticated by the restored owner', async () => {
 const f = await fixture(false,nativePairFromAssets('btc','xmr'));
 const controller = await f.open();
 const decision = controller.request('prepare-swipe');
 await flush();
 try {
  assert.match(body.textContent,/Wallet BTC address: SyntheticBtc/);
  assert.match(body.textContent,/Wallet XMR address: SyntheticXmr/);
  assert.doesNotMatch(body.textContent,/SyntheticLtc|SyntheticWow/);
 } finally {
  click(byTestId(body,'native-recovery-cancel')!);
  await decision.catch(()=>{});
  await controller.close();
 }
});


test('rendered recovery approval distinguishes preparing, signing, broadcasting and retrying the recorded transaction',async()=>{
 for(const pair of [LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets('btc','xmr')]){
  const privacy=pair.privacy.toUpperCase(),utxo=pair.utxo.toUpperCase();
  for(const [action,expected] of [
   ['prepare-sweep',`Prepare the ${privacy} recovery transaction for signing`],
   ['sign-sweep',`Sign the ${privacy} recovery transaction on this device`],
   ['dispatch-claim',`Submit the signed claim to the ${utxo} network`],
   ['dispatch-refund',`Submit the original refund transaction to the ${utxo} network`],
   ['dispatch-wow-sweep',`Submit the signed recovery transaction to the ${privacy} network`],
   ['retry-refund',`Submit the same signed transaction again to the ${utxo} network`],
  ] as const){
   const f=await fixture(false,pair),controller=await f.open();
   const decision=controller.request(action);void decision.catch(()=>{});await flush();
   try{assert.ok(body.textContent.includes(expected),body.textContent);}
   finally{const cancel=byTestId(body,'native-recovery-cancel');if(cancel)click(cancel);await decision.catch(()=>{});await controller.close();}
  }
 }
});

test('missing claim wire keeps the restored session usable and never requests chain data',async()=>{
 const f=await fixture(false,nativePairFromAssets('btc','xmr'));f.claimRetained(false);
 const owner=await f.open();
 assert.equal(owner.view().claimCreditAvailable,false);
 await assert.rejects(owner.observeClaimCredit(),/no verifiable claim receipt/);
 assert.equal(owner.view().closed,false);assert.ok(!f.calls.includes('observe-claim-credit'));
 await owner.close();
});


test('a receipt-only restored controller refuses each action and relay acquisition',async()=>{
 const f=await fixture(false,nativePairFromAssets('btc','xmr'));Object.assign(f.handle,{receiptOnly:true});
 const controller=await f.open();assert.equal(controller.view().receiptOnly,true);
 await assert.rejects(controller.request('dispatch-claim'),/receipt checks only/);
 await assert.rejects(controller.request('prepare-claim'),/receipt checks only/);
 assert.throws(()=>controller.scanMessages(['wss://selected.invalid/']),/receipt checks only/);
 assert.throws(()=>controller.addMessage('untrusted frame'));
 await controller.observeClaimCredit();assert.equal(controller.view().claimCredit?.state,'verified');
 assert.ok(!f.calls.includes('authorize')&&!f.calls.some(call=>call.startsWith('execute-')));
 await controller.close();
});
