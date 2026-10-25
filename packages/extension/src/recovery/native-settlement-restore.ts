/// <reference path="../popup/native-swap-product-config.d.ts" />
/** Dedicated quarantine import or cold historical verification. No ordinary wallet bootstrap. */
import { api, chainProviders, SmirkUtxoProvider, SmirkLwsProvider, readBackendConfig } from '@smirk/core';
import { restoreNativeSettlement, closeNativeSettlementRestart, canonicalJson, NATIVE_SETTLEMENT_BACKUP_ALGORITHM,
  utxoProviderGeneration, lwsProviderGeneration, type NativeSettlementRestoreExpected,
  type NativeSettlementRestartRef } from '@smirk/core/internal/wallet-authority';
import { walletWasmArtifactDigest } from '@smirk/wasm';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { storage, walletKeystore } from '../popup/singletons';
import { ensureWasmInit } from '../popup/wasm-init';
import initializeProduct from '../popup/native-swap-product-loader';
import { configuration } from '@smirk/internal/native-swap-product-config';
import { nativeBackupArtifactSource } from '../popup/native-settlement-backup-export';
import { probeNativeSettlementRestart } from '../popup/protocol-owner';

const MAX_ARCHIVE = 32 * 1024 * 1024;
let attempted = false;
class RecoveryRefusal extends Error { constructor(readonly cause: string) { super('Dedicated recovery refused: ' + cause + '.'); } }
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
  readonly archive: Uint8Array; readonly archiveDigest32: string; readonly password: string; readonly expected: NativeSettlementRestoreExpected;
}
/** One attempt, phase fixed by the original extension URL, no runtime selector or authority injection. */
export async function runNativeSettlementRecovery(input: NativeSettlementRecoveryInput): Promise<Readonly<Record<string,unknown>>> {
  check(!attempted,'one-attempt'); attempted=true;
  const fields=data(input,['archive','archiveDigest32','password','expected']);
  check(fields.archive instanceof Uint8Array && fields.archive.buffer instanceof ArrayBuffer && fields.archive.length>0
    && fields.archive.length<=MAX_ARCHIVE && hash(fields.archiveDigest32) && typeof fields.password==='string' && fields.password.length>0 && fields.password.length<=1024,'input');
  const supplied=fields.archive as Uint8Array, archive=new Uint8Array(supplied), digest=fields.archiveDigest32 as string;
  let password=fields.password as string;fields.password=undefined;
  const abort=new AbortController(), pending=new Set<Promise<unknown>>(), cleanup:unknown[]=[];
  let finalExposure:(()=>void)|undefined;
  let target:Awaited<ReturnType<typeof walletKeystore.stageNativeSettlementRestoreHeader>>|undefined;
  let restart:NativeSettlementRestartRef|undefined, importCompleted=false, restartCompleted=false, primary:unknown, caught=false, result:Readonly<Record<string,unknown>>|undefined;
  const start=Date.now(), monoStart=performance.now();let last=start,lastMono=monoStart,externalRevoked=false;
  const href=location.href, url=new URL(href), phase=url.searchParams.get('phase');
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
    current();window.addEventListener('pagehide',revoke);window.addEventListener('blur',revoke);document.addEventListener('visibilitychange',hidden);
    check(configuration.enabled && !!chrome.storage?.local && !!chrome.storage.session && typeof indexedDB.databases==='function'
      && typeof navigator.locks?.query==='function','platform');
    const expected=expectedCopy(fields.expected);
    check(bytesToHex(sha256(archive))===digest,'archive-digest');
    const locks=await run(()=>navigator.locks.query());current();check(locks.held?.length===0 && locks.pending?.length===0,'locks-occupied');
    const session=await run(()=>chrome.storage.session.get(null));current();
    check(empty(session) && sessionStorage.length===0 && localStorage.length===0,'session-occupied');
    const state=await run(()=>walletKeystore.getState());current();
    if(phase==='import') {
      const local=await run(()=>chrome.storage.local.get(null));current();const inventory=await run(()=>indexedDB.databases());current();
      check(state.kind==='empty' && empty(local) && inventory.length===0,'target-occupied');
    } else check(state.kind==='locked','target-not-cold');
    await run(()=>ensureWasmInit());current();await run(()=>initializeProduct());current();
    const proof=walletWasmArtifactDigest();check(proof.state==='ready','wallet-artifact');
    if(proof.state!=='ready'||!configuration.enabled)throw new RecoveryRefusal('artifact');
    const source=canonicalJson(nativeBackupArtifactSource(configuration.metadata,proof.digest32));
    check(source===canonicalJson(expected.source),'artifact-association');
    api.setBaseUrl(expected.backendUrl);api.setWalletApiStyle(expected.apiStyle);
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
    if(phase==='verify') {const saved=await run(()=>readBackendConfig(storage));routeCurrent();check(saved?.url===expected.backendUrl && saved.apiStyle===expected.apiStyle,'saved-backend');}
    if(phase==='import') {target=await run(()=>walletKeystore.stageNativeSettlementRestoreHeader(archive,digest,abort.signal));routeCurrent();}
    const admission=walletKeystore.captureNativeUnlockAdmission(abort.signal);routeCurrent();
    const wallet=await run(()=>walletKeystore.unlockForNative(password,admission));password='';routeCurrent();walletKeystore.assertUnlockedWallet(wallet);
    if(phase==='import') {
      const ref=await run(()=>walletKeystore.prepareNativeSettlementRestore(wallet,target!,expected));routeCurrent();
      const imported=await run(()=>restoreNativeSettlement(walletKeystore,wallet,ref));routeCurrent();
      const value=data(imported,['schema','state','caseId','archiveDigest32','backendIdentity32']);
      check(value.schema===1 && value.state==='imported-awaiting-historical-verification' && value.caseId===expected.caseId
        && value.archiveDigest32===digest && hash(value.backendIdentity32),'import-result');
      const saved=await run(()=>readBackendConfig(storage));routeCurrent();check(saved?.url===expected.backendUrl && saved.apiStyle===expected.apiStyle,'import-backend');
      importCompleted=true;result=Object.freeze({...value,kind:'native-settlement-ready-archive-recovery',phase,metadataDigest32:expected.metadataDigest32,resourcesRetired:true});
    } else {
      restart=await run(()=>walletKeystore.captureNativeSettlementRestart(wallet,archive,digest,expected,abort.signal));routeCurrent();
      const verified=await run(()=>probeNativeSettlementRestart(restart!));routeCurrent();
      const value=data(verified,['schema','state','caseId','archiveDigest32','metadataDigest32','initialFundingBindingRefused','fundingWindowRefused','resourcesRetired']);
      check(value.schema===1 && value.state==='historical-readonly-verified' && value.caseId===expected.caseId && value.archiveDigest32===digest
        && value.metadataDigest32===expected.metadataDigest32 && value.initialFundingBindingRefused===true && value.fundingWindowRefused===true && value.resourcesRetired===true,'verify-result');
      restartCompleted=true;result=Object.freeze({...value,kind:'native-settlement-ready-archive-recovery',phase});
    }
  } catch(error) {caught=true;primary=error;}
  finally {
    // Deliberate local cancellation does not erase an earlier external revocation.
    for(const close of [()=>abort.abort(),()=>restart&&!restartCompleted?closeNativeSettlementRestart(restart):undefined,
      ()=>target&&!importCompleted?walletKeystore.closeNativeSettlementRestoreTarget(target):undefined,()=>walletKeystore.lock(),async()=>{await Promise.allSettled([...pending]);},
      ()=>{archive.fill(0);supplied.fill(0);password='';}])try{await close();}catch(error){cleanup.push(error);}
    // Keep revocation observers and the immutable timer live through every owned terminal.
    try{(finalExposure??current)();}catch(error){if(!caught){caught=true;primary=error;}}
    for(const detach of [()=>clearTimeout(timer),()=>window.removeEventListener('pagehide',revoke),()=>window.removeEventListener('blur',revoke),
      ()=>document.removeEventListener('visibilitychange',hidden)])try{detach();}catch(error){cleanup.push(error);}
  }
  try{(finalExposure??current)();}catch(error){if(!caught){caught=true;primary=error;}}

  if(caught||cleanup.length)throw new AggregateError([...(caught?[primary]:[]),...cleanup],'Recovery refused or retirement unknown; retain quarantine.');
  check(result,'result-missing');return result!;
}
