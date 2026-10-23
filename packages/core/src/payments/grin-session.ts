import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export const GRIN_SESSION_DB = 'smirk-grin-exchanges-v1';
export const MAX_GRIN_SESSION_BYTES = 2 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const PHASES = new Set(['awaiting_response', 'response_bound', 'signed', 'submission_intent', 'submitted', 'submission_unknown', 'responder_prepared', 'reply_committed', 'cancelled', 'legacy_preserved']);

export class GrinSessionRefusal extends Error {
  constructor(readonly cause: 'arguments' | 'wallet_changed' | 'wallet_identity' | 'authentication'
    | 'schema' | 'phase' | 'response_changed' | 'revision' | 'capacity' | 'unsupported' | 'busy' | 'storage'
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
  counterparty?: { channel: 'manual' | 'nostr' | 'backend'; slatepackAddress?: string; pubkeyHex?: string; userId?: string; senderPubkeyHex?: string; relayId?: string; localUserId?: string; backendUrl?: string; apiStyle?: 'flat' | 'namespaced' };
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
export interface GrinResponderPreparation {
  inputSlateJson: string;
  inputsJson: string;
  outputPath: [number, number, number, number];
  kernelNonceHex: string;
  kernelOffsetHex: string;
  bpRewindNonceHex: string;
  bpPrivateNonceHex: string;
  address: string;
  peerAddress: string | null;
  amount: number;
  approvedFee: number;
}
export interface GrinSessionReply {
  slateJson: string;
  armored: string;
  contextJson: string;
  ownOutputJson: string;
  kernelExcessHex: string;
  digest: string;
}
export interface GrinSessionSummary {
  sessionRef: GrinSessionRef;
  flow: 'send' | 'invoice';
  role: 'initiator' | 'responder';
  phase: GrinSessionRecord['phase'];
  amount: number;
  fee: number;
  armored: string;
  kernelExcessHex?: string;
  counterparty?: GrinSessionOriginal['counterparty'];
  quoteId?: string;
}
export interface GrinSessionRecord {
  schema: 1;
  namespace: string;
  slateId: string;
  genesis: string;
  revision: number;
  flow: 'send' | 'invoice';
  role: 'initiator' | 'responder';
  phase: 'awaiting_response' | 'response_bound' | 'signed' | 'submission_intent' | 'submitted' | 'submission_unknown' | 'responder_prepared' | 'reply_committed' | 'cancelled' | 'legacy_preserved';
  exposed?: true;
  prepared?: GrinResponderPreparation;
  reply?: GrinSessionReply;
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
  const values: unknown[] = [original.slateJson, original.contextJson, original.armored, original.inputsJson, original.ownOutputJson];
  if (original.counterparty) values.push(original.counterparty);
  return grinSessionDigest(JSON.stringify(values));
}
export function grinSessionSignedDigest(signed: Omit<GrinSessionSigned, 'digest'>): string {
  return grinSessionDigest(JSON.stringify([signed.responseDigest, signed.txJson, signed.txBytesHex, signed.slateJson, signed.kernelExcessHex]));
}
export function grinSessionReplyDigest(reply: Omit<GrinSessionReply, 'digest'>): string {
  return grinSessionDigest(JSON.stringify([reply.slateJson, reply.armored, reply.contextJson, reply.ownOutputJson, reply.kernelExcessHex]));
}
export function grinSessionSummary(record: GrinSessionRecord): GrinSessionSummary {
  const slate = JSON.parse(record.original.slateJson) as { amt?: string | number; fee?: string | number };
  const amount = record.prepared?.amount ?? Number(slate.amt ?? 0), fee = record.prepared?.approvedFee ?? Number(slate.fee ?? 0);
  if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(fee) || fee < 0) throw new GrinSessionRefusal('schema');
  return { sessionRef: { namespace: record.namespace, slateId: record.slateId }, flow: record.flow,
    role: record.role, phase: record.phase, amount, fee, armored: record.reply?.armored ?? (record.exposed || record.phase === 'legacy_preserved' ? record.original.armored : ''),
    ...(record.signed ? { kernelExcessHex: record.signed.kernelExcessHex } : {}),
    ...(record.original.counterparty ? { counterparty: structuredClone(record.original.counterparty) } : {}),
    ...(record.prepared ? { quoteId: grinSessionDigest(JSON.stringify(record.prepared)) } : {}) };
}
export function validateGrinSessionRecord(value: unknown, namespace: string): GrinSessionRecord {
  exact(value, ['schema', 'namespace', 'slateId', 'genesis', 'revision', 'flow', 'role', 'phase', 'original', 'originalDigest'], ['response', 'signed', 'submission', 'exposed', 'prepared', 'reply']);
  validateGrinSessionRef({ namespace: value.namespace, slateId: value.slateId }, namespace);
  if (value.schema !== 1 || typeof value.genesis !== 'string' || !HASH.test(value.genesis)
    || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0
    || (value.role !== 'initiator' && value.role !== 'responder') || (value.flow !== 'send' && value.flow !== 'invoice') || !PHASES.has(String(value.phase)))
    throw new GrinSessionRefusal('schema');
  exact(value.original, ['slateJson', 'contextJson', 'armored', 'inputsJson', 'ownOutputJson'], ['counterparty']);
  if (value.original.counterparty !== undefined) {
    exact(value.original.counterparty, ['channel'], ['slatepackAddress', 'pubkeyHex', 'userId', 'senderPubkeyHex', 'relayId', 'localUserId', 'backendUrl', 'apiStyle']);
    if (!['manual', 'nostr', 'backend'].includes(String(value.original.counterparty.channel))) throw new GrinSessionRefusal('schema');
    for (const key of ['slatepackAddress', 'pubkeyHex', 'userId', 'senderPubkeyHex', 'relayId', 'localUserId']) if (value.original.counterparty[key] !== undefined) text(value.original.counterparty[key], 256);
    if (value.original.counterparty.backendUrl !== undefined) text(value.original.counterparty.backendUrl, 2048);
    if (value.original.counterparty.apiStyle !== undefined && !['flat', 'namespaced'].includes(String(value.original.counterparty.apiStyle)))
      throw new GrinSessionRefusal('schema');
  }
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
  if (Object.hasOwn(value, 'exposed') && value.exposed !== true) throw new GrinSessionRefusal('schema');
  if (value.role === 'initiator') {
    if (Object.hasOwn(value, 'prepared') || Object.hasOwn(value, 'reply')
      || ['responder_prepared', 'reply_committed'].includes(String(phase))) throw new GrinSessionRefusal('phase');
    const pending = phase === 'awaiting_response' || phase === 'cancelled' || phase === 'legacy_preserved';
    if ((!pending) !== hasResponse || (!pending && phase !== 'response_bound') !== hasSigned
      || ['submission_intent', 'submitted', 'submission_unknown'].includes(String(phase)) !== hasSubmission)
      throw new GrinSessionRefusal('phase');
  } else {
    if (!['responder_prepared', 'reply_committed', 'cancelled'].includes(String(phase)) || hasResponse || hasSigned || hasSubmission)
      throw new GrinSessionRefusal('phase');
    exact(value.prepared, ['inputSlateJson', 'inputsJson', 'outputPath', 'kernelNonceHex', 'kernelOffsetHex', 'bpRewindNonceHex', 'bpPrivateNonceHex', 'address', 'peerAddress', 'amount', 'approvedFee']);
    if (value.prepared.inputSlateJson !== original.slateJson || value.prepared.inputsJson !== original.inputsJson)
      throw new GrinSessionRefusal('schema');
    for (const key of ['kernelNonceHex', 'kernelOffsetHex', 'bpRewindNonceHex', 'bpPrivateNonceHex'])
      if (typeof value.prepared[key] !== 'string' || !HASH.test(value.prepared[key] as string)) throw new GrinSessionRefusal('schema');
    if (!Array.isArray(value.prepared.outputPath) || value.prepared.outputPath.length !== 4
      || value.prepared.outputPath.some(index => !Number.isSafeInteger(index) || index < 0 || index > 0xffffffff)
      || !Number.isSafeInteger(value.prepared.amount) || Number(value.prepared.amount) <= 0
      || !Number.isSafeInteger(value.prepared.approvedFee) || Number(value.prepared.approvedFee) < 0)
      throw new GrinSessionRefusal('schema');
    text(value.prepared.address, 256);
    if (value.prepared.peerAddress !== null) text(value.prepared.peerAddress, 256);
    if ((phase === 'reply_committed') !== Object.hasOwn(value, 'reply')) throw new GrinSessionRefusal('phase');
    if (phase === 'reply_committed') {
      exact(value.reply, ['slateJson', 'armored', 'contextJson', 'ownOutputJson', 'kernelExcessHex', 'digest']);
      for (const key of ['slateJson', 'contextJson', 'ownOutputJson']) jsonText(value.reply[key]);
      text(value.reply.armored);
      if (typeof value.reply.kernelExcessHex !== 'string' || !/^[0-9a-f]{66}$/.test(value.reply.kernelExcessHex)
        || value.reply.digest !== grinSessionReplyDigest(value.reply as unknown as GrinSessionReply)) throw new GrinSessionRefusal('schema');
      const reply = JSON.parse(String(value.reply.slateJson)) as Record<string, unknown>;
      if (!reply || reply.id !== value.slateId || reply.sta !== (value.flow === 'send' ? 'S2' : 'I2')) throw new GrinSessionRefusal('schema');
    }
  }
  if (phase === 'cancelled' && value.role === 'responder' && value.exposed) throw new GrinSessionRefusal('phase');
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
