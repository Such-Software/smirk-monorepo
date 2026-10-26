import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, writeFile, rm, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { admitFirstNativeLeader, prepareFirstNativeLeader, nativeFirstLeaderFailure } from './basicswap-native-first-leader.mjs';
const require=createRequire(import.meta.url),ts=require('typescript');
const ROOT=resolve(fileURLToPath(new URL('../../../',import.meta.url)));
const runnerText=await readFile(new URL('./basicswap-native-first-leader.mjs',import.meta.url),'utf8');
const runner=ts.createSourceFile('runner.mjs',runnerText,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
function actual(names,bindings={}) {
 const found=new Map();for(const node of runner.statements){if((ts.isFunctionDeclaration(node)||ts.isClassDeclaration(node))&&names.includes(node.name?.text))found.set(node.name.text,node.getText(runner).replace(/^export\s+/,''));if(ts.isVariableStatement(node))for(const declaration of node.declarationList.declarations)if(ts.isIdentifier(declaration.name)&&names.includes(declaration.name.text))found.set(declaration.name.text,'const '+declaration.getText(runner)+';');}
 assert.ok(names.every(name=>found.has(name)));
 const source=names.map(name=>found.get(name)).join('\n');
 return new Function(...Object.keys(bindings),source+'\nreturn {'+names.join(',')+'};')(...Object.values(bindings));
}
const args=['--admission','/unavailable/admission.json','--admission-sha256','a'.repeat(64),'--profile','/unavailable/profile','--out','/unavailable/output'];
test('fixed options refuse missing, extra, relative and execution override values',()=>{
 for(const value of [[],args.slice(0,-2),[...args,'--activate','yes'],args.map((value,index)=>index===5?'relative':value)])assert.throws(()=>admitFirstNativeLeader(value,{}));
 for(const name of ['NODE_OPTIONS','VITE_BACKEND','CHROME_PATH','SMIRK_NATIVE_SWAP_ADMISSION'])assert.throws(()=>admitFirstNativeLeader(args,{[name]:'unavailable'}));
 assert.ok(admitFirstNativeLeader(args,{}));
});
test('actual shipping null refuses before touching nonexistent profile or allocating output',async()=>{
 const value=admitFirstNativeLeader(args,{});await assert.rejects(prepareFirstNativeLeader(value),error=>nativeFirstLeaderFailure(error).cause==='policy-closed');
});
test('diagnostics withhold forged properties, accessors and arbitrary thrown values',()=>{
 let reads=0;const forged=Object.create(null,{cause:{get(){reads++;throw Error('PRIVATE_CANARY');}},message:{get(){reads++;throw Error('PRIVATE_CANARY');}}});
 assert.deepEqual(nativeFirstLeaderFailure(forged),{cause:'unknown',entryCause:null});assert.equal(reads,0);
 for(const value of [false,undefined,null,'PRIVATE_CANARY'])assert.deepEqual(nativeFirstLeaderFailure(value),{cause:'unknown',entryCause:null});
});
test('actual terminal registration precedes work and retains a falsy rejection',async()=>{
 const state={pending:new Set()};const {own}=actual(['own']);let seen;
 const work=own(state,()=>{seen=state.pending.size;throw undefined;});assert.equal(seen,1);let caught=false;try{await work;}catch(error){caught=true;assert.equal(error,undefined);}assert.ok(caught);await Promise.resolve();assert.equal(state.pending.size,0);
});
test('actual active task refuses after revocation and never invokes a later input',async()=>{
 const need=(value)=>{if(!value)throw Error('closed');};const {own,active}=actual(['own','active'],{need});const state={pending:new Set(),closed:false,failed:false};let release,called=0;
 const task=active(state,()=>new Promise(resolve=>{release=resolve;}));state.closed=true;release('public');await assert.rejects(task);assert.throws(()=>active(state,()=>called++));assert.equal(called,0);await Promise.resolve();assert.equal(state.pending.size,0);
});
test('private password reader detaches its actual stream observers on terminal and rejects late excess',async()=>{
 const input=new PassThrough();input.isTTY=false;const failures=new WeakMap();const api=actual(['Refusal','privatePassword'],{failures,need:(value,cause)=>{if(!value)throw Error(cause);},process:{stdin:input},Buffer,setTimeout,clearTimeout});
 const task=api.privatePassword({closed:false,failed:false,controller:new AbortController()});input.end(Buffer.from('public-inert-password'));assert.equal(await task,'public-inert-password');assert.equal(input.listenerCount('data'),0);assert.equal(input.listenerCount('end'),0);assert.equal(input.listenerCount('error'),0);
 const huge=new PassThrough();huge.isTTY=false;const second=actual(['Refusal','privatePassword'],{failures,need:(value,cause)=>{if(!value)throw Error(cause);},process:{stdin:huge},Buffer,setTimeout,clearTimeout});
 const refused=second.privatePassword({closed:false,failed:false,controller:new AbortController()});huge.write(Buffer.alloc(1025));await assert.rejects(refused);assert.equal(huge.listenerCount('data'),0);assert.equal(huge.listenerCount('end'),0);huge.destroy();
});
test('page route policy is exact for packaged paths and excludes financial writes',()=>{
 const {pageRouteAllowed}=actual(['pageRouteAllowed'],{URL});const saved={inventory:{bytes:new Map([['popup.html',Buffer.alloc(0)],['chunks/a.js',Buffer.alloc(0)]])},policy:{backend:{url:'https://backend.invalid/api/v1'}}};const origin='chrome-extension://'+'a'.repeat(32);
 assert.ok(pageRouteAllowed(origin+'/chunks/a.js','GET',saved,origin));assert.equal(pageRouteAllowed(origin+'/chunks/%61.js','GET',saved,origin),false);assert.equal(pageRouteAllowed(origin+'/chunks/missing.js','GET',saved,origin),false);assert.equal(pageRouteAllowed(origin+'/chunks/a.js?x=1','GET',saved,origin),false);
 for(const path of ['/auth/nostr','/auth/refresh','/wallet/utxo/balance_multi','/wallet/utxo/utxos_multi','/wallet/utxo/history','/wallet/utxo/history_multi','/wallet/lws/history'])assert.ok(pageRouteAllowed('https://backend.invalid/api/v1'+path,'POST',saved,origin));assert.equal(pageRouteAllowed('https://backend.invalid/api/v1/wallet/utxo/broadcast','POST',saved,origin),false);assert.equal(pageRouteAllowed('https://foreign.invalid/api/v1/auth/nostr','POST',saved,origin),false);
});
function fixtureModel({closed=false,mismatch=false,creator,exporter,lock,close}={}) {
 const source=ts.createSourceFile('fixture.ts',require('node:fs').readFileSync(join(ROOT,'packages/e2e/fixtures/native-first-leader.ts'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const withoutImports=source.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(source)).join('\n');
 const js=ts.transpileModule(withoutImports,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 class FirstNativeLeaderRefusal extends Error {constructor(cause){super('inert');this.cause=cause;}}class ProtocolOwnerRefusal extends Error{}class NativeMakerCoordinatorRefusal extends Error{}class ChromeLocalStorage{}
 const storage=new ChromeLocalStorage(),policy={extensionId:'a'.repeat(32),walletFingerprint:'b'.repeat(64),backend:{url:'https://backend.invalid/api/v1',dialect:'namespaced'}};
 const wallet={fingerprint:mismatch?'c'.repeat(64):policy.walletFingerprint};let created=0,locks=0,closes=0,prepared=0,published=0,exported=0,ownerPhase='local',blocked=false;
 const elements=[];const element=tag=>({tag,dataset:{},children:[],isConnected:false,addEventListener(name,handler){this.handler=handler;},replaceChildren(){for(const child of this.children)child.isConnected=false;this.children=[];},append(child){child.isConnected=true;this.children.push(child);elements.push(child);},remove(){this.isConnected=false;}});
 const document={visibilityState:'visible',hasFocus:()=>true,createElement:element,body:element('body')};document.body.isConnected=true;
 const actualMaker={view:()=>({phase:ownerPhase,busy:false}),async prepareOffer(){prepared++;ownerPhase='offer-prepared';},async publish(stage){assert.equal(stage,'offer');published++;ownerPhase='awaiting-connect';},async close(){closes++;if(close)await close();}};
 const exports={};new Function('exports','currentFirstNativeLeaderAdmission','FirstNativeLeaderRefusal','ProtocolOwnerRefusal','NativeMakerCoordinatorRefusal','ChromeLocalStorage','storage','walletKeystore','api','createFirstNativeLeaderMaker','exportFirstNativeLeaderPublicCase','AbortController','document','location','chrome',js)(exports,()=>{if(closed||blocked)throw new FirstNativeLeaderRefusal('closed');return policy;},FirstNativeLeaderRefusal,ProtocolOwnerRefusal,NativeMakerCoordinatorRefusal,ChromeLocalStorage,storage,{getUnlocked:()=>wallet,assertUnlockedWallet:value=>assert.equal(value,wallet),async lock(){locks++;if(lock)await lock();}},{getBaseUrl:()=>policy.backend.url,getWalletApiStyle:()=>policy.backend.dialect},async signal=>{created++;assert.ok(signal instanceof AbortSignal);if(creator)await creator(signal);return actualMaker;},async maker=>{assert.equal(maker,actualMaker);exported++;return exporter?exporter():{financialAuthority:false,stockReceiptVerified:false};},AbortController,document,{protocol:'chrome-extension:',hostname:policy.extensionId,pathname:'/popup.html'},{runtime:{id:policy.extensionId,getManifest:()=>({manifest_version:3})}});
 return {api:exports,document,elements,counts:()=>({created,locks,closes,prepared,published,exported}),block:()=>{blocked=true;},button:()=>elements.at(-1),click(trusted=true){const button=elements.at(-1);button.handler({isTrusted:trusted});}};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('actual fixture default and wallet mismatch refuse before creator or controls',()=>{
 for(const value of [{closed:true},{mismatch:true}]){const f=fixtureModel(value);assert.throws(()=>f.api.prepareNativeFirstLeaderEntry());assert.equal(f.api.nativeFirstLeaderView().phase,'failed');assert.equal(f.counts().created,0);assert.equal(f.elements.length,0);}
});
test('actual fixture early action failure is terminal and retained before creator',async()=>{
 const f=fixtureModel();f.api.prepareNativeFirstLeaderEntry();f.block();f.click();await flush();assert.equal(f.api.nativeFirstLeaderView().phase,'failed');assert.equal(f.api.nativeFirstLeaderView().cause,'closed');assert.equal(f.counts().created,0);await assert.rejects(f.api.closeNativeFirstLeaderEntry());
});
test('actual fixture requires trusted foreground control and cannot adopt a supplied maker',async()=>{
 const f=fixtureModel();f.api.prepareNativeFirstLeaderEntry();f.click(false);await flush();assert.equal(f.api.nativeFirstLeaderView().phase,'failed');assert.equal(f.counts().created,0);await assert.rejects(f.api.exportNativeFirstLeaderCase({}));
});
test('actual fixture keeps the same created maker through offer publication and public export',async()=>{
 const f=fixtureModel();f.api.prepareNativeFirstLeaderEntry();for(let step=0;step<3;step++){f.click();await flush();}assert.equal(f.api.nativeFirstLeaderView().phase,'published');
 assert.deepEqual(await f.api.exportNativeFirstLeaderCase(),{financialAuthority:false,stockReceiptVerified:false});assert.deepEqual(f.counts(),{created:1,locks:0,closes:0,prepared:1,published:1,exported:1});await f.api.closeNativeFirstLeaderEntry();assert.equal(f.counts().closes,1);assert.equal(f.counts().locks,1);await assert.rejects(f.api.exportNativeFirstLeaderCase());
});
test('actual fixture aborts a held creator, joins its late result and closes once before terminal',async()=>{
 let release,signal;const f=fixtureModel({creator:async actual=>{signal=actual;await new Promise(resolve=>{release=resolve;});}});f.api.prepareNativeFirstLeaderEntry();f.click();await flush();let terminal=false;const first=f.api.closeNativeFirstLeaderEntry();assert.equal(first,f.api.closeNativeFirstLeaderEntry());void first.then(()=>terminal=true,()=>terminal=true);await flush();assert.ok(signal.aborted);assert.equal(terminal,false);release();await assert.rejects(first);assert.equal(f.counts().closes,1);assert.equal(f.counts().locks,1);assert.equal(f.button().isConnected,false);
});
test('actual fixture preserves a falsy first operation error ahead of cleanup failure',async()=>{
 const f=fixtureModel({creator:async()=>{throw undefined;},lock:async()=>{throw Error('PRIVATE_CANARY');}});f.api.prepareNativeFirstLeaderEntry();f.click();await flush();assert.equal(f.api.nativeFirstLeaderView().cause,'unknown');let caught=false;try{await f.api.closeNativeFirstLeaderEntry();}catch(error){caught=true;assert.equal(error.errors[0],undefined);assert.equal(error.errors.length,2);}assert.ok(caught);assert.equal(f.counts().created,1);assert.equal(f.counts().locks,1);
});
test('actual same-graph plugin rejects split singleton and accepts shared popup/fixture identity',()=>{
 const need=(value)=>assert.ok(value);const {fixtureGraphPlugin}=actual(['fixtureGraphPlugin'],{need,ROOT,FIXTURE:join(ROOT,'packages/e2e/fixtures/native-first-leader.ts'),join});let observed;
 const plugin=fixtureGraphPlugin(value=>{observed=value;});const augmentation=plugin.config({build:{rollupOptions:{input:{popup:'popup.html',background:'background.ts'}}}});assert.equal(augmentation.build.rollupOptions.input['native-first-leader'],join(ROOT,'packages/e2e/fixtures/native-first-leader.ts'));
 const popup={type:'chunk',fileName:'popup.js',facadeModuleId:join(ROOT,'packages/extension/popup.html'),modules:{},imports:['shared.js'],dynamicImports:[]};const fixture={type:'chunk',fileName:'native-first-leader.js',facadeModuleId:join(ROOT,'packages/e2e/fixtures/native-first-leader.ts'),modules:{},imports:['shared.js'],dynamicImports:[]};
 const shared={type:'chunk',fileName:'shared.js',modules:{[join(ROOT,'packages/extension/src/popup/singletons.ts')]:{},[join(ROOT,'packages/extension/src/popup/protocol-owner.tsx')]:{},[join(ROOT,'packages/core/dist/keystore.js')]:{}},imports:[],dynamicImports:[]};
 plugin.generateBundle.handler({}, {'popup.js':popup,'native-first-leader.js':fixture,'shared.js':shared});assert.ok(observed.onePopupSingleton&&observed.oneCoreKeystore);fixture.imports=[];assert.throws(()=>plugin.generateBundle.handler({}, {'popup.js':popup,'native-first-leader.js':fixture,'shared.js':shared}));
});
test('actual normal Vite graph includes one shared popup singleton and Core identity without executing it',async()=>{
 const {build}=await import('vite');let graph;const {fixtureGraphPlugin}=actual(['fixtureGraphPlugin'],{need:(value,cause)=>assert.ok(value,cause),ROOT,FIXTURE:join(ROOT,'packages/e2e/fixtures/native-first-leader.ts'),join});
 const previous=process.cwd();try{process.chdir(join(ROOT,'packages/extension'));const result=await build({root:join(ROOT,'packages/extension'),configFile:join(ROOT,'packages/extension/vite.config.ts'),logLevel:'silent',plugins:[fixtureGraphPlugin(value=>{graph=value;})],build:{write:false,emptyOutDir:false}});assert.ok(graph.onePopupSingleton&&graph.oneCoreKeystore);const outputs=Array.isArray(result)?result.flatMap(value=>value.output):result.output;assert.ok(outputs.some(value=>value.type==='chunk'&&value.fileName===graph.fixture));assert.ok(outputs.some(value=>value.type==='asset'&&value.fileName==='popup.html'));}finally{process.chdir(previous);}
});
function closeModel({caught=false,primary,probe,child=true,force=false}={}) {
 const failures=new WeakMap(),signals=[];let finish,detached=0;const identity={public:'inert-profile'};
 const state={pending:new Set(),saved:{profile:identity,value:{profile:'/inert/profile'}},caught:false,signals:[],directTerminal:!child,exitCode:child?undefined:0,exitSignal:child?undefined:null,detachInterrupts(){detached++;}};
 if(child){state.child={pid:12345};state.childClosed=new Promise(resolve=>{finish=()=>{state.directTerminal=true;state.exitCode=0;state.exitSignal=null;resolve();};});}
 const group={observe(){if(probe)return probe(state);return {known:true,present:!state.directTerminal,maySignal:!state.directTerminal};}};state.group=group;
 const api=actual(['Refusal','closeCase','bounded','own','firstFailure','caseFailure'],{failures,nativeFirstLeaderFailure:()=>({cause:'unknown',entryCause:null}),profileIdentity:async()=>identity,sameOwnedChromiumProfile:(a,b)=>a===b,verifyPrepared:async()=>{},fixture:()=>{},process:{kill(_pid,signal){signals.push(signal);state.directTerminal=true;state.exitCode=null;state.exitSignal=signal;finish?.();state.exitCode=null;state.exitSignal=signal;}},delay:milliseconds=>force?Promise.resolve():new Promise(resolve=>setTimeout(resolve,milliseconds)),clearTimeout,setTimeout});
 if(caught)api.firstFailure(state,primary);
 return {state,api,failures,finish,signals,detached:()=>detached};
}
test('actual close waits direct child close before group observation and retains the profile',async()=>{
 let probes=0;const f=closeModel({probe:state=>{probes++;if(!state.directTerminal)throw Object.assign(Error('inert'),{code:'EPERM'});return {known:true,present:false,maySignal:false};}});
 const task=f.api.closeCase(f.state);await flush();assert.equal(probes,0);f.finish();const receipt=await task;assert.ok(receipt.normalExit&&receipt.profileRetained&&receipt.terminal);assert.deepEqual(receipt.signals,[]);assert.ok(probes>0);assert.equal(f.detached(),1);
});
test('actual close keeps post-reap unknown observation and forced shutdown refusing',async()=>{
 const f=closeModel({probe:()=>{throw Object.assign(Error('inert'),{code:'EPERM'});}});f.finish();await assert.rejects(f.api.closeCase(f.state));assert.equal(f.state.receipt.profileRetained,true);assert.equal(f.state.receipt.terminal,false);
 const forced=closeModel({force:true});await assert.rejects(forced.api.closeCase(forced.state));assert.deepEqual(forced.signals,['SIGTERM']);assert.equal(forced.state.receipt.normalExit,false);assert.equal(forced.state.receipt.profileRetained,true);
});
test('actual close joins a held task and cannot erase an earlier falsy failure',async()=>{
 const f=closeModel({child:false,caught:true,primary:undefined});let release;const task=f.api.own(f.state,()=>new Promise(resolve=>{release=resolve;}));let terminal=false;const closing=f.api.closeCase(f.state);void closing.then(()=>terminal=true,()=>terminal=true);await flush();assert.equal(terminal,false);release();await task;
 let error;try{await closing;}catch(value){error=value;}assert.ok(error);const saved=f.failures.get(error);assert.equal(saved.primaryCaught,true);assert.equal(saved.primary,undefined);assert.equal(f.state.receipt.profileRetained,true);assert.equal(f.api.closeCase(f.state),closing);
});
test('actual inventory copy preserves every byte and refuses occupied output without removal',async()=>{
 const fs=await import('node:fs/promises'),{constants}=await import('node:fs'),{createHash}=await import('node:crypto');const parent=await fs.realpath(await mkdtemp(join(tmpdir(),'smirk-first-entry-inventory-')));
 try{await fs.chmod(parent,0o700);const source=join(parent,'source'),out=join(parent,'output');await mkdir(source,{mode:0o700});await mkdir(join(source,'nested'),{mode:0o700});await writeFile(join(source,'popup.html'),'public inert fixture',{mode:0o600});await writeFile(join(source,'nested/module.js'),'export const value=1;',{mode:0o600});
  const values={constants,lstat:fs.lstat,readFile:fs.readFile,readdir:fs.readdir,mkdir:fs.mkdir,open:fs.open,dirname:require('node:path').dirname,join,relative:require('node:path').relative,process,Buffer,failures:new WeakMap(),need:(value,cause)=>assert.ok(value,cause),digest:bytes=>createHash('sha256').update(bytes).digest('hex')};const api=actual(['Refusal','safeAncestors','readBounded','absent','inventory','copyInventory'],values);
  const before=await api.inventory(source),copied=await api.copyInventory(source,out,before);assert.equal(copied.digest32,before.digest32);for(const row of before.files)assert.deepEqual(await readFile(join(out,row.path)),await readFile(join(source,row.path)));
  const identity=await lstat(out);await assert.rejects(api.copyInventory(source,out,before));assert.equal((await lstat(out)).ino,identity.ino);assert.deepEqual(await readFile(join(out,'popup.html')),Buffer.from('public inert fixture'));
 }finally{await rm(parent,{recursive:true,force:true});}
});
test('closed public-case validation refuses extra fields and never invokes their accessors',()=>{
 const api=actual(['Refusal','closed','hex','publicCase'],{failures:new WeakMap(),need:(value,cause)=>assert.ok(value,cause)});let reads=0;const malformed={};Object.defineProperty(malformed,'schema',{get(){reads++;throw Error('PRIVATE_CANARY');},enumerable:true});
 assert.throws(()=>api.publicCase(malformed,{head:'a'.repeat(40),policy:{}}));assert.equal(reads,0);
});

test('unexpected browser terminal remains a failed case after the last successful operation',()=>{
 const failures=new WeakMap();const api=actual(['Refusal','firstFailure','unexpectedTerminal'],{failures,nativeFirstLeaderFailure:()=>({cause:'browser',entryCause:null})});const state={closed:false,caught:false,failed:false};api.unexpectedTerminal(state);assert.equal(state.failed,true);assert.equal(state.caught,true);const first=state.primary;api.unexpectedTerminal(state);assert.equal(state.primary,first);const closing={closed:true,caught:false,failed:false};api.unexpectedTerminal(closing);assert.equal(closing.failed,false);
});
function startupModel(heldStage) {
 const failures=new WeakMap(),storedCases=new Map(),handlers=new Map(),timers=new Set();const ref=Object.freeze({inert:true}),identity={inertProfile:true};let heldResolve,heldReject,hit,spawned=0;
 const reached=new Promise(resolve=>{hit=resolve;});const held=new Promise((resolve,reject)=>{heldResolve=resolve;heldReject=reject;});
 const saved={profile:identity,value:{profile:'/inert/profile'},extensionDirectory:'/inert/extension',policy:{proposal:{deadline:String(Math.floor(Date.now()/1000)+60)}}};
 const fakeProcess={env:{PATH:'/usr/bin:/bin',HOME:'/inert/home'},on:(signal,callback)=>handlers.set(signal,callback),off:(signal,callback)=>{if(handlers.get(signal)===callback)handlers.delete(signal);},umask:()=>0o022,kill(){throw Error('No model process was spawned');}};
 const at=async(stage,value)=>{if(stage===heldStage){hit();return held;}return value;};
 const clockSet=(callback,ms)=>{if(ms>30000){const token={callback};timers.add(token);return token;}return setTimeout(callback,ms);};
 const clockClear=token=>{if(timers.has(token))timers.delete(token);else clearTimeout(token);};
 const bindings={failures,need:(value,cause)=>{if(!value)throw new api.Refusal(cause);},process:fakeProcess,profileIdentity:async()=>identity,sameOwnedChromiumProfile:(a,b)=>a===b,verifyPrepared:async()=>{},fixture:()=>{throw Error('No page is used by this model');},delay:ms=>new Promise(resolve=>setTimeout(resolve,ms)),setTimeout:clockSet,clearTimeout:clockClear};
 const api=actual(['Refusal','causes','nativeFirstLeaderFailure','own','active','firstFailure','caseFailure','unexpectedTerminal','closeCase','bounded'],bindings);
 const startNode=runner.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='startFirstNativeLeaderCase');assert.ok(startNode);
 // Replace only the fixed dependency acquisition in this diagnostic source copy.
 const transformed=ts.transform(startNode,[context=>node=>ts.visitNode(node,function visit(value){if(ts.isCallExpression(value)&&value.expression.kind===ts.SyntaxKind.ImportKeyword){assert.ok(value.arguments.every(argument=>ts.isStringLiteral(argument)&&argument.text==='playwright'));return ts.factory.createCallExpression(ts.factory.createIdentifier('loadPlaywright'),undefined,[]);}return ts.visitEachChild(value,visit,context);})]);
 const source=ts.createPrinter().printNode(ts.EmitHint.Unspecified,transformed.transformed[0],runner).replace(/^export\s+/,'');transformed.dispose();
 const extra={...bindings,...api,AbortController,Date,performance,Object,preparations:new Map([[ref,saved]]),cases:storedCases,realpath:()=>at('path','/inert/chromium-1/chrome'),readBounded:()=>at('executable-read',Buffer.from('public inert binary')),digest:()=> 'a'.repeat(64),endpoint:()=>at('endpoint',null),spawn:()=>{spawned++;throw Error('Unexpected model spawn');},browserArguments:()=>[],createOwnedGroupObserver:()=>{throw Error('No model group');},ownedChromiumEndpoint:()=>{throw Error('No model endpoint');},pageRouteAllowed:()=>false,privatePassword:()=>{throw Error('No model password');},entryView:()=>{},trustedAction:()=>{},exportFirstNativeLeaderCase:()=>{},loadPlaywright:()=>at('module',{chromium:{executablePath:()=>'/inert/chromium-1/chrome'}})};
 const start=new Function(...Object.keys(extra),source+';return startFirstNativeLeaderCase;')(...Object.values(extra));
 return {api,start,ref,reached,resolve:value=>heldResolve(value),reject:error=>heldReject(error),state:()=>storedCases.values().next().value,spawned:()=>spawned,interrupt:()=>handlers.get('SIGTERM')(),expire:()=>[...timers][0].callback(),loadValue:stage=>stage==='module'?{chromium:{executablePath:()=>'/inert/chromium-1/chrome'}}:stage==='path'?'/inert/chromium-1/chrome':stage==='executable-read'?Buffer.from('public inert binary'):null,failures};
}
test('R2 actual startup joins every held pre-spawn acquisition and never spawns after close',async()=>{
 for(const stage of ['module','path','executable-read','endpoint']){
  const f=startupModel(stage),running=f.start(f.ref);void running.catch(()=>{});await f.reached;const state=f.state();assert.ok(state.pending.size>0);
  if(stage==='path'||stage==='endpoint')f.expire();else f.interrupt();const closing=state.closing;let terminal=false;void closing.then(()=>terminal=true,()=>terminal=true);await flush();assert.equal(terminal,false);
  f.resolve(f.loadValue(stage));await assert.rejects(running,error=>f.api.nativeFirstLeaderFailure(error).cause===(stage==='path'||stage==='endpoint'?'deadline':'canceled'));await assert.rejects(closing);assert.equal(f.spawned(),0);assert.equal(state.pending.size,0);assert.ok(state.receipt.profileRetained&&state.receipt.terminal);
 }
});
test('R2 actual startup wrapper retains route, browser, entry metadata and unknown falsy first causes',async()=>{
 for(const first of ['route','browser','entry',undefined]){
  const f=startupModel('module'),running=f.start(f.ref);void running.catch(()=>{});await f.reached;const state=f.state();
  const original=first===undefined?undefined:new f.api.Refusal(first);if(first==='entry')f.failures.get(original).entryCause='wallet';f.api.firstFailure(state,original);
  f.reject(new Error('PRIVATE_CANARY'));let caught;try{await running;}catch(error){caught=error;}assert.ok(caught);assert.equal(f.api.nativeFirstLeaderFailure(caught).cause,first??'unknown');assert.equal(f.api.nativeFirstLeaderFailure(caught).entryCause,first==='entry'?'wallet':null);const retained=f.failures.get(caught);assert.equal(retained.primaryCaught,true);assert.equal(retained.primary,original);assert.equal(f.spawned(),0);await assert.rejects(state.closing,error=>f.api.nativeFirstLeaderFailure(error).cause===(first??'unknown'));
 }
});
test('R2 browser-first then active cancellation keeps browser as the outward first cause',async()=>{
 const f=startupModel('module'),running=f.start(f.ref);void running.catch(()=>{});await f.reached;const state=f.state();const original=new f.api.Refusal('browser');f.api.firstFailure(state,original);const closing=f.api.closeCase(state);void closing.catch(()=>{});f.resolve(f.loadValue('module'));await assert.rejects(running,error=>f.api.nativeFirstLeaderFailure(error).cause==='browser');await assert.rejects(closing,error=>f.api.nativeFirstLeaderFailure(error).cause==='browser');assert.equal(f.failures.get(await running.catch(error=>error)).primary,original);assert.equal(f.spawned(),0);
});
test('R2 owned password cancellation retires listeners and wipes copies before case terminal',async()=>{
 const input=new PassThrough();input.isTTY=false;const copies=[],failures=new WeakMap(),identity={inertProfile:true};
 const boundBuffer={from(value){const copy=Buffer.from(value);copies.push(copy);return copy;},concat(values){const copy=Buffer.concat(values);copies.push(copy);return copy;}};
 const bindings={failures,need:(value,cause)=>{if(!value)throw new api.Refusal(cause);},process:{stdin:input},Buffer:boundBuffer,setTimeout,clearTimeout,delay:ms=>new Promise(resolve=>setTimeout(resolve,ms)),profileIdentity:async()=>identity,sameOwnedChromiumProfile:(a,b)=>a===b,verifyPrepared:async()=>{},fixture:()=>{throw Error('No page in this model');}};
 const api=actual(['Refusal','causes','nativeFirstLeaderFailure','own','active','privatePassword','firstFailure','caseFailure','closeCase','bounded'],bindings);
 const state={controller:new AbortController(),saved:{profile:identity,value:{profile:'/inert/profile'}},pending:new Set(),closed:false,failed:false,caught:false,signals:[]};
 const reader=api.active(state,()=>api.privatePassword(state));void reader.catch(error=>api.firstFailure(state,error));input.write(Buffer.from('public inert password'));const data=input.listeners('data')[0];assert.ok(copies.some(copy=>copy.some(value=>value!==0)));
 const closing=api.closeCase(state);await assert.rejects(reader,error=>api.nativeFirstLeaderFailure(error).cause==='canceled');await assert.rejects(closing,error=>api.nativeFirstLeaderFailure(error).cause==='canceled');assert.equal(state.pending.size,0);assert.equal(input.listenerCount('data'),0);assert.equal(input.listenerCount('end'),0);assert.equal(input.listenerCount('error'),0);assert.ok(copies.every(copy=>copy.every(value=>value===0)));
 const before=copies.length;data(Buffer.from('late public inert data'));assert.equal(copies.length,before);let clicks=0;assert.throws(()=>api.active(state,()=>clicks++));assert.equal(clicks,0);assert.ok(state.receipt.profileRetained&&state.receipt.terminal);input.destroy();
});
