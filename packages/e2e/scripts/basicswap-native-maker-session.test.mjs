import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import ts from 'typescript';
import {admit,admitExports,allowedRequest,main,chromiumFocusArguments,ownedChromiumEndpoint,withChromiumNativeFocus,createOwnedGroupObserver,chromiumCleanupCause,sameOwnedChromiumProfile,retireChromiumResources,settleOwnedChromium} from './basicswap-native-maker-session.mjs';
const base=join(tmpdir(),'native-maker-guard');
const args=browser=>['--pkg',join(base,'product'),'--peer-pkg',join(base,'peer'),'--wallet-pkg',join(base,'wallet'),'--out',join(base,'new-output'),'--browser',browser];
test('all artifact roles and exactly one supported browser must be explicit',()=>{
 for(const browser of ['chromium','firefox']){const result=admit(args(browser),{});assert.equal(result.browser,browser);assert.equal(result.peerPkg,join(base,'peer'));}
 for(const input of [[],args('webkit'),args('chromium').slice(0,8),[...args('chromium'),'--skip'],[...args('chromium'),'--video'],['--pkg','relative',...args('chromium').slice(2)]])assert.throws(()=>admit(input,{}));
 const wrong=args('chromium');wrong[2]='--fixture';assert.throws(()=>admit(wrong,{}));
});
test('normalized independent directories refuse aliases role reuse and output nesting',()=>{
 for(const [index,value] of [[1,base+'/../product'],[3,join(base,'product')],[5,join(base,'peer')],[7,join(base,'wallet','proof')],[7,base],[7,'/'],[7,join(base,'bad\0leaf')]]){
  const changed=args('chromium');changed[index]=value;assert.throws(()=>admit(changed,{}));
 }
});
test('debug and executable overrides cannot alter the owned ephemeral browser',()=>{
 for(const name of ['PWDEBUG','DEBUG','NODE_OPTIONS','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH'])assert.throws(()=>admit(args('chromium'),{[name]:randomUUID()}));
});
test('source evidence and fixture controls are restricted to the exact literal loopback origin',()=>{
 for(const origin of ['http://127.0.0.1:9100','http://[::1]:9100']){
  for(const path of ['/fixture/foreground-away','/fixture/foreground-back','/fixture/focus-target','/fixture/incoming','/fixture/await-listener','/counterparty_core_bg.wasm','/api/v1/wallet/utxo/ltc_evidence'])assert.equal(allowedRequest(origin+path,origin),true);
  for(const value of [origin+'/unknown',origin+'/?query=1',origin+'/#fragment',origin.replace(':9100',':9101')+'/'])assert.equal(allowedRequest(value,origin),false);
 }
 for(const origin of ['https://external.invalid','http://localhost:9100','https://127.0.0.1:9100'])assert.equal(allowedRequest(origin+'/',origin),false);
 const credentialed=new URL('http://127.0.0.1:9100/');credentialed.username=randomUUID();assert.equal(allowedRequest(credentialed.href,'http://127.0.0.1:9100'),false);
});
test('missing malformed or secret-bearing export observations cannot admit either role',()=>{
 for(const names of [null,[],['get_spend_key'],['recovery_pair'],['platformownedjournal_inspectPrivateKey'],[null]]){
  assert.throws(()=>admitExports(names,[]));assert.throws(()=>admitExports([],names));
 }
});
test('existing output is refused without touching artifacts dependencies or caller files',async()=>{
 const out=await mkdtemp(join(tmpdir(),'native-maker-output-')),marker=join(out,'marker');
 try{await writeFile(marker,'Owned output guard marker',{flag:'wx'});const input=args('chromium');input[7]=out;await assert.rejects(main(input,{}),error=>error.code==='EEXIST');assert.equal(await readFile(marker,'utf8'),'Owned output guard marker');}
 finally{await rm(out,{recursive:true,force:true});}
});

test('native-focus launch is confined to its new profile and literal loopback debugging',()=>{
 const profile=join(tmpdir(),'smirk-maker-focus-'+randomUUID());
 const values=chromiumFocusArguments(profile);
 assert.ok(values.includes('--headless'));assert.ok(values.includes('--disable-background-networking'));
 assert.ok(values.includes('--disable-extensions'));assert.ok(values.includes('--remote-debugging-address=127.0.0.1'));
 assert.ok(values.includes('--remote-debugging-port=0'));assert.ok(values.includes('--user-data-dir='+profile));
 assert.ok(!values.some(value=>/remote-allow-origins|ignore-certificate|disable-web-security|proxy-server/.test(value)));
 assert.ok(!values.includes('--remote-debugging-pipe'));
 for(const value of ['/',tmpdir(),profile+'/../foreign','relative',profile+'\0'])assert.throws(()=>chromiumFocusArguments(value));
});
test('owned CDP observations cannot supply foreign endpoints commands or unbounded payloads',()=>{
 assert.equal(ownedChromiumEndpoint('3210\n/devtools/browser/a1b2-c3\n'),'ws://127.0.0.1:3210/devtools/browser/a1b2-c3');
 for(const value of ['',null,'0\n/devtools/browser/a','65536\n/devtools/browser/a','3210\nws://external.invalid/a','3210\n/devtools/browser/a?x','3210\n/devtools/browser/a\nextra','x'.repeat(257)])assert.throws(()=>ownedChromiumEndpoint(value));
});
test('failed launcher setup removes only its new owned private profile and never invokes the case',async()=>{
 const before=new Set(await readdir(tmpdir()));let called=false;
 const cause=new Error('Synthetic installed executable refusal');
 await assert.rejects(withChromiumNativeFocus({executablePath(){
  throw cause;
 }},()=>{called=true;}),error=>error===cause);
 assert.equal(called,false);
 const added=(await readdir(tmpdir())).filter(name=>!before.has(name)&&name.startsWith('smirk-maker-focus-'));
 assert.deepEqual(added,[]);
});

test('failed spawn preserves its cause and retires signal handlers without entering the case',async()=>{
 const before=new Set(await readdir(tmpdir())),signals=['SIGINT','SIGTERM'].map(name=>process.listenerCount(name));let called=false,receipt;
 await assert.rejects(withChromiumNativeFocus({executablePath:()=>join(tmpdir(),'missing-chromium-'+randomUUID())},()=>{called=true;},value=>{receipt=value;}),error=>error.cause?.code==='ENOENT');
 assert.equal(called,false);assert.equal(receipt.process.directChildTerminal,true);assert.equal(receipt.profile.state,'absent');assert.deepEqual(['SIGINT','SIGTERM'].map(name=>process.listenerCount(name)),signals);
 assert.deepEqual((await readdir(tmpdir())).filter(name=>!before.has(name)&&name.startsWith('smirk-maker-focus-')),[]);
});

test('owned cleanup preserves the primary work failure and reports cleanup failure separately',async()=>{
 const primary=new Error('Synthetic work refusal'),secondary=new Error('Synthetic cleanup refusal');let receipt;
 await assert.rejects(settleOwnedChromium(async()=>{throw primary;},async()=>{throw secondary;},async value=>{receipt=value;}),error=>error===primary);
 assert.equal(receipt.primaryWorkFailed,true);assert.equal(receipt.cleanupFailed,true);assert.ok(receipt.attempts.some(row=>row.stage==='cleanup'&&!row.ok));
});
test('cleanup attempts CDP, owned process, disconnect and profile observation despite an earlier refusal',async()=>{
 const called=[];const result=await retireChromiumResources({closeCdp:async()=>{called.push('cdp');throw Object.assign(new Error('Synthetic CDP refusal'),{code:'EPIPE'});},stopOwnedProcess:async()=>{called.push('process');throw Object.assign(new Error('Synthetic group refusal'),{code:'EPERM'});},disconnect:async()=>{called.push('disconnect');return{disconnected:true};},retireProfile:async terminal=>{called.push('profile');assert.equal(terminal,false);return{state:'retained-nonterminal',removalAttempted:false};}},{});
 for(const name of ['cdp','process','disconnect','profile'])assert.ok(called.includes(name));assert.equal(result.receipt.cleanupFailed,true);assert.equal(result.receipt.profile.removalAttempted,false);
 assert.ok(result.receipt.attempts.some(row=>row.cause?.code==='EPERM'));
});
test('recovered CDP refusal cannot erase physical terminal proof or its caught cause',async()=>{
 const result=await retireChromiumResources({closeCdp:async()=>{throw Object.assign(new Error('Synthetic already closed channel'),{code:'EPIPE'});},stopOwnedProcess:async()=>({groupAbsent:true,directChildTerminal:true}),disconnect:async()=>({disconnected:true}),retireProfile:async terminal=>{assert.equal(terminal,true);return{state:'absent'};}},{});
 assert.equal(result.receipt.cleanupFailed,false);assert.ok(result.receipt.attempts.some(row=>row.cause?.code==='EPIPE'));
});
test('unknown direct-child or connection terminal prevents profile deletion and recreated profile fails qualification',async()=>{
 for(const [processState,connection] of [[{groupAbsent:true,directChildTerminal:false},{disconnected:true}],[{groupAbsent:true,directChildTerminal:true},{disconnected:false}]]){
  const result=await retireChromiumResources({closeCdp:async()=>{},stopOwnedProcess:async()=>processState,disconnect:async()=>connection,retireProfile:async terminal=>{assert.equal(terminal,false);return{state:'retained-nonterminal',removalAttempted:false};}},{});assert.equal(result.receipt.cleanupFailed,true);
 }
 const recreated=await retireChromiumResources({closeCdp:async()=>{},stopOwnedProcess:async()=>({groupAbsent:true,directChildTerminal:true}),disconnect:async()=>({disconnected:true}),retireProfile:async()=>({state:'recreated',removalAttempted:true})},{});assert.equal(recreated.receipt.cleanupFailed,true);
});
test('profile removal requires complete exact captured directory identity',()=>{
 const original={directory:true,symbolicLink:false,device:'1',inode:'23',birthNs:'100'};assert.equal(sameOwnedChromiumProfile(original,{...original}),true);
 for(const changed of [{...original,inode:'24'},{...original,birthNs:'101'},{...original,symbolicLink:true},{...original,directory:false},{}])assert.equal(sameOwnedChromiumProfile(original,changed),false);
});
test('cleanup cause retains actual errno and syscall without paths, arguments or arbitrary payload',()=>{
 const opaque=randomUUID(),error=Object.assign(new Error('Failure '+opaque+' --argument='+opaque+' ws://127.0.0.1:19100/private'),{code:'ENOTEMPTY',syscall:'rmdir'}),cause=chromiumCleanupCause('profile-remove',error);
 assert.equal(cause.code,'ENOTEMPTY');assert.equal(cause.syscall,'rmdir');assert.ok(!JSON.stringify(cause).includes(opaque));assert.ok(!JSON.stringify(cause).includes('127.0.0.1'));assert.match(cause.causeDigest,/^[0-9a-f]{64}$/);
});
test('receipt failure cannot replace the original work error or make successful work qualified',async()=>{
 const primary=new Error('Synthetic primary refusal'),cleanup=async()=>({receipt:{cleanupFailed:false},errors:[]}),observer=async()=>{throw Object.assign(new Error('Synthetic receipt refusal'),{code:'EACCES'});};
 await assert.rejects(settleOwnedChromium(async()=>{throw primary;},cleanup,observer),error=>error===primary);
 await assert.rejects(settleOwnedChromium(async()=>true,cleanup,observer));
});

test('fresh process observation after disconnect controls deletion without another signal budget',async()=>{
 const result=await retireChromiumResources({closeCdp:async()=>{},stopOwnedProcess:async()=>({groupAbsent:false,directChildTerminal:false}),disconnect:async()=>({disconnected:true,processAfterDisconnect:{groupAbsent:true,directChildTerminal:true}}),retireProfile:async terminal=>{assert.equal(terminal,true);return{state:'absent'};}},{});assert.equal(result.receipt.cleanupFailed,false);assert.equal(result.receipt.process.groupAbsent,true);
});

test('terminal observer cannot change cleanup authority or expose a mutable internal receipt',async()=>{
 const cleanup=async()=>({receipt:{cleanupFailed:true,profile:{state:'retained'}},errors:[]});
 await assert.rejects(settleOwnedChromium(async()=>true,cleanup,async receipt=>{assert.ok(Object.isFrozen(receipt));assert.ok(Object.isFrozen(receipt.profile));assert.throws(()=>{receipt.cleanupFailed=false;});}));
 const primary=new Error('Synthetic original failure');await assert.rejects(settleOwnedChromium(async()=>{throw primary;},async()=>undefined),error=>error===primary);
});

test('observed group absence permanently removes signal authority and reappearance is unproved',()=>{
 const values=[true,false,true,false],observer=createOwnedGroupObserver(()=>values.shift());assert.equal(observer.observe().maySignal,true);assert.equal(observer.observe().maySignal,false);const returned=observer.observe();assert.equal(returned.maySignal,false);assert.equal(returned.known,false);assert.equal(returned.reappeared,true);assert.equal(observer.observe().known,false);
 const esrch=createOwnedGroupObserver(()=>true);assert.equal(esrch.observe().maySignal,true);esrch.markAbsent();assert.equal(esrch.observe().maySignal,false);assert.equal(esrch.observe().known,false);
});
test('cleanup diagnostics refuse private code/syscall strings and never invoke throwing accessors',async()=>{
 const opaque=randomUUID(),unknown=chromiumCleanupCause('profile-remove',{message:opaque,code:'PRIVATE_CANARY',syscall:'private_call',name:'Error'});assert.equal(unknown.code,null);assert.equal(unknown.syscall,null);assert.ok(!JSON.stringify(unknown).includes(opaque));
 let getters=0;const hostile={};for(const field of ['message','code','syscall','name'])Object.defineProperty(hostile,field,{get(){getters++;throw Error('Diagnostic getter must not execute');}});
 const safe=chromiumCleanupCause('profile-remove',hostile);assert.equal(getters,0);assert.equal(safe.diagnosticFieldsUnavailable,true);
 let later=false;const result=await retireChromiumResources({closeCdp:async()=>{throw hostile;},stopOwnedProcess:async()=>({groupAbsent:true,directChildTerminal:true}),disconnect:async()=>{later=true;return{disconnected:true};},retireProfile:async()=>({state:'absent'})},{});assert.equal(later,true);assert.equal(getters,0);assert.equal(result.receipt.cleanupFailed,false);
 const primary=new Error('Synthetic primary');await assert.rejects(settleOwnedChromium(async()=>{throw primary;},async()=>{throw hostile;}),error=>error===primary);assert.equal(getters,0);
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
test('actual owner settlement preserves caught falsy primary values through cleanup refusal', async () => {
 for (const primary of [undefined, null, false, 0]) {
  let caught = false;
  try { await settleOwnedChromium(async () => { throw primary; }, async () => ({receipt: {cleanupFailed: true}, errors: [new Error('Synthetic cleanup refusal')]})); }
  catch (error) { caught = true; assert.equal(error, primary); }
  assert.equal(caught, true);
 }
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
test('saved-file helper requires its own fresh private artifact leaf and preserves failed case data',async()=>{
 const {withReadyBackupSavedFileFocus}=await import('./basicswap-native-maker-session.mjs');const {realpath}=await import('node:fs/promises');const out=await mkdtemp(join(await realpath(tmpdir()),'saved-focus-'));const failure=new Error('Inert installed executable refusal');let called=false;
 try{
  await assert.rejects(withReadyBackupSavedFileFocus({executablePath(){throw failure;}},out,()=>{called=true;}),error=>error===failure);assert.equal(called,false);assert.ok((await readdir(out)).includes('browser-downloads'));
  await assert.rejects(withReadyBackupSavedFileFocus({executablePath(){throw Error('must not run');}},out,()=>{}),error=>error.code==='EEXIST');
  await assert.rejects(withChromiumNativeFocus({},()=>{},undefined,{}));
 }finally{await rm(out,{recursive:true,force:true});}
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
