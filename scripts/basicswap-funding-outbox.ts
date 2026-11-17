/** Optional Node adapter for the controlled send boundary. It never signs or sends.
 * A fresh in-memory owner may admit the fixed policy once per operation. Every
 * reopen is recovery-only, including records reported as submitted. Reports are
 * not confirmation or resolution. Capacity and input reservations are never freed.
 * Input inventory covers this outbox only, not other outboxes or ordinary sends.
 * Distinct reviewed policies may share the global cumulative campaign ledger;
 * they are not automatic recovery or retries of an earlier uncertain operation.
 *
 * The native operator owns the reviewed AppData path and expected policy digest.
 * This adapter requires an exclusive, owner-controlled POSIX directory. A stale
 * lease or partial write requires separate recovery. Copies, filesystem rollback,
 * hostile owners and a second independent campaign are not fenced here.
 *
 * HKDF-SHA256 derives a separate key from an in-process BTC private-key borrow.
 * AES-256-GCM authenticates the complete policy digest and format header. No key
 * is stored. Derived buffers are erased on close; JS strings/library temporaries
 * cannot be promised erased. Exact signed wire is retained only encrypted at rest.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { MainnetCampaignBudget, MainnetBudgetError, type CampaignScope, type FundingIntent } from '../packages/e2e/fixtures/basicswap-mainnet-budget.mjs';
import { controlledFeePlanDigest } from '../packages/extension/src/popup/send-broadcast-checkpoint';
import type { ControlledSendReview, DurableSendSink, PreparedSend, SendAdmissionContext, ControlledFeePlan } from '../packages/extension/src/popup/send-broadcast-checkpoint';

export interface FundingOperation {
  readonly review: ControlledSendReview;
  readonly asset: 'ltc' | 'wow';
  readonly sourceAddress: string;
  readonly destination: string;
  readonly amountAtomic: string;
  readonly maxSourceFeeAtomic: string;
}
export interface FundingOutboxPolicy {
  readonly schema: 1;
  readonly campaign: CampaignScope;
  readonly walletFingerprint: string;
  readonly backendUrl: string;
  readonly saltHex: string;
  readonly operations: readonly FundingOperation[];
}
export interface FundingOutboxOptions {
  readonly directory: string;
  readonly policy: FundingOutboxPolicy;
  /** Must come from a separately reviewed full operator manifest. */
  readonly expectedPolicySha256: string;
  readonly budget: MainnetCampaignBudget;
  /** Exactly one synchronous borrow. The original buffer remains caller-owned. */
  readonly borrowKey: (use: (btcPrivateKey: Uint8Array) => void) => void;
  readonly assertCurrent: () => void;
  readonly signal?: AbortSignal;
}
export class FundingOutboxError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'FundingOutboxError'; }
}
const C = fs.constants;
const DOMAIN = 'smirk-basicswap-funding-outbox-v1';
const MAGIC = Buffer.from('SMIRK-FUNDING-OUTBOX\x01');
const CHECKPOINT = 'checkpoint.aesgcm';
const LEASE = 'writer.lock';
const MAX_WIRE = 2 * 1024 * 1024;
const MAX_STATE = 66 * 1024 * 1024;
const MAX_FILE = MAX_STATE + 4096;
const HEX = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const ATOMS = /^(0|[1-9][0-9]{0,19})$/;
const U64 = (1n << 64n) - 1n;
const TOKEN = Symbol('FundingOutbox');
const refuse = (code: string): never => { throw new FundingOutboxError(code); };
function need(value: unknown, code: string): asserts value { if (!value) refuse(code); }
function exact(value: any, keys: string[]): void {
  need(value && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value)), 'invalid_record');
  need(Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k))
    && Object.values(Object.getOwnPropertyDescriptors(value)).every(v => Object.hasOwn(v, 'value')), 'unexpected_record_fields');
}
function canonical(value: any): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
function hash(bytes: string | Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }
function equal(left: unknown, right: unknown): boolean { return canonical(left) === canonical(right); }
function atoms(value: unknown, positive = false): bigint {
  need(typeof value === 'string' && ATOMS.test(value), 'invalid_atomic_amount');
  const n = BigInt(value); need(n <= U64 && (!positive || n > 0n), 'atomic_amount_out_of_range'); return n;
}
function ascii(value: unknown, maximum: number): asserts value is string {
  need(typeof value === 'string' && value.length > 0 && value.length <= maximum && /^[\x21-\x7e]+$/.test(value), 'invalid_public_text');
}
function id(value: unknown): asserts value is string { need(typeof value === 'string' && ID.test(value), 'invalid_public_id'); }
function hex(value: unknown): asserts value is string { need(typeof value === 'string' && HEX.test(value), 'invalid_digest'); }
function reviewed(value: any): ControlledSendReview {
  exact(value, ['caseId', 'reviewId', 'operationId', 'walletFingerprint', 'backendUrl', 'validUntil']);
  id(value.caseId); hex(value.reviewId); id(value.operationId); hex(value.walletFingerprint); ascii(value.backendUrl, 2048);
  need(Number.isSafeInteger(value.validUntil) && value.validUntil > 0, 'invalid_review_expiry');
  // Keep the producer's documented admission digest property order.
  return { caseId: value.caseId, reviewId: value.reviewId, operationId: value.operationId,
    walletFingerprint: value.walletFingerprint, backendUrl: value.backendUrl, validUntil: value.validUntil };
}
function policyCopy(value: FundingOutboxPolicy): FundingOutboxPolicy {
  exact(value, ['schema', 'campaign', 'walletFingerprint', 'backendUrl', 'saltHex', 'operations']);
  need(value.schema === 1, 'unsupported_policy_schema');
  exact(value.campaign, ['campaignId', 'reviewDigest', 'network', 'caps']); exact(value.campaign.caps, ['LTC', 'WOW']);
  id(value.campaign.campaignId); hex(value.campaign.reviewDigest); need(value.campaign.network === 'mainnet', 'mainnet_required');
  const caps = { LTC: atoms(value.campaign.caps.LTC, true), WOW: atoms(value.campaign.caps.WOW, true) };
  hex(value.walletFingerprint); hex(value.saltHex); need(value.saltHex !== '0'.repeat(64), 'explicit_public_salt_required');
  ascii(value.backendUrl, 2048);
  let url: URL; try { url = new URL(value.backendUrl); } catch { return refuse('invalid_backend_url'); }
  need(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
    && url.href.replace(/\/$/, '') === value.backendUrl, 'canonical_https_backend_required');
  need(Array.isArray(value.operations) && value.operations.length > 0 && value.operations.length <= 16, 'operation_count_out_of_range');
  const ids = new Set<string>(), totals = { LTC: 0n, WOW: 0n };
  const operations = value.operations.map(o => {
    exact(o, ['review', 'asset', 'sourceAddress', 'destination', 'amountAtomic', 'maxSourceFeeAtomic']);
    const review = reviewed(o.review); need(!ids.has(review.operationId), 'duplicate_operation_id'); ids.add(review.operationId);
    need(review.walletFingerprint === value.walletFingerprint && review.backendUrl === value.backendUrl, 'policy_wallet_backend_mismatch');
    need(o.asset === 'ltc' || o.asset === 'wow', 'unsupported_asset');
    ascii(o.sourceAddress, 160); ascii(o.destination, 160);
    need(/^[A-Za-z0-9]+$/.test(o.sourceAddress) && /^[A-Za-z0-9]+$/.test(o.destination), 'invalid_address_shape');
    const amount = atoms(o.amountAtomic, true), fee = atoms(o.maxSourceFeeAtomic);
    need(amount + fee <= U64, 'atomic_sum_out_of_range'); const asset = o.asset === 'ltc' ? 'LTC' : 'WOW';
    totals[asset] += amount + fee; need(totals[asset] <= caps[asset], 'policy_exceeds_campaign_cap');
    return { review, asset: o.asset, sourceAddress: o.sourceAddress, destination: o.destination,
      amountAtomic: o.amountAtomic, maxSourceFeeAtomic: o.maxSourceFeeAtomic };
  });
  return { schema: 1, campaign: { campaignId: value.campaign.campaignId, reviewDigest: value.campaign.reviewDigest,
    network: 'mainnet', caps: { LTC: value.campaign.caps.LTC, WOW: value.campaign.caps.WOW } },
    walletFingerprint: value.walletFingerprint, backendUrl: value.backendUrl, saltHex: value.saltHex, operations };
}
/** A public binding only, not proof that the policy was reviewed or affordable. */
export function fundingPolicySha256(policy: FundingOutboxPolicy): string {
  return hash(`${DOMAIN}\0policy\0${canonical(policyCopy(policy))}`);
}
function contextFor(o: FundingOperation): SendAdmissionContext {
  const publicContext = { review: reviewed(o.review), asset: o.asset, network: 'mainnet' as const,
    walletFingerprint: o.review.walletFingerprint, sourceAddress: o.sourceAddress, backendUrl: o.review.backendUrl,
    destination: o.destination, requestedAmountAtomic: o.amountAtomic, sweep: false };
  return { ...publicContext, contextSha256: hash(`smirk-controlled-admission-v1\0${JSON.stringify(publicContext)}`) };
}
function intentFor(o: FundingOperation): FundingIntent {
  return { intentId: o.review.operationId, caseId: o.review.caseId, asset: o.asset === 'ltc' ? 'LTC' : 'WOW',
    amount: o.amountAtomic, maxSourceFee: o.maxSourceFeeAtomic, sourceWalletScope: o.review.walletFingerprint,
    backend: hash(o.review.backendUrl), targetIdentity: o.destination };
}
type Entry = { operationId: string; admissionId: string; context: SendAdmissionContext; prepared: PreparedSend | null; outcome: 'submitted' | 'unknown' | null };
type State = { schema: 1; policy: FundingOutboxPolicy; entries: Entry[] };
function preparedCopy(value: PreparedSend, entry: Entry, op: FundingOperation): PreparedSend {
  exact(value, ['schema', 'submissionMayOccur', 'admissionId', 'admissionContextSha256', 'review', 'asset', 'network',
    'walletFingerprint', 'sourceAddress', 'destination', 'amountAtomic', 'feeAtomic', 'inputIds', 'signedWire', 'txid', 'wireSha256']);
  need(value.schema === 'smirk-controlled-send-v1' && value.submissionMayOccur === true
    && value.admissionId === entry.admissionId && value.admissionContextSha256 === entry.context.contextSha256
    && equal(reviewed(value.review), op.review) && value.asset === op.asset && value.network === 'mainnet'
    && value.walletFingerprint === op.review.walletFingerprint && value.sourceAddress === op.sourceAddress
    && value.destination === op.destination && value.amountAtomic === op.amountAtomic, 'prepared_binding_mismatch');
  need(atoms(value.feeAtomic) <= atoms(op.maxSourceFeeAtomic), 'source_fee_exceeds_allocation');
  need(Array.isArray(value.inputIds) && value.inputIds.length > 0 && value.inputIds.length <= 128, 'input_count_out_of_range');
  const inputs = new Set<string>();
  for (const input of value.inputIds) {
    need(typeof input === 'string' && !inputs.has(input), 'duplicate_or_invalid_input');
    if (op.asset === 'wow') hex(input);
    else {
      need(/^[0-9a-f]{64}:(0|[1-9][0-9]{0,9})$/.test(input), 'invalid_outpoint');
      need(BigInt(input.slice(65)) <= 0xffffffffn, 'outpoint_index_out_of_range');
    }
    inputs.add(input);
  }
  need(typeof value.signedWire === 'string' && value.signedWire.length > 0 && value.signedWire.length <= MAX_WIRE * 2
    && value.signedWire.length % 2 === 0 && /^[0-9a-f]+$/.test(value.signedWire), 'invalid_signed_wire');
  hex(value.txid); hex(value.wireSha256);
  const wire = Buffer.from(value.signedWire, 'hex');
  try { need(hash(wire) === value.wireSha256, 'signed_wire_digest_mismatch'); } finally { wire.fill(0); }
  return { ...value, review: reviewed(value.review), inputIds: [...value.inputIds] };
}
function sameNode(a: fs.Stats, b: fs.Stats): boolean { return a.dev === b.dev && a.ino === b.ino; }
function safeFile(st: fs.Stats): void {
  need(st.isFile() && st.uid === process.getuid!() && st.nlink === 1 && (st.mode & 0o7777) === 0o600, 'unsafe_outbox_file');
}
function safeDirectory(st: fs.Stats): void {
  need(st.isDirectory() && st.uid === process.getuid!() && (st.mode & 0o7777) === 0o700, 'unsafe_outbox_directory');
}
function safePath(directory: string): void {
  need(process.platform !== 'win32' && typeof process.getuid === 'function', 'posix_filesystem_required');
  need(typeof directory === 'string' && path.isAbsolute(directory) && path.resolve(directory) === directory
    && !/[\x00-\x1f\x7f]/.test(directory) && Buffer.byteLength(directory) <= 4096 && directory !== '/', 'canonical_absolute_directory_required');
  let current = path.parse(directory).root;
  for (const part of directory.slice(current.length).split('/').slice(0, -1)) {
    current = path.join(current, part); const st = fs.lstatSync(current);
    need(st.isDirectory() && !st.isSymbolicLink() && [0, process.getuid!()].includes(st.uid), 'unsafe_directory_ancestor');
    need((st.mode & 0o022) === 0 || st.uid === 0 && (st.mode & 0o1000) !== 0, 'writable_directory_ancestor');
  }
}
function safeError(error: unknown): FundingOutboxError {
  if (error instanceof FundingOutboxError) return error;
  if (error instanceof MainnetBudgetError) return new FundingOutboxError(`budget_${error.code}`);
  const code = (error as { code?: unknown } | null)?.code;
  const allowed = ['ENOENT', 'EACCES', 'EPERM', 'ENOSPC', 'EIO', 'EEXIST', 'ELOOP', 'ENOTDIR', 'EROFS', 'EMFILE', 'ENFILE'];
  return new FundingOutboxError(typeof code === 'string' && allowed.includes(code) ? `storage_${code.toLowerCase()}` : 'outbox_operation_failed');
}

export class FundingOutbox implements DurableSendSink {
  #feePlans = new Map<string, ControlledFeePlan>();
  #options!: FundingOutboxOptions; #policy!: FundingOutboxPolicy; #policyHash!: string; #state!: State;
  #key: Buffer | undefined; #directoryFd: number | undefined; #directoryStat?: fs.Stats; #leaseFd: number | undefined; #leaseStat?: fs.Stats;
  #bytes?: Buffer; #checkpointStat?: fs.Stats; #closed = false; #poisoned = false; #authoring = false; #revoked = false;
  #counter = 0; #wall = Date.now(); #originWall = this.#wall; #originMono = performance.now();
  #abort = (): void => { this.#revoked = true; };
  private constructor(token: symbol) { need(token === TOKEN, 'explicit_factory_required'); }
  static create(options: FundingOutboxOptions): FundingOutbox { return this.#acquire(options, true); }
  /** Recovery inspection and retained outcome reports only. Never fresh admission. */
  static open(options: FundingOutboxOptions): FundingOutbox { return this.#acquire(options, false); }
  static #acquire(options: FundingOutboxOptions, create: boolean): FundingOutbox {
    const out = new FundingOutbox(TOKEN);
    try {
      out.#policy = policyCopy(options.policy); out.#policyHash = fundingPolicySha256(out.#policy);
      hex(options.expectedPolicySha256); need(out.#policyHash === options.expectedPolicySha256, 'reviewed_policy_digest_mismatch');
      need(options.budget instanceof MainnetCampaignBudget, 'actual_campaign_budget_required');
      out.#options = { ...options, policy: out.#policy }; safePath(options.directory);
      const snapshot = out.#budgetSnapshot();
      // A reservation without this retained outbox is never a fresh operation.
      if (create) need(!snapshot.reservations.some(r => out.#policy.operations.some(o => o.review.operationId === r.intent.intentId)),
        'existing_policy_reservation_requires_reconciliation');
      need(!options.signal?.aborted, 'wallet_session_revoked'); options.assertCurrent();
      let borrows = 0, borrowing = true;
      let returned: unknown;
      try { returned = options.borrowKey(input => {
        need(borrowing && ++borrows === 1 && input instanceof Uint8Array && input.length === 32, 'single_exact_key_borrow_required');
        const copy = Buffer.from(input);
        try { out.#key = Buffer.from(hkdfSync('sha256', copy, Buffer.from(out.#policy.saltHex, 'hex'),
          Buffer.concat([Buffer.from(`${DOMAIN}\0key\0`), Buffer.from(out.#policyHash, 'hex')]), 32)); }
        finally { copy.fill(0); }
      }); } finally { borrowing = false; }
      need(returned === undefined && borrows === 1 && out.#key, 'synchronous_key_borrow_required');
      options.assertCurrent(); need(!options.signal?.aborted, 'wallet_session_revoked');
      if (create) {
        fs.mkdirSync(options.directory, { mode: 0o700 });
        const parent = fs.openSync(path.dirname(options.directory), C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
        try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
      }
      out.#directoryStat = fs.lstatSync(options.directory); safeDirectory(out.#directoryStat);
      out.#directoryFd = fs.openSync(options.directory, C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
      need(sameNode(out.#directoryStat, fs.fstatSync(out.#directoryFd)), 'outbox_directory_changed');
      out.#checkDirectory();
      out.#leaseFd = fs.openSync(out.#name(LEASE), C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW, 0o600);
      out.#leaseStat = fs.fstatSync(out.#leaseFd); safeFile(out.#leaseStat);
      fs.writeFileSync(out.#leaseFd, canonical({ schema: 1, pid: process.pid, policySha256: out.#policyHash }));
      fs.fsyncSync(out.#leaseFd); fs.fsyncSync(out.#directoryFd);
      if (create) { out.#state = { schema: 1, policy: out.#policy, entries: [] }; out.#persist(true); out.#authoring = true; }
      else {
        out.#checkSurface(); const current = out.#read(); out.#state = out.#decode(current.bytes);
        out.#bytes = current.bytes; out.#checkpointStat = current.stat; out.#checkBudgetEntries();
      }
      options.signal?.addEventListener('abort', out.#abort, { once: true });
      return out;
    } catch (error) { out.#poisoned = out.#leaseFd !== undefined; try { out.#dispose(); } catch { /* Preserve the originating safe cause. */ } throw safeError(error); }
  }
  #name(name: string): string { return path.join(this.#options.directory, name); }
  #budgetSnapshot() {
    const snapshot = this.#options.budget.snapshot();
    need(equal(snapshot.campaign, this.#policy.campaign), 'campaign_scope_mismatch'); return snapshot;
  }
  #checkBudgetEntries(): void {
    const snapshot = this.#budgetSnapshot();
    const own = snapshot.reservations.filter(r => this.#policy.operations.some(o => o.review.operationId === r.intent.intentId));
    need(own.length === this.#state.entries.length, 'orphan_budget_reservation');
    for (const entry of this.#state.entries) {
      const op = this.#operation(entry.operationId), reservation = own.find(r => r.intent.intentId === entry.operationId);
      need(reservation && equal(reservation.intent, intentFor(op)), 'budget_intent_mismatch');
      need(reservation.reportedTransactionId === null || reservation.reportedTransactionId === entry.prepared?.txid, 'budget_transaction_conflict');
    }
  }
  #operation(operationId: string): FundingOperation {
    const op = this.#policy.operations.find(o => o.review.operationId === operationId); need(op, 'unreviewed_operation'); return op;
  }
  #checkDirectory(): void {
    safePath(this.#options.directory); const st = fs.lstatSync(this.#options.directory); safeDirectory(st);
    need(this.#directoryFd !== undefined && this.#directoryStat && sameNode(st, this.#directoryStat)
      && sameNode(st, fs.fstatSync(this.#directoryFd)), 'outbox_directory_changed');
  }
  #checkLease(): void {
    const st = fs.lstatSync(this.#name(LEASE)); safeFile(st);
    need(this.#leaseFd !== undefined && this.#leaseStat && sameNode(st, this.#leaseStat)
      && sameNode(st, fs.fstatSync(this.#leaseFd)), 'outbox_lease_changed');
  }
  #checkSurface(): void {
    this.#checkDirectory(); this.#checkLease();
    need(fs.readdirSync(this.#options.directory).every(n => n === CHECKPOINT || n === LEASE), 'outbox_recovery_required');
  }
  #read(): { bytes: Buffer; stat: fs.Stats } {
    this.#checkDirectory(); this.#checkLease(); const file = this.#name(CHECKPOINT), before = fs.lstatSync(file); safeFile(before);
    need(before.size <= MAX_FILE, 'outbox_too_large'); const fd = fs.openSync(file, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
    try {
      const st = fs.fstatSync(fd); safeFile(st); need(sameNode(st, before) && st.size <= MAX_FILE, 'checkpoint_changed');
      const buffer = Buffer.alloc(st.size + 1); let size = 0;
      while (size < buffer.length) { const n = fs.readSync(fd, buffer, size, buffer.length - size, null); if (!n) break; size += n; }
      const after = fs.fstatSync(fd);
      need(size === st.size && st.size === after.size && st.mtimeMs === after.mtimeMs && st.ctimeMs === after.ctimeMs
        && sameNode(after, fs.lstatSync(file)), 'checkpoint_changed'); return { bytes: buffer.subarray(0, size), stat: after };
    } finally { fs.closeSync(fd); }
  }
  #verifyCurrent(): void {
    const current = this.#read(); need(this.#checkpointStat && this.#bytes && sameNode(current.stat, this.#checkpointStat)
      && current.bytes.equals(this.#bytes), 'checkpoint_changed_outside_lease');
  }
  #seal(): Buffer {
    const plaintext = Buffer.from(canonical(this.#state)); need(plaintext.length <= MAX_STATE, 'outbox_too_large');
    const nonce = randomBytes(12), raw = Buffer.from(canonical({ schema: 1, algorithm: 'AES-256-GCM', policySha256: this.#policyHash,
      saltHex: this.#policy.saltHex, payloadBytes: plaintext.length }));
    const size = Buffer.alloc(4); size.writeUInt32BE(raw.length); const aad = Buffer.concat([MAGIC, size, raw]);
    try {
      const cipher = createCipheriv('aes-256-gcm', this.#key!, nonce); cipher.setAAD(aad);
      return Buffer.concat([aad, nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    } finally { plaintext.fill(0); }
  }
  #decode(bytes: Buffer): State {
    need(bytes.length >= MAGIC.length + 4 + 12 + 16 && bytes.subarray(0, MAGIC.length).equals(MAGIC), 'invalid_outbox_envelope');
    const size = bytes.readUInt32BE(MAGIC.length), start = MAGIC.length + 4, end = start + size;
    need(size > 0 && size <= 2048 && end + 28 <= bytes.length, 'invalid_envelope_length');
    let header: any; try { header = JSON.parse(bytes.subarray(start, end).toString('utf8')); } catch { return refuse('invalid_envelope_header'); }
    exact(header, ['schema', 'algorithm', 'policySha256', 'saltHex', 'payloadBytes']);
    need(Buffer.from(canonical(header)).equals(bytes.subarray(start, end)) && header.schema === 1 && header.algorithm === 'AES-256-GCM'
      && header.policySha256 === this.#policyHash && header.saltHex === this.#policy.saltHex, 'envelope_scope_mismatch');
    need(Number.isSafeInteger(header.payloadBytes) && header.payloadBytes >= 0 && header.payloadBytes <= MAX_STATE
      && bytes.length === end + 28 + header.payloadBytes, 'invalid_payload_length');
    let plaintext: Buffer;
    try {
      const cipher = createDecipheriv('aes-256-gcm', this.#key!, bytes.subarray(end, end + 12)); cipher.setAAD(bytes.subarray(0, end));
      cipher.setAuthTag(bytes.subarray(-16)); plaintext = Buffer.concat([cipher.update(bytes.subarray(end + 12, -16)), cipher.final()]);
    } catch { return refuse('outbox_authentication_failed'); }
    try {
      let state: State; try { state = JSON.parse(plaintext.toString('utf8')); } catch { return refuse('invalid_encrypted_state'); }
      exact(state, ['schema', 'policy', 'entries']); need(state.schema === 1 && equal(policyCopy(state.policy), this.#policy), 'encrypted_policy_mismatch');
      need(Array.isArray(state.entries) && state.entries.length <= this.#policy.operations.length, 'invalid_entry_count');
      const ids = new Set(), admissions = new Set(), inputs = new Set();
      for (const e of state.entries) {
        exact(e, ['operationId', 'admissionId', 'context', 'prepared', 'outcome']); id(e.operationId); hex(e.admissionId);
        need(!ids.has(e.operationId) && !admissions.has(e.admissionId), 'duplicate_retained_identity'); ids.add(e.operationId); admissions.add(e.admissionId);
        const op = this.#operation(e.operationId); need(equal(e.context, contextFor(op)), 'retained_context_mismatch');
        need(e.outcome === null || e.outcome === 'submitted' || e.outcome === 'unknown', 'invalid_retained_outcome');
        if (e.prepared !== null) {
          preparedCopy(e.prepared, e, op);
          for (const input of e.prepared.inputIds) { const key = `${op.asset}:${input}`; need(!inputs.has(key), 'retained_input_conflict'); inputs.add(key); }
        } else need(e.outcome === null, 'outcome_without_preparation');
      }
      need(Buffer.from(canonical(state)).equals(plaintext), 'noncanonical_encrypted_state'); return state;
    } finally { plaintext.fill(0); }
  }
  #persist(initial = false): void {
    const bytes = this.#seal(); this.#checkDirectory(); this.#checkLease(); if (!initial) this.#verifyCurrent();
    const temporary = this.#name(`pending-${process.pid}-${++this.#counter}`); let fd: number | undefined;
    try {
      fd = fs.openSync(temporary, C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW, 0o600); safeFile(fs.fstatSync(fd));
      fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); const written = fs.fstatSync(fd); fs.closeSync(fd); fd = undefined;
      this.#checkDirectory(); this.#checkLease(); const candidate = fs.lstatSync(temporary); safeFile(candidate);
      need(sameNode(written, candidate), 'temporary_checkpoint_changed');
      if (initial) { fs.linkSync(temporary, this.#name(CHECKPOINT)); fs.unlinkSync(temporary); }
      else { this.#verifyCurrent(); fs.renameSync(temporary, this.#name(CHECKPOINT)); }
      fs.fsyncSync(this.#directoryFd!); const current = this.#read(); need(current.bytes.equals(bytes), 'checkpoint_write_mismatch');
      this.#bytes = current.bytes; this.#checkpointStat = current.stat;
    } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* Retained candidate and lease require recovery. */ } }
  }
  #alive(): void { need(!this.#closed && !this.#poisoned, 'outbox_closed_or_uncertain'); }
  #author(op: FundingOperation): void {
    this.#alive(); need(this.#authoring && !this.#revoked && !this.#options.signal?.aborted, 'outbox_recovery_only_or_revoked');
    this.#options.assertCurrent(); need(!this.#revoked && !this.#options.signal?.aborted, 'wallet_session_revoked'); const wall = Date.now(); need(wall >= this.#wall, 'clock_regression'); this.#wall = wall;
    need(Math.max(wall, this.#originWall + performance.now() - this.#originMono) < op.review.validUntil, 'review_expired');
  }
  #run<T>(operation: () => T): T {
    this.#alive();
    const started = performance.now();
    try {
      this.#checkSurface(); this.#verifyCurrent(); this.#checkBudgetEntries(); const result = operation();
      // Synchronous filesystem calls cannot be interrupted, but late completion
      // never produces a fresh grant beyond the caller's ten-second sink bound.
      need(performance.now() - started < 10000, 'outbox_deadline'); return result;
    }
    catch (error) { this.#poisoned = true; try { this.#dispose(); } catch { /* Preserve the originating safe cause. */ } throw safeError(error); }
  }
  async admit(context: SendAdmissionContext) {
    return this.#run(() => {
      const op = this.#operation(context?.review?.operationId); this.#author(op);
      need(equal(context, contextFor(op)), 'admission_context_mismatch');
      need(!this.#state.entries.some(e => e.operationId === op.review.operationId), 'operation_already_admitted');
      need(this.#state.entries.every(e => e.outcome === 'submitted'), 'unresolved_operation_requires_reconciliation');
      const reservation = this.#options.budget.reserve(intentFor(op));
      need(reservation.status === 'reserved' && equal(reservation.reservation.intent, intentFor(op)), 'fresh_budget_reservation_required');
      const entry: Entry = { operationId: op.review.operationId, admissionId: randomBytes(32).toString('hex'), context: contextFor(op), prepared: null, outcome: null };
      this.#state.entries.push(entry); this.#persist(); this.#author(op);
      return { status: 'fresh' as const, admissionId: entry.admissionId, operationId: entry.operationId, contextSha256: entry.context.contextSha256 };
    });
  }
  async authorizeFeePlan(context: SendAdmissionContext, plan: ControlledFeePlan) {
    return this.#run(() => {
      const op=this.#operation(context?.review?.operationId);this.#author(op);
      const entry=this.#state.entries.find(e=>e.operationId===op.review.operationId);
      need(entry&&!entry.prepared&&equal(context,entry.context)&&equal(context,contextFor(op)),'fresh_admission_required');
      exact(plan,['asset','sourceAddress','destination','amountAtomic','maxFeeAtomic','inputIds','sweep']);
      need(plan.asset===op.asset&&plan.sourceAddress===op.sourceAddress&&plan.destination===op.destination&&plan.amountAtomic===op.amountAtomic
        &&plan.sweep===false&&atoms(plan.maxFeeAtomic)<=atoms(op.maxSourceFeeAtomic),'fee_plan_allocation');
      need(Array.isArray(plan.inputIds)&&plan.inputIds.length>0&&plan.inputIds.length<=128&&new Set(plan.inputIds).size===plan.inputIds.length,'input_count_out_of_range');
      const inventory=new Set(this.#state.entries.flatMap(e=>e.prepared?.asset===op.asset?e.prepared.inputIds:[]));
      for(const input of plan.inputIds){need(typeof input==='string'&&!inventory.has(input),'retained_input_conflict');if(op.asset==='wow')hex(input);else need(/^[0-9a-f]{64}:(0|[1-9][0-9]{0,9})$/.test(input)&&BigInt(input.slice(65))<=0xffffffffn,'invalid_outpoint');}
      need(!this.#feePlans.has(entry.operationId),'fee_plan_already_authorized');
      const captured=Object.freeze({...plan,inputIds:Object.freeze([...plan.inputIds])});this.#feePlans.set(entry.operationId,captured);this.#author(op);
      return {status:'authorized' as const,admissionId:entry.admissionId,operationId:entry.operationId,planSha256:controlledFeePlanDigest(captured)};
    });
  }
  async prepare(statement: PreparedSend) {
    return this.#run(() => {
      const op = this.#operation(statement?.review?.operationId); this.#author(op);
      const entry = this.#state.entries.find(e => e.operationId === op.review.operationId); need(entry && entry.prepared === null, 'fresh_admission_required');
      const approved=this.#feePlans.get(entry.operationId);
      need(approved&&statement.amountAtomic===approved.amountAtomic&&atoms(statement.feeAtomic)<=atoms(approved.maxFeeAtomic)
        &&equal(statement.inputIds,approved.inputIds),'fee_plan_changed');
      const prepared = preparedCopy(statement, entry, op), inventory = new Set(this.#state.entries.flatMap(e => e.prepared?.asset === op.asset ? e.prepared.inputIds : []));
      need(prepared.inputIds.every(input => !inventory.has(input)), 'retained_input_conflict');
      entry.prepared = prepared; this.#persist(); this.#author(op);
      return { status: 'fresh' as const, admissionId: entry.admissionId, txid: prepared.txid, wireSha256: prepared.wireSha256 };
    });
  }
  /** Immutable external caller report. May be retained after the admission expires. */
  async recordOutcome(statement: PreparedSend, outcome: 'submitted' | 'unknown') {
    return this.#run(() => {
      need(outcome === 'submitted' || outcome === 'unknown', 'invalid_outcome');
      const entry = this.#state.entries.find(e => e.operationId === statement?.review?.operationId);
      need(entry?.prepared && equal(entry.prepared, statement), 'retained_preparation_mismatch');
      need(entry.outcome === null || entry.outcome === outcome, 'immutable_outcome_conflict');
      if (entry.outcome === null) { entry.outcome = outcome; this.#persist(); }
      return { status: 'durable' as const, admissionId: entry.admissionId, txid: entry.prepared.txid, wireSha256: entry.prepared.wireSha256 };
    });
  }
  /** Inert public summaries; deliberately no signed-wire or key export. */
  inspect() {
    return this.#run(() => ({ policySha256: this.#policyHash, control: this.#authoring && !this.#revoked ? 'authoring' as const : 'recovery_only' as const,
      settlementVerified: false as const, operations: this.#state.entries.map(e => ({ operationId: e.operationId, admissionId: e.admissionId,
        contextSha256: e.context.contextSha256, txid: e.prepared?.txid ?? null, wireSha256: e.prepared?.wireSha256 ?? null,
        phase: e.prepared === null ? 'admitted' as const : 'prepared' as const, reportedOutcome: e.outcome })) }));
  }
  #dispose(): void {
    this.#closed = true; this.#options?.signal?.removeEventListener('abort', this.#abort);
    this.#key?.fill(0); this.#key = undefined;
    let failure: unknown;
    if (this.#leaseFd !== undefined) {
      try {
        // Never remove a stale/replaced lease, nor uncertainty evidence.
        if (!this.#poisoned) { this.#checkDirectory(); this.#checkLease(); fs.unlinkSync(this.#name(LEASE)); fs.fsyncSync(this.#directoryFd!); }
      } catch (error) { failure = error; }
      try { fs.closeSync(this.#leaseFd); } catch (error) { failure ??= error; } this.#leaseFd = undefined;
    }
    if (this.#directoryFd !== undefined) { try { fs.closeSync(this.#directoryFd); } catch (error) { failure ??= error; } this.#directoryFd = undefined; }
    if (failure) throw failure;
  }
  close(): void {
    if (this.#closed) return;
    try { this.#dispose(); } catch (error) { this.#poisoned = true; throw safeError(error); }
  }
}
