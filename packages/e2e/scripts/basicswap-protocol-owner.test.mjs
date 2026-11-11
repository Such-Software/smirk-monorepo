import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, truncate, symlink, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { nativeWalletBundle } from './basicswap-browser-builders.mjs';
import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { CONTINUATION_BID_DIAGNOSTIC, continuationJobMs } from './basicswap-continuation-peer-worker.mjs';
import { validatePublicPeerJob, validatePublicPeerFrames, PUBLIC_PEER_LIMITS as PEER } from './basicswap-owned-peer-worker.mjs';
import ts from 'typescript';
import { boundedContinuationDiagnostic, recoveryFailureProjection, continuationScenarios, ownerCaseDeadline, ownerFailureProjection, ownerExecutionPlan, preserveOwnerRetirement, admit, allowedRequest, artifacts, bundle, stockPacket, boundedOwnerRefusal, createOwnerPhaseTracker, installOwnerPhaseSink } from './basicswap-protocol-owner.mjs';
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
  for(const invalid of [source.replace('= false;','= Boolean(false);'),source+'\n'+source,source.replace('LTC_SPEND_LEDGER_INSTALLATION_ENABLED','other')])assert.throws(()=>activateLedgerFixture(invalid,'fixture.ts'),safe);
  assert.equal(activateLedgerFixture(result.source,'fixture.ts').source,result.source);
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


test('legacy bundle closes configuration from both actual owner importers and retains its explicit fixture route', async () => {
  const root=fileURLToPath(new URL('../../../',import.meta.url));
  for(const name of ['protocol-owner.tsx','native-reverse-historical-source.ts']){
    const importer=join(root,'packages/extension/src/popup',name);let fixtureResolutions=0;
    const result=await nativeWalletBundle(root,{stdin:{contents:`export const configuration=()=>import('@smirk/internal/native-swap-product-config');
      export const fixture=async()=>(await import('@smirk/internal/protocol-owner-wasm')).routingCanary;
      export {ORDINARY_LEADER_BUILD_SURFACE as surface} from '@smirk/internal/native-ordinary-leader-platform';`,sourcefile:importer,resolveDir:root,loader:'ts'},
      bundle:true,write:false,format:'esm',platform:'browser',metafile:true,logLevel:'silent',
      plugins:[{name:'admitted-legacy-fixture-route',setup(builder){
        builder.onResolve({filter:/^@smirk\/internal\/protocol-owner-wasm$/},()=>{fixtureResolutions++;return {path:'fixture',namespace:'legacy-routing'};});
        builder.onLoad({filter:/.*/,namespace:'legacy-routing'},()=>({contents:"export const routingCanary='native-fixture-route';",loader:'js'}));
      }}]});
    assert.equal(fixtureResolutions,1);
    const inputs=Object.keys(result.metafile.inputs);
    assert.ok(inputs.some(p=>p.endsWith(':native-product-disabled')));
    assert.ok(inputs.some(p=>p.endsWith('/native-ordinary-leader-platform.ts')));
    assert.ok(Object.values(result.metafile.outputs).every(o=>o.imports.every(i=>!i.path.startsWith('@smirk/internal/'))));
    const api=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
    const config=await api.configuration();assert.deepEqual(config.configuration,{enabled:false});await assert.rejects(config.loadProduct());
    assert.equal(api.surface,'browser');assert.equal(await api.fixture(),'native-fixture-route');
  }
});
test('actual legacy owner builder closes its full current source graph with inert artifact bindings',async()=>{
 await directory(async pkg=>{
  const leb=n=>{const bytes=[];do{let part=n&127;n>>>=7;if(n)part|=128;bytes.push(part);}while(n);return bytes;};
  const section=(id,body)=>[id,...leb(body.length),...body];
  const wasm=names=>new Uint8Array([0,97,115,109,1,0,0,0,...section(1,[1,96,0,0]),...section(3,[1,0]),
    ...section(7,[...leb(names.length),...names.flatMap(name=>[...leb(name.length),...Buffer.from(name),0,0])]),...section(10,[1,2,0,11])]);
  await writeFile(join(pkg,'swap_core.js'),"export default async function initialize() {};");
  await writeFile(join(pkg,'swap_core_bg.wasm'),wasm(['platformownedjournal_new','platformownedjournal_initialize','platformownedjournal_observe','platformownedjournal_close','protocol_owner_hkdf_fixture','protocol_owner_transfer_checks']));
  await writeFile(join(pkg,'smirk_wasm.js'),"export const wasm_bindgen = () => {};");
  await writeFile(join(pkg,'smirk_wasm_bg.wasm'),wasm(['grin_derive_extended_key','grin_slatepack_address']));
  // Empty functions prove only bundling and source identity, never native behavior.
  const result=await bundle(pkg,pkg,await artifacts(pkg,pkg));
  for(const suffix of ['/popup/protocol-owner.tsx','/popup/native-reverse-historical-source.ts','/popup/native-ordinary-leader-platform.ts','/core/src/swaps/basicswap/protocol-bridge-host.ts'])
    assert.ok(result.inputs.some(row=>row.path.endsWith(suffix)),suffix);
  assert.ok(result.inputs.every(row=>!row.path.includes('/core/dist/')));
  assert.ok(result.script.length>0);
  assert.ok(result.legacyPolicies.some(row=>row.names.includes('WOW_SPEND_LEDGER_INSTALLATION_ENABLED')));
  assert.ok(result.legacyPolicies.some(row=>row.names.includes('reviewedOrdinaryLeaderAdmission')));
  assert.ok(result.inputs.some(row=>row.path.endsWith('/legacy-owner-fixture-policy.mjs')));
 });
});
test('legacy closed builder refuses unknown private and reverse-owner imports without an explicit admitted binding',async()=>{
 const root=fileURLToPath(new URL('../../../',import.meta.url));
 for(const name of ['@smirk/internal/native-swap-product-config/extra','@smirk/internal/unreviewed-fixture-module','@smirk/internal/protocol-reverse-owner'])
  await assert.rejects(nativeWalletBundle(root,{stdin:{contents:`import ${JSON.stringify(name)};`,resolveDir:root,loader:'js'},bundle:true,write:false,format:'esm',platform:'browser',logLevel:'silent'}));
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
 for(const cause of [Object.freeze({cause:'clock'}),undefined,false]){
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


async function privatePeerSource(){
 const sourcePath=fileURLToPath(new URL('./basicswap-protocol-owner.mjs',import.meta.url));
 let source=await readFile(sourcePath,'utf8');
 for(const name of ['esbuild','typescript','@playwright/test'])source=source.replace(`from '${name}'`,`from ${JSON.stringify(import.meta.resolve(name))}`);
 for(const name of ['./legacy-owner-fixture-policy.mjs','./synthetic-literal-data.mjs','./basicswap-native-maker-session.mjs','./basicswap-browser-builders.mjs','./basicswap-owned-peer-worker.mjs','./basicswap-continuation-peer-worker.mjs','./basicswap-protocol-storage.mjs','./basicswap-suite.mjs','./basicswap-runner-diagnostics.mjs'])source=source.replaceAll(`'${name}'`,JSON.stringify(new URL(name,import.meta.url).href));
 const dir=await mkdtemp(join(tmpdir(),'smirk-public-peer-source-unit-')),path=join(dir,'source.mjs');
 await writeFile(path,source+'\nexport {admitOwnerChild as __childOptions,ownerChildInvocations as __childInvocations,withPublicPeerFinalization as __finalize,publicPeerModule as __module,preflightPublicPeer as __preflight,needsPublicPeer as __needsPeer,createPublicPeerWith as __createPeer,installPublicPeer as __installPeer,installContinuationPeer as __installContinuationPeer,ownedPublicPeers as __peers,peerFailures as __failures,continuationBindingObservations as __bindingObservations,continuationPeerMetadata as __peerMetadata};\n');
 try{return {api:await import(pathToFileURL(path).href),close:()=>rm(dir,{recursive:true})};}catch(error){await rm(dir,{recursive:true});throw error;}
}
const peerHash=value=>createHash('sha256').update(value).digest('hex');
const inertPeerCapture=()=>({moduleSource:'public inert source marker',moduleDigest32:peerHash('public inert source marker'),wasm:new Uint8Array([0,97,115,109,1,0,0,0]),wasmDigest32:peerHash(new Uint8Array([0,97,115,109,1,0,0,0])),workerSourceDigest32:'1'.repeat(64)});
class InertPeerWorker extends EventEmitter{
 constructor(captured){super();this.captured=captured;this.stdout=new EventEmitter();this.stderr=new EventEmitter();this.messages=[];this.termination=promptDeferred();this.terminateCalls=0;}
 ready(){this.emit('message',{schema:1,type:'ready',moduleDigest32:this.captured.moduleDigest32,wasmDigest32:this.captured.wasmDigest32});}
 postMessage(value){this.messages.push(structuredClone(value));}
 frames(changes={}){this.emit('message',{schema:1,type:'frames',id:this.messages.at(-1).id,frames:Array.from({length:5},()=>new Uint8Array([7])),elapsedMs:1,...changes});}
 terminate(){this.terminateCalls++;this.onTerminate?.();return this.termination.promise;}
 finish(){this.emit('exit',1);this.termination.resolve(1);}
}
async function openInertPeer(api){const captured=inertPeerCapture(),worker=new InertPeerWorker(captured),opening=api.__createPeer(captured,()=>worker);worker.ready();return {owner:await opening,worker,captured};}

test('public peer module admits only reviewed throw-only imports and refuses mutation or unknown loading',async()=>{
 const f=await privatePeerSource();
 try{
  const source="import {claimOwner} from '@smirk/internal/protocol-owner'; export const attemptedHost=()=>claimOwner(); export default async()=>{}; export const owned_leader_peer_bid=()=>[];";
  const admitted=code=>({js:Buffer.from(code),wasm:new Uint8Array([0,97,115,109,1,0,0,0]),manifest:{javascript:{sha256:peerHash(code)},wasm:{sha256:peerHash(new Uint8Array([0,97,115,109,1,0,0,0]))}}});
  const compiled=await f.api.__module(admitted(source));
  const old=Object.getOwnPropertyDescriptor(globalThis,'__smirkPublicPeerForbiddenImport');let calls=0;
  Object.defineProperty(globalThis,'__smirkPublicPeerForbiddenImport',{configurable:true,value:()=>{calls++;throw Error('Fixed public host denial');}});
  try{const module=await import('data:text/javascript;base64,'+Buffer.from(compiled.moduleSource).toString('base64'));assert.throws(()=>module.attemptedHost());assert.equal(calls,1);}
  finally{if(old)Object.defineProperty(globalThis,'__smirkPublicPeerForbiddenImport',old);else delete globalThis.__smirkPublicPeerForbiddenImport;}
  for(const code of ["import 'node:fs';","import {unknownHost} from '@smirk/internal/protocol-owner';","export const load=()=>import('node:fs');"])
   await assert.rejects(f.api.__module(admitted(code)),safe);
  const changed=admitted(source);changed.wasm[0]=9;await assert.rejects(f.api.__module(changed),safe);
 }finally{await f.close();}
});

test('public peer job and five-frame guards bound copies and canonical clocks before work',()=>{
 const request={schema:1,id:1,offer:new Uint8Array([1]),ack:new Uint8Array([2]),now:'100'};
 const copy=validatePublicPeerJob(request);request.offer[0]=9;assert.equal(copy.offer[0],1);
 for(const changed of [{now:'00'},{now:'18446744073709551616'},{now:'+1'},{id:5},{offer:new Uint8Array(PEER.frameBytes+1)},{method:'arbitrary'}])assert.throws(()=>validatePublicPeerJob({...request,...changed}),safe);
 for(const value of [[],new Array(5),Array.from({length:4},()=>new Uint8Array([1])),Array.from({length:5},()=>new Uint8Array()),Array.from({length:5},()=>new Uint8Array(PEER.frameBytes+1))])assert.throws(()=>validatePublicPeerFrames(value),safe);
 const frames=Array.from({length:5},()=>new Uint8Array([3])),owned=validatePublicPeerFrames(frames);frames[0][0]=8;assert.equal(owned[0][0],3);
 let getters=0;const poison={...request};Object.defineProperty(poison,'now',{get(){getters++;throw Error(canary);}});assert.throws(()=>validatePublicPeerJob(poison),safe);assert.equal(getters,0);
});

test('inert worker needs exact ready, copies one request/result and labels Node peer scope',async()=>{
 const f=await privatePeerSource();
 try{
  const {owner,worker,captured}=await openInertPeer(f.api);
  const offer=new Uint8Array([1]),job=owner.bid(offer,new Uint8Array([2]),'100','leader_bid');offer[0]=8;
  assert.equal(worker.messages[0].offer[0],1);assert.equal(worker.messages[0].now,'100');assert.equal(worker.messages[0].id,1);
  worker.frames();const result=await job;assert.equal(result.length,5);
  const metadata=owner.metadata();assert.equal(metadata.realm,'node-worker');assert.equal(metadata.browserFollowerPerformanceQualified,false);
  assert.equal(metadata.wasmDigest32,captured.wasmDigest32);assert.ok(Object.isFrozen(metadata.jobs));assert.ok(Object.isFrozen(metadata.jobs[0]));
  const closing=owner.close();assert.equal(owner.close(),closing);worker.finish();await closing;
  assert.equal(worker.terminateCalls,1);assert.equal(f.api.__peers.has(owner),false);assert.equal(owner.metadata().retirementState,'known');assert.equal(owner.metadata().workerTerminal,true);await assert.rejects(owner.bid(new Uint8Array([1]),new Uint8Array([2]),'100','leader_bid'),safe);
 }finally{await f.close();}
});

test('worker close is published before terminate reentry and waits actual exit after terminate resolves',async()=>{
 const f=await privatePeerSource();
 try{
  const {owner,worker}=await openInertPeer(f.api);let closing,reentered,closed=false;
  worker.onTerminate=()=>{reentered=owner.close();};closing=owner.close();const observed=closing.then(()=>{closed=true;});
  await promptTurn();assert.equal(reentered,closing);worker.termination.resolve(1);await promptTurn();assert.equal(closed,false);assert.equal(f.api.__peers.has(owner),true);
  worker.emit('exit',1);await observed;assert.equal(closed,true);assert.equal(f.api.__peers.has(owner),false);
 }finally{await f.close();}
});

test('job timeout cancels and joins exact inert worker, rejecting late frames without retry',async context=>{
 const f=await privatePeerSource();context.mock.timers.enable({apis:['setTimeout']});
 try{
  const {owner,worker}=await openInertPeer(f.api);const raw=owner.bid(new Uint8Array([1]),new Uint8Array([2]),'100','leader_bid');let exposed=false;
  const denied=assert.rejects(raw,safe).then(()=>{exposed=true;});context.mock.timers.tick(PEER.jobMs+1);await promptTurn();
  assert.equal(worker.terminateCalls,1);assert.equal(exposed,false);worker.frames();assert.equal(owner.metadata().jobs.length,0);
  worker.finish();await denied;assert.equal(exposed,true);await assert.rejects(owner.bid(new Uint8Array([1]),new Uint8Array([2]),'100','leader_bid'),safe);assert.equal(worker.messages.length,1);
 }finally{context.mock.timers.reset();await f.close();}
});

test('initialization timeout, response faults, output and busy overlap all terminate rather than reopen',async context=>{
 const f=await privatePeerSource();context.mock.timers.enable({apis:['setTimeout']});
 try{
  const captured=inertPeerCapture(),worker=new InertPeerWorker(captured),opening=f.api.__createPeer(captured,()=>worker),denied=assert.rejects(opening,safe);
  context.mock.timers.tick(PEER.initializeMs+1);await promptTurn();worker.ready();worker.finish();await denied;assert.equal(worker.messages.length,0);
  for(const mode of ['wrong-id','oversized','output','busy']){
   const value=await openInertPeer(f.api),raw=value.owner.bid(new Uint8Array([1]),new Uint8Array([2]),'100','leader_bid'),first=assert.rejects(raw,safe);let second;
   if(mode==='wrong-id')value.worker.frames({id:99});
   if(mode==='oversized')value.worker.frames({frames:Array.from({length:5},()=>new Uint8Array(PEER.frameBytes+1))});
   if(mode==='output')value.worker.stderr.emit('data',Buffer.from(canary));
   if(mode==='busy')second=assert.rejects(value.owner.bid(new Uint8Array([1]),new Uint8Array([2]),'100','leader_bid'),safe);
   await promptTurn();value.worker.finish();await first;if(second)await second;assert.equal(value.owner.metadata().jobs.length,0);assert.equal(value.worker.terminateCalls,1);
  }
 }finally{context.mock.timers.reset();await f.close();}
});

test('unknown worker termination stays refused after a late actual exit and retains first failure',async context=>{
 const f=await privatePeerSource();context.mock.timers.enable({apis:['setTimeout']});
 try{
  const {owner,worker}=await openInertPeer(f.api),raw=owner.bid(new Uint8Array([1]),new Uint8Array([2]),'100','leader_bid'),denied=assert.rejects(raw,safe);
  worker.emit('error',Error(canary));await promptTurn();const closing=assert.rejects(owner.close(),safe);
  context.mock.timers.tick(PEER.closeMs+1);await promptTurn();await denied;await closing;
  assert.equal(f.api.__peers.has(owner),true);worker.finish();await promptTurn();assert.equal(f.api.__peers.has(owner),false);await assert.rejects(owner.close(),safe);assert.equal(owner.metadata().retirementState,'unknown');
 }finally{context.mock.timers.reset();await f.close();}
});

test('fixed binding rejects foreign frame and phase changes before exposing peer frames',async()=>{
 const f=await privatePeerSource(),oldError=console.error;console.error=()=>{};
 try{
  for(const mode of ['foreign','phase-change']){
   const page=new EventEmitter(),frame={url:()=> 'http://127.0.0.1:12345/'};let binding,phase='leader_bid',closes=0,calls=0;
   page.mainFrame=()=>frame;page.url=frame.url;page.exposeBinding=async(_name,callback)=>{binding=callback;};
   const gate=promptDeferred(),peer={bid:async()=>{calls++;return gate.promise;},close:async()=>{closes++;}};
   await f.api.__installPeer(page,'http://127.0.0.1:12345',{snapshot:()=>({phase})},peer,'firefox');
   const run=assert.rejects(binding({frame:mode==='foreign'?{}:frame},[1],[2],'100'),safe);
   if(mode==='phase-change'){await promptTurn();phase='leader_create';gate.resolve(Array.from({length:5},()=>new Uint8Array([1])));}
   await run;assert.equal(calls,mode==='foreign'?0:1);assert.equal(closes,1);
  }
 }finally{console.error=oldError;await f.close();}
});


test('termination rejection still joins actual exit and normal-close errors remain retirement failures',async()=>{
 const f=await privatePeerSource();
 try{
  for(const mode of ['terminate-reject','error-during-close','output-during-close']){
   const {owner,worker}=await openInertPeer(f.api);let exposed=false;const closing=assert.rejects(owner.close(),safe).then(()=>{exposed=true;});await promptTurn();
   if(mode==='terminate-reject')worker.termination.reject(Error(canary));else{if(mode==='error-during-close')worker.emit('error',Error(canary));else worker.stdout.emit('data',Buffer.from(canary));worker.termination.resolve(1);}
   await promptTurn();assert.equal(exposed,false);assert.equal(f.api.__peers.has(owner),true);
   worker.emit('exit',1);await closing;assert.equal(f.api.__peers.has(owner),false);await assert.rejects(owner.close(),safe);
  }
 }finally{await f.close();}
});


test('close during worker acquisition owns the late worker and waits both termination and exit',async()=>{
 const f=await privatePeerSource();
 try{
  const captured=inertPeerCapture(),worker=new InertPeerWorker(captured);let closing,owner,settled=false;
  const opening=f.api.__createPeer(captured,()=>{owner=[...f.api.__peers][0];closing=owner.close();return worker;});
  const denied=assert.rejects(opening,safe);const observed=closing.then(()=>{settled=true;});
  await promptTurn();assert.equal(worker.terminateCalls,1);assert.equal(settled,false);worker.termination.resolve(1);
  await promptTurn();assert.equal(settled,false);worker.emit('exit',1);await observed;await denied;assert.equal(f.api.__peers.has(owner),false);
 }finally{await f.close();}
});


test('actual case finalizer preserves exact first ceremony cause and joins both cleanup failures',async()=>{
 const f=await privatePeerSource();
 try{
  for(const primary of [Object.freeze({cause:'clock'}),undefined,false]){
   const terminal=promptDeferred(),closeCause=Object.freeze({cause:'close'}),artifactCause=Object.freeze({cause:'artifact'});
   let closeCalled=false,recheckCalled=false,exposed=false;
   const peer={close(){closeCalled=true;return terminal.promise;},assertHealthy(){}};
   const run=f.api.__finalize(peer,async()=>{throw primary;},()=>{recheckCalled=true;throw artifactCause;});
   const denied=assert.rejects(run,error=>{
    const record=f.api.__failures.get(error);assert.equal(record.stage,'retirement');
    assert.equal(record.errors[0],primary);assert.equal(record.errors[1],closeCause);assert.equal(record.errors[2],artifactCause);return true;
   }).then(()=>{exposed=true;});
   await promptTurn();assert.equal(closeCalled,true);assert.equal(recheckCalled,true);assert.equal(exposed,false);
   terminal.reject(closeCause);await denied;
   let caught=false;try{await f.api.__finalize({close:async()=>{},assertHealthy(){}},async()=>{throw primary;},async()=>{});}
   catch(error){caught=true;assert.equal(error,primary);}assert.equal(caught,true);
  }
  const success=await f.api.__finalize({close:async()=>{},assertHealthy(){}},async()=>'public-result',async()=>{});
  assert.equal(success,'public-result');
 }finally{await f.close();}
});

test('last successful job cannot publish after an idle worker error, exit or output even with known retirement',async()=>{
 const f=await privatePeerSource();
 try{
  for(const mode of ['error','exit','output']){
   const {owner,worker}=await openInertPeer(f.api),job=owner.bid(new Uint8Array([1]),new Uint8Array([2]),'100','leader_bid');
   worker.frames();await job;
   if(mode==='error')worker.emit('error',Error(canary));
   if(mode==='exit')worker.emit('exit',0);
   if(mode==='output')worker.stdout.emit('data',Buffer.from(canary));
   const stage=owner.metadata().failureStage;assert.ok(['worker-error','worker-exit','worker-output'].includes(stage));
   let rechecked=false;const denied=assert.rejects(f.api.__finalize(owner,async()=>'otherwise-successful-case',async()=>{rechecked=true;}),error=>{
    const record=f.api.__failures.get(error);return record.stage==='retirement'&&record.errors.some(cause=>f.api.__failures.get(cause)?.stage===stage);
   });
   await promptTurn();worker.finish();await denied;assert.equal(rechecked,true);
   assert.equal(owner.metadata().retirementState,'known');assert.equal(owner.metadata().failureStage,stage);
   assert.throws(()=>owner.assertHealthy(),error=>f.api.__failures.get(error)?.stage===stage);
  }
 }finally{await f.close();}
});


test('fixed diagnostic keeps ordinary coverage and requires stock reference', () => {
  const base=['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--leader-continuation'];
  const reference=[...base,'--python','/public/python','--reference','/public/reference'];
  const normal=ownerExecutionPlan(admit(reference,{}));
  assert.ok(normal.browsers.includes('chromium')&&normal.browsers.includes('firefox'));
  assert.ok(normal.scenarios.includes('complete')&&normal.scenarios.includes('late-completion'));
  assert.equal(normal.caseMs,240000);assert.equal(normal.supervisorMs,720000);
  const diagnostic=ownerExecutionPlan(admit([...reference,'--diagnostic-firefox-complete'],{}));
  assert.deepEqual(diagnostic.browsers,['firefox']);assert.deepEqual(diagnostic.scenarios,['complete']);
  assert.equal(diagnostic.caseMs,420000);assert.equal(diagnostic.supervisorMs,480000);assert.equal(diagnostic.diagnosticOnly,true);
  for(const args of [[...base,'--diagnostic-firefox-complete'],[...reference,'--diagnostic-firefox-complete','--diagnostic-firefox-complete'],[...reference,'--timeout','420000']])assert.throws(()=>admit(args,{}));
});

test('own deadline is distinct from absent page refusal and never retires pending work',async()=>{
  const originalSet=globalThis.setTimeout,originalClear=globalThis.clearTimeout;
  let fire,limit,terminal=false;
  globalThis.setTimeout=(callback,ms)=>{fire=callback;limit=ms;return 1;};globalThis.clearTimeout=()=>{};
  try{
    let finish;const work=new Promise(resolve=>{finish=resolve;}).then(()=>{terminal=true;});
    const pending=ownerCaseDeadline(work,{continuation:true,browsers:['firefox']});
    fire();let failure;try{await pending;}catch(error){failure=error;}
    assert.equal(limit,240000);assert.equal(terminal,false);
    assert.deepEqual(ownerFailureProjection(failure),{kind:'owner-case-deadline',limitMs:240000,workRetired:false});
    assert.equal(boundedOwnerRefusal(undefined).cause,'unknown');
    const counterfeit={get kind(){throw new Error(canary);},get message(){throw new Error(canary);}};
    assert.deepEqual(ownerFailureProjection(counterfeit),{kind:'unknown-owner-failure'});
    assert.ok(!JSON.stringify(ownerFailureProjection(counterfeit)).includes(canary));
    let retired=false;const joining=preserveOwnerRetirement(async()=>{}).then(()=>{retired=true;});
    await Promise.resolve();assert.equal(retired,false);
    finish();await work;await joining;assert.equal(terminal,true);assert.equal(retired,true);
  }finally{globalThis.setTimeout=originalSet;globalThis.clearTimeout=originalClear;}
});

test('profile retirement joins before exposing falsy primary and retains cleanup separately',async()=>{
  let release,retired=false;
  const terminal=new Promise(resolve=>{release=resolve;});
  const pending=preserveOwnerRetirement(async capture=>{
    try{return await capture(async()=>{throw undefined;});}
    finally{await terminal;retired=true;throw new Error(canary);}
  });
  let settled=false;pending.catch(()=>{settled=true;});await Promise.resolve();assert.equal(settled,false);
  release();let caught;try{await pending;}catch(error){caught=error;}
  assert.equal(retired,true);assert.equal(caught.errors[0],undefined);
  assert.ok(!JSON.stringify(ownerFailureProjection(caught)).includes(canary));
  let failed=false;try{await preserveOwnerRetirement(capture=>capture(async()=>{throw false;}));}catch(error){failed=true;assert.equal(error,false);}assert.equal(failed,true);
});


test('closed continuation metadata copies known fields and never evaluates diagnostic getters',()=>{
 const input={schema:1,firstSubcause:'stage-monotonic-expired',cleanupFailed:false,calls:[{kind:'native',startMs:10,endMs:30,durationMs:20,outcome:'threw'}],overflow:false};
 const copied=boundedContinuationDiagnostic(input);assert.equal(copied.firstSubcause,'stage-monotonic-expired');input.calls[0].durationMs=999;assert.equal(copied.calls[0].durationMs,20);
 let calls=0;const forged={...input};Object.defineProperty(forged,'firstSubcause',{get(){calls++;throw Error(canary);}});assert.equal(boundedContinuationDiagnostic(forged),null);assert.equal(calls,0);
 const array=[];Object.defineProperty(array,'0',{get(){calls++;throw Error(canary);},enumerable:true});assert.equal(boundedContinuationDiagnostic({...input,calls:array}),null);assert.equal(calls,0);
 const iteratorArray=[];Object.defineProperty(iteratorArray,Symbol.iterator,{get(){calls++;throw Error(canary);}});assert.equal(boundedContinuationDiagnostic({...input,calls:iteratorArray}),null);assert.equal(calls,0);
 for(const value of [{...input,firstSubcause:canary},{...input,extra:canary},{...input,calls:[{...input.calls[0],durationMs:Infinity}]},null])assert.equal(boundedContinuationDiagnostic(value),null);
});

test('fixture timing delegates actual receiver, arguments, result and falsy rejection without controlling work',async()=>{
 const path=fileURLToPath(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url));const source=await readFile(path,'utf8');
 const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);const declaration=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='createContinuationTiming');assert.ok(declaration);
 const compiled=await build({stdin:{contents:declaration.getText(tree),loader:'ts'},write:false,format:'esm',platform:'node'});
 const {createContinuationTiming}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
 const timing=createContinuationTiming(),receiver={value:17},argument={},result={};let release;
 const work=timing.invoke('owner',receiver,function(value){assert.equal(this,receiver);assert.equal(value,argument);return timing.invoke('native',receiver,function(){assert.equal(this,receiver);return new Promise(resolve=>{release=resolve;});},[]);},[argument]);
 assert.ok(timing.snapshot().calls.every(v=>v.outcome==='pending'));release(result);assert.equal(await work,result);assert.ok(timing.snapshot().calls.every(v=>v.outcome==='returned'));
 let caught=false;try{await timing.invoke('native',receiver,function(){throw undefined;},[]);}catch(error){caught=true;assert.equal(error,undefined);}assert.equal(caught,true);assert.equal(timing.snapshot().calls.at(-1).outcome,'threw');
 let invoked=0;for(let n=0;n<12;n++)await timing.invoke('native',receiver,function(){invoked++;return result;},[]);assert.equal(invoked,12);assert.equal(timing.snapshot().overflow,true);assert.ok(timing.snapshot().calls.length<=8);
 assert.ok(Object.isFrozen(timing.snapshot().calls));
});


test('fixture cleanup-only failure records diagnostics and rethrows exact falsy first value',async()=>{
 const path=fileURLToPath(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url));const source=await readFile(path,'utf8');
 const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const helper=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='retainContinuationCleanup');assert.ok(helper);
 const declarations=tree.statements.filter(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&['continuationFailure','continuationPrivateFailure'].includes(d.name.text)));
 const contents=declarations.map(node=>node.getText(tree)).join('\n')+'\n'+helper.getText(tree)+"\nexport {retainContinuationCleanup};export const inspect=()=>({snapshot:continuationFailure,record:continuationPrivateFailure});export const seed=primary=>{continuationPrivateFailure={primary,cleanup:[]};};";
 const compiled=await build({stdin:{contents,loader:'ts'},write:false,format:'esm',platform:'node'});
 const fixture=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
 let caught=false;try{fixture.retainContinuationCleanup([undefined,false]);}catch(error){caught=true;assert.equal(error,undefined);}assert.equal(caught,true);
 assert.deepEqual(fixture.inspect().snapshot,{firstSubcause:'unknown',cleanupFailed:true});assert.equal(fixture.inspect().record.primary,undefined);assert.deepEqual(fixture.inspect().record.cleanup,[undefined,false]);
 fixture.seed(false);fixture.retainContinuationCleanup([null]);assert.equal(fixture.inspect().record.primary,false);assert.deepEqual(fixture.inspect().record.cleanup,[null]);assert.equal(fixture.inspect().snapshot.cleanupFailed,true);
});

async function openContinuationPeer(api,selector){const captured=inertPeerCapture(),worker=new InertPeerWorker(captured);let workerData;const opening=api.__createPeer(captured,value=>{workerData=value;return worker;},true,selector);worker.ready();return {owner:await opening,worker,workerData};}
const continuationJobs=()=>[
 {schema:1,id:1,kind:'connect',offer:new Uint8Array([1]),now:'100'},
 {schema:1,id:2,kind:'bid',ack:new Uint8Array([2]),now:'100'},
 {schema:1,id:3,kind:'msg3',frames:Array.from({length:5},()=>new Uint8Array([3])),graphDigest32:'1'.repeat(64),destination20:'2'.repeat(40),now:'100'},
 {schema:1,id:4,kind:'public'},
];
const continuationPhase=kind=>({connect:'leader_connect',bid:'leader_bid',msg3:'continuation_msg3',public:'continuation_msg3'})[kind];
function continuationReply(worker,job,changes={}){
 const result=job.kind==='public'?{packet:'{"public":true}',secondUseRefused:true}:job.kind==='bid'?Array.from({length:5},()=>new Uint8Array([4])):new Uint8Array([4]);
 worker.emit('message',{schema:1,type:'continuation',id:job.id,kind:job.kind,result,elapsedMs:1,...changes});
}
test('continuation parent claims fixed sequence and permits intentional partial-case retirement',async()=>{
 const f=await privatePeerSource();try{
  const {owner,worker}=await openContinuationPeer(f.api);
  for(const job of continuationJobs()){const work=owner.continuation(job,continuationPhase(job.kind));assert.equal(worker.messages.at(-1).id,job.id);continuationReply(worker,job);await work;}
  assert.deepEqual(owner.metadata().jobs.map(row=>row.kind),['connect','bid','msg3','public']);assert.equal(owner.metadata().jobs.at(-1).secondUseRefused,true);
  const closing=owner.close();worker.finish();await closing;
  const partial=await openContinuationPeer(f.api),job=continuationJobs()[0],work=partial.owner.continuation(job,'leader_connect');continuationReply(partial.worker,job);await work;
  const stop=partial.owner.close();partial.worker.finish();await stop;partial.owner.assertHealthy();
 }finally{await f.close();}
});
test('continuation parent poisons overlap, out-of-order, wrong phase and late response before retry',async()=>{
 const f=await privatePeerSource();try{
  for(const mode of ['overlap','order','phase','late']){
   const {owner,worker}=await openContinuationPeer(f.api),jobs=continuationJobs();let first,second;
   if(mode==='order')first=assert.rejects(owner.continuation(jobs[1],'leader_bid'),safe);
   else if(mode==='phase')first=assert.rejects(owner.continuation(jobs[0],'leader_bid'),safe);
   else{const work=owner.continuation(jobs[0],'leader_connect');if(mode==='late'){continuationReply(worker,jobs[0]);await work;continuationReply(worker,jobs[0]);}else{first=assert.rejects(work,safe);second=assert.rejects(owner.continuation(jobs[0],'leader_connect'),safe);}}
   await promptTurn();worker.finish();if(first)await first;if(second)await second;await assert.rejects(owner.continuation(jobs[0],'leader_connect'),safe);assert.ok(worker.messages.length<=1);
  }
 }finally{await f.close();}
});
test('continuation binding rechecks exact case page/frame/phase after awaited worker output',async()=>{
 const f=await privatePeerSource();try{
  for(const mode of ['foreign','phase','closed']){
   const page=new EventEmitter(),frame={url:()=> 'http://127.0.0.1:12345/'};let binding,phase='leader_connect',closed=false,calls=0,closes=0;
   page.mainFrame=()=>frame;page.url=frame.url;page.isClosed=()=>closed;page.exposeBinding=async(_name,callback)=>{binding=callback;};
   const gate=promptDeferred(),peer={continuation:async()=>{calls++;return gate.promise;},close:async()=>{closes++;}};
   await f.api.__installContinuationPeer(page,'http://127.0.0.1:12345',{snapshot:()=>({phase})},peer);
   const denied=assert.rejects(binding({frame:mode==='foreign'?{}:frame},{schema:1,id:1,kind:'connect',offer:[1],now:'100'}),safe);
   if(mode!=='foreign'){await promptTurn();if(mode==='phase')phase='leader_bid';else{closed=true;page.emit('close');}gate.resolve(new Uint8Array([1]));}
   await denied;assert.equal(calls,mode==='foreign'?0:1);assert.ok(closes>=1);
  }
 }finally{await f.close();}
});
test('two retained maker trades use distinct fixed peer bindings without broadening frame authority',async()=>{
 const f=await privatePeerSource();try{
  const page=new EventEmitter(),frame={url:()=> 'http://127.0.0.1:12345/'},bindings=new Map(),calls=[];
  page.mainFrame=()=>frame;page.url=frame.url;page.isClosed=()=>false;page.exposeBinding=async(name,callback)=>{assert.ok(!bindings.has(name));bindings.set(name,callback);};
  for(const next of [false,true])await f.api.__installContinuationPeer(page,'http://127.0.0.1:12345',{snapshot:()=>({phase:'leader_connect'})},{continuation:async()=>{calls.push(next);return new Uint8Array([next?2:1]);},close:async()=>{}},'firefox',next);
  const job={schema:1,id:1,kind:'connect',offer:[1],now:'100'};
  assert.deepEqual(await bindings.get('__smirkContinuationPeer')({frame},job),[1]);
  assert.deepEqual(await bindings.get('__smirkContinuationPeerNext')({frame},job),[2]);
  assert.deepEqual(calls,[false,true]);
  await assert.rejects(bindings.get('__smirkContinuationPeerNext')({frame:{}},job));assert.deepEqual(calls,[false,true]);
  await assert.rejects(f.api.__installContinuationPeer(page,'http://127.0.0.1:12345',{}, {},'firefox','arbitrary-binding'));
 }finally{await f.close();}
});
test('copy-expiry properties use separate actual purpose budgets and retain all existing scenarios',async()=>{
 const source=await readFile(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const declaration=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='continuationCopyExpiryOffset');assert.ok(declaration);
 const output=ts.transpile(declaration.getText(tree).replace('export ',''),{target:ts.ScriptTarget.ES2022});
 const offset=Function(output+';return continuationCopyExpiryOffset;')();
 const owner=await readFile(new URL('../../extension/src/popup/protocol-owner.tsx',import.meta.url),'utf8');
 // Read the actual monotonic cap of each named owner purpose, rather than a shared override.
 const ownerTree=ts.createSourceFile('owner.tsx',owner,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 function budget(name){let value;function visit(node){if(ts.isMethodDeclaration(node)&&node.name.getText(ownerTree)===name){function property(child){if(ts.isPropertyAssignment(child)&&child.name.getText(ownerTree)==='monoUntil'){const expression=child.initializer;if(ts.isBinaryExpression(expression)&&ts.isCallExpression(expression.right)){const cap=expression.right.arguments[0];if(cap&&ts.isNumericLiteral(cap))value=Number(cap.text);}}ts.forEachChild(child,property);}property(node);}ts.forEachChild(node,visit);}visit(ownerTree);assert.ok(Number.isSafeInteger(value)&&value>0);return value;}
 const initial=budget('beginMaterialization'),cached=budget('beginStage');assert.ok(initial>cached);
 assert.ok(offset('result-expiry',1)>initial);assert.equal(offset('result-expiry',2),0);
 assert.equal(offset('cached-result-expiry',1),0);assert.ok(offset('cached-result-expiry',2)>cached);
 for(const mode of ['complete','provider','anything'])for(const call of [1,2,3])assert.equal(offset(mode,call),0);
 const {continuationScenarios}=await import('./basicswap-protocol-owner.mjs');
 for(const mode of ['complete','completion-expiry','result-expiry','provider','wallet-lock','backend','expired-peer','reservation-unknown','forged-completion','late-completion','cached-result-expiry'])assert.ok(continuationScenarios.includes(mode));
 const plan=ownerExecutionPlan(admit(['--pkg','/fixture','--wallet-pkg','/wallet','--leader-continuation','--python','/python','--reference','/reference'],{}));
 for(const engine of ['chromium','firefox'])for(const mode of continuationScenarios){assert.ok(plan.browsers.includes(engine));assert.ok(plan.scenarios.includes(mode));}
});

test('continuation job deadline owns termination, while idle peer survives the unchanged real-wait budget',async context=>{
 const f=await privatePeerSource();context.mock.timers.enable({apis:['setTimeout']});
 try{
  const first=await openContinuationPeer(f.api),jobs=continuationJobs();const connecting=first.owner.continuation(jobs[0],'leader_connect');continuationReply(first.worker,jobs[0]);await connecting;
  context.mock.timers.tick(91000);first.owner.assertHealthy();assert.equal(first.worker.terminateCalls,0);
  const bid=first.owner.continuation(jobs[1],'leader_bid'),denied=assert.rejects(bid,safe);context.mock.timers.tick(continuationJobMs('bid')+1);await promptTurn();
  assert.equal(first.worker.terminateCalls,1);assert.equal(first.owner.metadata().jobs.length,1);continuationReply(first.worker,jobs[1]);first.worker.finish();await denied;
  await assert.rejects(first.owner.continuation(jobs[1],'leader_bid'),safe);assert.equal(first.worker.messages.length,2);
 }finally{context.mock.timers.reset();await f.close();}
});

test('continuation binding refuses accessors without reading or invoking peer authority',async()=>{
 const f=await privatePeerSource();try{
  const page=new EventEmitter(),frame={url:()=> 'http://127.0.0.1:12345/'};let binding,reads=0,calls=0;
  page.mainFrame=()=>frame;page.url=frame.url;page.isClosed=()=>false;page.exposeBinding=async(_name,callback)=>{binding=callback;};
  const peer={continuation:async()=>{calls++;},close:async()=>{}};
  await f.api.__installContinuationPeer(page,'http://127.0.0.1:12345',{snapshot:()=>({phase:'leader_connect'})},peer);
  const value={schema:1,id:1,offer:[1],now:'100'};Object.defineProperty(value,'kind',{enumerable:true,get(){reads++;throw Error(canary);}});
  await assert.rejects(binding({frame},value),safe);assert.equal(reads,0);assert.equal(calls,0);
 }finally{await f.close();}
});

test('reviewed initial-admission import is a denying stub, never a Core host binding',async()=>{
 const f=await privatePeerSource();try{
  const source="import {completeLeaderInitialAdmission} from '@smirk/internal/protocol-bridge-host'; export const attempt=()=>completeLeaderInitialAdmission(); export default async()=>{};";
  const admitted={js:Buffer.from(source),wasm:new Uint8Array([0,97,115,109,1,0,0,0]),manifest:{javascript:{sha256:peerHash(source)},wasm:{sha256:peerHash(new Uint8Array([0,97,115,109,1,0,0,0]))}}};
  const capture=await f.api.__module(admitted);const old=Object.getOwnPropertyDescriptor(globalThis,'__smirkPublicPeerForbiddenImport');let denied=0;
  Object.defineProperty(globalThis,'__smirkPublicPeerForbiddenImport',{configurable:true,value(){denied++;throw Error('Fixed denied host');}});
  try{const module=await import('data:text/javascript;base64,'+Buffer.from(capture.moduleSource).toString('base64'));assert.throws(()=>module.attempt());assert.equal(denied,1);}
  finally{if(old)Object.defineProperty(globalThis,'__smirkPublicPeerForbiddenImport',old);else delete globalThis.__smirkPublicPeerForbiddenImport;}
 }finally{await f.close();}
});
test('only a genuine private peer failure projects a closed stage without error reflection',async()=>{
 const f=await privatePeerSource();try{
  const source="import {notReviewed} from '@smirk/internal/protocol-bridge-host'; export default async()=>{};";
  const admitted={js:Buffer.from(source),wasm:new Uint8Array([0,97,115,109,1,0,0,0]),manifest:{javascript:{sha256:peerHash(source)},wasm:{sha256:peerHash(new Uint8Array([0,97,115,109,1,0,0,0]))}}};
  let original;try{await f.api.__module(admitted);}catch(error){original=error;}
  assert.ok(original);assert.deepEqual(f.api.ownerFailureProjection(original),{kind:'public-peer-refused',stage:'host-import'});
  let reads=0;const forged=Object.assign(Error(canary),{...original,kind:'public-peer-refused',stage:'host-import'});
  for(const key of ['message','stage','cause'])Object.defineProperty(forged,key,{get(){reads++;throw Error(canary);}});
  const proxy=new Proxy(Error(canary),{get(){reads++;throw Error(canary);},getPrototypeOf(){reads++;throw Error(canary);}});
  for(const value of [{...original},forged,proxy,undefined,false])assert.deepEqual(f.api.ownerFailureProjection(value),{kind:'unknown-owner-failure'});
  assert.equal(reads,0);assert.ok(!JSON.stringify(f.api.ownerFailureProjection(original)).includes(canary));
 }finally{await f.close();}
});
test('actual main admission rejects an unsupported import before source bundle or browser construction',async()=>{
 const f=await privatePeerSource();try{
  const source="import {notReviewed} from '@smirk/internal/protocol-bridge-host'; export default async()=>{};";
  const admitted={js:Buffer.from(source),wasm:new Uint8Array([0,97,115,109,1,0,0,0]),manifest:{javascript:{sha256:peerHash(source)},wasm:{sha256:peerHash(new Uint8Array([0,97,115,109,1,0,0,0]))}}};
  const text=await readFile(new URL('./basicswap-protocol-owner.mjs',import.meta.url),'utf8');const tree=ts.createSourceFile('runner.mjs',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);const main=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='main');
  const prefix=[];for(const statement of main.body.statements){prefix.push(statement.getText(tree));if(ts.isVariableStatement(statement)&&statement.declarationList.declarations.some(d=>d.initializer&&ts.isAwaitExpression(d.initializer)&&ts.isCallExpression(d.initializer.expression)&&d.initializer.expression.expression.getText(tree)==='bundle'))break;}
  const execute=Function('process','admitOwnerChild','ownerExecutionPlan','stockPacket','artifacts','WebAssembly','admitOwnerExports','preflightPublicPeer','bundle','return async function(args){'+prefix.join('\n')+'}');
  let lateWork=0;const work=execute({platform:'linux'},()=>({continuation:true,leaderPreparation:true,browsers:['firefox']}),ownerExecutionPlan,()=>{throw Error('unexpected stock call');},async()=>admitted,{compile:async()=>({}),Module:{exports:()=>[]}},()=>{},f.api.__preflight,()=>{lateWork++;throw Error('late work entered');});
  await assert.rejects(work([]),error=>f.api.ownerFailureProjection(error).stage==='host-import');assert.equal(lateWork,0);
  assert.equal(f.api.__needsPeer({}),false);await f.api.__preflight({},admitted);
  for(const options of [{continuation:true},{leaderPreparation:true},{continuation:true,leaderPreparation:true},{continuation:true,recovery:true},{leaderPreparation:true,continuation:true,recovery:true}]){assert.equal(f.api.__needsPeer(options),true);await assert.rejects(f.api.__preflight(options,admitted),error=>f.api.ownerFailureProjection(error).stage==='host-import');}
 }finally{await f.close();}
});

async function genuinePeerImportFailure(api){
 const source="import {notReviewed} from '@smirk/internal/protocol-bridge-host'; export default async()=>{};";
 const wasm=new Uint8Array([0,97,115,109,1,0,0,0]);
 try{await api.__module({js:Buffer.from(source),wasm,manifest:{javascript:{sha256:peerHash(source)},wasm:{sha256:peerHash(wasm)}}});}
 catch(error){return error;}throw Error('Expected fixed import refusal');
}
test('actual finalizer preserves genuine first peer stage through clean and failed retirement observations',async()=>{
 const f=await privatePeerSource();try{
  const primary=await genuinePeerImportFailure(f.api),initial=f.api.ownerFailureProjection(primary);
  assert.equal(initial.stage,'host-import');
  for(const failedClose of [false,true]){
   const cleanup=Error(canary),peer={close:async()=>{if(failedClose)throw cleanup;},assertHealthy(){throw primary;}};
   let caught;try{await f.api.__finalize(peer,async()=>{throw primary;},async()=>{});}catch(error){caught=error;}
   assert.ok(caught);const projection=f.api.ownerFailureProjection(caught);
   assert.equal(projection.stage,'retirement');assert.equal(projection.primaryCaught,true);assert.deepEqual(projection.primary,initial);assert.ok(Object.isFrozen(projection));
   const retained=f.api.__failures.get(caught);assert.equal(retained.errors[0],primary);if(failedClose)assert.ok(retained.errors.includes(cleanup));
   let nested;try{await f.api.__finalize({close:async()=>{throw cleanup;},assertHealthy(){}},async()=>{throw caught;},async()=>{});}catch(error){nested=error;}
   assert.deepEqual(f.api.ownerFailureProjection(nested).primary,initial);assert.ok(!JSON.stringify(f.api.ownerFailureProjection(nested)).includes(canary));
  }
 }finally{await f.close();}
});
test('first caught unknown and falsy values are never promoted from later known cleanup',async()=>{
 const f=await privatePeerSource();try{
  const known=await genuinePeerImportFailure(f.api);let reads=0;
  const hostile=new Proxy(Error(canary),{get(){reads++;throw Error(canary);},getPrototypeOf(){reads++;throw Error(canary);}});
  for(const primary of [undefined,false,0,null,hostile]){
   let caught,observed=false;
   try{await f.api.__finalize({close:async()=>{throw known;},assertHealthy(){throw known;}},async()=>{throw primary;},async()=>{});}catch(error){caught=error;observed=true;}
   assert.equal(observed,true);const projection=f.api.ownerFailureProjection(caught);
   assert.equal(projection.primaryCaught,true);assert.deepEqual(projection.primary,{kind:'unknown-owner-failure'});assert.equal(f.api.__failures.get(caught).errors[0],primary);
  }
  let onlyCleanup;try{await f.api.__finalize({close:async()=>{throw known;},assertHealthy(){}},async()=>true,async()=>{});}catch(error){onlyCleanup=error;}
  const projection=f.api.ownerFailureProjection(onlyCleanup);assert.equal(projection.primaryCaught,false);assert.equal(projection.primary,null);assert.equal(reads,0);
 }finally{await f.close();}
});

test('actual in-case job deadline remains the first projection after joined worker and healthy-check refusal',async context=>{
 const f=await privatePeerSource();context.mock.timers.enable({apis:['setTimeout']});
 try{
  const {owner,worker}=await openInertPeer(f.api);let failure;
  const run=f.api.__finalize(owner,()=>owner.bid(new Uint8Array([1]),new Uint8Array([2]),'100','leader_bid'),async()=>{});
  const denied=assert.rejects(run,error=>{failure=error;return true;});
  context.mock.timers.tick(PEER.jobMs+1);await promptTurn();assert.equal(worker.terminateCalls,1);worker.finish();await denied;
  const projection=f.api.ownerFailureProjection(failure);assert.equal(projection.primaryCaught,true);assert.equal(projection.primary.stage,'deadline');assert.equal(owner.metadata().workerTerminal,true);assert.equal(owner.metadata().retirementState,'known');
 }finally{context.mock.timers.reset();await f.close();}
});

function bindingPage(){
 const page=new EventEmitter(),frame={url:()=> 'http://127.0.0.1:12345/'};let binding;
 page.mainFrame=()=>frame;page.url=frame.url;page.isClosed=()=>false;page.exposeBinding=async(_name,callback)=>{binding=callback;};
 return {page,frame,call:value=>binding({frame},value)};
}
test('actual binding retains genuine peer deadline separately when browser error identity is foreign',async context=>{
 const f=await privatePeerSource(),old=console.error,events=[];console.error=value=>events.push(JSON.parse(value));context.mock.timers.enable({apis:['setTimeout']});
 try{
  const {owner,worker}=await openContinuationPeer(f.api),browser=bindingPage();let phase='leader_connect';
  await f.api.__installContinuationPeer(browser.page,'http://127.0.0.1:12345',{snapshot:()=>({phase})},owner,'firefox');
  const first=browser.call({schema:1,id:1,kind:'connect',offer:[1],now:'100'});continuationReply(worker,continuationJobs()[0]);await first;phase='leader_bid';
  let original;const pending=browser.call({schema:1,id:2,kind:'bid',ack:[1],now:'100'});const denied=assert.rejects(pending,error=>{original=error;return true;});
  context.mock.timers.tick(continuationJobMs('bid')+1);await promptTurn();worker.finish();await denied;
  assert.equal(f.api.ownerFailureProjection(original).stage,'deadline');
  assert.deepEqual(events.map(row=>row.when),['caught','after-close']);
  for(const row of events){assert.equal(row.failure.stage,'deadline');assert.equal(row.peer.failureStage,'deadline');assert.equal(row.phase,'leader_bid');assert.equal(row.engine,'firefox');assert.ok(row.peer.jobs.some(job=>job.kind==='connect'));assert.equal(row.observerFailed,false);assert.ok(!JSON.stringify(row).includes(canary));}
  assert.equal(events.at(-1).peer.workerTerminal,true);assert.equal(events.at(-1).peer.retirementState,'known');
  const beforeLate=events.length;await assert.rejects(browser.call({schema:1,id:2,kind:'bid',ack:[1],now:'100'}),safe);assert.equal(events.length,beforeLate);
  const foreign=Error(canary);let wrapped;try{await f.api.__finalize(owner,async()=>{throw foreign;},async()=>{});}catch(error){wrapped=error;}
  assert.deepEqual(f.api.ownerFailureProjection(wrapped).primary,{kind:'unknown-owner-failure'});assert.equal(f.api.__bindingObservations.get(owner).primary,original);
 }finally{context.mock.timers.reset();console.error=old;await f.close();}
});
test('binding observer never reflects hostile errors or structural metadata and separates close refusal',async()=>{
 const f=await privatePeerSource(),old=console.error,events=[];console.error=value=>events.push(JSON.parse(value));
 try{
  let reads=0,closes=0;const primary=new Proxy(Error(canary),{get(){reads++;throw Error(canary);},getPrototypeOf(){reads++;throw Error(canary);}}),cleanup=await genuinePeerImportFailure(f.api);
  const peer={continuation:async()=>{throw primary;},close:async()=>{closes++;throw cleanup;}};Object.defineProperty(peer,'metadata',{get(){reads++;throw Error(canary);}});
  const browser=bindingPage();await f.api.__installContinuationPeer(browser.page,'http://127.0.0.1:12345',{snapshot:()=>({phase:'leader_connect'})},peer,'firefox');
  let wrapped;try{await browser.call({schema:1,id:1,kind:'connect',offer:[1],now:'100'});}catch(error){wrapped=error;}
  assert.equal(closes,1);assert.equal(reads,0);const retained=f.api.__bindingObservations.get(peer);assert.equal(retained.primary,primary);assert.equal(retained.cleanup,cleanup);assert.equal(retained.cleanupCaught,true);
  assert.deepEqual(f.api.ownerFailureProjection(wrapped).primary,{kind:'unknown-owner-failure'});const after=events.at(-1);assert.equal(after.peer,null);assert.equal(after.cleanup.stage,'host-import');assert.deepEqual(after.failure,{kind:'unknown-owner-failure'});assert.ok(!JSON.stringify(events).includes(canary));
 }finally{console.error=old;await f.close();}
});
test('throwing observer cannot replace falsy primary or skip joined close and is retained privately',async()=>{
 const f=await privatePeerSource(),old=console.error;
 try{
  for(const primary of [undefined,false]){
   const observer=Object.freeze({private:canary});console.error=()=>{throw observer;};let closes=0,exposed=false;const gate=promptDeferred();
   const peer={continuation:async()=>{throw primary;},close:()=>{closes++;return gate.promise;}};const browser=bindingPage();await f.api.__installContinuationPeer(browser.page,'http://127.0.0.1:12345',{snapshot:()=>({phase:'leader_connect'})},peer,'firefox');
   const pending=browser.call({schema:1,id:1,kind:'connect',offer:[1],now:'100'});const observed=pending.then(()=>{throw Error('unexpected success');},error=>{exposed=true;assert.equal(error,primary);});
   await promptTurn();assert.equal(closes,1);assert.equal(exposed,false);gate.resolve();await observed;const retained=f.api.__bindingObservations.get(peer);assert.equal(retained.primary,primary);assert.ok(retained.observerFailures.includes(observer));assert.equal(retained.observations.at(-1).observerFailed,true);
  }
 }finally{console.error=old;await f.close();}
});

const ordinaryArgs=()=>['--pkg','/fixture','--wallet-pkg','/wallet','--leader-continuation','--python','/python','--reference','/reference'];
const recoveryArgs=()=>['--pkg','/fixture','--wallet-pkg','/wallet','--prepared-recovery'];
const engineFlag='--owned-continuation-engine';
test('internal child engine admission is closed before artifacts and public CLI cannot select engines',async()=>{
 const f=await privatePeerSource();try{
  const args=ordinaryArgs();
  for(const value of [[engineFlag,'other',...args],[engineFlag],[engineFlag,'firefox'],[engineFlag,'firefox',...args,engineFlag,'chromium'],[...args,engineFlag,'firefox'],[engineFlag,'firefox',...args,'--diagnostic-firefox-complete'],args])assert.throws(()=>f.api.__childOptions(value,{}),safe);
  for(const complete of [args,recoveryArgs()]){
   for(const value of [[engineFlag,'firefox',...complete],[...complete,engineFlag,'chromium']])assert.throws(()=>admit(value,{}),safe);
   assert.throws(()=>f.api.__childOptions(complete,{}),safe);
   for(const engine of ['chromium','firefox'])assert.deepEqual(f.api.__childOptions([engineFlag,engine,...complete],{}).browsers,[engine]);
  }
  for(const engine of ['chromium','firefox']){
   const selected=f.api.__childOptions([engineFlag,engine,...args],{}),plan=ownerExecutionPlan(selected);assert.deepEqual(plan.browsers,[engine]);assert.equal(plan.caseMs,240000);assert.equal(plan.supervisorMs,720000);assert.equal(plan.diagnosticOnly,false);
  }
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./basicswap-protocol-owner.mjs',import.meta.url)),'--owned-browser-child',engineFlag,canary,...args],{encoding:'utf8',timeout:5000,env:{PATH:process.env.PATH,HOME:process.env.HOME}});
  assert.equal(result.status,1);assert.ok(!result.stderr.includes(canary));assert.equal(result.stdout,'');const refusal=JSON.parse(result.stderr.trim());assert.ok(refusal.cause);
 }finally{await f.close();}
});
test('engine child matrix partitions recovery and continuation across both engines without omissions',async()=>{
 const f=await privatePeerSource();try{
  for(const args of [ordinaryArgs(),recoveryArgs()]){
   const options=admit(args,{}),parentPlan=ownerExecutionPlan(options),children=f.api.__childInvocations(args,options),observed=new Set(),expected=new Set();
   for(const engine of options.browsers)for(const scenario of parentPlan.scenarios)expected.add(engine+':'+scenario);
   const actualEngines=[];
   for(const child of children){
    assert.equal(child.job.command,process.execPath);assert.equal(child.timeoutMs,parentPlan.supervisorMs);assert.ok(Object.isFrozen(child.job.args));
    const selected=f.api.__childOptions(child.job.args.slice(2),{}),plan=ownerExecutionPlan(selected),engine=child.job.args[child.job.args.indexOf(engineFlag)+1];
    assert.ok(options.browsers.includes(engine),'Every child must select exactly one admitted engine');assert.deepEqual(plan.browsers,[engine]);assert.deepEqual(plan.scenarios,parentPlan.scenarios);assert.equal(plan.caseMs,parentPlan.caseMs);
    actualEngines.push(...plan.browsers);
    for(const engine of plan.browsers)for(const scenario of plan.scenarios){const key=engine+':'+scenario;assert.equal(observed.has(key),false);observed.add(key);}
   }
   assert.deepEqual(actualEngines,['chromium','firefox']);assert.deepEqual(observed,expected);
   if(options.recovery)for(const scenario of ['recovery-ready','recovery-pending-readback','recovery-ready-readback','recovery-prepared-readback','recovery-before-ready'])for(const engine of options.browsers)assert.ok(observed.has(engine+':'+scenario),'Every required recovery branch runs in each engine');
   args[1]='/changed';for(const child of children)assert.equal(child.job.args[child.job.args.indexOf('--pkg')+1],'/fixture');
  }
 }finally{await f.close();}
});

async function actualParentScheduler(api,run){
 const source=await readFile(new URL('./basicswap-protocol-owner.mjs',import.meta.url),'utf8'),tree=ts.createSourceFile('runner.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);const declaration=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='runOwnerChildren');assert.ok(declaration);
 return Function('ownerChildInvocations','runCheck','return ('+declaration.getText(tree)+');')(api.__childInvocations,run);
}
test('actual parent scheduling waits first recovery or continuation child terminal before the second engine',async()=>{
 const f=await privatePeerSource();try{
  for(const args of [ordinaryArgs(),recoveryArgs()]){
   const first=promptDeferred(),second=promptDeferred(),calls=[],options=admit(args,{});const run=await actualParentScheduler(f.api,(job,options)=>{calls.push({job,options});return calls.length===1?first.promise:second.promise;});
   let done=false;const running=run(args,options).then(()=>{done=true;});await promptTurn();assert.deepEqual(calls.map(x=>x.job.args[x.job.args.indexOf(engineFlag)+1]),['chromium']);assert.equal(done,false);
   first.resolve();await promptTurn();assert.deepEqual(calls.map(x=>x.job.args[x.job.args.indexOf(engineFlag)+1]),['chromium','firefox']);assert.equal(done,false);assert.ok(calls.every(x=>x.options.timeoutMs===ownerExecutionPlan(options).supervisorMs));second.resolve();await running;assert.equal(done,true);
  }
 }finally{await f.close();}
});
test('actual parent preserves first falsy refusal and never starts another recovery or continuation engine',async()=>{
 const f=await privatePeerSource();try{
  for(const args of [ordinaryArgs(),recoveryArgs()])for(const primary of [undefined,false,0,null,Error(canary)]){
   const terminal=promptDeferred();let calls=0,caught=false;const run=await actualParentScheduler(f.api,()=>{calls++;return terminal.promise;});
   const work=run(args,admit(args,{})).then(()=>{throw Error('unexpected success');},error=>{caught=true;assert.equal(error,primary);});await promptTurn();assert.equal(caught,false);terminal.reject(primary);await work;assert.equal(caught,true);assert.equal(calls,1);
  }
 }finally{await f.close();}
});

test('fixed diagnostic and basic owner scheduling keep their prior single child and execution plans',async()=>{
 const f=await privatePeerSource();try{
  for(const args of [[...ordinaryArgs(),'--diagnostic-firefox-complete'],['--pkg','/fixture','--wallet-pkg','/wallet']]){
   const options=admit(args,{}),children=f.api.__childInvocations(args,options),expected=ownerExecutionPlan(options);assert.equal(children[0].job.args.includes(engineFlag),false);
   const child=f.api.__childOptions(children[0].job.args.slice(2),{});assert.deepEqual(ownerExecutionPlan(child),expected);assert.equal(children[0].timeoutMs,expected.supervisorMs);
   let calls=0;const run=await actualParentScheduler(f.api,async()=>{calls++;});await run(args,options);assert.equal(calls,1);
  }
 }finally{await f.close();}
});

test('actual main selection uses admitted child engine and creates profile/peer inside each canonical case',async()=>{
 const f=await privatePeerSource();try{
  const text=await readFile(new URL('./basicswap-protocol-owner.mjs',import.meta.url),'utf8'),tree=ts.createSourceFile('runner.mjs',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),main=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='main');
  const first=main.body.statements[0].getText(tree);const select=Function('admitOwnerChild','ownerExecutionPlan','return function(args){'+first+';return {options,execution};}')(f.api.__childOptions,ownerExecutionPlan);
  for(const args of [ordinaryArgs(),recoveryArgs()])for(const engine of ['chromium','firefox']){
   const selected=select([engineFlag,engine,...args]);assert.deepEqual(selected.execution.browsers,[engine]);assert.deepEqual(selected.execution.scenarios,ownerExecutionPlan(admit(args,{})).scenarios);
  }
  const loops=[];function visit(n){if(ts.isForOfStatement(n))loops.push(n);ts.forEachChild(n,visit);}visit(main.body);
  const outer=loops.find(n=>ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='browsers'),inner=loops.find(n=>ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='scenarios');assert.ok(outer&&inner);
  const profiles=[];function findProfile(n){if(ts.isCallExpression(n)&&n.expression.getText(tree)==='withProfile')profiles.push(n);ts.forEachChild(n,findProfile);}findProfile(inner.statement);assert.ok(profiles.length>0);
  const peerCalls=[];function findPeer(n){if(ts.isCallExpression(n)&&n.expression.getText(tree)==='createPublicPeer')peerCalls.push(n);ts.forEachChild(n,findPeer);}for(const call of profiles)findPeer(call.arguments[1]);assert.ok(peerCalls.length>0);
 }finally{await f.close();}
});

const bidDiagnosticFlag='--diagnostic-chromium-continuation-bid';
test('fixed Chromium BID measurement is one existing complete case and cannot widen ordinary selection',async()=>{
 const f=await privatePeerSource();try{
  const args=[...ordinaryArgs(),bidDiagnosticFlag],options=admit(args,{}),plan=ownerExecutionPlan(options);
  assert.deepEqual(plan.browsers,['chromium']);assert.deepEqual(plan.scenarios,['complete']);assert.equal(plan.caseMs,420000);assert.equal(plan.supervisorMs,480000);assert.equal(plan.diagnosticOnly,true);
  const children=f.api.__childInvocations(args,options);assert.equal(children.length,1);assert.equal(children[0].job.args.includes(engineFlag),false);assert.equal(children[0].timeoutMs,480000);
  assert.deepEqual(ownerExecutionPlan(f.api.__childOptions(children[0].job.args.slice(2),{})),plan);
  let calls=0;await (await actualParentScheduler(f.api,async()=>{calls++;}))(args,options);assert.equal(calls,1);
  for(const bad of [[...args,bidDiagnosticFlag],[...args,'--diagnostic-firefox-complete'],[...ordinaryArgs(),'--diagnostic-firefox-complete',bidDiagnosticFlag],[bidDiagnosticFlag,...ordinaryArgs()],['--pkg','/fixture','--wallet-pkg','/wallet',bidDiagnosticFlag],[...ordinaryArgs().slice(0,5),bidDiagnosticFlag],[...ordinaryArgs(),bidDiagnosticFlag+'-extra'],[...ordinaryArgs(),'--job-ms','120000']])assert.throws(()=>admit(bad,{}),safe);
  assert.throws(()=>f.api.__childOptions([engineFlag,'firefox',...args],{}),safe);
  const previous=ownerExecutionPlan(admit([...ordinaryArgs(),'--diagnostic-firefox-complete'],{}));assert.deepEqual(previous.browsers,['firefox']);assert.equal(previous.caseMs,420000);
  const ordinary=ownerExecutionPlan(admit(ordinaryArgs(),{}));assert.deepEqual(ordinary.browsers,['chromium','firefox']);assert.equal(ordinary.caseMs,240000);assert.equal(ordinary.supervisorMs,720000);
 }finally{await f.close();}
});
test('constructor applies the same BID compute bound in ordinary and diagnostic modes',async context=>{
 const f=await privatePeerSource(),descriptor=Object.getOwnPropertyDescriptor(globalThis,'performance');let now=0;
 context.mock.timers.enable({apis:['setTimeout']});Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>now}});
 try{
  for(const selector of [undefined,CONTINUATION_BID_DIAGNOSTIC]){
   now=0;const {owner,worker,workerData}=await openContinuationPeer(f.api,selector);
   assert.equal(Object.hasOwn(workerData,'diagnosticSelector'),selector!==undefined);
   const jobs=continuationJobs(),connect=owner.continuation(jobs[0],'leader_connect');continuationReply(worker,jobs[0]);await connect;
   const bid=owner.continuation(jobs[1],'leader_bid');now=119999;context.mock.timers.tick(119999);assert.equal(worker.terminateCalls,0);
   continuationReply(worker,jobs[1],{elapsedMs:119999});await bid;
   const metadata=f.api.__peerMetadata(owner);assert.equal(metadata.diagnosticSelector,selector);assert.equal(metadata.jobs.at(-1).elapsedMs,119999);assert.equal(owner.metadata().browserFollowerPerformanceQualified,false);
   const msg=owner.continuation(jobs[2],'continuation_msg3'),denied=assert.rejects(msg,safe);context.mock.timers.tick(20000);await promptTurn();assert.equal(worker.terminateCalls,1);worker.finish();await denied;assert.equal(owner.metadata().jobs.at(-1).kind,'bid');
   assert.equal(f.api.__peerMetadata(owner).retirementState,'known');
  }
 }finally{context.mock.timers.reset();Object.defineProperty(globalThis,'performance',descriptor);await f.close();}
});
test('ordinary and diagnostic BID deadlines and malformed timing refuse with joined terminal and no completed row',async context=>{
 const f=await privatePeerSource(),descriptor=Object.getOwnPropertyDescriptor(globalThis,'performance');let now=0;
 context.mock.timers.enable({apis:['setTimeout']});Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>now}});
 try{
  for(const fault of ['ordinary','deadline','returned','fraction','negative','wrong-kind','spoof-policy','observed']){
   now=0;const selected=fault==='ordinary'?undefined:CONTINUATION_BID_DIAGNOSTIC,{owner,worker,workerData}=await openContinuationPeer(f.api,selected);
   assert.equal(Object.hasOwn(workerData,'diagnosticSelector'),selected!==undefined);
   const jobs=continuationJobs(),connect=owner.continuation(jobs[0],'leader_connect');continuationReply(worker,jobs[0]);await connect;
   const work=owner.continuation(jobs[1],'leader_bid'),denied=assert.rejects(work,safe);
   if(fault==='ordinary'||fault==='deadline')context.mock.timers.tick(120000);
   else {if(fault==='observed')now=120000;continuationReply(worker,jobs[1],fault==='returned'?{elapsedMs:120000}:fault==='fraction'?{elapsedMs:1.5}:fault==='negative'?{elapsedMs:-1}:fault==='wrong-kind'?{kind:'connect'}:fault==='spoof-policy'?{diagnosticSelector:CONTINUATION_BID_DIAGNOSTIC}:{elapsedMs:1});}
   await promptTurn();assert.equal(worker.terminateCalls,1);assert.deepEqual(owner.metadata().jobs.map(row=>row.kind),['connect']);worker.finish();await denied;
   assert.equal(owner.metadata().workerTerminal,true);assert.equal(owner.metadata().retirementState,'known');assert.throws(()=>owner.assertHealthy(),safe);
  }
  let spawned=0;await assert.rejects(f.api.__createPeer(inertPeerCapture(),()=>{spawned++;},false,CONTINUATION_BID_DIAGNOSTIC),safe);assert.equal(spawned,0);
  await assert.rejects(f.api.__createPeer(inertPeerCapture(),()=>{spawned++;},true,{jobMs:120000}),safe);assert.equal(spawned,0);
 }finally{context.mock.timers.reset();Object.defineProperty(globalThis,'performance',descriptor);await f.close();}
});


async function actualRefusalExpectation(){
 const path=fileURLToPath(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url));
 const source=ts.createSourceFile(path,await readFile(path,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const helper=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='rejected');assert.ok(helper);
 const ownerPath=fileURLToPath(new URL('../../extension/src/popup/protocol-owner.tsx',import.meta.url));
 const owner=ts.createSourceFile(ownerPath,await readFile(ownerPath,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const refusal=owner.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='ProtocolOwnerRefusal');assert.ok(refusal);
 const registry=owner.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(value=>ts.isIdentifier(value.name)&&value.name.text==='continuationFailures'));assert.ok(registry);
 // Isolated actual-source model; its registry cannot create a production diagnostic.
 const contents=registry.getText(owner)+'\n'+refusal.getText(owner)+'\n'+helper.getText(source)+'\nexport {rejected};export const seed=(error,snapshot)=>continuationFailures.set(error,{snapshot});';
 const compiled=await build({stdin:{contents,loader:'ts'},write:false,format:'esm',platform:'node'});
 return await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
}

test('actual expected-refusal helper retains matching rejection and refuses unexpected fulfillment',async()=>{
 const model=await actualRefusalExpectation(),owner={ProtocolOwnerRefusal:model.ProtocolOwnerRefusal};
 const clock=new owner.ProtocolOwnerRefusal('clock');
 assert.equal(await model.rejected(Promise.reject(clock),owner,'clock'),clock);
 assert.equal(await model.rejected(Promise.reject(clock),owner),clock);
 await assert.rejects(model.rejected(Promise.resolve(clock),owner,'clock'),error=>error instanceof Error&&error!==clock);
});

test('actual mismatched owner refusal preserves typed cause and private continuation diagnostic',async()=>{
 const model=await actualRefusalExpectation(),owner={ProtocolOwnerRefusal:model.ProtocolOwnerRefusal};
 const original=new owner.ProtocolOwnerRefusal('storage',Object.freeze({kind:'Refused',operation:1n,notWritten:null,cause:'owner live context refused'}));
 const snapshot=Object.freeze({firstSubcause:'stage-monotonic-expired',cleanupFailed:false});model.seed(original,snapshot);
 let caught=false;
 try{await model.rejected(Promise.reject(original),owner,'clock');}catch(error){
  caught=true;assert.equal(error,original);assert.equal(owner.ProtocolOwnerRefusal.continuationDiagnostic(error),snapshot);
  assert.deepEqual(boundedOwnerRefusal(error,17),{kind:'Refused',cause:'owner live context refused',notWritten:null,elapsedMs:17});
 }
 assert.equal(caught,true);
});

test('actual refusal expectation preserves falsy and hostile original rejection identities',async()=>{
 const model=await actualRefusalExpectation(),canonical={ProtocolOwnerRefusal:model.ProtocolOwnerRefusal};
 const hostileCause=new canonical.ProtocolOwnerRefusal('storage');let causeReads=0;
 Object.defineProperty(hostileCause,'cause',{get(){causeReads++;throw Error(canary);}});
 let classReads=0;const hostileClass=Object.defineProperty({},'ProtocolOwnerRefusal',{get(){classReads++;throw Error(canary);}});
 class HostileInstance{static [Symbol.hasInstance](){throw Error(canary);}}
 for(const [original,owner]of [[undefined,canonical],[false,canonical],[null,canonical],[0,canonical],['',canonical],
  [hostileCause,canonical],[Object.freeze({}),hostileClass],[Object.freeze({}),{ProtocolOwnerRefusal:HostileInstance}]]){
  let caught=false;try{await model.rejected(Promise.reject(original),owner,'clock');}catch(error){caught=true;assert.equal(error,original);}assert.equal(caught,true);
 }
 assert.equal(causeReads,1);assert.equal(classReads,1);
});

const storageDiagnosticFlag='--diagnostic-firefox-result-expiry';
test('fixed storage diagnostic selects only Firefox result-expiry at the original case budget',async()=>{
 const args=[...ordinaryArgs(),storageDiagnosticFlag],options=admit(args,{}),plan=ownerExecutionPlan(options);
 assert.deepEqual(plan.browsers,['firefox']);assert.deepEqual(plan.scenarios,['result-expiry']);assert.equal(plan.caseMs,240000);assert.equal(plan.diagnosticOnly,true);
 const ordinary=ownerExecutionPlan(admit(ordinaryArgs(),{}));assert.deepEqual(ordinary.browsers,['chromium','firefox']);assert.deepEqual(ordinary.scenarios,continuationScenarios);assert.equal(ordinary.caseMs,240000);assert.equal(ordinary.supervisorMs,720000);assert.equal(ordinary.diagnosticOnly,false);
 for(const bad of [[...args,storageDiagnosticFlag],[...args,'--diagnostic-firefox-complete'],[...ordinaryArgs(),'--diagnostic-firefox-complete',storageDiagnosticFlag],[storageDiagnosticFlag,...ordinaryArgs()],['--pkg','/fixture','--wallet-pkg','/wallet',storageDiagnosticFlag],[...ordinaryArgs(),storageDiagnosticFlag+'-extra'],[...ordinaryArgs(),'--case-ms','240000']])assert.throws(()=>admit(bad,{}),safe);
 const f=await privatePeerSource();try{const children=f.api.__childInvocations(args,options);assert.equal(children.length,1);const selected=f.api.__childOptions(children[0].job.args.slice(2),{});assert.deepEqual(ownerExecutionPlan(selected),plan);}finally{await f.close();}
});

/** Actual observer body with inert event targets and private clocks, not browser IDB proof. */
async function pendingObservationModel(){
 const path=fileURLToPath(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url)),text=await readFile(path,'utf8'),tree=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const factory=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='createContinuationPendingObservation');assert(factory);
 const captured=tree.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(value=>ts.isIdentifier(value.name)&&value.name.text==='continuationObservationNow'));assert(captured);
 const compiled=ts.transpile(captured.getText(tree)+'\n'+factory.getText(tree),{target:ts.ScriptTarget.ES2022});let now=0,next=0,privateReads=0;const timers=new Map(),calls=[],created=[];
 class Transaction extends EventTarget{
  constructor(mode){super();this.mode=mode;this.removals=[];this.failRemove=false;Object.defineProperty(this,'privateValue',{get(){privateReads++;throw Error(canary);}});}
  addEventListener(type,callback,options){super.addEventListener(type,callback,options);}
  removeEventListener(type,callback){this.removals.push(type);if(this.failRemove)throw undefined;super.removeEventListener(type,callback);}
 }
 class Database{
  constructor(name='public-protocol-model'){this.name=name;}
  transaction(...args){calls.push({receiver:this,args});if(this.throwOriginal)throw this.originalError;const tx=new Transaction('readwrite');created.push(tx);return tx;}
 }
 const original=Object.getOwnPropertyDescriptor(Database.prototype,'transaction'),global={setTimeout(work,ms){assert.equal(ms,50);const id=++next;timers.set(id,work);return id;},clearTimeout(id){timers.delete(id);}};
 const create=new Function('performance','globalThis','IDBDatabase','PROTOCOL_DB',compiled+';return createContinuationPendingObservation;')({now:()=>now},global,Database,'public-protocol-model');
 return {create,Database,Transaction,original,calls,created,timers,setNow:value=>{now=value;},tick(value){now=value;const [id,work]=timers.entries().next().value;timers.delete(id);work();},reads:()=>privateReads};
}
const pendingEnvelope=observation=>({schema:1,firstSubcause:'unknown',cleanupFailed:false,calls:[],overflow:false,pendingWork:observation});
test('actual transaction wrapper forwards identities and terminals without reading callback properties or private arguments',async()=>{
 const m=await pendingObservationModel(),observer=m.create(),db=new m.Database(),other=new m.Database('unrelated-model');let argReads=0;const names=new Proxy([],{get(){argReads++;throw Error(canary);}}),options={durability:'strict'};
 const tx=db.transaction(names,'readwrite',options);assert.equal(tx,m.created[0]);assert.equal(m.calls[0].receiver,db);assert.equal(m.calls[0].args[0],names);assert.equal(m.calls[0].args[2],options);other.transaction(names);assert.equal(observer.snapshot().started,1);
 const complete=()=>{},abort=()=>{};tx.oncomplete=complete;tx.onabort=abort;m.setNow(25);tx.dispatchEvent(new Event('complete'));assert.equal(tx.oncomplete,complete);assert.equal(tx.onabort,abort);assert.equal(observer.snapshot().complete,1);assert.equal(observer.snapshot().pending,0);
 db.throwOriginal=true;db.originalError=undefined;let caught=false;try{db.transaction(names);}catch(error){caught=true;assert.equal(error,undefined);}assert(caught);assert.equal(argReads,0);assert.equal(m.reads(),0);
 observer.nativeSettled();observer.retire();assert.deepEqual(Object.getOwnPropertyDescriptor(m.Database.prototype,'transaction'),m.original);assert.equal(m.timers.size,0);const copied=boundedContinuationDiagnostic(pendingEnvelope(observer.snapshot()));assert(copied);assert.equal(copied.pendingWork.phase,'retired');assert.equal(copied.pendingWork.observerFailed,false);assert.equal(JSON.stringify(copied).includes(canary),false);
});
test('actual terminal listener remains owned after native settlement until actual complete or abort',async()=>{
 const m=await pendingObservationModel(),observer=m.create(),db=new m.Database(),tx=db.transaction(['opaque']);observer.nativeSettled();assert.equal(observer.snapshot().pending,1);assert.equal(observer.snapshot().phase,'native-settled');m.setNow(70);tx.dispatchEvent(new Event('abort'));assert.equal(observer.snapshot().abort,1);assert.equal(observer.snapshot().pending,0);observer.retire();assert.equal(observer.snapshot().listenersDetached,true);
 const pending=m.create();new m.Database().transaction(['opaque']);pending.nativeSettled();assert.throws(()=>pending.retire());assert.equal(pending.snapshot().pending,1);assert.equal(pending.snapshot().observerFailed,true);assert.equal(pending.snapshot().listenersDetached,true);assert.equal(pending.snapshot().wrapperRestored,true);
});
test('heartbeat includes an unyielded final gap and cancellation prevents late ticks',async()=>{
 const m=await pendingObservationModel(),observer=m.create();m.tick(50);assert.equal(observer.snapshot().heartbeat.ticks,1);const late=[...m.timers.values()][0];m.setNow(1050);observer.nativeSettled();const beat=observer.snapshot().heartbeat;assert.equal(beat.settlementGapMs,1000);assert.equal(beat.maxGapMs,1000);assert.equal(m.timers.size,0);late();assert.deepEqual(observer.snapshot().heartbeat,beat);observer.retire();assert.equal(observer.snapshot().timerCanceled,true);
});
test('bounded observations forward overflowed work and refuse cleanup without inventing a terminal',async()=>{
 const m=await pendingObservationModel(),observer=m.create(),db=new m.Database();for(let n=0;n<70;n++){const tx=db.transaction(['opaque']);tx.dispatchEvent(new Event('complete'));}
 assert.equal(m.calls.length,70);assert(observer.snapshot().transactions.length<=64);assert.equal(observer.snapshot().overflow,true);assert.equal(observer.snapshot().observerFailed,true);observer.nativeSettled();assert.throws(()=>observer.retire());assert.equal(m.timers.size,0);
 const other=m.create(),tx=new m.Database().transaction(['opaque']);tx.failRemove=true;tx.dispatchEvent(new Event('complete'));other.nativeSettled();assert.throws(()=>other.retire(),error=>error instanceof AggregateError&&error.errors.some(value=>value===undefined));assert.equal(other.snapshot().listenersDetached,false);assert.equal(other.snapshot().observerFailed,true);
 const replaced=m.create(),foreign=function(){return 'foreign';};m.Database.prototype.transaction=foreign;replaced.nativeSettled();assert.throws(()=>replaced.retire());assert.equal(m.Database.prototype.transaction,foreign);assert.equal(replaced.snapshot().wrapperRestored,false);
});
test('closed pending-work projection rejects getters private fields inconsistent counts and forged terminal labels',async()=>{
 const m=await pendingObservationModel(),observer=m.create(),tx=new m.Database().transaction(['opaque']);tx.dispatchEvent(new Event('complete'));observer.nativeSettled();observer.retire();const value=observer.snapshot();assert(boundedContinuationDiagnostic(pendingEnvelope(value)));
 const copy=()=>structuredClone(value);for(const mutate of [v=>{v.privateValue=canary;},v=>{v.pending++;},v=>{v.transactions[0].terminal='success';},v=>{v.transactions[0].endMs=Infinity;},v=>{v.heartbeat.ticks=8193;},v=>{v.overflow=true;},v=>{v.phase='unbounded';}]){const v=copy();mutate(v);assert.equal(boundedContinuationDiagnostic(pendingEnvelope(v)),null);}
 let reads=0;const accessor=copy();Object.defineProperty(accessor,'heartbeat',{get(){reads++;throw Error(canary);}});assert.equal(boundedContinuationDiagnostic(pendingEnvelope(accessor)),null);
 const array=[];Object.defineProperty(array,'0',{get(){reads++;throw Error(canary);},enumerable:true});assert.equal(boundedContinuationDiagnostic(pendingEnvelope({...copy(),transactions:array})),null);assert.equal(reads,0);
});

test('actual fixture finalizer waits owner and wallet terminals before observer retirement without masking falsy primary',async()=>{
 const path=fileURLToPath(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url)),text=await readFile(path,'utf8'),tree=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),fn=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='runLeaderPreparation');assert(fn?.body);
 const outer=[...fn.body.statements].reverse().find(node=>ts.isTryStatement(node)&&node.finallyBlock);assert(outer?.finallyBlock);const retained=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='retainContinuationCleanup');assert(retained);
 const code=ts.transpile('let continuationFailure,continuationPrivateFailure={primary:PRIMARY,cleanup:[]};'+retained.getText(tree)+'\nasync function run(){'+outer.finallyBlock.statements.map(node=>node.getText(tree)).join('\n')+'}\n',{target:ts.ScriptTarget.ES2022});
 for(const primary of [undefined,false,null]){let release,done=false;const order=[],terminal=new Promise(resolve=>{release=resolve;}),values={PRIMARY:primary,IDBObjectStore:{prototype:{}},originalLedgerGet(){},originalLedgerPut(){},continuation:true,nativeComplete:undefined,nativeMaterialize:undefined,native:{PlatformOwnedJournal:{prototype:{}}},nativePrepare(){},nativeObserve(){},bitcoin:{},sign(){},handle:{async close(){order.push('owner-start');await terminal;order.push('owner-terminal');}},walletKeystore:{async lock(){order.push('wallet-terminal');}},continuationPendingWork:{retire(){order.push('observer-retired');throw undefined;}},trade:false};
  const helper=new Function(...Object.keys(values),'let password="";'+code+';return {run,inspect:()=>continuationPrivateFailure};')(...Object.values(values));const work=helper.run().then(()=>{done=true;});await Promise.resolve();assert.equal(done,false);assert.deepEqual(order,['owner-start']);release();await work;assert.deepEqual(order,['owner-start','owner-terminal','wallet-terminal','observer-retired']);assert.equal(helper.inspect().primary,primary);assert.deepEqual(helper.inspect().cleanup,[undefined]);
 }
});
test('actual dedicated bundle entry invokes only the fixed zero-argument diagnostic and leaves ordinary dispatch intact',async()=>{
 const path=fileURLToPath(new URL('./basicswap-protocol-owner.mjs',import.meta.url)),text=await readFile(path,'utf8'),tree=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),bundle=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='bundle');assert(bundle?.body);
 const statement=bundle.body.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(value=>ts.isIdentifier(value.name)&&value.name.text==='source'));assert(statement);
 const entry=new Function('options','driver','boundedOwnerRefusal',statement.getText(tree)+';return source;');
 for(const selected of [false,true]){const generated=entry({continuation:true,diagnosticStorage:selected},'/fixed/public-fixture.ts',boundedOwnerRefusal);const parsed=ts.createSourceFile('entry.ts',generated,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);assert.equal(parsed.parseDiagnostics.length,0);const imports=parsed.statements.filter(node=>ts.isImportDeclaration(node)).flatMap(node=>node.importClause?.namedBindings?.elements??[]);const run=imports.find(value=>value.name.text==='run');assert.equal(run.propertyName.text,selected?'runLeaderResultExpiryDiagnostic':'runLeaderContinuation');let calls=[];const visit=node=>{if(ts.isCallExpression(node)&&node.expression.getText(parsed)==='run')calls.push(node.arguments.length);ts.forEachChild(node,visit);};visit(parsed);assert.deepEqual(calls,[selected?0:1]);}
});

test('actual stock packet source digest binds the fixed owned messaging namespace owner',async()=>{
 const text=await readFile(new URL('./basicswap-protocol-owner.mjs',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.mjs',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const node=tree.statements.find(item=>ts.isFunctionDeclaration(item)&&item.name?.text==='stockPacket');assert(node);
 let namespace='original',passedDigest;const observed=new Set();
 const digest=value=>createHash('sha256').update(value).digest('hex');
 const bytes=async(path)=>{observed.add(path);return Buffer.from(path.endsWith('/basicswap/outbox.rs')?namespace:path);};
 const spawn=(_python,args)=>{
  passedDigest=args[args.indexOf('--source-sha256')+1];const native=args[args.indexOf('--native-sha256')+1];
  const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.kill=()=>assert.fail('inert child has already-known successful terminal');
  queueMicrotask(()=>{child.stdout.emit('data',Buffer.from(JSON.stringify({schema:1,digest:'1'.repeat(64),nativeSha256:native,connect:[1]})));child.emit('close',0);});return child;
 };
 const actual=new Function('createHash','root','bytes','join','sha256','spawn',node.getText(tree).replace(/^export /,'')+';return stockPacket;')(createHash,'/inert-source',bytes,join,digest,spawn);
 await actual({nativeBinary:'/inert-binary',python:'/inert-python',reference:'/inert-stock'});const before=passedDigest;
 assert(observed.has('/inert-source/crates/swap-core/src/basicswap/outbox.rs'));
 namespace='changed-fixed-namespace-owner';await actual({nativeBinary:'/inert-binary',python:'/inert-python',reference:'/inert-stock'});assert.notEqual(passedDigest,before);
});


test('public verifier failures retain source-owned stages and reject forged diagnostics',async()=>{
  const {verifyContinuationPublic,admitContinuationOracleResult}=await import('./basicswap-protocol-owner.mjs');
  await assert.rejects(verifyContinuationPublic('',{}),error=>{
    assert.deepEqual(ownerFailureProjection(error),{kind:'continuation-public-oracle-refused',stage:'arguments'});return true;
  });
  let caught;try{admitContinuationOracleResult({},'1'.repeat(64));}catch(error){caught=error;}
  assert.equal(ownerFailureProjection(caught).kind,'continuation-public-oracle-refused');
  assert.equal(ownerFailureProjection(caught).stage,'metadata-fields');
  const counterfeit=new Error('Continuation public oracle refused.');
  assert.deepEqual(ownerFailureProjection(counterfeit),{kind:'unknown-owner-failure'});
});

test('public verifier startup preserves bounded OS cause without the interpreter path',async()=>{
  const {verifyContinuationPublic}=await import('./basicswap-protocol-owner.mjs');
  const missing=join(tmpdir(),'smirk-missing-public-verifier-'+process.pid);
  await assert.rejects(verifyContinuationPublic('{}',{python:missing,reference:join(tmpdir(),'smirk-unused-public-reference')}),error=>{
    const diagnostic=ownerFailureProjection(error);assert.equal(diagnostic.kind,'continuation-public-oracle-refused');
    assert.equal(diagnostic.stage,'startup');assert.equal(diagnostic.code,'ENOENT');
    assert.ok(!JSON.stringify(diagnostic).includes(missing));return true;
  });
});


test('public verifier retains an actual bounded child refusal and withholds unknown output', {skip:process.platform==='win32'}, async()=>{
  const {verifyContinuationPublic}=await import('./basicswap-protocol-owner.mjs');
  await directory(async path=>{
    const interpreter=join(path,'public-verifier.mjs');
    for(const cause of ['stock_sighash_differs',canary]){
      const source='#!'+process.execPath+'\nprocess.stdin.resume();process.stdin.once("end",()=>{process.stdout.write('+JSON.stringify(JSON.stringify({ok:false,cause}))+');process.exitCode=1;});\n';
      await writeFile(interpreter,source,{mode:0o700});
      await assert.rejects(verifyContinuationPublic('{}',{python:interpreter,reference:path}),error=>{
        const diagnostic=ownerFailureProjection(error);assert.equal(diagnostic.kind,'continuation-public-oracle-refused');
        assert.equal(diagnostic.stage,'stock-refused');assert.equal(diagnostic.cause,cause===canary?null:cause);assert.equal(diagnostic.exitCode,1);
        assert.ok(!JSON.stringify(diagnostic).includes(path));assert.ok(!JSON.stringify(diagnostic).includes(canary));return true;
      });
    }
  });
});


test('actual historical consent bodies retain early owner refusal before missing dialogs',async()=>{
 const {awaitOwnerConsent}=await promptFixture();
 const path=new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url);
 const source=await readFile(path,'utf8'),tree=ts.createSourceFile(path.pathname,source,ts.ScriptTarget.Latest,true);
 const bodies=new Map();
 const visit=node=>{
  if(ts.isBlock(node))for(let i=0;i<node.statements.length;i++){
   const start=node.statements[i];if(!ts.isVariableStatement(start))continue;
   const name=start.declarationList.declarations[0]?.name;
   if(!name||!ts.isIdentifier(name)||!['canceled','expiring','opening'].includes(name.text))continue;
   if(!start.getText(tree).includes('openHistoricalPrepared(expected.locatorId)'))continue;
   const selected=[];
   for(let j=i;j<node.statements.length;j++){
    const statement=node.statements[j];
    if(j>i&&(ts.isVariableStatement(statement)&&statement.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text==='historical')
     ||ts.isExpressionStatement(statement)&&ts.isAwaitExpression(statement.expression)&&statement.expression.expression.getText(tree)==='walletKeystore.lock()'
     ||ts.isExpressionStatement(statement)&&ts.isDeleteExpression(statement.expression)))break;
    selected.push(statement.getText(tree));
   }
   bodies.set(name.text,ts.transpileModule(selected.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText);
  }
  ts.forEachChild(node,visit);
 };visit(tree);
 for(const name of ['canceled','expiring','opening']){
  assert.ok(bodies.has(name),`actual historical ${name} body is exercised`);
  for(const reason of [Object.freeze({cause:'storage'}),undefined,false]){
   let promptCalls=0,caught=false;
   const operation=Promise.reject(reason);
   const run=new (Object.getPrototypeOf(async function(){}).constructor)('owner','expected','awaitOwnerConsent','wait','button','document',`let phase;${bodies.get(name)}`);
   try{await run({openHistoricalPrepared:()=>operation},{locatorId:'synthetic-public-locator'},awaitOwnerConsent,
    async()=>{promptCalls++;throw new Error('Synthetic unavailable prompt.');},async()=>{promptCalls++;throw new Error('Synthetic unavailable control.');},{});}
   catch(error){caught=true;assert.equal(error,reason);}
   assert.ok(caught);assert.equal(promptCalls,0,'already refused owner must not start dialog work');
  }
 }
});


test('actual recovery failure report retains its fixed admitted scenario',async()=>{
 const source=await readFile(new URL('./basicswap-protocol-owner.mjs',import.meta.url),'utf8');
 const tree=ts.createSourceFile('owner.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let expression;
 const visit=node=>{
  if(ts.isCallExpression(node)&&node.expression.getText(tree)==='console.error'&&node.arguments.length===1){
   const json=node.arguments[0];if(ts.isCallExpression(json)&&json.expression.getText(tree)==='JSON.stringify'){
    const object=json.arguments[0];if(ts.isObjectLiteralExpression(object)&&object.properties.some(property=>{if(!ts.isSpreadAssignment(property))return false;let value=property.expression;while(ts.isParenthesizedExpression(value))value=value.expression;return ts.isConditionalExpression(value)&&ts.isIdentifier(value.condition)&&value.condition.text==='failure';}))expression=object.getText(tree);
   }
  }ts.forEachChild(node,visit);
 };visit(tree);assert.ok(expression,'actual recovery catch report is exercised');
 const emit=new Function('name','scenario','checkpoint','phase','failure','recoveryStage','nodeFailure',`return ${expression};`);
 const options=admit(['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--prepared-recovery'],{});
 for(const scenario of ownerExecutionPlan(options).scenarios){
  const value=emit('chromium',scenario,{phase:'recovery_open'},'recovery_open_password',{kind:'Unknown',cause:'unknown'},'reopen',{kind:'unknown-owner-failure'});
  assert.equal(value.scenario,scenario);assert.equal(value.engine,'chromium');assert.equal(value.refusal.cause,'unknown');
 }
});


test('actual idle-consent expiry body waits for consent, revokes custody and freshly unlocks',async()=>{
 const source=await readFile(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true);let body;
 const visit=node=>{if(ts.isBlock(node)&&node.statements.some(statement=>ts.isVariableStatement(statement)
  &&statement.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text==='expiring'))
  &&node.statements.some(statement=>ts.isVariableStatement(statement)&&statement.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text==='original')))
  body=ts.transpileModule(node.getText(tree).slice(1,-1),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  ts.forEachChild(node,visit);};visit(tree);assert.ok(body);
 const {awaitOwnerConsent}=await promptFixture();
 const run=new (Object.getPrototypeOf(async function(){}).constructor)('walletKeystore','owner','expected','awaitOwnerConsent','wait','document','check','WalletLockedError','password',`let phase;${body}`);
 class Locked extends Error{};class Refusal extends Error{constructor(cause){super();this.cause=cause;}}
 for(const refusal of [null,new Refusal('database')]){
  const operation=promptDeferred(),controller=new AbortController(),wallet={},events=[];let prompt=false,unlocks=0;
  const keystore={getUnlocked(){events.push('wallet');if(wallet.sessionExpiresAtMs!==undefined){assert.ok(prompt,'expiry must follow consent');assert.ok(wallet.sessionExpiresAtMs<Date.now());prompt=false;controller.abort();operation.reject(new Refusal('clock'));throw new Locked();}return wallet;},
   captureSessionSignal(value){assert.equal(value,wallet);return controller.signal;},async unlock(){unlocks++;}};
  const owner={ProtocolOwnerRefusal:Refusal,openHistoricalPrepared(){events.push('open');assert.equal(wallet.sessionExpiresAtMs,undefined,'full read has no short synthetic expiry');if(refusal)operation.reject(refusal);return operation.promise;}};
  const executing=run(keystore,owner,{locatorId:'synthetic'},awaitOwnerConsent,async predicate=>{events.push('consent');prompt=true;assert.ok(predicate());},
   {querySelector(){return prompt?{}:null;}},(value,message)=>assert.ok(value,message),Locked,'synthetic');
  if(refusal){await assert.rejects(executing,error=>error===refusal);assert.equal(controller.signal.aborted,false);assert.equal(unlocks,0);assert.equal(wallet.sessionExpiresAtMs,undefined);}
  else{await executing;assert.equal(unlocks,1);assert.equal(controller.signal.aborted,true);assert.ok(events.indexOf('consent')<events.lastIndexOf('wallet'));}
 }
});


test('actual historical observation retains its captured expiry and joins catalog drain',async()=>{
 const source=await readFile(new URL('../../extension/src/popup/protocol-owner.tsx',import.meta.url),'utf8');
 const tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let body;
 const visit=node=>{if(ts.isFunctionDeclaration(node)&&node.name?.text==='recoveryObservation')body=node.body.getText(tree).slice(1,-1);ts.forEachChild(node,visit);};visit(tree);assert.ok(body);
 const js=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const run=new (Object.getPrototypeOf(async function(){}).constructor)('walletKeystore','api','clock','performance','setTimeout','clearTimeout','fail','captureNativeRecoveryCatalog','ensureSessionSecrets',js);
 const session=new AbortController(),wallet={sessionExpiresAtMs:12000},terminal=promptDeferred();let wall=10000,mono=0,timer,delay,cleared=false,closes=0;
 class Refusal extends Error{constructor(cause){super();this.cause=cause;}}
 const catalog={close(){closes++;return terminal.promise;}};
 const observation=await run({getUnlocked:()=>wallet,assertUnlockedWallet:value=>assert.equal(value,wallet),captureSessionSignal:()=>session.signal,captureSessionGeneration:()=>1},
  {getBackendGeneration:()=>1},()=>wall,{now:()=>mono},(callback,ms)=>{timer=callback;delay=ms;return 1;},()=>{cleared=true;},cause=>{throw new Refusal(cause);},async value=>{assert.equal(value,wallet);return catalog;},async value=>{assert.equal(value,wallet);});
 assert.equal(delay,2000);assert.equal(observation.signal.aborted,false);observation.check();
 delete wallet.sessionExpiresAtMs;wall=12001;mono=2001;
 assert.throws(()=>observation.check(),error=>error instanceof Refusal&&error.cause==='clock');
 timer();assert.equal(observation.signal.aborted,true);assert.ok(closes>0);assert.equal(session.signal.aborted,false,'observation expiry does not fabricate wallet revocation');
 let drained=false;observation.close();const drain=observation.catalog.close().then(()=>{drained=true;});
 await promptTurn();assert.equal(drained,false,'caller must retain actual catalog close until its terminal');
 terminal.resolve();await drain;assert.equal(drained,true);assert.equal(cleared,true);
});

test('actual recovery runner separates catalog cost from the unchanged historical bound',async()=>{
 const source=await readFile(new URL('./basicswap-protocol-owner.mjs',import.meta.url),'utf8');
 const tree=ts.createSourceFile('owner.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let body;
 const visit=node=>{if(ts.isTryStatement(node)&&node.tryBlock.statements.some(statement=>ts.isVariableStatement(statement)&&statement.declarationList.declarations.some(d=>d.name.getText(tree)==='expected'&&d.initializer?.getText(tree).startsWith('admitRecoveryPublic('))))body=node.tryBlock.getText(tree).slice(1,-1);ts.forEachChild(node,visit);};visit(tree);assert.ok(body);
 const storage=await readFile(new URL('./basicswap-protocol-storage.mjs',import.meta.url),'utf8'),storageTree=ts.createSourceFile('storage.mjs',storage,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const boundedSource=storageTree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='bounded').getText(storageTree).replace(/^export /,'');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 for(const fault of ['none','catalog-refusal','historical-held']){
  let now=0,next=1;const timers=new Map(),events=[],bounds=[];
  const schedule=(fn,ms)=>{const id=next++;timers.set(id,{at:now+ms,fn});return id;},clear=id=>timers.delete(id);
  const flush=async()=>{for(let i=0;i<40;i++)await Promise.resolve();};
  const advance=async end=>{for(;;){const row=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!row)break;now=row[1].at;timers.delete(row[0]);row[1].fn();await flush();}now=end;await flush();};
  const sleep=ms=>new Promise(resolve=>schedule(resolve,ms));
  const actualBounded=new Function('setTimeout','clearTimeout',boundedSource+';return bounded;')(schedule,clear);
  const checkedBounded=(work,label,ms)=>{bounds.push({label,ms,at:now});return actualBounded(work,label,ms);};
  const reason=Object.freeze({cause:'catalog-genuine-refusal'}),expected={expiredRequired:false,properties:['original']};
  const fixture={run:async()=>expected,catalog:async()=>{events.push('catalog-start');await sleep(40000);events.push('catalog-terminal');if(fault==='catalog-refusal')throw reason;return ['catalog-property'];},reopen:async()=>{events.push('historical-start');if(fault==='historical-held')return new Promise(()=>{});await sleep(8000);events.push('historical-terminal');return ['historical-property'];}};
  const page={evaluate:(fn,input)=>fn(input)},loaded={page,phaseTracker:{},blocked:()=>0};
  const run=new AsyncFunction('page','name','scenario','admitRecoveryPublic','bounded','restart','pageAt','origin','protocolOwnerFixture','assert',`let password='synthetic',activePage,activeTracker,properties,recoveryStage;${body}\nreturn properties;`);
  let settled=false,caught,value;const running=run(page,'firefox','recovery-ready',v=>v,checkedBounded,async()=>({}),async()=>loaded,'http://127.0.0.1',fixture,assert).then(v=>{value=v;settled=true;},e=>{caught=e;settled=true;});
  await flush();await advance(45000);
  assert.ok(events.includes('catalog-terminal'),'full independent catalog work completes first');
  if(fault==='catalog-refusal'){assert.equal(caught,reason);assert.ok(!events.includes('historical-start'));}
  else{
   assert.equal(settled,false,'catalog cost cannot spend the historical operation budget');
   assert.ok(events.indexOf('catalog-terminal')<events.indexOf('historical-start'));
   if(fault==='none'){await advance(48000);assert.ok(value.includes('catalog-property'));assert.ok(events.includes('historical-terminal'));}
   else{await advance(85000);assert.match(caught.message,/historical recovery: deadline exceeded/);}
  }
  await running;assert.equal(timers.size,0);
  assert.equal(bounds.find(v=>v.label.endsWith('recovery catalog integrity')).ms,45000);
  if(fault!=='catalog-refusal')assert.equal(bounds.find(v=>v.label.endsWith('historical recovery')).ms,45000);
 }
});

test('actual catalog integrity body retains named capacity, complete pages and overflow refusal',async()=>{
 const source=await readFile(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true);let body;
 const visit=node=>{if(ts.isFunctionDeclaration(node)&&node.name?.text==='recoveryCatalogIntegrity')body=ts.transpileModule(node.body.getText(tree).slice(1,-1),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;ts.forEachChild(node,visit);};visit(tree);assert.ok(body);
 body=body.replace("await import('../../extension/src/popup/singletons')",'singletons').replace("await import('../../core/src/swaps/basicswap/protocol-recovery-catalog')",'catalogModule').replace("await import('../../core/src/swaps/basicswap/protocol-recovery')",'recoveryModule');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 for(const fault of ['none','page-omission','overflow-accepted']){
  const hash=value=>createHash('sha256').update(value).digest('hex'),namespace='synthetic-namespace',id=hash('original');
  const original={kind:'locator',id,descriptor:JSON.stringify({reservation:{operationId:'original'}}),phase:'Ready',revision:1,prepared:{}},index={kind:'index',revision:1,entries:[{id}]};
  const rows=new Map(),authority=new Map();const key=value=>JSON.stringify([namespace,value]);rows.set(key(id),original);authority.set(key('anchor'),{});authority.set(key('index'),index);
  const codec={namespace,open:structuredClone,seal:structuredClone};let closed=false,dbClosed=false,namedCapacity=false,overflow=false;const visited=new Set();
  const database={close(){dbClosed=true;},transaction(){const tx={objectStore(name){const map=name==='authority'?authority:rows;return {get(k){return {result:map.get(JSON.stringify(k))};},put(v,k){map.set(JSON.stringify(k),v);},add(v,k){map.set(JSON.stringify(k),v);},delete(k){map.delete(JSON.stringify(k));}};}};queueMicrotask(()=>tx.oncomplete?.());return tx;}};
  const indexedDB={open(){const request={result:database};queueMicrotask(()=>request.onsuccess());return request;}};
  class Catalog{async read(value){assert.equal(value,id);if(!authority.has(key('anchor')))throw new Error('missing authority');namedCapacity ||= rows.size>1;return rows.get(key(id));}async enroll(){throw new Error('not empty');}async list(cursor){const all=authority.get(key('index')).entries,start=cursor??0,page=all.slice(start,start+32);for(const row of page)visited.add(row.id);return {entries:fault==='page-omission'?page.slice(1):page,next:start+32<all.length?start+32:null};}async registerPending(){overflow=true;if(fault==='overflow-accepted')return;throw {cause:'capacity',outcome:'ConfirmedNotWritten'};}async close(){closed=true;}}
  const owner={async listNativeRecoveryLocators(){for(const k of rows.keys()){const v=JSON.parse(k);if(v.length!==2||typeof v[1]!=='string')throw new Error('orphan');}return {};}};
  const run=new AsyncFunction('wallet','id','owner','capacity','singletons','catalogModule','recoveryModule','indexedDB','check','sha256','bytesToHex','checkpoint',`let phase;${body}`);
  const executing=run({},id,owner,true,{walletKeystore:{captureNativeRecoveryCatalogCodec:async()=>codec}},{NativeRecoveryCatalog:Catalog},{NATIVE_RECOVERY_DB:'synthetic',nativeRecoveryLocatorId:text=>hash(text),nativeRecoveryEnvelopeDigest:value=>hash(JSON.stringify(value)),recoveryDigest:value=>hash(value)},indexedDB,(v,m)=>assert.ok(v,m),value=>createHash('sha256').update(value).digest(),value=>Buffer.from(value).toString('hex'),async()=>{});
  if(fault==='none'){
   await executing;assert.ok(namedCapacity);assert.ok(overflow);assert.deepEqual(visited,new Set([...rows.values()].map(row=>row.id)));assert.ok(rows.size>32,'capacity fixture spans multiple pages');
  }else await assert.rejects(executing,fault==='page-omission'?/enumeration omitted/:/overflow did not refuse/);
  assert.ok(closed&&dbClosed,'all source fixture resources retire on success and failure');
 }
});

test('actual separate catalog phase preserves selected checks and joins fresh-custody retirement',async()=>{
 const source=await readFile(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true);let body;
 const visit=node=>{if(ts.isFunctionDeclaration(node)&&node.name?.text==='runRecoveryCatalogChecks')body=ts.transpileModule(node.body.getText(tree).slice(1,-1),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;ts.forEachChild(node,visit);};visit(tree);assert.ok(body);
 body=body.replace("await import('../../extension/src/popup/singletons')",'singletons').replace("await import('../../extension/src/popup/protocol-owner')",'ownerModule');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 for(const expected of [{expectedReady:true,expiredRequired:false},{expectedReady:true,expiredRequired:true},{expectedReady:false,expiredRequired:false}]){
  const terminal=promptDeferred(),wallet={},events=[],fetcher=()=>{};let done=false;
  const globals={fetch:fetcher},singletons={walletKeystore:{async unlock(){events.push('unlock');},getUnlocked:()=>wallet,async lock(){events.push('lock');await terminal.promise;events.push('retired');}}};
  const run=new AsyncFunction('password','expected','initializeRecoveryFixture','singletons','ownerModule','records','recoveryLedgerDigest','recoveryCatalogIntegrity','globalThis','location','check','checkpoint',`let phase;${body}`);
  const executing=run('synthetic',{...expected,locatorId:'original'},async()=>events.push('init'),singletons,{listNativeRecoveryLocators:async()=>({entries:[{id:'original'}]})},async()=>new Map([['original','unchanged']]),async()=> 'unchanged',async(value,id,owner,capacity)=>{assert.equal(value,wallet);assert.equal(id,'original');assert.equal(capacity,expected.expectedReady&&!expected.expiredRequired);events.push('integrity');},globals,{origin:'http://127.0.0.1'},(v,m)=>assert.ok(v,m),async()=>{}).then(v=>{done=true;return v;});
  for(let i=0;i<30;i++)await Promise.resolve();assert.ok(events.includes('integrity'));assert.ok(events.includes('lock'));assert.equal(done,false);assert.equal(globals.fetch,fetcher);
  terminal.resolve();assert.ok((await executing).length);assert.ok(events.includes('retired'));assert.equal(done,true);
 }
});

test('actual catalog entry acknowledges its phase before held initialization and retirement',async()=>{
 const source=await readFile(new URL('../fixtures/basicswap-protocol-owner.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('fixture.ts',source,ts.ScriptTarget.Latest,true);let body;
 const visit=node=>{if(ts.isFunctionDeclaration(node)&&node.name?.text==='runRecoveryCatalogChecks')body=ts.transpileModule(node.body.getText(tree).slice(1,-1),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;ts.forEachChild(node,visit);};visit(tree);assert.ok(body);
 body=body.replace("await import('../../extension/src/popup/singletons')",'singletons').replace("await import('../../extension/src/popup/protocol-owner')",'ownerModule');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor,gate=promptDeferred(),retirement=promptDeferred(),reporter=promptDeferred(),events=[],wallet={};let initialized=false,done=false,lockEntered=false,lockTerminal=false;
 const tracker=createOwnerPhaseTracker(()=>100),checkpoint=async next=>{events.push(next);tracker.record(next);if(next==='recovery_catalog_retire')await reporter.promise;};
 const run=new AsyncFunction('password','expected','initializeRecoveryFixture','singletons','ownerModule','records','recoveryLedgerDigest','recoveryCatalogIntegrity','globalThis','location','check','checkpoint',`let phase;${body}`);
 const running=run('synthetic',{locatorId:'fixed',expectedReady:true,expiredRequired:false},async()=>{initialized=true;await gate.promise;},{walletKeystore:{unlock:async()=>{},getUnlocked:()=>wallet,async lock(){lockEntered=true;await retirement.promise;lockTerminal=true;}}},{listNativeRecoveryLocators:async()=>({entries:[{id:'fixed'}]})},async()=>new Map(),async()=> 'unchanged',async()=>{}, {fetch:()=>{}},{origin:'http://127.0.0.1'},(v,m)=>assert.ok(v,m),checkpoint).then(()=>{done=true;});
 try{
  await promptTurn();assert.equal(initialized,true);assert.notEqual(tracker.snapshot().phase,'not_started','a held initial await must retain the real acknowledged checkpoint');
  gate.resolve();for(let i=0;i<40;i++)await Promise.resolve();assert.equal(done,false);assert.equal(events.at(-1),'recovery_catalog_retire','the held custody retirement must be observable separately');assert.equal(lockEntered,true,'a held phase observer cannot delay actual custody retirement');retirement.resolve();await promptTurn();assert.equal(lockTerminal,true);assert.equal(done,false,'observer completion is still joined');
 }finally{gate.resolve();retirement.resolve();reporter.resolve();await running;}
 assert.equal(events.at(-1),'recovery_catalog_retired');assert.equal(done,true);
});

test('recovery deadline projection recognizes only exact source phase bounds',()=>{
 for(const engine of ['chromium','firefox'])for(const [stage,label,limit] of [['registration','recovery registration',150000],['catalog','recovery catalog integrity',45000],['reopen','historical recovery',45000]]){
  const error=new Error(`${engine} ${label}: deadline exceeded`),value=recoveryFailureProjection(error,engine,stage);
  assert.equal(value.kind,'recovery-phase-deadline');assert.equal(value.stage,stage);assert.equal(value.limitMs,limit);assert.equal(value.workRetired,false);
  for(const wrong of [new Error(`${error.message} ${canary}`),new Error(canary),{message:error.message},Object.defineProperty(new Error(),'message',{get(){throw new Error(canary);}})]){
   const closed=recoveryFailureProjection(wrong,engine,stage);assert.equal(closed.kind,'unknown-owner-failure');assert.ok(!JSON.stringify(closed).includes(canary));
  }
  assert.equal(recoveryFailureProjection(error,engine,'page-load').kind,'unknown-owner-failure');
  assert.equal(recoveryFailureProjection(error,'unknown',stage).kind,'unknown-owner-failure');
 }
});

test('actual recovery catch retains original phase deadline when metadata evaluation fails',async()=>{
 const source=await readFile(new URL('./basicswap-protocol-owner.mjs',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let body;
 const visit=node=>{if(ts.isCatchClause(node)&&node.block.getText(tree).includes('activeTracker.snapshot()'))body=node.block.getText(tree).slice(1,-1);ts.forEachChild(node,visit);};visit(tree);assert.ok(body);
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 for(const [stage,label] of [['catalog','recovery catalog integrity'],['reopen','historical recovery']]){
  const error=new Error(`firefox ${label}: deadline exceeded`),events=[],logged=[],tracker=createOwnerPhaseTracker(()=>45001);tracker.record('recovery_catalog_pages');
  const failure=Object.assign(new Error(canary),{code:'PRIVATE_NATIVE_CANARY'});
  const run=new AsyncFunction('error','activeTracker','activePage','bounded','phases','boundedOwnerRefusal','recoveryFailureProjection','console','name','scenario','recoveryStage',body);
  await assert.rejects(run(error,tracker,{evaluate(){events.push('metadata');return Promise.reject(failure);}},async(value,_label,ms)=>{assert.equal(ms,2000);return value;},new Set(['recovery_catalog_pages']),boundedOwnerRefusal,(caught,...args)=>{events.push('project');assert.equal(caught,error);return recoveryFailureProjection(caught,...args);},{error(value){logged.push(JSON.parse(value));}},'firefox','recovery-ready',stage));
  assert.ok(events.indexOf('project')<events.indexOf('metadata'));assert.equal(logged.length,1);assert.equal(logged[0].recoveryStage,stage);assert.equal(logged[0].phase,'recovery_catalog_pages');assert.equal(logged[0].nodeFailure.kind,'recovery-phase-deadline');assert.equal(logged[0].nodeFailure.workRetired,false);assert.ok(!JSON.stringify(logged).includes(canary));
 }
});

test('owning Rust host imports resolve with generated named-import aliases and every binding remains throw-only',async()=>{
 const f=await privatePeerSource();try{
  const {PUBLIC_PEER_HOST_IMPORTS}=await import('./basicswap-owned-peer-worker.mjs');
  const directory=new URL('../../../crates/swap-core/src/basicswap/protocol_vault_async/',import.meta.url),imports=new Map();
  for(const file of await readdir(directory))if(file.endsWith('.rs')){
   const rust=await readFile(new URL(file,directory),'utf8');
   for(const block of rust.matchAll(/#\[wasm_bindgen\(raw_module\s*=\s*"([^"]+)"\)\]\s*extern\s+"C"\s*\{([^}]+)\}/g)){
    const names=imports.get(block[1])??new Set();for(const field of block[2].matchAll(/js_name\s*=\s*([A-Za-z_][A-Za-z_0-9]*)/g))names.add(field[1]);imports.set(block[1],names);
   }
  }
  for(const [path,names] of imports){
   assert.ok(Object.hasOwn(PUBLIC_PEER_HOST_IMPORTS,path),'unknown host module remains closed');
   for(const name of names)assert.ok(PUBLIC_PEER_HOST_IMPORTS[path].includes(name),`uncovered owning import ${path}:${name}`);
  }
  // Every admitted binding must deny even before its Rust feature joins this cohort.
  const aliases=[];const source=Object.entries(PUBLIC_PEER_HOST_IMPORTS).map(([path,names])=>{
   const fields=[...names].sort().map(name=>{const alias='binding'+aliases.length;aliases.push(alias);return name+' as '+alias;});
   return 'import {'+fields.join(',')+'} from '+JSON.stringify(path)+';';
  }).join('\n')+'export const denied=['+aliases.join(',')+'];export default async()=>{};';
  const wasm=new Uint8Array([0,97,115,109,1,0,0,0]),admitted={js:Buffer.from(source),wasm,manifest:{javascript:{sha256:peerHash(source)},wasm:{sha256:peerHash(wasm)}}};
  const capture=await f.api.__module(admitted),old=Object.getOwnPropertyDescriptor(globalThis,'__smirkPublicPeerForbiddenImport');let calls=0;
  Object.defineProperty(globalThis,'__smirkPublicPeerForbiddenImport',{configurable:true,value(){calls++;throw Error('Denied synthetic peer host');}});
  try{const module=await import('data:text/javascript;base64,'+Buffer.from(capture.moduleSource).toString('base64'));for(const deny of module.denied)assert.throws(()=>deny());assert.ok(calls>0);}
  finally{if(old)Object.defineProperty(globalThis,'__smirkPublicPeerForbiddenImport',old);else delete globalThis.__smirkPublicPeerForbiddenImport;}
 }finally{await f.close();}
});
