import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,readdir,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {nativeWalletBundle} from './basicswap-browser-builders.mjs';
import {activateMakerIoQualification,listenMakerQualification,makerQualificationOrigin,nativeMakerPrivateBindings,makerWowFixturePolicy} from './basicswap-native-maker-session.mjs';
import {admit,admitExports,allowedRequest,main,chromiumFocusArguments,ownedChromiumEndpoint,withChromiumNativeFocus,createOwnedGroupObserver,chromiumCleanupCause,sameOwnedChromiumProfile,retireChromiumResources,settleOwnedChromium} from './basicswap-native-maker-session.mjs';

test('synthetic maker bundle closes inherited ordinary WOW enrollment and production without changing shipping source',async()=>{
 const root=fileURLToPath(new URL('../../../',import.meta.url)).replace(/\/$/,'');
 const fixture=await makerWowFixturePolicy(root);let load;
 fixture.plugin.setup({onLoad(options,callback){load=async path=>{assert.ok(options.filter.test(path));return callback({path});};}});
 const values=new Map();
 for(const record of fixture.provenance){
  const path=join(root,record.path),before=await readFile(path,'utf8'),projected=await load(path);
  const flag=source=>{const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true);let result;for(const statement of tree.statements)if(ts.isVariableStatement(statement))for(const binding of statement.declarationList.declarations)if(ts.isIdentifier(binding.name)&&record.names.includes(binding.name.text)){assert.equal(result,undefined);result=binding.initializer.kind===ts.SyntaxKind.TrueKeyword;}assert.notEqual(result,undefined);return result;};
  assert.equal(flag(before),true);assert.equal(flag(projected.contents),false);assert.equal(await readFile(path,'utf8'),before);
  assert.equal(record.syntheticOnly,true);assert.equal(record.financialAuthority,false);values.set(record.names[0],flag(projected.contents));
 }
 const owner=await readFile(join(root,'packages/extension/src/popup/protocol-owner.tsx'),'utf8'),tree=ts.createSourceFile('owner.tsx',owner,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let predicate;
 const visit=node=>{if(ts.isFunctionDeclaration(node)&&node.name?.text==='createJournal'){const find=value=>{if(ts.isVariableDeclaration(value)&&ts.isIdentifier(value.name)&&value.name.text==='ordinaryEnrollment')predicate=value.initializer;ts.forEachChild(value,find);};find(node);}};tree.statements.forEach(visit);assert.ok(predicate);
 const enroll=new Function('trade','firstCase','LTC_SPEND_LEDGER_INSTALLATION_ENABLED','WOW_SPEND_LEDGER_INSTALLATION_ENABLED','return '+predicate.getText(tree));
 assert.equal(enroll(true,undefined,true,values.get('WOW_SPEND_LEDGER_INSTALLATION_ENABLED')),false);
 assert.equal(values.get('WOW_ORDINARY_OPERATION_PRODUCER_ENABLED'),false);
 await assert.rejects(load(join(root,'foreign/wow-spend-ledger.ts')));
});

test('reviewed maker bindings resolve before the closed fallback while other private imports refuse',async()=>{
 const root=await mkdtemp(join(tmpdir(),'native-maker-private-bindings-'));
 try{
  const host=join(root,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts');
  const owner=join(root,'packages/extension/src/popup/protocol-owner.tsx');
  for(const [path,binding]of [[host,'host'],[owner,'owner']]){
   await mkdir(join(path,'..'),{recursive:true});await writeFile(path,`export const binding=${JSON.stringify(binding)};export const identity={};`);
  }
  const options={absWorkingDir:root,bundle:true,write:false,metafile:true,format:'esm',platform:'browser',logLevel:'silent',
   alias:{'@smirk/internal/protocol-bridge-host':host,'@smirk/internal/protocol-owner':owner},plugins:[nativeMakerPrivateBindings(root)]};
  const result=await nativeWalletBundle(root,{...options,stdin:{sourcefile:join(root,'entry.ts'),contents:"export {binding as host,identity as sourceIdentity} from '@smirk/internal/protocol-bridge-host'; export {binding as owner} from '@smirk/internal/protocol-owner'; export {identity as distIdentity} from './packages/core/dist/swaps/basicswap/protocol-bridge-host.js';",loader:'ts',resolveDir:root}});
  const module=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
  assert.equal(module.host,'host');assert.equal(module.owner,'owner');assert.equal(module.sourceIdentity,module.distIdentity,'Direct dist imports must retain the same source module identity');
  assert.ok(!Object.keys(result.metafile.inputs).some(path=>path.includes('/core/dist/')));
  await assert.rejects(nativeWalletBundle(root,{...options,stdin:{contents:"import '@smirk/internal/unreviewed-fixture-module';",loader:'ts',resolveDir:root}}));
 }finally{await rm(root,{recursive:true,force:true});}
});

// Execute the actual private stop handler with inert process/clock observations.
// This tests shutdown ordering without launching a browser or signalling a process.
async function ownedStopHarness({probe = () => false, signal = () => {}, alreadyClosed = false} = {}) {
 const source = ts.createSourceFile('maker-session.mjs', await readFile(new URL('./basicswap-native-maker-session.mjs', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
 let owner, handler;
 for (const node of source.statements) if (ts.isFunctionDeclaration(node) && node.name?.text === 'withChromiumNativeFocus') owner = node;
 assert.ok(owner, 'Actual focus owner must be selected');
 const visit = node => {
  if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'stopOwnedProcess') { assert.equal(handler, undefined, 'Ambiguous actual stop handler'); handler = node.initializer; }
  ts.forEachChild(node, visit);
 };
 visit(owner); assert.ok(handler && ts.isArrowFunction(handler));
 const child = new EventEmitter(); child.pid = 12345;
 let closed = alreadyClosed, now = 0, timer, probes = 0; const signals = [];
 const childClose = alreadyClosed ? Promise.resolve() : new Promise(resolve => child.once('close', () => { closed = true; resolve(); }));
 const ownedGroup = createOwnedGroupObserver(() => { probes++; return probe(); });
 const bindings = {child, childClose, ownedGroup, directTerminal: () => closed,
  setTimeout: (resolve, milliseconds) => { assert.equal(timer, undefined); timer = {resolve, milliseconds}; return timer; },
  clearTimeout: value => { if (value === timer) timer = undefined; },
  performance: {now: () => now}, delay: async milliseconds => { now += milliseconds; },
  process: {kill: (pid, name) => { assert.equal(pid, -child.pid); signals.push({name, at: now}); signal(name, child); }},
  chromiumCleanupCause, cleanupDataProperty: (value, key) => ({value: Object.getOwnPropertyDescriptor(value, key)?.value})};
 const stop = new Function(...Object.keys(bindings), 'return (' + handler.getText(source) + ');')(...Object.values(bindings));
 return {stop, child, signals, get probes() { return probes; }, get timer() { return timer; },
  expireGrace() { assert.ok(timer); const pending = timer; now += pending.milliseconds; pending.resolve(); }};
}
test('actual stop handler waits for direct child close before its first group observation', async () => {
 const h = await ownedStopHarness(); const pending = h.stop();
 assert.equal(h.probes, 0); assert.deepEqual(h.signals, []); assert.equal(h.timer.milliseconds, 2000);
 h.child.emit('close', 0, null); const result = await pending;
 assert.equal(result.directChildTerminal, true); assert.equal(result.groupAbsent, true);
 assert.equal(h.timer, undefined); assert.deepEqual(h.signals, []);
});
test('actual stop handler keeps post-grace EPERM unknown even if a later probe reports absence', async () => {
 let first = true;
 const h = await ownedStopHarness({probe: () => { if (first) { first = false; throw Object.assign(new Error('Synthetic permission refusal'), {code: 'EPERM'}); } return false; }});
 const pending = h.stop(); assert.equal(h.probes, 0); h.expireGrace();
 const result = await pending;
 assert.equal(result.groupAbsent, false); assert.equal(result.groupIdentity, 'unknown');
 assert.equal(result.directChildTerminal, false); assert.ok(result.notes.some(note => note.code === 'EPERM'));
 assert.deepEqual(h.signals, []);
});
test('actual stop handler uses the existing bounded signal fallback only after natural-close grace', async () => {
 let present = true;
 const h = await ownedStopHarness({probe: () => present, signal: (name, child) => { assert.equal(name, 'SIGTERM'); present = false; child.emit('close', 0, null); }});
 const pending = h.stop(); assert.equal(h.probes, 0); h.expireGrace();
 const result = await pending;
 assert.equal(result.groupAbsent, true); assert.equal(result.directChildTerminal, true);
 assert.deepEqual(h.signals, [{name: 'SIGTERM', at: 2000}]); assert.equal(h.timer, undefined);
});
test('actual stop handler does not extend the existing TERM and KILL polling budgets', async () => {
 const h = await ownedStopHarness({probe: () => true}); const pending = h.stop(); h.expireGrace();
 const result = await pending;
 assert.deepEqual(h.signals, [{name: 'SIGTERM', at: 2000}, {name: 'SIGKILL', at: 4000}]);
 assert.equal(result.groupAbsent, false); assert.equal(result.directChildTerminal, false);
});
test('already-closed child skips grace and reappeared group still cannot regain signal authority', async () => {
 const natural = await ownedStopHarness({alreadyClosed: true});
 assert.equal((await natural.stop()).groupAbsent, true); assert.equal(natural.timer, undefined); assert.deepEqual(natural.signals, []);
 let first = true; const h = await ownedStopHarness({probe: () => { const value = !first; first = false; return value; }});
 const pending = h.stop(); h.expireGrace(); const result = await pending;
 assert.equal(result.groupAbsent, false); assert.equal(result.groupIdentity, 'reappeared-unproved'); assert.deepEqual(h.signals, []);
});

async function savedContext(browser) {
 const source=ts.createSourceFile('maker-session.mjs',await readFile(new URL('./basicswap-native-maker-session.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const node=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='createReadySavedFileContext');assert.ok(node);
 return new Function(node.getText(source)+';return createReadySavedFileContext;')()(browser);
}
test('saved-file public context owns driver download policy and closes exactly once',async()=>{
 const commands=[];let closed=0;
 const context={async close(){closed++;}};
 const owner=await savedContext({async newContext(options){commands.push(options);return context;},newBrowserCDPSession(){throw Error('Attached policy must not be used');}});
 assert.equal(await owner.ready,context);const closing=owner.close();assert.equal(owner.close(),closing);await closing;
 assert.deepEqual(commands,[{acceptDownloads:true,serviceWorkers:'block'}]);assert.equal(closed,1);assert.equal(owner.retired(),true);
});
test('late public context acquisition stays owned until close and cannot escape ready',async()=>{
 let resolve,closes=0;const owner=await savedContext({newContext:()=>new Promise(done=>{resolve=done;})});
 const ready=owner.ready;void ready.catch(()=>{});let finished=false;const closing=owner.close();void closing.then(()=>{finished=true;});await Promise.resolve();assert.equal(finished,false);assert.equal(owner.retired(),false);
 resolve({close:async()=>{closes++;}});await assert.rejects(ready);await closing;assert.equal(closes,1);assert.equal(owner.retired(),true);
});
test('context close refusal stays unknown even for falsy rejection',async()=>{
 const owner=await savedContext({newContext:async()=>({close:async()=>{throw undefined;}})});await owner.ready;
 let caught=false;try{await owner.close();}catch(error){caught=true;assert.equal(error,undefined);}assert.equal(caught,true);assert.equal(owner.retired(),false);await assert.rejects(owner.close());
});

test('actual connect call declares the spawned saved-file browser local and leaves other callers unchanged',async()=>{
 const source=ts.createSourceFile('maker-session.mjs',await readFile(new URL('./basicswap-native-maker-session.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let call;
 const visit=node=>{if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==='connectOverCDP')call=node;ts.forEachChild(node,visit);};visit(source);assert.ok(call);
 const actual=new Function('chromium','endpoint','savedFile','return '+call.getText(source));
 const seen=[];const chromium={connectOverCDP:(...args)=>seen.push(args)};
 actual(chromium,'ws://127.0.0.1:3000/devtools/browser/owned',undefined);actual(chromium,'ws://127.0.0.1:3000/devtools/browser/owned',{directory:'/owned/new-case/browser-downloads'});
 assert.equal(seen[0][1].noDefaults,true);assert.equal(seen[0][1].timeout,10000);assert.equal(Object.hasOwn(seen[0][1],'isLocal'),false);assert.equal(Object.hasOwn(seen[0][1],'artifactsDir'),false);assert.equal(seen[1][1].isLocal,true);assert.equal(seen[1][1].noDefaults,true);assert.equal(seen[1][1].timeout,seen[0][1].timeout);assert.equal(seen[1][1].artifactsDir,'/owned/new-case/browser-downloads');
});

async function savedWorkRetirementModel({joinTimeout=false,profileAbsent=false}={}) {
 const source=ts.createSourceFile('maker-session.mjs',await readFile(new URL('./basicswap-native-maker-session.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const own=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='ownReadySavedFileWork');assert.ok(own);let retirement;
 const visit=node=>{if(ts.isPropertyAssignment(node)&&node.name.getText(source)==='retireProfile')retirement=node.initializer;ts.forEachChild(node,visit);};visit(source);assert.ok(retirement);
 const saved={retirements:new Set(),retirementFailures:[],controller:new AbortController(),finished:false};
 const registry=new WeakMap([[saved.controller.signal,saved]]);const tracking=source.statements.filter(node=>ts.isFunctionDeclaration(node)&&['forgetReadySavedFileSignal','trackReadyBackupSavedFileRetirement'].includes(node.name?.text)).map(node=>node.getText(source).replace(/^export /,'' )).join('\n');
 const track=new Function('readySavedFileSignalOwners',tracking+';return trackReadyBackupSavedFileRetirement;')(registry);
 const register=terminal=>track(saved.controller.signal,terminal);
 const retained=new Set(),factory=new Function('retainedReadySavedFileWork',own.getText(source)+';return ownReadySavedFileWork;')(retained);let release;const work=factory(()=>new Promise(resolve=>{release=resolve;}));const order=[];
 const original={directory:true,symbolicLink:false,device:'1',inode:'2',birthNs:'3'};let present=!profileAbsent;
 const retire=new Function('savedFile','savedContextOwner','savedFileWork','deadline','identity','lstat','profile','original','sameOwnedChromiumProfile','rm','chromiumCleanupCause','return '+retirement.getText(source))(saved,undefined,work,async fn=>{order.push('join');if(joinTimeout)throw Error('Inert join timeout');return fn();},()=>original,async()=>{if(!present)throw Object.assign(new Error('Absent'),{code:'ENOENT'});return{};},'/owned/new-profile',original,sameOwnedChromiumProfile,async()=>{order.push('remove');present=false;},chromiumCleanupCause);
 return{work,retained,retire,release,order,saved,register};
}
test('saved-only callback survives its race and must join after browser retirement before profile removal',async()=>{
 const model=await savedWorkRetirementModel();assert.equal(model.retained.size,1);model.order.push('browser-retired');let completed=false;const retirement=model.retire(true).then(value=>{completed=true;return value;});await Promise.resolve();assert.equal(completed,false);assert.deepEqual(model.order,['browser-retired','join']);model.release();const result=await retirement;assert.equal(result.state,'absent');assert.deepEqual(model.order,['browser-retired','join','remove']);assert.equal(model.work.terminal,true);assert.equal(model.retained.size,0);
});
test('unknown saved callback terminal retains profile and cannot report successful retirement',async()=>{
 const model=await savedWorkRetirementModel({joinTimeout:true,profileAbsent:true});const result=await model.retire(true);assert.equal(result.state,'saved-file-terminal-unknown');assert.equal(result.removalAttempted,false);assert.equal(model.retained.size,1);assert.equal(model.work.terminal,false);model.release();await model.work.task;assert.equal(model.retained.size,0);
});

test('a raced interaction close remains registered after the callback ends and blocks profile retirement',async()=>{
 const model=await savedWorkRetirementModel();let finish;const closing=new Promise(resolve=>{finish=resolve;});assert.equal(model.register(closing),closing);model.release();await model.work.task;assert.equal(model.work.terminal,true);
 model.order.push('browser-retired');let done=false;const retirement=model.retire(true).then(value=>{done=true;return value;});await Promise.resolve();assert.equal(done,false);assert.equal(model.saved.retirements.size,1);assert.equal(model.order.includes('remove'),false);finish();assert.equal((await retirement).state,'absent');assert.equal(model.saved.retirements.size,0);
});
test('late never-terminal close or its rejection prevents success even with a completed callback',async()=>{
 const model=await savedWorkRetirementModel({joinTimeout:true});model.release();await model.work.task;let fail;const terminal=new Promise((_,reject)=>{fail=reject;});model.register(terminal);
 const result=await model.retire(true);assert.equal(result.state,'saved-file-terminal-unknown');assert.equal(result.removalAttempted,false);fail(undefined);await terminal.catch(()=>{});assert.deepEqual(model.saved.retirementFailures,[undefined]);assert.equal((await model.retire(true)).state,'saved-file-terminal-unknown');
 const {trackReadyBackupSavedFileRetirement}=await import('./basicswap-native-maker-session.mjs');assert.throws(()=>trackReadyBackupSavedFileRetirement(new AbortController().signal,Promise.resolve()));
});

async function focusPageModel({hold=false,sendFailure=false,detachFailure=false}={}) {
 const source=ts.createSourceFile('maker-session.mjs',await readFile(new URL('./basicswap-native-maker-session.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const node=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='prepareReadyBackupSavedFilePage');assert.ok(node);
 const controller=new AbortController(),saved={controller,retirements:new Set(),retirementFailures:[],finished:false,expired:false},order=[];let release;
 const session={async send(...args){order.push(['send',...args]);if(sendFailure)throw undefined;},async detach(){order.push(['detach']);if(detachFailure)throw false;}};
 const page={context:()=>context};const context={pages:()=>[page],newCDPSession(actual){assert.equal(actual,page);assert.equal(saved.retirements.size,1);order.push(['acquire']);return hold?new Promise(resolve=>{release=()=>resolve(session);}):Promise.resolve(session);}};saved.context=context;
 const registry=new WeakMap([[controller.signal,saved]]);
 const tracking=source.statements.filter(node=>ts.isFunctionDeclaration(node)&&['forgetReadySavedFileSignal','trackReadyBackupSavedFileRetirement'].includes(node.name?.text)).map(node=>node.getText(source).replace(/^export /,'')).join('\n');
 const prepare=new Function('readySavedFileSignalOwners',tracking+'\n'+node.getText(source).replace(/^export /,'')+';return prepareReadyBackupSavedFilePage;')(registry);
 let body;const visit=item=>{if(ts.isPropertyAssignment(item)&&item.name.getText(source)==='retireProfile')body=item.initializer;ts.forEachChild(item,visit);};visit(source);assert.ok(body);
 const original={directory:true,symbolicLink:false,device:'1',inode:'2',birthNs:'3'};let present=true;
 const retire=new Function('savedFile','savedContextOwner','savedFileWork','deadline','identity','lstat','profile','original','sameOwnedChromiumProfile','rm','chromiumCleanupCause','return '+body.getText(source))(saved,{retired:()=>true},{task:Promise.resolve(),terminal:true},fn=>fn(),()=>original,async()=>{if(!present)throw Object.assign(new Error('Absent'),{code:'ENOENT'});return{};},'/owned/focus-profile',original,sameOwnedChromiumProfile,async()=>{present=false;},chromiumCleanupCause);
 return{prepare,page,saved,controller,order,retire,release:()=>release?.()};
}
test('owned focus preparation registers before public acquisition and sends only DOM focus=false',async()=>{
 const model=await focusPageModel();await model.prepare(model.page,model.controller.signal);
 assert.deepEqual(model.order,[['acquire'],['send','Emulation.setFocusEmulationEnabled',{enabled:false}],['detach']]);assert.equal(model.saved.retirements.size,0);
 let reads=0;const hostile=new Proxy({},{get(){reads++;throw undefined;}});assert.throws(()=>model.prepare(hostile,new AbortController().signal));assert.equal(reads,0);
});
test('late page session is detached after cancellation and cannot send emulation work',async()=>{
 const model=await focusPageModel({hold:true});const task=model.prepare(model.page,model.controller.signal);void task.catch(()=>{});await Promise.resolve();model.controller.abort();let terminal=false;void task.finally(()=>{terminal=true;}).catch(()=>{});await Promise.resolve();assert.equal(terminal,false);assert.equal(model.saved.retirements.size,1);model.release();await assert.rejects(task);assert.deepEqual(model.order,[['acquire'],['detach']]);assert.equal(model.saved.retirements.size,0);assert.deepEqual(model.saved.retirementFailures,[]);assert.equal((await model.retire(true)).state,'absent');
});
test('focus session preserves falsy command primary and separately retains detach failure',async()=>{
 const model=await focusPageModel({sendFailure:true,detachFailure:true});let caught=false;try{await model.prepare(model.page,model.controller.signal);}catch(error){caught=true;assert.equal(error,undefined);}assert(caught);assert.deepEqual(model.saved.retirementFailures,[false]);assert.equal(model.order.at(-1)[0],'detach');assert.equal((await model.retire(true)).state,'saved-file-terminal-unknown');
});
test('actual saved context retirement attempts Browser.close even when context close fails',async()=>{
 const source=ts.createSourceFile('maker-session.mjs',await readFile(new URL('./basicswap-native-maker-session.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let body;
 const visit=node=>{if(ts.isPropertyAssignment(node)&&node.name.getText(source)==='closeCdp')body=node.initializer;ts.forEachChild(node,visit);};visit(source);assert.ok(body);
 const order=[];const close=new Function('savedFile','savedContextOwner','browser','deadline','return '+body.getText(source))(true,{async close(){order.push('context');throw undefined;}},{async newBrowserCDPSession(){order.push('browser-session');return{async send(method){order.push(method);}};}},async fn=>fn());
 await assert.rejects(close(),error=>error instanceof AggregateError&&error.errors[0]===undefined);assert.deepEqual(order,['context','browser-session','Browser.close']);
});

test('actual tracker joins rejected focus work without reporting cleanup failure when detach succeeded',async()=>{
 const model=await focusPageModel({sendFailure:true});let caught=false;try{await model.prepare(model.page,model.controller.signal);}catch(error){caught=true;assert.equal(error,undefined);}assert(caught);
 assert.deepEqual(model.saved.retirementFailures,[]);assert.equal(model.saved.retirements.size,0);assert.equal((await model.retire(true)).state,'absent');
});
test('actual profile retirement waits for late focus acquisition and detached terminal after cancellation',async()=>{
 const model=await focusPageModel({hold:true});const work=model.prepare(model.page,model.controller.signal);void work.catch(()=>{});await Promise.resolve();model.controller.abort();let done=false;const closed=model.retire(true).then(value=>{done=true;return value;});await Promise.resolve();assert.equal(done,false);model.release();await assert.rejects(work);assert.equal((await closed).state,'absent');assert.deepEqual(model.saved.retirementFailures,[]);
});

test('installed upload routing keeps real pathname for local browser and serializes only remote payloads',async()=>{
 const {createRequire}=await import('node:module');const {dirname,resolve}=await import('node:path');const require=createRequire(import.meta.url);
 const root=dirname(require.resolve('playwright-core/package.json'));const source=await readFile(resolve(root,'lib/coreBundle.js'),'utf8');
 const start=source.indexOf('async function prepareFilesForUpload(');assert.ok(start>=0);const end=source.indexOf('\n}',start)+2;assert.ok(end>start);
 let reads=0;const actual=new Function('import_path12','assert','filesExceedUploadLimit','import_fs13','mime4',source.slice(start,end)+';return prepareFilesForUpload;')({default:{isAbsolute:value=>value.startsWith('/'),resolve:value=>value,basename:value=>value.split('/').at(-1)}},assert,async()=>false,{default:{promises:{readFile:async()=>{reads++;return Buffer.from('public inert bytes');},stat:async()=>({mtimeMs:1})}}},{getType:()=>null});
 const path='/owned/new-case/saved-recovery.smkr',params={localPaths:[path]},frame=local=>({attribution:{playwright:{options:{isClientCollocatedWithServer:true}}},_page:{browserContext:{_browser:{_isBrowserCollocatedWithServer:local}}}});
 const local=await actual(frame(true),params);assert.deepEqual(local.localPaths,[path]);assert.equal(local.filePayloads,undefined);assert.equal(reads,0);
 const remote=await actual(frame(false),params);assert.equal(remote.localPaths,undefined);assert.equal(remote.filePayloads[0].name,'saved-recovery.smkr');assert.equal(reads,1);
});

// Library imports complete before main() runs and cannot reveal a CLI import cycle.
test('actual maker CLI reaches missing-artifact admission without an entry-point import deadlock',async()=>{
 const root=await mkdtemp(join(tmpdir(),'native-maker-cli-admission-'));
 try{
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./basicswap-native-maker-session.mjs',import.meta.url)),
   '--pkg',join(root,'product'),'--peer-pkg',join(root,'peer'),'--wallet-pkg',join(root,'wallet'),'--out',join(root,'output'),'--browser','chromium'],
   {env:{PATH:process.env.PATH},encoding:'utf8',timeout:10000});
  assert.equal(result.error,undefined);assert.equal(result.signal,null);
  let admissionFailure;const {artifacts}=await import('./basicswap-protocol-owner.mjs');
  try{await artifacts(join(root,'peer'),join(root,'wallet'));}catch(error){admissionFailure=error;}
  assert.ok(admissionFailure instanceof Error);assert.equal(result.status,1,result.stderr);
  assert.ok(result.stderr.includes(admissionFailure.message),'CLI must report the actual artifact admission refusal');
  assert.deepEqual(await readdir(join(root,'output')),[],'No bundle, service or browser may start before artifact admission');
 }finally{await rm(root,{recursive:true,force:true});}
});

test('maker I/O projection binds only its named closed initializer to the actual owned loopback listener',async()=>{
 const server=createServer();try{
  const origin=await listenMakerQualification(server),source=await readFile(new URL('../../core/src/internal/native-leader-funding-qualification.ts',import.meta.url),'utf8');
  const configuration={schema:1,purpose:'synthetic-native-maker-io',origin,clientSourceCommit40:'a'.repeat(40),nativeSourceDigest32:'b'.repeat(64),productWasmDigest32:'c'.repeat(64),productGlueDigest32:'d'.repeat(64),walletWasmDigest32:'e'.repeat(64)};
  const projected=activateMakerIoQualification(source,configuration,server),{start,end}=projected.provenance.initializer;
  assert.equal(projected.source.slice(0,start),source.slice(0,start));assert.ok(projected.source.endsWith(source.slice(end)));assert.equal(projected.provenance.financialAuthority,false);
  for(const value of [{...configuration,purpose:'synthetic-native-follower-funding'},{...configuration,origin:'http://127.0.0.1:1'},{...configuration,productWasmDigest32:''}])assert.throws(()=>activateMakerIoQualification(source,value,server));
  assert.throws(()=>activateMakerIoQualification(projected.source,configuration,server));assert.throws(()=>makerQualificationOrigin({listening:true,address:()=>({address:'127.0.0.1',port:1234})}));
 }finally{await new Promise(resolve=>server.close(resolve));}assert.throws(()=>makerQualificationOrigin(server));
});
test('actual maker I/O constructor rejects foreign purposes, tokens, terms and backend before shared owner construction',async()=>{
 const ts=(await import('typescript')).default,source=await readFile(new URL('../../extension/src/popup/protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='createSyntheticMakerIoQualificationMaker');assert.ok(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace(/^export /m,'');
 let calls=0;const token=Object.freeze({}),wallet={},configuration={purpose:'synthetic-native-maker-io',origin:'http://127.0.0.1:1234'},backend={url:configuration.origin+'/api/v1'};
 const values={currentNativeLeaderFundingQualification:()=>configuration,walletKeystore:{getUnlocked:()=>wallet},WalletKeystore:{assertSyntheticLeaderCreation(value,owner,current){assert.equal(value,token);assert.equal(current,wallet);}},proposal:value=>value,clock:()=>1000000,AbortSignal,fail:cause=>{throw Error(cause);},api:{getBaseUrl:()=>backend.url,getWalletApiStyle:()=> 'namespaced'},createNativeMakerOwned:async()=>{calls++;return Object.freeze({kind:'modeled-shared-owner'});}};
 const factory=new Function(...Object.keys(values),code+';return createSyntheticMakerIoQualificationMaker;')(...Object.values(values));
 const fixture=await readFile(new URL('../fixtures/native-maker-session.ts',import.meta.url),'utf8'),declaration=fixture.match(/^export const makerSessionProposal=([^;\n]+);$/m);assert.ok(declaration);const p=runInNewContext('('+declaration[1]+')(1000)');const signal=new AbortController().signal,run=(t=token,terms=p)=>factory(t,terms,['ws://127.0.0.1:1234/relay'],'02'+'1'.repeat(64),signal);
 await run();assert.equal(calls,1);await assert.rejects(run({...token}));await assert.rejects(run(token,{...p,amount_from:'101001'}));
 configuration.purpose='synthetic-native-follower-funding';await assert.rejects(run());configuration.purpose='synthetic-native-maker-io';backend.url='http://127.0.0.1:1235/api/v1';await assert.rejects(run());assert.equal(calls,1);
});

test('closed public maker assertion refuses exposed handles even when their retirement throws',async()=>{
 const ts=(await import('typescript')).default,source=await readFile(new URL('../fixtures/native-maker-session.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='requireClosedMakerFactory');assert.ok(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace(/^export /m,'');
 const actual=new Function('check',code+';return requireClosedMakerFactory;')(value=>assert.ok(value));
 await actual(async()=>{throw Error('closed');});let retired=0;
 for(const fail of [false,true])await assert.rejects(actual(async()=>({async close(){retired++;if(fail)throw Error('retirement refused');}})));
 assert.equal(retired,2);
});

test('synthetic CONNECT and BID finish slow peer preparation before their bounded selected listener',async()=>{
 const source=await readFile(new URL('../fixtures/native-maker-session.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('maker.ts',source,ts.ScriptTarget.Latest,true);let statements;
 const visit=node=>{if(ts.isForStatement(node)&&node.initializer&&ts.isVariableDeclarationList(node.initializer)&&node.initializer.declarations.some(value=>ts.isIdentifier(value.name)&&value.name.text==='trade'))statements=[...node.statement.statements];ts.forEachChild(node,visit);};visit(tree);assert.ok(statements);
 const calls=(node,name,literal)=>{let found=false;const inspect=value=>{if(ts.isCallExpression(value)&&ts.isIdentifier(value.expression)&&value.expression.text===name&&(literal===undefined||value.arguments.some(arg=>ts.isStringLiteral(arg)&&arg.text===literal)))found=true;ts.forEachChild(value,inspect);};inspect(node);return found;};
 const declarationIndex=name=>statements.findIndex(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(value=>ts.isIdentifier(value.name)&&value.name.text===name));
 for(const stage of ['connect','bid'])for(const trade of [0,1]){
  const first=stage==='connect'?statements.findIndex(node=>calls(node,'foregroundPublicationChecks'))+1:statements.findIndex(node=>calls(node,'check','ack_not_published'))+1;
  const prepared=declarationIndex(stage==='connect'?'connect':'publicBid');assert.ok(first>0&&prepared>=first);
  const end=statements.findIndex((node,index)=>index>prepared&&ts.isExpressionStatement(node)&&ts.isAwaitExpression(node.expression)&&ts.isCallExpression(node.expression.expression)&&ts.isPropertyAccessExpression(node.expression.expression.expression)&&node.expression.expression.expression.name.text==='stopListening');assert.ok(end>prepared);
  const body=statements.slice(first,end+1).map(node=>node.getText(tree)).join('\n');
  const code=ts.transpileModule(`async function exercise(){${body}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  let clock=0,until=0,active=false,preparedCount=0,acquired=0,retired=0,injected;
  const batch=stage==='connect'?[new Uint8Array([1])]:Array.from({length:5},(_,i)=>new Uint8Array([i]));
  const maker={listen(){assert.equal(active,false);active=true;until=clock+30000;acquired++;},view(){return {connects:[{}],bids:injected?[{state:'complete-unverified'}]:[]};},async stopListening(){assert.equal(active,true);active=false;retired++;}};
  const context={trade,offer:new Uint8Array([2]),ack:new Uint8Array([3]),firstDigest:'public-fixture-digest',maker,Date,Array,Math,Uint8Array,
   check(value){assert.ok(value);},peerWire:value=>value,
   async foregroundListenerChecks(){assert.equal(active,true);active=false;retired++;},
   async peerJob(selectedTrade,kind){assert.equal(selectedTrade,trade);assert.equal(kind,stage);assert.equal(active,false,'peer work must not consume the selected listener lifetime');clock+=37195;preparedCount++;return stage==='connect'?batch[0]:batch;},
   async request(path){assert.equal(path,'/fixture/await-listener');assert.equal(active,true);assert.ok(clock<until);},
   async inject(wires){assert.equal(preparedCount,1);assert.equal(active,true);assert.ok(clock<until);injected=wires;},
   async wait(predicate){assert.ok(predicate());}};
  await runInNewContext(code+'\nexercise()',context);
  assert.equal(active,false);assert.equal(preparedCount,1);assert.equal(acquired,stage==='connect'&&trade===0?2:1);assert.equal(retired,acquired);
  const expected=stage==='connect'?[batch[0]]:[batch[4],batch[2],batch[3],batch[1],batch[1],batch[0]];
  assert.equal(injected.length,expected.length);injected.forEach((wire,index)=>assert.equal(wire,expected[index]));
 }
});
