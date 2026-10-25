import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { open, lstat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';
import { chromium, firefox } from '@playwright/test';
import { admit as storageAdmission, bounded, withProfile } from './basicswap-protocol-storage.mjs';
import { runCheck } from './basicswap-suite.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const owned = new Set();
let interrupted = false;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const phases = new Set(['not_started','wallet_create','cancel','deferred_artifact_focus','password_create','observation','entropy','commit_then_lock','observation_cancel','rollback','messaging','messaging_revocation','leader_artifacts','leader_late_initialize','leader_late_bid','leader_late_bid_ready','leader_late_handoff','leader_late_acquired','leader_late_closing','leader_late_native_drained','leader_late_handoff_released','leader_late_closed','leader_wallet','leader_initialize','leader_offer','leader_connect','leader_bid','leader_bid_ready','leader_create','leader_native_started','leader_native_committed','leader_native_refusal','leader_native_reobserved','leader_close','trade_adoption','trade_unknown','trade_backend','trade_backend_initialized','trade_backend_revoked','trade_provider','trade_admission','trade_close_expiry','trade_monotonic','trade_rollback','trade_lock','continuation_wait','continuation_materialize','continuation_msg3','continuation_prepare','recovery_prepare','recovery_unlock','recovery_ledger_restart','recovery_discovery','recovery_catalog_orphan','recovery_catalog_missing','recovery_catalog_capacity','recovery_catalog_named','recovery_catalog_pages','recovery_catalog_overflow','recovery_open','complete']);

/** Node owns elapsed time and the last acknowledged, fixed fixture checkpoint. */
export function createOwnerPhaseTracker(now = () => performance.now()) {
  const start = now(); let phase = 'not_started', phaseAt = 0, count = 0;
  const elapsed = () => { const value = now() - start; return Number.isFinite(value) ? Math.min(1200000, Math.max(0, Math.floor(value))) : 0; };
  const snapshot = () => { const elapsedMs = elapsed(); return {phase, elapsedMs, phaseElapsedMs: Math.max(0, elapsedMs - phaseAt), phaseCount: count}; };
  return Object.freeze({
    record(value) {
      if (typeof value !== 'string' || !phases.has(value) || count >= 128) throw new Error('Owner checkpoint metadata refused.');
      phase = value; phaseAt = elapsed(); count++; return snapshot();
    },
    snapshot,
  });
}

export async function installOwnerPhaseSink(page, engineName, emit = value => console.log(JSON.stringify(value))) {
  if (!['chromium','firefox'].includes(engineName)) throw new Error('Owner checkpoint engine refused.');
  const tracker = createOwnerPhaseTracker();
  await page.exposeBinding('__smirkOwnerPhase', ({frame}, value) => {
    if (frame !== page.mainFrame()) throw new Error('Owner checkpoint frame refused.');
    emit({engine: engineName, result: 'checkpoint', ...tracker.record(value)});
  });
  return tracker;
}

/** Fixed metadata only. Error payloads, messages and stacks never cross the fixture boundary. */
export function boundedOwnerRefusal(value, elapsed) {
  const kinds = new Set(['Refused', 'Conflict', 'LeaseLost', 'ConfirmedNotWritten', 'OutcomeUnknown']);
  const causes = new Set(['arguments', 'wallet', 'backend', 'clock', 'foreground', 'canceled', 'password', 'entropy',
    'capability', 'artifact', 'storage', 'peer', 'busy', 'revoked', 'deadline', 'database', 'schema', 'durability',
    'fence', 'orphan', 'revision', 'quota', 'aborted', 'message', 'operation', 'worker',
    'leader preparation expired', 'leader admission differs', 'leader busy', 'leader storage refused',
    'leader entropy unavailable', 'leader preparation refused', 'owner deadline differs', 'owner operation refused',
    'owned ACK expired', 'owned offer expired', 'owned offer live authority changed', 'owned state scope or lifetime differs',
    'synthetic follower CreateV2 clock','synthetic follower ReserveDleag clock','synthetic follower Materialize clock', 'owner live context refused', 'owner live context differs', 'leader live context differs', 'trade stage refused']);
  for(const cause of ['capacity','unavailable','authority','association','index','identity','encoding','bounds','phase','duplicate','readback','result','randomness','enrollment_exists','lock','closed','wallet_changed','wallet_identity','page','page_changed','authentication','catalog_header']){causes.add(cause);causes.add(`catalog ${cause}`);}
  const result = { kind: 'Unknown', cause: 'unknown', notWritten: null,
    elapsedMs: Number.isFinite(elapsed) ? Math.min(240000, Math.max(0, Math.floor(elapsed))) : null };
  try {
    if (!value || typeof value !== 'object') return result;
    const own = (object, name) => Object.getOwnPropertyDescriptor(object, name)?.value;
    const nested = own(value, 'storage');
    const record = own(value, 'cause') === 'storage' && nested && typeof nested === 'object' ? nested : value;
    const field = name => own(record, name);
    const kind = field('kind')??field('outcome'), cause = field('cause'), notWritten = field('notWritten');
    if (kinds.has(kind)) result.kind = kind;
    if (causes.has(cause)) result.cause = cause;
    if (kind === 'ConfirmedNotWritten' && ['NotSubmitted', 'TerminalAbort'].includes(notWritten)) result.notWritten = notWritten;
  } catch { /* A getter or proxy cannot supply diagnostic authority. */ }
  return result;
}

export function admit(args, env = process.env) {
  storageAdmission([], env);
  const recovery=args.length===5&&args[4]==='--prepared-recovery';
  const continuation=recovery||((args.length===5||args.length===9)&&args[4]==='--leader-continuation');
  const peerReference=continuation&&args.length===9&&args[5]==='--python'&&args[7]==='--reference'&&[args[6],args[8]].every(isAbsolute);
  const tradeLifetime=continuation||(args.length===5&&args[4]==='--trade-lifetime');
  const leaderPreparation=tradeLifetime||(args.length===5&&args[4]==='--leader-preparation');
  const messaging=args.length===11 && args[4]==='--owned-messaging' && args[5]==='--python' && args[7]==='--reference' && args[9]==='--native-test-binary' && [args[6],args[8],args[10]].every(isAbsolute);
  if ((!messaging && !leaderPreparation && args.length !== 4) || (continuation&&args.length===9&&!peerReference) || args[0] !== '--pkg' || !isAbsolute(args[1]) || args[2] !== '--wallet-pkg' || !isAbsolute(args[3])) {
    throw new Error('Owner runner requires absolute --pkg and --wallet-pkg paths.');
  }
  return { pkg: resolve(args[1]), walletPkg: resolve(args[3]), browsers: ['chromium','firefox'],...(leaderPreparation?{leaderPreparation:true}:{}),...(tradeLifetime?{tradeLifetime:true}:{}),...(continuation?{continuation:true}:{}),...(recovery?{recovery:true}:{}),...(peerReference?{python:resolve(args[6]),reference:resolve(args[8])}:{}),...(messaging?{messaging:true,python:resolve(args[6]),reference:resolve(args[8]),nativeBinary:resolve(args[10])}:{}) };
}
export function allowedRequest(url, origin) {
  try {
    const v = new URL(url);
    return v.origin === origin && !v.username && !v.password && !v.search && !v.hash
      && ['/', '/fixture.js', '/swap_core_bg.wasm', '/smirk_wasm_bg.wasm'].includes(v.pathname);
  } catch { return false; }
}
async function bytes(path, max) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new Error('Owner artifact is not a regular file.');
    if (before.size <= 0n) throw new Error('Owner artifact is empty.');
    if (before.size > BigInt(max)) throw new Error(`Owner artifact exceeds size bound (${before.size} > ${max} bytes).`);
    const result = await handle.readFile(); const after = await handle.stat({ bigint: true });
    if (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some(key => before[key] !== after[key]) || BigInt(result.length) !== before.size) {
      throw new Error('Owner artifact changed while reading.');
    }
    return result;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Owner artifact')) throw error;
    const cause = ['ENOENT', 'EACCES', 'ELOOP', 'ENOTDIR'].includes(error?.code) ? error.code : 'unknown';
    throw new Error(`Owner artifact unavailable (${cause}).`);
  } finally { await handle?.close(); }
}
export async function artifacts(pkg, walletPkg) {
  for (const path of [pkg,walletPkg]) {
    let directory;try { directory=await lstat(path); } catch { throw new Error('Owner package directory unavailable.'); }
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('Owner package directory kind refused.');
  }
  const js=await bytes(join(pkg,'swap_core.js'),4*1024*1024), wasm=await bytes(join(pkg,'swap_core_bg.wasm'),16*1024*1024);
  const walletJs=await bytes(join(walletPkg,'smirk_wasm.js'),4*1024*1024), walletWasm=await bytes(join(walletPkg,'smirk_wasm_bg.wasm'),64*1024*1024);
  let module,walletModule;try { module=await WebAssembly.compile(wasm);walletModule=await WebAssembly.compile(walletWasm); } catch { throw new Error('Owner WASM artifact is invalid.'); }
  const names=new Set(WebAssembly.Module.exports(module).map(v=>v.name));
  for(const name of ['platformownedjournal_new','platformownedjournal_initialize','platformownedjournal_observe','platformownedjournal_close','protocol_owner_hkdf_fixture','protocol_owner_transfer_checks'])if(!names.has(name))throw new Error('Owner WASM fixture exports are absent.');
  const walletNames=new Set(WebAssembly.Module.exports(walletModule).map(v=>v.name));
  for(const name of ['grin_derive_extended_key','grin_slatepack_address'])if(!walletNames.has(name))throw new Error('Genuine wallet WASM exports are absent.');
  const entry=value=>({sha256:sha256(value),bytes:value.length});
  return {js,wasm,walletJs,walletWasm,manifest:{javascript:entry(js),wasm:entry(wasm),walletJavascript:entry(walletJs),walletWasm:entry(walletWasm)}};
}
/** Only this isolated fixture may change the declared closed installer initializer. */
export function activateLedgerFixture(source,path) {
  const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),initializers=[];
  function visit(node){if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='LTC_SPEND_LEDGER_INSTALLATION_ENABLED'&&node.initializer)initializers.push(node.initializer);ts.forEachChild(node,visit);}
  visit(tree);
  if(initializers.length!==1||initializers[0].kind!==ts.SyntaxKind.FalseKeyword)throw new Error('Leader fixture requires one closed installation initializer.');
  const initializer=initializers[0],start=initializer.getStart(tree),end=initializer.end;
  const activated=source.slice(0,start)+'true'+source.slice(end);
  return {source:activated,provenance:{syntheticOnly:true,originalSourceSha256:sha256(source),activatedSourceSha256:sha256(activated),initializer:{start,end}}};
}
export function admitOwnerExports(names,options) {
  const messaging=['owned_messaging_discovery','owned_messaging_peer_request','owned_messaging_peer_ack','owned_messaging_fixed_digest'];
  const leader=['owned_leader_peer_bid'];
  const continuation=['platformownedjournal_completeInitialLeader','platformownedjournal_materializeLeader','platformownedjournal_prepareLeaderRecovery','owned_leader_continuation_connect','owned_leader_continuation_bid','owned_leader_continuation_msg3','owned_leader_continuation_public'];
  const recovery=['platformhistoricalprepared_open','platformhistoricalprepared_metadata','platformhistoricalprepared_close','platformownedjournal_recoveryCatalogSupported'];
  if(options.recovery){for(const name of recovery)if(!names.has(name))throw new Error('Historical recovery fixture exports absent.');}
  else if(recovery.some(name=>names.has(name)))throw new Error('Old artifact exposes historical recovery.');
  if(options.continuation){for(const name of continuation)if(!names.has(name))throw new Error('Continuation fixture exports absent.');}
  else if(continuation.some(name=>names.has(name)))throw new Error('Old owner artifact exposes continuation.');
  if(options.messaging||options.leaderPreparation){for(const name of messaging)if(!names.has(name))throw new Error('Messaging fixture exports absent.');}
  else if([...names].some(name=>name.includes('owned_messaging_')||name.includes('prepareOfferOnce')||name.includes('answerConnectOnce')))throw new Error('Old owner artifact exposes messaging.');
  if(options.leaderPreparation){for(const name of leader)if(!names.has(name))throw new Error('Leader preparation fixture exports absent.');}
  else if([...names].some(name=>name.includes('owned_leader_')||name.includes('prepareLeaderOnce')||name.includes('observeLeaderPreparation')))throw new Error('Existing artifact exposes leader preparation.');
}
/** Legacy lanes have no product-admission configuration and never qualify backup readiness. */
export function legacyOwnerConfigurationExternal(args) {
  const path = '@smirk/internal/native-swap-product-config';
  if (args.path !== path || args.kind !== 'dynamic-import'
    || resolve(args.importer) !== join(root, 'packages/extension/src/popup/protocol-owner.tsx'))
    throw new Error('Legacy owner configuration requires its fixed dynamic controller import.');
  return { path, external: true };
}
export async function bundle(pkg, walletPkg, admitted, options={}) {
  const host=join(root,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts');
  const controller=join(root,'packages/extension/src/popup/protocol-owner.tsx');
  const driver=join(root,'packages/e2e/fixtures/basicswap-protocol-owner.ts');
  const source=options.recovery?`import {runRecoveryCreate,runRecoveryReopen,currentPhase,setPhaseReporter} from ${JSON.stringify(driver)}; const normalize=${boundedOwnerRefusal.toString()};if(typeof globalThis.__smirkOwnerPhase==='function')setPhaseReporter(phase=>globalThis.__smirkOwnerPhase(phase));let failure;const perform=async work=>{const started=performance.now();try{return await work();}catch(error){failure=normalize(error,performance.now()-started);throw new Error('Historical recovery property refused.');}};globalThis.protocolOwnerFixture={run:({password,mode})=>perform(()=>runRecoveryCreate(password,mode)),reopen:({password,expected})=>perform(()=>runRecoveryReopen(password,expected)),phase:currentPhase,failure:()=>failure};` : `import {${options.continuation?'runLeaderContinuation as run,takeContinuationPublicVerification as peer':options.tradeLifetime?'runTradeLifetime as run':options.leaderPreparation?'runLeaderPreparation as run':'run'},currentPhase,setPhaseReporter} from ${JSON.stringify(driver)}; const normalize=${boundedOwnerRefusal.toString()};if(typeof globalThis.__smirkOwnerPhase==='function')setPhaseReporter(phase=>globalThis.__smirkOwnerPhase(phase)); let failure; globalThis.protocolOwnerFixture={run:async packet=>{const started=performance.now();try{return await run(packet);}catch(error){failure=normalize(error,performance.now()-started);throw new Error('Owner property refused.');}},phase:currentPhase,failure:()=>failure${options.continuation?',peer':''}};`;
  const ledger=join(root,'packages/core/src/payments/utxo-spend-ledger.ts');
  const original=options.leaderPreparation?await bytes(ledger,4*1024*1024):undefined;
  const activation=original?activateLedgerFixture(original.toString('utf8'),ledger):undefined;
  const result=await build({absWorkingDir:root,stdin:{contents:source,loader:'ts',resolveDir:root},bundle:true,write:false,format:'esm',platform:'browser',metafile:true,
    jsx:'automatic',jsxImportSource:'preact',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"test"'},
    alias:{'@smirk/core/internal/wallet-authority':join(root,'packages/core/src/internal/wallet-authority.ts'),'@smirk/core':join(root,'packages/core/src/index.ts'),'@smirk/wasm':join(root,'packages/wasm/src/index.ts'),'@smirk/assets':join(root,'packages/assets/src/index.ts'),
      '@smirk/internal/protocol-bridge-host':host,'@smirk/internal/protocol-owner':controller},
    plugins:[{name:'admitted-owner-and-wallet',setup(builder){
      builder.onResolve({filter:/^@smirk\/internal\/native-swap-product-config$/},legacyOwnerConfigurationExternal);
      if(activation)builder.onLoad({filter:/utxo-spend-ledger\.ts$/},args=>{if(resolve(args.path)!==ledger)throw new Error('Unexpected ledger fixture input.');return {contents:activation.source,loader:'ts'};});
      builder.onResolve({filter:/^@smirk\/internal\/protocol-owner-wasm$/},()=>({path:'owner',namespace:'admitted'}));
      builder.onResolve({filter:/smirk_wasm\.js$/},args=>{
        if(resolve(args.importer)!==join(root,'packages/wasm/src/index.ts'))throw new Error('Unexpected wallet loader importer.');
        return {path:'wallet',namespace:'admitted'};
      });
      builder.onLoad({filter:/^(owner|wallet)$/,namespace:'admitted'},args=>({contents:args.path==='owner'?admitted.js:admitted.walletJs,loader:'js',resolveDir:args.path==='owner'?pkg:walletPkg}));
    }}]});
  assert.deepEqual((await artifacts(pkg,walletPkg)).manifest,admitted.manifest,'Owner artifacts changed during bundle.');
  const inputs=[];
  for(const path of Object.keys(result.metafile.inputs)) {
    if(path.startsWith('admitted:')||path.startsWith('<'))continue;
    const absolute=resolve(root,path);
    // Workspace source is resolved explicitly above, never through another clone's dist.
    if(absolute.startsWith(join(root,'packages')+'/'))inputs.push({path:absolute,sha256:sha256(await bytes(absolute,4*1024*1024))});
  }
  for(const required of [controller,host,join(root,'packages/core/src/keystore.ts'),join(root,'packages/wasm/src/index.ts')])if(!inputs.some(row=>row.path===required))throw new Error('Current owner source closure is incomplete.');
  if(original&&sha256(await bytes(ledger,4*1024*1024))!==sha256(original))throw new Error('Product ledger source changed during fixture build.');
  return {script:result.outputFiles[0].contents,inputs,...(activation?{syntheticActivation:activation.provenance}:{})};
}
async function serve(script, wasm, walletWasm) {
  const files = new Map([
    ['/', ['<script type="module" src="/fixture.js"></script>', 'text/html']],
    ['/fixture.js', [script, 'text/javascript']], ['/swap_core_bg.wasm', [wasm, 'application/wasm']], ['/smirk_wasm_bg.wasm',[walletWasm,'application/wasm']],
  ]);
  const server = createServer((request, response) => {
    const content = files.get(request.url);
    if (request.method !== 'GET' || !content) { response.writeHead(404).end(); return; }
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('Content-Type', content[1]);
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; connect-src 'self'");
    response.end(content[0]);
  });
  await bounded(new Promise((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes); }), 'bridge fixture listen');
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
async function pageAt(context,origin,engineName) {
  let blocked=0;
  await context.route('**/*',route=>{if(allowedRequest(route.request().url(),origin))return route.continue();blocked++;return route.abort();});
  const page=await context.newPage();const phaseTracker=await installOwnerPhaseSink(page,engineName);await page.goto(origin);await page.bringToFront();
  await bounded(page.waitForFunction(()=>!!globalThis.protocolOwnerFixture),'owner module ready');
  return {page,blocked:()=>blocked,phaseTracker};
}
function engine(name) {
  return { async launchPersistentContext(...args) {
    if (interrupted) throw new Error('Owner runner interrupted.');
    const context = await { chromium, firefox }[name].launchPersistentContext(...args);
    owned.add(context); context.once('close', () => owned.delete(context)); return context;
  } };
}
export async function stockPacket(options) {
  const paths=['crates/swap-core/Cargo.toml','crates/swap-core/src/basicswap/protocol_vault_async.rs',
    'crates/swap-core/src/basicswap/protocol_vault_async/owned_messaging.rs','crates/swap-core/src/basicswap/protocol_vault_async/owned_messaging_fixture.rs',
    'crates/swap-core/src/basicswap/protocol_vault_async/fixture.rs','crates/swap-core/src/basicswap/protocol_vault_async/fenced_outbox.rs',
    'crates/swap-core/src/basicswap/protocol_vault_async/browser_owner.rs','crates/swap-core/src/basicswap/outbox/owned_offer.rs','Cargo.lock'];
  const source=createHash('sha256').update('Smirk/owned-messaging/oracle-source/v1\0');
  for(const path of paths.sort()) {const data=Buffer.from(path),length=Buffer.alloc(4);length.writeUInt32BE(data.length);source.update(length).update(data).update(createHash('sha256').update(await bytes(join(root,path),4*1024*1024)).digest());}
  const native=sha256(await bytes(options.nativeBinary,32*1024*1024));
  const args=[join(root,'crates/swap-core/tests/owned_messaging_reference.py'),'--reference',options.reference,'--native-test-binary',options.nativeBinary,
    '--native-sha256',native,'--source-sha256',source.digest('hex'),'--browser-packet'];
  const output=await new Promise((resolve,reject)=>{
    const child=spawn(options.python,args,{stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
    const chunks=[],errors=[];let size=0,errorBytes=0,failed=false,cleanup,failure;
    const stop=(cause='deadline')=>{if(failed)return;failed=true;failure=cause;child.kill('SIGTERM');cleanup=setTimeout(()=>child.kill('SIGKILL'),3000);};
    const timer=setTimeout(stop,55000);
    child.stdout.on('data',chunk=>{if(failed)return;size+=chunk.length;if(size>512*1024)return stop('stdout bound');chunks.push(Buffer.from(chunk));});
    child.stderr.on('data',chunk=>{if(failed)return;errorBytes+=chunk.length;if(errorBytes>16384)return stop('stderr bound');errors.push(Buffer.from(chunk));});
    child.on('error',error=>stop('start '+(['ENOENT','EACCES','ENOEXEC','ENOTDIR','EAGAIN'].includes(error.code)?error.code:'unknown')));child.on('close',code=>{
      clearTimeout(timer);if(cleanup)clearTimeout(cleanup);
      if(failed)return reject(new Error(`Fixed stock oracle refused (${failure}).`));
      if(code!==0){
        const cause=Buffer.concat(errors).toString('utf8').trim();
        const allowed=new Set(['oracle_arguments_refused','native_artifact_kind','native_artifact_changed','native_source_changed','stock_source_refused',
          'coincurve_version_refused','coincurve_provenance_refused','coincurve_module_path_refused','stock_module_path_refused','native_oracle_deadline','native_pipe_bounds',
          'native_packet_refused','native_packet_encoding','native_bridge_refused','native_offer_missing','stock_connect_bounds','public_wire_bounds',
          'stock_event_refused','stock_message_identity','stock_offer_type','stock_offer_terms','stock_connect_signature','stock_ack_sender',
          'stock_ack_binding','retained_owner_binding','oracle_deadline','oracle_interrupted','stock_oracle_refused','network_forbidden']);
        return reject(new Error(`Fixed stock oracle refused: ${allowed.has(cause)?cause:'oracle_execution_refused'}.`));
      }
      resolve(Buffer.concat(chunks));
    });
  });
  let packet;try{packet=JSON.parse(output.toString('utf8'));}catch{throw new Error('Fixed stock oracle encoding refused.');}
  if(packet.schema!==1||! /^[0-9a-f]{64}$/.test(packet.digest)||packet.nativeSha256!==native||!Array.isArray(packet.connect)||packet.connect.length===0||packet.connect.length>72*1024
    ||packet.connect.some(n=>!Number.isInteger(n)||n<0||n>255))throw new Error('Fixed stock oracle bounds refused.');
  return packet;
}
/** Fixed pinned verifier. No protocol packet is written to a file or command line. */
export async function verifyContinuationPublic(packet,options) {
  if(typeof packet!=='string'||Buffer.byteLength(packet)>128*1024||!packet.length
    ||!isAbsolute(options.python??'')||!isAbsolute(options.reference??''))throw new Error('Continuation public oracle arguments refused.');
  const helper=join(root,'crates/swap-core/tests/owned_leader_continuation_reference.py');
  const helperSha256=sha256(await bytes(helper,64*1024));
  const output=await new Promise((resolve,reject)=>{
    const child=spawn(options.python,[helper,'--reference',options.reference],{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1'}});
    const chunks=[];let size=0,stderr=0,overflow=false;
    const timer=setTimeout(()=>child.kill('SIGKILL'),35000);
    child.stdout.on('data',value=>{size+=value.length;if(size>4096){overflow=true;child.kill('SIGKILL');}else chunks.push(value);});
    child.stderr.on('data',value=>{stderr+=value.length;if(stderr>4096){overflow=true;child.kill('SIGKILL');}});
    child.stdin.on('error',()=>{});child.on('error',error=>{clearTimeout(timer);reject(new Error('Continuation public oracle startup '+(['ENOENT','EACCES'].includes(error.code)?error.code:'refused')));});
    child.on('close',(code,signal)=>{
      clearTimeout(timer);
      if(overflow||stderr){reject(new Error('Continuation public oracle '+(overflow?'output bound':'unexpected stderr')));return;}
      const value=Buffer.concat(chunks);
      if(code!==0){
        const causes=new Set(['public_input_bound','duplicate_public_field','public_json_encoding','public_schema','public_scope','public_integer','public_terms','public_encoding','peer_expired','reference_source_differs','reference_source_dirty','reference_library_version','reference_library_provenance','stock_dleag_refused','graph_not_unsigned','graph_shape','stock_sighash_differs','network_forbidden','wallet_or_daemon_forbidden','reference_deadline','reference_arguments','reference_verification_refused','OSError','FileNotFoundError','PermissionError','TimeoutError','SubprocessError','CalledProcessError','TimeoutExpired','ModuleNotFoundError','ImportError','ValueError']);
        let cause;try{const failure=JSON.parse(value.toString('utf8'));if(failure.ok===false&&causes.has(failure.cause))cause=failure.cause;}catch{}
        reject(new Error('Continuation public oracle '+(cause??(signal==='SIGKILL'?'deadline':'exit '+code))));return;
      }
      resolve(value);
    });
    child.stdin.end(packet);
  });
  let result;try{result=JSON.parse(output.toString('utf8'));}catch{throw new Error('Continuation public oracle encoding refused.');}
  return {...admitContinuationOracleResult(result,sha256(Buffer.from(packet))),helperSha256};
}
/** Closed metadata only. No unexpected field can enter retained runner output. */
export function admitContinuationOracleResult(result,packetDigest) {
  const fields=['ok','stock_commit','loaded_library_sha256','packet_sha256','graph_digest','proof_sha256','leader_sha256','follower_sha256',
    'dleag_verified','graph_verified','witness_free','expiry_verified','external_signature_verification','completed_recovery','funding_ready','network'];
  if(!result||typeof result!=='object'||Array.isArray(result)||Object.getPrototypeOf(result)!==Object.prototype)throw new Error('Continuation public oracle metadata refused.');
  const descriptors=Object.getOwnPropertyDescriptors(result);
  if(Reflect.ownKeys(result).length!==fields.length||fields.some(key=>!descriptors[key]||!('value' in descriptors[key])))throw new Error('Continuation public oracle metadata fields differ.');
  for(const key of ['loaded_library_sha256','packet_sha256','graph_digest','proof_sha256','leader_sha256','follower_sha256'])
    if(typeof result[key]!=='string'||!/^[0-9a-f]{64}$/.test(result[key]))throw new Error('Continuation public oracle metadata encoding refused.');
  if(result.ok!==true||result.stock_commit!=='277b46b0278f1cc76199f7e847988647a1b36e38'||result.packet_sha256!==packetDigest
    ||result.dleag_verified!==true||result.graph_verified!==true||result.witness_free!==true||result.expiry_verified!==true
    ||result.external_signature_verification!==false||result.completed_recovery!==false||result.funding_ready!==false||result.network!==false)throw new Error('Continuation public oracle scope differs.');
  return Object.freeze({...result,expiryScope:'Accept and MSG3 transport expiration only',
    graphDigestScope:'echoed actor linkage; stock verifies the unsigned lock/refund/refund-spend graph, not the full graph/v1 digest'});
}

/** Closed public linkage only. Descriptors, witnesses and producer material cannot cross this runner boundary. */
export const recoveryRegistrationProperties=Object.freeze(['Pending registration is terminal and read back before any V5 admission or producer','Ready requires original Prepared terminal/readback plus catalog terminal/readback; an unknown original call exposes no success','original owner and exact unsigned reservation remain retained with zero ordinary-wallet signing or network dispatch']);
export function admitRecoveryPublic(value) {
  const keys=['locatorId','session32','graphDigest32','checkpointDigest32','preparedDigest32','originalDeadline','expectedReady','expiredRequired','ledgerDigest','inputId','records','properties'];
  if(!value||typeof value!=='object'||Object.getPrototypeOf(value)!==Object.prototype)throw new Error('Recovery public metadata refused.');
  const fields=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(value).length!==keys.length||keys.some(key=>!fields[key]||!('value' in fields[key])))throw new Error('Recovery public fields refused.');
  const hash=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
  if(!['locatorId','session32','graphDigest32','ledgerDigest'].every(key=>hash(value[key]))
    ||!['checkpointDigest32','preparedDigest32'].every(key=>value[key]===null||hash(value[key]))
    ||typeof value.expectedReady!=='boolean'||typeof value.expiredRequired!=='boolean'
    ||!Number.isSafeInteger(value.originalDeadline)||value.originalDeadline<1
    ||typeof value.inputId!=='string'||!/^([0-9a-f]{64}):[0-9]{1,10}$/.test(value.inputId)
    ||!Array.isArray(value.records)||value.records.length>16||value.records.some(row=>!Array.isArray(row)||row.length!==2||!row.every(hash))
    ||!Array.isArray(value.properties)||value.properties.length>8||value.properties.some(v=>!recoveryRegistrationProperties.includes(v))
    ||(value.expectedReady?(value.checkpointDigest32===null||value.preparedDigest32===null):(value.checkpointDigest32!==null||value.preparedDigest32!==null)))throw new Error('Recovery public encoding refused.');
  return value;
}

export const recoveryScenarios=Object.freeze(['recovery-ready','recovery-pending-readback','recovery-ready-readback','recovery-prepared-readback','recovery-before-ready']);
export const continuationScenarios=Object.freeze(['complete','completion-expiry','result-expiry','provider','wallet-lock','backend','expired-peer','reservation-unknown','forged-completion','late-completion']);
export async function main(args=process.argv.slice(2)) {
  const options=admit(args);
  if(process.platform!=='linux')throw new Error('Owner real-browser qualification requires headless Linux.');
  const oracle=options.messaging?await stockPacket(options):undefined;
  const admitted=await artifacts(options.pkg,options.walletPkg);
  const names=new Set(WebAssembly.Module.exports(await WebAssembly.compile(admitted.wasm)).map(v=>v.name));
  admitOwnerExports(names,options);
  const {script,inputs,syntheticActivation}=await bundle(options.pkg,options.walletPkg,admitted,options);
  const {server,origin}=await serve(script,admitted.wasm,admitted.walletWasm),results=[];
  try {
    for(const name of options.browsers) for(const scenario of (options.recovery?recoveryScenarios:options.continuation?continuationScenarios:[undefined])) {
      let result;
      await withProfile(engine(name),async(context,restart)=>{
        const {page,blocked,phaseTracker}=await pageAt(context,origin,name);const version=context.browser()?.version()??await page.evaluate(()=>navigator.userAgent);
        console.log(JSON.stringify({engine:name,version,phase:'started',headless:true,artifacts:admitted.manifest}));
        let properties;
        if(options.recovery){
          let activePage=page,activeTracker=phaseTracker;let password=randomBytes(32).toString('hex');
          try{
            const expected=admitRecoveryPublic(await bounded(page.evaluate(input=>protocolOwnerFixture.run(input),{password,mode:name==='firefox'&&scenario==='recovery-ready'?'recovery-ready-immediate':scenario}),`${name} recovery registration`,150000));
            const delay=expected.expiredRequired?Math.max(0,expected.originalDeadline*1000-Date.now()+1000):0;
            if(delay>670000)throw new Error('Recovery expiry wait exceeds bound.');
            if(delay)await bounded(new Promise(resolve=>setTimeout(resolve,delay)),'real original recovery expiry',671000);
            const fresh=await restart(),loaded=await pageAt(fresh,origin,name);activePage=loaded.page;activeTracker=loaded.phaseTracker;
            const reopened=await bounded(loaded.page.evaluate(input=>protocolOwnerFixture.reopen(input),{password,expected}),`${name} historical recovery`,45000);
            assert.equal(loaded.blocked(),0,'Historical recovery attempted an unadmitted request.');
            if(!Array.isArray(reopened)||reopened.some(v=>typeof v!=='string'||v.length>240))throw new Error('Historical property metadata refused.');
            properties=[...expected.properties,'owned process restart and fresh full synthetic-wallet custody validated exact historical metadata','historical read remains producer-disabled, without network, funding or current-backend selection authority'];
          }catch{
            const checkpoint=activeTracker.snapshot();let phase=checkpoint.phase,failure;
            try{const value=await bounded(activePage.evaluate(()=>({phase:protocolOwnerFixture.phase(),failure:protocolOwnerFixture.failure()})),'recovery refusal metadata',2000);if(phases.has(value.phase))phase=value.phase;failure=boundedOwnerRefusal(value.failure,value.failure?.elapsedMs);}catch{}
            console.error(JSON.stringify({engine:name,...checkpoint,phase,result:'failed',...(failure?{refusal:failure}:{})}));
            throw new Error('Historical recovery browser property failed; bounded phase retained.');
          }finally{password='';}
        }else try {properties=await bounded(page.evaluate(packet=>protocolOwnerFixture.run(packet),options.continuation?scenario:oracle),`${name} actual owner properties`,options.continuation?240000:120000);}
        catch {
          const checkpoint=phaseTracker.snapshot();let phase=checkpoint.phase;if(phase==='not_started')try {const value=await bounded(page.evaluate(()=>protocolOwnerFixture.phase()),'owner phase',2000);if(phases.has(value))phase=value;}catch{}
          let refusal=boundedOwnerRefusal(undefined,undefined);
          try {const value=await bounded(page.evaluate(()=>protocolOwnerFixture.failure()),'owner refusal',2000);refusal=boundedOwnerRefusal(value,value?.elapsedMs);}catch{}
          console.error(JSON.stringify({engine:name,...checkpoint,phase,result:'failed',refusal}));throw new Error('Actual owner browser property failed; bounded refusal retained.');
        }
        const peerVerification=!options.recovery&&options.continuation&&scenario==='complete'&&options.python
          ?await verifyContinuationPublic(await page.evaluate(()=>protocolOwnerFixture.peer()),options):undefined;
        assert.equal(blocked(),0,'Owner fixture attempted an unadmitted request.');
        result={engine:name,...(scenario?{scenario}:{}),...(peerVerification?{peerVerification}:{}),version,properties,headless:true,actualDisposableWallet:true,actualRustOwnedJournal:true,sameRealm:true,physicalDurabilityQualified:false,
          automaticDescriptorDiscovery:!!options.recovery,applicationActivation:false,fundingAuthority:false,...(syntheticActivation?{syntheticLedgerActivation:syntheticActivation,leaderPreparationOnly:true}:{}),artifacts:admitted.manifest,bundleSha256:sha256(script),sourceInputs:inputs};
      });
      results.push(result);console.log(JSON.stringify(result));
    }
    return results;
  }finally {server.closeAllConnections();await bounded(new Promise(resolve=>server.close(resolve)),'owner server cleanup unknown',5000);}
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args[0] === '--owned-browser-child') {
    const stop = () => { interrupted = true; for (const context of owned) void bounded(context.close(), 'interrupted cleanup unknown', 5000).catch(() => {}); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    main(args.slice(1)).catch(error => { console.error(error instanceof Error ? error.message : 'Owner runner failed.'); process.exitCode = 1; })
      .finally(() => { process.off('SIGINT', stop); process.off('SIGTERM', stop); });
  } else {
    try {
      admit(args); await artifacts(resolve(args[1]),resolve(args[3]));
      await runCheck({ id: 'native-platform-owned-journal', command: process.execPath,
        args: [fileURLToPath(import.meta.url), '--owned-browser-child', ...args] }, { timeoutMs: args.includes('--prepared-recovery')?1_200_000:args.includes('--leader-continuation')?720_000:360_000 });
    } catch (error) { console.error(error instanceof Error ? error.message : 'Owner runner refused.'); process.exitCode = 1; }
  }
}
