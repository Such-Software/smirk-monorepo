import {projectLegacyOwnerPolicy,legacyOwnerPolicyPaths} from './legacy-owner-fixture-policy.mjs';
import {assertSyntheticLiteralInitializer} from './synthetic-literal-data.mjs';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { PUBLIC_PEER_LIMITS as PEER, PUBLIC_PEER_HOST_IMPORTS, validatePublicPeerJob, validatePublicPeerFrames, publicPeerCause } from './basicswap-owned-peer-worker.mjs';
import { validateContinuationJob, validateContinuationResult, validateContinuationPolicy, continuationJobMs, CONTINUATION_BID_DIAGNOSTIC, publicPeerCause as continuationPeerCause } from './basicswap-continuation-peer-worker.mjs';
import { constants } from 'node:fs';
import { open, lstat } from 'node:fs/promises';
import { isAbsolute, join, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { nativeWalletBundle } from './basicswap-browser-builders.mjs';
import ts from 'typescript';
import { chromium, firefox } from '@playwright/test';
import { admit as storageAdmission, bounded, withProfile } from './basicswap-protocol-storage.mjs';
import { runCheck } from './basicswap-suite.mjs';
import { chromiumCleanupCause } from './basicswap-runner-diagnostics.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const owned = new Set();
const ownedPublicPeers = new Set();
let interrupted = false;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const phases = new Set(['not_started','wallet_create','cancel','deferred_artifact_focus','password_create','observation','entropy','commit_then_lock','observation_cancel','rollback','messaging','messaging_revocation','leader_artifacts','leader_late_initialize','leader_late_bid','leader_late_bid_ready','leader_late_handoff','leader_late_acquired','leader_late_closing','leader_late_native_drained','leader_late_handoff_released','leader_late_closed','leader_wallet','leader_initialize','leader_offer','leader_connect','leader_bid','leader_bid_ready','leader_create','leader_native_started','leader_native_committed','leader_native_refusal','leader_native_reobserved','leader_close','trade_adoption','trade_unknown','trade_backend','trade_backend_initialized','trade_backend_revoked','trade_provider','trade_admission','trade_close_expiry','trade_monotonic','trade_rollback','trade_lock','continuation_wait','continuation_materialize','continuation_msg3','continuation_prepare','recovery_prepare','recovery_unlock','recovery_ledger_restart','recovery_discovery','recovery_catalog_initialize','recovery_catalog_initialized','recovery_catalog_unlocked','recovery_catalog_capacity_write','recovery_catalog_capacity_written','recovery_catalog_retire','recovery_catalog_retired','recovery_catalog_orphan','recovery_catalog_missing','recovery_catalog_capacity','recovery_catalog_named','recovery_catalog_pages','recovery_catalog_overflow','recovery_open','recovery_open_cancel','recovery_open_expiry','recovery_open_consent','recovery_open_password','recovery_open_readback','recovery_open_drain','complete']);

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

/** Closed diagnostic data is report metadata, never an owner grant. */
export function boundedContinuationDiagnostic(value) {
  const reasons=new Set(['unknown','clock-read','wall-value','wall-rollback','monotonic-value','monotonic-rollback','owner-monotonic-expired','owner-wall-expired','wallet-expired','stage-wall-expired','stage-monotonic-expired','stage-timer-fired','owner-timer-fired','wallet-signal','controller-aborted','wallet-generation','wallet-identity','wallet-check','backend','foreground']);
  try {
    const data=(v,keys)=>{
      if(!v||typeof v!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(v)))throw 0;
      const fields=Object.getOwnPropertyDescriptors(v);
      if(Reflect.ownKeys(fields).length!==keys.length||keys.some(k=>!fields[k]||!('value'in fields[k])))throw 0;
      return Object.fromEntries(keys.map(k=>[k,fields[k].value]));
    };
    const withPending=Object.getOwnPropertyDescriptor(value,'pendingWork')!==undefined;
    const v=data(value,['schema','firstSubcause','cleanupFailed','calls','overflow',...(withPending?['pendingWork']:[])]);
    if(v.schema!==1||!reasons.has(v.firstSubcause)||typeof v.cleanupFailed!=='boolean'||typeof v.overflow!=='boolean'||!Array.isArray(v.calls))return null;
    const entries=Object.getOwnPropertyDescriptors(v.calls),count=entries.length?.value;
    if(!Number.isSafeInteger(count)||count<0||count>8||Reflect.ownKeys(entries).some(k=>typeof k!=='string'||(k!=='length'&&!/^(0|[1-7])$/.test(k))))return null;
    const calls=[];
    for(let i=0;i<count;i++){
      const entry=entries[String(i)];if(!entry||!('value'in entry))return null;
      const row=data(entry.value,['kind','startMs','endMs','durationMs','outcome']);
      if(!['owner','native'].includes(row.kind)||!['pending','returned','threw'].includes(row.outcome))return null;
      if(['startMs','endMs','durationMs'].some(k=>row[k]!==null&&(!Number.isSafeInteger(row[k])||row[k]<0||row[k]>480000)))return null;
      calls.push(Object.freeze(row));
    }
    const pendingWork=withPending?boundedPendingWorkDiagnostic(v.pendingWork):undefined;if(withPending&&!pendingWork)return null;
    return Object.freeze({...v,calls:Object.freeze(calls),...(withPending?{pendingWork}: {})});
  }catch{return null;}
}

/** Exact public observations only; unknown or malformed measurements are never health. */
function boundedPendingWorkDiagnostic(input){
 try{
  const data=(value,keys)=>{if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw 0;const descriptors=Object.getOwnPropertyDescriptors(value);if(Reflect.ownKeys(descriptors).length!==keys.length||keys.some(key=>!descriptors[key]||!('value'in descriptors[key])))throw 0;return Object.fromEntries(keys.map(key=>[key,descriptors[key].value]));};
  const number=(value,max=480000)=>Number.isSafeInteger(value)&&value>=0&&value<=max;
  const nullable=value=>value===null||number(value);
  const v=data(input,['schema','phase','observerFailed','overflow','clockAvailable','started','complete','abort','pending','wrapperRestored','listenersDetached','timerCanceled','transactions','heartbeat']);
  if(v.schema!==1||!['native-pending','native-settled','retired'].includes(v.phase)||['observerFailed','overflow','clockAvailable','wrapperRestored','listenersDetached','timerCanceled'].some(key=>typeof v[key]!=='boolean')||['started','complete','abort','pending'].some(key=>!number(v[key],64))||!Array.isArray(v.transactions))return null;
  const entries=Object.getOwnPropertyDescriptors(v.transactions),count=entries.length?.value;if(!number(count,64)||Reflect.ownKeys(entries).some(key=>typeof key!=='string'||key!=='length'&&!/^(0|[1-9][0-9]?)$/.test(key)))return null;const transactions=[];
  for(let i=0;i<count;i++){const entry=entries[String(i)];if(!entry||!('value'in entry))return null;const row=data(entry.value,['mode','startMs','endMs','terminal']);if(!['readonly','readwrite','versionchange','unknown'].includes(row.mode)||!['pending','complete','abort'].includes(row.terminal)||!nullable(row.startMs)||!nullable(row.endMs)||row.terminal==='pending'&&row.endMs!==null||row.terminal!=='pending'&&row.endMs===null&&v.clockAvailable||row.startMs!==null&&row.endMs!==null&&row.endMs<row.startMs)return null;transactions.push(Object.freeze(row));}
  if(v.started!==count||v.complete!==transactions.filter(row=>row.terminal==='complete').length||v.abort!==transactions.filter(row=>row.terminal==='abort').length||v.pending!==transactions.filter(row=>row.terminal==='pending').length)return null;
  const heartbeat=data(v.heartbeat,['ticks','lastTickMs','maxGapMs','settlementGapMs']);if(!number(heartbeat.ticks,8192)||!nullable(heartbeat.lastTickMs)||!number(heartbeat.maxGapMs)||!nullable(heartbeat.settlementGapMs)||heartbeat.settlementGapMs!==null&&heartbeat.settlementGapMs>heartbeat.maxGapMs)return null;
  if((v.overflow||!v.clockAvailable||transactions.some(row=>row.mode==='unknown'))&&!v.observerFailed||v.clockAvailable&&transactions.some(row=>row.startMs===null))return null;
  if(v.phase==='native-pending'&&(heartbeat.settlementGapMs!==null||v.wrapperRestored||v.listenersDetached)||v.phase==='native-settled'&&(v.wrapperRestored||v.listenersDetached)||v.phase!=='native-pending'&&v.clockAvailable&&heartbeat.settlementGapMs===null)return null;
  if(v.phase==='retired'&&(!v.wrapperRestored||!v.listenersDetached||!v.timerCanceled||v.pending>0)&&!v.observerFailed)return null;
  return Object.freeze({...v,transactions:Object.freeze(transactions),heartbeat:Object.freeze(heartbeat)});
 }catch{return null;}
}

const ownerEvaluations = new Set();
const ownerTimeouts = new WeakMap();
const ownerFailures = new WeakMap();
/** A deadline reports observation, never termination of the submitted browser work. */
export async function ownerCaseDeadline(work, options) {
  const limitMs = ownerExecutionPlan(options).caseMs;
  const submitted=Promise.resolve(work);ownerEvaluations.add(submitted);
  submitted.then(()=>ownerEvaluations.delete(submitted),()=>ownerEvaluations.delete(submitted));
  let timer;
  try {
    return await Promise.race([submitted, new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('Owner case observation deadline exceeded.');
        ownerTimeouts.set(error, Object.freeze({kind:'owner-case-deadline', limitMs, workRetired:false}));
        reject(error);
      }, limitMs);
    })]);
  } finally { clearTimeout(timer); }
}
export function ownerFailureProjection(error) {
  const peer=peerFailures.get(error);
  return ownerTimeouts.get(error) ?? ownerFailures.get(error) ?? (peer?(peer.projection??Object.freeze({kind:'public-peer-refused',stage:peerFailureStages.has(peer.stage)?peer.stage:'unknown'})):Object.freeze({kind:'unknown-owner-failure'}));
}
/** Only exact source-owned bounded phase errors are classified; arbitrary error text stays private. */
export function recoveryFailureProjection(error, engine, stage) {
  const fixed = {registration:['recovery registration',150000], 'expiry-wait':['real original recovery expiry',671000], catalog:['recovery catalog integrity',45000], reopen:['historical recovery',45000]};
  const row = Object.hasOwn(fixed, stage) ? fixed[stage] : undefined;
  try { if ((engine === 'chromium' || engine === 'firefox') && row && error instanceof Error
    && error.message === `${stage === 'expiry-wait' ? '' : `${engine} `}${row[0]}: deadline exceeded`) {
    return Object.freeze({kind:'recovery-phase-deadline',stage,limitMs:row[1],workRetired:false});
  } } catch { /* An error accessor is not diagnostic authority. */ }
  return ownerFailureProjection(error);
}
function ownerRetirementFailure(primary, retirement) {
  const combined = new AggregateError([primary, retirement], 'Owner work and retirement failed.');
  ownerFailures.set(combined, Object.freeze({kind:'owner-work-and-retirement-failed', primary:ownerFailureProjection(primary), retirement:'unknown-retirement-failure'}));
  return combined;
}
export async function preserveOwnerRetirement(run) {
  let outerFailed=false,outerPrimary;
  try { return await preserveOwnerProfilePrimary(run); }
  catch(error){outerFailed=true;outerPrimary=error;throw error;}
  finally {
    try {await bounded(Promise.allSettled([...ownerEvaluations]),'owner evaluation retirement unknown',5000);}
    catch(error){if(outerFailed)throw ownerRetirementFailure(outerPrimary,error);throw error;}
  }
}
async function preserveOwnerProfilePrimary(run) {
  let failed = false, primary;
  try {
    return await run(async work => {
      try { return await work(); }
      catch (error) { failed = true; primary = error; throw error; }
    });
  } catch (error) {
    if (!failed || error === primary) throw error;
    throw ownerRetirementFailure(primary,error);
  }
}
export function ownerExecutionPlan(options) {
  return Object.freeze({browsers:options.diagnosticBid?['chromium']:options.diagnostic?['firefox']:options.browsers,
    scenarios:options.diagnosticStorage?['result-expiry']:options.diagnostic?['complete']:options.recovery?recoveryScenarios:options.continuation?continuationScenarios:[undefined],
    caseMs:options.diagnosticStorage?240000:options.diagnostic?420000:options.continuation?240000:120000,
    supervisorMs:options.diagnostic?480000:options.recovery?1200000:options.continuation?720000:360000,
    diagnosticOnly:options.diagnostic===true});
}

export function admit(args, env = process.env) {
  storageAdmission([], env);
  const diagnosticBid=args.length===10 && args[9]==='--diagnostic-chromium-continuation-bid';
  const diagnosticStorage=args.length===10&&args[9]==='--diagnostic-firefox-result-expiry';
  const diagnostic=diagnosticStorage||diagnosticBid||(args.length===10 && args[9]==='--diagnostic-firefox-complete');
  if(diagnostic)args=args.slice(0,9);
  const recovery=args.length===5&&args[4]==='--prepared-recovery';
  const continuation=recovery||((args.length===5||args.length===9)&&args[4]==='--leader-continuation');
  const peerReference=continuation&&args.length===9&&args[5]==='--python'&&args[7]==='--reference'&&[args[6],args[8]].every(isAbsolute);
  const tradeLifetime=continuation||(args.length===5&&args[4]==='--trade-lifetime');
  const leaderPreparation=tradeLifetime||(args.length===5&&args[4]==='--leader-preparation');
  const messaging=args.length===11 && args[4]==='--owned-messaging' && args[5]==='--python' && args[7]==='--reference' && args[9]==='--native-test-binary' && [args[6],args[8],args[10]].every(isAbsolute);
  if ((!messaging && !leaderPreparation && args.length !== 4) || (continuation&&args.length===9&&!peerReference) || args[0] !== '--pkg' || !isAbsolute(args[1]) || args[2] !== '--wallet-pkg' || !isAbsolute(args[3])) {
    throw new Error('Owner runner requires absolute --pkg and --wallet-pkg paths.');
  }
  if(diagnostic&&(!peerReference||recovery))throw new Error('Diagnostic requires continuation and stock reference.');
  return { ...(diagnostic?{diagnostic:true}:{}),...(diagnosticBid?{diagnosticBid:true}:{}),...(diagnosticStorage?{diagnosticStorage:true}:{}),pkg: resolve(args[1]), walletPkg: resolve(args[3]), browsers: ['chromium','firefox'],...(leaderPreparation?{leaderPreparation:true}:{}),...(tradeLifetime?{tradeLifetime:true}:{}),...(continuation?{continuation:true}:{}),...(recovery?{recovery:true}:{}),...(peerReference?{python:resolve(args[6]),reference:resolve(args[8])}:{}),...(messaging?{messaging:true,python:resolve(args[6]),reference:resolve(args[8]),nativeBinary:resolve(args[10])}:{}) };
}
const childEngineFlag='--owned-continuation-engine';
// A real recovery expiry wait consumes only its own engine's supervisor budget.
const enginePartitionRequired=options=>options.continuation===true&&!options.diagnostic;
function childSelectionRefusal(cause){
  const error=new Error('Internal continuation engine selection refused: '+cause+'.');
  ownerFailures.set(error,Object.freeze({kind:'owner-child-selection-refused',cause}));throw error;
}
function admitOwnerChild(args,env=process.env){
  if(args.includes(childEngineFlag)){
    if(args[0]!==childEngineFlag||args.filter(value=>value===childEngineFlag).length!==1||!['chromium','firefox'].includes(args[1]))return childSelectionRefusal('invalid-selector');
    const options=admit(args.slice(2),env);
    if(!enginePartitionRequired(options))return childSelectionRefusal('incompatible-mode');
    return {...options,browsers:[args[1]]};
  }
  const options=admit(args,env);
  if(enginePartitionRequired(options))return childSelectionRefusal('partition-required');
  return options;
}
function ownerChildInvocations(args,options){
  const engines=enginePartitionRequired(options)?['chromium','firefox']:[null];
  return Object.freeze(engines.map(engine=>Object.freeze({job:Object.freeze({
    id:'native-platform-owned-journal'+(engine?'-'+engine:''),command:process.execPath,
    args:Object.freeze([fileURLToPath(import.meta.url),'--owned-browser-child',...(engine?[childEngineFlag,engine]:[]),...args]),
  }),timeoutMs:ownerExecutionPlan(options).supervisorMs})));
}
async function runOwnerChildren(args,options){
  // Each runCheck joins its isolated child before the next engine can start.
  for(const child of ownerChildInvocations(args,options))await runCheck(child.job,{timeoutMs:child.timeoutMs});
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
/** Only this isolated fixture selects the declared literal installer data. */
export function activateLedgerFixture(source,path) {
  const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),initializers=[];
  function visit(node){if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='LTC_SPEND_LEDGER_INSTALLATION_ENABLED'&&node.initializer)initializers.push(node.initializer);ts.forEachChild(node,visit);}
  visit(tree);
  if(initializers.length!==1)throw new Error('Leader fixture requires one installation initializer.');
  assertSyntheticLiteralInitializer(ts,tree,initializers[0]);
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
export async function bundle(pkg, walletPkg, admitted, options={}) {
  const { nativeMakerPrivateBindings } = await import('./basicswap-native-maker-session.mjs');
  const host=join(root,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts');
  const controller=join(root,'packages/extension/src/popup/protocol-owner.tsx');
  const driver=join(root,'packages/e2e/fixtures/basicswap-protocol-owner.ts');
  const source=options.recovery?`import {runRecoveryCreate,runRecoveryCatalogChecks,runRecoveryReopen,currentPhase,setPhaseReporter,currentContinuationDiagnostic} from ${JSON.stringify(driver)}; const normalize=${boundedOwnerRefusal.toString()};if(typeof globalThis.__smirkOwnerPhase==='function')setPhaseReporter(phase=>globalThis.__smirkOwnerPhase(phase));let failure;const perform=async work=>{const started=performance.now();try{return await work();}catch(error){failure=normalize(error,performance.now()-started);throw new Error('Historical recovery property refused.');}};globalThis.protocolOwnerFixture={run:({password,mode})=>perform(()=>runRecoveryCreate(password,mode)),catalog:({password,expected})=>perform(()=>runRecoveryCatalogChecks(password,expected)),reopen:({password,expected})=>perform(()=>runRecoveryReopen(password,expected)),phase:currentPhase,failure:()=>failure,diagnostic:currentContinuationDiagnostic};` : `import {${options.diagnosticStorage?'runLeaderResultExpiryDiagnostic as run,takeContinuationPublicVerification as peer':options.continuation?'runLeaderContinuation as run,takeContinuationPublicVerification as peer':options.tradeLifetime?'runTradeLifetime as run':options.leaderPreparation?'runLeaderPreparation as run':'run'},currentPhase,setPhaseReporter,currentContinuationDiagnostic} from ${JSON.stringify(driver)}; const normalize=${boundedOwnerRefusal.toString()};if(typeof globalThis.__smirkOwnerPhase==='function')setPhaseReporter(phase=>globalThis.__smirkOwnerPhase(phase)); let failure; globalThis.protocolOwnerFixture={run:async packet=>{const started=performance.now();try{return await run(${options.diagnosticStorage?'':'packet'});}catch(error){failure=normalize(error,performance.now()-started);throw new Error('Owner property refused.');}},phase:currentPhase,failure:()=>failure,diagnostic:currentContinuationDiagnostic${options.continuation?',peer':''}};`;
  const ledger=join(root,'packages/core/src/payments/utxo-spend-ledger.ts');
  const original=options.leaderPreparation?await bytes(ledger,4*1024*1024):undefined;
  const activation=original?activateLedgerFixture(original.toString('utf8'),ledger):undefined;
  const legacyPolicies=[];
  const result=await nativeWalletBundle(root,{absWorkingDir:root,stdin:{contents:source,loader:'ts',resolveDir:root},bundle:true,write:false,format:'esm',platform:'browser',metafile:true,
    jsx:'automatic',jsxImportSource:'preact',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"test"'},
    alias:{'@smirk/core/internal/wallet-authority':join(root,'packages/core/src/internal/wallet-authority.ts'),'@smirk/core':join(root,'packages/core/src/index.ts'),'@smirk/wasm':join(root,'packages/wasm/src/index.ts'),'@smirk/assets':join(root,'packages/assets/src/index.ts'),
      '@smirk/internal/protocol-bridge-host':host,'@smirk/internal/protocol-owner':controller},
    plugins:[nativeMakerPrivateBindings(root),{name:'admitted-owner-and-wallet',setup(builder){
      builder.onLoad({filter:/(native-ordinary-(leader|follower|reverse)-admission|wow-spend-ledger-policy|wow-spend-ledger)\.ts$/},async args=>{
        const policyPath=relative(root,args.path);if(!legacyOwnerPolicyPaths.includes(policyPath))return;
        if(resolve(args.path)!==join(root,policyPath))throw new Error('Unexpected legacy fixture policy input.');
        const projected=projectLegacyOwnerPolicy((await bytes(args.path,4*1024*1024)).toString('utf8'),policyPath);legacyPolicies.push(projected.provenance);return {contents:projected.source,loader:'ts'};
      });
      if(activation)builder.onLoad({filter:/utxo-spend-ledger\.ts$/},args=>{if(resolve(args.path)!==ledger)throw new Error('Unexpected ledger fixture input.');return {contents:activation.source,loader:'ts'};});
      builder.onResolve({filter:/^@smirk\/internal\/protocol-owner-wasm$/},()=>({path:'owner',namespace:'admitted'}));
      builder.onResolve({filter:/smirk_wasm\.js$/},args=>{
        if(resolve(args.importer)!==join(root,'packages/wasm/src/index.ts'))throw new Error('Unexpected wallet loader importer.');
        return {path:'wallet',namespace:'admitted'};
      });
      builder.onLoad({filter:/^(owner|wallet)$/,namespace:'admitted'},args=>({contents:args.path==='owner'?admitted.js:admitted.walletJs,loader:'js',resolveDir:args.path==='owner'?pkg:walletPkg}));
    }}]});
  assert.deepEqual((await artifacts(pkg,walletPkg)).manifest,admitted.manifest,'Owner artifacts changed during bundle.');
  if(Object.values(result.metafile.outputs).some(output=>output.imports.some(entry=>entry.path.startsWith('@smirk/internal/'))))throw new Error('Legacy owner bundle retains an unresolved private import.');
  assert.deepEqual(legacyPolicies.map(row=>row.path).sort(),[...legacyOwnerPolicyPaths].sort(),'Legacy fixture policy closure differs.');
  for(const row of legacyPolicies)assert.equal(sha256(await bytes(join(root,row.path),4*1024*1024)),row.originalSha256,'Legacy fixture policy source changed.');
  const inputs=[];
  for(const name of ['basicswap-protocol-owner.mjs','legacy-owner-fixture-policy.mjs','synthetic-literal-data.mjs','synthetic-wow-installation.mjs']){const path=join(root,'packages/e2e/scripts',name);inputs.push({path,sha256:sha256(await bytes(path,4*1024*1024))});}
  for(const path of Object.keys(result.metafile.inputs)) {
    if(path.startsWith('admitted:')||path.startsWith('<'))continue;
    const absolute=resolve(root,path);
    // Workspace source is resolved explicitly above, never through another clone's dist.
    if(absolute.startsWith(join(root,'packages')+'/'))inputs.push({path:absolute,sha256:sha256(await bytes(absolute,4*1024*1024))});
  }
  for(const required of [controller,host,join(root,'packages/core/src/keystore.ts'),join(root,'packages/wasm/src/index.ts')])if(!inputs.some(row=>row.path===required))throw new Error('Current owner source closure is incomplete.');
  if(original&&sha256(await bytes(ledger,4*1024*1024))!==sha256(original))throw new Error('Product ledger source changed during fixture build.');
  return {script:result.outputFiles[0].contents,inputs,legacyPolicies,...(activation?{syntheticActivation:activation.provenance}:{})};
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
const publicPeerPhases = new Set(['leader_bid','leader_late_bid','trade_close_expiry','trade_admission']);
const peerFailures = new WeakMap();
const peerMetadataReaders = new WeakMap();
const peerPolicies = new WeakMap();
const continuationBindingObservations = new WeakMap();
const peerFailureStages = new Set(['encoding','bounds','identity','arguments','output','sequence','peer','exports','host-import','network','forbidden-import','deadline','unexpected','closed','artifact','module-import','module-build','busy','phase','frame','post-message','worker-error','worker-exit','worker-output','worker-response','initialize-deadline','termination','terminal-unknown','retirement']);
function peerError(stage, errors = []) { const error = Object.assign(new Error('Public peer worker refused: ' + stage + '.'), { kind: 'Refused', cause: 'peer' }); peerFailures.set(error, { stage, errors }); return error; }
function peerRetirementFailure(primaryCaught, primary, cleanup) {
  // Snapshot only private source-owned projections, never arbitrary aggregate fields.
  const previous=peerFailures.get(primary);
  const first=primaryCaught?(previous?.firstProjection??ownerFailureProjection(primary)):null;
  const error=peerError('retirement',primaryCaught?[primary,...cleanup]:cleanup),record=peerFailures.get(error);
  record.firstProjection=first;
  record.projection=Object.freeze({kind:'public-peer-refused',stage:'retirement',primaryCaught,primary:first});
  return error;
}
function peerRetirement(primary, cleanup) { return peerRetirementFailure(true,primary,[cleanup]); }
export async function withPublicPeerFinalization(peer, work, recheck) {
  if (!peer) return work();
  let primaryCaught = false, primary, result;
  try { result = await work(); } catch (error) { primaryCaught = true; primary = error; }
  const settled = await Promise.allSettled([Promise.resolve().then(() => peer.close()), Promise.resolve().then(recheck)]);
  const cleanup = settled.filter(value => value.status === 'rejected').map(value => value.reason);
  try { peer.assertHealthy(); } catch (error) { cleanup.push(error); }
  if (cleanup.length) throw peerRetirementFailure(primaryCaught,primary,cleanup);
  if (primaryCaught) throw primary;
  return result;
}
function peerDeferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function peerObject(value, keys) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw peerError('encoding');
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).length !== keys.length || keys.some(key => !Object.hasOwn(fields, key) || !Object.hasOwn(fields[key], 'value'))) throw peerError('encoding');
}
async function publicPeerModule(admitted) {
  if (sha256(admitted.js) !== admitted.manifest.javascript.sha256 || sha256(admitted.wasm) !== admitted.manifest.wasm.sha256) throw peerError('artifact');
  const source = admitted.js.toString('utf8'), tree = ts.createSourceFile('admitted-public-peer.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const inspect = node => { if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) throw peerError('module-import'); ts.forEachChild(node, inspect); };
  inspect(tree);
  for (const statement of tree.statements) if (ts.isImportDeclaration(statement)) {
    const specifier = statement.moduleSpecifier.text, allowed = Object.hasOwn(PUBLIC_PEER_HOST_IMPORTS, specifier) ? PUBLIC_PEER_HOST_IMPORTS[specifier] : undefined, clause = statement.importClause;
    if (!allowed || !clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)
      || clause.namedBindings.elements.some(item => !allowed.includes((item.propertyName ?? item.name).text))) throw peerError('host-import');
  }
  let result;
  try { result = await build({ stdin: { contents: source, sourcefile: 'admitted-public-peer.js', loader: 'js', resolveDir: root },
    bundle: true, write: false, format: 'esm', platform: 'node', metafile: true, logLevel: 'silent',
    plugins: [{ name: 'public-peer-denied-hosts', setup(builder) {
      builder.onResolve({ filter: /.*/ }, args => {
        if (!Object.hasOwn(PUBLIC_PEER_HOST_IMPORTS, args.path)) throw peerError('host-import');
        return { path: args.path, namespace: 'throw-only-host' };
      });
      builder.onLoad({ filter: /.*/, namespace: 'throw-only-host' }, args => ({ contents:
        'const deny=()=>globalThis.__smirkPublicPeerForbiddenImport();\n' + PUBLIC_PEER_HOST_IMPORTS[args.path].map(name => `export const ${name}=deny;`).join('\n'), loader: 'js' }));
    } }] });
  } catch (error) { throw peerError('module-build', [error]); }
  if (Object.values(result.metafile.outputs).some(output => output.imports.length)) throw peerError('module-import');
  const moduleSource = result.outputFiles[0].text;
  if (Buffer.byteLength(moduleSource) > PEER.moduleBytes) throw peerError('bounds');
  return { moduleSource, moduleDigest32: sha256(moduleSource), wasm: new Uint8Array(admitted.wasm), wasmDigest32: sha256(admitted.wasm) };
}
function needsPublicPeer(options) { return !!options.continuation||!!options.leaderPreparation; }
async function preflightPublicPeer(options,admitted) { if(needsPublicPeer(options))await publicPeerModule(admitted); }

async function createPublicPeerWith(captured, spawnWorker, continuation = false, diagnosticSelector) {
  const selector = validateContinuationPolicy(diagnosticSelector);
  if (!continuation && selector !== undefined) throw peerError('arguments');
  const ready = peerDeferred(), exit = peerDeferred(), setup = peerDeferred(); let worker, pending, closed = false, failed, closing, ended = false, workerExitCode = null, retirementState = 'open', requests = 0;
  let initializationTimer, jobTimer, initializationElapsedMs; const started = performance.now(), jobs = [], retirementErrors = []; void ready.promise.catch(() => {});
  const stop = (stage, error) => {
    failed ??= peerError(stage, error === undefined ? [] : [error]); ready.reject(failed); pending?.reject(failed); pending = undefined;
    clearTimeout(initializationTimer); clearTimeout(jobTimer); void owner.close().catch(() => {});
  };
  // Proof production has a separate bound; stateless peer limits remain unchanged.
  const send = async request => {
    requests++; pending = { ...peerDeferred(), started: performance.now(), kind: request.kind,
      jobMs: continuation ? continuationJobMs(request.kind, selector) : PEER.jobMs }; const work = pending.promise;
    jobTimer = setTimeout(() => stop('deadline'), pending.jobMs);
    try { worker.postMessage(request); } catch (error) { stop('post-message', error); }
    try { return await work; } catch (error) { try { await owner.close(); } catch (cleanup) { throw peerRetirement(error, cleanup); } throw error; }
  };
  const owner = Object.freeze({
    async bid(offer, ack, now, phase) {
      if (closed || failed || !worker || ended) throw failed ?? peerError('closed');
      if (pending) { stop('busy'); await owner.close(); throw peerError('busy'); }
      let request;
      try { if (continuation || !publicPeerPhases.has(phase)) throw peerError('phase'); request = validatePublicPeerJob({ schema: 1, id: requests + 1, offer, ack, now }); }
      catch (error) { stop(publicPeerCause(error) ?? peerFailures.get(error)?.stage ?? 'arguments', error); try { await owner.close(); } catch (cleanup) { throw peerRetirement(error, cleanup); } throw error; }
      return send(request);
    },
    async continuation(value, phase) {
      if (closed || failed || !worker || ended) throw failed ?? peerError('closed');
      try {
        if (!continuation || pending) throw peerError(pending ? 'busy' : 'phase');
        const request = validateContinuationJob(value);
        const expectedPhase = { connect: 'leader_connect', bid: 'leader_bid', msg3: 'continuation_msg3', public: 'continuation_msg3',claim:'continuation_msg3' }[request.kind];
        if (phase !== expectedPhase || request.id !== requests + 1) throw peerError('sequence');
        return await send(request);
      } catch (error) {
        stop(continuationPeerCause(error) ?? peerFailures.get(error)?.stage ?? 'arguments', error);
        try { await owner.close(); } catch (cleanup) { throw peerRetirement(error, cleanup); } throw error;
      }
    },
    close() {
      if (closing) return closing;
      const done = peerDeferred(); closing = done.promise; closed = true;
      clearTimeout(initializationTimer); clearTimeout(jobTimer);
      ready.reject(failed ?? peerError('closed')); pending?.reject(failed ?? peerError('closed')); pending = undefined;
      const actual = setup.promise.then(async () => {
        const terminating = Promise.resolve().then(() => worker?.terminate());
        const results = await Promise.allSettled([terminating, worker ? exit.promise : Promise.resolve()]);
        const errors = [...retirementErrors, ...results.filter(result => result.status === 'rejected').map(result => result.reason)];
        if (errors.length) throw peerError('termination', errors);
      });
      void actual.then(() => ownedPublicPeers.delete(owner), () => { if (ended || !worker) ownedPublicPeers.delete(owner); });
      void bounded(actual, 'public peer worker terminal unknown', PEER.closeMs).then(() => { retirementState = 'known'; done.resolve(); }, error => { retirementState = peerFailures.has(error) ? 'failed' : 'unknown'; done.reject(peerFailures.has(error) ? error : peerError('terminal-unknown', [error])); });
      return closing;
    },
    assertHealthy() { if (failed) throw failed; },
    metadata() { return Object.freeze({ realm: 'node-worker', browserFollowerPerformanceQualified: false,
      ...(selector ? { diagnosticSelector: selector } : {}), initializationElapsedMs, workerTerminal: ended, workerExitCode, retirementState, failureStage: failed ? peerFailures.get(failed)?.stage ?? 'unknown' : null, moduleDigest32: captured.moduleDigest32, wasmDigest32: captured.wasmDigest32, workerSourceDigest32: captured.workerSourceDigest32, jobs: Object.freeze([...jobs]) }); },
  });
  peerMetadataReaders.set(owner,owner.metadata);
  peerPolicies.set(owner, Object.freeze({ continuation, selector }));
  ownedPublicPeers.add(owner);
  try {
    worker = spawnWorker({ schema: 1, moduleSource: captured.moduleSource, moduleDigest32: captured.moduleDigest32, wasm: new Uint8Array(captured.wasm), wasmDigest32: captured.wasmDigest32, ...(selector ? { diagnosticSelector: selector } : {}) });
    worker.on('error', error => { if (closed) retirementErrors.push(error); else stop('worker-error', error); });
    worker.on('exit', code => { ended = true; workerExitCode = Number.isInteger(code) && code >= 0 && code <= 255 ? code : null; exit.resolve(code); if (!closed) stop('worker-exit'); });
    for (const output of [worker.stdout, worker.stderr]) output?.on('data', () => { if (closed) retirementErrors.push(peerError('worker-output')); else stop('worker-output'); });
    worker.on('message', value => {
      if (closed || failed) return;
      try {
        if (value?.type === 'ready') {
          peerObject(value, ['schema','type','moduleDigest32','wasmDigest32']);
          if (value.schema !== 1 || value.moduleDigest32 !== captured.moduleDigest32 || value.wasmDigest32 !== captured.wasmDigest32 || initializationTimer === undefined || performance.now() - started >= PEER.initializeMs) throw peerError('identity');
          clearTimeout(initializationTimer); initializationTimer = undefined; initializationElapsedMs = Math.floor(performance.now() - started); ready.resolve(); return;
        }
        if (value?.type === 'failure') {
          peerObject(value, ['schema','type','stage']);
          const stages = ['encoding','bounds','identity','arguments','output','sequence','peer','exports','host-import','network','forbidden-import','deadline','unexpected','closed'];
          if (value.schema !== 1 || !stages.includes(value.stage)) throw peerError('encoding'); stop(value.stage); return;
        }
        peerObject(value, continuation ? ['schema','type','id','kind','result','elapsedMs'] : ['schema','type','id','frames','elapsedMs']);
        if (value.schema !== 1 || value.type !== (continuation ? 'continuation' : 'frames') || !pending || value.id !== requests || !Number.isSafeInteger(value.elapsedMs) || value.elapsedMs < 0 || value.elapsedMs >= pending.jobMs || performance.now() - pending.started >= pending.jobMs) throw peerError('sequence');
        if (continuation && value.kind !== pending.kind) throw peerError('sequence');
        const result = continuation ? validateContinuationResult(value.kind, value.result) : validatePublicPeerFrames(value.frames), completed = pending;
        pending = undefined; clearTimeout(jobTimer);
        jobs.push(Object.freeze({ ...(continuation ? { kind: value.kind } : {}), elapsedMs: value.elapsedMs,
          ...(value.kind === 'public' ? { packetBytes: Buffer.byteLength(result.packet), secondUseRefused: true } : { frameBytes: Object.freeze((Array.isArray(result) ? result : [result]).map(frame => frame.byteLength)) }) }));
        completed.resolve(result);
      } catch (error) { stop(publicPeerCause(error) ?? continuationPeerCause(error) ?? peerFailures.get(error)?.stage ?? 'worker-response', error); }
    });
    if (!closed) initializationTimer = setTimeout(() => stop('initialize-deadline'), PEER.initializeMs);
    setup.resolve(); if (closed) throw failed ?? peerError('closed');
    await ready.promise; return owner;
  } catch (error) { setup.resolve(); failed ??= error; try { await owner.close(); } catch (cleanup) { throw peerRetirement(error, cleanup); } throw error; }
}
export async function createPublicPeer(admitted, continuation = false, diagnosticSelector) {
  if (interrupted) throw peerError('closed');
  const captured = await publicPeerModule(admitted);
  const workerUrl = new URL(continuation ? './basicswap-continuation-peer-worker.mjs' : './basicswap-owned-peer-worker.mjs', import.meta.url);
  captured.workerSourceDigest32 = sha256(await bytes(fileURLToPath(workerUrl), 64 * 1024));
  if (interrupted) throw peerError('closed');
  return createPublicPeerWith(captured, workerData => new Worker(workerUrl, {
    workerData, execArgv: [], argv: [], env: {}, stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
  }), continuation, diagnosticSelector);
}
async function installPublicPeer(page, origin, tracker, peer, engineName) {
  await page.exposeBinding('__smirkOwnerPeerBid', async ({ frame }, offer, ack, now) => {
    try {
      if (frame !== page.mainFrame() || page.url() !== origin + '/' || frame.url() !== origin + '/') throw peerError('frame');
      const wire = value => { if (!Array.isArray(value) || !value.length || value.length > PEER.frameBytes || value.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw peerError('bounds'); return Uint8Array.from(value); };
      const phase = tracker.snapshot().phase;
      const frames = await peer.bid(wire(offer), wire(ack), now, phase);
      if (frame !== page.mainFrame() || page.url() !== origin + '/' || frame.url() !== origin + '/' || tracker.snapshot().phase !== phase) throw peerError('frame');
      return frames.map(value => Array.from(value));
    } catch (error) {
      console.error(JSON.stringify({ engine: engineName, phase: tracker.snapshot().phase, result: 'public-peer-failed', realm: 'node-worker', cause: peerFailures.get(error)?.stage ?? publicPeerCause(error) ?? 'unknown', diagnostic: chromiumCleanupCause('public-peer-worker', peerFailures.get(error)?.errors[0] ?? error) }));
      try { await peer.close(); } catch (cleanup) { throw peerRetirement(error, cleanup); } throw error;
    }
  });
  page.once('close', () => { void peer.close().catch(() => {}); });
}

function continuationPeerMetadata(peer) {
  const reader=peerMetadataReaders.get(peer),policy=peerPolicies.get(peer);if(!reader||!policy?.continuation)throw peerError('identity');
  // Only the constructor-owned reader can supply this state. No structural metadata method is called.
  const raw=reader.call(peer),integer=(value,max)=>{if(!Number.isSafeInteger(value)||value<0||value>max)throw peerError('encoding');return value;};
  const digest=value=>{if(typeof value!=='string'||!/^[0-9a-f]{64}$/.test(value))throw peerError('identity');return value;};
  if(typeof raw.workerTerminal!=='boolean'||!['open','known','failed','unknown'].includes(raw.retirementState)
    ||!Array.isArray(raw.jobs)||raw.jobs.length>PEER.requests)throw peerError('encoding');
  const jobs=raw.jobs.map(row=>{
    if(!['connect','bid','msg3','public','claim'].includes(row.kind))throw peerError('encoding');
    const result={kind:row.kind,elapsedMs:integer(row.elapsedMs,continuationJobMs(row.kind,policy.selector)-1)};
    if(row.kind==='public'){
      if(row.secondUseRefused!==true)throw peerError('encoding');
      return Object.freeze({...result,packetBytes:integer(row.packetBytes,128*1024),secondUseRefused:true});
    }
    if(!Array.isArray(row.frameBytes)||row.frameBytes.length!==(row.kind==='bid'?5:1))throw peerError('encoding');
    return Object.freeze({...result,frameBytes:Object.freeze(row.frameBytes.map(value=>integer(value,PEER.frameBytes)))});
  });
  return Object.freeze({realm:'node-worker',...(policy.selector?{diagnosticSelector:policy.selector}:{}),failureStage:raw.failureStage===null?null:peerFailureStages.has(raw.failureStage)?raw.failureStage:'unknown',
    workerTerminal:raw.workerTerminal,workerExitCode:raw.workerExitCode===null?null:integer(raw.workerExitCode,255),retirementState:raw.retirementState,
    moduleDigest32:digest(raw.moduleDigest32),wasmDigest32:digest(raw.wasmDigest32),workerSourceDigest32:digest(raw.workerSourceDigest32),jobs:Object.freeze(jobs)});
}
function emitContinuationBindingObservation(record,peer,engine,phase,when) {
  let metadata=null;
  try{metadata=continuationPeerMetadata(peer);}catch(error){record.observerFailures.push(error);}
  const observation=Object.freeze({kind:'continuation-peer-binding-observation',case:'leader-continuation',
    engine:engine==='chromium'||engine==='firefox'?engine:'unknown',phase:phases.has(phase)?phase:'not_started',when,
    failure:record.failure,peer:metadata,cleanupCaught:record.cleanupCaught,
    cleanup:record.cleanupCaught?ownerFailureProjection(record.cleanup):null,observerFailed:record.observerFailures.length>0});
  record.observations.push(observation);
  try{console.error(JSON.stringify(observation));}catch(error){record.observerFailures.push(error);}
}

export async function installContinuationPeer(page, origin, tracker, peer, engine, next = false) {
  if(typeof next!=='boolean')throw peerError('arguments');
  const caseIdentity = Symbol('continuation case'); let currentCase = caseIdentity,observation;
  page.once('close', () => { currentCase = undefined; void peer.close().catch(() => {}); });
  await page.exposeBinding(next?'__smirkContinuationPeerNext':'__smirkContinuationPeer', async ({ frame }, value) => {
    const phase = tracker.snapshot().phase;
    const current = () => currentCase === caseIdentity && !page.isClosed() && frame === page.mainFrame()
      && page.url() === origin + '/' && frame.url() === origin + '/' && tracker.snapshot().phase === phase;
    try {
      if (!current()) throw peerError('frame');
      // Only bounded public wire arrays cross the browser serialization boundary.
      const kind = Object.getOwnPropertyDescriptors(value ?? {}).kind?.value;
      peerObject(value, kind === 'connect' ? ['schema','id','kind','offer','now'] : kind === 'bid' ? ['schema','id','kind','ack','now']
        : kind === 'msg3' ? ['schema','id','kind','frames','graphDigest32','destination20','now'] : kind==='claim'?['schema','id','kind','msg4','msg5','now']:['schema','id','kind']);
      const wire = bytes => {
        if (!Array.isArray(bytes) || !bytes.length || bytes.length > PEER.frameBytes || bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw peerError('bounds');
        return Uint8Array.from(bytes);
      };
      const request = { ...value };
      if (request.kind === 'connect') request.offer = wire(request.offer);
      if (request.kind === 'bid') request.ack = wire(request.ack);
      if(request.kind==='claim'){request.msg4=wire(request.msg4);request.msg5=wire(request.msg5);}
      if (request.kind === 'msg3') { if (!Array.isArray(request.frames) || request.frames.length !== 5) throw peerError('bounds'); request.frames = request.frames.map(wire); }
      const result = await peer.continuation(request, phase);
      if (!current()) throw peerError('frame');
      return result instanceof Uint8Array ? Array.from(result) : Array.isArray(result) ? result.map(frame => Array.from(frame)) : result;
    } catch (error) {
      currentCase=undefined;const first=observation===undefined;
      const observe=when=>{try{emitContinuationBindingObservation(observation,peer,engine,phase,when);}catch(observer){observation.observerFailures.push(observer);}};
      if(first){
        observation={primary:error,failure:ownerFailureProjection(error),cleanupCaught:false,cleanup:undefined,observerFailures:[],observations:[]};
        try{continuationBindingObservations.set(peer,observation);}catch(observer){observation.observerFailures.push(observer);}
        observe('caught');
      }
      try{await peer.close();}
      catch(cleanup){
        if(first){observation.cleanupCaught=true;observation.cleanup=cleanup;observe('after-close');}
        throw peerRetirement(error,cleanup);
      }
      if(first)observe('after-close');
      throw error;
    }
  });
}

async function pageAt(context,origin,engineName,peer,continuationPeer=false) {
  let blocked=0;
  await context.route('**/*',route=>{if(allowedRequest(route.request().url(),origin))return route.continue();blocked++;return route.abort();});
  const page=await context.newPage();const phaseTracker=await installOwnerPhaseSink(page,engineName);if(peer){if(continuationPeer)await installContinuationPeer(page,origin,phaseTracker,peer,engineName);else await installPublicPeer(page,origin,phaseTracker,peer,engineName);}await page.goto(origin);await page.bringToFront();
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
    'crates/swap-core/src/basicswap/protocol_vault_async/browser_owner.rs','crates/swap-core/src/basicswap/outbox/owned_offer.rs','crates/swap-core/src/basicswap/outbox.rs','Cargo.lock'];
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
          'stock_ack_binding','stock_mainnet_ack_address','stock_mainnet_namespace_changed','retained_owner_binding','oracle_deadline','oracle_interrupted','stock_oracle_refused','network_forbidden']);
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
/** Source-owned errors retain bounded verifier causes; raw child output is withheld. */
function continuationOracleRefusal(stage, details = {}) {
  const error = new Error('Continuation public oracle refused.');
  ownerFailures.set(error, Object.freeze({kind:'continuation-public-oracle-refused',stage,...details}));
  return error;
}
/** Fixed pinned verifier. No protocol packet is written to a file or command line. */
export async function verifyContinuationPublic(packet,options) {
  if(typeof packet!=='string'||Buffer.byteLength(packet)>128*1024||!packet.length
    ||!isAbsolute(options.python??'')||!isAbsolute(options.reference??''))throw continuationOracleRefusal('arguments');
  const helper=join(root,'crates/swap-core/tests/owned_leader_continuation_reference.py');
  const helperSha256=sha256(await bytes(helper,64*1024));
  const output=await new Promise((resolve,reject)=>{
    const child=spawn(options.python,[helper,'--reference',options.reference],{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1'}});
    const chunks=[];let size=0,stderr=0,overflow=false;
    const timer=setTimeout(()=>child.kill('SIGKILL'),35000);
    child.stdout.on('data',value=>{size+=value.length;if(size>4096){overflow=true;child.kill('SIGKILL');}else chunks.push(value);});
    child.stderr.on('data',value=>{stderr+=value.length;if(stderr>4096){overflow=true;child.kill('SIGKILL');}});
    child.stdin.on('error',()=>{});child.on('error',error=>{clearTimeout(timer);reject(continuationOracleRefusal('startup',{code:['ENOENT','EACCES'].includes(error.code)?error.code:null}));});
    child.on('close',(code,signal)=>{
      clearTimeout(timer);
      if(overflow||stderr){reject(continuationOracleRefusal(overflow?'output-bound':'unexpected-stderr'));return;}
      const value=Buffer.concat(chunks);
      if(code!==0){
        const causes=new Set(['public_input_bound','duplicate_public_field','public_json_encoding','public_schema','public_scope','public_integer','public_terms','public_encoding','peer_expired','reference_source_differs','reference_source_dirty','reference_library_version','reference_library_provenance','stock_dleag_refused','graph_not_unsigned','graph_shape','stock_sighash_differs','network_forbidden','wallet_or_daemon_forbidden','reference_deadline','reference_arguments','reference_verification_refused','OSError','FileNotFoundError','PermissionError','TimeoutError','SubprocessError','CalledProcessError','TimeoutExpired','ModuleNotFoundError','ImportError','ValueError']);
        let cause;try{const failure=JSON.parse(value.toString('utf8'));if(failure.ok===false&&causes.has(failure.cause))cause=failure.cause;}catch{}
        reject(continuationOracleRefusal('stock-refused',{cause:cause??null,exitCode:Number.isInteger(code)&&code>=0&&code<=255?code:null,signal:signal===null?null:['SIGKILL','SIGTERM','SIGINT','SIGABRT','SIGSEGV','SIGBUS','SIGILL','SIGTRAP'].includes(signal)?signal:'unclassified'}));return;
      }
      resolve(value);
    });
    child.stdin.end(packet);
  });
  let result;try{result=JSON.parse(output.toString('utf8'));}catch{throw continuationOracleRefusal('encoding');}
  return {...admitContinuationOracleResult(result,sha256(Buffer.from(packet))),helperSha256};
}
/** Closed metadata only. No unexpected field can enter retained runner output. */
export function admitContinuationOracleResult(result,packetDigest) {
  const fields=['ok','stock_commit','loaded_library_sha256','packet_sha256','graph_digest','proof_sha256','leader_sha256','follower_sha256',
    'dleag_verified','graph_verified','witness_free','expiry_verified','external_signature_verification','completed_recovery','funding_ready','network'];
  if(!result||typeof result!=='object'||Array.isArray(result)||Object.getPrototypeOf(result)!==Object.prototype)throw continuationOracleRefusal('metadata-shape');
  const descriptors=Object.getOwnPropertyDescriptors(result);
  if(Reflect.ownKeys(result).length!==fields.length||fields.some(key=>!descriptors[key]||!('value' in descriptors[key])))throw continuationOracleRefusal('metadata-fields');
  for(const key of ['loaded_library_sha256','packet_sha256','graph_digest','proof_sha256','leader_sha256','follower_sha256'])
    if(typeof result[key]!=='string'||!/^[0-9a-f]{64}$/.test(result[key]))throw continuationOracleRefusal('metadata-encoding');
  if(result.ok!==true||result.stock_commit!=='277b46b0278f1cc76199f7e847988647a1b36e38'||result.packet_sha256!==packetDigest
    ||result.dleag_verified!==true||result.graph_verified!==true||result.witness_free!==true||result.expiry_verified!==true
    ||result.external_signature_verification!==false||result.completed_recovery!==false||result.funding_ready!==false||result.network!==false)throw continuationOracleRefusal('metadata-scope');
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
export const continuationScenarios=Object.freeze(['complete','completion-expiry','result-expiry','cached-result-expiry','provider','wallet-lock','backend','expired-peer','reservation-unknown','forged-completion','late-completion']);
export async function main(args=process.argv.slice(2)) {
  const options=admitOwnerChild(args), execution=ownerExecutionPlan(options);
  if(process.platform!=='linux')throw new Error('Owner real-browser qualification requires headless Linux.');
  const oracle=options.messaging?await stockPacket(options):undefined;
  const admitted=await artifacts(options.pkg,options.walletPkg);
  const names=new Set(WebAssembly.Module.exports(await WebAssembly.compile(admitted.wasm)).map(v=>v.name));
  admitOwnerExports(names,options);
  await preflightPublicPeer(options,admitted);
  const {script,inputs,syntheticActivation,legacyPolicies}=await bundle(options.pkg,options.walletPkg,admitted,options);
  const {server,origin}=await serve(script,admitted.wasm,admitted.walletWasm),results=[];
  let primaryCaught=false,primary;
  try {
    for(const name of execution.browsers) for(const scenario of execution.scenarios) {
      let result;
      await preserveOwnerRetirement(capture=>withProfile(engine(name),async(context,restart)=>capture(async()=>{
        const continuationPeer=!!options.continuation;
        const publicPeer=needsPublicPeer(options)?await createPublicPeer(admitted,continuationPeer,options.diagnosticBid?CONTINUATION_BID_DIAGNOSTIC:undefined):undefined;
        await withPublicPeerFinalization(publicPeer,async()=>{
        const {page,blocked,phaseTracker}=await pageAt(context,origin,name,publicPeer,continuationPeer);const version=context.browser()?.version()??await page.evaluate(()=>navigator.userAgent);
        console.log(JSON.stringify({engine:name,version,phase:'started',headless:true,artifacts:admitted.manifest}));
        let properties,pendingDiagnostic;
        if(options.recovery){
          let activePage=page,activeTracker=phaseTracker,recoveryStage='registration';let password=randomBytes(32).toString('hex');
          try{
            const expected=admitRecoveryPublic(await bounded(page.evaluate(input=>protocolOwnerFixture.run(input),{password,mode:name==='firefox'&&scenario==='recovery-ready'?'recovery-ready-immediate':scenario}),`${name} recovery registration`,150000));
            const delay=expected.expiredRequired?Math.max(0,expected.originalDeadline*1000-Date.now()+1000):0;
            if(delay>670000)throw new Error('Recovery expiry wait exceeds bound.');
            if(delay){recoveryStage='expiry-wait';await bounded(new Promise(resolve=>setTimeout(resolve,delay)),'real original recovery expiry',671000);}
            recoveryStage='restart';const fresh=await restart();recoveryStage='page-load';const loaded=await pageAt(fresh,origin,name);activePage=loaded.page;activeTracker=loaded.phaseTracker;
            recoveryStage='catalog';
            const catalog=await bounded(loaded.page.evaluate(input=>protocolOwnerFixture.catalog(input),{password,expected}),`${name} recovery catalog integrity`,45000);
            if(!Array.isArray(catalog)||catalog.some(v=>typeof v!=='string'||v.length>240))throw new Error('Catalog property metadata refused.');
            recoveryStage='reopen';const reopened=await bounded(loaded.page.evaluate(input=>protocolOwnerFixture.reopen(input),{password,expected}),`${name} historical recovery`,45000);
            recoveryStage='verify';assert.equal(loaded.blocked(),0,'Historical recovery attempted an unadmitted request.');
            if(!Array.isArray(reopened)||reopened.some(v=>typeof v!=='string'||v.length>240))throw new Error('Historical property metadata refused.');
            properties=[...expected.properties,...catalog,'owned process restart and fresh full synthetic-wallet custody validated exact historical metadata','historical read remains producer-disabled, without network, funding or current-backend selection authority'];
          }catch(error){
            const nodeFailure=recoveryFailureProjection(error,name,recoveryStage);
            const checkpoint=activeTracker.snapshot();let phase=checkpoint.phase,failure;
            try{const value=await bounded(activePage.evaluate(()=>({phase:protocolOwnerFixture.phase(),failure:protocolOwnerFixture.failure()})),'recovery refusal metadata',2000);if(phases.has(value.phase))phase=value.phase;failure=boundedOwnerRefusal(value.failure,value.failure?.elapsedMs);}catch{}
            console.error(JSON.stringify({engine:name,scenario,...checkpoint,phase,result:'failed',recoveryStage,nodeFailure,...(failure?{refusal:failure}:{})}));
            throw new Error('Historical recovery browser property failed; bounded phase retained.');
          }finally{password='';}
        }else try {properties=await ownerCaseDeadline(page.evaluate(packet=>protocolOwnerFixture.run(packet),options.continuation?scenario:oracle),options);
          if(options.diagnosticStorage){pendingDiagnostic=boundedContinuationDiagnostic(await bounded(page.evaluate(()=>protocolOwnerFixture.diagnostic()),'pending-work metadata',2000));if(!pendingDiagnostic?.pendingWork||pendingDiagnostic.pendingWork.phase!=='retired'||pendingDiagnostic.pendingWork.observerFailed)throw new Error('Continuation pending-work observation is unknown.');}
        }
        catch (error) {
          const nodeFailure=ownerFailureProjection(error);
          const checkpoint=phaseTracker.snapshot();let phase=checkpoint.phase;if(phase==='not_started')try {const value=await bounded(page.evaluate(()=>protocolOwnerFixture.phase()),'owner phase',2000);if(phases.has(value))phase=value;}catch{}
          let refusal=boundedOwnerRefusal(undefined,undefined),diagnostic=null;
          try {const value=await bounded(page.evaluate(()=>({failure:protocolOwnerFixture.failure(),diagnostic:protocolOwnerFixture.diagnostic()})),'owner refusal',2000);refusal=boundedOwnerRefusal(value.failure,value.failure?.elapsedMs);diagnostic=boundedContinuationDiagnostic(value.diagnostic);}catch{}
          console.error(JSON.stringify({engine:name,scenario,...checkpoint,phase,result:'failed',nodeFailure,refusal,diagnostic,diagnosticOnly:execution.diagnosticOnly}));throw error;
        }
        const peerVerification=!options.recovery&&options.continuation&&scenario==='complete'&&options.python
          ?await verifyContinuationPublic(await page.evaluate(()=>protocolOwnerFixture.peer()),options):undefined;
        assert.equal(blocked(),0,'Owner fixture attempted an unadmitted request.');
        result={diagnosticOnly:execution.diagnosticOnly,...(options.diagnosticStorage?{diagnostic:pendingDiagnostic}:{}),fullSuiteQualified:false,engine:name,...(scenario?{scenario}:{}),...(peerVerification?{peerVerification}:{}),version,properties,headless:true,actualDisposableWallet:true,actualRustOwnedJournal:true,sameRealm:!publicPeer,ownerWalletSameRealm:true,...(publicPeer?{publicPeer:publicPeer.metadata()}:{}),physicalDurabilityQualified:false,
          automaticDescriptorDiscovery:!!options.recovery,applicationActivation:false,fundingAuthority:false,...(syntheticActivation?{syntheticLedgerActivation:syntheticActivation,leaderPreparationOnly:true}:{}),legacyPolicies,artifacts:admitted.manifest,bundleSha256:sha256(script),sourceInputs:inputs};
        },async()=>{
          assert.deepEqual((await artifacts(options.pkg,options.walletPkg)).manifest,admitted.manifest,'Public peer artifacts changed.');
          if(sha256(await bytes(fileURLToPath(new URL(continuationPeer?'./basicswap-continuation-peer-worker.mjs':'./basicswap-owned-peer-worker.mjs',import.meta.url)),64*1024))!==publicPeer.metadata().workerSourceDigest32)throw peerError('artifact');
        });
        if(result&&publicPeer)result.publicPeer=publicPeer.metadata();
      })));
      results.push(result);console.log(JSON.stringify(result));
    }
    return results;
  }catch(error){primaryCaught=true;primary=error;throw error;}finally {
    try {server.closeAllConnections();await bounded(new Promise(resolve=>server.close(resolve)),'owner server cleanup unknown',5000);}
    catch(error){if(primaryCaught)throw ownerRetirementFailure(primary,error);throw error;}
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args[0] === '--owned-browser-child') {
    const stop = () => { interrupted = true; for(const peer of ownedPublicPeers)void peer.close().catch(()=>{}); for (const context of owned) void bounded(context.close(), 'interrupted cleanup unknown', 5000).catch(() => {}); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    main(args.slice(1)).catch(error => { console.error(JSON.stringify(ownerFailureProjection(error))); process.exitCode = 1; })
      .finally(() => { process.off('SIGINT', stop); process.off('SIGTERM', stop); });
  } else {
    try {
      const options=admit(args); await artifacts(resolve(args[1]),resolve(args[3]));
      await runOwnerChildren(args,options);
    } catch (error) { console.error(error instanceof Error ? error.message : 'Owner runner refused.'); process.exitCode = 1; }
  }
}
