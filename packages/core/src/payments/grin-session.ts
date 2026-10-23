import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export const GRIN_SESSION_DB = 'smirk-grin-exchanges-v1';
export const MAX_GRIN_SESSION_BYTES = 2 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const PHASES = new Set(['awaiting_response', 'response_bound', 'signed', 'submission_intent', 'submitted', 'submission_unknown']);

export class GrinSessionRefusal extends Error {
  constructor(readonly cause: 'arguments' | 'wallet_changed' | 'wallet_identity' | 'authentication'
    | 'schema' | 'phase' | 'response_changed' | 'revision' | 'unsupported' | 'busy' | 'storage'
    | 'closed' | 'outcome_unknown', readonly underlying?: GrinSessionRefusal['cause']) {
    super(`Grin exchange: ${cause}${underlying ? ` (${underlying})` : ''}`);
    this.name = 'GrinSessionRefusal';
  }
}

export interface GrinSessionRef { readonly namespace: string; readonly slateId: string }
export interface GrinSessionOriginal {
  slateJson: string;
  contextJson: string;
  armored: string;
  inputsJson: string;
  ownOutputJson: string;
}
export interface GrinSessionSigned {
  txJson: string;
  txBytesHex: string;
  responseDigest: string;
  digest: string;
  slateJson: string;
  kernelExcessHex: string;
}
export interface GrinSubmission {
  attemptId: string;
  backendUrl: string;
  apiStyle: 'namespaced' | 'flat';
}
export interface GrinSessionRecord {
  schema: 1;
  namespace: string;
  slateId: string;
  genesis: string;
  revision: number;
  flow: 'send' | 'invoice';
  role: 'initiator';
  phase: 'awaiting_response' | 'response_bound' | 'signed' | 'submission_intent' | 'submitted' | 'submission_unknown';
  original: GrinSessionOriginal;
  originalDigest: string;
  response?: { slateJson: string; digest: string };
  signed?: GrinSessionSigned;
  submission?: GrinSubmission;
}
export interface GrinSessionEnvelope {
  schema: 1;
  namespace: string;
  slateId: string;
  genesis: string;
  revision: number;
  ciphertext: Uint8Array;
}
export interface GrinSessionCodec {
  readonly fingerprint: string;
  readonly namespace: string;
  readonly signal: AbortSignal;
  assertCurrent(): void;
  seal(record: GrinSessionRecord): GrinSessionEnvelope;
  open(envelope: GrinSessionEnvelope): GrinSessionRecord;
}

function exact(value: unknown, required: string[], optional: string[] = []): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || required.some(key => !Object.hasOwn(value, key))
    || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) {
    throw new GrinSessionRefusal('schema');
  }
}
function text(value: unknown, max = MAX_GRIN_SESSION_BYTES): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max)
    throw new GrinSessionRefusal('schema');
}
function jsonText(value: unknown): asserts value is string {
  text(value);
  try { JSON.parse(value); }
  catch { throw new GrinSessionRefusal('schema'); }
}
export function grinSessionDigest(value: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(value)));
}
export function grinSessionNamespace(fingerprint: string): string {
  if (!HASH.test(fingerprint)) throw new GrinSessionRefusal('wallet_identity');
  return grinSessionDigest(`Smirk/wallet/GRIN/mainnet/exchange/v1\0${fingerprint}`);
}
export function validateGrinSessionRef(value: unknown, namespace: string): GrinSessionRef {
  exact(value, ['namespace', 'slateId']);
  if (value.namespace !== namespace || typeof value.slateId !== 'string' || !UUID.test(value.slateId))
    throw new GrinSessionRefusal('schema');
  return { namespace, slateId: value.slateId };
}
export function grinSessionOriginalDigest(original: GrinSessionOriginal): string {
  return grinSessionDigest(JSON.stringify([original.slateJson, original.contextJson, original.armored, original.inputsJson, original.ownOutputJson]));
}
export function grinSessionSignedDigest(signed: Omit<GrinSessionSigned, 'digest'>): string {
  return grinSessionDigest(JSON.stringify([signed.responseDigest, signed.txJson, signed.txBytesHex, signed.slateJson, signed.kernelExcessHex]));
}
export function validateGrinSessionRecord(value: unknown, namespace: string): GrinSessionRecord {
  exact(value, ['schema', 'namespace', 'slateId', 'genesis', 'revision', 'flow', 'role', 'phase', 'original', 'originalDigest'], ['response', 'signed', 'submission']);
  validateGrinSessionRef({ namespace: value.namespace, slateId: value.slateId }, namespace);
  if (value.schema !== 1 || typeof value.genesis !== 'string' || !HASH.test(value.genesis)
    || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0
    || value.role !== 'initiator' || (value.flow !== 'send' && value.flow !== 'invoice') || !PHASES.has(String(value.phase)))
    throw new GrinSessionRefusal('schema');
  exact(value.original, ['slateJson', 'contextJson', 'armored', 'inputsJson', 'ownOutputJson']);
  for (const key of ['slateJson', 'contextJson', 'inputsJson', 'ownOutputJson']) jsonText(value.original[key]);
  text(value.original.armored);
  const original = value.original as unknown as GrinSessionOriginal;
  if (value.originalDigest !== grinSessionOriginalDigest(original)) throw new GrinSessionRefusal('schema');
  const slate = JSON.parse(original.slateJson) as Record<string, unknown>;
  if (!slate || slate.id !== value.slateId || slate.sta !== (value.flow === 'send' ? 'S1' : 'I1'))
    throw new GrinSessionRefusal('schema');
  const hasResponse = Object.hasOwn(value, 'response'), hasSigned = Object.hasOwn(value, 'signed'), hasSubmission = Object.hasOwn(value, 'submission');
  if (hasResponse) {
    exact(value.response, ['slateJson', 'digest']); jsonText(value.response.slateJson);
    if (value.response.digest !== grinSessionDigest(value.response.slateJson)) throw new GrinSessionRefusal('schema');
    const response = JSON.parse(value.response.slateJson) as Record<string, unknown>;
    if (!response || response.id !== value.slateId || response.sta !== (value.flow === 'send' ? 'S2' : 'I2'))
      throw new GrinSessionRefusal('schema');
  }
  if (hasSigned) {
    exact(value.signed, ['txJson', 'txBytesHex', 'responseDigest', 'digest', 'slateJson', 'kernelExcessHex']);
    jsonText(value.signed.txJson); jsonText(value.signed.slateJson);
    if (typeof value.signed.txBytesHex !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(value.signed.txBytesHex)
      || !hasResponse || value.signed.responseDigest !== (value.response as Record<string, unknown>).digest
      || value.signed.digest !== grinSessionSignedDigest(value.signed as unknown as GrinSessionSigned))
      throw new GrinSessionRefusal('schema');
    if (typeof value.signed.kernelExcessHex !== 'string' || !/^[0-9a-f]{66}$/.test(value.signed.kernelExcessHex))
      throw new GrinSessionRefusal('schema');
    const final = JSON.parse(value.signed.slateJson) as Record<string, unknown>;
    if (!final || final.id !== value.slateId || final.sta !== (value.flow === 'send' ? 'S3' : 'I3'))
      throw new GrinSessionRefusal('schema');
  }
  if (hasSubmission) {
    exact(value.submission, ['attemptId', 'backendUrl', 'apiStyle']);
    if (typeof value.submission.attemptId !== 'string' || !HASH.test(value.submission.attemptId)
      || typeof value.submission.backendUrl !== 'string'
      || (value.submission.apiStyle !== 'namespaced' && value.submission.apiStyle !== 'flat'))
      throw new GrinSessionRefusal('schema');
    try {
      const url = new URL(value.submission.backendUrl);
      if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol))
        throw new Error();
    } catch { throw new GrinSessionRefusal('schema'); }
  }
  const phase = value.phase;
  if ((phase !== 'awaiting_response') !== hasResponse
    || (phase !== 'awaiting_response' && phase !== 'response_bound') !== hasSigned
    || ['submission_intent', 'submitted', 'submission_unknown'].includes(String(phase)) !== hasSubmission)
    throw new GrinSessionRefusal('phase');
  const encoded = new TextEncoder().encode(JSON.stringify(value));
  try { if (encoded.byteLength > MAX_GRIN_SESSION_BYTES) throw new GrinSessionRefusal('schema'); }
  finally { encoded.fill(0); }
  return structuredClone(value) as unknown as GrinSessionRecord;
}
export function validateGrinSessionEnvelope(value: unknown, namespace: string): GrinSessionEnvelope {
  exact(value, ['schema', 'namespace', 'slateId', 'genesis', 'revision', 'ciphertext']);
  validateGrinSessionRef({ namespace: value.namespace, slateId: value.slateId }, namespace);
  if (value.schema !== 1 || typeof value.genesis !== 'string' || !HASH.test(value.genesis)
    || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0
    || !(value.ciphertext instanceof Uint8Array) || value.ciphertext.length < 40
    || value.ciphertext.length > MAX_GRIN_SESSION_BYTES + 40)
    throw new GrinSessionRefusal('schema');
  return structuredClone(value) as unknown as GrinSessionEnvelope;
}
export function grinSessionAad(value: Pick<GrinSessionEnvelope, 'namespace' | 'slateId' | 'genesis' | 'revision'>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(['Smirk/GRIN/mainnet/exchange/v1', value.namespace, value.slateId, value.genesis, value.revision]));
}
