import { nativePairFromAlgorithm } from './chain-pair';
import {nativeSwapDeadlineObservation,type NativeSwapDeadlineObservation} from './deadline-observation';
import { validateSpendLedgerBackup, decodeSpendLedgerBackup, type SpendLedgerBackupEnvelope } from '../../payments/spend-ledger-backup';
/** Follower archive data only. Native recovery must authenticate the inner custody. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { canonicalJson } from '../../state/session-state';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from './settlement-backup-format';
import { backupEncryptedKeystore } from './settlement-backup';
import { privacyLedgerNamespace, privacyRecordAsset, privacySpendKind, validateWowLedgerEnvelope } from '../../payments/wow-spend-ledger-record';
import type { WalletWowLedgerCodec } from '../../keystore';

const encoder = new TextEncoder();
const MAGIC = new Uint8Array([83, 77, 75, 70, 66, 75, 80, 1]);
export const NATIVE_FOLLOWER_BACKUP_PURPOSE = 'native-follower-recovery-backup-v1';
export const PORTABLE_FOLLOWER_BACKUP_PURPOSE = 'native-follower-recovery-backup-v2';
export const NATIVE_FOLLOWER_BACKUP_ALGORITHM = 'BasicSwap/LTC-WOW/follower-recovery/v1';
export class NativeFollowerBackupRefusal extends Error {
  constructor(readonly cause: string) { super(`Native follower backup refused: ${cause}.`); }
}
export function followerBackupFail(cause: string): never { throw new NativeFollowerBackupRefusal(cause); }
const hash = (bytes: Uint8Array): string => bytesToHex(sha256(bytes));
const domainHash = (domain: string, bytes: Uint8Array): string => hash(concatBytes(encoder.encode(domain + '\0'), bytes));
function object(input: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) return followerBackupFail('schema');
  const props = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(props).length !== fields.length || fields.some(key => !props[key] || !('value' in props[key]!))) return followerBackupFail('schema');
  return Object.fromEntries(fields.map(key => [key, props[key]!.value]));
}
function digest(input: unknown, bytes = 32): string {
  if (typeof input !== 'string' || input.length !== bytes * 2 || !/^[0-9a-f]+$/.test(input) || !/[1-9a-f]/.test(input)) return followerBackupFail('digest');
  return input;
}
function integer(input: unknown, min = 0): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < min) return followerBackupFail('integer'); return input;
}
function u64(input: unknown): string {
  if (typeof input !== 'string' || !/^[1-9][0-9]{0,19}$/.test(input) || BigInt(input) > 0xffff_ffff_ffff_ffffn) return followerBackupFail('integer'); return input;
}
function ciphertext(input: unknown, max: number, min = 40): string {
  if (typeof input !== 'string' || input.length < min * 2 || input.length > max * 2 || input.length % 2 || !/^[0-9a-f]+$/.test(input)) return followerBackupFail('ciphertext'); return input;
}
function json(input: unknown, maximum: number): Record<string, unknown> {
  if (typeof input !== 'string' || input.length > maximum || encoder.encode(input).length > maximum) return followerBackupFail('capacity');
  let value: unknown; try { value = JSON.parse(input); } catch { return followerBackupFail('encoding'); }
  prewalk(value); if (canonicalJson(value) !== input) return followerBackupFail('encoding');
  if (!value || typeof value !== 'object' || Array.isArray(value)) return followerBackupFail('schema'); return value as Record<string, unknown>;
}
function prewalk(input: unknown): void {
  const seen = new Set<object>(); let units = 0, nodes = 0;
  const visit = (value: unknown, depth: number): void => {
    if (++nodes > 2048 || depth > 12) return followerBackupFail('capacity');
    if (typeof value === 'string') units += value.length;
    else if (typeof value === 'number') { integer(value); units += 24; }
    else if (value === null || typeof value === 'boolean') units += 5;
    else if (value && typeof value === 'object') {
      if (seen.has(value)) return followerBackupFail('schema');
      if (Array.isArray(value)) {
        if (value.length > 2048 || Reflect.ownKeys(value).length !== value.length + 1) return followerBackupFail('schema');
        seen.add(value);
        for (let index = 0; index < value.length; index++) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
          if (!descriptor || !('value' in descriptor)) return followerBackupFail('schema');
          visit(descriptor.value, depth + 1);
        }
        seen.delete(value); return;
      }
      if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) return followerBackupFail('schema');
      seen.add(value); const props = Object.getOwnPropertyDescriptors(value);
      for (const key of Reflect.ownKeys(props)) {
        if (typeof key !== 'string' || !('value' in props[key]!)) return followerBackupFail('schema');
        units += key.length + 4; visit(props[key]!.value, depth + 1);
      }
      seen.delete(value);
    } else return followerBackupFail('schema');
    if (units > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return followerBackupFail('capacity');
  }; visit(input, 0);
}
export interface NativeFollowerRecoveryLocator {
  readonly wallet32: string; readonly scope32: string; readonly session32: string;
  readonly capsule32: string; readonly namespace32: string;
  readonly reverseOrigin?: 'reverse-maker-follower-v1';
}
/** Provisional routing only. The native owner authenticates this exact locator against its capsule. */
export function nativeFollowerRecoveryLocator(input: unknown): NativeFollowerRecoveryLocator {
  const reverse = !!input && typeof input === 'object' && Object.hasOwn(input, 'reverseOrigin');
  const keys = ['wallet32', 'scope32', 'session32', 'capsule32', 'namespace32'] as const;
  const v = object(input, [...keys, ...(reverse ? ['reverseOrigin'] : [])]);
  if (reverse && v.reverseOrigin !== 'reverse-maker-follower-v1') return followerBackupFail('recovery_origin');
  return Object.freeze({ ...Object.fromEntries(keys.map(key => [key, digest(v[key])])),
    ...(reverse ? { reverseOrigin: 'reverse-maker-follower-v1' as const } : {}) }) as unknown as NativeFollowerRecoveryLocator;
}
export function nativeFollowerOriginalNamespace(input: unknown): string {
  const locator = nativeFollowerRecoveryLocator(input);
  return domainHash(locator.reverseOrigin ? 'Smirk/reverse-maker-follower/protocol-namespace/v1'
    : 'Smirk/protocol-vault/async-namespace/v2', hexToBytes(locator.session32));
}
export interface NativeFollowerBackupSource {
  readonly sourceCommit40: string; readonly nativeInputsDigest32: string; readonly productWasmDigest32: string;
  readonly productGlueDigest32: string; readonly walletWasmDigest32: string; readonly algorithmId: string;
}
export interface NativeFollowerRecoveryMetadata {
  readonly deadlines?: NativeSwapDeadlineObservation | null;
  readonly schema: 1; readonly kind: 'follower-recovery'; readonly wallet32: string; readonly session32: string;
  readonly graph32: string; readonly source32: string; readonly artifact32: string; readonly v4Digest32: string; readonly v4Revision: string;
  readonly msg4Receipt32: string; readonly baseCapsuleDigest32: string; readonly checkpointDigest32: string; readonly revision: string;
  readonly policyDigest32: string; readonly watchReceiptDigest32: string; readonly targetDigest32: string; readonly originalLtcProof32: string;
  readonly c1: Readonly<{ operation32: string; planDigest32: string; purposeDigest32: string }> | null;
  readonly signedDeposit: Readonly<{ transaction32: string; wireDigest32: string }> | null;
}
const metadataDigests = ['wallet32', 'session32', 'graph32', 'source32', 'artifact32', 'v4Digest32', 'msg4Receipt32',
  'baseCapsuleDigest32', 'checkpointDigest32', 'policyDigest32', 'watchReceiptDigest32', 'targetDigest32', 'originalLtcProof32'] as const;
export function nativeFollowerRecoveryMetadata(input: unknown): NativeFollowerRecoveryMetadata {
  const hasDeadlines=Boolean(input&&typeof input==='object'&&Object.hasOwn(input,'deadlines'));
  const v = object(input, ['schema', 'kind', ...metadataDigests, 'v4Revision', 'revision', 'c1', 'signedDeposit',...(hasDeadlines?['deadlines']:[])]);
  let deadlines:NativeSwapDeadlineObservation|null=null;
  if(hasDeadlines){try{if(v.deadlines===undefined)return followerBackupFail('metadata');deadlines=nativeSwapDeadlineObservation(v.deadlines);}catch{return followerBackupFail('metadata');}}
  if (v.schema !== 1 || v.kind !== 'follower-recovery') return followerBackupFail('metadata');
  const fields = Object.fromEntries(metadataDigests.map(key => [key, digest(v[key])])) as unknown as Pick<NativeFollowerRecoveryMetadata, typeof metadataDigests[number]>;
  const c = v.c1 === null ? null : object(v.c1, ['operation32', 'planDigest32', 'purposeDigest32']);
  const s = v.signedDeposit === null ? null : object(v.signedDeposit, ['transaction32', 'wireDigest32']);
  if (s && !c) return followerBackupFail('association');
  return Object.freeze({ schema: 1, kind: 'follower-recovery', ...(hasDeadlines?{deadlines}:{}), ...fields, v4Revision: u64(v.v4Revision), revision: u64(v.revision),
    c1: c ? Object.freeze({ operation32: digest(c.operation32), planDigest32: digest(c.planDigest32), purposeDigest32: digest(c.purposeDigest32) }) : null,
    signedDeposit: s ? Object.freeze({ transaction32: digest(s.transaction32), wireDigest32: digest(s.wireDigest32) }) : null });
}
export function nativeFollowerPurposeDigest(input: unknown): string {
  const v = object(input, ['schema', 'bindingDigest32', 'targetDigest32', 'recoveryPolicyDigest32', 'baseCapsuleDigest32', 'queryDigest32']);
  if (v.schema !== 1) return followerBackupFail('purpose');
  for (const key of ['bindingDigest32', 'targetDigest32', 'recoveryPolicyDigest32', 'baseCapsuleDigest32', 'queryDigest32']) digest(v[key]);
  return domainHash('Smirk/native-follower/c1-purpose/v1', encoder.encode(canonicalJson(v)));
}
function source(input: unknown): NativeFollowerBackupSource {
  const v = object(input, ['sourceCommit40', 'nativeInputsDigest32', 'productWasmDigest32', 'productGlueDigest32', 'walletWasmDigest32', 'algorithmId']);
  try { nativePairFromAlgorithm(v.algorithmId,'follower-recovery'); } catch { return followerBackupFail('source'); }
  return Object.freeze({ sourceCommit40: digest(v.sourceCommit40, 20), nativeInputsDigest32: digest(v.nativeInputsDigest32), productWasmDigest32: digest(v.productWasmDigest32),
    productGlueDigest32: digest(v.productGlueDigest32), walletWasmDigest32: digest(v.walletWasmDigest32), algorithmId: v.algorithmId as string });
}
export function nativeFollowerBackupSourceFacts(input: unknown): Readonly<{ source32: string; artifact32: string }> {
  const v = source(input);
  return Object.freeze({ source32: domainHash('Smirk/native-follower/backup-source/v1', encoder.encode(canonicalJson(v))),
    artifact32: domainHash('Smirk/native-follower/backup-artifacts/v1', concatBytes(...[v.nativeInputsDigest32, v.productWasmDigest32, v.productGlueDigest32, v.walletWasmDigest32].map(hexToBytes))) });
}
export interface NativeFollowerBackupBundle {
  readonly schema: 1 | 2; readonly kind: 'native-follower-backup'; readonly fingerprint: string; readonly source: NativeFollowerBackupSource;
  readonly native: Readonly<{ schema: 1; locatorJson: string; checkpointHex: string; metadataJson: string }>;
  readonly wow: Readonly<{ ledger: SpendLedgerBackupEnvelope;
    latch: Readonly<{ schema: 1; fingerprint: string; namespace: string; genesis: string; state: 'Enrolled' }> }>;
  readonly protocol?: readonly NativeFollowerBackupProtocolEntry[];
  readonly backend?: Readonly<{ url: string; apiStyle: 'flat' | 'namespaced' }>;
}
export interface NativeFollowerBackupProtocolEntry {
  readonly role: 'outbox' | 'original' | 'recovery'; readonly namespace32: string;
  readonly fence: Readonly<{ version: 1; token32: string; state: 'held' }>;
  readonly ciphertextHex: string;
}
export function validateNativeFollowerBackupBundle(input: unknown): NativeFollowerBackupBundle {
  prewalk(input);
  const variant = input as Partial<NativeFollowerBackupBundle>;
  if (variant.schema !== 1 && variant.schema !== 2) return followerBackupFail('schema');
  const v = object(input, ['schema', 'kind', 'fingerprint', 'source', 'native', 'wow', ...(variant.schema === 2 ? ['protocol', 'backend'] : [])]);
  if (v.kind !== 'native-follower-backup') return followerBackupFail('schema');
  const fingerprint = digest(v.fingerprint), facts = source(v.source), identity = nativeFollowerBackupSourceFacts(facts), pair=nativePairFromAlgorithm(facts.algorithmId,'follower-recovery');
  const n = object(v.native, ['schema', 'locatorJson', 'checkpointHex', 'metadataJson']);
  if (n.schema !== 1) return followerBackupFail('schema');
  const locator = nativeFollowerRecoveryLocator(json(n.locatorJson, 4096));
  const meta = nativeFollowerRecoveryMetadata(json(n.metadataJson, 16384));
  const checkpointHex = ciphertext(n.checkpointHex, 2 * 1024 * 1024);
  const wallet32 = domainHash('Smirk/native-wallet-scope/v1', concatBytes(hexToBytes(fingerprint), new Uint8Array([1])));
  if (meta.wallet32 !== wallet32 || locator.wallet32 !== wallet32 || locator.session32 !== meta.session32
    || locator.capsule32 !== meta.baseCapsuleDigest32 || meta.source32 !== identity.source32 || meta.artifact32 !== identity.artifact32
    || hash(hexToBytes(checkpointHex)) !== meta.checkpointDigest32) return followerBackupFail('association');
  const wow = object(v.wow, ['ledger', 'latch']), l = validateSpendLedgerBackup(wow.ledger, privacyLedgerNamespace(fingerprint,pair.privacyAsset), MAX_NATIVE_SETTLEMENT_BACKUP_BYTES, followerBackupFail);
  const namespace = privacyLedgerNamespace(fingerprint,pair.privacyAsset), genesis = digest(l.genesis);
  if(privacyRecordAsset(l)!==pair.privacyAsset) return followerBackupFail('ledger_asset');
  const latch = object(wow.latch, ['schema', 'fingerprint', 'namespace', 'genesis', 'state']);
  if (l.namespace !== namespace || latch.schema !== 1 || latch.fingerprint !== fingerprint || latch.namespace !== namespace
    || latch.genesis !== genesis || latch.state !== 'Enrolled') return followerBackupFail('wallet_identity');
  let protocol: readonly NativeFollowerBackupProtocolEntry[] | undefined;
  let backend: NativeFollowerBackupBundle['backend'];
  if (v.schema === 2) {
    const selected = object(v.backend, ['url', 'apiStyle']);
    if (typeof selected.url !== 'string' || !selected.url || selected.url.length > 2048
      || !['flat', 'namespaced'].includes(selected.apiStyle as string)) return followerBackupFail('backend');
    let url: URL;
    try { url = new URL(selected.url); } catch { return followerBackupFail('backend'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      return followerBackupFail('backend');
    backend = Object.freeze({ url: selected.url, apiStyle: selected.apiStyle as 'flat' | 'namespaced' });
    if (!Array.isArray(v.protocol) || v.protocol.length !== 3) return followerBackupFail('protocol_inventory');
    const expected = [locator.scope32, nativeFollowerOriginalNamespace(locator), locator.namespace32];
    if (new Set(expected).size !== 3) return followerBackupFail('protocol_inventory');
    const roles = ['outbox', 'original', 'recovery'] as const;
    protocol = Object.freeze(v.protocol.map((entry, index) => {
      const row = object(entry, ['role', 'namespace32', 'fence', 'ciphertextHex']);
      const observed = object(row.fence, ['version', 'token32', 'state']);
      if (row.role !== roles[index] || digest(row.namespace32) !== expected[index]
        || observed.version !== 1 || observed.state !== 'held') return followerBackupFail('protocol_inventory');
      const token32 = digest(observed.token32), wire = ciphertext(row.ciphertextHex, 2 * 1024 * 1024);
      if (index === 2 && wire !== checkpointHex) return followerBackupFail('checkpoint_inventory');
      return Object.freeze({ role: roles[index]!, namespace32: expected[index] as string,
        fence: Object.freeze({ version: 1 as const, token32, state: 'held' as const }), ciphertextHex: wire });
    }));
  }
  return Object.freeze({ schema: variant.schema, kind: 'native-follower-backup', fingerprint, source: facts,
    native: Object.freeze({ schema: 1, locatorJson: n.locatorJson as string, checkpointHex, metadataJson: n.metadataJson as string }),
    wow: Object.freeze({ ledger: Object.freeze(l),
      latch: Object.freeze({ schema: 1, fingerprint, namespace, genesis, state: 'Enrolled' }) }), ...(protocol && backend ? { protocol, backend } : {}) });
}
/** Authenticate the complete wallet ledger; native opening separately checks inner custody. */
export function authenticateNativeFollowerBackupBundle(input: unknown, codec: WalletWowLedgerCodec): NativeFollowerBackupBundle {
  const bundle = validateNativeFollowerBackupBundle(input), l = bundle.wow.ledger;
  if (codec.fingerprint !== bundle.fingerprint || codec.namespace !== l.namespace) return followerBackupFail('wallet_identity');
  const state = codec.open(validateWowLedgerEnvelope(decodeSpendLedgerBackup(l),l.namespace));
  const meta = nativeFollowerRecoveryMetadata(JSON.parse(bundle.native.metadataJson));
  if (meta.c1) {
    const row = state.operations.find(value => value.id32 === meta.c1!.operation32) as unknown as Record<string, unknown> | undefined;
    if (!row || row.kind !== privacySpendKind(nativePairFromAlgorithm(bundle.source.algorithmId,'follower-recovery').privacyAsset,'Follower') || row.planDigest32 !== meta.c1.planDigest32 || nativeFollowerPurposeDigest(row.purpose) !== meta.c1.purposeDigest32) return followerBackupFail('c1_association');
    const purpose = row.purpose as Record<string, unknown>;
    if (purpose.targetDigest32 !== meta.targetDigest32 || purpose.recoveryPolicyDigest32 !== meta.policyDigest32 || purpose.baseCapsuleDigest32 !== meta.baseCapsuleDigest32) return followerBackupFail('c1_association');
    if (meta.signedDeposit) {
      if (row.phase !== 'Signed' || !row.signed || typeof row.signed !== 'object') return followerBackupFail('signed_association');
      const signed = row.signed as Record<string, unknown>;
      if (signed.txid !== meta.signedDeposit.transaction32 || signed.wireDigest32 !== meta.signedDeposit.wireDigest32) return followerBackupFail('signed_association');
    } else if (row.phase === 'Signed') return followerBackupFail('signed_association');
  }
  return bundle;
}
/** A live successor checkpoint has no archived predecessor inventory of its own. */
export function validateCurrentFollowerCheckpointBundle(
  archived: NativeFollowerBackupBundle,
  native: NativeFollowerBackupBundle['native'],
  wow: NativeFollowerBackupBundle['wow'],
): NativeFollowerBackupBundle {
  return validateNativeFollowerBackupBundle({ schema: 1, kind: 'native-follower-backup',
    fingerprint: archived.fingerprint, source: archived.source, native, wow });
}
export interface NativeFollowerBackupHeader {
  readonly schema: 1 | 2; readonly kdfVersion: 1; readonly purpose: typeof NATIVE_FOLLOWER_BACKUP_PURPOSE | typeof PORTABLE_FOLLOWER_BACKUP_PURPOSE; readonly network: 'mainnet';
  readonly role: 'follower'; readonly fingerprint: string; readonly encryptedKeystoreJson: string; readonly encryptedKeystoreDigest32: string; readonly ciphertextBytes: number;
}
export function nativeFollowerBackupHeader(fingerprint: string, encryptedKeystoreJson: string, ciphertextBytes: number, schema: 1 | 2 = 1): NativeFollowerBackupHeader {
  const parsed = json(encryptedKeystoreJson, 8192);
  if (backupEncryptedKeystore(parsed) !== encryptedKeystoreJson || parsed.fingerprint !== fingerprint) return followerBackupFail('encrypted_keystore');
  const size = integer(ciphertextBytes, 40); if (size > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return followerBackupFail('capacity');
  return Object.freeze({ schema, kdfVersion: 1, purpose: schema === 2 ? PORTABLE_FOLLOWER_BACKUP_PURPOSE : NATIVE_FOLLOWER_BACKUP_PURPOSE, network: 'mainnet', role: 'follower', fingerprint: digest(fingerprint),
    encryptedKeystoreJson, encryptedKeystoreDigest32: hash(encoder.encode(encryptedKeystoreJson)), ciphertextBytes: size });
}
export const nativeFollowerBackupAad = (header: NativeFollowerBackupHeader): Uint8Array => encoder.encode(canonicalJson(header));
export function encodeNativeFollowerBackup(header: NativeFollowerBackupHeader, ciphertext: Uint8Array): Uint8Array {
  const aad = nativeFollowerBackupAad(header), size = MAGIC.length + 4 + aad.length + ciphertext.length;
  if (ciphertext.length !== header.ciphertextBytes || size > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return followerBackupFail('capacity');
  const length = new Uint8Array(4); new DataView(length.buffer).setUint32(0, aad.length, false);
  const magic = new Uint8Array(MAGIC); magic[magic.length - 1] = header.schema;
  return concatBytes(magic, length, aad, ciphertext);
}
export function decodeNativeFollowerBackup(input: unknown): Readonly<{ header: NativeFollowerBackupHeader; ciphertext: Uint8Array }> {
  if (!(input instanceof Uint8Array) || input.length < 52 || input.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return followerBackupFail('capacity');
  if (typeof SharedArrayBuffer !== 'undefined' && input.buffer instanceof SharedArrayBuffer) return followerBackupFail('encoding');
  const bytes = new Uint8Array(input);
  if (!MAGIC.subarray(0, MAGIC.length - 1).every((value, i) => bytes[i] === value)
    || (bytes[MAGIC.length - 1] !== 1 && bytes[MAGIC.length - 1] !== 2)) return followerBackupFail('purpose');
  const length = new DataView(bytes.buffer, bytes.byteOffset + MAGIC.length, 4).getUint32(0, false), start = MAGIC.length + 4;
  if (!length || length > 12288 || start + length + 40 > bytes.length) return followerBackupFail('encoding');
  let text: string; try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start, start + length)); } catch { return followerBackupFail('encoding'); }
  const raw = object(json(text, 12288), ['schema', 'kdfVersion', 'purpose', 'network', 'role', 'fingerprint', 'encryptedKeystoreJson', 'encryptedKeystoreDigest32', 'ciphertextBytes']);
  if (raw.schema !== 1 && raw.schema !== 2) return followerBackupFail('header');
  const header = nativeFollowerBackupHeader(digest(raw.fingerprint), raw.encryptedKeystoreJson as string, integer(raw.ciphertextBytes, 40), raw.schema);
  if (canonicalJson(header) !== text || header.schema !== bytes[MAGIC.length - 1]
    || header.ciphertextBytes !== bytes.length - start - length) return followerBackupFail('header');
  return Object.freeze({ header, ciphertext: bytes.slice(start + length) });
}
export function encodeNativeFollowerBackupBody(input: unknown): Uint8Array {
  const value = validateNativeFollowerBackupBundle(input), bytes = encoder.encode(canonicalJson(value));
  if (bytes.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return followerBackupFail('capacity'); return bytes;
}
export function decodeNativeFollowerBackupBody(bytes: Uint8Array): NativeFollowerBackupBundle {
  if (bytes.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return followerBackupFail('capacity');
  let text: string; try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return followerBackupFail('encoding'); }
  const value = validateNativeFollowerBackupBundle(json(text, MAX_NATIVE_SETTLEMENT_BACKUP_BYTES));
  if (canonicalJson(value) !== text) return followerBackupFail('encoding'); return value;
}
