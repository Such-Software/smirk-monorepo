import {readCreatedColdChallenge,type CreatedColdChallenge} from './settlement-created-continuity';
import { nativePairFromAlgorithm, type NativeUtxoAsset } from './chain-pair';
import { utxoLedgerDatabase } from '../../payments/utxo-spend-ledger';
import {assertNativeOriginalChildProof,assertNativeRestartHistory,type NativeOriginalChildProof,type NativeRetainedHistoryProof} from './protocol-bridge-host';
import { NATIVE_RECOVERY_DB } from './protocol-recovery';
/** Fixed recovery-only import. Labels and copied objects never mint restore authority. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { WalletKeystore, type UnlockedWallet, type NativeSettlementRestoreTarget, type NativeSettlementRestartLease } from '../../keystore';
import { canonicalJson } from '../../state/session-state';
import type { PlatformStorage } from '../../state/platform';
import { NativeRecoveryCatalog } from './protocol-recovery-catalog';
import { SettlementStore } from './settlement-store';
import { ProtocolDatabase, PROTOCOL_DB } from './protocol-indexeddb';
import { SETTLEMENT_DB, validateSettlementDescriptor } from './settlement-record';
import { settlementBackendIdentity } from './settlement-runtime';
import { backupMetadata, backupFail, type NativeSettlementBackupBundle, type NativeSettlementMultiBackupBundle, type NativeSettlementCreatedArchive, nativeBackupLedgerSet, type NativeSettlementBackupComponents } from './settlement-backup';

export interface NativeSettlementRestoreRef { readonly type: 'native-settlement-restore' }
export interface NativeSettlementRestoreExpected {
 readonly caseId: string;
 readonly descriptorDigest32: string;
 readonly source: NativeSettlementBackupBundle['source'];
 readonly metadataDigest32: string;
 readonly backendUrl: string;
 readonly apiStyle: 'flat' | 'namespaced';
}
export interface NativeSettlementRestoreSummary {
 readonly schema: 1;
 readonly state: 'imported-awaiting-historical-verification';
 readonly caseId: string;
 readonly archiveDigest32: string;
 readonly backendIdentity32: string;
}
export class NativeSettlementRestoreFailure extends Error {
 readonly outcome = 'OutcomeUnknown';
 constructor(readonly cause: unknown) { super('Native settlement restore is partial or unknown; the quarantine is retained.'); }
}
type Component = keyof NativeSettlementBackupComponents;
type RestoreState = {
 owner: WalletKeystore; wallet: UnlockedWallet; target: NativeSettlementRestoreTarget;
 archiveDigest: string; bundle: NativeSettlementBackupBundle|NativeSettlementMultiBackupBundle|NativeSettlementCreatedArchive; backendUrl: string; apiStyle: 'flat' | 'namespaced';
 phase: 'prepared' | 'restoring' | 'imported' | 'failed'; completion: 'unavailable' | 'ready' | 'consumed'; claimed: Set<string>;
 activeUtxoAsset?:NativeUtxoAsset;
 multiChildren?: readonly NativeSettlementBackupComponents['child'][];
 current(): void;
};
const references = new WeakMap<NativeSettlementRestoreRef, RestoreState>();
const hash = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
const jsonHash = (value: unknown) => hash(new TextEncoder().encode(canonicalJson(value)));
function state(ref: NativeSettlementRestoreRef, phase: 'prepared' | 'restoring' = 'restoring'): RestoreState {
 const value = ref && typeof ref === 'object' ? references.get(ref) : undefined;
 if (!value || value.phase !== phase) return backupFail('restore_reference');
 value.current(); return value;
}
function component<K extends Component>(ref: NativeSettlementRestoreRef, kind: K, consume: boolean): NativeSettlementBackupComponents[K] {
 const value = state(ref);
 if (consume) {
  if (value.claimed.has(kind)) return backupFail('restore_repeated_component');
  value.claimed.add(kind);
 } else if (!value.claimed.has(kind)) return backupFail('restore_component_not_written');
 return value.bundle.components[kind];
}
function expectedContext(input: NativeSettlementRestoreExpected): NativeSettlementRestoreExpected {
 const fields = ['caseId', 'descriptorDigest32', 'source', 'metadataDigest32', 'backendUrl', 'apiStyle'];
 if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) return backupFail('restore_expected_schema');
 const props = Object.getOwnPropertyDescriptors(input);
 if (Reflect.ownKeys(input).length !== fields.length || fields.some(key => !props[key] || !('value' in props[key]!))) return backupFail('restore_expected_schema');
 const value = Object.fromEntries(fields.map(key => [key, props[key]!.value]));
 for (const key of ['caseId', 'descriptorDigest32', 'metadataDigest32']) if (typeof value[key] !== 'string' || !/^[0-9a-f]{64}$/.test(value[key])) return backupFail('restore_expected_digest');
 const sourceFields = ['sourceCommit40', 'nativeInputsDigest32', 'productWasmDigest32', 'productGlueDigest32', 'walletWasmDigest32', 'algorithmId'];
 if (!value.source || typeof value.source !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value.source))) return backupFail('restore_expected_schema');
 const source = Object.getOwnPropertyDescriptors(value.source);
 if (Reflect.ownKeys(value.source).length !== sourceFields.length || sourceFields.some(key => !source[key] || !('value' in source[key]!))) return backupFail('restore_expected_schema');
 const copied = Object.fromEntries(sourceFields.map(key => [key, source[key]!.value]));
 if (typeof copied.sourceCommit40 !== 'string' || !/^[0-9a-f]{40}$/.test(copied.sourceCommit40)) return backupFail('restore_expected_digest');
 for (const key of sourceFields.slice(1, -1)) if (typeof copied[key] !== 'string' || !/^[0-9a-f]{64}$/.test(copied[key])) return backupFail('restore_expected_digest');
 try { nativePairFromAlgorithm(copied.algorithmId,'leader-settlement'); } catch { return backupFail('restore_expected_schema'); }
 if (typeof value.backendUrl !== 'string' || value.backendUrl.length > 2048
   || !['flat', 'namespaced'].includes(value.apiStyle)) return backupFail('restore_expected_schema');
 return Object.freeze({ caseId: value.caseId, descriptorDigest32: value.descriptorDigest32, metadataDigest32: value.metadataDigest32,
   backendUrl: value.backendUrl, apiStyle: value.apiStyle, source: Object.freeze(copied) }) as NativeSettlementRestoreExpected;
}
/** Fixed Keystore delegation only. Its private target must already bind the exact cold unlock. */
export async function captureNativeSettlementRestore(owner: WalletKeystore, wallet: UnlockedWallet,
 target: NativeSettlementRestoreTarget, archive: Uint8Array, expected: NativeSettlementRestoreExpected, token: object): Promise<NativeSettlementRestoreRef> {
 expected = expectedContext(expected);
 const archiveDigest = hash(archive);
 WalletKeystore.consumeNativeSettlementRestoreCapture(owner, wallet, target, archiveDigest, token);
 const codec = await owner.captureNativeSettlementBackupCodec(wallet);
 let prepared: NativeSettlementRestoreRef | undefined, failure: unknown;
 try {
  WalletKeystore.assertNativeSettlementRestoreTarget(owner, wallet, target, archiveDigest);
  const bundle = codec.open(archive);
  const descriptor = validateSettlementDescriptor(bundle.selected.descriptorJson);
  if (bundle.selected.caseId !== expected.caseId || bundle.selected.descriptorDigest32 !== expected.descriptorDigest32
   || canonicalJson(bundle.source) !== canonicalJson(expected.source) || jsonHash(bundle.nativeMetadata) !== expected.metadataDigest32
   || descriptor.backendIdentity32 !== settlementBackendIdentity(expected.backendUrl, expected.apiStyle)) return backupFail('restore_expected_case');
  const generation = owner.captureSessionGeneration(), signal = owner.captureSessionSignal(wallet);
  const ref: NativeSettlementRestoreRef = Object.freeze({ type: 'native-settlement-restore' });
  const current = () => {
   WalletKeystore.assertNativeSettlementRestoreTarget(owner, wallet, target, archiveDigest);
   owner.assertUnlockedWallet(wallet);
   if (signal.aborted || owner.captureSessionGeneration() !== generation || owner.captureSessionSignal(wallet) !== signal) return backupFail('restore_wallet_changed');
  };
  current();
  references.set(ref, { owner, wallet, target, archiveDigest, bundle, backendUrl: expected.backendUrl, apiStyle: expected.apiStyle,
   phase: 'prepared', completion: 'unavailable', claimed: new Set(), current });
  prepared = ref;
 } catch (error) { failure = error; }
 try { codec.close(); }
 catch (cleanup) { failure = new AggregateError([...(failure ? [failure] : []), cleanup], 'Native restore authentication or retirement failed.'); }
 if (failure) throw failure;
 if (!prepared) return backupFail('restore_preparation_unknown');
 references.get(prepared)!.current();
 return prepared;
}
/** The Created row is a released protocol record, never a settlement row or a Ready locator. */
export function nativeRestoreReleasedChildren(bundle:NativeSettlementMultiBackupBundle|NativeSettlementCreatedArchive) {
 const children=bundle.children.map(row=>row.child);
 if(bundle.schema!==5)return children;
 children.push(bundle.preserved.child);
 children.sort((left,right)=>left.namespace32<right.namespace32?-1:left.namespace32>right.namespace32?1:0);
 if(children.length>256||children.some((child,i)=>i>0&&children[i-1]!.namespace32===child.namespace32))
   return backupFail('child_association');
 return children;
}

/** V2 capture uses the same cold target; completion remains quarantined until historical verification. */
export async function captureNativeSettlementMultiRestore(owner:WalletKeystore,wallet:UnlockedWallet,
 target:NativeSettlementRestoreTarget,archive:Uint8Array,expected:NativeSettlementRestoreExpected,token:object,createdRehearsal=false):Promise<NativeSettlementRestoreRef> {
 expected=expectedContext(expected);const archiveDigest=hash(archive);
 WalletKeystore.consumeNativeSettlementRestoreCapture(owner,wallet,target,archiveDigest,token);
 const codec=await owner.captureNativeSettlementBackupCodec(wallet);let prepared:NativeSettlementRestoreRef|undefined,failure:unknown;
 try{
  WalletKeystore.assertNativeSettlementRestoreTarget(owner,wallet,target,archiveDigest);
  const bundle=createdRehearsal?await codec.openPreservedCreatedFile(archive):codec.openMulti(archive),descriptor=validateSettlementDescriptor(bundle.selected.descriptorJson);
  if(bundle.selected.caseId!==expected.caseId||bundle.selected.descriptorDigest32!==expected.descriptorDigest32
    ||canonicalJson(bundle.source)!==canonicalJson(expected.source)||jsonHash(bundle.nativeMetadata)!==expected.metadataDigest32
    ||descriptor.backendIdentity32!==settlementBackendIdentity(expected.backendUrl,expected.apiStyle))return backupFail('restore_expected_case');
  const generation=owner.captureSessionGeneration(),signal=owner.captureSessionSignal(wallet);
  const ref:NativeSettlementRestoreRef=Object.freeze({type:'native-settlement-restore'});
  const current=()=>{WalletKeystore.assertNativeSettlementRestoreTarget(owner,wallet,target,archiveDigest);owner.assertUnlockedWallet(wallet);
    if(signal.aborted||owner.captureSessionGeneration()!==generation||owner.captureSessionSignal(wallet)!==signal)return backupFail('restore_wallet_changed');};
  current();references.set(ref,{owner,wallet,target,archiveDigest,bundle,multiChildren:nativeRestoreReleasedChildren(bundle),backendUrl:expected.backendUrl,apiStyle:expected.apiStyle,
    phase:'prepared',completion:'unavailable',claimed:new Set(),current});prepared=ref;
 }catch(error){failure=error;}
 try{codec.close();}catch(cleanup){failure=new AggregateError([...(failure?[failure]:[]),cleanup],'Native restore authentication or retirement failed.');}
 if(failure)throw failure;if(!prepared)return backupFail('restore_preparation_unknown');references.get(prepared)!.current();return prepared;
}

export function assertNativeRestoreCurrent(ref: NativeSettlementRestoreRef): void { state(ref); }
export function nativeRestoreSignal(ref: NativeSettlementRestoreRef): AbortSignal { const value = state(ref); return WalletKeystore.nativeSettlementRestoreSignal(value.target); }
export function assertNativeRestoreStorage(ref: NativeSettlementRestoreRef, storage: PlatformStorage, wallet: UnlockedWallet): void {
 const value = state(ref);
 if (value.wallet !== wallet) return backupFail('restore_wallet_identity');
 WalletKeystore.assertNativeSettlementRestoreStorage(value.target, storage);
}
function restoreLedger(value:RestoreState,asset:NativeUtxoAsset){
 const row=nativeBackupLedgerSet(value.bundle).find(row=>row.asset===asset);if(!row)return backupFail('restore_ledger_asset');return row.inventory;
}
export function claimNativeRestoreLtc(ref:NativeSettlementRestoreRef,owner:WalletKeystore,wallet:UnlockedWallet,asset:NativeUtxoAsset='ltc') {
 const value=state(ref);if(value.owner!==owner||value.wallet!==wallet||value.activeUtxoAsset!==asset)return backupFail('restore_wallet_identity');
 const key=`ltc:${asset}`;if(value.claimed.has(key))return backupFail('restore_repeated_component');value.claimed.add(key);return restoreLedger(value,asset);
}
export function readNativeRestoreLtc(ref:NativeSettlementRestoreRef,owner:WalletKeystore,wallet:UnlockedWallet,asset:NativeUtxoAsset='ltc') {
 const value=state(ref);if(value.owner!==owner||value.wallet!==wallet||!value.claimed.has(`ltc:${asset}`))return backupFail('restore_wallet_identity');return restoreLedger(value,asset);
}
export function nativeRestoreUtxoAsset(ref:NativeSettlementRestoreRef,storage:PlatformStorage,wallet:UnlockedWallet):NativeUtxoAsset {
 assertNativeRestoreStorage(ref,storage,wallet);const value=state(ref);if(!value.activeUtxoAsset)return backupFail('restore_ledger_asset');return value.activeUtxoAsset;
}
export function nativeRestoreBook(ref:NativeSettlementRestoreRef,storage:PlatformStorage,wallet:UnlockedWallet) {
 const asset=nativeRestoreUtxoAsset(ref,storage,wallet);return restoreLedger(state(ref),asset).addressBook.value;
}
export function claimNativeRestoreCatalog(ref: NativeSettlementRestoreRef, wallet: UnlockedWallet, namespace: string) {
 const value = state(ref); if (value.wallet !== wallet || value.bundle.components.catalog.namespace32 !== namespace) return backupFail('restore_catalog_identity');
 return component(ref, 'catalog', true);
}
export function readNativeRestoreCatalog(ref: NativeSettlementRestoreRef, wallet: UnlockedWallet, namespace: string) {
 const value = state(ref); if (value.wallet !== wallet || value.bundle.components.catalog.namespace32 !== namespace) return backupFail('restore_catalog_identity');
 return component(ref, 'catalog', false);
}
export function claimNativeRestoreSettlement(ref: NativeSettlementRestoreRef, wallet: UnlockedWallet, namespace: string) {
 const value = state(ref); if (value.wallet !== wallet || value.bundle.components.settlement.namespace32 !== namespace) return backupFail('restore_settlement_identity');
 return component(ref, 'settlement', true);
}
export function readNativeRestoreSettlement(ref: NativeSettlementRestoreRef, wallet: UnlockedWallet, namespace: string) {
 const value = state(ref); if (value.wallet !== wallet || value.bundle.components.settlement.namespace32 !== namespace) return backupFail('restore_settlement_identity');
 return component(ref, 'settlement', false);
}
export function claimNativeRestoreChild(ref: NativeSettlementRestoreRef, namespace: string) {
 const value = state(ref); if (value.bundle.components.child.namespace32 !== namespace) return backupFail('restore_child_identity');
 return component(ref, 'child', true);
}
export function readNativeRestoreChild(ref: NativeSettlementRestoreRef, namespace: string) {
 const value = state(ref); if (value.bundle.components.child.namespace32 !== namespace) return backupFail('restore_child_identity');
 return component(ref, 'child', false);
}
/** Fixed V2 child set only; no caller-selected namespaces or ciphertext. */
export function claimNativeRestoreChildren(ref:NativeSettlementRestoreRef) {
 const value=state(ref);if(!value.multiChildren)return backupFail('restore_version');
 component(ref,'child',true);return value.multiChildren;
}
export function readNativeRestoreChildren(ref:NativeSettlementRestoreRef) {
 const value=state(ref);if(!value.multiChildren)return backupFail('restore_version');
 component(ref,'child',false);return value.multiChildren;
}
/** Keystore uses this fixed projection only to write the quarantine's backend preference. */
export function nativeRestoreCompletion(ref: NativeSettlementRestoreRef, owner: WalletKeystore, target: NativeSettlementRestoreTarget) {
 const value = state(ref);
 if (value.owner !== owner || value.target !== target || value.claimed.size !== 3+nativeBackupLedgerSet(value.bundle).length || value.completion !== 'ready') return backupFail('restore_incomplete');
 value.completion = 'consumed';
 return Object.freeze({ backendUrl: value.backendUrl, apiStyle: value.apiStyle, caseId: value.bundle.selected.caseId });
}
export function assertNativeRestoreImported(ref: NativeSettlementRestoreRef, owner: WalletKeystore, target: NativeSettlementRestoreTarget): void {
 const value = references.get(ref);
 if (!value || value.owner !== owner || value.target !== target || value.phase !== 'imported') return backupFail('restore_imported_reference');
 value.current();
}
/** One fixed sequence, no enrollment, authoring lease, fence change, signer or dispatch. */
async function performNativeSettlementRestore(owner: WalletKeystore, wallet: UnlockedWallet,
 ref: NativeSettlementRestoreRef): Promise<NativeSettlementRestoreSummary> {
 const value = state(ref);
 if (value.owner !== owner || value.wallet !== wallet) return backupFail('restore_wallet_identity');
 const jobs = new Set<Promise<unknown>>();
 let catalog: NativeRecoveryCatalog | undefined, store: SettlementStore | undefined, protocol: ProtocolDatabase | undefined;
 const signal = nativeRestoreSignal(ref);
 const abortStores = () => { void catalog?.close().catch(() => {}); void store?.close().catch(() => {}); protocol?.revoke(); };
 signal.addEventListener('abort', abortStores, { once: true });
 const run = async <T>(job: Promise<T>): Promise<T> => { jobs.add(job); try { const result = await job; value.current(); return result; } finally { jobs.delete(job); } };
 let result: NativeSettlementRestoreSummary | undefined, failure: unknown;
 try {
  const ledgers=nativeBackupLedgerSet(value.bundle);
  for(const row of ledgers){value.activeUtxoAsset=row.asset;await run(WalletKeystore.utxoSpendGateFor(wallet,row.asset).restoreNativeBackupRows(wallet,ref));}
  delete value.activeUtxoAsset;
  catalog = new NativeRecoveryCatalog(wallet, await run(owner.captureNativeRecoveryCatalogCodec(wallet)));
  await run(catalog.restoreNativeBackupRows(ref));
  store = new SettlementStore(wallet, await run(owner.captureSettlementCodec(wallet)));
  await run(store.restoreNativeBackupRows(ref));
  const childNamespace=value.multiChildren?.[0]?.namespace32??value.bundle.components.child.namespace32;
  protocol = new ProtocolDatabase(hexToBytes(childNamespace), value.current, () => {});
  if(value.multiChildren)await run(protocol.restoreReleasedManyFromNativeBackup(ref,nativeRestoreSignal(ref)));
  else await run(protocol.restoreReleasedFromNativeBackup(ref,nativeRestoreSignal(ref)));
  for(const row of ledgers)await run(WalletKeystore.utxoSpendGateFor(wallet,row.asset).verifyNativeBackupRows(wallet,ref));
  await run(catalog.verifyNativeBackupRows(ref));
  await run(store.verifyNativeBackupRows(ref));
  if(value.multiChildren)await run(protocol.verifyReleasedManyFromNativeBackup(ref,nativeRestoreSignal(ref)));
  else await run(protocol.verifyReleasedFromNativeBackup(ref,nativeRestoreSignal(ref)));
  value.current(); value.completion = 'ready';
  await run(owner.completeNativeSettlementRestoreTarget(value.target, ref));
  value.current();
  result = Object.freeze({ schema: 1, state: 'imported-awaiting-historical-verification', caseId: value.bundle.selected.caseId,
   archiveDigest32: value.archiveDigest, backendIdentity32: validateSettlementDescriptor(value.bundle.selected.descriptorJson).backendIdentity32 });
 } catch (error) { failure = error; }
 const retired = await Promise.allSettled([Promise.allSettled([...jobs]), Promise.resolve().then(() => catalog?.close()),
  Promise.resolve().then(() => store?.close()), Promise.resolve().then(async () => { if (protocol) { protocol.revoke(); await protocol.drain(); protocol.close(); } })]);
 if (retired.some(row => row.status === 'rejected')) { failure = new AggregateError([...(failure ? [failure] : []), ...retired.flatMap(row => row.status === 'rejected' ? [row.reason] : [])], 'Native restore operation or retirement failed.'); }
 signal.removeEventListener('abort', abortStores);
 value.phase = failure ? 'failed' : 'imported';
 if (failure) throw failure;
 if (!result) return backupFail('restore_result_unknown');
 return result;
}

export async function restoreNativeSettlement(owner: WalletKeystore, wallet: UnlockedWallet,
 ref: NativeSettlementRestoreRef): Promise<NativeSettlementRestoreSummary> {
 const value = state(ref, 'prepared');
 if (value.owner !== owner || value.wallet !== wallet) return backupFail('restore_wallet_identity');
 value.phase = 'restoring';
 let registered = false;
 const task = Promise.resolve().then(() => {
  if (!registered) return backupFail('restore_registration_refused');
  return performNativeSettlementRestore(owner, wallet, ref);
 });
 let result: NativeSettlementRestoreSummary | undefined, failure: unknown;
 try {
  WalletKeystore.trackNativeSettlementRestoreTarget(owner, value.target, task);
  registered = true;
  result = await task;
 } catch (error) {
  failure = error;
  if (!registered) { value.phase = 'failed'; await Promise.allSettled([task]); }
 }
 try { if (failure) await owner.closeNativeSettlementRestoreTarget(value.target); else await owner.closeNativeSettlementRestoreAfterImport(value.target, ref); }
 catch (error) {
  failure = new AggregateError([...(failure ? [failure] : []), error], 'Native restore operation or retirement failed.');
  try { await owner.closeNativeSettlementRestoreTarget(value.target); }
  catch (cleanup) { failure = new AggregateError([failure, cleanup], 'Native restore operation or retirement failed.'); }
 }
 if (failure) throw new NativeSettlementRestoreFailure(failure);
 if (!result) return backupFail('restore_result_unknown');
 return result;
}

/** Readonly comparison input only, never import or initialized-module authority. */
export function nativeSettlementRestartExpected(input: NativeSettlementRestoreExpected): NativeSettlementRestoreExpected { return expectedContext(input); }
export interface NativeSettlementRestartRef { readonly type: 'native-settlement-restart' }
export interface NativeSettlementRestartProjection {
 readonly caseId: string; readonly archiveDigest32: string; readonly metadataDigest32: string;
 readonly metadata: NativeSettlementBackupBundle['nativeMetadata']; readonly source: NativeSettlementBackupBundle['source'];
}
type RestartState = {
 owner: WalletKeystore; wallet: UnlockedWallet; lease: NativeSettlementRestartLease; archiveDigest: string; bundle: NativeSettlementBackupBundle|NativeSettlementMultiBackupBundle|NativeSettlementCreatedArchive;
 multiCases?:ReturnType<import('../../keystore').NativeSettlementBackupCodec['inspectMulti']>; verifiedCases?:Set<string>; activeCase?:string; openedCreatedColdCase?:string;
 coldChallenge?:CreatedColdChallenge; completionRechecked?:boolean;
 phase: 'authenticating' | 'ready' | 'probing' | 'verified' | 'completed' | 'failed'; secondPassStarted: boolean; current(): void;
};
const restartReferences = new WeakMap<NativeSettlementRestartRef, RestartState>();
function restart(ref: NativeSettlementRestartRef, allowed: readonly RestartState['phase'][] = ['authenticating', 'ready', 'probing']): RestartState {
 const value = ref && typeof ref === 'object' ? restartReferences.get(ref) : undefined;
 if (!value || !allowed.includes(value.phase)) return backupFail('restart_reference'); value.current(); return value;
}
export function assertNativeRestartCurrent(ref: NativeSettlementRestartRef): void { restart(ref); }
export function nativeRestartSignal(ref: NativeSettlementRestartRef): AbortSignal { const value = restart(ref); return WalletKeystore.nativeSettlementRestartSignal(value.lease); }
export function assertNativeRestartStorage(ref: NativeSettlementRestartRef, storage: PlatformStorage, wallet: UnlockedWallet): void {
 const value = restart(ref); if (value.wallet !== wallet) return backupFail('restart_wallet_identity'); WalletKeystore.assertNativeSettlementRestartStorage(value.lease, storage);
}
export function readNativeRestartLtc(ref:NativeSettlementRestartRef,owner:WalletKeystore,wallet:UnlockedWallet,asset:NativeUtxoAsset='ltc') {
 const value=restart(ref);if(value.owner!==owner||value.wallet!==wallet)return backupFail('restart_wallet_identity');
 const row=nativeBackupLedgerSet(value.bundle).find(row=>row.asset===asset);if(!row)return backupFail('restart_ledger_asset');return row.inventory;
}
export function readNativeRestartCatalog(ref: NativeSettlementRestartRef, wallet: UnlockedWallet, namespace: string) {
 const value = restart(ref); if (value.wallet !== wallet || value.bundle.components.catalog.namespace32 !== namespace) return backupFail('restart_catalog_identity'); return value.bundle.components.catalog;
}
export function readNativeRestartSettlement(ref: NativeSettlementRestartRef, wallet: UnlockedWallet, namespace: string) {
 const value = restart(ref); if (value.wallet !== wallet || value.bundle.components.settlement.namespace32 !== namespace) return backupFail('restart_settlement_identity'); return value.bundle.components.settlement;
}
export function readNativeRestartChild(ref: NativeSettlementRestartRef, namespace: string) {
 const value = restart(ref); if (value.bundle.components.child.namespace32 !== namespace) return backupFail('restart_child_identity'); return value.bundle.components.child;
}
export function readNativeRestartChildren(ref:NativeSettlementRestartRef) {
 const value=restart(ref);if(value.bundle.schema===1)return backupFail('restart_version');
 return nativeRestoreReleasedChildren(value.bundle);
}
async function compareNativeRestartRows(ref: NativeSettlementRestartRef): Promise<void> {
 const value = restart(ref), signal = nativeRestartSignal(ref);
 let catalog: NativeRecoveryCatalog | undefined, store: SettlementStore | undefined, protocol: ProtocolDatabase | undefined;
 const pending = new Set<Promise<unknown>>();
 const run = async <T>(work: () => Promise<T>): Promise<T> => {
  const job = Promise.resolve().then(() => { value.current(); return work(); }); pending.add(job);
  try { const result = await job; value.current(); return result; } finally { pending.delete(job); }
 };
 const abort = () => { void catalog?.close().catch(() => {}); void store?.close().catch(() => {}); protocol?.revoke(); };
 let failure: unknown;
 signal.addEventListener('abort', abort, { once: true });
 try {
  if (typeof globalThis.indexedDB?.databases !== 'function') return backupFail('restart_inventory_unsupported');
  const inventory = await run(() => indexedDB.databases());
  const names = new Set([...nativeBackupLedgerSet(value.bundle).map(row=>utxoLedgerDatabase(row.asset)), NATIVE_RECOVERY_DB, SETTLEMENT_DB, PROTOCOL_DB]);
  if (!Array.isArray(inventory) || inventory.length !== names.size) return backupFail('restart_database_inventory');
  for (const item of inventory) {
   if (!item || typeof item.name !== 'string' || item.version !== 1 || !names.delete(item.name)) return backupFail('restart_database_inventory');
  }
  if (names.size) return backupFail('restart_database_inventory');
  await run(() => value.owner.verifyNativeSettlementRestartLocal(value.lease));
  for(const row of nativeBackupLedgerSet(value.bundle))await run(()=>WalletKeystore.utxoSpendGateFor(value.wallet,row.asset).verifyNativeRestartRows(value.wallet,ref));
  catalog = new NativeRecoveryCatalog(value.wallet, await run(() => value.owner.captureNativeRecoveryCatalogCodec(value.wallet)));
  await run(() => catalog!.verifyNativeRestartRows(ref));
  store = new SettlementStore(value.wallet, await run(() => value.owner.captureSettlementCodec(value.wallet)));
  await run(() => store!.verifyNativeRestartRows(ref));
  const childNamespace=value.bundle.schema!==1?nativeRestoreReleasedChildren(value.bundle)[0]!.namespace32:value.bundle.components.child.namespace32;
  protocol = new ProtocolDatabase(hexToBytes(childNamespace), value.current, abort);
  if(value.bundle.schema!==1)await run(()=>protocol!.verifyReleasedManyFromNativeRestart(ref));
  else await run(() => protocol!.verifyReleasedFromRestart(ref));
  await run(() => value.owner.verifyNativeSettlementRestartLocal(value.lease));
 } catch (error) { failure = error; }
 const results = await Promise.allSettled([Promise.allSettled([...pending]), Promise.resolve().then(() => catalog?.close()),
  Promise.resolve().then(() => store?.close()), Promise.resolve().then(async () => { if (protocol) { protocol.revoke(); await protocol.drain(); protocol.close(); } })]);
 try { signal.removeEventListener('abort', abort); } catch (error) { failure = new AggregateError([...(failure ? [failure] : []), error], 'Native restart comparison or retirement failed.'); }
 const cleanup = results.flatMap(row => row.status === 'rejected' ? [row.reason] : []);
 if (cleanup.length) failure = new AggregateError([...(failure ? [failure] : []), ...cleanup], 'Native restart comparison or retirement failed.');
 if (failure) throw failure;
 value.current();
}
/** Keystore-only private delegation. All decoded components remain in this module. */
export function authenticateNativeSettlementRestart(owner:WalletKeystore,wallet:UnlockedWallet,lease:NativeSettlementRestartLease,
 archive:Uint8Array,expectedInput:NativeSettlementRestoreExpected,nonce:object):Promise<NativeSettlementRestartRef> {
 return authenticateNativeSettlementRestartVersion(owner,wallet,lease,archive,expectedInput,nonce,false);
}
export function authenticateNativeSettlementMultiRestart(owner:WalletKeystore,wallet:UnlockedWallet,lease:NativeSettlementRestartLease,
 archive:Uint8Array,expectedInput:NativeSettlementRestoreExpected,nonce:object):Promise<NativeSettlementRestartRef> {
 return authenticateNativeSettlementRestartVersion(owner,wallet,lease,archive,expectedInput,nonce,true);
}
export function authenticateCreatedArchiveRestart(owner:WalletKeystore,wallet:UnlockedWallet,lease:NativeSettlementRestartLease,
 archive:Uint8Array,expected:NativeSettlementRestoreExpected,nonce:object,challenge?:CreatedColdChallenge) {
 return authenticateNativeSettlementRestartVersion(owner,wallet,lease,archive,expected,nonce,'created-rehearsal',challenge);
}

async function authenticateNativeSettlementRestartVersion(owner:WalletKeystore,wallet:UnlockedWallet,lease:NativeSettlementRestartLease,
 archive:Uint8Array,expectedInput:NativeSettlementRestoreExpected,nonce:object,multi:boolean|'created-rehearsal',challenge?:CreatedColdChallenge):Promise<NativeSettlementRestartRef> {
 const expected = expectedContext(expectedInput), archiveDigest = hash(archive);
 WalletKeystore.consumeNativeSettlementRestartCapture(owner, wallet, lease, archiveDigest, nonce);
 const codec = await owner.captureNativeSettlementBackupCodec(wallet);
 let ref: NativeSettlementRestartRef | undefined, failure: unknown;
 try {
  WalletKeystore.assertNativeSettlementRestartLease(owner, wallet, lease, archiveDigest);
  const bundle = multi==='created-rehearsal'?await codec.openPreservedCreatedFile(archive):multi?codec.openMulti(archive):codec.open(archive), descriptor = validateSettlementDescriptor(bundle.selected.descriptorJson);
  const coldChallenge=challenge===undefined?undefined:readCreatedColdChallenge(challenge);
  if(coldChallenge&&(bundle.schema!==5||coldChallenge.file32!==archiveDigest))return backupFail('created_challenge');
  const multiCases=bundle.schema===5&&coldChallenge?codec.inspectCreatedReadyRows(bundle):bundle.schema!==1&&bundle.schema!==5?codec.inspectMulti(bundle):undefined;
  if (bundle.selected.caseId !== expected.caseId || bundle.selected.descriptorDigest32 !== expected.descriptorDigest32 || canonicalJson(bundle.source) !== canonicalJson(expected.source)
    || jsonHash(bundle.nativeMetadata) !== expected.metadataDigest32 || descriptor.backendIdentity32 !== settlementBackendIdentity(expected.backendUrl, expected.apiStyle)) return backupFail('restart_expected_case');
  ref = Object.freeze({ type: 'native-settlement-restart' });
  const current = () => WalletKeystore.assertNativeSettlementRestartLease(owner, wallet, lease, archiveDigest);
  restartReferences.set(ref, { owner, wallet, lease, archiveDigest, bundle,...(coldChallenge?{coldChallenge}:{}), ...(multiCases?{multiCases,verifiedCases:new Set<string>()}:{}),
    phase: 'authenticating', secondPassStarted: false, current });
  await compareNativeRestartRows(ref);
 } catch (error) { failure = error; }
 try { codec.close(); } catch (cleanup) { failure = new AggregateError([...(failure ? [failure] : []), cleanup], 'Native restart authentication or retirement failed.'); }
 if (failure) { if (ref) restartReferences.get(ref)!.phase = 'failed'; throw failure; }
 if (!ref) return backupFail('restart_authentication_unknown');
 const value = restart(ref); value.current(); value.phase = 'ready'; return ref;
}
/** Complete only a preservation rehearsal. The quarantine marker and all held operations remain in place. */
export async function finishCreatedArchiveRehearsal(ref:NativeSettlementRestartRef,owner:WalletKeystore,wallet:UnlockedWallet) {
 const value=restart(ref,['ready']);
 if(value.owner!==owner||value.wallet!==wallet||value.bundle.schema!==5||value.coldChallenge)return backupFail('restart_version');
 const bundle=value.bundle;
 try{
   let start!:()=>void;
   const read=new Promise<void>((resolve,reject)=>{start=()=>{void compareNativeRestartRows(ref).then(resolve,reject);};});
   WalletKeystore.trackNativeSettlementRestartLease(owner,value.lease,read);start();
   await read;value.current();value.phase='verified';
   await completeNativeSettlementRestart(ref);
   return Object.freeze({kind:'created-archive-quarantine-reopened' as const,archiveDigest32:value.archiveDigest,
     readyCases:bundle.children.length,preservedChildren:1 as const,financialAuthority:false as const});
 }catch(error){
   try{await closeNativeSettlementRestart(ref);}catch(cleanup){throw new AggregateError([error,cleanup],'Preservation rehearsal retirement failed.');}
   throw error;
 }
}

/** One fixed probe, actual original owner identity, no caller-selected case or metadata. */
export function consumeNativeSettlementRestartProbe(ref: NativeSettlementRestartRef, owner: WalletKeystore, wallet: UnlockedWallet): NativeSettlementRestartProjection {
 const value = restart(ref, ['ready']); if (value.owner !== owner || value.wallet !== wallet) return backupFail('restart_wallet_identity');
 if(value.multiCases||value.bundle.schema===5)return backupFail('restart_version');
 value.phase = 'probing';
 return Object.freeze({ caseId: value.bundle.selected.caseId, archiveDigest32: value.archiveDigest, metadataDigest32: jsonHash(value.bundle.nativeMetadata),
  metadata: backupMetadata(value.bundle.nativeMetadata), source: Object.freeze({ ...value.bundle.source }) });
}
/** Fixed-order V2 case selection; callers cannot choose or omit a historical case. */
export function consumeNativeSettlementMultiRestartProbe(ref:NativeSettlementRestartRef,owner:WalletKeystore,wallet:UnlockedWallet) {
 const value=restart(ref,['ready','probing']);if(value.owner!==owner||value.wallet!==wallet||!value.multiCases||!value.verifiedCases||value.activeCase)return backupFail('restart_reference');
 const next=value.multiCases.find(row=>!value.verifiedCases!.has(row.caseId));if(!next)return null;
 value.phase='probing';value.activeCase=next.caseId;return Object.freeze({...next,source:Object.freeze({...value.bundle.source}),
  ...(value.bundle.schema===4||value.bundle.schema===5?{retainedHistoryArchive:true as const}:{}),
  ...(value.bundle.schema===5&&value.coldChallenge?{createdColdVerification:true as const}:{}),
  archiveDigest32:value.archiveDigest,metadataDigest32:jsonHash(value.bundle.nativeMetadata),selected:next.caseId===value.bundle.selected.caseId,metadata:next.caseId===value.bundle.selected.caseId?value.bundle.nativeMetadata:null});
}
/** Issue one owner-local opener check for the active case of a challenged V5 restart. */
export function claimCreatedColdRestartCase(ref:NativeSettlementRestartRef,owner:WalletKeystore,wallet:UnlockedWallet,id:string):()=>void {
 const current=()=>{
  const value=restart(ref,['probing']);
  if(value.owner!==owner||value.wallet!==wallet||value.bundle.schema!==5||!value.coldChallenge||value.activeCase!==id)
   return backupFail('restart_reference');
  return value;
 };
 const value=current();
 if(value.openedCreatedColdCase===id)return backupFail('restart_reference');
 value.openedCreatedColdCase=id;
 return ()=>{current();};
}
/** The proof must come from the exact live native historical actor for this case. */
export function confirmNativeSettlementMultiRestartCase(ref:NativeSettlementRestartRef,owner:WalletKeystore,wallet:UnlockedWallet,proof:NativeOriginalChildProof|NativeRetainedHistoryProof):void {
 const value=restart(ref,['probing']);if(value.owner!==owner||value.wallet!==wallet||!value.multiCases||!value.verifiedCases||!value.activeCase)return backupFail('restart_reference');
 const expected=value.multiCases.find(row=>row.caseId===value.activeCase);if(!expected)return backupFail('restart_reference');
 if (expected.history)
  assertNativeRestartHistory(proof as NativeRetainedHistoryProof,wallet,{...expected,history:expected.history});
 else assertNativeOriginalChildProof(proof as NativeOriginalChildProof,wallet,expected);
 value.current();
 value.verifiedCases.add(expected.caseId);delete value.activeCase;value.current();
}

export function trackNativeSettlementRestartProbe(ref: NativeSettlementRestartRef, owner: WalletKeystore, wallet: UnlockedWallet, task: Promise<unknown>): void {
 const value = restart(ref, ['probing']); if (value.owner !== owner || value.wallet !== wallet) return backupFail('restart_wallet_identity'); WalletKeystore.trackNativeSettlementRestartLease(owner, value.lease, task);
}
/** Fresh owner-local instances, after the historical native/store instance has closed. */
export async function verifyNativeSettlementRestartRows(ref: NativeSettlementRestartRef): Promise<void> {
 const value = restart(ref, ['probing']); if (value.secondPassStarted) return backupFail('restart_verification_repeated');
 if(value.multiCases&&(!value.verifiedCases||value.activeCase||value.verifiedCases.size!==value.multiCases.length))return backupFail('restart_cases_unverified');
 value.secondPassStarted = true;
 try { await compareNativeRestartRows(ref); value.current(); value.phase = 'verified'; }
 catch (error) { value.phase = 'failed'; throw error; }
}
export function assertNativeSettlementRestartCompleted(ref: NativeSettlementRestartRef, owner: WalletKeystore, lease: NativeSettlementRestartLease): void {
 const value = restartReferences.get(ref);
 if (!value || value.owner !== owner || value.lease !== lease || value.phase !== 'completed') return backupFail('restart_completion'); value.current();
}
/** Readonly lifetime completion only. This does not attest a native probe or grant funding. */
export async function completeNativeSettlementRestart(ref: NativeSettlementRestartRef): Promise<void> {
 const value = restart(ref, ['verified']); value.phase = 'completed';
 try { await value.owner.completeNativeSettlementRestartLease(value.lease, ref);value.completionRechecked=true; }
 catch (error) { value.phase = 'failed'; try { await value.owner.closeNativeSettlementRestartLease(value.lease); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Native restart completion or retirement failed.'); } throw error; }
}
/** One claim only after every Ready child, both historical dispositions, and the archived
 * Created child authenticated, the second database read retired, and the owner rechecked its lease. */
export function consumeCompletedCreatedChallenge(ref:NativeSettlementRestartRef,wallet:UnlockedWallet):CreatedColdChallenge {
 const value=restartReferences.get(ref);
 if(!value||value.wallet!==wallet||value.bundle.schema!==5||!value.coldChallenge||value.phase!=='completed'
   ||!value.completionRechecked||!value.secondPassStarted||!value.multiCases||!value.verifiedCases||value.activeCase
   ||value.verifiedCases.size!==value.multiCases.length||value.multiCases.some(row=>!value.verifiedCases!.has(row.caseId)))
   return backupFail('created_cold_readback');
 value.owner.assertUnlockedWallet(wallet);
 const challenge=value.coldChallenge;delete value.coldChallenge;return challenge;
}
export async function closeNativeSettlementRestart(ref: NativeSettlementRestartRef): Promise<void> {
 const value = ref && typeof ref === 'object' ? restartReferences.get(ref) : undefined;
 if (!value) return backupFail('restart_reference'); value.phase = 'failed'; await value.owner.closeNativeSettlementRestartLease(value.lease);
}
