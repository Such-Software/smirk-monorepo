import { nativePairFromDirection, nativePairFromAlgorithm, nativePairAlgorithm, LEGACY_NATIVE_CHAIN_PAIR, nativePairFromAssets, type NativeUtxoAsset, type NativeChainPair, type NativePairDirection } from './chain-pair';
import {nativeSwapDeadlineObservation,type NativeSwapDeadlineObservation} from './deadline-observation';
import { validateSpendLedgerBackup, decodeSpendLedgerBackup, type SpendLedgerBackupEnvelope } from '../../payments/spend-ledger-backup';
/** Fixed encrypted Ready-maker archive data. No value in this module grants an action. */
import { sha256 } from '@noble/hashes/sha256';
import {encryptWithAad,decryptWithAad} from '../../crypto';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { canonicalJson } from '../../state/session-state';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from './settlement-backup-format';
import { validateRecoveryDescriptor, nativeRecoveryLocatorId, nativeRecoveryNamespace,
  nativeRecoveryEnvelopeDigest, validateRecoveryEnvelope, type NativeRecoveryEnvelope,
  type NativeRecoveryCatalogCodec } from './protocol-recovery';
import { settlementNamespace, settlementCaseId, validateSettlementDescriptor, validateSettlementEnvelope,
  settlementEnvelopeDigest, MAX_SETTLEMENT_RECORD, type SettlementEnvelope, type SettlementCodec } from './settlement-record';
import { utxoLedgerNamespace, utxoRecordAsset, validateLtcLedgerEnvelope, allLtcLedgerRows, assertPendingBackupAssociation, assertNativeBackupUnsignedOperation, assertNativeBackupReservation, assertNativeBackupAssociationForInspection,
  type OriginalLtcInputIdentity, type WalletLtcLedgerEnvelope } from '../../payments/utxo-spend-ledger';
import type { WalletLtcLedgerCodec } from '../../keystore';
import { matchesCreatedReadyHistory, selectedPrivateC8ReadyHistory } from '../../internal/native-private-c8-history';

const encoder = new TextEncoder();
const MAGIC = new Uint8Array([83, 77, 75, 82, 66, 75, 80, 1]);
export const NATIVE_SETTLEMENT_BACKUP_PURPOSE = 'native-maker-settlement-backup-v1';
export const NATIVE_SETTLEMENT_BACKUP_ALGORITHM = 'BasicSwap/LTC-WOW/leader-settlement/v1';
const hash = (bytes: Uint8Array): string => bytesToHex(sha256(bytes));
export class NativeSettlementBackupRefusal extends Error {
  constructor(readonly cause: string) { super(`Native settlement backup refused: ${cause}.`); }
}
export function backupFail(cause: string): never { throw new NativeSettlementBackupRefusal(cause); }
function object(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) return backupFail('schema');
  const props = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(input).length !== keys.length || keys.some(key => !props[key] || !('value' in props[key]!))) return backupFail('schema');
  return Object.fromEntries(keys.map(key => [key, props[key]!.value]));
}
function digest(input: unknown): string {
  if (typeof input !== 'string' || !/^[0-9a-f]{64}$/.test(input)) return backupFail('digest');
  return input;
}
function integer(input: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < minimum || input > maximum) return backupFail('integer');
  return input;
}
function u64(input: unknown): string {
  if (typeof input !== 'string' || !/^[1-9][0-9]{0,19}$/.test(input) || BigInt(input) > (1n << 64n) - 1n) return backupFail('u64');
  return input;
}
function text(input: unknown, maximum: number): string {
  if (typeof input !== 'string' || !input.length || input.length > maximum || encoder.encode(input).length > maximum) return backupFail('bounds');
  return input;
}
function ciphertext(input: unknown, maximum: number): string {
  if (typeof input !== 'string' || input.length < 80 || input.length > maximum * 2 || input.length % 2 !== 0 || !/^[0-9a-f]+$/.test(input)) return backupFail('ciphertext');
  return input;
}
/** Reject accessors/cycles and account aggregate data before canonical encoding or copies. */
function prewalk(input: unknown): void {
  const seen = new Set<object>(); let units = 0, nodes = 0;
  const visit = (value: unknown, depth: number) => {
    if (++nodes > 8192 || depth > 16) return backupFail('capacity');
    if (typeof value === 'string') { units += value.length; }
    else if (typeof value === 'number') { if (!Number.isFinite(value)) return backupFail('schema'); units += 24; }
    else if (value === null || typeof value === 'boolean') units += 5;
    else if (value && typeof value === 'object') {
      if (seen.has(value)) return backupFail('schema'); seen.add(value);
      const props = Object.getOwnPropertyDescriptors(value);
      if (Array.isArray(value)) {
        if (value.length > 256 || Reflect.ownKeys(value).length !== value.length + 1) return backupFail('capacity');
        for (let n = 0; n < value.length; n++) {
          const prop = props[n]; if (!prop || !('value' in prop)) return backupFail('schema'); visit(prop.value, depth + 1);
        }
      } else {
        if (![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).length > 32) return backupFail('schema');
        for (const key of Reflect.ownKeys(value)) {
          if (typeof key !== 'string' || !props[key] || !('value' in props[key]!)) return backupFail('schema');
          units += key.length + 4; visit(props[key]!.value, depth + 1);
        }
      }
      seen.delete(value);
    } else return backupFail('schema');
    if (units > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return backupFail('capacity');
  };
  visit(input, 0);
}
export type BackupCipherEnvelope = Readonly<{ schema: 1; kind: string; namespace: string; genesis: string;
  id: string; revision: number; ciphertextHex: string }>;
export type BackupLedgerEnvelope = SpendLedgerBackupEnvelope;
export interface NativeSettlementBackupComponents {
  readonly ltc: Readonly<{ namespace32: string; ledger: BackupLedgerEnvelope;
    latch: Readonly<{ present: true; value: Readonly<{ schema: 1; fingerprint: string; namespace: string; genesis: string; state: 'Enrolled' }>; digest32: string }>;
    addressBook: Readonly<{ present: true; value: Readonly<{ version: 1; usedReceiveHigh: number; receiveHigh: number; changeNext: number; changeUsedHigh: number }>; digest32: string }> }>;
  readonly catalog: Readonly<{ namespace32: string; anchor: BackupCipherEnvelope; index: BackupCipherEnvelope; locators: readonly BackupCipherEnvelope[] }>;
  readonly settlement: Readonly<{ namespace32: string; anchor: BackupCipherEnvelope; index: BackupCipherEnvelope; cases: readonly BackupCipherEnvelope[] }>;
  readonly child: Readonly<{ namespace32: string;
    fence: Readonly<{ present: true; value: Readonly<{ version: 1; token32: string; state: 'released' }> }>;
    record: Readonly<{ present: true; ciphertextHex: string; digest32: string }> }>;
}
export interface NativeSettlementBackupMetadata {
  readonly deadlines?: NativeSwapDeadlineObservation | null;
  readonly schema: 1; readonly tag: 'leader-settlement'; readonly session32: string; readonly graphDigest32: string;
  readonly preparationDigest32: string; readonly capsuleDigest32: string; readonly checkpointDigest32: string;
  readonly checkpointRevision: string; readonly unsignedLockTxid: string; readonly fundingReady: false;
  readonly fundingObserved: boolean; readonly watchAcknowledged: boolean;
  readonly messageExpiresAt: Readonly<{ msg4: string; msg5: string }>;
  readonly fundingValidUntil: string; readonly wowWatchAddress: string; readonly wowRestoreOrigin: string;
  readonly effects: readonly Readonly<{ kind: string; digest32: string; attempts: number; state: string }>[];
}
export interface NativeSettlementBackupBundle {
  readonly schema: 1; readonly kind: 'ready-maker-backup'; readonly fingerprint: string;
  readonly selected: Readonly<{ caseId: string; descriptorJson: string; descriptorDigest32: string; locatorId: string; protocolNamespace32: string }>;
  readonly source: Readonly<{ sourceCommit40: string; nativeInputsDigest32: string; productWasmDigest32: string;
    productGlueDigest32: string; walletWasmDigest32: string; algorithmId: string }>;
  readonly nativeMetadata: NativeSettlementBackupMetadata;
  readonly components: NativeSettlementBackupComponents;
}
export function backupMetadata(input: unknown): NativeSettlementBackupMetadata {
  const hasDeadlines=Boolean(input&&typeof input==='object'&&Object.hasOwn(input,'deadlines'));
  const value = object(input, ['schema', 'tag', 'session32', 'graphDigest32', 'preparationDigest32', 'capsuleDigest32',
    'checkpointDigest32', 'checkpointRevision', 'unsignedLockTxid', 'fundingReady', 'fundingObserved', 'watchAcknowledged',
    'messageExpiresAt', 'fundingValidUntil', 'wowWatchAddress', 'wowRestoreOrigin', 'effects',...(hasDeadlines?['deadlines']:[])]);
  let deadlines:NativeSwapDeadlineObservation|null=null;
  if(hasDeadlines){try{if(value.deadlines===undefined)return backupFail('metadata');deadlines=nativeSwapDeadlineObservation(value.deadlines);}catch{return backupFail('metadata');}}
  if (value.schema !== 1 || value.tag !== 'leader-settlement' || value.fundingReady !== false
    || typeof value.fundingObserved !== 'boolean' || typeof value.watchAcknowledged !== 'boolean') return backupFail('metadata');
  const expiry = object(value.messageExpiresAt, ['msg4', 'msg5']);
  if (!Array.isArray(value.effects) || value.effects.length < 4 || value.effects.length > 5) return backupFail('effects');
  const seen = new Set<string>();
  const effects = value.effects.map(input => {
    const row = object(input, ['kind', 'digest32', 'attempts', 'state']);
    if (typeof row.kind !== 'string' || !['msg4', 'msg5', 'refund', 'refund-spend', 'wow-sweep'].includes(row.kind) || seen.has(row.kind)
      || typeof row.state !== 'string' || !['prepared', 'intent', 'submitted', 'unknown', 'confirmed'].includes(row.state)) return backupFail('effects');
    seen.add(row.kind); return Object.freeze({ kind: row.kind, digest32: digest(row.digest32), attempts: integer(row.attempts, 0, 0xffff_ffff), state: row.state });
  });
  if (['msg4', 'msg5', 'refund', 'refund-spend'].some(kind => !seen.has(kind))) return backupFail('effects');
  const address = text(value.wowWatchAddress, 256); if (!/^[A-Za-z0-9]+$/.test(address)) return backupFail('metadata');
  return Object.freeze({ schema: 1, tag: 'leader-settlement', ...(hasDeadlines?{deadlines}:{}), session32: digest(value.session32), graphDigest32: digest(value.graphDigest32),
    preparationDigest32: digest(value.preparationDigest32), capsuleDigest32: digest(value.capsuleDigest32), checkpointDigest32: digest(value.checkpointDigest32),
    checkpointRevision: u64(value.checkpointRevision), unsignedLockTxid: digest(value.unsignedLockTxid), fundingReady: false,
    fundingObserved: value.fundingObserved, watchAcknowledged: value.watchAcknowledged,
    messageExpiresAt: Object.freeze({ msg4: u64(expiry.msg4), msg5: u64(expiry.msg5) }), fundingValidUntil: u64(value.fundingValidUntil),
    wowWatchAddress: address, wowRestoreOrigin: u64(value.wowRestoreOrigin), effects: Object.freeze(effects) });
}
function cipherEnvelope(input: unknown, namespace: string, kinds: readonly string[], maximum: number): BackupCipherEnvelope {
  const value = object(input, ['schema', 'kind', 'namespace', 'genesis', 'id', 'revision', 'ciphertextHex']);
  if (value.schema !== 1 || value.namespace !== namespace || typeof value.kind !== 'string' || !kinds.includes(value.kind)) return backupFail('envelope');
  const id = value.kind === 'anchor' || value.kind === 'index' ? value.kind : digest(value.id);
  if (value.id !== id) return backupFail('envelope');
  return Object.freeze({ schema: 1, kind: value.kind, namespace, genesis: digest(value.genesis), id,
    revision: integer(value.revision, 1), ciphertextHex: ciphertext(value.ciphertextHex, maximum) });
}
function rows(input: unknown, namespace: string, kind: string, maximum: number): readonly BackupCipherEnvelope[] {
  if (!Array.isArray(input) || input.length > 256) return backupFail('capacity');
  let previous = '';
  return Object.freeze(input.map(raw => { const row = cipherEnvelope(raw, namespace, [kind], maximum);
    if (row.id <= previous) return backupFail('key_order'); previous = row.id; return row; }));
}
export function backupComponents(input: unknown, fingerprint: string, pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR): NativeSettlementBackupComponents {
  prewalk(input);
  const all = object(input, ['ltc', 'catalog', 'settlement', 'child']);
  const ltc = object(all.ltc, ['namespace32', 'ledger', 'latch', 'addressBook']), ns = utxoLedgerNamespace(fingerprint,pair.utxoAsset);
  if (ltc.namespace32 !== ns) return backupFail('wallet_identity');
  const ledger = validateSpendLedgerBackup(ltc.ledger, ns, 4 * 1024 * 1024 + 40, backupFail);
  if(utxoRecordAsset(ledger)!==pair.utxoAsset) return backupFail('ledger_asset');
  const marker = object(ltc.latch, ['present', 'value', 'digest32']), latch = object(marker.value, ['schema', 'fingerprint', 'namespace', 'genesis', 'state']);
  if (marker.present !== true || latch.schema !== 1 || latch.fingerprint !== fingerprint || latch.namespace !== ns
    || latch.genesis !== ledger.genesis || latch.state !== 'Enrolled' || hash(encoder.encode(canonicalJson(latch))) !== marker.digest32) return backupFail('latch');
  const rawBook = object(ltc.addressBook, ['present', 'value', 'digest32']);
  const book = object(rawBook.value, ['version', 'usedReceiveHigh', 'receiveHigh', 'changeNext', 'changeUsedHigh']);
  const usedReceiveHigh = integer(book.usedReceiveHigh, -1, 0x7fff_ffff), receiveHigh = integer(book.receiveHigh, 0, 0x7fff_ffff);
  const changeNext = integer(book.changeNext, 0, 0x7fff_ffff), changeUsedHigh = integer(book.changeUsedHigh, -1, 0x7fff_fffe);
  if (rawBook.present !== true || book.version !== 1 || receiveHigh < usedReceiveHigh || changeNext < changeUsedHigh + 1
    || hash(encoder.encode(canonicalJson(book))) !== rawBook.digest32) return backupFail('address_book');
  const catalog = object(all.catalog, ['namespace32', 'anchor', 'index', 'locators']), cns = nativeRecoveryNamespace(fingerprint);
  const settlement = object(all.settlement, ['namespace32', 'anchor', 'index', 'cases']), sns = settlementNamespace(fingerprint);
  if (catalog.namespace32 !== cns || settlement.namespace32 !== sns) return backupFail('wallet_identity');
  const child = object(all.child, ['namespace32', 'fence', 'record']), fence = object(child.fence, ['present', 'value']);
  const fv = object(fence.value, ['version', 'token32', 'state']), record = object(child.record, ['present', 'ciphertextHex', 'digest32']);
  const wire = ciphertext(record.ciphertextHex, 2 * 1024 * 1024);
  if (fence.present !== true || record.present !== true || fv.version !== 1 || fv.state !== 'released' || !/[1-9a-f]/.test(digest(fv.token32))
    || hash(hexToBytes(wire)) !== record.digest32) return backupFail('released_child');
  return Object.freeze({ ltc: Object.freeze({ namespace32: ns, ledger,
    latch: Object.freeze({ present: true, value: Object.freeze(latch) as NativeSettlementBackupComponents['ltc']['latch']['value'], digest32: digest(marker.digest32) }),
    addressBook: Object.freeze({ present: true, value: Object.freeze({ version: 1, usedReceiveHigh, receiveHigh, changeNext, changeUsedHigh }), digest32: digest(rawBook.digest32) }) }),
    catalog: Object.freeze({ namespace32: cns, anchor: cipherEnvelope(catalog.anchor, cns, ['anchor'], 128 * 1024 + 40),
      index: cipherEnvelope(catalog.index, cns, ['index'], 128 * 1024 + 40), locators: rows(catalog.locators, cns, 'locator', 256 * 1024 + 40) }),
    settlement: Object.freeze({ namespace32: sns, anchor: cipherEnvelope(settlement.anchor, sns, ['anchor'], MAX_SETTLEMENT_RECORD + 40),
      index: cipherEnvelope(settlement.index, sns, ['index'], MAX_SETTLEMENT_RECORD + 40), cases: rows(settlement.cases, sns, 'case', MAX_SETTLEMENT_RECORD + 40) }),
    child: Object.freeze({ namespace32: digest(child.namespace32), fence: Object.freeze({ present: true, value: Object.freeze({ version: 1, token32: digest(fv.token32), state: 'released' }) }),
      record: Object.freeze({ present: true, ciphertextHex: wire, digest32: digest(record.digest32) }) }) });
}
/** Both complete component identities must agree, including ciphertext and lease fences. No rollback claim. */
export function assertBackupComponentsUnchanged(first: NativeSettlementBackupComponents, second: NativeSettlementBackupComponents, fingerprint: string, pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR): void {
  const a = backupComponents(first, fingerprint,pair), b = backupComponents(second, fingerprint,pair);
  if (canonicalJson(a) !== canonicalJson(b)) return backupFail('changed_between_passes');
}
export function validateNativeSettlementBackupBundle(input: unknown): NativeSettlementBackupBundle {
  prewalk(input);
  const value = object(input, ['schema', 'kind', 'fingerprint', 'selected', 'source', 'nativeMetadata', 'components']);
  if (value.schema !== 1 || value.kind !== 'ready-maker-backup') return backupFail('schema');
  const fingerprint = digest(value.fingerprint), selected = object(value.selected, ['caseId', 'descriptorJson', 'descriptorDigest32', 'locatorId', 'protocolNamespace32']);
  const descriptorJson = text(selected.descriptorJson, 384 * 1024), descriptor = validateSettlementDescriptor(descriptorJson);
  const recovery = validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
  const original = JSON.parse(recovery.ownerDescriptorJson) as { backendIdentity32: string; direction: NativePairDirection };
  const pair=nativePairFromDirection(original.direction).pair;
  const expectedWalletScope = hash(concatBytes(encoder.encode('Smirk/native-wallet-scope/v1\0'), hexToBytes(fingerprint), new Uint8Array([1])));
  if (recovery.session.walletScope32 !== expectedWalletScope || descriptor.backendIdentity32 !== original.backendIdentity32
    || descriptor.session32 !== recovery.session32 || descriptor.graphDigest32 !== recovery.graphDigest32
    || descriptor.reservationOperation32 !== recovery.reservation.operationId || descriptor.planDigest32 !== recovery.reservation.planDigest
    || descriptor.authorityHistory32 !== recovery.reservation.authorityHistory) return backupFail('association');

  const source = object(value.source, ['sourceCommit40', 'nativeInputsDigest32', 'productWasmDigest32', 'productGlueDigest32', 'walletWasmDigest32', 'algorithmId']);
  if (typeof source.sourceCommit40 !== 'string' || !/^[0-9a-f]{40}$/.test(source.sourceCommit40) || source.algorithmId !== nativePairAlgorithm(pair,'leader-settlement'))
    return backupFail('source');
  const metadata = backupMetadata(value.nativeMetadata), components = backupComponents(value.components, fingerprint,pair);
  const caseId = settlementCaseId(components.settlement.namespace32, descriptorJson);
  if (selected.caseId !== caseId || selected.descriptorDigest32 !== hash(encoder.encode(descriptorJson))
    || selected.locatorId !== descriptor.readyLocatorId || selected.locatorId !== nativeRecoveryLocatorId(descriptor.recoveryDescriptorJson)
    || selected.protocolNamespace32 !== recovery.protocolNamespace32 || components.child.namespace32 !== recovery.protocolNamespace32
    || metadata.session32 !== descriptor.session32 || metadata.graphDigest32 !== descriptor.graphDigest32
    || metadata.unsignedLockTxid !== descriptor.unsignedLockTxid || metadata.fundingValidUntil !== JSON.parse(descriptor.policyJson).fundingValidUntil
    || metadata.wowRestoreOrigin !== JSON.parse(descriptor.policyJson).wowRestoreOrigin
    || components.catalog.locators.length !== 1 || components.catalog.locators[0]!.id !== selected.locatorId
    || components.settlement.cases.length !== 1 || components.settlement.cases[0]!.id !== caseId) return backupFail('association');
  return Object.freeze({ schema: 1, kind: 'ready-maker-backup', fingerprint, selected: Object.freeze({ caseId, descriptorJson,
    descriptorDigest32: digest(selected.descriptorDigest32), locatorId: digest(selected.locatorId), protocolNamespace32: recovery.protocolNamespace32 }),
    source: Object.freeze({ sourceCommit40: source.sourceCommit40, nativeInputsDigest32: digest(source.nativeInputsDigest32),
      productWasmDigest32: digest(source.productWasmDigest32), productGlueDigest32: digest(source.productGlueDigest32),
      walletWasmDigest32: digest(source.walletWasmDigest32), algorithmId: source.algorithmId as string }), nativeMetadata: metadata, components });
}
/** Version 2 retains every released child beside the complete encrypted indexes.
 * Structural validation is not source-V6 authentication or restore admission.
 */
export interface NativeSettlementBackupBundleV2 {
  readonly schema:2; readonly kind:'ready-maker-multicase-backup';
  readonly fingerprint:string; readonly selected:NativeSettlementBackupBundle['selected'];
  readonly source:NativeSettlementBackupBundle['source']; readonly nativeMetadata:NativeSettlementBackupMetadata;
  readonly components:NativeSettlementBackupComponents;
  readonly children:readonly Readonly<{child:NativeSettlementBackupComponents['child'];originalChildDigest32:string}>[];
}
/** V3 retains the complete wallet-wide indexes and explicitly separates each UTXO ledger. */
export interface NativeSettlementBackupBundleV3 extends Omit<NativeSettlementBackupBundleV2,'schema'|'kind'> {
  readonly schema:3; readonly kind:'ready-maker-mixed-pair-backup';
  readonly ledgers:readonly Readonly<{asset:NativeUtxoAsset;inventory:NativeSettlementBackupComponents['ltc']}>[];
}
export type NativeRetainedHistory =
  | Readonly<{ caseId: string; disposition: 'confirmed-refund'; capsuleDigest32: string; fundingWireDigest32: string; refundSpendTxid32: string }>
  | Readonly<{ caseId: string; disposition: 'retained-unsigned'; original: Readonly<OriginalLtcInputIdentity> }>;

export interface NativeSettlementBackupBundleV4 extends Omit<NativeSettlementBackupBundleV3, 'schema' | 'kind'> {
  readonly schema: 4;
  readonly kind: 'ready-maker-retained-history-backup';
  readonly history: readonly NativeRetainedHistory[];
}

/** A preserved pre-Ready checkpoint has neither a Ready catalog entry nor a settlement capsule. */
export interface NativeSettlementCreatedArchive extends Omit<NativeSettlementBackupBundleV4,'schema'|'kind'> {
  readonly schema:5; readonly kind:'ready-maker-preserved-created-backup';
  readonly preserved:Readonly<{packetSha256:string;operation32:string;planDigest32:string;session32:string;
    graphDigest32:string;child:NativeSettlementBackupComponents['child']}>;
}

/** Structural codec only. Old reader entry points continue to reject this new format. */
export function validateNativeSettlementCreatedArchive(input:unknown):NativeSettlementCreatedArchive {
  prewalk(input);
  const row=object(input,['schema','kind','fingerprint','selected','source','nativeMetadata','components','children','ledgers','history','preserved']);
  if(row.schema!==5||row.kind!=='ready-maker-preserved-created-backup')return backupFail('schema');
  const {preserved,...base}=row;
  const ready=validateNativeSettlementBackupBundleV4({...base,schema:4,kind:'ready-maker-retained-history-backup'});
  const c8=selectedPrivateC8ReadyHistory(ready.fingerprint);
  // Archived two-proof files remain readable. New C8 export and funding recheck the exact live proof set.
  if(ready.source.algorithmId!==NATIVE_SETTLEMENT_BACKUP_ALGORITHM||
    !(matchesCreatedReadyHistory(ready.history,null)||(c8&&matchesCreatedReadyHistory(ready.history,c8))))
    return backupFail('history_binding');
  const detail=object(preserved,['packetSha256','operation32','planDigest32','session32','graphDigest32','child']);
  if(detail.packetSha256!=='b83e6e17011458a493172b6c7abf79822e013984b185f1e72f17cd30b4e8ce81')return backupFail('created_packet');
  const session32=digest(detail.session32);
  const child=backupComponents({...ready.components,child:detail.child},ready.fingerprint,LEGACY_NATIVE_CHAIN_PAIR).child;
  if(child.namespace32!==hash(concatBytes(encoder.encode('Smirk/reverse-requester-leader/protocol-namespace/v1\0'),hexToBytes(session32)))||
    ready.children.some(x=>x.child.namespace32===child.namespace32))return backupFail('child_association');
  return Object.freeze({...ready,schema:5,kind:'ready-maker-preserved-created-backup',
    preserved:Object.freeze({packetSha256:detail.packetSha256,operation32:digest(detail.operation32),planDigest32:digest(detail.planDigest32),
      session32,graphDigest32:digest(detail.graphDigest32),child})});
}

export function encodeNativeSettlementCreatedArchive(input:unknown):Uint8Array {
  const body=encoder.encode(canonicalJson(validateNativeSettlementCreatedArchive(input)));
  if(body.length>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');
  return body;
}

export function decodeNativeSettlementCreatedArchive(bytes:Uint8Array):NativeSettlementCreatedArchive {
  if(!(bytes instanceof Uint8Array)||bytes.length>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');
  let text:string,input:unknown;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);input=JSON.parse(text);}catch{return backupFail('encoding');}
  const value=validateNativeSettlementCreatedArchive(input);
  if(canonicalJson(value)!==text)return backupFail('encoding');
  return value;
}

/** Authenticate exactly the file supplied by the reader, including its wallet and direction. */
export function openNativeCreatedArchiveFile(file:Uint8Array,fingerprint:string,key:Uint8Array,
 codecs:Readonly<Record<NativeUtxoAsset,WalletLtcLedgerCodec>>,catalog:NativeRecoveryCatalogCodec,settlement:SettlementCodec):NativeSettlementCreatedArchive {
  const {header,ciphertext}=decodeNativeBackup(file);
  if(header.fingerprint!==fingerprint)return backupFail('wallet_identity');
  let body:Uint8Array;
  try{body=decryptWithAad(ciphertext,key,backupAad(header));}catch{return backupFail('authentication');}
  try{
    const reopened=decodeNativeSettlementCreatedArchive(body);
    if(reopened.fingerprint!==fingerprint)return backupFail('wallet_identity');
    if(nativeSettlementBackupDirection(reopened)!==header.direction)return backupFail('direction');
    inspectNativeSettlementCreatedArchive(reopened,codecs,catalog,settlement);
    return reopened;
  }finally{body.fill(0);}
}

/** Seal then read the same bytes using the existing wallet file header, AAD and scoped key.
 * This copies data only. The caller owns key lifetime and native source authentication. */
export function roundTripNativeCreatedArchiveFile(input:NativeSettlementCreatedArchive,fingerprint:string,encryptedKeystoreJson:string,
 key:Uint8Array,codecs:Readonly<Record<NativeUtxoAsset,WalletLtcLedgerCodec>>,catalog:NativeRecoveryCatalogCodec,settlement:SettlementCodec):Uint8Array {
  const verified=validateNativeSettlementCreatedArchive(input);
  if(verified.fingerprint!==fingerprint)return backupFail('wallet_identity');
  inspectNativeSettlementCreatedArchive(verified,codecs,catalog,settlement);
  const body=encodeNativeSettlementCreatedArchive(verified);
  try{
    const header=backupHeader(fingerprint,encryptedKeystoreJson,body.length+40,nativeSettlementBackupDirection(verified));
    const aad=backupAad(header);
    if(12+aad.length+header.ciphertextBytes>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');
    const file=encodeNativeBackup(header,encryptWithAad(body,key,aad));
    const reopened=openNativeCreatedArchiveFile(file,fingerprint,key,codecs,catalog,settlement);
    if(canonicalJson(reopened)!==canonicalJson(verified))return backupFail('changed_between_passes');
    return file;
  }finally{body.fill(0);}
}

export type NativeSettlementMultiBackupBundle = NativeSettlementBackupBundleV2 | NativeSettlementBackupBundleV3 | NativeSettlementBackupBundleV4;

export function validateNativeSettlementBackupBundleV4(input: unknown): NativeSettlementBackupBundleV4 {
  prewalk(input);
  const value = object(input, ['schema', 'kind', 'fingerprint', 'selected', 'source', 'nativeMetadata', 'components', 'children', 'ledgers', 'history']);
  if (value.schema !== 4 || value.kind !== 'ready-maker-retained-history-backup' || !Array.isArray(value.history))
    return backupFail('schema');
  const { history: raw, ...common } = value;
  const bundle = validateNativeSettlementBackupBundleV3({...common, schema: 3, kind: 'ready-maker-mixed-pair-backup'});
  if (!raw.length || raw.length >= bundle.children.length) return backupFail('history_count');
  const caseIds = new Set(bundle.components.settlement.cases.map(row => row.id));
  let previous = '';
  const history = raw.map((entry): NativeRetainedHistory => {
    if (!entry || typeof entry !== 'object') return backupFail('history_binding');
    const retained = (entry as { disposition?: unknown }).disposition;
    const row = object(entry, retained === 'confirmed-refund' ? ['caseId', 'disposition', 'capsuleDigest32', 'fundingWireDigest32', 'refundSpendTxid32']
      : ['caseId', 'disposition', 'original']);
    const caseId = digest(row.caseId);
    if (!caseIds.has(caseId) || caseId === bundle.selected.caseId || caseId <= previous) return backupFail('history_binding');
    previous = caseId;
    if (retained === 'confirmed-refund')
      return Object.freeze({caseId, disposition: retained, capsuleDigest32: digest(row.capsuleDigest32), fundingWireDigest32: digest(row.fundingWireDigest32), refundSpendTxid32: digest(row.refundSpendTxid32)});
    if (retained !== 'retained-unsigned') return backupFail('history_disposition');
    const original = object(row.original, ['unsignedLockTxid', 'unsignedLockWireSha256', 'originalInputSha256']);
    return Object.freeze({caseId, disposition: retained, original: Object.freeze({
      unsignedLockTxid: digest(original.unsignedLockTxid), unsignedLockWireSha256: digest(original.unsignedLockWireSha256),
      originalInputSha256: digest(original.originalInputSha256),
    })});
  });
  return Object.freeze({...bundle, schema: 4, kind: 'ready-maker-retained-history-backup', history: Object.freeze(history)});
}
export function validateNativeSettlementBackupBundleV3(input:unknown):NativeSettlementBackupBundleV3 {
  prewalk(input);
  const value=object(input,['schema','kind','fingerprint','selected','source','nativeMetadata','components','children','ledgers']);
  if(value.schema!==3||value.kind!=='ready-maker-mixed-pair-backup'||!Array.isArray(value.ledgers)||value.ledgers.length<1||value.ledgers.length>2)return backupFail('schema');
  const {ledgers:raw,...common}=value;
  const selected=validateNativeSettlementBackupBundleV2({...common,schema:2,kind:'ready-maker-multicase-backup'});
  let previous='';
  const ledgers=(raw as unknown[]).map(entry=>{
    const row=object(entry,['asset','inventory']);
    if((row.asset!=='btc'&&row.asset!=='ltc')||row.asset<=previous)return backupFail('ledger_asset');previous=row.asset;
    const pair=nativePairFromAssets(row.asset,'wow');
    const inventory=backupComponents({...selected.components,ltc:row.inventory},selected.fingerprint,pair).ltc;
    return Object.freeze({asset:row.asset,inventory});
  });
  const asset=nativePairFromAlgorithm(selected.source.algorithmId,'leader-settlement').utxoAsset;
  const own=ledgers.find(row=>row.asset===asset);
  if(!own||canonicalJson(own.inventory)!==canonicalJson(selected.components.ltc))return backupFail('ledger_association');
  return Object.freeze({...selected,schema:3,kind:'ready-maker-mixed-pair-backup',ledgers:Object.freeze(ledgers)});
}
export function nativeBackupLedgerSet(bundle:NativeSettlementBackupBundle|NativeSettlementMultiBackupBundle|NativeSettlementCreatedArchive):readonly Readonly<{asset:NativeUtxoAsset;inventory:NativeSettlementBackupComponents['ltc']}>[] {
  return 'ledgers' in bundle?bundle.ledgers:Object.freeze([Object.freeze({asset:nativePairFromAlgorithm(bundle.source.algorithmId,'leader-settlement').utxoAsset,inventory:bundle.components.ltc})]);
}
export function validateNativeSettlementBackupBundleV2(input:unknown):NativeSettlementBackupBundleV2 {
  prewalk(input);
  const value=object(input,['schema','kind','fingerprint','selected','source','nativeMetadata','components','children']);
  if(value.schema!==2||value.kind!=='ready-maker-multicase-backup')return backupFail('schema');
  const fingerprint=digest(value.fingerprint),selected=object(value.selected,['caseId','descriptorJson','descriptorDigest32','locatorId','protocolNamespace32']);
  const pair=nativePairFromAlgorithm(object(value.source,['sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId']).algorithmId,'leader-settlement');
  const components=backupComponents(value.components,fingerprint,pair);
  const selectedLocators=components.catalog.locators.filter(row=>row.id===selected.locatorId);
  const selectedCases=components.settlement.cases.filter(row=>row.id===selected.caseId);
  if(selectedLocators.length!==1||selectedCases.length!==1||!Array.isArray(value.children)
    ||value.children.length<components.settlement.cases.length||value.children.length!==components.catalog.locators.length
    ||value.children.length<1||value.children.length>256)return backupFail('association');
  // Reuse the unmodified v1 selected-case contract. Full indexes are authenticated separately.
  const selectedV1=validateNativeSettlementBackupBundle({schema:1,kind:'ready-maker-backup',fingerprint,
    selected:value.selected,source:value.source,nativeMetadata:value.nativeMetadata,
    components:{...components,catalog:{...components.catalog,locators:selectedLocators},settlement:{...components.settlement,cases:selectedCases}}});
  const seen=new Set<string>();let previous='';
  const children=value.children.map(raw=>{
    const row=object(raw,['child','originalChildDigest32']);
    const child=backupComponents({...components,child:row.child},fingerprint,pair).child;
    const originalChildDigest32=digest(row.originalChildDigest32);
    if(seen.has(child.namespace32)||child.namespace32<=previous||child.record.digest32!==originalChildDigest32)return backupFail('child_association');
    previous=child.namespace32;seen.add(child.namespace32);return Object.freeze({child,originalChildDigest32});
  });
  const selectedChildren=children.filter(row=>row.child.namespace32===selectedV1.selected.protocolNamespace32);
  if(selectedChildren.length!==1||canonicalJson(selectedChildren[0]!.child)!==canonicalJson(components.child))return backupFail('child_association');
  return Object.freeze({schema:2,kind:'ready-maker-multicase-backup',fingerprint,selected:selectedV1.selected,
    source:selectedV1.source,nativeMetadata:selectedV1.nativeMetadata,components,children:Object.freeze(children)});
}

export function serializeBackupEnvelope(value: NativeRecoveryEnvelope | SettlementEnvelope): BackupCipherEnvelope {
  return Object.freeze({ schema: 1, kind: value.kind, namespace: value.namespace, genesis: value.genesis,
    id: value.id, revision: value.revision, ciphertextHex: bytesToHex(value.ciphertext) });
}
function recoveryEnvelope(value: BackupCipherEnvelope): NativeRecoveryEnvelope {
  const { ciphertextHex, ...header } = value; return validateRecoveryEnvelope({ ...header, ciphertext: hexToBytes(ciphertextHex) }, value.namespace);
}
function settlementEnvelope(value: BackupCipherEnvelope): SettlementEnvelope {
  const { ciphertextHex, ...header } = value; return validateSettlementEnvelope({ ...header, ciphertext: hexToBytes(ciphertextHex) }, value.namespace);
}
/** Fixed codec consumers authenticate ciphertext; this still does not validate native effects or mint a backup admission. */
export function authenticateNativeBackupBundle(bundle: NativeSettlementBackupBundle, ledgerCodec: WalletLtcLedgerCodec,
  catalogCodec: NativeRecoveryCatalogCodec, settlementCodec: SettlementCodec): void {
  const c = bundle.components, descriptor = validateSettlementDescriptor(bundle.selected.descriptorJson);
  const ledger: WalletLtcLedgerEnvelope = validateLtcLedgerEnvelope(decodeSpendLedgerBackup(c.ltc.ledger), c.ltc.namespace32);
  const state = ledgerCodec.open(ledger);
  assertNativeBackupReservation(state, descriptor);
  const ca = catalogCodec.open(recoveryEnvelope(c.catalog.anchor)), ci = catalogCodec.open(recoveryEnvelope(c.catalog.index));
  if (ca.kind !== 'anchor' || ci.kind !== 'index' || ca.fingerprint !== bundle.fingerprint || ca.genesis !== ci.genesis
    || ci.entries.length !== c.catalog.locators.length) return backupFail('catalog_index');
  for (let n = 0; n < c.catalog.locators.length; n++) {
    const envelope = recoveryEnvelope(c.catalog.locators[n]!), locator = catalogCodec.open(envelope), entry = ci.entries[n]!;
    if (locator.kind !== 'locator' || locator.phase !== 'Ready' || !locator.prepared || locator.genesis !== ca.genesis
      || locator.id !== entry.id || locator.revision !== entry.revision || locator.descriptorDigest32 !== entry.descriptorDigest32
      || nativeRecoveryEnvelopeDigest(envelope) !== entry.envelopeDigest32 || locator.descriptor !== descriptor.recoveryDescriptorJson
      || locator.prepared.checkpointDigest32 !== descriptor.sourceV5Digest32 || locator.prepared.preparedDigest32 !== descriptor.readyPreparedDigest32
      || hash(encoder.encode(JSON.stringify(locator.prepared))) !== descriptor.readyAcknowledgementDigest32) return backupFail('catalog_association');
  }
  const sa = settlementCodec.open(settlementEnvelope(c.settlement.anchor)), si = settlementCodec.open(settlementEnvelope(c.settlement.index));
  if (sa.kind !== 'anchor' || si.kind !== 'index' || sa.fingerprint !== bundle.fingerprint || sa.genesis !== si.genesis
    || si.entries.length !== c.settlement.cases.length) return backupFail('settlement_index');
  for (let n = 0; n < c.settlement.cases.length; n++) {
    const envelope = settlementEnvelope(c.settlement.cases[n]!), value = settlementCodec.open(envelope), entry = si.entries[n]!;
    if (value.kind !== 'case' || value.phase !== 'Ready' || !value.capsule || value.genesis !== sa.genesis
      || value.id !== entry.id || envelope.ciphertext.length !== entry.byteLength || settlementEnvelopeDigest(envelope) !== entry.envelopeDigest32
      || value.descriptor !== bundle.selected.descriptorJson || value.capsule.digest32 !== bundle.nativeMetadata.checkpointDigest32)
      return backupFail('settlement_association');
  }
  // Core binds opaque child bytes to the retained original V6 readback. Later historical opening validates
  // capsule/effects; it does not independently authenticate the unused released child.
}
/** Authenticate every stored index and case without granting restore or funding.
 * Return the Ready rows requiring a live native capsule probe. Pending
 * reservations have no capsule. Their child must match the authenticated
 * prepared checkpoint directly, including during both restart inventory reads.
 */
export function inspectNativeSettlementBackupBundleV2(bundle:NativeSettlementBackupBundleV2,ledgerCodec:WalletLtcLedgerCodec,
  catalogCodec:NativeRecoveryCatalogCodec,settlementCodec:SettlementCodec) {
  return inspectNativeSettlementBackupCases(bundle,ledgerCodec,catalogCodec,settlementCodec);
}

function inspectNativeSettlementBackupCases(bundle:NativeSettlementBackupBundleV2,ledgerCodec:WalletLtcLedgerCodec,
  catalogCodec:NativeRecoveryCatalogCodec,settlementCodec:SettlementCodec,mixed?:ReadonlyMap<NativeUtxoAsset,ReturnType<WalletLtcLedgerCodec['open']>>,
  history?: ReadonlyMap<string, NativeRetainedHistory>,preserved?:NativeSettlementCreatedArchive['preserved']):readonly Readonly<{
    caseId:string;locatorId:string;namespace32:string;checkpointDigest32:string;originalChildDigest32:string;history?:NativeRetainedHistory;
  }>[] {
  const checked=validateNativeSettlementBackupBundleV2(bundle),c=checked.components;
  const ledger=validateLtcLedgerEnvelope(decodeSpendLedgerBackup(c.ltc.ledger),c.ltc.namespace32);
  const ledgerState=ledgerCodec.open(ledger);
  const ca=catalogCodec.open(recoveryEnvelope(c.catalog.anchor)),ci=catalogCodec.open(recoveryEnvelope(c.catalog.index));
  if(ca.kind!=='anchor'||ci.kind!=='index'||ca.fingerprint!==checked.fingerprint||ca.genesis!==ci.genesis
    ||ci.entries.length!==c.catalog.locators.length)return backupFail('catalog_index');
  const locators=new Map<string,Extract<ReturnType<NativeRecoveryCatalogCodec['open']>,{kind:'locator'}>>();
  for(let n=0;n<c.catalog.locators.length;n++){
    const envelope=recoveryEnvelope(c.catalog.locators[n]!),value=catalogCodec.open(envelope),entry=ci.entries[n]!;
    if(value.kind!=='locator'||value.phase!=='Ready'||!value.prepared||value.genesis!==ca.genesis
      ||value.id!==entry.id||value.revision!==entry.revision||value.descriptorDigest32!==entry.descriptorDigest32
      ||nativeRecoveryEnvelopeDigest(envelope)!==entry.envelopeDigest32||locators.has(value.id))return backupFail('catalog_association');
    locators.set(value.id,value);
  }
  const sa=settlementCodec.open(settlementEnvelope(c.settlement.anchor)),si=settlementCodec.open(settlementEnvelope(c.settlement.index));
  if(sa.kind!=='anchor'||si.kind!=='index'||sa.fingerprint!==checked.fingerprint||sa.genesis!==si.genesis
    ||si.entries.length!==c.settlement.cases.length)return backupFail('settlement_index');
  const ledgerStates = mixed ?? new Map([[utxoRecordAsset(ledgerState), ledgerState]]);
  const unmatchedHolds = new Map<NativeUtxoAsset, Set<string>>();
  for (const [asset, state] of ledgerStates) {
    unmatchedHolds.set(asset, new Set(allLtcLedgerRows(state)
      .filter(row => row.protocol && row.state !== 'ReleasedBeforeIntent')
      .map(row => row.id)));
  }
  const usedLocators=new Set<string>(),usedChildren=new Set<string>(),usedOperations=new Set<string>(),rows=[];
  const selectedBackend=validateSettlementDescriptor(checked.selected.descriptorJson).backendIdentity32;
  const walletScope=hash(concatBytes(encoder.encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(checked.fingerprint),new Uint8Array([1])));
  for(let n=0;n<c.settlement.cases.length;n++){
    const envelope=settlementEnvelope(c.settlement.cases[n]!),value=settlementCodec.open(envelope),entry=si.entries[n]!;
    if(value.kind!=='case'||value.genesis!==sa.genesis||value.id!==entry.id
      ||envelope.ciphertext.length!==entry.byteLength||settlementEnvelopeDigest(envelope)!==entry.envelopeDigest32)return backupFail('settlement_association');
    const descriptor=validateSettlementDescriptor(value.descriptor),recovery=validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
    const original=JSON.parse(recovery.ownerDescriptorJson) as {backendIdentity32:string;direction:NativePairDirection};
    const casePair=nativePairFromDirection(original.direction).pair;
    if(!mixed&&casePair.id!==nativePairFromAlgorithm(checked.source.algorithmId,'leader-settlement').id)return backupFail('association');
    const caseLedger=ledgerStates.get(casePair.utxoAsset);if(!caseLedger)return backupFail('ledger_association');
    if(recovery.session.walletScope32!==walletScope||descriptor.backendIdentity32!==original.backendIdentity32
      ||descriptor.session32!==recovery.session32||descriptor.graphDigest32!==recovery.graphDigest32
      ||descriptor.reservationOperation32!==recovery.reservation.operationId||descriptor.planDigest32!==recovery.reservation.planDigest
      ||descriptor.authorityHistory32!==recovery.reservation.authorityHistory||settlementCaseId(c.settlement.namespace32,value.descriptor)!==value.id
      ||nativeRecoveryLocatorId(descriptor.recoveryDescriptorJson)!==descriptor.readyLocatorId)return backupFail('association');
    const retained = history?.get(value.id);
    const operationKey=casePair.utxoAsset+':'+descriptor.reservationOperation32;
    if(usedOperations.has(operationKey))return backupFail('duplicate_protocol_hold');
    usedOperations.add(operationKey);
    let released=false;
    if(value.phase==='Pending'){
      if(value.id===checked.selected.caseId||value.revision!==1||value.capsule!==null||descriptor.backendIdentity32!==selectedBackend
        ||history||preserved)return backupFail('pending_association');
      released=assertPendingBackupAssociation(caseLedger,descriptor)==='ReleasedBeforeIntent';
    }else assertNativeBackupAssociationForInspection(caseLedger, descriptor, value.id === checked.selected.caseId, retained, history !== undefined);
    if (!released&&!unmatchedHolds.get(casePair.utxoAsset)?.delete(descriptor.reservationOperation32))
      return backupFail('duplicate_protocol_hold');
    const locator=locators.get(descriptor.readyLocatorId),prepared=locator?.prepared;
    if(!locator||!prepared||usedLocators.has(locator.id)||locator.descriptor!==descriptor.recoveryDescriptorJson
      ||prepared.checkpointDigest32!==descriptor.sourceV5Digest32||prepared.preparedDigest32!==descriptor.readyPreparedDigest32
      ||hash(encoder.encode(JSON.stringify(prepared)))!==descriptor.readyAcknowledgementDigest32)return backupFail('catalog_association');
    const children=checked.children.filter(row=>row.child.namespace32===recovery.protocolNamespace32);
    if(children.length!==1||usedChildren.has(recovery.protocolNamespace32))return backupFail('child_association');
    usedLocators.add(locator.id);usedChildren.add(recovery.protocolNamespace32);
    if(value.phase==='Pending'){
      if(children[0]!.originalChildDigest32!==descriptor.sourceV5Digest32)return backupFail('pending_child_digest');
      continue;
    }
    if(!value.capsule||(value.id===checked.selected.caseId&&(value.descriptor!==checked.selected.descriptorJson||value.capsule.digest32!==checked.nativeMetadata.checkpointDigest32)))return backupFail('settlement_association');
    rows.push(Object.freeze({caseId:value.id,locatorId:locator.id,namespace32:recovery.protocolNamespace32,
      checkpointDigest32:value.capsule.digest32,originalChildDigest32:children[0]!.originalChildDigest32,...(retained?{history:retained}:{})}));
  }
  for(const locator of locators.values()){
    if(usedLocators.has(locator.id))continue;
    const recovery=validateRecoveryDescriptor(locator.descriptor),owner=JSON.parse(recovery.ownerDescriptorJson);
    const pair=nativePairFromDirection(owner.direction).pair,operation=recovery.reservation.operationId;
    const operationKey=pair.utxoAsset+':'+operation;
    if(history||preserved||!locator.prepared||locator.id!==nativeRecoveryLocatorId(locator.descriptor)
      ||pair.id!==nativePairFromAlgorithm(checked.source.algorithmId,'leader-settlement').id
      ||recovery.session.walletScope32!==walletScope||owner.backendIdentity32!==selectedBackend||usedOperations.has(operationKey))
      return backupFail('pending_association');
    const released=assertPendingBackupAssociation(ledgerState,locator)==='ReleasedBeforeIntent';
    if(!released&&!unmatchedHolds.get(pair.utxoAsset)?.delete(operation))return backupFail('duplicate_protocol_hold');
    const child=checked.children.find(row=>row.child.namespace32===recovery.protocolNamespace32);
    if(!child||usedChildren.has(recovery.protocolNamespace32)||child.originalChildDigest32!==locator.prepared.checkpointDigest32)
      return backupFail('pending_child_digest');
    usedOperations.add(operationKey);usedChildren.add(recovery.protocolNamespace32);usedLocators.add(locator.id);
  }
  if(usedLocators.size!==locators.size||usedChildren.size!==checked.children.length)return backupFail('association');
  if(preserved){
    const state=ledgerStates.get('ltc'),left=unmatchedHolds.get('ltc');
    const operation=state&&allLtcLedgerRows(state).find(r=>r.id===preserved.operation32);
    const a=operation?.protocol?.association;
    if(!operation||!a||!left?.has(operation.id)||operation.planDigest!==preserved.planDigest32||
      a.session!==preserved.session32||a.graph!==preserved.graphDigest32||a.namespace!==preserved.child.namespace32||
      a.checkpoint!==preserved.child.record.digest32||a.checkpointRevision!=='1')return backupFail('created_ledger');
    assertNativeBackupUnsignedOperation(operation);
    left.delete(operation.id);
  }
  if ([...unmatchedHolds.values()].some(holds => holds.size > 0)) return backupFail('missing_protocol_hold');
  return Object.freeze(rows);
}

export function inspectNativeSettlementBackupBundleV3(bundle:NativeSettlementBackupBundleV3,
  ledgerCodecs:Readonly<Record<NativeUtxoAsset,WalletLtcLedgerCodec>>,catalogCodec:NativeRecoveryCatalogCodec,settlementCodec:SettlementCodec) {
  return inspectNativeSettlementBackupMixed(validateNativeSettlementBackupBundleV3(bundle),ledgerCodecs,catalogCodec,settlementCodec);
}
export function inspectNativeSettlementBackupBundleV4(bundle: NativeSettlementBackupBundleV4,
  ledgerCodecs: Readonly<Record<NativeUtxoAsset,WalletLtcLedgerCodec>>, catalogCodec: NativeRecoveryCatalogCodec, settlementCodec: SettlementCodec) {
  const {history,...base} = validateNativeSettlementBackupBundleV4(bundle);
  return inspectNativeSettlementBackupMixed({...base,schema:3,kind:'ready-maker-mixed-pair-backup'}, ledgerCodecs, catalogCodec, settlementCodec,
    new Map(history.map(row => [row.caseId,row])));
}
/** The result describes Ready rows only. The extra ciphertext retains its original unsigned hold. */
export function inspectNativeSettlementCreatedArchive(input:NativeSettlementCreatedArchive,
  codecs:Readonly<Record<NativeUtxoAsset,WalletLtcLedgerCodec>>,catalog:NativeRecoveryCatalogCodec,settlement:SettlementCodec) {
  const {history,preserved,...ready}=validateNativeSettlementCreatedArchive(input);
  return inspectNativeSettlementBackupMixed({...ready,schema:3,kind:'ready-maker-mixed-pair-backup'},codecs,catalog,settlement,
    new Map(history.map(row=>[row.caseId,row])),preserved);
}

function inspectNativeSettlementBackupMixed(checked:NativeSettlementBackupBundleV3,
  ledgerCodecs:Readonly<Record<NativeUtxoAsset,WalletLtcLedgerCodec>>,catalogCodec:NativeRecoveryCatalogCodec,settlementCodec:SettlementCodec,
  history?:ReadonlyMap<string,NativeRetainedHistory>,preserved?:NativeSettlementCreatedArchive['preserved']) {
  const states=new Map<NativeUtxoAsset,ReturnType<WalletLtcLedgerCodec['open']>>();
  for(const row of checked.ledgers){
    const codec=ledgerCodecs[row.asset];
    if((codec.asset??'ltc')!==row.asset||codec.namespace!==row.inventory.namespace32)return backupFail('ledger_asset');
    states.set(row.asset,codec.open(validateLtcLedgerEnvelope(decodeSpendLedgerBackup(row.inventory.ledger),codec.namespace)));
  }
  const {ledgers:_ledgers,...common}=checked;
  const selected=nativePairFromAlgorithm(checked.source.algorithmId,'leader-settlement').utxoAsset;
  return inspectNativeSettlementBackupCases({...common,schema:2,kind:'ready-maker-multicase-backup'},ledgerCodecs[selected],catalogCodec,settlementCodec,states,history,preserved);
}

export type NativeSettlementDirection = NativePairDirection;
/** A public header projection, never a funding admission. Seal/open callers authenticate the bundle first. */
export function nativeSettlementBackupDirection(bundle:Pick<NativeSettlementBackupBundle,'selected'>):NativeSettlementDirection {
  const descriptor=validateSettlementDescriptor(bundle.selected.descriptorJson),recovery=validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
  const direction=JSON.parse(recovery.ownerDescriptorJson).direction; nativePairFromDirection(direction); return direction as NativeSettlementDirection;
}
export interface NativeSettlementBackupHeader {
  readonly schema: 1; readonly kdfVersion: 1; readonly purpose: typeof NATIVE_SETTLEMENT_BACKUP_PURPOSE;
  readonly network: 'mainnet'; readonly direction: NativeSettlementDirection; readonly role: 'leader'; readonly fingerprint: string;
  readonly encryptedKeystoreJson: string; readonly encryptedKeystoreDigest32: string; readonly ciphertextBytes: number;
}
export function backupEncryptedKeystore(input: unknown): string {
  const value = object(input, ['version', 'encryptedMnemonic', 'salt', 'iterations', 'fingerprint', 'createdAt']);
  if (value.version !== 1 || typeof value.encryptedMnemonic !== 'string' || value.encryptedMnemonic.length < 80
    || value.encryptedMnemonic.length > 4096 || !/^(?:[0-9a-f]{2})+$/.test(value.encryptedMnemonic)
    || typeof value.salt !== 'string' || !/^[0-9a-f]{32}$/.test(value.salt)) return backupFail('encrypted_keystore');
  integer(value.iterations, 1, 0xffff_ffff); integer(value.createdAt); digest(value.fingerprint);
  return canonicalJson(value);
}
export function backupHeader(fingerprint: string, encryptedKeystoreJson: string, ciphertextBytes: number, direction:NativeSettlementDirection='ltc-for-wow'): NativeSettlementBackupHeader {
  try { nativePairFromDirection(direction); } catch { return backupFail('direction'); }
  let parsed: unknown;
  try { parsed = JSON.parse(text(encryptedKeystoreJson, 8192)); } catch { return backupFail('encrypted_keystore'); }
  if (backupEncryptedKeystore(parsed) !== encryptedKeystoreJson || (parsed as { fingerprint: unknown }).fingerprint !== fingerprint)
    return backupFail('encrypted_keystore');
  return Object.freeze({ schema: 1, kdfVersion: 1, purpose: NATIVE_SETTLEMENT_BACKUP_PURPOSE, network: 'mainnet', direction, role: 'leader',
    fingerprint: digest(fingerprint), encryptedKeystoreJson, encryptedKeystoreDigest32: hash(encoder.encode(encryptedKeystoreJson)),
    ciphertextBytes: integer(ciphertextBytes, 40, MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) });
}
export function backupAad(header: NativeSettlementBackupHeader): Uint8Array {
  return encoder.encode(canonicalJson(header));
}
export function encodeNativeBackup(header: NativeSettlementBackupHeader, ciphertext: Uint8Array): Uint8Array {
  const aad = backupAad(header), size = MAGIC.length + 4 + aad.length + ciphertext.length;
  if (ciphertext.length !== header.ciphertextBytes || size > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return backupFail('capacity');
  const length = new Uint8Array(4); new DataView(length.buffer).setUint32(0, aad.length, false);
  return concatBytes(MAGIC, length, aad, ciphertext);
}
export function decodeNativeBackup(input: unknown): Readonly<{ header: NativeSettlementBackupHeader; ciphertext: Uint8Array }> {
  if (!(input instanceof Uint8Array) || input.byteLength < MAGIC.length + 4 + 40 || input.byteLength > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)
    return backupFail('capacity');
  const bytes = new Uint8Array(input);
  if (!MAGIC.every((byte, n) => byte === bytes[n])) return backupFail('encoding');
  const length = new DataView(bytes.buffer, bytes.byteOffset + MAGIC.length, 4).getUint32(0, false), start = MAGIC.length + 4;
  if (length < 1 || length > 12 * 1024 || start + length + 40 > bytes.length) return backupFail('encoding');
  let raw: unknown, headerText: string;
  try { headerText = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start, start + length)); raw = JSON.parse(headerText); }
  catch { return backupFail('encoding'); }
  const value = object(raw, ['schema', 'kdfVersion', 'purpose', 'network', 'direction', 'role', 'fingerprint', 'encryptedKeystoreJson', 'encryptedKeystoreDigest32', 'ciphertextBytes']);
  try { nativePairFromDirection(value.direction); } catch { return backupFail('direction'); }
  const header = backupHeader(digest(value.fingerprint), text(value.encryptedKeystoreJson, 8192), integer(value.ciphertextBytes, 40),value.direction as NativeSettlementDirection);
  if (headerText !== canonicalJson(header) || header.ciphertextBytes !== bytes.length - start - length) return backupFail('header');
  return Object.freeze({ header, ciphertext: bytes.slice(start + length) });
}
export function encodeBackupBody(input: unknown): Uint8Array {
  const bundle = validateNativeSettlementBackupBundle(input), text = canonicalJson(bundle);
  if (text.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return backupFail('capacity');
  const bytes = encoder.encode(text); if (bytes.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return backupFail('capacity'); return bytes;
}
export function decodeBackupBody(input: Uint8Array): NativeSettlementBackupBundle {
  if (input.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return backupFail('capacity');
  let value: unknown, text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(input); value = JSON.parse(text); }
  catch { return backupFail('encoding'); }
  const bundle = validateNativeSettlementBackupBundle(value);
  if (canonicalJson(bundle) !== text) return backupFail('encoding'); return bundle;
}

/** Version 2 body encoding is explicit; v1 readers continue to reject it. */
export function encodeBackupBodyV2(input:unknown):Uint8Array {
  const value=validateNativeSettlementBackupBundleV2(input),text=canonicalJson(value);
  if(text.length>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');
  const bytes=encoder.encode(text);if(bytes.length>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');
  return bytes;
}
export function decodeBackupBodyV2(input:Uint8Array):NativeSettlementBackupBundleV2 {
  if(!(input instanceof Uint8Array)||input.length>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');
  let value:unknown,text:string;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(input);value=JSON.parse(text);}catch{return backupFail('encoding');}
  const bundle=validateNativeSettlementBackupBundleV2(value);
  if(canonicalJson(bundle)!==text)return backupFail('encoding');
  return bundle;
}

export function encodeBackupBodyV3(input:unknown):Uint8Array {
 const value=validateNativeSettlementBackupBundleV3(input),bytes=encoder.encode(canonicalJson(value));
 if(bytes.length>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');return bytes;
}
export function decodeBackupBodyV3(input:Uint8Array):NativeSettlementBackupBundleV3 {
 if(!(input instanceof Uint8Array)||input.length>MAX_NATIVE_SETTLEMENT_BACKUP_BYTES)return backupFail('capacity');
 let text:string,value:unknown;try{text=new TextDecoder('utf-8',{fatal:true}).decode(input);value=JSON.parse(text);}catch{return backupFail('encoding');}
 const bundle=validateNativeSettlementBackupBundleV3(value);if(canonicalJson(bundle)!==text)return backupFail('encoding');return bundle;
}

export function encodeBackupBodyV4(input: unknown): Uint8Array {
  const value = validateNativeSettlementBackupBundleV4(input), bytes = encoder.encode(canonicalJson(value));
  if (bytes.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return backupFail('capacity');
  return bytes;
}
export function decodeBackupBodyV4(input: Uint8Array): NativeSettlementBackupBundleV4 {
  if (!(input instanceof Uint8Array) || input.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return backupFail('capacity');
  let text: string, value: unknown;
  try { text = new TextDecoder('utf-8', {fatal:true}).decode(input); value = JSON.parse(text); }
  catch { return backupFail('encoding'); }
  const bundle = validateNativeSettlementBackupBundleV4(value);
  if (canonicalJson(bundle) !== text) return backupFail('encoding');
  return bundle;
}
