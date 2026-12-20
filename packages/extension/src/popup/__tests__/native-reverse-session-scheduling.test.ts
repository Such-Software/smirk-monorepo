import {nativeSwapFees} from '../native-swap-fees';
import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR','nativePairFromAssets','nativeChainPair','nativePairCompletionBudgetSeconds','nativeSwapFees',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,nativeChainPair,nativePairCompletionBudgetSeconds,nativeSwapFees,...values);};
/** Actual Session scheduling methods with modeled owners, never release qualification. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

async function model(factory:(proposal?:unknown)=>Promise<unknown>){
 const text=await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('session.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const original=tree.statements.find(row=>ts.isClassDeclaration(row)&&row.name?.text==='NativeSwapSession');assert(original&&ts.isClassDeclaration(original));
 const extract=(name:string)=>{const member=original.members.find(row=>ts.isMethodDeclaration(row)&&row.name.getText(tree)===name);assert(member);return member.getText(tree);};
 const source=`class Model {
 pair=LEGACY_NATIVE_CHAIN_PAIR;
  #revision=0;#busy=false;#notice=null;#backupPreparationFailure;#jobs=new Set();#cleanupFailed=false;#controller=new AbortController();
  #reverseMaker;#reverseMakerOwner;#reverseMakerFeeRate;#removeReverseMakerListener;#relays=[];revoked=false;onEmit=()=>{};
  #check(){if(this.revoked)throw Error('revoked');}
  #recordFailure(){} #emit(){this.#revision++;this.onEmit();return this.#revision;}
  #takerContext(){} #reverseReady(){return !this.revoked;} #reverseFree(){return !this.#reverseMaker;}
  async #stopDiscovery(){} #takerForeground(){this.#check();} #reverseScope(){return {};}
  revoke(){this.revoked=true;this.#controller.abort();}
  ${extract('#matchesPair')}
  ${extract('#run')}
  ${extract('initializeReverseMaker')}
 }`;
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const actual=compileWithPair('nativeMakerRelaySelection','createNativeReverseMaker','nativeReverseOwnerTransport','NativeReverseMakerCoordinator','NativeSwapSessionRefusal','NATIVE_SWAP_DISCOVERY_RECIPIENT','refuse',code+';return Model;')(
  (relays:unknown)=>relays,factory,()=>({async close(){}}),class{subscribe(){return()=>{};}async close(){}},class extends Error{},'public-discovery',()=>{throw Error('refused');});
 return new actual() as {onEmit:()=>void;revoke():void;initializeReverseMaker(proposal:unknown,relays:string[],expected:unknown):Promise<void>};
}
test('the actual reverse Session initializer retires an owner returned after wallet revocation',async()=>{
 let release!:(owner:unknown)=>void,closed=0,calls=0;const session=await model(()=>{calls++;return new Promise(yes=>{release=yes;});});
 const pending=session.initializeReverseMaker({coin_from:'9',coin_to:'3',fee_to:'1000'},['wss://selected.invalid/'],{});await new Promise<void>(yes=>setImmediate(yes));session.revoke();
 release({async close(){closed++;}});await assert.rejects(pending);assert.equal(calls,1);assert.equal(closed,1);
});
test('a reentrant session revocation prevents a queued reverse owner factory from starting',async()=>{
 let calls=0;const session=await model(async()=>{calls++;return{};});session.onEmit=()=>session.revoke();
 await assert.rejects(session.initializeReverseMaker({coin_from:'9',coin_to:'3',fee_to:'1000'},['wss://selected.invalid/'],{}));assert.equal(calls,0);
});
test('the actual reverse offer selection wipes its wire and retires a late requester after revocation',async()=>{
 const text=await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('session.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const original=tree.statements.find(row=>ts.isClassDeclaration(row)&&row.name?.text==='NativeSwapSession');assert(original&&ts.isClassDeclaration(original));
 const extract=(name:string)=>{const member=original.members.find(row=>ts.isMethodDeclaration(row)&&row.name.getText(tree)===name);assert(member);return member.getText(tree);};
 const digest='12'.repeat(32),offer={proposal:{coin_from:'9',coin_to:'3',fee_to:'1000'},digest32:digest,validUntil:'5000',eventId32:'34'.repeat(32)};
 const source=`class Model {
 pair=LEGACY_NATIVE_CHAIN_PAIR;
  #revision=0;#busy=false;#notice=null;#backupPreparationFailure;#jobs=new Set();#cleanupFailed=false;#controller=new AbortController();
  #reverseOffers=new Map([['${digest}',{offer:fixtureOffer,wire:new Uint8Array([1,2,3])}]]);#relays=['wss://selected.invalid/'];
  #reverseRequester;#reverseRequesterOwner;#reverseRequesterOffer;#removeReverseRequesterListener;revoked=false;
  #check(){if(this.revoked)throw Error('revoked');} #recordFailure(){} #emit(){return ++this.#revision;}
  #takerContext(){} #reverseReady(){return !this.revoked;} #reverseFree(){return !this.#reverseRequester;} async #stopDiscovery(){} #takerForeground(){this.#check();} #reverseScope(){return {};}
  revoke(){this.revoked=true;this.#controller.abort();}
  ${extract('#matchesPair')}
  ${extract('#run')}
  ${extract('takeReverseOffer')}
 }`;
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;let release!:(owner:unknown)=>void,closed=0,wire:Uint8Array|undefined;
 const Model=compileWithPair('fixtureOffer','inspectNativeReverseOffer','createNativeReverseRequester','nativeReverseRequesterTransport','NativeReverseRequesterCoordinator','NativeSwapSessionRefusal','refuse',code+';return Model;')(
  offer,async()=>offer,(input:Uint8Array,relays:readonly string[],signal:AbortSignal)=>{assert.deepEqual(relays,['wss://selected.invalid/']);assert.ok(signal instanceof AbortSignal);wire=input;return new Promise(yes=>{release=yes;});},()=>({async close(){}}),class{subscribe(){return()=>{};}async close(){}},class extends Error{},()=>{throw Error('refused');});
 const session=new Model(),pending=session.takeReverseOffer(digest,{});await new Promise<void>(yes=>setImmediate(yes));assert.ok(wire);session.revoke();
 release({async close(){closed++;}});await assert.rejects(pending);assert.equal(closed,1);assert.ok(wire!.every(byte=>byte===0));
});
test('actual Session capture projection requires a current owner and acknowledged or authenticated offer',async()=>{
 const text=await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('session.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const original=tree.statements.find(row=>ts.isClassDeclaration(row)&&row.name?.text==='NativeSwapSession');assert(original&&ts.isClassDeclaration(original));
 const method=original.members.find(row=>ts.isMethodDeclaration(row)&&row.name.getText(tree)==='#captureCase');assert(method);
 const source=`class Model {
 pair=LEGACY_NATIVE_CHAIN_PAIR;
  #closing;#busy=false;#foregroundJobs=0;#firstCaseOwner;#reverseMaker;#reverseMakerOwner;#reverseRequester;#reverseRequesterOwner;#reverseLeader;#taker;#forwardTakerCapture;#maker;
  #check(){} ${method.getText(tree)} capture(){return this.#captureCase();}
  maker(value){this.#maker=value;} taker(value,binding){this.#maker=undefined;this.#taker=value;this.#forwardTakerCapture=binding;}
  reverseMaker(value,owner){this.#taker=undefined;this.#reverseMaker=value;this.#reverseMakerOwner=owner;}
  reverseRequester(value,owner){this.#reverseMaker=undefined;this.#reverseMakerOwner=undefined;this.#reverseRequester=value;this.#reverseRequesterOwner=owner;}
  busy(value){this.#busy=value;}
 }`;
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const Model=compileWithPair('readNativeReverseSourcePolicy','readNativeSwapSourcePolicy',code+';return Model;')(()=>({historicalMaker:true,historicalRequester:true}),()=>({makerAuthoring:'available',takerAuthoring:'available'}));
 const session=new Model(),id='ab'.repeat(32),digest='cd'.repeat(32),base={busy:false,foregroundSuspended:false,phase:'awaiting-connect'};
 let makerView:any={...base,offerEvent:id,deliveries:[{stage:'offer',eventId:id,outcome:'unknown'}]};session.maker({view:()=>makerView});assert.equal(session.capture(),null);
 makerView={...makerView,deliveries:[{stage:'offer',eventId:id,outcome:'submitted'}]};assert.equal(session.capture(),id);session.busy(true);assert.equal(session.capture(),null);session.busy(false);
 let changes=0;session.maker({view:()=>({...makerView,deliveries:[{stage:'offer',eventId:id,outcome:++changes===1?'submitted':'unknown'}]})});assert.equal(session.capture(),null);
 let valid=true;session.taker({view:()=>base,captureOfferEvent(actualDigest:string,actualId:string){assert.equal(actualDigest,digest);assert.equal(actualId,id);if(!valid)throw Error('Native owner changed');return id;}},{digest32:digest,eventId32:id});
 assert.equal(session.capture(),id);valid=false;assert.equal(session.capture(),null);
 let reads=0;const parent={view:()=>({...base,deliveries:[{stage:'offer',eventId:id,outcome:'submitted'}]})},owner={transportBinding(){return{offerEventId32:++reads===1?id:'ef'.repeat(32)};}};
 session.reverseMaker(parent,owner);assert.equal(session.capture(),null);reads=0;owner.transportBinding=()=>({offerEventId32:id});assert.equal(session.capture(),id);
 session.reverseRequester({view:()=>base},{transportBinding:()=>({offerEventId32:id})});assert.equal(session.capture(),id);
});
test('reverse request selection validates its candidate before configuring the exact fee and accepting',async()=>{
 const text=await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('session.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const original=tree.statements.find(row=>ts.isClassDeclaration(row)&&row.name?.text==='NativeSwapSession');assert(original&&ts.isClassDeclaration(original));
 const extract=(name:string)=>{const member=original.members.find(row=>ts.isMethodDeclaration(row)&&row.name.getText(tree)===name);assert(member);return member.getText(tree);};
 const source=`class Model {
 pair=LEGACY_NATIVE_CHAIN_PAIR;
  #revision=0;#busy=false;#notice=null;#backupPreparationFailure;#jobs=new Set();#cleanupFailed=false;#controller=new AbortController();
  #reverseMaker;#reverseMakerOwner;#reverseMakerMaxFee;#reverseMakerFeeRate='1000';#taker;#removeTakerListener;#takerTerms;#relays=[];
  constructor(parent,owner){this.#reverseMaker=parent;this.#reverseMakerOwner=owner;}
  #check(){} #recordFailure(){} #emit(){return ++this.#revision;} #takerContext(){} #reverseCurrent(){return true;}
  async #retire(value){await value.close();}
  ${extract('#matchesPair')}
  ${extract('#run')}
  ${extract('requestReverseMaker')}
 }`;
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const Model=compileWithPair('NativeSwapSessionRefusal','NATIVE_SWAP_DISCOVERY_RECIPIENT','nativeFollowerTransport','NativeFollowerCoordinator','refuse',code+';return Model;')(
  class extends Error{},'public-discovery',()=>{throw Error('unexpected transport');},class{},()=>{throw Error('refused');});
 const digest='12'.repeat(32),calls:string[]=[],candidate={digest32:digest,validUntil:Math.floor(Date.now()/1000)+60};
 const parent={view:()=>({phase:'awaiting-intent',inboxLimited:false,intents:[candidate]}),async acceptIntent(id:string){calls.push('accept:'+id);},async close(){calls.push('close');}},owner={async configureRecovery(fee:string){calls.push('fee:'+fee);}};
 const session=new Model(parent,owner);await assert.rejects(session.requestReverseMaker('accept-intent',{},'34'.repeat(32),'1000'));assert.deepEqual(calls,[]);
 await session.requestReverseMaker('accept-intent',{},digest,'1000');assert.deepEqual(calls,['fee:1000','accept:'+digest]);
 await assert.rejects(session.requestReverseMaker('take-handoff',{},undefined,'1001'));assert.deepEqual(calls,['fee:1000','accept:'+digest]);
 const changedCalls:string[]=[],changedCandidate={...candidate},changedParent={view:()=>({phase:'awaiting-intent',inboxLimited:false,intents:[changedCandidate]}),async acceptIntent(){changedCalls.push('accept');},async close(){changedCalls.push('close');}};
 const changedOwner={async configureRecovery(){changedCandidate.validUntil--;}};await assert.rejects(new Model(changedParent,changedOwner).requestReverseMaker('accept-intent',{},digest,'1000'));assert.deepEqual(changedCalls,['close']);
});

test('queued reverse maker retains its checked proposal snapshot and refuses a different pair before acquisition',async()=>{
 let seen:unknown,opens=0;const session=await model(async proposal=>{seen=proposal;opens++;return {async close(){}};});
 const proposal={coin_from:'9',coin_to:'3',fee_to:'1000'};const pending=session.initializeReverseMaker(proposal,['wss://selected.invalid/'],{});
 proposal.coin_from='6';proposal.coin_to='2';await pending;
 assert.deepEqual(seen,{coin_from:'9',coin_to:'3',fee_to:'1000'});assert.ok(Object.isFrozen(seen));assert.equal(opens,1);
 const wrong=await model(async()=>{opens++;throw Error('Unexpected owner');});
 await assert.rejects(wrong.initializeReverseMaker({coin_from:'6',coin_to:'2'},['wss://selected.invalid/'],{}));assert.equal(opens,1);
});

test('funding continuation outlives the view and waits for the signed recovery file', async () => {
 const {sessionAutoStep, followerPollDelay} = await import('../native-follower-progress');
 const path = new URL('../native-swap-session.ts', import.meta.url);
 const tree = ts.createSourceFile('session.ts', await readFile(path, 'utf8'), ts.ScriptTarget.Latest, true);
 const owner = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'NativeSwapSession');
 assert(owner && ts.isClassDeclaration(owner));
 const methods = ['continueFunding', 'retryTakerContinuation', '#scheduleContinuation'].map(name => {
  const method = owner.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(tree) === name);
  assert(method);
  return method.getText(tree);
 });
 const source = `class Model {
   #taker = {view: () => this.state}; #authorizedFollower; #continuationTimer;
   #continuationRunning=false; #continuationPaused=false; #closing=false; #busy=false;
   state = {phase:'recovery-ready', backupVersion:'base', backupFile:{phase:'verified'}};
   actions=[]; fail=false;
   #takerContext(){} #takerAvailability(){return 'available'}
   view(){return {taker:this.state,takerAvailability:'available',scopeKey:'fixture',revision:1};}
   #emit(){this.#scheduleContinuation(this.view())}
   refresh(){this.#emit()}
   signedFileVerified(){this.state.backupVersion='signed';this.#emit()}
   async requestTaker(action){
     this.actions.push(action);
     if(this.fail)throw Error('unknown outcome');
     if(action==='prepare-recovery'){this.state={phase:'recovery-ready',backupVersion:'base',backupFile:{phase:'verified'}};}
     if(action==='prepare-deposit'){this.state={phase:'deposit-signed',backupVersion:'none',backupFile:{phase:'save'}};}
     this.#emit();
   }
   ${methods.join('\n')}
 }`;
 const js = ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const timers: Array<() => Promise<void>> = [];
 let focused=false;
 const document = {visibilityState:'visible',hasFocus:()=>focused};
 const Model = new Function('sessionAutoStep','followerPollDelay','setTimeout','refuse','document',js+'; return Model;')(
  sessionAutoStep, followerPollDelay, (fn: () => Promise<void>) => timers.push(fn), () => {throw Error('refused');},document);
 const session = new Model();
 session.continueFunding({});
 assert.equal(timers.length,1);
 await timers.shift()!();
 assert.deepEqual(session.actions,[],'background focus cannot retire the native owner');
 focused=true;session.refresh();
 await timers.shift()!();
 assert.deepEqual(session.actions,['prepare-deposit']);
 assert.equal(timers.length,0);
 session.signedFileVerified();
 session.signedFileVerified();
 assert.equal(timers.length,1);
 session.fail=true;
 await timers.shift()!();
 session.signedFileVerified();
 assert.deepEqual(session.actions,['prepare-deposit','broadcast-deposit']);
 assert.equal(timers.length,0,'an uncertain broadcast must not retry on a passive refresh');
 const negotiating = new Model();
 negotiating.state.phase = 'lock-retained';
 negotiating.refresh();
 await timers.shift()!();
 assert.deepEqual(negotiating.actions,['prepare-recovery'],'negotiation continues without a mounted view');
 assert.equal(timers.length,0,'reaching recovery-ready pauses for the user to approve funding');
 negotiating.state.phase = 'claim-ready';
 negotiating.refresh();
 assert.equal(timers.length,0,'an unapproved manager cannot adopt a funded phase');

});
