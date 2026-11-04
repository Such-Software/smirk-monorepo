/** Encrypted native-settlement storage records. None of these values grants execution authority. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import type { BackendConfig } from '../../api/backend-config';

export const SETTLEMENT_DB = 'smirk-native-settlement-v1';
export const MAX_SETTLEMENT_CASES = 256;
export const MAX_SETTLEMENT_CAPSULE = 2 * 1024 * 1024;
export const MAX_SETTLEMENT_DESCRIPTOR = 384 * 1024;
export const MAX_SETTLEMENT_RECORD = 2 * MAX_SETTLEMENT_CAPSULE + 512 * 1024;
const HASH = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();

export class SettlementRefusal extends Error {
  constructor(readonly cause: string,
    readonly outcome: 'Refused' | 'Conflict' | 'ConfirmedNotWritten' | 'OutcomeUnknown' = 'Refused',
    readonly notWritten?: 'NotSubmitted' | 'TerminalAbort') {
    super(`Native settlement refused: ${cause}.`);
    this.name = 'SettlementRefusal';
  }
}
export function settlementFail(cause: string): never { throw new SettlementRefusal(cause); }
export const settlementDigest = (bytes: Uint8Array): string => bytesToHex(sha256(bytes));
export function settlementHash(value: unknown): string {
  if (typeof value !== 'string' || !HASH.test(value) || !/[1-9a-f]/.test(value)) return settlementFail('identity');
  return value;
}
export function settlementObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return settlementFail('schema');
  const properties = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== keys.length || keys.some(key => !properties[key] || !('value' in properties[key]!)))
    return settlementFail('schema');
  return value as Record<string, unknown>;
}
export function settlementRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return settlementFail('revision');
  return value;
}
export function settlementNamespace(fingerprint: string): string {
  settlementHash(fingerprint);
  return settlementDigest(concatBytes(encoder.encode('Smirk/wallet/BasicSwap/LTC-WOW/mainnet/settlement-store/v1\0'), hexToBytes(fingerprint)));
}

export interface SettlementPolicy {
  readonly schema: 1;
  readonly wowDestination: string;
  readonly wowMaxFee: string;
  readonly wowFeePerWeight: string;
  readonly wowFeeMask: string;
  readonly wowRestoreOrigin: string;
  readonly fundingValidUntil: string;
  readonly wowMinConfirmations: 10;
  readonly ltcLockMinConfirmations: 6;
  readonly ltcReleaseMarginSeconds: 3600;
  readonly refundSpendMinConfirmations: 6;
}
/** Immutable first-cell policy. Historical inspection validates encoding without extending time. */
export function validateSettlementPolicy(text: unknown): Readonly<SettlementPolicy> {
  if (typeof text !== 'string' || encoder.encode(text).length > 2048) return settlementFail('policy_bounds');
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return settlementFail('policy_encoding'); }
  const value = settlementObject(parsed, ['schema', 'wowDestination', 'wowMaxFee', 'wowFeePerWeight', 'wowFeeMask',
    'wowRestoreOrigin', 'fundingValidUntil', 'wowMinConfirmations', 'ltcLockMinConfirmations', 'ltcReleaseMarginSeconds', 'refundSpendMinConfirmations']);
  if (value.schema !== 1 || typeof value.wowDestination !== 'string' || value.wowDestination.length < 64
    || value.wowDestination.length > 256 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value.wowDestination)
    || value.wowMinConfirmations !== 10 || value.ltcLockMinConfirmations !== 6
    || value.ltcReleaseMarginSeconds !== 3600 || value.refundSpendMinConfirmations !== 6) return settlementFail('policy');
  const quantity = (name: string): string => {
    const n = value[name];
    if (typeof n !== 'string' || !/^[1-9][0-9]{0,19}$/.test(n) || BigInt(n) > (1n << 64n) - 1n)
      return settlementFail('policy_quantity');
    return n;
  };
  const policy: SettlementPolicy = { schema: 1, wowDestination: value.wowDestination, wowMaxFee: quantity('wowMaxFee'),
    wowFeePerWeight: quantity('wowFeePerWeight'), wowFeeMask: quantity('wowFeeMask'), wowRestoreOrigin: quantity('wowRestoreOrigin'), fundingValidUntil: quantity('fundingValidUntil'),
    wowMinConfirmations: 10, ltcLockMinConfirmations: 6, ltcReleaseMarginSeconds: 3600, refundSpendMinConfirmations: 6 };
  if (JSON.stringify(policy) !== text) return settlementFail('policy_encoding');
  return Object.freeze(policy);
}

export interface SettlementDescriptor {
  readonly schema: 1;
  readonly session32: string;
  readonly graphDigest32: string;
  readonly sourceV5Digest32: string;
  readonly readyLocatorId: string;
  readonly readyPreparedDigest32: string;
  readonly settlementNamespace32: string;
  readonly readyAcknowledgementDigest32: string;
  readonly reservationOperation32: string;
  readonly planDigest32: string;
  readonly authorityHistory32: string;
  readonly backendIdentity32: string;
  readonly unsignedLockTxid: string;
  readonly policyJson: string;
  readonly policyDigest32: string;
  readonly recoveryDescriptorJson: string;
  readonly recoveryDescriptorDigest32: string;
}
const descriptorKeys = ['schema', 'session32', 'graphDigest32', 'sourceV5Digest32', 'readyLocatorId', 'readyPreparedDigest32', 'settlementNamespace32',
  'readyAcknowledgementDigest32', 'reservationOperation32', 'planDigest32', 'authorityHistory32',
  'backendIdentity32', 'unsignedLockTxid', 'policyJson', 'policyDigest32', 'recoveryDescriptorJson', 'recoveryDescriptorDigest32'];
export function validateSettlementDescriptor(text: unknown): SettlementDescriptor {
  if (typeof text !== 'string' || text.length > MAX_SETTLEMENT_DESCRIPTOR || encoder.encode(text).length > MAX_SETTLEMENT_DESCRIPTOR)
    return settlementFail('descriptor_bounds');
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return settlementFail('descriptor_encoding'); }
  const value = settlementObject(parsed, descriptorKeys);
  if (value.schema !== 1) return settlementFail('schema');
  for (const key of descriptorKeys.slice(1)) if (key !== 'policyJson' && key !== 'recoveryDescriptorJson') settlementHash(value[key]);
  if (typeof value.recoveryDescriptorJson !== 'string' || value.recoveryDescriptorJson.length === 0
    || encoder.encode(value.recoveryDescriptorJson).length > 128 * 1024
    || settlementDigest(encoder.encode(value.recoveryDescriptorJson)) !== value.recoveryDescriptorDigest32)
    return settlementFail('recovery_descriptor');
  // Native decoding validates the original descriptor. Storage retains its exact bytes and binding only.
  try { const original: unknown = JSON.parse(value.recoveryDescriptorJson); if (!original || typeof original !== 'object' || Array.isArray(original)) return settlementFail('recovery_descriptor'); }
  catch { return settlementFail('recovery_descriptor'); }
  validateSettlementPolicy(value.policyJson);
  if (settlementDigest(encoder.encode(value.policyJson as string)) !== value.policyDigest32) return settlementFail('policy_digest');
  return Object.freeze({ ...value }) as unknown as SettlementDescriptor;
}
export function settlementCaseId(namespace: string, descriptor: string): string {
  const value = validateSettlementDescriptor(descriptor);
  return settlementDigest(concatBytes(encoder.encode('Smirk/native-settlement/case/v1\0'),
    hexToBytes(settlementHash(namespace)), hexToBytes(value.session32), hexToBytes(value.reservationOperation32)));
}

interface Header {
  readonly schema: 1;
  readonly kind: 'anchor' | 'index' | 'case';
  readonly namespace: string;
  readonly genesis: string;
  readonly id: string;
  readonly revision: number;
}
export interface SettlementAnchor extends Header { readonly kind: 'anchor'; readonly id: 'anchor'; readonly fingerprint: string }
export interface SettlementIndex extends Header {
  readonly kind: 'index'; readonly id: 'index';
  readonly entries: readonly Readonly<{ id: string; envelopeDigest32: string; byteLength: number }>[];
}
export interface SettlementCase extends Header {
  readonly kind: 'case';
  readonly descriptor: string;
  readonly phase: 'Pending' | 'Ready';
  readonly capsule: Readonly<{ ciphertextHex: string; digest32: string }> | null;
}
export type SettlementRecord = SettlementAnchor | SettlementIndex | SettlementCase;
export interface SettlementEnvelope extends Header { readonly ciphertext: Uint8Array }
export interface SettlementCodec {
  readonly fingerprint: string; readonly namespace: string; readonly signal: AbortSignal; readonly generation: number;
  readBackendSelection(): Promise<BackendConfig | null>;
  subscribeBackendSelection(listener: () => void): () => void;
  assertCurrent(): void;
  seal(value: SettlementRecord): SettlementEnvelope;
  open(value: SettlementEnvelope): SettlementRecord;
}
export function settlementAad(header: Header): Uint8Array {
  return encoder.encode(JSON.stringify(['Smirk/native-settlement/envelope/v1', header.schema, header.kind,
    header.namespace, header.genesis, header.id, header.revision]));
}
export const settlementEnvelopeDigest = (value: SettlementEnvelope): string =>
  settlementDigest(concatBytes(settlementAad(value), value.ciphertext));
function header(value: Record<string, unknown>, namespace: string): Header {
  if (value.schema !== 1 || value.namespace !== settlementHash(namespace)
    || !['anchor', 'index', 'case'].includes(String(value.kind))) return settlementFail('header');
  settlementHash(value.genesis); settlementRevision(value.revision);
  if (value.kind === 'case') settlementHash(value.id);
  else if (value.id !== value.kind) return settlementFail('header');
  return { schema: 1, kind: value.kind as Header['kind'], namespace, genesis: value.genesis as string,
    id: value.id as string, revision: value.revision as number };
}
export function validateSettlementRecord(input: unknown, namespace: string): SettlementRecord {
  // Inspect the discriminant as a data property before reading arbitrary input.
  const properties = input && typeof input === 'object' ? Object.getOwnPropertyDescriptors(input) : {};
  const kind = properties.kind && 'value' in properties.kind ? properties.kind.value : undefined;
  const base = ['schema', 'kind', 'namespace', 'genesis', 'id', 'revision'];
  const value = settlementObject(input, [...base, ...(kind === 'anchor' ? ['fingerprint'] : kind === 'index' ? ['entries'] : ['descriptor', 'phase', 'capsule'])]);
  const common = header(value, namespace);
  if (kind === 'anchor') {
    const fingerprint = settlementHash(value.fingerprint);
    if (settlementNamespace(fingerprint) !== namespace) return settlementFail('wallet_identity');
    return { ...common, kind: 'anchor', id: 'anchor', fingerprint };
  }
  if (kind === 'index') {
    if (!Array.isArray(value.entries) || value.entries.length > MAX_SETTLEMENT_CASES) return settlementFail('capacity');
    let previous = '';
    const entries = value.entries.map(input => {
      const row = settlementObject(input, ['id', 'envelopeDigest32', 'byteLength']);
      const id = settlementHash(row.id), envelopeDigest32 = settlementHash(row.envelopeDigest32);
      if (id <= previous) return settlementFail('index_order');
      if (typeof row.byteLength !== 'number' || !Number.isSafeInteger(row.byteLength) || row.byteLength < 40
        || row.byteLength > MAX_SETTLEMENT_RECORD + 40) return settlementFail('index_size');
      previous = id;
      return Object.freeze({ id, envelopeDigest32, byteLength: row.byteLength });
    });
    return { ...common, kind: 'index', id: 'index', entries: Object.freeze(entries) };
  }
  const descriptor = value.descriptor;
  validateSettlementDescriptor(descriptor);
  if (settlementCaseId(namespace, descriptor as string) !== common.id || !['Pending', 'Ready'].includes(String(value.phase)))
    return settlementFail('case_identity');
  let capsule: SettlementCase['capsule'] = null;
  if (value.phase === 'Ready') {
    const row = settlementObject(value.capsule, ['ciphertextHex', 'digest32']);
    if (typeof row.ciphertextHex !== 'string' || row.ciphertextHex.length < 80
      || row.ciphertextHex.length > MAX_SETTLEMENT_CAPSULE * 2 || !/^(?:[0-9a-f]{2})+$/.test(row.ciphertextHex))
      return settlementFail('capsule_bounds');
    const digest32 = settlementHash(row.digest32);
    if (settlementDigest(hexToBytes(row.ciphertextHex)) !== digest32) return settlementFail('capsule_digest');
    capsule = Object.freeze({ ciphertextHex: row.ciphertextHex, digest32 });
  } else if (value.capsule !== null) return settlementFail('pending_capsule');
  const result: SettlementCase = { ...common, kind: 'case', descriptor: descriptor as string, phase: value.phase as SettlementCase['phase'], capsule };
  if (encoder.encode(JSON.stringify(result)).length > MAX_SETTLEMENT_RECORD) return settlementFail('record_bounds');
  return result;
}
export function validateSettlementEnvelope(input: unknown, namespace: string): SettlementEnvelope {
  const value = settlementObject(input, ['schema', 'kind', 'namespace', 'genesis', 'id', 'revision', 'ciphertext']);
  const common = header(value, namespace);
  if (!(value.ciphertext instanceof Uint8Array) || value.ciphertext.length < 40
    || value.ciphertext.length > MAX_SETTLEMENT_RECORD + 40) return settlementFail('envelope_bounds');
  return { ...common, ciphertext: new Uint8Array(value.ciphertext) };
}
