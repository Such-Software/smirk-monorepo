/** Actual wallet singleton and manager in one normal-build module; no injected actor or enabled ledger. */
import './_chrome-stub';
import assert from 'node:assert/strict';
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
    `export { NativeSwapSession, NativeSwapSessionRefusal } from ${JSON.stringify(join(popup, 'native-swap-session.ts'))};`,
    `export { walletKeystore, storage } from ${JSON.stringify(join(popup, 'singletons.ts'))};`,
    `export { generateMnemonicPhrase, api, chainProviders, createChainProviders, writeBackendConfig } from ${JSON.stringify(core)};`,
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
  await assert.rejects(manager.initializeReverseMaker({},['wss://selected.example.invalid/'],{scopeKey:first.scopeKey,revision:first.revision}),{cause:'unavailable'});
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
 const code=ts.transpileModule(`class ActualPublicSession{#maker;#revision=0;#busy=false;#notice=null;#jobs=new Set();#closed=false;#closing=false;#listeners=new Set();#finishQueued;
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
