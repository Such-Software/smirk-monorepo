import { nativePairDirectionTag, nativePairFromDirection, type NativeChainPair } from './chain-pair';
/** Closed catalog data. Native descriptor JSON remains exact and is never an authoring grant. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';

export const NATIVE_RECOVERY_DB = 'smirk-native-recovery-catalog-v1';
export const MAX_RECOVERY_ENTRIES = 256;
export const MAX_RECOVERY_PAGE = 32;
export const MAX_RECOVERY_DESCRIPTOR = 128 * 1024;
export const MAX_RECOVERY_LOCATOR = 256 * 1024;
export const MAX_RECOVERY_INDEX = 128 * 1024;
const encoder = new TextEncoder();
const HASH = /^[0-9a-f]{64}$/;
export class NativeRecoveryRefusal extends Error {
  constructor(readonly cause: string,
    readonly outcome: 'Refused' | 'Conflict' | 'ConfirmedNotWritten' | 'OutcomeUnknown' = 'Refused',
    readonly notWritten: 'NotSubmitted' | 'TerminalAbort' | undefined = outcome === 'ConfirmedNotWritten' ? 'NotSubmitted' : undefined) {
    super(`Native recovery refused: ${cause}.`);
    this.name = 'NativeRecoveryRefusal';
  }
}
export const recoveryFail = (cause: string, outcome?: NativeRecoveryRefusal['outcome']): never => {
  throw new NativeRecoveryRefusal(cause, outcome);
};
export function recoveryObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return recoveryFail('schema');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== keys.length || keys.some(key => !descriptors[key] || !('value' in descriptors[key]!)))
    return recoveryFail('schema');
  return value as Record<string, unknown>;
}
export function recoveryHash(value: unknown): string {
  if (typeof value !== 'string' || !HASH.test(value) || !/[1-9a-f]/.test(value)) return recoveryFail('identity');
  return value;
}
function hex(value: unknown, length: number): string {
  if (typeof value !== 'string' || value.length !== length * 2 || !/^(?:[0-9a-f]{2})+$/.test(value)) return recoveryFail('encoding');
  return value;
}
export function recoveryRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return recoveryFail('revision');
  return value;
}
export function recoveryU64(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value) || BigInt(value) > (1n << 64n) - 1n)
    return recoveryFail('revision');
  return value;
}
export function recoveryBytes(value: unknown, maximum: number): Uint8Array {
  if (!(value instanceof Uint8Array) || value.byteLength < 40 || value.byteLength > maximum + 40) return recoveryFail('bounds');
  return new Uint8Array(value);
}
export const recoveryDigest = (value: Uint8Array): string => bytesToHex(sha256(value));
export function nativeRecoveryNamespace(fingerprint: string): string {
  recoveryHash(fingerprint);
  return recoveryDigest(concatBytes(encoder.encode('Smirk/native-recovery-catalog/namespace/v1\0'), hexToBytes(fingerprint), new Uint8Array([1, 1, 1])));
}
export interface NativeRecoverySession {
  readonly walletScope32: string; readonly scope32: string; readonly offerId28: string;
  readonly leaderMessaging33: string; readonly followerMessaging33: string;
  readonly leaderRoute32: string; readonly followerRoute32: string; readonly deadline: string;
  readonly reverseOrigin?: 'reverse-requester-leader-v1';
  readonly direction?: number;
}
export interface NativeRecoveryDescriptor {
  readonly schema: 1 | 2; readonly ownerDescriptorJson: string; readonly session: NativeRecoverySession;
  readonly publicContextJson: string; readonly session32: string; readonly protocolNamespace32: string;
  readonly graphDigest32: string; readonly templateCommitment32: string; readonly peerViewCommitment32: string;
  readonly createdCheckpointDigest32: string; readonly createdCheckpointRevision: string;
  readonly sourceV3Digest32: string; readonly sourceV3Revision: string; readonly msg3Digest32: string;
  readonly reservation: Readonly<{ operationId: string; planDigest: string; authorityHistory: string }>;
}
const descriptorKeys = ['schema', 'ownerDescriptorJson', 'session', 'publicContextJson', 'session32', 'protocolNamespace32',
  'graphDigest32', 'templateCommitment32', 'peerViewCommitment32', 'createdCheckpointDigest32', 'createdCheckpointRevision',
  'sourceV3Digest32', 'sourceV3Revision', 'msg3Digest32', 'reservation'];
const sessionKeys = ['walletScope32', 'scope32', 'offerId28', 'leaderMessaging33', 'followerMessaging33', 'leaderRoute32', 'followerRoute32', 'deadline'];
function json(value: unknown, maximum: number): { text: string; parsed: unknown } {
  if (typeof value !== 'string' || !value.length || value.length > maximum || encoder.encode(value).byteLength > maximum) return recoveryFail('bounds');
  try { return { text: value, parsed: JSON.parse(value) }; } catch { return recoveryFail('encoding'); }
}
export function validateRecoveryDescriptor(text: unknown): NativeRecoveryDescriptor {
  const encoded = json(text, MAX_RECOVERY_DESCRIPTOR), v = recoveryObject(encoded.parsed, descriptorKeys);
  if (v.schema !== 1 && v.schema !== 2) return recoveryFail('schema');
  const reverse=v.schema===2;
  const owner = recoveryObject(json(v.ownerDescriptorJson, 1024).parsed, ['schema', 'kdfVersion', 'codec', 'network', 'role', 'direction',
    'walletScope32', 'approvalID32', 'approvalCommitment32', 'backendIdentity32', 'storeNamespace32']);
  let direction: ReturnType<typeof nativePairFromDirection>;
  try { direction = nativePairFromDirection(owner.direction); } catch { return recoveryFail('identity'); }
  if (direction.utxoFirst === reverse) return recoveryFail('identity');
  const keys = reverse ? [...sessionKeys, 'reverseOrigin'] : [...sessionKeys];
  // The native descriptor omits direction for both legacy LTC/WOW orientations.
  const tagged = direction.pair.id !== 'ltc-wow';
  if (tagged) keys.push('direction');
  const session = recoveryObject(v.session, keys);
  if (tagged && session.direction !== nativePairDirectionTag(direction.pair, direction.utxoFirst)) return recoveryFail('identity');
  if(reverse&&session.reverseOrigin!=='reverse-requester-leader-v1')return recoveryFail('identity');
  for (const key of ['walletScope32', 'scope32', 'leaderRoute32', 'followerRoute32']) recoveryHash(session[key]);
  hex(session.offerId28, 28); hex(session.leaderMessaging33, 33); hex(session.followerMessaging33, 33); recoveryU64(session.deadline);
  if (owner.schema !== 1 || owner.kdfVersion !== 1 || owner.codec !== (reverse?'owned-reverse-request-v1':'owned-offer-v2') || owner.network !== 'mainnet'
    || owner.role !== 'leader' || owner.walletScope32 !== session.walletScope32) return recoveryFail('identity');
  for (const key of ['walletScope32', 'approvalID32', 'approvalCommitment32', 'backendIdentity32', 'storeNamespace32']) recoveryHash(owner[key]);
  const context = json(v.publicContextJson, MAX_RECOVERY_DESCRIPTOR).parsed;
  if (!context || typeof context !== 'object' || Array.isArray(context)) return recoveryFail('schema');
  for (const key of ['session32', 'protocolNamespace32', 'graphDigest32', 'templateCommitment32', 'peerViewCommitment32',
    'createdCheckpointDigest32', 'sourceV3Digest32', 'msg3Digest32']) recoveryHash(v[key]);
  recoveryU64(v.createdCheckpointRevision); recoveryU64(v.sourceV3Revision);
  const reservation = recoveryObject(v.reservation, ['operationId', 'planDigest', 'authorityHistory']);
  for (const key of ['operationId', 'planDigest', 'authorityHistory']) recoveryHash(reservation[key]);
  const expected = recoveryDigest(concatBytes(encoder.encode(reverse?'Smirk/reverse-requester-leader/protocol-namespace/v1\0':'Smirk/protocol-vault/async-namespace/v3\0'), hexToBytes(v.session32 as string)));
  if (v.protocolNamespace32 !== expected) return recoveryFail('identity');
  return Object.freeze({ ...v, session: Object.freeze({ ...session }), reservation: Object.freeze({ ...reservation }) }) as unknown as NativeRecoveryDescriptor;
}
export function nativeRecoveryPair(descriptor: NativeRecoveryDescriptor): Readonly<NativeChainPair> {
  const checked=validateRecoveryDescriptor(JSON.stringify(descriptor));
  return nativePairFromDirection(JSON.parse(checked.ownerDescriptorJson).direction).pair;
}
export function nativeRecoveryLocatorId(text: string): string {
  const d = validateRecoveryDescriptor(text), owner = JSON.parse(d.ownerDescriptorJson) as { storeNamespace32: string };
  return recoveryDigest(concatBytes(encoder.encode(d.schema===2?'Smirk/reverse-requester-leader/recovery-locator/v1\0':'Smirk/native-recovery-locator/id/v1\0'), hexToBytes(d.session.walletScope32),
    hexToBytes(owner.storeNamespace32), hexToBytes(d.protocolNamespace32), hexToBytes(d.session32), hexToBytes(d.reservation.operationId)));
}
export interface NativePreparedAcknowledgement {
  readonly schema: 1; readonly locatorId: string; readonly descriptorDigest32: string; readonly session32: string;
  readonly protocolNamespace32: string; readonly graphDigest32: string; readonly msg3Digest32: string; readonly sourceV3Digest32: string;
  readonly operation32: string; readonly intent32: string; readonly preparedDigest32: string;
  readonly checkpointRevision: string; readonly checkpointDigest32: string;
}
export function validatePreparedAcknowledgement(value: unknown, descriptor: string): NativePreparedAcknowledgement {
  const v = recoveryObject(value, ['schema', 'locatorId', 'descriptorDigest32', 'session32', 'protocolNamespace32', 'graphDigest32',
    'msg3Digest32', 'sourceV3Digest32', 'operation32', 'intent32', 'preparedDigest32', 'checkpointRevision', 'checkpointDigest32']);
  const d = validateRecoveryDescriptor(descriptor);
  if (v.schema !== 1 || v.locatorId !== nativeRecoveryLocatorId(descriptor) || v.descriptorDigest32 !== recoveryDigest(encoder.encode(descriptor))
    || ['session32', 'protocolNamespace32', 'graphDigest32', 'msg3Digest32', 'sourceV3Digest32'].some(key => v[key] !== d[key as keyof NativeRecoveryDescriptor]))
    return recoveryFail('association');
  for (const key of ['operation32', 'intent32', 'preparedDigest32', 'checkpointDigest32']) recoveryHash(v[key]);
  recoveryU64(v.checkpointRevision);
  if (BigInt(v.checkpointRevision as string) <= BigInt(d.sourceV3Revision)) return recoveryFail('revision');
  return Object.freeze({ ...v }) as unknown as NativePreparedAcknowledgement;
}
interface Header { readonly schema: 1; readonly kind: 'anchor' | 'index' | 'locator'; readonly namespace: string; readonly genesis: string; readonly id: string; readonly revision: number }
export interface NativeRecoveryAnchor extends Header { readonly kind: 'anchor'; readonly id: 'anchor'; readonly fingerprint: string }
export interface NativeRecoveryIndexEntry { readonly id: string; readonly descriptorDigest32: string; readonly revision: number; readonly envelopeDigest32: string }
export interface NativeRecoveryIndex extends Header { readonly kind: 'index'; readonly id: 'index'; readonly entries: readonly NativeRecoveryIndexEntry[] }
export interface NativeRecoveryLocator extends Header {
  readonly kind: 'locator'; readonly phase: 'Pending' | 'Ready'; readonly descriptor: string; readonly descriptorDigest32: string;
  readonly prepared: NativePreparedAcknowledgement | null;
}
export type NativeRecoveryRecord = NativeRecoveryAnchor | NativeRecoveryIndex | NativeRecoveryLocator;
export interface NativeRecoveryEnvelope extends Header { readonly ciphertext: Uint8Array }
export interface NativeRecoveryCatalogCodec {
  readonly fingerprint: string; readonly namespace: string; readonly signal: AbortSignal;
  assertCurrent(): void;
  seal(value: NativeRecoveryRecord): NativeRecoveryEnvelope;
  open(value: NativeRecoveryEnvelope): NativeRecoveryRecord;
}
const headerKeys = ['schema', 'kind', 'namespace', 'genesis', 'id', 'revision'];
function header(v: Record<string, unknown>, namespace: string): void {
  if (v.schema !== 1 || !['anchor', 'index', 'locator'].includes(v.kind as string) || v.namespace !== namespace) return recoveryFail('schema');
  recoveryHash(v.namespace); recoveryHash(v.genesis); recoveryRevision(v.revision);
  if (v.kind === 'locator') recoveryHash(v.id); else if (v.id !== v.kind) return recoveryFail('identity');
}
export function validateRecoveryEnvelope(value: unknown, namespace: string): NativeRecoveryEnvelope {
  const v = recoveryObject(value, [...headerKeys, 'ciphertext']); header(v, namespace);
  const maximum = v.kind === 'locator' ? MAX_RECOVERY_LOCATOR : MAX_RECOVERY_INDEX;
  return Object.freeze({ ...v, ciphertext: recoveryBytes(v.ciphertext, maximum) }) as unknown as NativeRecoveryEnvelope;
}
export function nativeRecoveryAad(value: Header): Uint8Array {
  return encoder.encode(JSON.stringify(['Smirk/native-recovery-catalog/aad/v1', value.schema, value.kind, value.namespace, value.genesis, value.id, value.revision]));
}
export function nativeRecoveryEnvelopeDigest(value: NativeRecoveryEnvelope): string {
  return recoveryDigest(concatBytes(nativeRecoveryAad(value), value.ciphertext));
}
export function validateRecoveryRecord(value: unknown, namespace: string): NativeRecoveryRecord {
  if (!value || typeof value !== 'object') return recoveryFail('schema');
  const kindField = Object.getOwnPropertyDescriptor(value, 'kind');
  if (!kindField || !('value' in kindField)) return recoveryFail('schema');
  const kind = kindField.value;
  const extra = kind === 'anchor' ? ['fingerprint'] : kind === 'index' ? ['entries'] : ['phase', 'descriptor', 'descriptorDigest32', 'prepared'];
  const v = recoveryObject(value, [...headerKeys, ...extra]); header(v, namespace);
  if (kind === 'anchor') {
    recoveryHash(v.fingerprint);
    if (nativeRecoveryNamespace(v.fingerprint as string) !== namespace || v.revision !== 1) return recoveryFail('identity');
  } else if (kind === 'index') {
    if (!Array.isArray(v.entries) || v.entries.length > MAX_RECOVERY_ENTRIES) return recoveryFail('capacity');
    let previous = '';
    const entries = v.entries.map(raw => {
      const row = recoveryObject(raw, ['id', 'descriptorDigest32', 'revision', 'envelopeDigest32']);
      recoveryHash(row.id); recoveryHash(row.descriptorDigest32); recoveryHash(row.envelopeDigest32); recoveryRevision(row.revision);
      if (row.revision !== 1 && row.revision !== 2) return recoveryFail('revision');
      if ((row.id as string) <= previous) return recoveryFail('index'); previous = row.id as string;
      return Object.freeze({ ...row }) as unknown as NativeRecoveryIndexEntry;
    });
    if (encoder.encode(JSON.stringify(v)).length > MAX_RECOVERY_INDEX) return recoveryFail('bounds');
    return Object.freeze({ ...v, entries: Object.freeze(entries) }) as unknown as NativeRecoveryIndex;
  } else if (kind === 'locator') {
    if (!['Pending', 'Ready'].includes(v.phase as string) || typeof v.descriptor !== 'string') return recoveryFail('phase');
    validateRecoveryDescriptor(v.descriptor);
    if (v.id !== nativeRecoveryLocatorId(v.descriptor) || v.descriptorDigest32 !== recoveryDigest(encoder.encode(v.descriptor))) return recoveryFail('association');
    if (v.phase === 'Pending' ? v.prepared !== null || v.revision !== 1 : v.prepared === null || v.revision !== 2) return recoveryFail('phase');
    const prepared = v.phase === 'Ready' ? validatePreparedAcknowledgement(v.prepared, v.descriptor) : null;
    if (encoder.encode(JSON.stringify(v)).length > MAX_RECOVERY_LOCATOR) return recoveryFail('bounds');
    return Object.freeze({ ...v, prepared }) as unknown as NativeRecoveryLocator;
  } else return recoveryFail('schema');
  return Object.freeze({ ...v }) as unknown as NativeRecoveryRecord;
}
