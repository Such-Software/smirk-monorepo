/// <reference path="../../extension/src/popup/protocol-owner-wasm.d.ts" />
/// <reference path="../../extension/src/popup/native-swap-product-config.d.ts" />
/** One synthetic original-maker export. Decoded components never leave this module; only the explicit recovery entry transfers ciphertext. */
import type { NativeSettlementRestoreExpected } from '../../core/dist/swaps/basicswap/settlement-restore.js';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from '../../core/dist/swaps/basicswap/settlement-backup-format.js';
import { NativeSettlementBackupRefusal } from '../../core/dist/swaps/basicswap/settlement-backup.js';
import { authoritativeChromeStorage } from './authoritative-chrome-storage';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import type { NativeMakerCoordinator } from '../../extension/src/popup/native-maker-coordinator';
import type { OwnedSettlementHandle } from '../../extension/src/popup/protocol-owner';
import type { NativeSettlementBackupBundle } from '@smirk/core/internal/wallet-authority';
import { settlementCaseId } from '../../core/dist/swaps/basicswap/settlement-record.js';

const backupRefusalLabels = ["address_book", "association", "authentication", "bounds", "capacity", "capture", "catalog_association", "catalog_index", "changed_between_passes", "ciphertext", "digest", "effects", "encoding", "encrypted_keystore", "envelope", "header", "integer", "key_order", "keystore_missing", "keystore_presence", "keystore_undefined", "latch", "ledger", "metadata", "released_child", "retirement", "schema", "settlement_association", "settlement_index", "source", "u64", "wallet_changed", "wallet_identity"] as const;
const backupRefusalCauses = new Set<string>(backupRefusalLabels);
const fixtureGuardLabels = ["accept-count", "archive-association", "archive-bounds", "archive-source", "bid-missing", "closed-input", "confirmation-action-mismatch", "confirmation-bypassed", "confirmation-missing", "connect-missing", "event-bound", "financial-effect", "fixed-loopback-input", "fixture-route-refused", "metadata-changed", "msg3-missing", "not-prefunding", "one-attempt-only", "password-action-mismatch", "password-bypassed", "password-missing", "password-not-ready", "password-not-terminal", "peer-unavailable", "product-unadmitted", "relay-not-acknowledged", "reservation-not-unsigned", "summary-missing", "synthetic-timing-clock", "synthetic-timing-expiry", "unexpected-confirmation", "wallet-changed", "wallet-headroom", "wallet-untracked", "handoff-unavailable", "saved-file-control", "saved-file-phase", "saved-file-trust", "saved-file-blur", "saved-file-verification", "saved-file-funding-refusal", "saved-file-continuity-refusal", "saved-file-owner-retired", "saved-file-reservation", "signed-intent", "signed-intent-readback", "signed-intent-source", "signed-intent-retry"] as const;
type FixtureGuard = typeof fixtureGuardLabels[number];
const fixtureGuardCauses = new Set<string>(fixtureGuardLabels);
const fixtureFailures = new WeakMap<object, FixtureGuard>();
const savedFileRefusals = new WeakMap<object,Readonly<{cause:string;causeDigest32:string|null}>>();
function savedFileFixtureFailure(caught:boolean,primary:unknown,cleanup:readonly unknown[]):AggregateError {
  const failure=new AggregateError([...(caught?[primary]:[]),...cleanup],'Saved-file fixture or retirement refused.');
  savedFileRefusals.set(failure,projectReadyBackupRefusal(caught?primary:cleanup[0]));return failure;
}
const check = (value: unknown, cause: FixtureGuard): void => {
  if (!value) { const failure = new Error('Fixed ready backup fixture guard refused.'); fixtureFailures.set(failure,cause); throw failure; }
};
let attempted = false, phase = 'not-started', lastCause = 'none',controlOrigin='';
let lastCauseDigest32: string | null = null;
const ownerCauses = new Set(['arguments', 'backend', 'wallet', 'clock', 'foreground', 'capability', 'password', 'canceled', 'busy', 'storage', 'retirement', 'artifact', 'height', 'fee', 'origin', 'deadline', 'destination']);
export const diagnostic = (): Readonly<{phase:string;cause:string;causeDigest32:string|null}> => Object.freeze({phase,cause:lastCause,causeDigest32:lastCauseDigest32});
/** Only fixed labels or a bounded native receipt cause digest may cross the fixture boundary. */
export function projectReadyBackupRefusal(error: unknown): Readonly<{cause:string;causeDigest32:string|null}> {
  const unknown = Object.freeze({cause:'unknown-refusal',causeDigest32:null});
  try {
    if (!error || typeof error !== 'object') return unknown;
    const saved=savedFileRefusals.get(error);if(saved)return saved;
    const branded = fixtureFailures.get(error);
    if (branded !== undefined && fixtureGuardCauses.has(branded)) return Object.freeze({cause:'fixture-guard:'+branded,causeDigest32:null});
    const fields = Object.getOwnPropertyDescriptors(error), cause = fields.cause;
    if (!cause || !Object.hasOwn(cause, 'value') || typeof cause.value !== 'string') return unknown;
    if (Object.getPrototypeOf(error) === NativeSettlementBackupRefusal.prototype && backupRefusalCauses.has(cause.value))
      return Object.freeze({cause:'backup-record:'+cause.value,causeDigest32:null});
    if (ownerCauses.has(cause.value)) return Object.freeze({cause:cause.value,causeDigest32:null});
    const names = ['schema','kind','cause','notWritten','operation'];
    if (![Object.prototype,null].includes(Object.getPrototypeOf(error)) || Reflect.ownKeys(fields).length !== names.length
      || names.some(name => !fields[name] || !Object.hasOwn(fields[name]!, 'value'))
      || fields.schema!.value !== 1 || fields.kind!.value !== 'Refused' || fields.notWritten!.value !== null || fields.operation!.value !== 0n
      || cause.value.length === 0 || cause.value.length > 256 || /[^\x20-\x7e]/.test(cause.value)) return unknown;
    return Object.freeze({cause:'native-peer-refused',causeDigest32:bytesToHex(sha256(new TextEncoder().encode('Smirk/e2e/ready-backup/native-peer-cause/v1\0'+cause.value)))});
  } catch { return unknown; }
}
export const currentPhase = (): string => phase;
/** Case records use the wallet store namespace; the native protocol namespace is separate. */
export function assertReadyBackupCaseIdentity(bundle: NativeSettlementBackupBundle): void {
  check(bundle.selected.caseId === settlementCaseId(bundle.components.settlement.namespace32, bundle.selected.descriptorJson), 'archive-association');
}
const wait = async (predicate: () => boolean, signal: AbortSignal, cause: FixtureGuard): Promise<void> => {
  const deadline = performance.now() + 20_000;
  while (!predicate()) { check(!signal.aborted && performance.now() < deadline, cause); await new Promise(resolve => setTimeout(resolve, 5)); }
};
const controls = ['protocol-owner-confirm', 'protocol-messaging-confirm', 'protocol-stage-confirm', 'protocol-leader-confirm', 'settlement-approve'];
interface Prompt { control: string; title: string; passwordDescription: string }
/** Observe rejection immediately, cancel prompt waits, and never interact with a busy verifier twice. */
export async function approveReadyBackupOperation<T>(work: Promise<T>, password: string, prompts: readonly Prompt[]): Promise<T> {
  const stopped = new AbortController(); let rejected = false, failure: unknown, settled = false;
  void work.then(() => { settled = true; }, error => { rejected = true; failure = error; settled = true; stopped.abort(); });
  try {
    for (const prompt of prompts) {
      await wait(() => !!document.querySelector(`[data-testid="${prompt.control}"]`) || settled, stopped.signal, 'confirmation-missing');
      if (rejected) throw failure; check(!settled, 'confirmation-bypassed');
      const present = controls.filter(id => document.querySelector(`[data-testid="${id}"]`));
      check(present.length === 1 && present[0] === prompt.control, 'unexpected-confirmation');
      const button = document.querySelector<HTMLButtonElement>(`[data-testid="${prompt.control}"]`)!;
      check(button.closest('[role="dialog"]')?.querySelector('h2')?.textContent === prompt.title, 'confirmation-action-mismatch'); button.click();
      await wait(() => !!document.querySelector('[data-testid="operation-password"]') || settled, stopped.signal, 'password-missing');
      if (rejected) throw failure; check(!settled, 'password-bypassed');
      const input = document.querySelector<HTMLInputElement>('[data-testid="operation-password"]')!;
      check(!input.disabled && input.closest('form')?.querySelector('p')?.textContent === prompt.passwordDescription, 'password-action-mismatch');
      input.value = password; input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 0));
      if (rejected) throw failure; check(!settled, 'password-bypassed');
      const confirm = document.querySelector<HTMLButtonElement>('[data-testid="operation-password-confirm"]'); check(confirm && !confirm.disabled, 'password-not-ready'); confirm!.click();
      await wait(() => !document.querySelector('[data-testid="operation-password"]') || settled, stopped.signal, 'password-not-terminal');
      if (rejected) throw failure;
    }
    return await work;
  } finally { stopped.abort(); }
}
/** Public synthetic setup only: preserve the real wallet cap and native materialization headroom. */
export function readyBackupSyntheticTiming(nowSeconds: number, walletExpiresAtMs?: number): Readonly<{deadline:number;timeValid:number}> {
  check(Number.isSafeInteger(nowSeconds) && nowSeconds >= 0 && nowSeconds <= Math.floor(Number.MAX_SAFE_INTEGER / 1000) - 1800, 'synthetic-timing-clock');
  check(walletExpiresAtMs === undefined || Number.isSafeInteger(walletExpiresAtMs) && walletExpiresAtMs > 0, 'synthetic-timing-expiry');
  const deadline = Math.min(nowSeconds + 1800, walletExpiresAtMs === undefined ? nowSeconds + 1800 : Math.floor(walletExpiresAtMs / 1000));
  const remaining = deadline - nowSeconds;
  check(remaining >= 840, 'wallet-headroom');
  return Object.freeze({deadline,timeValid:Math.min(1200,remaining-120)});
}
function platform(): void {
  const listeners = new Set<(changes: Record<string, unknown>, area: string) => void>();
  const emit = (keys: string[], area: string) => { for (const fn of [...listeners]) fn(Object.fromEntries(keys.map(key => [key, {}])), area); };
  const local = authoritativeChromeStorage('smirk-ready-backup-e2e-local-v1', keys => emit(keys, 'local')).area;
  const ram = new Map<string, unknown>();
  const session = { async get(key: string) { return ram.has(key) ? { [key]: structuredClone(ram.get(key)) } : {}; },
    async set(values: Record<string, unknown>) { for (const [key, value] of Object.entries(values)) ram.set(key, structuredClone(value)); emit(Object.keys(values), 'session'); },
    async remove(key: string) { ram.delete(key); emit([key], 'session'); } };
  Object.assign(globalThis, { chrome: { runtime: { getURL: (path: string) => new URL('/' + path, location.origin).href },
    storage: { local, session, onChanged: { addListener: (fn: never) => listeners.add(fn), removeListener: (fn: never) => listeners.delete(fn) } } } });
}
async function request(path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(controlOrigin?new URL(path,controlOrigin).href:path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
  check(response.ok, 'fixture-route-refused'); return response.json();
}
async function events(): Promise<Uint8Array[]> {
  const values = await request('/fixture/events'); check(Array.isArray(values) && values.length <= 16, 'event-bound');
  return (values as string[]).map(value => { check(typeof value === 'string' && value.length <= 72 * 1024, 'event-bound'); return new TextEncoder().encode(value); });
}
async function incoming(wires: readonly Uint8Array[]): Promise<void> {
  await request('/fixture/incoming', { events: wires.map(wire => new TextDecoder('utf-8', { fatal: true }).decode(wire)) });
}
function wipe(value: unknown): void { if (value instanceof Uint8Array) value.fill(0); else if (value && typeof value === 'object') for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) if ('value' in descriptor) wipe(descriptor.value); }
const stage = (title: string, passwordDescription: string): Prompt => ({ control: 'protocol-stage-confirm', title, passwordDescription });
export interface ReadyBackupSummary {
  schema: 1; kind: 'synthetic-ready-backup'; state: 'authenticated-prefunding-export'; archiveDigest32: string; archiveBytes: number;
  metadataDigest32: string; descriptorDigest32: string; productWasmDigest32: string; walletWasmDigest32: string;
  originalProduct: true; firstWatchAcknowledged: true; archiveAuthenticated: true; unsignedReservation: true;
  observedWalletFundingSigns: 0; forbiddenFinancialRequests: 0; privilegedChromeStorage: false;
}
type ReadyBackupInput = { password: string; relay: string; backend: string };
export function runReadyBackup(input: ReadyBackupInput): Promise<ReadyBackupSummary> { return produceReadyBackup(input, false); }
export function runReadyBackupRecovery(input: ReadyBackupInput): Promise<ReadyBackupSummary> { return produceReadyBackup(input, true); }
async function handoffReadyBackupRecovery(archive: Uint8Array, archiveDigest32: string, expected: NativeSettlementRestoreExpected): Promise<void> {
  const binding = Object.getOwnPropertyDescriptor(globalThis, '__smirkReadyBackupRecovery');
  check(binding && 'value' in binding && typeof binding.value === 'function', 'handoff-unavailable');
  const serialized = Array.from(archive);
  try { await binding!.value({ archive: serialized, archiveDigest32, expected }); }
  finally { serialized.fill(0); }
}
export interface ReadyBackupSavedFileSummary {
  schema: 1; kind: 'synthetic-ready-backup-saved-file'; state: 'authenticated-prefunding-saved-file'; platform: 'browser';
  metadataDigest32: string; descriptorDigest32: string; productWasmDigest32: string; walletWasmDigest32: string;
  originalProduct: true; originalHandle: true; firstWatchAcknowledged: true; fileFlowVerified: true; unsignedReservation: true;
  trustedBlurObserved: true; pendingFileObserved: true; sameMakerResumed: true; canonicalFundingRefused: true;
  observedWalletFundingSigns: 0; forbiddenFinancialRequests: 0; privilegedChromeStorage: false;
}
export function runReadyBackupSavedFile(input: ReadyBackupInput): Promise<ReadyBackupSavedFileSummary> { return produceReadyBackup(input, false, true); }
export interface ReadyBackupContinuitySummary extends Omit<ReadyBackupSavedFileSummary,'kind'|'state'> {
  kind:'synthetic-ready-backup-fundless-continuity';state:'validated-final-release-refusal';
  continuityValidated:true;bindingConsumed:true;releaseGranted:false;releaseStage:'release-table';ownerRetired:true;postCheckUnsignedReservation:true;
}
export function runReadyBackupSavedFileContinuity(input:ReadyBackupInput):Promise<ReadyBackupContinuitySummary>{return produceReadyBackup(input,false,true,true);}
export interface NativeLeaderPostsignSummary {
  readonly schema:1;readonly kind:'synthetic-native-leader-postsign';readonly state:'retained-unknown-intent';
  readonly caseId:string;readonly session32:string;readonly graphDigest32:string;readonly capsuleDigest32:string;
  readonly operation32:string;readonly txid32:string;readonly wireDigest32:string;readonly descriptorDigest32:string;
  readonly productWasmDigest32:string;readonly walletWasmDigest32:string;readonly signedOnce:true;
  readonly intentReadbackBeforePost:true;readonly fileFlowVerified:true;readonly trustedBlurObserved:true;readonly sameMakerResumed:true;
  readonly trace:readonly string[];readonly privilegedChromeStorage:true;
}
export function runNativeLeaderPostsignQualification(input:ReadyBackupInput):Promise<NativeLeaderPostsignSummary>{return produceReadyBackup(input,false,true,false,true);}
export function runOrdinaryLeaderQualification(input:ReadyBackupInput):Promise<NativeLeaderPostsignSummary>{return produceReadyBackup(input,false,true,false,true,true);}
async function privateFundingIntent(keystore:import('../../core/dist/keystore.js').WalletKeystore,wallet:import('../../core/dist/keystore.js').UnlockedWallet,operation32:string){
  const {LTC_LEDGER_DB}=await import('../../core/dist/payments/utxo-spend-ledger.js');const codec=await keystore.captureLtcLedgerCodec(wallet);codec.assertCurrent();
  const database=await new Promise<IDBDatabase>((yes,no)=>{const request=indexedDB.open(LTC_LEDGER_DB,1);request.onupgradeneeded=()=>{request.transaction?.abort();no(new Error('Existing signed ledger required.'));};request.onerror=()=>no(new Error('Signed ledger open refused.'));request.onsuccess=()=>yes(request.result);});
  try{const envelope=await new Promise<unknown>((yes,no)=>{const tx=database.transaction('wallets','readonly');let value:unknown;const request=tx.objectStore('wallets').get(codec.namespace);request.onsuccess=()=>{value=request.result;};tx.onabort=()=>no(new Error('Signed ledger read aborted.'));tx.onerror=()=>{};tx.oncomplete=()=>yes(value);});codec.assertCurrent();
    const {validateLtcLedgerEnvelope}=await import('../../core/dist/payments/utxo-spend-ledger.js');const snapshot=codec.open(validateLtcLedgerEnvelope(envelope,codec.namespace));codec.assertCurrent();
    const row=snapshot.operations.find(row=>row.id===operation32);check(row&&row.protocol&&row.funding&&row.attempted&&row.wire&&row.txid&&row.wireDigest&&['Unknown','ExactBroadcastIntent','Submitted'].includes(row.state),'signed-intent-readback');
    return row!;
  }finally{database.close();}
}
/** Separate-process historical retry accepts comparison identity only, never wire or authoring authority. */
export function retryOrdinaryLeaderQualification(input:{password:string;expected:NativeLeaderPostsignSummary}){return retryNativeLeaderPostsignQualification(input,true);}
export async function retryNativeLeaderPostsignQualification(input:{password:string;expected:NativeLeaderPostsignSummary},ordinary=false):Promise<Readonly<{schema:1;kind:'synthetic-native-leader-exact-retry';txid32:string;wireDigest32:string;noSigning:true;historicalFundingRefused:true;privilegedChromeStorage:true}>>{
  check(!attempted,'one-attempt-only');attempted=true;const {currentNativeLeaderFundingQualification}=await import('../../core/dist/internal/native-leader-funding-qualification.js');const q=ordinary?{origin:'http://127.0.0.1:39571'}:currentNativeLeaderFundingQualification();controlOrigin=q.origin;
  if(ordinary){const policy=await import('../../extension/src/popup/native-ordinary-leader-admission');check(policy.currentOrdinaryLeaderAdmission()===null&&policy.currentHistoricalLeaderSupport()!==null,'signed-intent-source');}
  check(input&&Reflect.ownKeys(input).length===2&&typeof input.password==='string'&&/^[0-9a-f]{64}$/.test(input.password)&&input.expected?.kind==='synthetic-native-leader-postsign','closed-input');
  const {ensureWasmInit}=await import('../../extension/src/popup/wasm-init');await ensureWasmInit();
  const {storage,walletKeystore}=await import('../../extension/src/popup/singletons');const {api,chainProviders,SmirkUtxoProvider,SmirkLwsProvider,readBackendConfig,applyBackendConfig}=await import('@smirk/core');
  const saved=await readBackendConfig(storage);check(saved&&saved.url===q.origin+'/api/v1'&&saved.apiStyle==='namespaced','signed-intent-source');applyBackendConfig(saved!);chainProviders.setUtxo('ltc',new SmirkUtxoProvider('ltc',api));chainProviders.setLws('wow',new SmirkLwsProvider('wow',api));
  const {openNativeSettlement,listNativeSettlements}=await import('../../extension/src/popup/protocol-owner');const {Transaction}=await import('@scure/btc-signer');const original=Transaction.prototype.signIdx;let signs=0;Transaction.prototype.signIdx=function(...args:Parameters<typeof original>){signs++;return original.apply(this,args);};
  let handle:OwnedSettlementHandle|undefined,manager:import('../../extension/src/popup/native-swap-session').NativeSwapSession|undefined;const controller=new AbortController();const prompts=(title:string,passwordDescription:string):Prompt[]=>[{control:'settlement-approve',title,passwordDescription}];
  let caught=false,primary:unknown,result:Readonly<{schema:1;kind:'synthetic-native-leader-exact-retry';txid32:string;wireDigest32:string;noSigning:true;historicalFundingRefused:true;privilegedChromeStorage:true}>|undefined;const cleanup:unknown[]=[];
  try{phase='restart-unlock';const wallet=await walletKeystore.unlock(input.password);check((await listNativeSettlements()).includes(input.expected.caseId),'signed-intent-source');
    const relays=[q.origin.replace('http:','ws:')+'/relay'];
    phase='restart-open';
    if(ordinary){
      const {NativeSwapSession}=await import('../../extension/src/popup/native-swap-session');manager=new NativeSwapSession(wallet);
      await manager.loadRecoveries();
      await approveReadyBackupOperation(manager.openRecovery(input.expected.caseId,relays),input.password,prompts('Resume saved P2P swap','Open the saved P2P swap recovery data.'));
    }else handle=await approveReadyBackupOperation(openNativeSettlement(input.expected.caseId,relays,controller.signal),input.password,prompts('Resume saved P2P swap','Open the saved P2P swap recovery data.'));
    const view=manager?.view();const metadata=view?.settlement.state==='ready'?view.settlement.value:handle?JSON.parse(handle.metadata())as{session32:string;graphDigest32:string;capsuleDigest32:string}:undefined;
    check(metadata?.session32===input.expected.session32&&metadata.graphDigest32===input.expected.graphDigest32&&metadata.capsuleDigest32===input.expected.capsuleDigest32,'signed-intent-source');
    phase='restart-readback';const before=await privateFundingIntent(walletKeystore,wallet,input.expected.operation32);check(before.txid===input.expected.txid32&&before.wireDigest===input.expected.wireDigest32,'signed-intent-readback');
    phase='restart-retry';let retry:{ok:boolean;txid?:string};
    if(manager){
      const {makerSettlementContext}=await import('../../extension/src/popup/native-maker-settlement-policy');
      const current=manager.view();if(current.settlement.state!=='ready')throw new Error('Cold settlement unavailable.');
      const context=makerSettlementContext(current.scopeKey,current.revision,current.settlement.value);
      check(current.availability.state==='unavailable'&&current.settlementActions.includes('retry-funding-intent')&&!current.settlementActions.includes('fund-lock'),'signed-intent-source');
      let fundingRefused=false;try{await manager.requestSettlement({action:'fund-lock'},context);}catch{fundingRefused=true;}
      let staleRefused=false;try{await manager.requestSettlement({action:'retry-funding-intent'},{...context,revision:context.revision+1});}catch{staleRefused=true;}
      check(fundingRefused&&staleRefused&&signs===0&&!document.querySelector('[data-testid="settlement-approve"]'),'signed-intent-source');
      await approveReadyBackupOperation(manager.requestSettlement({action:'retry-funding-intent'},context),input.password,prompts('Retry saved funding transaction','Retry only the saved funding transaction.'));
      retry={ok:true,txid:input.expected.txid32};
    }else{
      let refused=false;try{await handle!.fundLock();}catch{refused=true;}check(refused,'signed-intent-source');
      retry=await approveReadyBackupOperation(handle!.retryFundingIntent(),input.password,prompts('Retry saved funding transaction','Retry only the saved funding transaction.'));
    }
    check(retry.ok&&retry.txid===input.expected.txid32,'signed-intent-retry');
    phase='restart-final';const after=await privateFundingIntent(walletKeystore,wallet,input.expected.operation32);check(after.wire===before.wire&&after.txid===before.txid&&after.wireDigest===before.wireDigest&&after.state==='Submitted'&&signs===0,'signed-intent-retry');
    if(manager){
      const {makerSettlementContext}=await import('../../extension/src/popup/native-maker-settlement-policy');const current=manager.view();
      if(current.settlement.state!=='ready')throw new Error('Cold settlement unavailable.');
      const context=makerSettlementContext(current.scopeKey,current.revision,current.settlement.value);
      applyBackendConfig({url:q.origin+'/unselected',apiStyle:'namespaced'});
      let backendRefused=false;try{await manager.requestSettlement({action:'retry-funding-intent'},context);}catch{backendRefused=true;}
      check(backendRefused&&signs===0&&!document.querySelector('[data-testid="settlement-approve"]'),'signed-intent-source');
    }
    result=Object.freeze({schema:1,kind:'synthetic-native-leader-exact-retry',txid32:input.expected.txid32,wireDigest32:input.expected.wireDigest32,noSigning:true,historicalFundingRefused:true,privilegedChromeStorage:true});
  }catch(error){caught=true;primary=error;const projected=projectReadyBackupRefusal(error);lastCause=projected.cause;lastCauseDigest32=projected.causeDigest32;}finally{for(const close of[()=>controller.abort(),()=>manager?.close(),()=>handle?.close(),()=>walletKeystore.lock(),()=>{Transaction.prototype.signIdx=original;}])try{await close();}catch(error){cleanup.push(error);}}
  if(caught||cleanup.length)throw cleanup.length?new AggregateError([...(caught?[primary]:[]),...cleanup],'Cold exact retry or retirement refused.'):primary;return result!;
}


/** Password-only verification uses the real operation prompt; no confirmation or permission is fabricated. */
async function approveSavedFileVerification(work: Promise<void>, password: string): Promise<void> {
  const stopped = new AbortController(); let failed = false, primary: unknown, settled = false;
  void work.then(() => { settled = true; }, error => { failed = true; primary = error; settled = true; stopped.abort(); });
  try {
    await wait(() => !!document.querySelector('[data-testid="operation-password"]') || settled, stopped.signal, 'password-missing');
    if (failed) throw primary; check(!settled && controls.every(id => !document.querySelector(`[data-testid="${id}"]`)), 'saved-file-verification');
    const input = document.querySelector<HTMLInputElement>('[data-testid="operation-password"]')!;
    check(!input.disabled && input.closest('form')?.querySelector('p')?.textContent === 'Verify the saved recovery file for this swap.', 'password-action-mismatch');
    input.value = password; input.dispatchEvent(new Event('input', {bubbles:true})); await new Promise(resolve => setTimeout(resolve, 0));
    if (failed) throw primary; check(!settled, 'password-bypassed');
    const confirm = document.querySelector<HTMLButtonElement>('[data-testid="operation-password-confirm"]'); check(confirm && !confirm.disabled, 'password-not-ready'); confirm!.click();
    return await work;
  } catch(error){if(failed)throw primary;throw error;} finally { stopped.abort(); }
}
/** Fixed private buttons retain the original handles. No File, readback or callback enters this owner. */
async function readyBackupSavedFileFlow(settlement: OwnedSettlementHandle, maker: NativeMakerCoordinator, password: string,
  signal: AbortSignal, pending: Set<Promise<unknown>>, current: () => void): Promise<void> {
  let closed = false, filePending = false, reopenPending = false, blurSeen = false, pendingSeen = false, resumed = false;
  let pause: Promise<void> | undefined; const owned = new Set<Promise<unknown>>(), nodes = new Set<HTMLButtonElement>();
  const status = document.createElement('output'); status.dataset.testid = 'ready-backup-file-state'; document.body.append(status);
  const publish = () => { status.dataset.phase=settlement.readyBackupFileView().phase; status.dataset.pending = String(filePending); status.dataset.blur = String(blurSeen); status.dataset.suspended = String(maker.view().foregroundSuspended); };
  const track = <T>(work: () => Promise<T>): Promise<T> => {
    let yes!: (value:T)=>void, no!: (error:unknown)=>void; const task = new Promise<T>((resolve,reject) => {yes=resolve;no=reject;});
    owned.add(task); pending.add(task); void task.then(() => {owned.delete(task);pending.delete(task);}, () => {owned.delete(task);pending.delete(task);});
    try { void work().then(yes,no); } catch (error) {no(error);} return task;
  };
  const blur = (event: Event) => {
    if (closed || !event.isTrusted || !filePending || !reopenPending) return;
    blurSeen = true; pendingSeen = true; pause ??= track(() => maker.suspendForeground()); publish();
  };
  window.addEventListener('blur',blur);
  const control = (kind:'save'|'reopen'|'resume'): Promise<void> => {
    check(!closed && !signal.aborted, 'saved-file-control');
    const button = document.createElement('button'); button.type='button';button.dataset.testid='ready-backup-file-'+kind;button.textContent=kind;nodes.add(button);
    let used=false, yes!:()=>void, no!:(error:unknown)=>void;
    const done=new Promise<void>((resolve,reject)=>{yes=resolve;no=reject;});
    const abort=()=>{try{check(false,'saved-file-control');}catch(error){no(error);}};signal.addEventListener('abort',abort,{once:true});
    const click = (event: Event) => {
      try {
        check(!closed && !used && !signal.aborted && event.isTrusted && event.currentTarget===button, 'saved-file-trust'); used=true;button.disabled=true;current();
        const expected = kind==='save'?'ready-to-save':kind==='reopen'?'needs-reopen':'pending-verification';
        check(settlement.readyBackupFileView().phase===expected, 'saved-file-phase');
        phase='saved-file-'+kind; filePending=true;reopenPending=kind==='reopen';publish();
        // Register before direct invocation; these two methods must retain real user activation.
        const task=track(()=>kind==='save'?settlement.saveReadyBackupFile():kind==='reopen'?settlement.reopenReadyBackupFile():(async()=>{
          check(blurSeen && pendingSeen && pause, 'saved-file-blur');await pause;current();
          if(maker.view().foregroundSuspended)maker.resumeForeground();resumed=true;
          await track(()=>approveSavedFileVerification(settlement.verifyReadyBackupFile(),password));
        })());
        void task.then(()=>{filePending=false;reopenPending=false;try{publish();yes();}catch(error){no(error);}},error=>{filePending=false;reopenPending=false;try{publish();}catch(cleanup){no(savedFileFixtureFailure(true,error,[cleanup]));return;}no(error);});
      } catch(error){no(error);}
    };
    button.addEventListener('click',click);document.body.append(button);phase='saved-file-'+kind+'-ready';publish();
    return done.finally(()=>{signal.removeEventListener('abort',abort);button.removeEventListener('click',click);button.remove();nodes.delete(button);});
  };
  let caught=false, primary:unknown;const cleanup:unknown[]=[];
  try {
    check(settlement.readyBackupFileView().phase==='ready-to-save' && settlement.readyBackupFileView().platform==='browser', 'saved-file-phase');
    await control('save');current();check(settlement.readyBackupFileView().phase==='needs-reopen','saved-file-phase');
    await control('reopen');current();check(settlement.readyBackupFileView().phase==='pending-verification','saved-file-phase');
    check(blurSeen && pendingSeen && pause,'saved-file-blur');await pause;current();
    await control('resume');current();check(resumed && settlement.readyBackupFileView().phase==='verified','saved-file-phase');
  } catch(error){caught=true;primary=error;}
  finally {
    closed=true;
    for(const close of [()=>window.removeEventListener('blur',blur),()=>{for(const node of nodes)node.remove();},()=>status.remove(),async()=>{const retired=await Promise.allSettled([...owned]);const failures=retired.filter(row=>row.status==='rejected').map(row=>(row as PromiseRejectedResult).reason);if(failures.length)throw savedFileFixtureFailure(false,undefined,failures);}])
      try{await close();}catch(error){cleanup.push(error);}
  }
  if(caught||cleanup.length)throw savedFileFixtureFailure(caught,primary,cleanup);
}
function produceReadyBackup(input: ReadyBackupInput, recovery: boolean, savedFile?: false): Promise<ReadyBackupSummary>;
function produceReadyBackup(input: ReadyBackupInput, recovery: false, savedFile: true): Promise<ReadyBackupSavedFileSummary>;
function produceReadyBackup(input:ReadyBackupInput,recovery:false,savedFile:true,continuity:true):Promise<ReadyBackupContinuitySummary>;
function produceReadyBackup(input:ReadyBackupInput,recovery:false,savedFile:true,continuity:false,signedIntent:true,ordinary?:boolean):Promise<NativeLeaderPostsignSummary>;
async function produceReadyBackup(input: ReadyBackupInput, recovery: boolean, savedFile = false, continuity=false,signedIntent=false,ordinary=false): Promise<ReadyBackupSummary | ReadyBackupSavedFileSummary | ReadyBackupContinuitySummary | NativeLeaderPostsignSummary> {

  check(!attempted, 'one-attempt-only'); attempted = true;
  check(input && Reflect.ownKeys(input).length === 3 && Object.keys(input).every(key => ['password', 'relay', 'backend'].includes(key)), 'closed-input');
  const qualified=ordinary?{origin:'http://127.0.0.1:39571'}:signedIntent?(await import('../../core/dist/internal/native-leader-funding-qualification.js')).currentNativeLeaderFundingQualification():undefined;controlOrigin=qualified?.origin??'';
  const origin=qualified?.origin??location.origin;
  check(typeof input.password === 'string' && /^[0-9a-f]{64}$/.test(input.password) && input.backend === origin + '/api/v1'
    && input.relay === origin.replace('http:', 'ws:') + '/relay' && (qualified?location.protocol==='chrome-extension:':location.hostname === '127.0.0.1'), 'fixed-loopback-input');
  if(!signedIntent)platform();
  const { ensureWasmInit } = await import('../../extension/src/popup/wasm-init'); await ensureWasmInit();
  const { walletWasmArtifactDigest } = await import('@smirk/wasm'); const walletProof = walletWasmArtifactDigest(); check(walletProof.state === 'ready', 'wallet-untracked');
  const { configuration } = await import('@smirk/internal/native-swap-product-config'); check(configuration.enabled, 'product-unadmitted');
  // This alias is exclusively the separate, admitted fixture counterparty instance.
  // @ts-expect-error test-only peer alias has no shipping selector.
  const peer = await import('@smirk/internal/ready-backup-peer') as { default(input: unknown): Promise<unknown>; owned_messaging_discovery(): string;
    owned_leader_continuation_connect(wire: Uint8Array, now: bigint): Uint8Array; owned_leader_continuation_bid(wire: Uint8Array, now: bigint): Uint8Array[];
    owned_leader_continuation_msg3(frames: Uint8Array[], graph: Uint8Array, destination: Uint8Array, now: bigint): Uint8Array };
  const peerResponse = await fetch('/peer/swap_core_bg.wasm', { cache: 'no-store' }); check(peerResponse.ok, 'peer-unavailable'); await peer.default({ module_or_path: await peerResponse.arrayBuffer() });
  const { storage, walletKeystore } = await import('../../extension/src/popup/singletons');
  const { generateMnemonicPhrase, api, writeBackendConfig, chainProviders, SmirkUtxoProvider, SmirkLwsProvider } = await import('@smirk/core');
  const { ensureSessionSecrets } = await import('../../extension/src/popup/session-signing');
  const { createNativeMaker, createSyntheticLeaderQualificationMaker, qualifyOriginalFundingContinuity, ordinaryLeaderPresentation, dispatchOrdinaryLeaderSettlement, ProtocolOwnerRefusal } = await import('../../extension/src/popup/protocol-owner');
  const { backupMetadata, canonicalJson, NATIVE_SETTLEMENT_BACKUP_ALGORITHM } = await import('@smirk/core/internal/wallet-authority');
  const { LTC_LEDGER_DB } = await import('../../core/dist/payments/utxo-spend-ledger.js');
  const { Address, OutScript, Transaction } = await import('@scure/btc-signer'); const originalSign = Transaction.prototype.signIdx; let signs = 0;
  const ordinaryTrace:string[]=[];
  Transaction.prototype.signIdx = function (...args: Parameters<typeof originalSign>) { if(ordinary)ordinaryTrace.push('signer-entered');signs++; return originalSign.apply(this, args); };
  let maker: NativeMakerCoordinator | undefined, settlement: OwnedSettlementHandle | undefined;
  let codec: Awaited<ReturnType<typeof walletKeystore.captureNativeSettlementBackupCodec>> | undefined;
  let archive: Uint8Array | undefined, decoded: unknown, primary: unknown, primaryCaught = false, summary: ReadyBackupSummary | ReadyBackupSavedFileSummary | ReadyBackupContinuitySummary | NativeLeaderPostsignSummary | undefined;
  const cleanupFailures: unknown[] = [], controller = new AbortController(), pending = new Set<Promise<unknown>>();
  const approved = <T>(work: Promise<T>, prompts: readonly Prompt[]): Promise<T> => { pending.add(work); void work.then(() => pending.delete(work), () => pending.delete(work)); return approveReadyBackupOperation(work, input.password, prompts); };
  const dialog = (work: Promise<unknown>, prompts: readonly Prompt[]) => approved(work, prompts);
  try {
  phase = 'wallet';
  const creation=signedIntent&&!ordinary?await walletKeystore.createSyntheticLeaderQualification(input.password,controller.signal):undefined;
  const wallet = creation?walletKeystore.getUnlocked()!:await walletKeystore.createWallet({ mnemonic: generateMnemonicPhrase(), password: input.password, iterations: 1000 });
  const generation = walletKeystore.captureSessionGeneration();
  const current = () => { walletKeystore.assertUnlockedWallet(wallet); check(walletKeystore.getUnlocked() === wallet && walletKeystore.captureSessionGeneration() === generation, 'wallet-changed'); };
    await ensureSessionSecrets(wallet); const config = { url: input.backend, apiStyle: 'namespaced' as const, chosenAt: Date.now() };
    api.setBaseUrl(config.url); api.setWalletApiStyle(config.apiStyle); await writeBackendConfig(storage, config);
    chainProviders.setUtxo('ltc', new SmirkUtxoProvider('ltc', api)); chainProviders.setLws('wow', new SmirkLwsProvider('wow', api));
    if(!ordinary)await walletKeystore.installLtcSpendLedger(wallet); await storage.set('smirk.security.operation-password.v1', { requirePasswordForSends: true, requirePasswordForSigning: true });
    const now = Math.floor(Date.now() / 1000), timing = readyBackupSyntheticTiming(now, wallet.sessionExpiresAtMs);
    const proposal = { protocol_version: '7', coin_from: '3', coin_to: '9', amount_from: '101000', amount_to: '50000000000', min_bid_amount: '101000', time_valid: String(timing.timeValid), lock_type: '2', lock_value: '172800', swap_type: '5', message_nets: 'nostr', fee_from: '1000', fee_to: '260000000', deadline: String(timing.deadline) };
    phase = 'factory'; maker = await approved(creation?createSyntheticLeaderQualificationMaker(creation,proposal,[input.relay],peer.owned_messaging_discovery(),controller.signal):createNativeMaker(proposal, [input.relay], peer.owned_messaging_discovery(), controller.signal),
      [{ control: 'protocol-owner-confirm', title: 'Approve offer terms', passwordDescription: ordinary?'Set up protected Litecoin and WOW spending records and initialize this offer.':'Initialize a local journal for the confirmed offer terms.' }]);
    phase = 'offer'; await dialog(maker.prepareOffer(), [{ control: 'protocol-messaging-confirm', title: 'Prepare offer messages', passwordDescription: 'Prepare one local offer and one matching reply. No messages will be sent.' }]);
    await dialog(maker.publish('offer'), [stage('Publish the cached offer messages', 'Publish the approved cached offer messages to the selected relays.')]); const offer = (await events())[0]!;
    maker.listen(); await request('/fixture/listener'); await incoming([peer.owned_leader_continuation_connect(offer, BigInt(Math.floor(Date.now() / 1000)))]);
    await wait(() => maker!.view().connects.length === 1, controller.signal, 'connect-missing'); await maker.stopListening();
    phase = 'ack-answer'; await dialog(maker.answerConnect(maker.view().connects[0]!.digest32), [stage('Prepare the matching ACK', 'Prepare one matching local ACK.')]);
    phase = 'ack-publish'; await dialog(maker.publish('ack'), [stage('Publish the cached ack messages', 'Publish the approved cached ack messages to the selected relays.')]); const ack = (await events())[1]!;
    phase = 'ack-listener'; maker.listen(); await request('/fixture/listener');
    phase = 'peer-bid'; const bid = peer.owned_leader_continuation_bid(ack, BigInt(Math.floor(Date.now() / 1000)));
    phase = 'bid-delivery'; await incoming([bid[4]!, bid[2]!, bid[1]!, bid[3]!, bid[0]!]);
    phase = 'bid-wait'; await wait(() => maker!.view().bids.some(row => row.state === 'complete-unverified'), controller.signal, 'bid-missing'); await maker.stopListening(); const parent = maker.view().bids[0]!.parentId28; phase = 'bid-verify'; maker.verifyBid(parent);
    phase = 'leader'; await dialog(maker.prepareLeader(parent), [{ control: 'protocol-leader-confirm', title: 'Prepare local swap graph', passwordDescription: 'Prepare the approved local swap graph. No transaction will be signed or sent.' }]);
    const ledgerCodec = await walletKeystore.captureLtcLedgerCodec(wallet); let db: IDBDatabase | undefined, graph: string;
    try {
      const envelope = await new Promise<Parameters<typeof ledgerCodec.open>[0]>((resolve, reject) => {
        let finish!: () => void, abandoned = false;
        const terminal = new Promise<void>(done => { finish = done; }); pending.add(terminal); void terminal.then(() => pending.delete(terminal));
        let open: IDBOpenDBRequest;
        try { ledgerCodec.assertCurrent(); open = indexedDB.open(LTC_LEDGER_DB, 1); }
        catch (error) { finish(); reject(error); return; }
        open.onerror = () => { finish(); reject(new Error('ledger-open')); };
        open.onblocked = () => { abandoned = true; reject(new Error('ledger-blocked')); };
        open.onupgradeneeded = () => { abandoned = true; open.transaction?.abort(); };
        open.onsuccess = () => {
          if (abandoned) { open.result.close(); finish(); return; }
          db = open.result;
          try { const tx = db.transaction('wallets', 'readonly'), read = tx.objectStore('wallets').get(ledgerCodec.namespace);
            tx.oncomplete = () => { finish(); resolve(read.result); }; tx.onabort = () => { finish(); reject(new Error('ledger-read')); }; tx.onerror = () => {};
          } catch (error) { db.close(); finish(); reject(error); }
        };
      }); ledgerCodec.assertCurrent(); const rows = ledgerCodec.open(envelope).operations.filter(row => row.protocol);
      check(rows.length === 1 && rows[0]!.state === 'ReservedUnsigned' && !rows[0]!.attempted && rows[0]!.wire === null && rows[0]!.txid === null, 'reservation-not-unsigned'); graph = rows[0]!.protocol!.association.graph;
    } finally { db?.close(); }
    await dialog(maker.enrollRecoveryCatalog(), [stage('Enroll local swap recovery storage', 'Create the local encrypted recovery catalog. This does not enable funding.')]);
    phase = 'accept'; await dialog(maker.materializeLeader(), [stage('Prepare the matching Accept and proof messages', 'Prepare the original swap messages. No relay will be contacted.')]);
    await dialog(maker.publish('accept'), [stage('Publish the cached accept messages', 'Publish the approved cached accept messages to the selected relays.')]); const accepts = (await events()).slice(2); check(accepts.length === 5, 'accept-count');
    check(maker.view().deliveries.every(row => row.outcome === 'submitted'), 'relay-not-acknowledged');
    const destination = OutScript.encode(Address({ bech32: 'ltc', pubKeyHash: 48, scriptHash: 50, wif: 176 }).decode(wallet.addresses.ltc)).slice(2);
    const msg3 = peer.owned_leader_continuation_msg3(accepts, hexToBytes(graph!), destination, BigInt(Math.floor(Date.now() / 1000)));
    maker.listen(); await request('/fixture/listener'); await incoming([msg3]); await wait(() => maker!.view().recoveryReplies.length === 1, controller.signal, 'msg3-missing'); await maker.stopListening();
    phase = 'ready'; await dialog(maker.prepareRecovery(maker.view().recoveryReplies[0]!.digest32), [stage('Prepare the retained recovery checkpoint', 'Prepare only the original swap recovery checkpoint. Funding remains disabled.')]);
    await dialog(maker.enrollSettlementStore(), [stage('Create encrypted swap settlement storage', 'Create the encrypted settlement store. No funds will move.')]);
    phase = 'settlement'; settlement = await approved(maker.prepareSettlement('1000000000'),
      [stage('Read the WOW sweep fee quote', 'Read the selected WOW fee quote for this exact maker swap.'), { control: 'settlement-approve', title: 'Prepare P2P swap', passwordDescription: 'Prepare this swap and its recovery data. Funding requires a separate approval.' }]);
    if(ordinary){check(ordinaryLeaderPresentation(maker,settlement).settlementActions.includes('register-wow-watch')&&!ordinaryLeaderPresentation(maker,settlement).settlementActions.includes('fund-lock'),'signed-intent-source');let refused=false;try{await dispatchOrdinaryLeaderSettlement(settlement,{action:'fund-lock'});}catch{refused=true;}check(refused&&signs===0,'signed-intent');}
    phase = 'watch'; await dialog(ordinary?dispatchOrdinaryLeaderSettlement(settlement,{action:'register-wow-watch'}):settlement.registerWowWatch(), [{ control: 'settlement-approve', title: 'Register swap monitoring', passwordDescription: 'Register swap monitoring' }]);
    const metadata = backupMetadata(JSON.parse(settlement.metadata())); check(metadata.watchAcknowledged && !metadata.fundingObserved && metadata.effects.every(row => row.state === 'prepared' && row.attempts === 0), 'not-prefunding');
    phase = 'export-request'; archive = await approved(settlement.exportReadyBackup(),
      [{ control: 'settlement-approve', title: 'Save swap recovery backup', passwordDescription: 'Create the encrypted recovery backup for this swap.' }]);
    phase = 'export-returned'; check(archive instanceof Uint8Array && archive.byteLength > 0 && archive.byteLength <= MAX_NATIVE_SETTLEMENT_BACKUP_BYTES, 'archive-bounds');
    phase = 'archive-open'; codec = await walletKeystore.captureNativeSettlementBackupCodec(wallet); decoded = await codec.open(archive); codec.assertCurrent(); current();
    let bundle: Awaited<ReturnType<typeof codec.open>> | undefined = decoded as Awaited<ReturnType<typeof codec.open>>; let descriptor: Record<string,unknown> | undefined = JSON.parse(bundle.selected.descriptorJson) as Record<string,unknown>;
    phase = 'archive-association'; assertReadyBackupCaseIdentity(bundle); check(bundle.fingerprint === wallet.fingerprint && canonicalJson(bundle.nativeMetadata) === canonicalJson(metadata) && descriptor.session32 === metadata.session32 && descriptor.graphDigest32 === metadata.graphDigest32
      && descriptor.unsignedLockTxid === metadata.unsignedLockTxid && descriptor.readyLocatorId === bundle.selected.locatorId && bytesToHex(sha256(new TextEncoder().encode(bundle.selected.descriptorJson))) === bundle.selected.descriptorDigest32, 'archive-association');
    phase = 'archive-source'; const proof = walletWasmArtifactDigest(); check(proof.state === 'ready' && configuration.enabled && bundle.source.productWasmDigest32 === configuration.metadata.wasmSha256
      && bundle.source.sourceCommit40 === configuration.metadata.buildSourceCommit && bundle.source.nativeInputsDigest32 === configuration.metadata.sourceManifestSha256 && bundle.source.algorithmId === NATIVE_SETTLEMENT_BACKUP_ALGORITHM
      && bundle.source.productGlueDigest32 === configuration.metadata.moduleSha256 && bundle.source.walletWasmDigest32 === (proof.state === 'ready' ? proof.digest32 : ''), 'archive-source');
    phase = 'archive-final'; codec.close(); codec = undefined; current(); check(canonicalJson(backupMetadata(JSON.parse(settlement.metadata()))) === canonicalJson(metadata), 'metadata-changed');
    const stats = await request('/fixture/stats') as { forbiddenFinancialRequests: number }; check(stats.forbiddenFinancialRequests === 0 && signs === 0, 'financial-effect');
    summary = { schema: 1, kind: 'synthetic-ready-backup', state: 'authenticated-prefunding-export', archiveDigest32: bytesToHex(sha256(archive)), archiveBytes: archive.byteLength,
      metadataDigest32: bytesToHex(sha256(new TextEncoder().encode(canonicalJson(metadata)))), descriptorDigest32: bundle.selected.descriptorDigest32,
      productWasmDigest32: bundle.source.productWasmDigest32, walletWasmDigest32: bundle.source.walletWasmDigest32, originalProduct: true, firstWatchAcknowledged: true, archiveAuthenticated: true,
      unsignedReservation: true, observedWalletFundingSigns: 0, forbiddenFinancialRequests: 0, privilegedChromeStorage: false };
    if (recovery) {
      phase = 'archive-handoff';
      const expected: NativeSettlementRestoreExpected = Object.freeze({ caseId: bundle.selected.caseId,
        descriptorDigest32: bundle.selected.descriptorDigest32, source: Object.freeze({ ...bundle.source }),
        metadataDigest32: summary.metadataDigest32, backendUrl: input.backend, apiStyle: 'namespaced' });
      await handoffReadyBackupRecovery(archive, summary.archiveDigest32, expected);
      current(); check(canonicalJson(backupMetadata(JSON.parse(settlement.metadata()))) === canonicalJson(metadata), 'metadata-changed');
      check(signs === 0, 'financial-effect');
    }
    if (savedFile) {
      const original = summary as ReadyBackupSummary, originalSource = Object.freeze({...bundle.source});
      const fundingIdentity={caseId:bundle.selected.caseId,operation32:String(descriptor.reservationOperation32)};
      // The new file is independently randomized ciphertext; retire the legacy export first.
      archive.fill(0);archive=undefined;wipe(decoded);decoded=undefined;bundle=undefined;descriptor=undefined;
      phase='saved-file-prepare';
      await approved(settlement.prepareReadyBackupFile(),[{control:'settlement-approve',title:'Save swap recovery backup',passwordDescription:'Create the encrypted recovery backup for this swap.'}]);
      await readyBackupSavedFileFlow(settlement,maker,input.password,controller.signal,pending,current);current();
      phase='saved-file-final';
      const actual=backupMetadata(JSON.parse(settlement.metadata())), actualProof=walletWasmArtifactDigest();
      check(canonicalJson(actual)===canonicalJson(metadata) && bytesToHex(sha256(new TextEncoder().encode(canonicalJson(actual))))===original.metadataDigest32,'metadata-changed');
      check(actualProof.state==='ready' && actualProof.digest32===originalSource.walletWasmDigest32 && configuration.enabled
        && configuration.metadata.wasmSha256===originalSource.productWasmDigest32 && configuration.metadata.moduleSha256===originalSource.productGlueDigest32
        && configuration.metadata.buildSourceCommit===originalSource.sourceCommit40 && configuration.metadata.sourceManifestSha256===originalSource.nativeInputsDigest32,'archive-source');
      if(signedIntent){
        phase='signed-intent';check(creation||ordinary,'signed-intent');
        const originalFetch=globalThis.fetch;
        if(ordinary){check(ordinaryLeaderPresentation(maker,settlement).settlementActions.includes('fund-lock'),'signed-intent-source');
          globalThis.fetch=async function(resource,init){
            const url=typeof resource==='string'?resource:resource instanceof URL?resource.href:resource.url;
            if(url===input.backend+'/wallet/utxo/broadcast'){
              const beforePost=await privateFundingIntent(walletKeystore,wallet,fundingIdentity.operation32);
              const body=JSON.parse(String(init?.body));check(beforePost.state==='ExactBroadcastIntent'&&beforePost.wire===body.tx_hex&&signs===1,'signed-intent-readback');
              ordinaryTrace.push('intent-readback','post-entered');
            }
            return originalFetch(resource,init);
          };
        }
        let funded:{ok:boolean;txid:string};
        try{funded=await approved(ordinary?dispatchOrdinaryLeaderSettlement(settlement,{action:'fund-lock'}).then(ok=>({ok,txid:metadata.unsignedLockTxid})):settlement.fundLock(),[{control:'settlement-approve',title:'Fund P2P swap',passwordDescription:'Fund the approved LTC/WOW swap.'}]);}
        finally{globalThis.fetch=originalFetch;}

        check(!funded.ok&&funded.txid===metadata.unsignedLockTxid&&signs===1,'signed-intent');
        const retained=await privateFundingIntent(walletKeystore,wallet,fundingIdentity.operation32);check(retained.state==='Unknown'&&retained.txid===funded.txid,'signed-intent-readback');
        const {WalletKeystore}=await import('../../core/dist/keystore.js');if(ordinary)ordinaryTrace.push('outcome-readback');const trace=ordinary?ordinaryTrace:WalletKeystore.syntheticLeaderFundingObservation(creation!,walletKeystore,wallet);
        check(trace.join(',')==='signer-entered,intent-readback,post-entered,outcome-readback','signed-intent-readback');
        summary={schema:1,kind:'synthetic-native-leader-postsign',state:'retained-unknown-intent',...fundingIdentity,session32:metadata.session32,graphDigest32:metadata.graphDigest32,capsuleDigest32:metadata.capsuleDigest32,txid32:funded.txid,wireDigest32:retained.wireDigest!,descriptorDigest32:original.descriptorDigest32,productWasmDigest32:original.productWasmDigest32,walletWasmDigest32:original.walletWasmDigest32,signedOnce:true,intentReadbackBeforePost:true,fileFlowVerified:true,trustedBlurObserved:true,sameMakerResumed:true,trace,privilegedChromeStorage:true};
      }else{
      const {NativeMakerSettlementPolicyRefusal}=await import('../../extension/src/popup/native-maker-settlement-policy');
      let fundingRefused=false;try{await settlement.fundLock();}catch(error){
        const cause=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'cause'):undefined;
        check(error instanceof NativeMakerSettlementPolicyRefusal && Object.getPrototypeOf(error)===NativeMakerSettlementPolicyRefusal.prototype
          && cause && 'value' in cause && cause.value==='funding','saved-file-funding-refusal');fundingRefused=true;
      }
      check(fundingRefused,'saved-file-funding-refusal');
      const finalStats=await request('/fixture/stats') as {forbiddenFinancialRequests:number};check(signs===0 && finalStats.forbiddenFinancialRequests===0,'financial-effect');
      summary={schema:1,kind:'synthetic-ready-backup-saved-file',state:'authenticated-prefunding-saved-file',platform:'browser',
        metadataDigest32:original.metadataDigest32,descriptorDigest32:original.descriptorDigest32,productWasmDigest32:original.productWasmDigest32,walletWasmDigest32:original.walletWasmDigest32,
        originalProduct:true,originalHandle:true,firstWatchAcknowledged:true,fileFlowVerified:true,unsignedReservation:true,
        trustedBlurObserved:true,pendingFileObserved:true,sameMakerResumed:true,canonicalFundingRefused:true,observedWalletFundingSigns:0,forbiddenFinancialRequests:0,privilegedChromeStorage:false};
      if(continuity){
        phase='saved-file-continuity';
        const terminal=await approved(qualifyOriginalFundingContinuity(settlement),[{control:'settlement-approve',title:'Check saved-file continuity',passwordDescription:'Check saved-file continuity without signing or sending.'}]);
        check(terminal.kind==='fundless-continuity-boundary'&&terminal.stage==='release-table'&&terminal.continuityValidated===true&&terminal.bindingConsumed===true&&terminal.releaseGranted===false&&terminal.ownerRetired===true,'saved-file-continuity-refusal');
        let retired=false;try{settlement.metadata();}catch(error){retired=error instanceof ProtocolOwnerRefusal&&error.cause==='capability';}check(retired,'saved-file-owner-retired');
        // The real funding lease has retired before this independent readonly observation.
        const {WalletKeystore}=await import('@smirk/core');
        const inspect=async()=>{
          let access:Awaited<ReturnType<ReturnType<typeof WalletKeystore.ltcSpendGateFor>['openBackupSnapshot']>>|undefined,caught=false,primary:unknown;const cleanup:unknown[]=[];
          try{access=await WalletKeystore.ltcSpendGateFor(wallet).openBackupSnapshot(wallet);const inventory=await access.read();access.assertCurrent();
            const codec=await walletKeystore.captureLtcLedgerCodec(wallet),rows=codec.open(inventory.ledger).operations;
            check(rows.filter(row=>row.protocol).length===1&&rows.every(row=>row.state==='ReservedUnsigned'&&!row.attempted&&!row.funding&&row.wire===null&&row.txid===null&&row.wireDigest===null),'saved-file-reservation');codec.assertCurrent();current();
          }catch(error){caught=true;primary=error;}
          try{await access?.close();}catch(error){cleanup.push(error);}if(caught||cleanup.length)throw savedFileFixtureFailure(caught,primary,cleanup);
        };
        await approved(inspect(),[]);current();const final=await request('/fixture/stats')as{forbiddenFinancialRequests:number};check(signs===0&&final.forbiddenFinancialRequests===0,'financial-effect');
        summary={...summary,kind:'synthetic-ready-backup-fundless-continuity',state:'validated-final-release-refusal',continuityValidated:true,bindingConsumed:true,releaseGranted:false,releaseStage:'release-table',ownerRetired:true,postCheckUnsignedReservation:true};
      }
      }
    }
  } catch (error) { primaryCaught = true; primary = error;
    const safe = projectReadyBackupRefusal(error); lastCause = safe.cause; lastCauseDigest32 = safe.causeDigest32;
  }
  finally {
    for (const close of [() => controller.abort(), () => codec?.close(), () => settlement?.close(), () => maker?.close(), () => walletKeystore.lock(),
      async () => { await Promise.allSettled([...pending]); }, () => { Transaction.prototype.signIdx = originalSign; }, () => archive?.fill(0), () => wipe(decoded)])
      try { await close(); } catch (error) { cleanupFailures.push(error); }
    decoded = undefined; archive = undefined;
  }
  if (primaryCaught || cleanupFailures.length) throw new AggregateError([...(primaryCaught ? [primary] : []), ...cleanupFailures], 'ready-backup-refused');
  check(summary, 'summary-missing'); phase = 'complete'; return Object.freeze(summary!);
}
