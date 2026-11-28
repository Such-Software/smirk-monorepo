/** Actual wallet singleton and manager in one normal-build module; no injected actor or enabled ledger. */
import './_chrome-stub';
import assert from 'node:assert/strict';
import {LEGACY_NATIVE_CHAIN_PAIR} from '@smirk/core';
import { after, before, test } from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { nativeSwapProductPlugin } from '../../../native-swap-product-plugin';

const originalFetch = globalThis.fetch;
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
let directory: string, module: Record<string, any>, outbound = 0;
before(async () => {
  globalThis.fetch = async () => { outbound++; throw new Error('Unexpected manager network request.'); };
  Object.defineProperty(globalThis, 'document', { configurable: true,
    value: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => true, currentScript: null }) });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
  directory = await mkdtemp(join(tmpdir(), 'smirk-native-manager-'));
  await writeFile(join(directory, 'package.json'), JSON.stringify({ type: 'module' }));
  const input = join(directory, 'entry.ts'), out = join(directory, 'out');
  const popup = fileURLToPath(new URL('../', import.meta.url));
  const core = fileURLToPath(new URL('../../../../core/dist/index.js', import.meta.url));
  const authority = fileURLToPath(new URL('../../../../core/dist/internal/wallet-authority.js', import.meta.url));
  const wasm = fileURLToPath(new URL('../../../../wasm/dist/index.js', import.meta.url));
  await writeFile(input, [
    `export { NativeSwapSession, NativeSwapSessionRefusal, createSyntheticHistoricalSettlementSession } from ${JSON.stringify(join(popup, 'native-swap-session.ts'))};`,
    `export { walletKeystore, storage } from ${JSON.stringify(join(popup, 'singletons.ts'))};`,
    `export { generateMnemonicPhrase, nativePairFromAssets, nativePairCompletionBudgetSeconds, api, chainProviders, createChainProviders, writeBackendConfig } from ${JSON.stringify(core)};`,
    `export { initialize } from ${JSON.stringify(wasm)};`,
    `export { SettlementStore } from ${JSON.stringify(authority)};`,
    `export { advanceBackendGeneration } from ${JSON.stringify(join(popup, 'backend-generation.ts'))};`,
  ].join('\n'));
  await build({ configFile: false, root: directory, logLevel: 'silent', plugins: [nativeSwapProductPlugin(),{name:'private-manager-revision-test',async load(id){
    if(id!==join(popup,'native-swap-session.ts'))return;
    const text=await readFile(id,'utf8'),marker='  /** Exact public labels reject stale callbacks;';
    assert(text.includes(marker));
    // Unit compilation alone accesses scheduling, never a settlement handle or source activation.
    const methods=`  fixtureRevisionContext(context:MakerSettlementViewContext):Promise<void>{
      return this.#run(async revision=>{assertMakerSettlementContext({...context,revision},{...context,scopeKey:this.#scopeKey,revision:this.#revision});});
    }
    fixtureEmitRevision():void{this.#emit();}
    fixturePairMatches(proposal:{coin_from:unknown;coin_to:unknown},forward:boolean){return this.#matchesPair(proposal,forward);}
    fixtureDirection(proposal:{coin_from:unknown;coin_to:unknown},forward:boolean){return this.#publicDirection(proposal,forward);}
    fixtureUnknownRefusal():Promise<void>{return this.#run(async()=>{throw new NativeSwapSessionRefusal('outcome-unknown');});}
`;
    return text.replace(marker,methods+marker);
   }}],
    build: { outDir: out, emptyOutDir: true, minify: false, rollupOptions: { input, preserveEntrySignatures: 'strict',
      output: { format: 'es',
        entryFileNames: chunk => chunk.isEntry && !chunk.isDynamicEntry ? 'manager.mjs' : 'chunks/[name]-[hash].mjs',
        chunkFileNames: 'chunks/[name]-[hash].mjs' } } } });
  module = await import(pathToFileURL(join(out, 'manager.mjs')).href);
  await module.initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
});
after(async () => {
  module?.walletKeystore.lock();
  globalThis.fetch = originalFetch;
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument); else Reflect.deleteProperty(globalThis, 'document');
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow); else Reflect.deleteProperty(globalThis, 'window');
  if (directory) await rm(directory, { recursive: true, force: true });
  assert.equal(outbound, 0);
});
async function wallet() {
  await module.walletKeystore.destroy();
  module.api.setBaseUrl('https://backend.example.invalid/api/v1'); module.api.setWalletApiStyle('namespaced');
  await module.writeBackendConfig(module.storage, { url: module.api.getBaseUrl(), apiStyle: 'namespaced', chosenAt: Date.now() });
  return module.walletKeystore.createWallet({ mnemonic: module.generateMnemonicPhrase(), password: crypto.randomUUID(), iterations: 1000 });
}
test('normal manager construction and view subscriptions do not create an actor, enroll or dial out', async () => {
  const actual = await wallet(), manager = new module.NativeSwapSession(actual), first = manager.view();
  assert.equal(first.maker, null); assert.equal(first.availability.state, 'unavailable');
  assert.equal(first.firstMaker,null);assert.equal(first.fundedRecovery,null);
  for(let read=0;read<3;read++)assert.equal(manager.view().backupFile.phase,'unavailable');
  await assert.rejects(manager.checkReceivedWow('11'.repeat(32),['wss://relay.example.invalid/']),{cause:'unavailable'});
  assert.equal(manager.view().fundedRecovery,null);
  await assert.rejects(manager.initializeFirstMaker(),{cause:'unavailable'});
  await assert.rejects(manager.initializeFirstDesktopMaker(),{cause:'unavailable'});
  assert.equal(first.taker,null);assert.deepEqual(first.offers,[]);assert.equal(first.offerScan,'idle');assert.equal(first.takerAvailability,'unavailable');
  assert.equal(first.reverseMaker,null);assert.equal(first.reverseRequester,null);assert.equal(first.reverseLeader,null);assert.deepEqual(first.reverseOffers,[]);assert.equal(first.captureCase32,null);
  assert.deepEqual(first.reverseAvailability,{maker:false,requester:false});
  await assert.rejects(manager.scanReverseOffers(['wss://selected.example.invalid/']),{cause:'unavailable'});
  await assert.rejects(manager.initializeReverseMaker({coin_from:'9',coin_to:'3'},['wss://selected.example.invalid/'],{scopeKey:first.scopeKey,revision:first.revision}),{cause:'unavailable'});
  await assert.rejects(manager.takeReverseOffer('11'.repeat(32),{scopeKey:first.scopeKey,revision:first.revision}),{cause:'unavailable'});
  await assert.rejects(manager.scanOffers(['wss://selected.example.invalid/']),{cause:'unavailable'});
  await assert.rejects(manager.takeOffer('11'.repeat(32),'1',{scopeKey:first.scopeKey,revision:first.revision}),{cause:'unavailable'});
  await assert.rejects(manager.requestTaker('broadcast-deposit',{scopeKey:first.scopeKey,revision:first.revision}),{cause:'unavailable'});
  assert.equal(first.recoveries.state, 'not-loaded'); assert.equal(outbound, 0);
  const remove = manager.subscribe(() => {}); remove();
  const next = manager.subscribe(() => {}); assert.equal(manager.view().scopeKey, first.scopeKey); next();
  await assert.rejects(manager.initializeMaker({}, ['wss://relay.example.invalid/']), { cause: 'unavailable' });
  assert.throws(()=>manager.requestSettlement({ action: 'fund-lock' }),error=>error instanceof Error);
  await assert.rejects(manager.prepareSettlement('100'),{cause:'unavailable'});
  assert.equal(manager.view().maker, null); assert.equal(outbound, 0); await manager.close();
});
test('a structural wallet clone cannot construct a manager', async () => {
  const actual = await wallet(); assert.throws(() => new module.NativeSwapSession({ ...actual })); assert.equal(outbound, 0);
});
test('explicit recovery loading uses the actual wallet and reports missing platform support as unknown', async () => {
  const actual = await wallet(), manager = new module.NativeSwapSession(actual);
  await manager.loadRecoveries(); assert.deepEqual(manager.view().recoveries, { state: 'unknown', reason: 'unavailable' });
  assert.equal(manager.view().busy, false); assert.equal(outbound, 0); await manager.close();
});
test('wallet revocation owns a queued read before a subscriber can release the manager', async () => {
  const actual = await wallet(), manager = new module.NativeSwapSession(actual);
  manager.subscribe((view: { busy: boolean }) => { if (view.busy) module.walletKeystore.lock(); });
  await assert.rejects(manager.loadRecoveries()); await manager.close();
  assert.equal(manager.view().closed, true); assert.equal(outbound, 0);
});
test('backend A-B-A cannot restore manager authority or admit a saved-record open', async () => {
  const actual = await wallet(), manager = new module.NativeSwapSession(actual);
  module.advanceBackendGeneration();
  assert.throws(() => manager.openRecovery('11'.repeat(32), ['wss://relay.example.invalid/']));
  assert.throws(() => manager.checkReceivedWow('11'.repeat(32), ['wss://relay.example.invalid/']));
  await manager.close(); assert.equal(manager.view().closed, true);
});

test('a public view closes after backend drift before another action is requested', async () => {
  const actual = await wallet(), manager = new module.NativeSwapSession(actual);
  module.advanceBackendGeneration(); const view = manager.view();
  assert.equal(view.closed, true); assert.equal(view.availability.state, 'unavailable'); await manager.close();
});
test('a public view cannot extend the wallet lifetime captured at manager creation', async context => {
  const actual = await wallet(), now = Date.now(); actual.sessionExpiresAtMs = now + 1000;
  const manager = new module.NativeSwapSession(actual);
  actual.sessionExpiresAtMs = now + 60000;
  context.mock.method(Date, 'now', () => now + 2000);
  assert.equal(manager.view().closed, true); await manager.close();
});
test('closing from the loading callback prevents the actual store read', async context => {
  const actual = await wallet(), manager = new module.NativeSwapSession(actual); let reads = 0;
  context.mock.method(module.SettlementStore.prototype, 'readRecoverySummaries', async () => { reads++; return { state: 'ready', summaries: [] }; });
  manager.subscribe((view: any) => { if (view.recoveries.state === 'loading') void manager.close(); });
  await assert.rejects(manager.loadRecoveries()); await manager.close(); assert.equal(reads, 0);
});
test('a resource cleanup failure remains visible after the operation retirement settles', async context => {
  const actual = await wallet(), manager = new module.NativeSwapSession(actual); let store: any;
  const close = module.SettlementStore.prototype.close;
  context.mock.method(module.SettlementStore.prototype, 'readRecoverySummaries', async function(this: any) {
    store = this; return { state: 'unknown', reason: 'unavailable' };
  });
  context.mock.method(module.SettlementStore.prototype, 'close', async () => { throw new Error('Synthetic cleanup failure.'); });
  try { await assert.rejects(manager.loadRecoveries()); await assert.rejects(manager.close()); }
  finally { await close.call(store); }
});

test('closed manager requests reject arbitrary fields and cannot select a case from labels',async()=>{
  const actual=await wallet(),manager=new module.NativeSwapSession(actual);
  const hash='11'.repeat(32),context={scopeKey:manager.view().scopeKey,revision:manager.view().revision,session32:hash,graphDigest32:hash,capsuleDigest32:hash,checkpointDigest32:hash,checkpointRevision:'1',unsignedLockTxid:hash};
  for(const request of [{action:'sign'},{action:'fund-lock',approved:true},{action:'observe-wow',transaction32:'x'}])assert.throws(()=>manager.requestSettlement(request,context));
  for(const request of [{action:'register-wow-watch'},{action:'fund-lock'},{action:'retry-funding-intent'},{action:'prepare-wow-sweep'},{action:'observe-wow',transaction32:hash},{action:'publish-msg4',retry:false},{action:'release-msg5',retry:false},{action:'publish-recovery',kind:'refund',retry:false}])
    await assert.rejects(manager.requestSettlement(request,context),{cause:'record'});
  assert.equal(outbound,0);assert.equal(manager.view().settlement.state,'unavailable');await manager.close();
  assert.throws(()=>manager.requestSettlement({action:'fund-lock'},context));
});

test('the same LTC provider cannot revive a manager after registry replacements',async()=>{
 const actual=await wallet(),manager=new module.NativeSwapSession(actual),provider=module.chainProviders.utxo('ltc');
 module.chainProviders.setUtxo('ltc',module.createChainProviders(module.api).utxo('ltc'));module.chainProviders.setUtxo('ltc',provider);
 assert.equal(manager.view().closed,true);await manager.close();assert.equal(outbound,0);
});

test('actual queued manager scheduling rejects a revision changed by a reentrant presentation',async()=>{
 const actual=await wallet(),manager=new module.NativeSwapSession(actual),hash='11'.repeat(32);
 const context=()=>({scopeKey:manager.view().scopeKey,revision:manager.view().revision,session32:hash,graphDigest32:hash,capsuleDigest32:hash,checkpointDigest32:hash,checkpointRevision:'1',unsignedLockTxid:hash});
 await manager.fixtureRevisionContext(context());
 let changed=false;const detach=manager.subscribe((view:any)=>{if(view.busy&&!changed){changed=true;manager.fixtureEmitRevision();}});
 await assert.rejects(manager.fixtureRevisionContext(context()));detach();assert.equal(changed,true);assert.equal(outbound,0);await manager.close();
});
test('an explicit unknown refusal remains unknown after actual manager rejection handling',async()=>{
 const actual=await wallet(),manager=new module.NativeSwapSession(actual);
 await assert.rejects(manager.fixtureUnknownRefusal(),{cause:'outcome-unknown'});
 assert.equal(manager.view().notice,'outcome-unknown');assert.equal(outbound,0);await manager.close();
});

/** Only actual readonly forwarder/run bodies; no module wallet initialization or native actor. */
async function publicCaseSessionModel(exporter:(maker:object)=>Promise<unknown>){
 const ts=(await import('typescript')).default,source=ts.createSourceFile('session.ts',await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const owner=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeSwapSession');assert(owner&&ts.isClassDeclaration(owner));
 const methods=['publicStockCase','#run','#emit','subscribe'].map(name=>{const method=owner.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(source)===name);assert(method);return method.getText(source);});
 const code=ts.transpileModule(`class ActualPublicSession{#autopilot;#syncAutopilot(){}#maker;#revision=0;#busy=false;#notice=null;#backupPreparationFailure;#jobs=new Set();#closed=false;#closing=false;#listeners=new Set();#finishQueued;
 constructor(maker){this.#maker=maker;}#check(){if(this.#closed)throw false;}#owner(){this.#check();if(!this.#maker)throw undefined;return this.#maker;}#snapshot(){return{closed:this.#closed,busy:this.#busy,revision:this.#revision};}#recordFailure(){}
 changeMaker(maker){this.#maker=maker;this.#revision++;}changeRevision(){this.#revision++;}pending(){return this.#jobs.size;}close(){this.#closed=true;this.#closing=true;}
 queueSameMakerWork(){return this.#run(async()=>{this.#maker.phase='changed';await new Promise(resolve=>{this.#finishQueued=resolve;});});}finishQueuedWork(){this.#finishQueued?.();}
 ${methods.join('\n')}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 return new Function('exportFirstNativeLeaderPublicCase','NativeSwapSessionRefusal','refuse',code+';return ActualPublicSession;')(exporter,Error,()=>{throw new Error('Inert changed owner');});
}
test('actual public-case session forwarder uses its exact maker, joins the read and rejects stale owner or revision',async()=>{
 const maker={},publicValue=Object.freeze({financialAuthority:false});let finish!:(value:unknown)=>void,observed:object|undefined;
 const Session=await publicCaseSessionModel(async value=>{observed=value;return new Promise(r=>{finish=r;});});
 const session=new Session(maker),pending=session.publicStockCase();await new Promise(r=>setTimeout(r,0));assert.equal(observed,maker);assert(session.pending()>0);finish(publicValue);assert.equal(await pending,publicValue);await new Promise(r=>setTimeout(r,0));assert.equal(session.pending(),0);
 const stale=new Session(maker),task=stale.publicStockCase();const rejected=assert.rejects(task);await new Promise(r=>setTimeout(r,0));stale.changeMaker({});finish(publicValue);await rejected;
 const revision=new Session(maker),read=revision.publicStockCase();const refused=assert.rejects(read);await new Promise(r=>setTimeout(r,0));revision.changeRevision();finish(publicValue);await refused;
});
test('actual public-case session read preserves a falsy source failure and returns no value after closure',async()=>{
 const Session=await publicCaseSessionModel(async()=>{throw undefined;}),session=new Session({});let caught=false;
 try{await session.publicStockCase();}catch(error){caught=true;assert.equal(error,undefined);}assert(caught);await new Promise(r=>setTimeout(r,0));assert.equal(session.pending(),0);
 const closed=new Session({});closed.close();await assert.rejects(closed.publicStockCase(),error=>error===false);
});

test('actual public-case session final idle listener cannot expose the old case after queuing same-maker work',async()=>{
 const maker={phase:'awaiting-connect'},value=Object.freeze({financialAuthority:false}),Session=await publicCaseSessionModel(async()=>value),session=new Session(maker);
 let queued:Promise<void>|undefined,once=false;
 const detach=session.subscribe((view:{busy:boolean})=>{if(!view.busy&&!once){once=true;queued=session.queueSameMakerWork();void queued!.catch(()=>{});}});
 const read=session.publicStockCase();await assert.rejects(read);assert.equal(once,true);assert.equal(maker.phase,'changed');assert(session.pending()>0);
 detach();session.finishQueuedWork();await queued;await new Promise(r=>setTimeout(r,0));assert.equal(session.pending(),0);
});

/** Actual App callback body, with presentation aliases and inert manager ownership only. */
async function appFirstMakerEntry(surface:'browser'|'desktop'){
 const ts=(await import('typescript')).default,source=ts.createSourceFile('app.tsx',await readFile(new URL('../index.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let callback:import('typescript').Expression|undefined;
 const visit=(node:import('typescript').Node)=>{if(ts.isPropertyAssignment(node)&&node.name.getText(source)==='onInitializeFirst')callback=node.initializer;ts.forEachChild(node,visit);};visit(source);assert(callback);
 const code=ts.transpileModule('const callback='+callback.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 let wallet={seed:new Uint8Array(64)},owner={},current=true,epoch=1,style='namespaced',held:Promise<void>|undefined;const calls:string[]=[];
 const manager={async initializeFirstMaker(){assert.equal(arguments.length,0);calls.push('browser');},async initializeFirstDesktopMaker(){assert.equal(arguments.length,0);calls.push('desktop');}};
 const values={FIRST_ORIGINAL_LEADER_SURFACE:surface,nativeCurrentWallet:()=>wallet,nativeOwnerNow:()=>owner,backendScope:()=>({current:()=>current}),api:{getBackendGeneration:()=>epoch,getWalletApiStyle:()=>style},ACTION_POPUP:false,ensureNativeManager:async()=>{if(held)await held;return manager;},sameNativeContextOwner:(a:object,b:object)=>a===b};
 const run=new Function(...Object.keys(values),code+';return callback;')(...Object.values(values));
 return{run,calls,hold(p:Promise<void>){held=p;},change(kind:string){switch(kind){case 'wallet':wallet={seed:new Uint8Array(64)};break;case 'owner':owner={};break;case 'backend':current=false;break;case 'epoch':epoch++;break;case 'style':style='flat';break;}}};
}
test('actual App first-case callback selects only the fixed build initializer and passes no terms or custody',async()=>{
 for(const surface of ['browser','desktop'] as const){const f=await appFirstMakerEntry(surface);await f.run();assert.deepEqual(f.calls,[surface]);}
});
test('actual App first-case callback rejects wallet and backend drift across manager acquisition',async()=>{
 for(const kind of ['wallet','owner','backend','epoch','style']){const f=await appFirstMakerEntry('desktop');let release!:()=>void;f.hold(new Promise<void>(yes=>{release=yes;}));
  const pending=f.run(),refused=assert.rejects(pending);f.change(kind);release();await refused;assert.deepEqual(f.calls,[]);
 }
});

test('ordinary public stock facts stay unavailable on a genuine default-closed Session',async()=>{
 const actual=await wallet(),manager=new module.NativeSwapSession(actual),before=outbound;
 await assert.rejects(manager.publicOrdinaryStockCase());assert.equal(outbound,before);assert.equal(manager.view().closed,false);await manager.close();
});


test('shipping closed qualification cannot register a synthetic manager or open received WOW',async()=>{
 const actual=await wallet();await assert.rejects(module.createSyntheticHistoricalSettlementSession(actual));
 const manager=new module.NativeSwapSession(actual);
 try{await manager.loadRecoveries();await assert.rejects(manager.checkReceivedWow('11'.repeat(32),['wss://relay.example.invalid/']),{cause:'unavailable'});assert.equal(manager.view().fundedRecovery,null);assert.equal(manager.view().settlement.state,'unavailable');}
 finally{await manager.close();}
});


/** Routing model executes the actual check/method bodies; store/native proof remains the real browser fixture's job. */
async function syntheticManagerRoutingModel(selectedPair=LEGACY_NATIVE_CHAIN_PAIR){
 const ts=(await import('typescript')).default,source=await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('manager.ts',source,ts.ScriptTarget.Latest,true),owner=tree.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeSwapSession');assert.ok(owner);
 const methods=['#check','checkReceivedWow','openRecovery'].map(name=>{const method=owner.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(tree)===name);assert.ok(method);return method.getText(tree);});
 const code=ts.transpileModule(`class RouteOwner{
 pair=selectedPair;
 #wallet=wallet;#walletSignal=signal;#walletGeneration=1;#provider=provider;#providerEpoch=1;#providerBinding=binding;#backend={url:'http://127.0.0.1:9000/api/v1',current:()=>true};#backendGeneration=1;#style='namespaced';
 #controller=new AbortController();#lastWall=Date.now();#lastMono=0;#monoUntil=Infinity;#walletExpiry=undefined;#closing=undefined;#revision=0;
 #maker=undefined;#taker=undefined;#followerRecovery=undefined;#settlement=undefined;#settlementView;#relays;#fundedRecovery=undefined;#fundedRecoveryView=null;
 #recoveries={state:'ready',summaries:[{id:'1'.repeat(64),phase:'Ready',backendIdentity32:'backend'}]};
 #revoked=()=>{this.#closing=Promise.resolve();};#hasReverse(){return false;}#emit(){return ++this.#revision;}#run(work){return work();}async #retire(handle){await handle.close();}
 #readBackupFile(){}
 view(){return this.#fundedRecoveryView;}
 ${methods.join('\n')}
 }`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const scopes=new WeakMap(),signal=new AbortController().signal,wallet={seed:new Uint8Array(64)},provider={asset:selectedPair.utxo},api={getBackendGeneration:()=>1,getWalletApiStyle:()=> 'namespaced'},binding={asset:selectedPair.utxo,client:api};
 const calls:string[]=[];let available=false,current=true,retired=0,revokeOnOpen=false;
 const handle=()=>({async close(){retired++;}});
 const env={LEGACY_NATIVE_CHAIN_PAIR,selectedPair,wallet,signal,provider,binding,api,syntheticHistoricalSessions:scopes,walletKeystore:{assertUnlockedWallet(){},captureSessionGeneration:()=>1,captureSessionSignal:()=>signal},chainProviders:{utxo:()=>provider},utxoProviderGeneration:()=>1,smirkBackendBinding:()=>binding,
 readNativeSwapSourcePolicy:()=>({historicalRecovery:'unavailable'}),readNativeSwapRecoverySourcePolicy:()=>({historicalRecovery:available?'available':'unavailable'}),settlementBackendIdentity:()=> 'backend',nativeMakerRelaySelection:(value:readonly string[])=>value,
 nativeSwapSettlementView:()=>({}),openNativeSettlement:async()=>{calls.push('ready');return {...handle(),metadata:()=>({})};},openNativeFundedSettlement:async()=>{calls.push('ordinary');return handle();},openSyntheticFundedSettlementQualification:async()=>{calls.push('synthetic');if(revokeOnOpen)current=false;return handle();},observeOwnedHistoricalRecipient:async()=>({state:'waiting'}),NativeSwapSessionRefusal:class extends Error{constructor(readonly cause:string){super(cause);}},refuse:(cause:string)=>{throw Error(cause);}};
 const names=Object.keys(env),Session=new Function(...names,code+';return RouteOwner;')(...Object.values(env));
 return{Session,calls,register(instance:object){scopes.set(instance,{id:'1'.repeat(64),check(){if(!current)throw Error('source revoked');}});},ordinaryAvailable(){available=true;},revoke(){current=false;},revokeOnOpen(){revokeOnOpen=true;},retired:()=>retired};
}
test('exact registered manager uses only synthetic opener; ordinary manager retains ordinary routing',async()=>{
 const m=await syntheticManagerRoutingModel(),synthetic=new m.Session();m.register(synthetic);
 await synthetic.checkReceivedWow('1'.repeat(64),['ws://127.0.0.1:9000/relay']);assert.deepEqual(m.calls,['synthetic']);assert.equal(synthetic.view().result.state,'waiting');
 const ordinary=new m.Session();await assert.rejects(ordinary.checkReceivedWow('1'.repeat(64),[]));assert.deepEqual(m.calls,['synthetic']);
 m.ordinaryAvailable();await ordinary.checkReceivedWow('1'.repeat(64),[]);assert.deepEqual(m.calls,['synthetic','ordinary']);
});
test('wrong case or revoked manager scope opens no handle and cannot borrow another registration',async()=>{
 for(const kind of ['wrong-case','revoked','unregistered']){
  const m=await syntheticManagerRoutingModel(),owned=new m.Session();m.register(owned);const target=kind==='unregistered'?new m.Session():owned;
  if(kind==='revoked')m.revoke();await assert.rejects(async()=>target.checkReceivedWow(kind==='wrong-case'?'2'.repeat(64):'1'.repeat(64),[]));assert.deepEqual(m.calls,[]);
 }
});
test('source revocation during manager open retires the actual acquired handle without a verified view',async()=>{
 const m=await syntheticManagerRoutingModel(),session=new m.Session();m.register(session);m.revokeOnOpen();
 await assert.rejects(session.checkReceivedWow('1'.repeat(64),[]));assert.equal(m.retired(),1);assert.notEqual(session.view()?.result.state,'verified');
});

test('selected-pair manager binds immutable assets, provider epochs and offer direction without opening roles',async()=>{
 for(const [u,p] of [['btc','xmr'],['btc','wow'],['ltc','xmr'],['ltc','wow']]){
  const actual=await wallet(),pair=module.nativePairFromAssets(u,p),input={...pair},manager=new module.NativeSwapSession(actual,input);
  assert.equal(manager.pair,pair);assert.equal(Reflect.set(manager,'pair',module.nativePairFromAssets('ltc','wow')),false);assert.ok(Object.isFrozen(manager.pair));input.utxo=u==='btc'?'ltc':'btc';assert.equal(manager.pair.utxo,u);
  const proposal={coin_from:pair.utxoCoinId,coin_to:pair.privacyCoinId};
  assert.equal(manager.fixturePairMatches(proposal,true),true);assert.equal(manager.fixturePairMatches(proposal,false),false);
  assert.equal(manager.fixturePairMatches({coin_from:'2',coin_to:'2'},true),false);
  assert.equal(manager.fixtureDirection(proposal,true),`${u[0].toUpperCase()+u.slice(1)}For${p[0].toUpperCase()+p.slice(1)}`);
  const opposite=module.nativePairFromAssets(u==='btc'?'ltc':'btc',p);assert.equal(manager.fixturePairMatches({coin_from:opposite.utxoCoinId,coin_to:opposite.privacyCoinId},true),false);
  assert.equal(manager.view().availability.state,'unavailable');assert.equal(manager.view().takerAvailability,'unavailable');
  const provider=module.chainProviders.utxo(u);module.chainProviders.setUtxo(u,Object.create(provider));module.chainProviders.setUtxo(u,provider);
  assert.equal(manager.view().closed,true);await manager.close();
 }
 const actual=await wallet(),pair=module.nativePairFromAssets('btc','xmr');assert.throws(()=>new module.NativeSwapSession(actual,{...pair,utxoCoinId:'3'}));
});

test('selected manager rejects another asset provider even when it has the same genuine backend client',async()=>{
 const actual=await wallet(),provider=module.chainProviders.utxo('btc');
 module.chainProviders.setUtxo('btc',module.chainProviders.utxo('ltc'));
 try{assert.throws(()=>new module.NativeSwapSession(actual,module.nativePairFromAssets('btc','xmr')));}
 finally{module.chainProviders.setUtxo('btc',provider);}
});

test('closed BTC/XMR draft preserves ordinary Saved ready and funded recovery routing',async()=>{
 const m=await syntheticManagerRoutingModel(module.nativePairFromAssets('btc','xmr'));m.ordinaryAvailable();
 await new m.Session().openRecovery('1'.repeat(64),[]);
 await new m.Session().checkReceivedWow('1'.repeat(64),[]);
 assert.deepEqual(m.calls,['ready','ordinary']);
});
