import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, truncate, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { admit, allowedRequest, artifacts, stockPacket, legacyOwnerConfigurationExternal, boundedOwnerRefusal, createOwnerPhaseTracker, installOwnerPhaseSink } from './basicswap-protocol-owner.mjs';
import { bounded, withProfile } from './basicswap-protocol-storage.mjs';

const canary = 'PRIVATE_CANARY';
const safe = error => { assert.ok(error instanceof Error); assert.ok(!error.message.includes(canary)); return true; };
async function directory(work) {
  const path = await mkdtemp(join(tmpdir(), 'smirk-owner-runner-'));
  try { await work(path); } finally { await rm(path, { recursive: true, force: true }); }
}

test('runner admits both engines only with two explicit artifact paths and no overrides', () => {
  assert.deepEqual(admit(['--pkg', '/public/fixture','--wallet-pkg','/public/wallet'], {}), { pkg: '/public/fixture', walletPkg:'/public/wallet', browsers: ['chromium', 'firefox'] });
  for (const args of [[], ['--pkg', 'relative'], ['--headed', canary], ['--pkg', '/public/fixture', '--browsers', 'chromium']]) {
    assert.throws(() => admit(args, {}), safe);
  }
  for (const key of ['PWDEBUG', 'DEBUG', 'NODE_OPTIONS', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH', 'PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH']) {
    assert.throws(() => admit(['--pkg', '/public/fixture','--wallet-pkg','/public/wallet'], { [key]: canary }), safe);
  }
});

test('fixture permits only exact loopback module and WASM routes', () => {
  const origin = 'http://127.0.0.1:12345';
  for (const path of ['/', '/fixture.js', '/swap_core_bg.wasm', '/smirk_wasm_bg.wasm']) assert.equal(allowedRequest(origin + path, origin), true);
  for (const url of [origin + '/other', origin + '/fixture.js?x=1', origin + '/#x',
    'http://example.invalid/fixture.js', 'http://user:secret@127.0.0.1:12345/', 'file:///private/file']) {
    assert.equal(allowedRequest(url, origin), false);
  }
});

test('artifact admission refuses missing, linked, oversized and invalid bytes before browser startup', async () => {
  await directory(async path => {
    await assert.rejects(artifacts(path,path), /unavailable/);
    await writeFile(join(path, 'real.js'), 'export default 1;');
    await symlink('real.js', join(path, 'swap_core.js'));
    await assert.rejects(artifacts(path,path), /unavailable/);
    await rm(join(path, 'swap_core.js')); await writeFile(join(path, 'swap_core.js'), 'x');
    await truncate(join(path, 'swap_core.js'), 4 * 1024 * 1024 + 1);
    await assert.rejects(artifacts(path,path), error => {
      safe(error);
      assert.ok(error.message.includes(String(4 * 1024 * 1024 + 1)));
      assert.ok(error.message.includes(String(4 * 1024 * 1024)));
      return true;
    });
    await truncate(join(path, 'swap_core.js'), 0);
    await assert.rejects(artifacts(path,path), /empty/);
    await writeFile(join(path, 'swap_core.js'), 'export default 1;');
    await writeFile(join(path, 'smirk_wasm.js'), 'export default 1;');
    await writeFile(join(path, 'smirk_wasm_bg.wasm'), new Uint8Array([0,97,115,109,1,0,0,0]));
    await writeFile(join(path, 'swap_core_bg.wasm'), 'not wasm');
    await assert.rejects(artifacts(path,path), /WASM artifact is invalid/);
    await writeFile(join(path, 'swap_core_bg.wasm'), new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    await assert.rejects(artifacts(path,path), /fixture exports are absent/);
  });
});

test('actual runner CLI refuses unknown arguments without echo or browser launch', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./basicswap-protocol-owner.mjs', import.meta.url)), '--unknown', canary],
    { encoding: 'utf8', timeout: 5000, env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  assert.equal(result.status, 1); assert.equal(result.stdout, '');
  assert.match(result.stderr, /requires absolute --pkg and --wallet-pkg paths/); assert.ok(!result.stderr.includes(canary));
});

test('the reused profile cleanup deadline refuses an actually unresolved close', async () => {
  let closed = false;
  await assert.rejects(withProfile({ async launchPersistentContext() {
    return { setDefaultTimeout() {}, close() { closed = true; return new Promise(() => {}); } };
  } }, async () => true, 20), /cleanup unknown: deadline exceeded/);
  assert.equal(closed, true);
  await assert.rejects(bounded(new Promise(() => {}), 'owned runner deadline', 10), /deadline exceeded/);
});


test('messaging runner requires explicit pinned-oracle artifact inputs and preserves old admission',()=>{
 const args=['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--owned-messaging','--python','/public/python','--reference','/public/reference','--native-test-binary','/public/deps/swap_core-fixture'];
 const admitted=admit(args,{});assert.equal(admitted.messaging,true);assert.equal(admitted.nativeBinary,'/public/deps/swap_core-fixture');
 for(const bad of [args.slice(0,5),[...args.slice(0,10),'relative'],[...args,'--override']])assert.throws(()=>admit(bad,{}),safe);
 assert.equal('messaging' in admit(args.slice(0,4),{}),false);
});

test('oracle startup reports the actual OS cause without interpreter or artifact paths', async () => {
  await directory(async path => {
    const nativeBinary = join(path, 'swap_core-fixture');
    await writeFile(nativeBinary, 'inert fixture');
    await assert.rejects(stockPacket({ python: join(path, canary), reference: path, nativeBinary }), error => {
      safe(error);
      assert.match(error.message, /ENOENT/);
      assert.ok(!error.message.includes(path));
      return true;
    });
  });
});

test('leader runner requires its explicit fixture mode and preserves prior admissions', async () => {
  const {activateLedgerFixture,admitOwnerExports}=await import('./basicswap-protocol-owner.mjs');
  const args=['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--leader-preparation'];
  assert.equal(admit(args,{}).leaderPreparation,true);
  for(const bad of [[...args,'--owned-messaging'],[...args,'--override'],[...args.slice(0,4),'--leader']])assert.throws(()=>admit(bad,{}),safe);
  const source='export const LTC_SPEND_LEDGER_INSTALLATION_ENABLED = false;\nconst untouched = false;';
  const result=activateLedgerFixture(source,'fixture.ts');
  assert.equal(result.source,'export const LTC_SPEND_LEDGER_INSTALLATION_ENABLED = true;\nconst untouched = false;');
  assert.notEqual(result.provenance.originalSourceSha256,result.provenance.activatedSourceSha256);
  for(const invalid of [source.replace('= false;','= true;'),source+'\n'+source,source.replace('LTC_SPEND_LEDGER_INSTALLATION_ENABLED','other')])assert.throws(()=>activateLedgerFixture(invalid,'fixture.ts'),safe);
  const messaging=new Set(['owned_messaging_discovery','owned_messaging_peer_request','owned_messaging_peer_ack','owned_messaging_fixed_digest']);
  assert.doesNotThrow(()=>admitOwnerExports(messaging,{messaging:true}));
  assert.throws(()=>admitOwnerExports(messaging,{leaderPreparation:true}),safe);
  const leader=new Set([...messaging,'owned_leader_peer_bid']);
  assert.doesNotThrow(()=>admitOwnerExports(leader,{leaderPreparation:true}));
  for(const options of [{},{messaging:true}])assert.throws(()=>admitOwnerExports(leader,options),safe);
});

test('trade lifetime runner requires its closed explicit mode and preserves old leader admission',()=>{
 const options=admit(['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--trade-lifetime'],{});
 assert.ok(options.tradeLifetime&&options.leaderPreparation);
 assert.ok(!admit(['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--leader-preparation'],{}).tradeLifetime);
 assert.throws(()=>admit(['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--trade-lifetime','--fund'],{}));
});

test('continuation requires its explicit selector and cannot leak through an older owner artifact',async()=>{
 const {admitOwnerExports}=await import('./basicswap-protocol-owner.mjs');
 const args=['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--leader-continuation'];
 assert.equal(admit(args,{}).continuation,true);
 assert.equal('continuation' in admit(args.slice(0,4),{}),false);
 assert.throws(()=>admit([...args,'--override'],{}),safe);
 const exports=new Set(['owned_messaging_discovery','owned_messaging_peer_request','owned_messaging_peer_ack','owned_messaging_fixed_digest','owned_leader_peer_bid',
  'platformownedjournal_completeInitialLeader','platformownedjournal_materializeLeader','platformownedjournal_prepareLeaderRecovery',
  'owned_leader_continuation_connect','owned_leader_continuation_bid','owned_leader_continuation_msg3','owned_leader_continuation_public']);
 admitOwnerExports(exports,{leaderPreparation:true,continuation:true});
 assert.throws(()=>admitOwnerExports(exports,{leaderPreparation:true}),safe);
 exports.delete('platformownedjournal_completeInitialLeader');
 assert.throws(()=>admitOwnerExports(exports,{leaderPreparation:true,continuation:true}),safe);
});

test('public peer verifier bounds input and rejects signature fields before loading a reference',()=>{
 const helper=fileURLToPath(new URL('../../../crates/swap-core/tests/owned_leader_continuation_reference.py',import.meta.url));
 const invoke=input=>{
  const result=spawnSync('python3',[helper,'--reference','/public/nonexistent-reference'],{input,encoding:'utf8',timeout:5000,env:{PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(result.error,undefined);assert.equal(result.status,1);assert.equal(result.stderr,'');
  assert.ok(!result.stdout.includes(canary));const value=JSON.parse(result.stdout);assert.equal(value.ok,false);assert.ok(typeof value.cause==='string');return value.cause;
 };
 const complete={schema:1,kind:'owned_leader_continuation_public_graph',funding_ready:false,
  proof:'00'.repeat(48893),leader:'02'+'00'.repeat(32),follower:'02'+'00'.repeat(32),encryption:'02'+'00'.repeat(32),
  graph_digest:'00'.repeat(32),lock:'00'.repeat(10),refund:'00'.repeat(10),refund_spend:'00'.repeat(10),
  lock_script:'00',refund_script:'00',refund_sighash:'00'.repeat(32),spend_sighash:'00'.repeat(32),
  amount:101000,fee_rate:1000,delay:4194319,now:100,accept_expires:200,msg3_sent:100,msg3_expires:200};
 const oversized=invoke(' '.repeat(128*1024+1)),referenceFailure=invoke(JSON.stringify(complete));
 for(const field of ['leader_signature','follower_signature','adaptor']){
  const forbidden=invoke(JSON.stringify({...complete,[field]:canary}));
  assert.notEqual(forbidden,referenceFailure,'extra signature/adaptor fields refuse before reference access');
  assert.notEqual(forbidden,oversized,'input bounds precede schema validation');
 }
 const args=['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--leader-continuation','--python','/public/python','--reference','/public/reference'];
 assert.equal(admit(args,{}).reference,'/public/reference');
 for(const invalid of [args.slice(0,-1),[...args.slice(0,8),'relative']])assert.throws(()=>admit(invalid,{}),safe);
});

test('public oracle retains only its closed metadata and explicitly limits expiry and graph claims',async()=>{
 const {admitContinuationOracleResult}=await import('./basicswap-protocol-owner.mjs');
 const value={ok:true,stock_commit:'277b46b0278f1cc76199f7e847988647a1b36e38',loaded_library_sha256:'11'.repeat(32),
  packet_sha256:'22'.repeat(32),graph_digest:'33'.repeat(32),proof_sha256:'44'.repeat(32),leader_sha256:'55'.repeat(32),follower_sha256:'66'.repeat(32),
  dleag_verified:true,graph_verified:true,witness_free:true,expiry_verified:true,external_signature_verification:false,completed_recovery:false,funding_ready:false,network:false};
 const retained=admitContinuationOracleResult(value,value.packet_sha256);assert.equal(retained.external_signature_verification,false);assert.ok(retained.expiryScope&&retained.graphDigestScope);
 for(const changed of [{...value,unexpected:canary},{...value,network:true},{...value,graph_digest:canary}])assert.throws(()=>admitContinuationOracleResult(changed,value.packet_sha256),safe);
});


test('native refusal diagnostics retain fixed causes without reading or returning arbitrary payloads', () => {
  const canary = 'private-diagnostic-canary';
  assert.deepEqual(boundedOwnerRefusal({kind:'Refused',cause:'leader preparation expired',payload:canary},31000.7),
    {kind:'Refused',cause:'leader preparation expired',notWritten:null,elapsedMs:31000});
  const controller = Object.assign(new Error(canary), {cause:'storage',storage:{kind:'Refused',cause:'owner live context refused',notWritten:null,payload:canary}});
  const expected = {kind:'Refused',cause:'owner live context refused',notWritten:null,elapsedMs:31001};
  assert.deepEqual(boundedOwnerRefusal(controller,31001),expected);
  const serialized = Function('return (' + boundedOwnerRefusal.toString() + ')')();
  assert.deepEqual(serialized(controller,31001),expected, 'the actual serialized browser helper retains no module closure');
  assert.deepEqual(boundedOwnerRefusal({kind:'ConfirmedNotWritten',cause:'storage',notWritten:'TerminalAbort'},11),
    {kind:'ConfirmedNotWritten',cause:'storage',notWritten:'TerminalAbort',elapsedMs:11});
  for(const value of [canary,new Error(canary),{kind:canary,cause:canary,notWritten:canary},
    Object.defineProperty({},'cause',{get(){throw new Error(canary);}})]) {
    const result=boundedOwnerRefusal(value,Infinity);
    assert.deepEqual(result,{kind:'Unknown',cause:'unknown',notWritten:null,elapsedMs:null});
    assert.ok(!JSON.stringify(result).includes(canary));
  }
  assert.equal(boundedOwnerRefusal({kind:'Refused',cause:'clock',notWritten:'TerminalAbort'},999999).notWritten,null);
  assert.equal(boundedOwnerRefusal(null,999999).elapsedMs,240000);
});


test('historical recovery runner is explicitly selected and accepts only closed public linkage',async()=>{
 const {admitRecoveryPublic,recoveryRegistrationProperties,admitOwnerExports}=await import('./basicswap-protocol-owner.mjs');
 const options=admit(['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--prepared-recovery'],{});assert.equal(options.recovery,true);
 const value={locatorId:'11'.repeat(32),session32:'22'.repeat(32),graphDigest32:'33'.repeat(32),checkpointDigest32:'44'.repeat(32),
  preparedDigest32:'55'.repeat(32),ledgerDigest:'66'.repeat(32),inputId:'77'.repeat(32)+':300',originalDeadline:1000,expectedReady:true,expiredRequired:false,
  records:[['88'.repeat(32),'99'.repeat(32)]],properties:[...recoveryRegistrationProperties]};
 assert.equal(admitRecoveryPublic(value),value);
 for(const invalid of [{...value,witness:canary},{...value,checkpointDigest32:canary},{...value,records:[[canary,value.locatorId]]},
   {...value,properties:[canary.repeat(300)]},{...value,expectedReady:false}])assert.throws(()=>admitRecoveryPublic(invalid),safe);
 const ownerExports=new Set(['owned_messaging_discovery','owned_messaging_peer_request','owned_messaging_peer_ack','owned_messaging_fixed_digest','owned_leader_peer_bid',
  'platformownedjournal_completeInitialLeader','platformownedjournal_materializeLeader','platformownedjournal_prepareLeaderRecovery',
  'owned_leader_continuation_connect','owned_leader_continuation_bid','owned_leader_continuation_msg3','owned_leader_continuation_public',
  'platformhistoricalprepared_open','platformhistoricalprepared_metadata','platformhistoricalprepared_close','platformownedjournal_recoveryCatalogSupported']);
 admitOwnerExports(ownerExports,{leaderPreparation:true,continuation:true,recovery:true});
 assert.throws(()=>admitOwnerExports(ownerExports,{leaderPreparation:true,continuation:true}),safe);
});


test('Node retains only bounded fixed checkpoints with its own elapsed clock', () => {
  let now=100; const tracker=createOwnerPhaseTracker(()=>now);
  assert.equal(tracker.snapshot().phase,'not_started');
  now=125;tracker.record('leader_bid');now=150;
  assert.deepEqual(tracker.snapshot(),{phase:'leader_bid',elapsedMs:50,phaseElapsedMs:25,phaseCount:1});
  const poison=Object.defineProperty({},'toString',{get(){throw new Error(canary);}});
  for(const value of [poison,canary,'leader_bid'+canary,null,23])assert.throws(()=>tracker.record(value),safe);
  assert.equal(tracker.snapshot().phase,'leader_bid');
  let refused=false;for(let i=0;i<1000;i++){try{tracker.record('leader_create');}catch(error){safe(error);refused=true;break;}}
  assert.ok(refused,'unbounded diagnostic emissions must refuse');
  now=Number.MAX_SAFE_INTEGER;assert.ok(tracker.snapshot().elapsedMs<=1200000);
});

test('acknowledged phase survives an unresolved browser evaluation without another page query', async () => {
  const frame={},events=[];let binding,evaluations=0;
  const page={mainFrame:()=>frame,async exposeBinding(name,callback){assert.equal(name,'__smirkOwnerPhase');binding=callback;},evaluate(){evaluations++;return new Promise(()=>{});}};
  const tracker=await installOwnerPhaseSink(page,'firefox',value=>events.push(value));
  await binding({frame},'leader_late_handoff');
  await assert.rejects(bounded(page.evaluate(),'synthetic browser deadline',10),/deadline exceeded/);
  assert.equal(tracker.snapshot().phase,'leader_late_handoff');assert.equal(evaluations,1);
  assert.throws(()=>binding({frame:{}},'leader_create'),safe);
  assert.throws(()=>binding({frame},canary),safe);
  assert.equal(events[0].engine,'firefox');assert.equal(events[0].result,'checkpoint');
  assert.ok(!JSON.stringify(events).includes(canary));
  await assert.rejects(installOwnerPhaseSink(page,canary),safe);
});


test('legacy real bundle keeps unused product configuration external and preserves the distinct fixture route', async () => {
  const controller = fileURLToPath(new URL('../../extension/src/popup/protocol-owner.tsx', import.meta.url));
  const configuration = '@smirk/internal/native-swap-product-config'; let fixtureResolutions = 0;
  const result = await build({ stdin: { contents: `export const ordinary = 'legacy';
    export const loadUnsupportedConfiguration = () => import(${JSON.stringify(configuration)});
    export const fixtureRoute = async () => (await import('@smirk/internal/protocol-owner-wasm')).routingCanary;`,
    sourcefile: controller, resolveDir: fileURLToPath(new URL('../../extension/src/popup/', import.meta.url)), loader: 'ts' },
    bundle: true, write: false, format: 'esm', platform: 'browser', metafile: true, logLevel: 'silent',
    plugins: [{ name: 'legacy-exact-configuration-boundary', setup(builder) {
      builder.onResolve({ filter: /^@smirk\/internal\/native-swap-product-config$/ }, legacyOwnerConfigurationExternal);
      // This inert namespace marker proves routing only, never native behavior or authority.
      builder.onResolve({ filter: /^@smirk\/internal\/protocol-owner-wasm$/ }, () => { fixtureResolutions++; return { path: 'fixture-route', namespace: 'routing-unit' }; });
      builder.onLoad({ filter: /.*/, namespace: 'routing-unit' }, () => ({ contents: "export const routingCanary = 'native-fixture-route';", loader: 'js' }));
    } }] });
  const output = Object.values(result.metafile.outputs)[0];
  assert.ok(output.imports.some(value => value.path === configuration && value.kind === 'dynamic-import' && value.external));
  assert.ok(!output.imports.some(value => value.path === '@smirk/internal/protocol-owner-wasm'));
  assert.equal(fixtureResolutions, 1);
  const api = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
  assert.equal(api.ordinary, 'legacy'); assert.equal(await api.fixtureRoute(), 'native-fixture-route');
  await assert.rejects(api.loadUnsupportedConfiguration());
});

test('legacy configuration boundary refuses static, foreign and near-match imports rather than supplying a configuration', async () => {
  const controller = fileURLToPath(new URL('../../extension/src/popup/protocol-owner.tsx', import.meta.url));
  const configuration = '@smirk/internal/native-swap-product-config';
  for (const [sourcefile, contents] of [
    [controller, `export { configuration } from ${JSON.stringify(configuration)};`],
    [join(tmpdir(), 'foreign-owner.ts'), `export const read = () => import(${JSON.stringify(configuration)});`],
    [controller, `export const read = () => import(${JSON.stringify(configuration + '/extra')});`],
  ]) await assert.rejects(build({ stdin: { contents, sourcefile, loader: 'ts', resolveDir: tmpdir() }, bundle: true, write: false, format: 'esm', logLevel: 'silent',
    plugins: [{ name: 'legacy-exact-configuration-boundary', setup(builder) {
      builder.onResolve({ filter: /^@smirk\/internal\/native-swap-product-config$/ }, legacyOwnerConfigurationExternal);
    } }] }));
});


async function promptFixture(){
 const fixture=fileURLToPath(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url));
 const result=await build({stdin:{contents:`export {awaitOwnerConsent,__promptButton} from ${JSON.stringify(fixture)};`,loader:'ts',resolveDir:tmpdir()},
  bundle:true,write:false,format:'esm',platform:'browser',treeShaking:true,metafile:true,logLevel:'silent',
  plugins:[{name:'pure-actual-fixture-prompt',setup(builder){
   builder.onResolve({filter:/.*/},args=>args.importer===fixture?{path:args.path,external:true,sideEffects:false}:undefined);
   builder.onLoad({filter:/basicswap-protocol-owner\.ts$/},async args=>{
    assert.equal(args.path,fixture);return {contents:await readFile(fixture,'utf8')+'\nexport {button as __promptButton};',loader:'ts'};
   });
  }}]});
 assert.ok(Object.values(result.metafile.outputs).every(value=>value.imports.length===0),'pure helper must load no wallet/native/runtime imports');
 return await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
}
const promptDeferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const promptTurn=()=>new Promise(resolve=>setImmediate(resolve));

test('actual prompt helper observes immediate rejection before consent and retains undefined causes',async()=>{
 const {awaitOwnerConsent}=await promptFixture();
 for(const cause of [Object.freeze({cause:'clock'}),undefined]){
  let consentCalls=0,caught=false;
  try{await awaitOwnerConsent(Promise.reject(cause),async()=>{consentCalls++;});}
  catch(error){caught=true;assert.equal(error,cause);}
  assert.equal(caught,true);assert.equal(consentCalls,0);
 }
});

test('early owner rejection cancels polling with no later confirm click',async()=>{
 const {awaitOwnerConsent,__promptButton}=await promptFixture(),operation=promptDeferred(),cause=Object.freeze({cause:'clock'});
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'document');let queries=0,clicks=0,available=false;
 Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector(){queries++;return available?{click(){clicks++;}}:null;}}});
 try{
  const run=awaitOwnerConsent(operation.promise,signal=>__promptButton('protocol-leader-confirm',signal));
  await promptTurn();assert.ok(queries>0);const refused=assert.rejects(run,error=>error===cause);operation.reject(cause);await refused;
  const retiredQueries=queries;available=true;await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(clicks,0);assert.equal(queries,retiredQueries);
 }finally{if(descriptor)Object.defineProperty(globalThis,'document',descriptor);else delete globalThis.document;}
});

test('fulfilled operation still waits consent and rejected operation joins its prompt terminal',async()=>{
 const {awaitOwnerConsent}=await promptFixture(),consent=promptDeferred();let completed=false;
 const successful=awaitOwnerConsent(Promise.resolve('public-result'),async()=>consent.promise).then(()=>{completed=true;});
 await promptTurn();assert.equal(completed,false);consent.resolve();await successful;assert.equal(completed,true);
 const operation=promptDeferred(),terminal=promptDeferred(),cause=Object.freeze({cause:'storage'});let signal,exposed=false;
 const run=awaitOwnerConsent(operation.promise,async captured=>{signal=captured;await terminal.promise;captured.throwIfAborted();});
 const refused=assert.rejects(run,error=>error===cause).then(()=>{exposed=true;});
 await promptTurn();operation.reject(cause);await promptTurn();assert.equal(signal.aborted,true);assert.equal(exposed,false);
 terminal.resolve();await refused;assert.equal(exposed,true);
});

test('consent refusal stays primary and later producer rejection remains observed without waiting for it',async()=>{
 const {awaitOwnerConsent}=await promptFixture(),operation=promptDeferred(),cause=Object.freeze({cause:'foreground'});let captured;
 await assert.rejects(awaitOwnerConsent(operation.promise,async signal=>{captured=signal;throw cause;}),error=>error===cause);
 assert.equal(captured.aborted,true);operation.reject(Object.freeze({cause:'wallet'}));await promptTurn();
});


test('rejection while a real fixture button becomes available prevents the click',async()=>{
 const {awaitOwnerConsent,__promptButton}=await promptFixture(),operation=promptDeferred(),cause=Object.freeze({cause:'storage'});
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'document');let clicks=0;
 Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector(){operation.reject(cause);return {click(){clicks++;}};}}});
 try{
  await assert.rejects(awaitOwnerConsent(operation.promise,signal=>__promptButton('protocol-leader-confirm',signal)),error=>error===cause);
  assert.equal(clicks,0);
 }finally{if(descriptor)Object.defineProperty(globalThis,'document',descriptor);else delete globalThis.document;}
});
