import './basicswap-native-first-leader-retirement.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, writeFile, rm, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { admitFirstNativeLeader, admitFirstNativeLeaderReady, prepareFirstNativeLeader, nativeFirstLeaderFailure } from './basicswap-native-first-leader.mjs';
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
async function assertClosedPolicyBeforePreparation(value) {
 const options=new WeakSet([value]),closed=Error('closed policy'),reads=[];
 const api=actual(['selectedCase','prepareFirstNativeLeader'],{options,require,ROOT,join,
  readBounded:async(path,max)=>{reads.push({path,max});return Buffer.from('export const firstNativeLeaderAdmission = null;');},
  need:(ok,cause)=>{if(!ok){assert.equal(cause,'policy-closed');throw closed;}}});
 await assert.rejects(api.prepareFirstNativeLeader(value),error=>error===closed);
 assert.deepEqual(reads.map(row=>row.path),[join(ROOT,'packages/core/src/internal/native-first-leader-admission.ts')]);
}
test('actual null-policy path refuses before touching nonexistent profile or allocating output',async()=>{
 await assertClosedPolicyBeforePreparation(admitFirstNativeLeader(args,{}));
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
function fixtureModel({closed=false,mismatch=false,creator,exporter,lock,close,stop,economics}={}) {
 const source=ts.createSourceFile('fixture.ts',require('node:fs').readFileSync(join(ROOT,'packages/e2e/fixtures/native-first-leader.ts'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const withoutImports=source.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(source)).join('\n');
 const js=ts.transpileModule(withoutImports,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 class FirstNativeLeaderRefusal extends Error {constructor(cause){super('inert');this.cause=cause;}}class ProtocolOwnerRefusal extends Error{}class NativeMakerCoordinatorRefusal extends Error{}class NativeSettlementBackupRefusal extends Error{}class ChromeLocalStorage{}
 const storage=new ChromeLocalStorage(),policy={extensionId:'a'.repeat(32),walletFingerprint:'b'.repeat(64),backend:{url:'https://backend.invalid/api/v1',dialect:'namespaced'},fees:{wowSweepAtoms:'1000000000'}};
 const wallet={fingerprint:mismatch?'c'.repeat(64):policy.walletFingerprint};let created=0,locks=0,closes=0,prepared=0,published=0,exported=0,ownerPhase='local',blocked=false,foregroundSuspended=false,filePhase='not-prepared',clickActive=false;const calls=[],listeners=new Set(),connects=[],bids=[],replies=[],windowEvents=new Map();const notify=()=>{for(const fn of listeners)fn();};
 const elements=[];const element=tag=>({tag,dataset:{},children:[],isConnected:false,addEventListener(name,handler){this.handler=handler;},replaceChildren(){for(const child of this.children)child.isConnected=false;this.children=[];},append(child){child.isConnected=true;this.children.push(child);elements.push(child);},remove(){this.isConnected=false;}});
 const document={visibilityState:'visible',hasFocus:()=>true,createElement:element,body:element('body')};document.body.isConnected=true;
 const settlement={metadata:()=>JSON.stringify({watchAcknowledged:true}),registerWowWatch:async()=>{calls.push('watch');},prepareReadyBackupFile:async()=>{calls.push('file-prepare');filePhase='ready-to-save';},saveReadyBackupFile:()=>{assert.ok(clickActive);calls.push('file-save');filePhase='needs-reopen';return Promise.resolve();},reopenReadyBackupFile:()=>{assert.ok(clickActive);calls.push('file-reopen');windowEvents.get('blur')?.({isTrusted:true});filePhase='pending-verification';return Promise.resolve();},verifyReadyBackupFile:async()=>{calls.push('file-verify');filePhase='verified';},readyBackupFileView:()=>({phase:filePhase,platform:'browser'}),fundLock(){throw Error('funding forbidden');},...economics};
 const actualMaker={view:()=>({phase:ownerPhase,busy:false,connects,bids,recoveryReplies:replies,foregroundSuspended}),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},listen(){calls.push('listen');},stopListening:async()=>{calls.push('stop');if(stop)await stop();},answerConnect:async digest=>{assert.equal(digest,connects[0].digest32);calls.push('answer');ownerPhase='ack-prepared';},verifyBid(parent){assert.equal(parent,bids[0].parentId28);calls.push('verify');bids[0].state='verified';},prepareLeader:async parent=>{assert.equal(parent,bids[0].parentId28);calls.push('leader');ownerPhase='leader-prepared';},enrollRecoveryCatalog:async()=>{calls.push('catalog');},materializeLeader:async()=>{calls.push('accept');ownerPhase='accept-prepared';},prepareRecovery:async digest=>{assert.equal(digest,replies[0].digest32);calls.push('recovery');ownerPhase='recovery-prepared';},enrollSettlementStore:async()=>{calls.push('store');},prepareSettlement:async fee=>{assert.equal(fee,policy.fees.wowSweepAtoms);calls.push('settlement');ownerPhase='settlement-ready';return settlement;},suspendForeground:async()=>{calls.push('suspend');foregroundSuspended=true;},resumeForeground(){calls.push('resume');foregroundSuspended=false;},async prepareOffer(){prepared++;ownerPhase='offer-prepared';},async publish(stage){if(stage==='offer'){published++;ownerPhase='awaiting-connect';}else{calls.push('publish-'+stage);ownerPhase=stage==='ack'?'awaiting-bid':'awaiting-msg3';}},async close(){closes++;if(close)await close();}};
 const exports={};new Function('exports','currentFirstNativeLeaderAdmission','FirstNativeLeaderRefusal','ProtocolOwnerRefusal','NativeMakerCoordinatorRefusal','NativeSettlementBackupRefusal','ChromeLocalStorage','storage','walletKeystore','api','createFirstNativeLeaderMaker','exportFirstNativeLeaderPublicCase','AbortController','document','location','chrome','window',js)(exports,()=>{if(closed||blocked)throw new FirstNativeLeaderRefusal('closed');return policy;},FirstNativeLeaderRefusal,ProtocolOwnerRefusal,NativeMakerCoordinatorRefusal,NativeSettlementBackupRefusal,ChromeLocalStorage,storage,{getUnlocked:()=>wallet,assertUnlockedWallet:value=>assert.equal(value,wallet),async lock(){locks++;if(lock)await lock();}},{getBaseUrl:()=>policy.backend.url,getWalletApiStyle:()=>policy.backend.dialect},async signal=>{created++;assert.ok(signal instanceof AbortSignal);if(creator)await creator(signal);return actualMaker;},async maker=>{assert.equal(maker,actualMaker);exported++;return exporter?exporter():{financialAuthority:false,stockReceiptVerified:false};},AbortController,document,{protocol:'chrome-extension:',hostname:policy.extensionId,pathname:'/popup.html'},{runtime:{id:policy.extensionId,getManifest:()=>({manifest_version:3})}},{addEventListener(name,fn){windowEvents.set(name,fn);},removeEventListener(name){windowEvents.delete(name);}});
 return {settlement,api:exports,document,elements,calls,connect:(digest='c'.repeat(64))=>{connects.push({digest32:digest,validUntil:4600});notify();},bid:()=>{bids.push({parentId28:'d'.repeat(56),state:'complete-unverified',validUntil:4600,hasBid:true,splitSequences:[1,2,3,4]});notify();},msg3:()=>{replies.push({digest32:'e'.repeat(64)});notify();},counts:()=>({created,locks,closes,prepared,published,exported}),block:()=>{blocked=true;},button:()=>elements.at(-1),click(trusted=true){const button=elements.at(-1);clickActive=true;try{button.handler({isTrusted:trusted});}finally{clickActive=false;}}};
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

test('actual original fixture reaches Ready Watch and verified file with the same creator and no funding action',async()=>{
 const f=fixtureModel();f.api.prepareNativeFirstLeaderEntry();for(let n=0;n<3;n++){f.click();await flush();}
 f.click();await flush();assert.equal(f.api.nativeFirstLeaderView().phase,'listening-connect');f.connect();
 for(let n=0;n<2;n++){f.click();await flush();}f.bid();
 for(let n=0;n<5;n++){f.click();await flush();}assert.equal(f.api.nativeFirstLeaderView().phase,'awaiting-msg3');f.msg3();
 for(let n=0;n<8;n++){f.click();await flush();}
 assert.equal(f.api.nativeFirstLeaderView().phase,'file-verified');assert.equal(f.api.firstNativeLeaderReadyView().fileVerified,true);
 assert.equal(f.counts().created,1);assert.ok(f.calls.indexOf('verify')<f.calls.indexOf('leader'));assert.ok(f.calls.indexOf('watch')<f.calls.indexOf('file-prepare'));
 assert.ok(f.calls.indexOf('suspend')<f.calls.indexOf('resume'));assert.ok(f.calls.indexOf('resume')<f.calls.indexOf('file-verify'));assert.equal(f.api.firstNativeLeaderReadyView().financialAuthority,false);
 await f.api.closeNativeFirstLeaderEntry();
});
test('actual fresh Ready password fill is refused after held prompt cancellation',async()=>{
 let release,filled=0,confirmed=0;const state={password:'public-inert-password',closed:false,failed:false,caught:false,pending:new Set(),saved:{policy:{proposal:{deadline:String(Math.floor(Date.now()/1000)+600)}}}};
 const need=(value)=>{if(!value)throw Error('closed');};const page={getByTestId(id){return{click:async()=>{if(id==='operation-password-confirm')confirmed++;},isVisible:async()=>true,isEditable:()=>new Promise(resolve=>{release=resolve;}),evaluate:async fn=>id==='operation-password'?'Prepare one matching local ACK.':'Prepare the matching ACK',fill:async()=>{filled++;}};}};state.page=page;
 const api=actual(['own','active','casePassword','firstFailure','trustedReadyAction'],{need,readyPrompts:{answer:[['protocol-stage-confirm','Prepare the matching ACK','Prepare one matching local ACK.']]},readyEnds:{answer:'ack-prepared'},entryView:x=>x,fixture:async()=>({phase:'listening-connect',busy:true}),entryRefusal:()=>Error('entry'),nativeFirstLeaderFailure:()=>({cause:'canceled'}),delay:()=>Promise.resolve(),Date});
 const task=api.trustedReadyAction(state,'answer');const rejected=assert.rejects(task);while(!release)await flush();state.closed=true;api.firstFailure(state,undefined);assert.equal(state.password,'');release(true);await rejected;assert.equal(filled,0);assert.equal(confirmed,0);assert.throws(()=>api.casePassword(state));
});

test('actual singleton candidate is rechecked after held listener retirement',async()=>{
 let release;const f=fixtureModel({stop:()=>new Promise(resolve=>{release=resolve;})});f.api.prepareNativeFirstLeaderEntry();for(let n=0;n<3;n++){f.click();await flush();}f.click();await flush();f.connect();f.click();await flush();f.connect('b'.repeat(64));release();await flush();
 assert.equal(f.api.nativeFirstLeaderView().phase,'failed');assert.equal(f.calls.includes('answer'),false);await assert.rejects(f.api.closeNativeFirstLeaderEntry());
});
test('owned acquisition retires a late owner and wipes a returned buffer before terminal',async()=>{
 const need=value=>{if(!value)throw Error('closed');};const api=actual(['own','readyAcquire'],{need,Refusal:Error});
 for(const kind of ['owner','buffer']){const state={pending:new Set(),closed:false,failed:false};let release,retired=0;const value=kind==='buffer'?Buffer.from('public ciphertext'):{};
  const task=api.readyAcquire(state,()=>new Promise(resolve=>{release=resolve;}),acquired=>{state.retained=acquired;},async acquired=>{retired++;if(Buffer.isBuffer(acquired))acquired.fill(0);});const refused=assert.rejects(task);state.closed=true;assert.equal(state.pending.size,1);release(value);await refused;assert.equal(retired,1);assert.equal(state.pending.size,0);if(kind==='buffer')assert.ok(value.every(byte=>byte===0));
 }
});
test('actual close starts held file retirement then retires browser before joining it',async()=>{
 const order=[],failures=new WeakMap(),identity={public:'profile'};let release;const state={pending:new Set(),saved:{profile:identity,value:{profile:'/owned/profile'}},caught:false,signals:[],directTerminal:true,exitCode:0,exitSignal:null,fixtureLoaded:false};
 state.fileInteraction={close(){order.push('file-close-start');return new Promise(resolve=>{release=()=>{order.push('file-close-finish');resolve();};});}};state.page={close:async()=>{order.push('page-close');release();}};
 state.group={observe:()=>({known:true,present:false})};const api=actual(['Refusal','closeCase','bounded','own','firstFailure','caseFailure'],{failures,nativeFirstLeaderFailure:()=>({cause:'unknown',entryCause:null}),profileIdentity:async()=>identity,sameOwnedChromiumProfile:(a,b)=>a===b,verifyPrepared:async()=>{},fixture:()=>{},clearTimeout,setTimeout,delay:()=>Promise.resolve()});
 await api.closeCase(state);assert.ok(order.indexOf('file-close-start')<order.indexOf('page-close'));assert.ok(order.indexOf('page-close')<order.indexOf('file-close-finish'));assert.equal(state.pending.size,0);
});
test('same-realm cold diagnostic stays first through the normal case wrapper',()=>{
 const failures=new WeakMap(),state={password:'public-inert',caught:false};const api=actual(['Refusal','nativeFirstLeaderFailure','firstFailure','caseFailure','coldEntryResult'],{failures,causes:new Set(['entry','retirement']),closed:(value,keys)=>{assert.deepEqual(Object.keys(value).sort(),[...keys].sort());return value;},need:value=>assert.ok(value)});
 const diagnostic={schema:1,kind:'native-settlement-recovery-entry-refusal',phase:'verify',stage:'capture-restart',causeKind:'core-backup',cause:'restart_inventory_unsupported'};
 assert.throws(()=>api.coldEntryResult(state,{schema:1,kind:'native-settlement-recovery-entry-refused',diagnostic}));assert.equal(state.password,'');const wrapped=api.caseFailure(state,'retirement',[Error('withheld')]);assert.deepEqual(api.nativeFirstLeaderFailure(wrapped).recoveryDiagnostic,diagnostic);
});

async function coldOwnerModel({holdImport=false,holdAcquire=false,unknownImport=false}={}){
 const {pathToFileURL}=await import('node:url');const {settlementBackendIdentity}=await require('tsx/esm/api').tsImport(pathToFileURL(join(ROOT,'packages/core/dist/swaps/basicswap/settlement-runtime.js')).href,import.meta.url);
 const failures=new WeakMap(),identity={public:'profile'},state={pending:new Set(),closed:false,failed:false,caught:false,password:'public-inert-password',saved:{head:'a'.repeat(40),profile:identity,value:{out:'/owned/Build/first-case',profile:'/owned/original-profile'},policy:{}},signals:[],directTerminal:true};
 const context={archiveDigest32:'b'.repeat(64),metadataDigest32:'c'.repeat(64),expected:{caseId:'d'.repeat(64),metadataDigest32:'c'.repeat(64),backendUrl:'https://backend.invalid/api/v1',apiStyle:'namespaced'}};
 const phases=[],inputs=[];let releaseImport,releaseAcquire,closed=0;
 const owner={async runPhase(phase,work,observe){phases.push(phase);await work({page:{evaluate:async(_fn,input)=>{inputs.push(input);return {schema:1,kind:'native-settlement-ready-archive-recovery',phase,state:phase==='import'?'imported-awaiting-historical-verification':'historical-readonly-verified',caseId:context.expected.caseId,archiveDigest32:context.archiveDigest32,metadataDigest32:context.metadataDigest32,resourcesRetired:true,...(phase==='import'?{backendIdentity32:settlementBackendIdentity(context.expected.backendUrl,context.expected.apiStyle)}:{initialFundingBindingRefused:true,fundingWindowRefused:true})};}}});
  if(phase==='import'&&holdImport)await new Promise(resolve=>{releaseImport=resolve;});
  const receipt={ok:true,workCompleted:true,retirementUnknown:phase==='import'&&unknownImport,pendingTasks:0,profile:{retained:true},process:{directChildTerminal:true,groupAbsent:true,cdpDisconnected:true}};await observe(receipt);return receipt;
 },async close(){closed++;}};
 const bindings={failures,causes:new Set(['entry','retirement','canceled']),need:(value,cause)=>{if(!value)throw Error(cause);},readyRecoveryBuild:async()=>({extensionDirectory:'/owned/extension',artifactDigest32:'e'.repeat(64)}),join,absent:async()=>{},mkdir:async()=>{},createNativeSettlementRecoverySupervisor:async()=>{if(holdAcquire)await new Promise(resolve=>{releaseAcquire=resolve;});return owner;},closed:(value,keys)=>{assert.deepEqual(Object.keys(value).sort(),[...keys].sort());return value;},ROOT,pathToFileURL,require,Buffer,profileIdentity:async()=>identity,sameOwnedChromiumProfile:(a,b)=>a===b,verifyPrepared:async()=>{},fixture:()=>{},clearTimeout,setTimeout,delay:()=>Promise.resolve()};
 const api=actual(['Refusal','own','active','readyAcquire','casePassword','nativeFirstLeaderFailure','firstFailure','caseFailure','coldEntryResult','verifyFirstLeaderColdArchive','closeCase','bounded'],bindings);
 const task=api.verifyFirstLeaderColdArchive(state,Buffer.from('public encrypted representation'),context);void task.catch(()=>{});
 return {api,state,task,phases,inputs,get closed(){return closed;},releaseImport:()=>releaseImport?.(),releaseAcquire:()=>releaseAcquire?.(),get acquiring(){return !!releaseAcquire;},get importHeld(){return !!releaseImport;}};
}
test('actual cold sequence waits complete first retirement before starting verify',async()=>{
 const model=await coldOwnerModel({holdImport:true});while(!model.importHeld)await flush();assert.deepEqual(model.phases,['import']);model.releaseImport();const result=await model.task;assert.deepEqual(model.phases,['import','verify']);assert.equal(result.observations[1].initialFundingBindingRefused,true);assert.equal(result.observations[1].fundingWindowRefused,true);assert.equal(model.closed,1);assert.ok(model.inputs.every(input=>input.password===''&&input.archive.every(value=>value===0)));
});
test('unknown first cold terminal refuses before verify and retains owner for cleanup',async()=>{
 const model=await coldOwnerModel({unknownImport:true});await assert.rejects(model.task);assert.deepEqual(model.phases,['import']);assert.ok(model.state.recoveryOwner);await model.api.closeCase(model.state);assert.equal(model.closed,1);
});
test('case close joins and retires a late cold owner before exposing terminal',async()=>{
 const model=await coldOwnerModel({holdAcquire:true});while(!model.acquiring)await flush();let terminal=false;const close=model.api.closeCase(model.state);void close.then(()=>terminal=true,()=>terminal=true);await flush();assert.equal(terminal,false);model.releaseAcquire();await assert.rejects(model.task);await close;assert.equal(model.closed,1);assert.deepEqual(model.phases,[]);assert.equal(model.state.password,'');assert.equal(model.state.pending.size,0);
});
test('Ready mode alone admits fixed evidence/Watch routes and still rejects financial writes',()=>{
 const {pageRouteAllowed}=actual(['pageRouteAllowed'],{URL});const saved={recovery:{},inventory:{bytes:new Map()},policy:{backend:{url:'https://backend.invalid/api/v1'}}};
 for(const suffix of ['/wallet/lws/wow_watch','/wallet/utxo/ltc_evidence']){assert.equal(pageRouteAllowed(saved.policy.backend.url+suffix,'POST',saved,'chrome-extension://fixed'),true);assert.equal(pageRouteAllowed(saved.policy.backend.url+suffix,'POST',{...saved,recovery:undefined},'chrome-extension://fixed'),false);}
 for(const suffix of ['/wallet/utxo/broadcast','/wallet/lws/submit_tx'])assert.equal(pageRouteAllowed(saved.policy.backend.url+suffix,'POST',saved,'chrome-extension://fixed'),false);
});

test('Ready preparation remains a closed literal mode and null policy refuses before its extra artifacts',async()=>{
 const ready=[...args,'--recovery-build','/unavailable/recovery-build.json','--recovery-build-sha256','b'.repeat(64)];
 for(const candidate of [ready.slice(0,-2),[...ready,'--wallet','unavailable'],ready.map((value,index)=>index===9?'relative':value)])assert.throws(()=>admitFirstNativeLeaderReady(candidate,{}));
 await assertClosedPolicyBeforePreparation(admitFirstNativeLeaderReady(ready,{}));
});

test('actual recovery build reader binds fixed tools and refuses arbitrary/hidden input paths before reading them',async()=>{
 const hash=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');const toolNames={vite:'/tools/vite.js','vite/package.json':'/tools/vite-package.json','tsx/esm/api':'/tools/tsx.js'};
 const files=[{path:'recovery.js',bytes:6,sha256:hash('public')}],artifactDigest32='a'.repeat(64),source={productGlueDigest32:'b'.repeat(64),productWasmDigest32:'c'.repeat(64),sourceCommit40:'d'.repeat(40),nativeInputsDigest32:'e'.repeat(64),walletWasmDigest32:'f'.repeat(64)};
 const value={admission:'/owned/native.json',admissionSha256:'1'.repeat(64),recoveryBuild:'/owned/recovery/build.json'};
 const metadata={schema:1,kind:'native-settlement-ready-archive-build',purpose:'ready-archive',sourceCommit:'2'.repeat(40),extensionDirectory:'/owned/recovery/extension',artifactDigest32,files,nativeAdmission:{path:value.admission,sha256:value.admissionSha256},product:{schema:1,selector:'browser-funded-leader,browser-owned-follower-recovery',bindingsVersion:'0.2.121',admissionSha256:value.admissionSha256,qualificationSha256:'3'.repeat(64),wasmBytes:6,moduleSha256:source.productGlueDigest32,wasmSha256:source.productWasmDigest32,buildSourceCommit:source.sourceCommit40,sourceManifestSha256:source.nativeInputsDigest32},wallet:{javascriptDigest32:'4'.repeat(64),wasmDigest32:source.walletWasmDigest32},tools:['/tools/node',...Object.values(toolNames)].map(path=>({path,bytes:6,sha256:hash('public')})),inputs:[{path:ROOT+'/packages/core/dist/public.js',sha256:hash('public')}],scope:'source-only'};
 let current=metadata;const read=[];const api=actual(['readyRecoveryBuild','closed'],{readRecoveryNativeProduct:async()=>({metadata:current.product}),need:(ok,cause)=>{if(!ok)throw Error(cause);},readBounded:async path=>{read.push(path);return path===value.recoveryBuild?Buffer.from(JSON.stringify(current)):Buffer.from('public');},digest:hash,dirname:require('node:path').dirname,join,hex:input=>typeof input==='string'&&/^[0-9a-f]{64}$/.test(input),absolute:input=>typeof input==='string'&&input.startsWith('/'),relative:require('node:path').relative,ROOT,realpath:async path=>path,process:{execPath:'/tools/node'},require:{resolve:name=>toolNames[name]},inventory:async()=>({digest32:artifactDigest32,files})});
 value.recoveryBuildSha256=hash(JSON.stringify(current));await api.readyRecoveryBuild(value,{source},metadata.sourceCommit);
 for(const key of ['inputs','tools']){current=structuredClone(metadata);current[key][0].path=key==='inputs'?ROOT+'/packages/.private/value':'/unadmitted/credential';value.recoveryBuildSha256=hash(JSON.stringify(current));read.length=0;await assert.rejects(api.readyRecoveryBuild(value,{source},metadata.sourceCommit));assert.equal(read.includes(current[key][0].path),false);}
});

async function readyContinuationModel(settings={}){
 const {readyBackupFailureDiagnostic}=await import('./basicswap-native-ready-backup.mjs');const failures=new WeakMap(),ref={},cases=new WeakMap(),identity={public:'inert-profile'};
 const state={pending:new Set(),controller:new AbortController(),closed:false,failed:false,caught:false,password:'public-inert-password',saved:{profile:identity,recovery:{},value:{out:'/owned/Build/ready-case',profile:'/owned/original'},policy:{proposal:{deadline:String(Math.floor(Date.now()/1000)+600)}}},signals:[],directTerminal:true,fixtureLoaded:false};cases.set(ref,state);
 let phase='published',filled=0,pageStarted=false,cleanupStarted=false,releasePage,releaseCleanup,cleanupPromise;
 const archive=Buffer.from('public ciphertext bytes'),context={archiveDigest32:'a'.repeat(64),metadataDigest32:'b'.repeat(64)};
 const final={fileVerified:true,watchAcknowledged:true,originalForegroundSuspended:false,initialFundingAttempted:false,financialAuthority:false};
 state.page={bringToFront:async()=>{},getByTestId(id){return{isVisible:async()=>true,evaluate:async()=>'Verify the saved recovery file for this swap.',fill:async()=>{filled++;},click:async()=>{if(id==='operation-password-confirm')phase='file-verified';}};},close(){pageStarted=true;if(settings.holdPage)return new Promise(resolve=>{releasePage=()=>{state.directTerminal=true;state.exitCode=0;state.exitSignal=null;resolve();};});return Promise.resolve();}};
 if(settings.holdPage){state.child={pid:12345};state.directTerminal=false;state.childClosed=Promise.resolve();state.group={observe:()=>({known:true,present:!state.directTerminal,maySignal:false})};}
 else state.group={observe:()=>({known:true,present:false,maySignal:false})};
 const interaction={run(){return Object.hasOwn(settings,'fileError')?Promise.reject(settings.fileError):Promise.resolve({file:{bytes:archive.length,digest32:context.archiveDigest32,pathDigest32:'c'.repeat(64)}});},close(){if(settings.holdCleanup&&phase==='cold-complete'){cleanupStarted=true;return cleanupPromise??=new Promise(resolve=>{releaseCleanup=resolve;});}return Promise.resolve();}};
 const bindings={cases,failures,causes:new Set(['entry','retirement','canceled']),need:(value,cause)=>{if(!value)throw Error(cause);},verifyPrepared:async()=>{},join,absent:async()=>{},mkdir:async()=>{},entryView:x=>x,fixture:async(_page,action)=>action==='view'?{phase,busy:phase!=='file-verified'}:final,trustedReadyAction:async(_state,action)=>{if(action==='listen')phase='listening-connect';if(action==='file-prepare')phase='file-verifying';},waitReadyControl:async()=>{},createFirstLeaderSavedFileInteraction:()=>interaction,readyPrompts:{'file-resume':[[null,null,'Verify the saved recovery file for this swap.']]},readyBackupFailureDiagnostic,readFirstLeaderSavedCiphertext:async()=>archive,originalArchiveContext:async()=>context,verifyFirstLeaderColdArchive:async()=>{phase='cold-complete';return Object.freeze({public:'inert-cold-result'});},delay:()=>new Promise(resolve=>setImmediate(resolve)),profileIdentity:async()=>identity,sameOwnedChromiumProfile:(a,b)=>a===b,clearTimeout,setTimeout,process:{kill(){throw Error('unexpected signal');}}};
 const api=actual(['Refusal','nativeFirstLeaderFailure','own','active','readyAcquire','casePassword','firstFailure','caseFailure','fileInteractionFailure','closeCase','bounded','continueFirstNativeLeaderReady'],bindings);
 const task=api.continueFirstNativeLeaderReady(ref);void task.catch(()=>{});
 return {api,state,task,archive,get filled(){return filled;},get pageStarted(){return pageStarted;},get cleanupStarted(){return cleanupStarted;},releasePage:()=>releasePage?.(),releaseCleanup:()=>releaseCleanup?.()};
}
test('actual continuation latches falsy file failure immediately and joins held original terminal',async()=>{
 const model=await readyContinuationModel({fileError:undefined,holdPage:true});while(!model.pageStarted)await flush();assert.equal(model.state.failed,true);assert.equal(model.state.primary,undefined);assert.equal(model.state.password,'');assert.equal(model.filled,0);
 let terminal=false;model.task.then(()=>terminal=true,()=>terminal=true);await flush();assert.equal(terminal,false);model.releasePage();
 await assert.rejects(model.task,error=>{const saved=model.api.nativeFirstLeaderFailure(error);assert.equal(saved.cause,'unknown');assert.equal(saved.fileDiagnostic[0].cause,'underlying-payload-withheld');return true;});assert.equal(model.state.receipt.terminal,true);
});
test('actual continuation preserves the helper safe cause instead of replacing it with a deadline',async()=>{
 const {finalizeReadyBackupReport,readyBackupFailureDiagnostic}=await import('./basicswap-native-ready-backup.mjs');let primary;
 try{await finalizeReadyBackupReport({},[{stage:'primary',error:Object.assign(Error('public inert IO'),{code:'ENOENT'})}],async()=>{});}catch(error){primary=error;}
 const model=await readyContinuationModel({fileError:primary});await assert.rejects(model.task,error=>{assert.equal(model.state.primary,primary);assert.deepEqual(model.api.nativeFirstLeaderFailure(error).fileDiagnostic,readyBackupFailureDiagnostic(primary));return true;});assert.equal(model.filled,0);assert.equal(model.state.receipt.terminal,true);
});
test('actual success exposure waits final cleanup and refuses cancellation during that join',async()=>{
 const model=await readyContinuationModel({holdCleanup:true,holdPage:true});while(!model.cleanupStarted)await flush();let terminal=false;model.task.then(()=>terminal=true,()=>terminal=true);assert.equal(terminal,false);
 model.api.firstFailure(model.state,undefined);const closing=model.api.closeCase(model.state);void closing.catch(()=>{});await flush();model.releaseCleanup();await flush();assert.equal(terminal,false);model.releasePage();await assert.rejects(model.task);await assert.rejects(closing);assert.notEqual(model.state.readyCompleted,true);assert.equal(model.state.password,'');assert.ok(model.archive.every(byte=>byte===0));
});
test('actual healthy continuation returns only after cleanup and current-case recheck',async()=>{
 const model=await readyContinuationModel();const result=await model.task;assert.equal(result.kind,'first-native-leader-prefunding-ready');assert.equal(result.financialAuthority,false);assert.equal(model.state.readyCompleted,true);assert.equal(model.state.password,'');assert.ok(model.archive.every(byte=>byte===0));assert.equal(model.state.closed,false);
});

async function economicFixture(economics){
 const f=fixtureModel({economics});f.api.prepareNativeFirstLeaderEntry();for(let n=0;n<3;n++){f.click();await flush();}f.click();await flush();f.connect();for(let n=0;n<2;n++){f.click();await flush();}f.bid();for(let n=0;n<5;n++){f.click();await flush();}f.msg3();for(let n=0;n<8;n++){f.click();await flush();}assert.equal(f.api.nativeFirstLeaderView().phase,'file-verified');return f;
}
const economicMetadata=()=>({schema:1,tag:'leader-settlement',session32:'a'.repeat(64),unsignedLockTxid:'b'.repeat(64),fundingObserved:false,effects:[{kind:'msg4',state:'prepared',attempts:0}]});
test('actual retained fixture never funds before trusted verified-file action and never resets its funding latch',async()=>{
 let funded=0,retried=0;const metadata=economicMetadata(),f=await economicFixture({metadata:()=>JSON.stringify(metadata),fundLock:async()=>{funded++;return{ok:false,txid:''};},retryFundingIntent:async()=>{retried++;return{ok:true,txid:metadata.unsignedLockTxid};}});
 assert.equal(funded,0);assert.throws(()=>f.api.prepareFirstLeaderEconomicAction('observe-wow','c'.repeat(64)));f.api.prepareFirstLeaderEconomicAction('fund');assert.equal(funded,0);f.click();await flush();
 assert.equal(funded,1);const unknown=f.api.firstNativeLeaderEconomicView();assert.equal(unknown.funding.state,'unknown');assert.equal(unknown.nativeFundingObserved,false);assert.throws(()=>f.api.prepareFirstLeaderEconomicAction('fund'));
 f.api.prepareFirstLeaderEconomicAction('retry-funding');f.click();await flush();assert.equal(retried,1);assert.equal(funded,1);assert.equal(f.api.firstNativeLeaderEconomicView().funding.state,'submitted');assert.equal(f.api.firstNativeLeaderEconomicView().nativeFundingObserved,false);await f.api.closeNativeFirstLeaderEntry();
});
test('actual settlement controls dispatch exact native methods and reject invalid deposit candidates before calls',async()=>{
 const calls=[],metadata=economicMetadata(),f=await economicFixture({metadata:()=>JSON.stringify(metadata),fundLock:async()=>({ok:true,txid:metadata.unsignedLockTxid}),publishMsg4:async retry=>{calls.push(['msg4',retry]);},observeWowDeposit:async id=>{calls.push(['observe',id]);},releaseMsg5:async retry=>{calls.push(['msg5',retry]);},prepareWowSweep:async()=>{calls.push(['prepare']);},publishRecovery:async(kind,retry)=>{calls.push([kind,retry]);}});
 f.api.prepareFirstLeaderEconomicAction('fund');f.click();await flush();assert.throws(()=>f.api.prepareFirstLeaderEconomicAction('observe-wow','invalid'));assert.equal(calls.length,0);
 for(const action of ['publish-msg4','retry-msg4','observe-wow','release-msg5','retry-msg5','prepare-wow-sweep','wow-sweep','retry-wow-sweep','refund','retry-refund','refund-spend','retry-refund-spend']){f.api.prepareFirstLeaderEconomicAction(action,action==='observe-wow'?'c'.repeat(64):undefined);f.click();await flush();}
 assert.deepEqual(calls,[['msg4',false],['msg4',true],['observe','c'.repeat(64)],['msg5',false],['msg5',true],['prepare'],['wow-sweep',false],['wow-sweep',true],['refund',false],['refund',true],['refund-spend',false],['refund-spend',true]]);await f.api.closeNativeFirstLeaderEntry();
});
test('economic trusted gesture rejects invocation and retirement joins a late funding result',async()=>{
 let funded=0;const metadata=economicMetadata(),untrusted=await economicFixture({fundLock:async()=>{funded++;return {ok:true,txid:metadata.unsignedLockTxid};}});untrusted.api.prepareFirstLeaderEconomicAction('fund');untrusted.click(false);await flush();assert.equal(funded,0);await assert.rejects(untrusted.api.closeNativeFirstLeaderEntry());
 let release;const f=await economicFixture({metadata:()=>JSON.stringify(metadata),fundLock:()=>new Promise(resolve=>{release=resolve;})});f.api.prepareFirstLeaderEconomicAction('fund');f.click();await flush();let retired=false;const closing=f.api.closeNativeFirstLeaderEntry();void closing.then(()=>retired=true,()=>retired=true);await flush();assert.equal(retired,false);release({ok:true,txid:metadata.unsignedLockTxid});await assert.rejects(closing);assert.equal(f.counts().closes,1);assert.equal(f.counts().locks,1);assert.throws(()=>f.api.prepareFirstLeaderEconomicAction('fund'));
});
test('funded routes are exact-case and selected-dialect only, with no query or alternate backend',()=>{
 const {pageRouteAllowed}=actual(['pageRouteAllowed'],{URL}),origin='chrome-extension://fixed';const make=dialect=>({fundedSelected:true,recovery:{},inventory:{bytes:new Map()},policy:{backend:{url:'https://backend.invalid/api/v1',dialect}}});
 for(const dialect of ['namespaced','flat']){const saved=make(dialect),base=saved.policy.backend.url;const allowed=dialect==='namespaced'?['/wallet/utxo/broadcast','/wallet/lws/random_outs','/wallet/lws/submit_tx','/wallet/lws/wow_evidence']:['/wallet/broadcast','/wallet/lws/decoys','/wallet/lws/submit'];for(const path of allowed){assert.equal(pageRouteAllowed(base+path,'POST',saved,origin),true);assert.equal(pageRouteAllowed(base+path+'?changed=1','POST',saved,origin),false);assert.equal(pageRouteAllowed(base+path,'POST',{...saved,fundedSelected:false},origin),false);assert.equal(pageRouteAllowed('https://foreign.invalid/api/v1'+path,'POST',saved,origin),false);}const other=dialect==='namespaced'?'/wallet/broadcast':'/wallet/utxo/broadcast';assert.equal(pageRouteAllowed(base+other,'POST',saved,origin),false);}
});
test('public economic projection never treats submission as confirmation or admits malformed native metadata',()=>{
 const {economicView}=actual(['economicView','closed'],{need:(ok,cause)=>assert.ok(ok,cause),hex:v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)});const value={schema:1,kind:'first-native-leader-economic',session32:'a'.repeat(64),lockTransaction32:'b'.repeat(64),fundingAttempted:true,funding:{state:'submitted',transaction32:'b'.repeat(64)},nativeFundingObserved:false,effects:[{kind:'msg5',state:'unknown',attempts:1}]};assert.equal(economicView(value).nativeFundingObserved,false);for(const bad of [{...value,confirmed:true},{...value,funding:{...value.funding,transaction32:'c'.repeat(64)}},{...value,effects:[...value.effects,...value.effects]},{...value,effects:[{kind:'wow-sweep',state:'healthy',attempts:0}]}])assert.throws(()=>economicView(bad));
});
test('owned funded continuation retains exact case after Ready and cancellation never opens funded routing',async()=>{
 for(const canceled of [false,true]){const ref={},state={closed:false,failed:false,saved:{recovery:{},policy:{backend:{dialect:'namespaced'}}},password:'public-inert-password'},cases=new WeakMap([[ref,state]]);let ready=0,closedCount=0;const calls=[];const {continueFirstNativeLeaderFunded}=actual(['continueFirstNativeLeaderFunded'],{cases,need:(ok,cause)=>assert.ok(ok,cause),continueFirstNativeLeaderReady:async actual=>{assert.equal(actual,ref);ready++;state.readyCompleted=true;if(canceled)state.closed=true;},trustedEconomicAction:async(...args)=>{assert.equal(args[0],state);calls.push(args.slice(1));return 'public';},hex:v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v),closeCase:async()=>{closedCount++;state.closed=true;state.password='';},firstFailure:(state,error)=>{state.failed=true;state.password='';},caseFailure:()=>Error('refused')});
 if(canceled){await assert.rejects(continueFirstNativeLeaderFunded(ref));assert.notEqual(state.saved.fundedSelected,true);assert.equal(state.password,'');continue;}
 const owner=await continueFirstNativeLeaderFunded(ref);assert.equal(ready,1);assert.equal(state.saved.fundedSelected,true);assert.equal(state.password,'public-inert-password');await owner.fundLock();await owner.retryFundingIntent();await owner.publishRecovery('refund-spend',true);assert.deepEqual(calls,[['fund'],['retry-funding'],['retry-refund-spend']]);assert.throws(()=>owner.publishRecovery('not-a-native-effect'));await assert.rejects(continueFirstNativeLeaderFunded(ref));await owner.close();assert.equal(closedCount,1);assert.equal(state.password,'');
 }
});
test('economic action cancellation during a held password readiness check never fills or confirms',async()=>{
 let release,filled=0,confirmed=0;const state={closed:false,failed:false,pending:new Set(),password:'public-inert-password',saved:{policy:{proposal:{deadline:String(Math.floor(Date.now()/1000)+600)}}}};
 const need=ok=>{if(!ok)throw Error('canceled');};let clicked=false;
 state.page={evaluate:async()=>({ok:true,value:{phase:'economic-action-ready'}}),getByTestId(id){return {click:async()=>{if(id==='first-native-leader-economic')clicked=true;if(id==='operation-password-confirm')confirmed++;},isVisible:async()=>true,evaluate:async()=>id==='settlement-approve'?'Fund P2P swap':'Fund the approved LTC/WOW swap.',isEditable:()=>new Promise(resolve=>{release=resolve;}),fill:async()=>{filled++;}};}};
 const {trustedEconomicAction}=actual(['own','active','casePassword','trustedEconomicAction'],{need,verifyPrepared:async()=>{},entryView:x=>x,entryRefusal:()=>Error('entry'),fixture:async()=>({phase:'economic-running',busy:true}),economicPrompts:{fund:['Fund P2P swap','Fund the approved LTC/WOW swap.']},delay:()=>Promise.resolve(),Date,firstFailure:state=>{state.failed=true;state.password='';},closeCase:async()=>{state.closed=true;state.password='';},caseFailure:()=>Error('canceled')});
 const task=trustedEconomicAction(state,'fund');while(!release)await flush();assert.equal(clicked,true);state.closed=true;release(true);await assert.rejects(task);assert.equal(filled,0);assert.equal(confirmed,0);assert.equal(state.password,'');assert.equal(state.economicBusy,false);
});
test('owned monitoring joins a held observation on close and retires on an unknown observation failure',async()=>{
 for(const failing of [false,true]){const ref={},state={closed:false,failed:false,pending:new Set(),economicIdentity:{},saved:{recovery:{},policy:{backend:{dialect:'namespaced'}}},password:'public-inert-password'},cases=new WeakMap([[ref,state]]);let release,closing,started=false,retired=false;
 const closeCase=state=>closing??=(async()=>{state.closed=true;state.password='';while(state.pending.size)await Promise.allSettled([...state.pending]);retired=true;})();
 const {continueFirstNativeLeaderFunded}=actual(['own','active','continueFirstNativeLeaderFunded'],{cases,need:ok=>{if(!ok)throw Error('refused');},continueFirstNativeLeaderReady:async()=>{state.readyCompleted=true;},economicReceipt:async()=>{started=true;if(failing)throw Error('unavailable observation');await new Promise(resolve=>{release=resolve;});},delay:()=>Promise.resolve(),closeCase,firstFailure:state=>{state.failed=true;state.password='';},caseFailure:()=>Error('refused')});
 const owner=await continueFirstNativeLeaderFunded(ref),monitor=owner.monitor();void monitor.catch(()=>{});while(!started)await flush();assert.throws(()=>owner.monitor());
 if(failing){await assert.rejects(monitor);await flush();assert.equal(state.failed,true);assert.equal(retired,true);}
 else{const close=owner.close();await flush();assert.equal(retired,false);release();await close;await assert.rejects(monitor);assert.equal(retired,true);assert.equal(state.failed,false);}
 assert.equal(state.password,'');assert.equal(state.pending.size,0);
 }
});

test('flat funded continuation refuses before claim, Ready, route changes or private password retention',async()=>{
 const ref={},state={closed:false,failed:false,saved:{recovery:{},policy:{backend:{dialect:'flat'}}},password:''},cases=new WeakMap([[ref,state]]);let ready=0,closed=0;
 const {continueFirstNativeLeaderFunded}=actual(['continueFirstNativeLeaderFunded'],{cases,need:(ok,cause)=>{if(!ok)throw Error(cause);},continueFirstNativeLeaderReady:async()=>{ready++;},closeCase:async()=>{closed++;}});
 await assert.rejects(continueFirstNativeLeaderFunded(ref),/policy-unavailable/);assert.equal(ready,0);assert.equal(closed,0);assert.equal(state.password,'');assert.equal(state.fundedClaimed,undefined);assert.equal(state.readyClaimed,undefined);assert.equal(state.saved.fundedSelected,undefined);assert.equal(state.closed,false);
});
