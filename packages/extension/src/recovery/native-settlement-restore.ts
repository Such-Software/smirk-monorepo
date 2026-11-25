/// <reference path="../popup/native-swap-product-config.d.ts" />
/** Dedicated quarantine import or cold historical verification. No ordinary wallet bootstrap. */
import { api, deriveNostrIdentity, requireNostrKeySource, pinBackend, chainProviders, SmirkUtxoProvider, SmirkLwsProvider, readBackendConfig } from '@smirk/core';
import { requestsCreatedArchiveFile, restoreNativeSettlement, closeNativeSettlementRestart, canonicalJson, NATIVE_SETTLEMENT_BACKUP_ALGORITHM,
  utxoProviderGeneration, lwsProviderGeneration, NativeSettlementBackupRefusal, type NativeSettlementRestoreExpected,
  type NativeSettlementRestartRef } from '@smirk/core/internal/wallet-authority';
import { walletWasmArtifactDigest } from '@smirk/wasm';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { storage, walletKeystore } from '../popup/singletons';
import { ensureWasmInit } from '../popup/wasm-init';
import initializeProduct from '../popup/native-swap-product-loader';
import { configuration } from '@smirk/internal/native-swap-product-config';
import { nativeBackupArtifactSource } from '../popup/native-settlement-backup-export';
import { coldCreatedWalletCurrent, probeNativeSettlementRestart,probeNativeSettlementMultiRestart } from '../popup/protocol-owner';

const MAX_ARCHIVE = 32 * 1024 * 1024;
let attempted = false;
type RecoveryPhase = 'import' | 'verify' | 'unavailable';
type RecoveryStage = 'input' | 'environment' | 'platform' | 'target-inventory' | 'wallet-initialize' | 'product-initialize'
  | 'artifact-association' | 'backend-context' | 'saved-backend' | 'header-stage' | 'unlock-admission' | 'unlock'
  | 'archive-version' | 'cold-sign-in' | 'prepare-restore' | 'import' | 'import-result' | 'import-backend' | 'capture-restart' | 'verify' | 'verify-result'
  | 'cleanup-abort' | 'cleanup-restart' | 'cleanup-target' | 'cleanup-wallet' | 'cleanup-pending' | 'cleanup-bytes'
  | 'cleanup-observers' | 'final-exposure' | 'result';
interface RecoveryDiagnostic {
  readonly schema: 1; readonly kind: 'native-settlement-recovery-entry-refusal'; readonly phase: RecoveryPhase;
  readonly stage: RecoveryStage; readonly causeKind: 'entry-guard' | 'core-backup' | 'unknown'; readonly cause: string;
}
const guardFailures = new WeakMap<object, string>(), finalFailures = new WeakMap<object, RecoveryDiagnostic>();
// Fixed source-known Core labels only. Error text, stacks and arbitrary aggregates stay private.
const coreCauses = new Set(['address_book', 'association', 'authentication', 'bounds', 'capacity', 'capture', 'catalog_association', 'catalog_index', 'changed_between_passes', 'ciphertext', 'digest', 'effects', 'encoding', 'encrypted_keystore', 'envelope', 'header', 'integer', 'key_order', 'keystore_missing', 'keystore_presence', 'keystore_undefined', 'latch', 'ledger', 'metadata', 'released_child', 'restart_admission', 'restart_archive_digest', 'restart_authentication_unknown', 'restart_backend', 'restart_backend_changed', 'restart_backend_missing', 'restart_capture_identity', 'restart_catalog_identity', 'restart_child_identity', 'restart_closed', 'restart_completion', 'restart_database_inventory', 'restart_expected_case', 'restart_header', 'restart_inventory_unsupported', 'restart_lease_identity', 'restart_local_schema', 'restart_locks', 'restart_marker', 'restart_marker_missing', 'restart_not_completed', 'restart_observer', 'restart_presence', 'restart_profile_busy', 'restart_reference', 'restart_revoked', 'restart_settlement_identity', 'restart_storage_identity', 'restart_verification_repeated', 'restart_wallet_identity', 'restore_archive_digest', 'restore_backend_occupied', 'restore_backend_readback', 'restore_capture_identity', 'restore_catalog_identity', 'restore_child_identity', 'restore_component_not_written', 'restore_database_unknown_or_occupied', 'restore_expected_case', 'restore_expected_digest', 'restore_expected_schema', 'restore_exposure_revoked', 'restore_header_readback', 'restore_imported_reference', 'restore_incomplete', 'restore_inventory_unsupported', 'restore_keystore_occupied', 'restore_marker_readback', 'restore_observer', 'restore_origin_storage_unknown_or_occupied', 'restore_preparation_unknown', 'restore_prepare_repeated', 'restore_profile_busy', 'restore_reference', 'restore_registration_refused', 'restore_repeated_component', 'restore_result_unknown', 'restore_settlement_identity', 'restore_stage_admission', 'restore_storage_identity', 'restore_target_cold', 'restore_target_identity', 'restore_target_revoked', 'restore_target_wallet', 'restore_unlock_admission', 'restore_unlock_transition', 'restore_wallet_changed', 'restore_wallet_identity', 'retirement', 'schema', 'settlement_association', 'settlement_index', 'source', 'u64', 'wallet_changed', 'wallet_identity']);
class RecoveryRefusal extends Error {
  constructor(cause: string) { super('Dedicated recovery refused.'); guardFailures.set(this, cause); }
}
function diagnostic(error: unknown, phase: RecoveryPhase, stage: RecoveryStage): RecoveryDiagnostic {
  let causeKind: RecoveryDiagnostic['causeKind'] = 'unknown', cause = 'diagnostic-payload-withheld';
  try {
    if (error && typeof error === 'object') {
      const own = guardFailures.get(error);
      if (own) { causeKind = 'entry-guard'; cause = own; }
      else if (Object.getPrototypeOf(error) === NativeSettlementBackupRefusal.prototype) {
        const field = Object.getOwnPropertyDescriptor(error, 'cause');
        if (field && 'value' in field && typeof field.value === 'string' && coreCauses.has(field.value)) {
          causeKind = 'core-backup'; cause = field.value;
        }
      }
    }
  } catch { /* Unknown diagnostics never expose caller properties. */ }
  return Object.freeze({schema: 1, kind: 'native-settlement-recovery-entry-refusal', phase, stage, causeKind, cause});
}
/** Observe only this entry's actual failure identity. Never inspect an arbitrary error graph. */
export function nativeSettlementRecoveryFailure(error: unknown): RecoveryDiagnostic | undefined {
  try {
    if (!error || typeof error !== 'object') return undefined;
    return finalFailures.get(error) ?? (guardFailures.has(error) ? diagnostic(error, 'unavailable', 'input') : undefined);
  } catch { return undefined; }
}
const check = (value: unknown, cause: string): void => { if (!value) throw new RecoveryRefusal(cause); };
const hash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
function data(input: unknown, names: readonly string[]): Record<string, unknown> {
  check(input && typeof input === 'object' && [Object.prototype,null].includes(Object.getPrototypeOf(input)), 'schema');
  const fields = Object.getOwnPropertyDescriptors(input);
  check(Reflect.ownKeys(fields).length === names.length && names.every(name => fields[name] && 'value' in fields[name]!), 'schema');
  return Object.fromEntries(names.map(name => [name,fields[name]!.value]));
}
function expectedCopy(input: unknown): NativeSettlementRestoreExpected {
  const value = data(input,['caseId','descriptorDigest32','source','metadataDigest32','backendUrl','apiStyle']);
  check(hash(value.caseId) && hash(value.descriptorDigest32) && hash(value.metadataDigest32), 'expected');
  const source = data(value.source,['sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId']);
  check(typeof source.sourceCommit40 === 'string' && /^[0-9a-f]{40}$/.test(source.sourceCommit40)
    && ['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'].every(name => hash(source[name]))
    && source.algorithmId === NATIVE_SETTLEMENT_BACKUP_ALGORITHM, 'expected-source');
  check(typeof value.backendUrl === 'string' && value.backendUrl.length <= 2048 && ['flat','namespaced'].includes(value.apiStyle as string), 'expected-backend');
  const url = new URL(value.backendUrl as string);
  check(['http:','https:'].includes(url.protocol) && !url.username && !url.password && !url.hash && !url.search, 'expected-backend');
  return Object.freeze({...value,source:Object.freeze(source)}) as unknown as NativeSettlementRestoreExpected;
}
const empty = (value: unknown): boolean => !!value && typeof value === 'object'
  && [Object.prototype,null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).length === 0;
export interface NativeSettlementRecoveryInput {
  readonly archive: Uint8Array; readonly archiveDigest32: string; readonly password: string; readonly expected: NativeSettlementRestoreExpected; readonly coldChallenge?:Readonly<{file32:string;nonce32:string}>;
}
/** One attempt, phase fixed by the original extension URL, no runtime selector or authority injection. */
export async function runNativeSettlementRecovery(input: NativeSettlementRecoveryInput): Promise<Readonly<Record<string,unknown>>> {
  check(!attempted,'one-attempt'); attempted=true;
  const hasChallenge=requestsCreatedArchiveFile()&&typeof input==='object'&&input!==null&&Object.hasOwn(input,'coldChallenge');
  const fields=data(input,['archive','archiveDigest32','password','expected',...(hasChallenge?['coldChallenge']:[])]);
  check(fields.archive instanceof Uint8Array && fields.archive.buffer instanceof ArrayBuffer && fields.archive.length>0
    && fields.archive.length<=MAX_ARCHIVE && hash(fields.archiveDigest32) && typeof fields.password==='string' && fields.password.length>0 && fields.password.length<=1024,'input');
  const supplied=fields.archive as Uint8Array, archive=new Uint8Array(supplied), digest=fields.archiveDigest32 as string;
  let password=fields.password as string;fields.password=undefined;
  const abort=new AbortController(), pending=new Set<Promise<unknown>>(), cleanup:unknown[]=[];
  let finalExposure:(()=>void)|undefined;
  let clearColdSession:(()=>void)|undefined;
  let target:Awaited<ReturnType<typeof walletKeystore.stageNativeSettlementRestoreHeader>>|undefined;
  let restart:NativeSettlementRestartRef|undefined, importCompleted=false, restartCompleted=false, primary:unknown, caught=false, result:Readonly<Record<string,unknown>>|undefined;
  const start=Date.now(), monoStart=performance.now();let last=start,lastMono=monoStart,externalRevoked=false;
  const href=location.href, url=new URL(href), phase=url.searchParams.get('phase');
  const diagnosticPhase: RecoveryPhase = phase==='import'||phase==='verify'?phase:'unavailable';
  let stage: RecoveryStage='environment', firstDiagnostic: RecoveryDiagnostic|undefined;
  const captureCleanup=(error:unknown, at:RecoveryStage)=>{if(!caught&&!firstDiagnostic)firstDiagnostic=diagnostic(error,diagnosticPhase,at);cleanup.push(error);};
  const revoke=()=>{externalRevoked=true;abort.abort();};
  const hidden=()=>{if(document.visibilityState!=='visible')revoke();};
  const current=()=>{
    const now=Date.now(),mono=performance.now();
    check(!externalRevoked && Number.isSafeInteger(now) && now>=last && now-start<300000 && Number.isFinite(mono)
      && mono>=lastMono && mono-monoStart<300000 && location.href===href && document.visibilityState==='visible' && document.hasFocus(),'revoked');
    last=now;lastMono=mono;
  };
  const run=<T>(job:()=>T|Promise<T>):Promise<T>=>{
    const task=Promise.resolve().then(()=>{current();return job();});pending.add(task);
    void task.then(()=>pending.delete(task),()=>pending.delete(task));return task;
  };
  const timer=setTimeout(revoke,300000);
  try {
    check(url.protocol==='chrome-extension:' && url.host===chrome.runtime.id && url.pathname==='/recovery.html'
      && !url.hash && !url.username && !url.password && url.searchParams.size===1 && (phase==='import'||phase==='verify'),'origin');
    if(hasChallenge)check(phase==='verify','origin');
    current();window.addEventListener('pagehide',revoke);window.addEventListener('blur',revoke);document.addEventListener('visibilitychange',hidden);
    stage='platform';check(configuration.enabled && !!chrome.storage?.local && !!chrome.storage.session && typeof indexedDB.databases==='function'
      && typeof navigator.locks?.query==='function','platform');
    const expected=expectedCopy(fields.expected);
    check(bytesToHex(sha256(archive))===digest,'archive-digest');
    stage='target-inventory';const locks=await run(()=>navigator.locks.query());current();check(locks.held?.length===0 && locks.pending?.length===0,'locks-occupied');
    const session=await run(()=>chrome.storage.session.get(null));current();
    check(empty(session) && sessionStorage.length===0 && localStorage.length===0,'session-occupied');
    const state=await run(()=>walletKeystore.getState());current();
    if(phase==='import') {
      const local=await run(()=>chrome.storage.local.get(null));current();const inventory=await run(()=>indexedDB.databases());current();
      check(state.kind==='empty' && empty(local) && inventory.length===0,'target-occupied');
    } else check(state.kind==='locked','target-not-cold');
    stage='wallet-initialize';await run(()=>ensureWasmInit());current();stage='product-initialize';await run(()=>initializeProduct());current();
    stage='artifact-association';
    const proof=walletWasmArtifactDigest();check(proof.state==='ready','wallet-artifact');
    if(proof.state!=='ready'||!configuration.enabled)throw new RecoveryRefusal('artifact');
    const source=canonicalJson(nativeBackupArtifactSource(configuration.metadata,proof.digest32));
    check(source===canonicalJson(expected.source),'artifact-association');
    stage='backend-context';api.setBaseUrl(expected.backendUrl);api.setWalletApiStyle(expected.apiStyle);
    const ltc=new SmirkUtxoProvider('ltc',api),wow=new SmirkLwsProvider('wow',api);
    chainProviders.setUtxo('ltc',ltc);chainProviders.setLws('wow',wow);
    const epoch=api.getBackendGeneration(),ltcEpoch=utxoProviderGeneration(chainProviders,'ltc'),wowEpoch=lwsProviderGeneration(chainProviders,'wow');
    const routeCurrent=()=>{current();check(api.getBackendGeneration()===epoch && api.getBaseUrl()===expected.backendUrl && api.getWalletApiStyle()===expected.apiStyle
      && chainProviders.utxo('ltc')===ltc && chainProviders.lws('wow')===wow && utxoProviderGeneration(chainProviders,'ltc')===ltcEpoch
      && lwsProviderGeneration(chainProviders,'wow')===wowEpoch,'route-changed');
      if(!configuration.enabled)throw new RecoveryRefusal('artifact-changed');
      const actual=walletWasmArtifactDigest();check(actual.state==='ready' && actual.digest32===proof.digest32
        && canonicalJson(nativeBackupArtifactSource(configuration.metadata,actual.digest32))===source,'artifact-changed');};
    finalExposure=routeCurrent;routeCurrent();
    if(phase==='verify') {stage='saved-backend';const saved=await run(()=>readBackendConfig(storage));routeCurrent();check(saved?.url===expected.backendUrl && saved.apiStyle===expected.apiStyle,'saved-backend');}
    if(phase==='import') {stage='header-stage';target=await run(()=>walletKeystore.stageNativeSettlementRestoreHeader(archive,digest,abort.signal));routeCurrent();}
    stage='unlock-admission';const admission=walletKeystore.captureNativeUnlockAdmission(abort.signal);routeCurrent();
    stage='unlock';const wallet=await run(()=>walletKeystore.unlockForNative(password,admission));password='';routeCurrent();walletKeystore.assertUnlockedWallet(wallet);
    stage='archive-version';const codec=await run(()=>walletKeystore.captureNativeSettlementBackupCodec(wallet));routeCurrent();let version:ReturnType<typeof codec.identifyVersion>|5;
    try{
      try{version=codec.identifyVersion(archive);}
      catch(error){
        if(!(error instanceof NativeSettlementBackupRefusal)||error.cause!=='schema'||!requestsCreatedArchiveFile())throw error;
        // The private reader authenticates the original wallet-bound Created checkpoint before any store import.
        await run(()=>codec.openPreservedCreatedFile(archive));version=5;
      }
      routeCurrent();
    }finally{codec.close();}
    if(hasChallenge)check(version===5&&phase==='verify','archive-digest');
    if(phase==='import') {
      stage='prepare-restore';const ref=await run(()=>version===5?walletKeystore.prepareCreatedArchiveRehearsal(wallet,target!,expected):version>=2?walletKeystore.prepareNativeSettlementMultiRestore(wallet,target!,expected):walletKeystore.prepareNativeSettlementRestore(wallet,target!,expected));routeCurrent();
      stage='import';const imported=await run(()=>restoreNativeSettlement(walletKeystore,wallet,ref));routeCurrent();
      stage='import-result';const value=data(imported,['schema','state','caseId','archiveDigest32','backendIdentity32']);
      check(value.schema===1 && value.state==='imported-awaiting-historical-verification' && value.caseId===expected.caseId
        && value.archiveDigest32===digest && hash(value.backendIdentity32),'import-result');
      stage='import-backend';const saved=await run(()=>readBackendConfig(storage));routeCurrent();check(saved?.url===expected.backendUrl && saved.apiStyle===expected.apiStyle,'import-backend');
      importCompleted=true;result=Object.freeze({...value,kind:version===5?'created-archive-quarantine-import':'native-settlement-ready-archive-recovery',phase,metadataDigest32:expected.metadataDigest32,resourcesRetired:true});
    } else if(version===5&&hasChallenge) {
      stage='capture-restart';
      const challenge=data(fields.coldChallenge,['file32','nonce32']);
      check(challenge.file32===digest&&hash(challenge.nonce32),'archive-digest');
      restart=await run(()=>walletKeystore.captureCreatedArchiveContinuityRestart(wallet,archive,digest,expected,abort.signal,
        {file32:digest,nonce32:challenge.nonce32 as string}));routeCurrent();
      stage='cold-sign-in';
      const authCurrent=()=>{
        routeCurrent();walletKeystore.assertUnlockedWallet(wallet);coldCreatedWalletCurrent(wallet.fingerprint);
        check(!abort.signal.aborted&&walletKeystore.getUnlocked()===wallet,'revoked');
      };
      authCurrent();
      check(!api.getAccessToken(),'cold-session');
      const pin=pinBackend(api),identity=deriveNostrIdentity(requireNostrKeySource(wallet),0);
      try {
        const response=await run(()=>api.nostrLogin(identity,{signal:abort.signal,timeoutMs:10_000,maxResponseBytes:16_384,assertCurrent:authCurrent,
          trackTerminal:terminal=>{pending.add(terminal);void terminal.then(()=>pending.delete(terminal),()=>pending.delete(terminal));}}));
        authCurrent();
        check(!response.error&&typeof response.data?.accessToken==='string'&&response.data.accessToken.length>0&&
          response.data.accessToken.length<=8192&&!api.getAccessToken(),'cold-sign-in');
        pin.installToken(response.data!.accessToken);
        clearColdSession=()=>api.setAccessToken(null);
      } finally {identity.privateKey.fill(0);}
      stage='verify';const verified=await run(()=>probeNativeSettlementMultiRestart(restart!));routeCurrent();restartCompleted=true;
      stage='verify-result';
      check(verified.caseId===expected.caseId&&verified.archiveDigest32===digest&&verified.metadataDigest32===expected.metadataDigest32
        &&verified.initialFundingBindingRefused&&verified.fundingWindowRefused&&verified.resourcesRetired,'verify-result');
      const signer=await run(()=>walletKeystore.captureNativeSettlementBackupCodec(wallet));
      try{const tag=signer.attestCompletedCreatedRestart(restart);routeCurrent();
        result=Object.freeze({kind:'created-cold-archive-verification',archiveDigest32:digest,tag,phase,resourcesRetired:true});}
      finally{signer.close();}
    } else if(version===5) {
      stage='capture-restart';
      const reopened=await run(()=>walletKeystore.reopenCreatedArchiveRehearsal(wallet,archive,digest,expected,abort.signal));routeCurrent();
      stage='verify-result';const value=data(reopened,['kind','archiveDigest32','readyCases','preservedChildren','financialAuthority']);
      check(value.kind==='created-archive-quarantine-reopened'&&value.archiveDigest32===digest&&Number.isSafeInteger(value.readyCases)
        &&(value.readyCases as number)>=3&&value.preservedChildren===1&&value.financialAuthority===false,'verify-result');
      result=Object.freeze({...value,phase,resourcesRetired:true});
    } else {
      stage='capture-restart';restart=await run(()=>version>=2?walletKeystore.captureNativeSettlementMultiRestart(wallet,archive,digest,expected,abort.signal):walletKeystore.captureNativeSettlementRestart(wallet,archive,digest,expected,abort.signal));routeCurrent();
      stage='verify';const verified=await run(()=>version>=2?probeNativeSettlementMultiRestart(restart!):probeNativeSettlementRestart(restart!));routeCurrent();
      stage='verify-result';const value=data(verified,['schema','state','caseId','archiveDigest32','metadataDigest32','initialFundingBindingRefused','fundingWindowRefused','resourcesRetired']);
      check(value.schema===1 && value.state==='historical-readonly-verified' && value.caseId===expected.caseId && value.archiveDigest32===digest
        && value.metadataDigest32===expected.metadataDigest32 && value.initialFundingBindingRefused===true && value.fundingWindowRefused===true && value.resourcesRetired===true,'verify-result');
      restartCompleted=true;result=Object.freeze({...value,kind:'native-settlement-ready-archive-recovery',phase});
    }
  } catch(error) {caught=true;primary=error;firstDiagnostic=diagnostic(error,diagnosticPhase,stage);}
  finally {
    // Deliberate local cancellation does not erase an earlier external revocation.
    const closers: readonly [RecoveryStage,()=>unknown][] = [
      ['cleanup-abort',()=>abort.abort()],['cleanup-restart',()=>restart&&!restartCompleted?closeNativeSettlementRestart(restart):undefined],
      ['cleanup-wallet',()=>clearColdSession?.()],['cleanup-target',()=>target&&!importCompleted?walletKeystore.closeNativeSettlementRestoreTarget(target):undefined],['cleanup-wallet',()=>walletKeystore.lock()],
      ['cleanup-pending',async()=>{await Promise.allSettled([...pending]);}],['cleanup-bytes',()=>{archive.fill(0);supplied.fill(0);password='';}]];
    for(const [at,close] of closers)try{await close();}catch(error){captureCleanup(error,at);}
    // Keep revocation observers and the immutable timer live through every owned terminal.
    try{(finalExposure??current)();}catch(error){if(!caught){caught=true;primary=error;firstDiagnostic??=diagnostic(error,diagnosticPhase,'final-exposure');}}
    for(const detach of [()=>clearTimeout(timer),()=>window.removeEventListener('pagehide',revoke),()=>window.removeEventListener('blur',revoke),
      ()=>document.removeEventListener('visibilitychange',hidden)])try{detach();}catch(error){captureCleanup(error,'cleanup-observers');}
  }
  try{(finalExposure??current)();}catch(error){if(!caught){caught=true;primary=error;firstDiagnostic??=diagnostic(error,diagnosticPhase,'final-exposure');}}

  if(caught||cleanup.length) {
    const failure=new AggregateError([...(caught?[primary]:[]),...cleanup],'Recovery refused or retirement unknown; retain quarantine.');
    finalFailures.set(failure,firstDiagnostic??diagnostic(undefined,diagnosticPhase,'result'));throw failure;
  }
  check(result,'result-missing');return result!;
}
