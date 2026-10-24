import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { MAX_PROTOCOL_BYTES, ProtocolStoreError, copyBytes, sameBytes,
  type StoreCause, type StoreFailure } from './protocol-indexeddb';
import { Transaction } from '@scure/btc-signer';
import { assertLtcSpendLease, consumeProtocolUnsignedCompletion, validateLtcSpendPlan, type LtcSpendLease, type LtcSpendPlan, type LtcPlanInput, type ProtocolReservationAssociation, type ProtocolUnsignedRef } from '../../payments/utxo-spend-ledger';
import { WalletKeystore, type UnlockedWallet } from '../../keystore';
import { NativeRecoveryCatalog, type NativeRecoveryPage, type NativeRecoveryPageCursor } from './protocol-recovery-catalog';
import { nativeRecoveryLocatorId, validateRecoveryDescriptor, validatePreparedAcknowledgement, type NativePreparedAcknowledgement, type NativeRecoveryLocator } from './protocol-recovery';
import { ProtocolStorageSupervisor, type ProtocolAdmission, type ProtocolGrant } from './protocol-storage-supervisor';

/** The shell can enroll or observe. Only the fixed native handoffs can mutate locator facts. */
export interface NativeRecoveryCatalogAccess {
  enroll():Promise<void>;
  read(id:string):Promise<NativeRecoveryLocator>;
  list(cursor?:NativeRecoveryPageCursor|null,limit?:number):Promise<NativeRecoveryPage>;
  close():Promise<void>;
}
const recoveryCatalogs = new WeakMap<NativeRecoveryCatalogAccess, {wallet:UnlockedWallet;store:NativeRecoveryCatalog}>();
export async function captureNativeRecoveryCatalog(wallet:UnlockedWallet):Promise<NativeRecoveryCatalogAccess> {
  const codec=await WalletKeystore.nativeRecoveryCatalogCodecFor(wallet);
  const store=new NativeRecoveryCatalog(wallet,codec);
  const access=Object.freeze({enroll:()=>store.enroll(),read:(id:string)=>store.read(id),
    list:(cursor:NativeRecoveryPageCursor|null=null,limit=32)=>store.list(cursor,limit),close:()=>store.close()});
  recoveryCatalogs.set(access,{wallet,store});return access;
}
function recoveryStore(access:NativeRecoveryCatalogAccess,wallet:UnlockedWallet):NativeRecoveryCatalog {
  const value=recoveryCatalogs.get(access);if(!value||value.wallet!==wallet)throw refused();return value.store;
}

const MAX_U64 = (1n << 64n) - 1n;
const causes = new Set<StoreCause>(['arguments', 'busy', 'revoked', 'clock', 'session', 'unsupported',
  'deadline', 'database', 'schema', 'durability', 'fence', 'orphan', 'revision', 'quota', 'aborted',
  'message', 'operation', 'worker']);
const kinds = new Set<StoreFailure>(['Conflict', 'LeaseLost', 'ConfirmedNotWritten', 'OutcomeUnknown']);

/** Only the original object is meaningful; its properties carry no capability. */
export interface ProtocolBridgeHost { readonly type: 'protocol-bridge-host' }
interface State {
  readonly supervisor: ProtocolStorageSupervisor;
  readonly admission: ProtocolAdmission;
  stopped: boolean;
  leader?: { parent: State; approval: Uint8Array; plan: Uint8Array; trade?: CreatedLeaderTerms };
  committedDigest?: Uint8Array;
  readbackDigest?: Uint8Array;
  createdCompleted?: boolean;
  createdAssociation?: ProtocolReservationAssociation;
  createdValidUntil?: number;
  initialCompletion?: boolean;
  reservation?: Readonly<{ operationId:string; planDigest:string; authorityHistory:string }>;
  recoveryDescriptor?: string;
  recoveryReady?: NativePreparedAcknowledgement;
  readonly epoch: Uint8Array;
  readonly namespace: Uint8Array;
  readonly session: Uint8Array;
  readonly generation: bigint;
  readonly deadline: bigint;
  now: number;
  claimed: boolean;
  lastOperation: bigint;
  grant?: ProtocolGrant;
  fence: Uint8Array | null;
  retirement?: Promise<void>;
}
/** Only the fixed original controller supplies these immutable selection facts. */
export interface CreatedLeaderTerms {
  readonly wallet: UnlockedWallet;
  readonly lease: LtcSpendLease;
  readonly inputs: readonly LtcPlanInput[];
  readonly amountAtoms: string;
  readonly change: Readonly<{ script: string; valueAtoms: string }> | null;
  readonly maxFeeAtoms: string;
  readonly feeRate: number;
  assertOwner(): void;
  assertAction(): number;
  assertInitialAction?(): number;
  readonly recoveryCatalog?: NativeRecoveryCatalogAccess;
  assertRecoveryAction?(binding:string): number;
}
export interface CreatedLeaderBinding { readonly type: 'committed-created-leader' }
interface CreatedBindingState {
  lease: LtcSpendLease;
  plan: LtcSpendPlan;
  association: ProtocolReservationAssociation;
  assertOwner(): void;
  assertAction(): void;
}
const createdBindings = new WeakMap<CreatedLeaderBinding, CreatedBindingState>();
/** Relative core consumer only, not a package export or a mint. */
export function consumeCreatedLeaderBinding(binding: CreatedLeaderBinding, lease: LtcSpendLease): CreatedBindingState {
  const state = createdBindings.get(binding);
  if (!state || state.lease !== lease) throw refused();
  state.assertOwner(); state.assertAction(); lease.assertCurrent();
  createdBindings.delete(binding);
  return state;
}
const hosts = new WeakMap<object, State>();
// Caller/WASM reachability is not the terminal-I/O lifetime. A timed-out drain
// remains retained; only an actual successful supervisor cleanup removes it.
const retained = new Set<State>();

function u64(value: unknown, zero = false): value is bigint {
  return typeof value === 'bigint' && value >= (zero ? 0n : 1n) && value <= MAX_U64;
}
function refused(operation = 0n): ProtocolStoreError {
  return new ProtocolStoreError('ConfirmedNotWritten', operation, 'arguments', 'NotSubmitted');
}
function owner(host: unknown, claimed = true): State {
  const state = typeof host === 'object' && host !== null ? hosts.get(host) : undefined;
  if (!state || (claimed && !state.claimed)) throw refused();
  return state;
}
function common(state: State, operation: bigint, tag: string) {
  return { schema: 1, tag, epoch: new Uint8Array(state.epoch), namespace: new Uint8Array(state.namespace),
    operation, fence: state.fence === null ? null : new Uint8Array(state.fence) };
}
function errorReceipt(state: State, operation: bigint, error: unknown, invoked: boolean) {
  let kind: StoreFailure = invoked ? 'OutcomeUnknown' : 'ConfirmedNotWritten';
  let cause: StoreCause = invoked ? 'database' : 'arguments';
  let notWritten: 'NotSubmitted' | 'TerminalAbort' | null = invoked ? null : 'NotSubmitted';
  if (error instanceof ProtocolStoreError && error.operation === operation && kinds.has(error.kind) && causes.has(error.cause)) {
    const consistent = error.kind === 'ConfirmedNotWritten'
      ? error.notWritten === 'NotSubmitted' || error.notWritten === 'TerminalAbort'
      : error.notWritten === undefined;
    if (consistent) {
      kind = invoked && error.kind === 'LeaseLost' ? 'OutcomeUnknown' : error.kind;
      cause = error.cause;
      notWritten = kind === 'ConfirmedNotWritten' ? error.notWritten! : null;
    }
  }
  return Object.freeze({ ...common(state, operation, 'error'), kind, cause, notWritten });
}
function observeRetirement(state: State): void {
  if (state.retirement) return;
  state.retirement = state.supervisor.observeTerminalCleanup();
  void state.retirement.then(() => retained.delete(state), () => {
    // A failed terminal release remains unknown and retained, never inferred successful.
  });
}
async function drain(state: State): Promise<void> {
  stop(state);
  await state.supervisor.quiesceAndRelease();
}
function stop(state: State): void {
  state.stopped = true;
  state.supervisor.revoke();
  observeRetirement(state);
}
function bound(state: State, namespace: unknown, fence?: unknown): ProtocolGrant | undefined {
  if (!sameBytes(copyBytes(namespace, 32), state.namespace)) throw refused(state.lastOperation);
  if (fence !== undefined && (!state.grant || !state.fence || !sameBytes(copyBytes(fence, 32), state.fence))) {
    throw new ProtocolStoreError('LeaseLost', state.lastOperation, 'fence');
  }
  return state.grant;
}

/** Internal fixture constructor. No database names, storage callbacks or wallet keys. */
export function createProtocolBridgeHost(namespace: Uint8Array, session: Uint8Array, generation: bigint,
  admission: ProtocolAdmission): ProtocolBridgeHost {
  try {
    const ns = copyBytes(namespace, 32); const identity = copyBytes(session, 32);
    if (!u64(generation, true) || !Number.isSafeInteger(admission.validUntil) || admission.validUntil <= 0) throw refused();
    const sample = { now: 0 };
    const supervisor = new ProtocolStorageSupervisor(ns, {
      signal: admission.signal, validUntil: admission.validUntil,
      now() { const value = admission.now(); sample.now = value; return value; },
      assertCurrent() { admission.assertCurrent(); },
    });
    const binding = supervisor.binding();
    const state: State = { supervisor, admission, stopped: false, epoch: binding.epoch, namespace: ns, session: identity, generation,
      deadline: BigInt(admission.validUntil), get now() { return sample.now; }, set now(value) { sample.now = value; },
      claimed: false, lastOperation: 0n, fence: null };
    const host: ProtocolBridgeHost = Object.freeze({ type: 'protocol-bridge-host' });
    hosts.set(host, state);
    return host;
  } catch { throw refused(); }
}

export function claimHost(host: ProtocolBridgeHost) {
  const state = owner(host, false);
  if (state.claimed) { stop(state); throw refused(); }
  state.claimed = true; retained.add(state); observeRetirement(state);
  try {
    state.supervisor.binding();
    return Object.freeze({ ...common(state, 0n, 'binding'), session: new Uint8Array(state.session),
      generation: state.generation, deadline: state.deadline, now: BigInt(state.now) });
  } catch { stop(state); throw new ProtocolStoreError('LeaseLost', 0n, 'session'); }
}
export function liveSnapshot(host: ProtocolBridgeHost) {
  const state = owner(host);
  try {
    state.supervisor.binding();
    return Object.freeze({ ...common(state, 0n, 'snapshot'), session: new Uint8Array(state.session),
      generation: state.generation, deadline: state.deadline, now: BigInt(state.now) });
  } catch { stop(state); throw new ProtocolStoreError('LeaseLost', state.lastOperation, 'session'); }
}
async function invoke<T extends ReturnType<typeof common>>(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array,
  prepare: (state: State) => () => Promise<T>) {
  const state = owner(host);
  let invoked = false;
  try {
    if (!u64(operation) || operation <= state.lastOperation) throw refused(u64(operation) ? operation : 0n);
    state.lastOperation = operation;
    bound(state, namespace);
    const work = prepare(state); // Own copies before the first await and host I/O.
    invoked = true;
    return await work();
  } catch (error) {
    stop(state);
    return errorReceipt(state, u64(operation) ? operation : 0n, error, invoked);
  }
}
export function acquireCreate(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array) {
  return invoke(host, operation, namespace, state => async () => {
    const grant = await state.supervisor.acquireCreate(operation);
    const binding = state.supervisor.grantBinding(grant);
    state.grant = grant; state.fence = copyBytes(binding.fence, 32);
    return Object.freeze(common(state, operation, 'acquired'));
  });
}
export function openObservation(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array) {
  return invoke(host, operation, namespace, state => async () => {
    const ciphertext = copyBytes(await state.supervisor.openObservation(operation), 40, MAX_PROTOCOL_BYTES);
    return Object.freeze({ ...common(state, operation, 'observed'), ciphertext });
  });
}
export function loadUnderGrant(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array, fence: Uint8Array) {
  return invoke(host, operation, namespace, state => {
    const grant = bound(state, namespace, fence)!;
    return async () => {
      const bytes = await state.supervisor.loadUnderGrant(grant, operation);
      return Object.freeze({ ...common(state, operation, 'loaded'),
        ciphertext: bytes === null ? null : copyBytes(bytes, 40, MAX_PROTOCOL_BYTES) });
    };
  });
}
export function readbackUnderGrant(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array, fence: Uint8Array) {
  return invoke(host, operation, namespace, state => {
    const grant = bound(state, namespace, fence)!;
    return async () => {
      const ciphertext = copyBytes(await state.supervisor.readbackUnderGrant(grant, operation), 40, MAX_PROTOCOL_BYTES);
      const digest = sha256(ciphertext);
      if (state.committedDigest && sameBytes(digest, state.committedDigest)) state.readbackDigest = digest;
      return Object.freeze({ ...common(state, operation, 'readback'), ciphertext });
    };
  });
}
export function compareReplace(host: ProtocolBridgeHost, operation: bigint, namespace: Uint8Array, fence: Uint8Array,
  expected: Uint8Array | null, ciphertext: Uint8Array) {
  return invoke(host, operation, namespace, state => {
    const grant = bound(state, namespace, fence)!;
    const previous = expected === null ? null : copyBytes(expected, 32);
    const next = copyBytes(ciphertext, 40, MAX_PROTOCOL_BYTES);
    return async () => {
      const ack = await state.supervisor.compareReplace(grant, operation, previous, next);
      if (ack.operation !== operation || !sameBytes(ack.epoch, state.epoch) || !sameBytes(ack.namespace, state.namespace)
        || !state.fence || !sameBytes(ack.fence, state.fence)) throw new ProtocolStoreError('OutcomeUnknown', operation, 'fence');
      state.committedDigest = copyBytes(ack.digest, 32); delete state.readbackDigest;
      return Object.freeze({ ...common(state, operation, 'committed'), digest: copyBytes(ack.digest, 32) });
    };
  });
}
export function checkLive(host: ProtocolBridgeHost, namespace: Uint8Array, fence: Uint8Array) {
  const state = owner(host);
  try {
    state.supervisor.checkLive(bound(state, namespace, fence)!);
    return Object.freeze(common(state, 0n, 'live'));
  } catch { stop(state); throw new ProtocolStoreError('LeaseLost', state.lastOperation, 'fence'); }
}
export function revoke(host: ProtocolBridgeHost): void { stop(owner(host)); }
export async function quiesceAndRelease(host: ProtocolBridgeHost, operation: bigint) {
  const state = owner(host);
  if (!u64(operation, true) || operation !== state.lastOperation) {
    stop(state); return errorReceipt(state, u64(operation, true) ? operation : 0n, undefined, true);
  }
  try { await drain(state); return Object.freeze(common(state, operation, 'released')); }
  catch (error) { return errorReceipt(state, operation, error, true); }
}

/** Fixed controller continuation. The original claimed outbox grant is mandatory. */
export function createProtocolLeaderSibling(parentHost: ProtocolBridgeHost, session: Uint8Array, approval: Uint8Array,
  plan: Uint8Array, admission: ProtocolAdmission, trade?: CreatedLeaderTerms): ProtocolBridgeHost {
  const parent = owner(parentHost);
  try {
    if (!parent.grant || parent.stopped || parent.leader) throw refused();
    parent.supervisor.checkLive(parent.grant);
    const identity = copyBytes(session, 32), maker = copyBytes(approval, 32), template = copyBytes(plan, 32);
    if (!identity.some(Boolean) || !maker.some(Boolean) || !template.some(Boolean) || admission.validUntil > Number(parent.deadline)) throw refused();
    const namespace = sha256(concatBytes(new TextEncoder().encode('Smirk/protocol-vault/async-namespace/v3\0'), identity));
    const child = createProtocolBridgeHost(namespace, identity, parent.generation, admission);
    const state = owner(child, false);
    if (trade) {
      assertLtcSpendLease(trade.lease, trade.wallet);
      if (trade.lease.mode !== 'ledger') throw refused();
      trade.assertOwner(); trade.assertAction();
    }
    state.leader = { parent, approval: maker, plan: template, ...(trade ? { trade: Object.freeze({ ...trade,
      inputs: Object.freeze(trade.inputs.map(input => Object.freeze({ ...input }))),
      change: trade.change ? Object.freeze({ ...trade.change }) : null }) } : {}) };
    parent.supervisor.checkLive(parent.grant);
    if (parent.stopped || parent.admission.signal.aborted) { stop(state); throw refused(); }
    return child;
  } catch (error) { stop(parent); throw error; }
}
/** One final sampled time supplies both owner and plan observations. */
export function leaderSnapshot(host: ProtocolBridgeHost) {
  const state = owner(host), linked = state.leader;
  try {
    if (!linked || !linked.parent.grant) throw refused();
    linked.parent.supervisor.checkLive(linked.parent.grant);
    if (state.grant) state.supervisor.checkLive(state.grant); else state.supervisor.binding();
    if (state.stopped || linked.parent.stopped || state.admission.signal.aborted || linked.parent.admission.signal.aborted) throw refused();
    return Object.freeze({ ...common(state, 0n, 'leader'), session: new Uint8Array(state.session), generation: state.generation,
      deadline: state.deadline, now: BigInt(state.now), ownerScope: new Uint8Array(linked.parent.namespace),
      ownerApproval: new Uint8Array(linked.approval), planCommitment: new Uint8Array(linked.plan) });
  } catch (error) { stop(state); if (linked) stop(linked.parent); throw error; }
}

/** Fixed WASM completion import. The original controller never receives a label minter. */
export function completeLeaderCreated(host: ProtocolBridgeHost, value: unknown): CreatedLeaderBinding {
  const state = owner(host), linked = state.leader, terms = linked?.trade;
  if (!linked || !terms || state.createdCompleted || !state.fence || !state.grant || !state.readbackDigest
    || !state.committedDigest || !sameBytes(state.readbackDigest, state.committedDigest)) throw refused();
  terms.assertOwner(); const now = terms.assertAction(); assertLtcSpendLease(terms.lease, terms.wallet);
  leaderSnapshot(host);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw refused();
  const p = value as Record<string, unknown>;
  const hash = (key: string): string => {
    const v = p[key]; if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) throw refused(); return v;
  };
  if (p.schema !== 1 || p.tag !== 'leader-prepared' || p.fundingReady !== false || p.lockVout !== 0
    || hash('session32') !== bytesToHex(state.session) || hash('storeNamespace32') !== bytesToHex(state.namespace)
    || hash('ownerScope32') !== bytesToHex(linked.parent.namespace) || hash('makerApproval32') !== bytesToHex(linked.approval)
    || hash('templateCommitment32') !== bytesToHex(linked.plan) || hash('checkpointDigest32') !== bytesToHex(state.readbackDigest)
    || typeof p.checkpointRevision !== 'string' || (!/^[1-9][0-9]{0,19}$/.test(p.checkpointRevision) || BigInt(p.checkpointRevision) > (1n << 64n)-1n)
    || typeof p.validUntil !== 'number' || !Number.isSafeInteger(p.validUntil) || now >= p.validUntil
    || p.validUntil > Number(state.deadline)) throw refused();
  const raw = p.unsignedLock;
  if (!Array.isArray(raw) || raw.length < 10 || raw.length > 32768 || raw.some(v => !Number.isInteger(v) || v < 0 || v > 255)) throw refused();
  const wire = Uint8Array.from(raw), tx = Transaction.fromRaw(wire, { allowUnknownOutputs: true });
  if (tx.version !== 2 || tx.lockTime !== 0 || bytesToHex(tx.unsignedTx) !== bytesToHex(wire)
    || tx.inputsLength !== terms.inputs.length || tx.outputsLength !== (terms.change ? 2 : 1)) throw refused();
  for (let n = 0; n < terms.inputs.length; n++) {
    const actual = tx.getInput(n), expected = terms.inputs[n]!;
    if (!actual.txid || bytesToHex(actual.txid) !== expected.txid || actual.index !== expected.vout || actual.sequence !== expected.sequence
      || (actual.finalScriptSig?.length ?? 0) !== 0 || (actual.finalScriptWitness?.length ?? 0) !== 0) throw refused();
  }
  const outputs = Array.from({ length: tx.outputsLength }, (_, n) => {
    const output = tx.getOutput(n); if (!output.script || output.amount === undefined) throw refused();
    return { script: bytesToHex(output.script), valueAtoms: String(output.amount) };
  });
  if (!/^0020[0-9a-f]{64}$/.test(outputs[0]!.script) || outputs[0]!.valueAtoms !== terms.amountAtoms
    || (terms.change && (outputs[1]!.script !== terms.change.script || outputs[1]!.valueAtoms !== terms.change.valueAtoms))) throw refused();
  const plan = validateLtcSpendPlan({ schema: 1, version: 2, lockTime: 0, inputs: terms.inputs, outputs,
    amountAtoms: terms.amountAtoms, feeAtoms: terms.maxFeeAtoms, feeRate: terms.feeRate });
  const association: ProtocolReservationAssociation = Object.freeze({ ownerScope: hash('ownerScope32'), makerApproval: hash('makerApproval32'),
    session: hash('session32'), graph: hash('graphDigest32'), template: hash('templateCommitment32'), namespace: hash('storeNamespace32'),
    checkpoint: hash('checkpointDigest32'), checkpointRevision: p.checkpointRevision });
  terms.assertOwner(); terms.assertAction(); terms.lease.assertCurrent();
  state.createdCompleted = true;
  state.createdAssociation = association;
  state.createdValidUntil = p.validUntil;
  const binding: CreatedLeaderBinding = Object.freeze({ type: 'committed-created-leader' });
  createdBindings.set(binding, { lease: terms.lease, plan, association, assertOwner: terms.assertOwner,
    assertAction: () => { terms.assertAction(); } });
  return binding;
}

/** Fixed native import at the original first-preview completion boundary. */
export function completeLeaderInitialAdmission(host: ProtocolBridgeHost, reference: ProtocolUnsignedRef): string {
  const state = owner(host), linked = state.leader, terms = linked?.trade, association = state.createdAssociation;
  if (!linked || !terms?.assertInitialAction || !association || !state.createdCompleted || state.initialCompletion
    || !state.grant || !state.fence || !state.readbackDigest || !state.committedDigest
    || !sameBytes(state.readbackDigest, state.committedDigest)
    || association.checkpoint !== bytesToHex(state.readbackDigest)) throw refused();
  terms.assertOwner(); terms.assertInitialAction(); leaderSnapshot(host);
  const reservation = consumeProtocolUnsignedCompletion(reference, terms.wallet, association);
  const now = terms.assertInitialAction(); terms.assertOwner(); leaderSnapshot(host);
  if(state.createdValidUntil===undefined||now>=state.createdValidUntil)throw refused();
  state.initialCompletion = true;
  state.reservation = Object.freeze({ ...reservation });
  return JSON.stringify({ schema: 1, ...association, ...reservation, fence: bytesToHex(state.fence), now });
}

function recoveryAction(state: State, msg3: string): void {
  const terms = state.leader?.trade, association = state.createdAssociation, reservation = state.reservation;
  if (!terms?.assertRecoveryAction || !terms.recoveryCatalog || !association || !reservation || !state.initialCompletion
    || !state.grant || !state.fence || state.stopped) throw refused();
  const base = bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/owned-leader/continuation/v1\0'),
    new TextEncoder().encode(association.session), new TextEncoder().encode(association.graph), new TextEncoder().encode(reservation.operationId))));
  terms.assertOwner(); terms.assertRecoveryAction(base + msg3); leaderSnapshot(stateHost(state));
}
// State objects never leave this module. Reverse lookup is used only by fixed native completions.
const recoveryHosts = new WeakMap<State, ProtocolBridgeHost>();
function stateHost(state: State): ProtocolBridgeHost { const host = recoveryHosts.get(state); if (!host) throw refused(); return host; }

/** Fixed native pre-V5 handoff. Metadata alone cannot select an unrelated owner or reservation. */
export async function registerLeaderRecovery(host: ProtocolBridgeHost, text: string): Promise<string> {
  const state = owner(host), terms = state.leader?.trade, association = state.createdAssociation, reservation = state.reservation;
  recoveryHosts.set(state, host);
  if (!terms?.recoveryCatalog || !association || !reservation || state.recoveryDescriptor || !state.readbackDigest
    || !state.committedDigest || !sameBytes(state.readbackDigest, state.committedDigest)) throw refused();
  const d = validateRecoveryDescriptor(text), original = JSON.parse(d.ownerDescriptorJson) as Record<string, unknown>;
  const walletScope = bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),
    Uint8Array.from(terms.wallet.fingerprint.match(/../g)!.map(v=>parseInt(v,16))), new Uint8Array([1]))));
  if (d.session.walletScope32 !== walletScope || original.storeNamespace32 !== association.ownerScope
    || original.approvalCommitment32 !== association.makerApproval || d.session32 !== association.session
    || d.protocolNamespace32 !== association.namespace || d.graphDigest32 !== association.graph
    || d.templateCommitment32 !== association.template || d.createdCheckpointDigest32 !== association.checkpoint
    || d.createdCheckpointRevision !== association.checkpointRevision || d.sourceV3Digest32 !== bytesToHex(state.readbackDigest)
    || Object.keys(reservation).some(key=>d.reservation[key as keyof typeof reservation]!==reservation[key as keyof typeof reservation])) throw refused();
  recoveryAction(state, d.msg3Digest32);
  // Retain the exact association before scheduling CAS. Unknown registration cannot allocate a replacement.
  state.recoveryDescriptor = text;
  const row = await recoveryStore(terms.recoveryCatalog,terms.wallet).registerPending(text);
  recoveryAction(state, d.msg3Digest32);
  if (row.phase !== 'Pending' || row.descriptor !== text || row.id !== nativeRecoveryLocatorId(text)) throw refused();
  return row.id;
}
/** Fixed native Prepared completion after exact protocol terminal readback. */
export async function completeLeaderRecovery(host: ProtocolBridgeHost, text: string): Promise<string> {
  const state = owner(host), terms = state.leader?.trade, descriptor = state.recoveryDescriptor;
  if (!terms?.recoveryCatalog || !descriptor || state.recoveryReady || !state.readbackDigest || !state.committedDigest
    || !sameBytes(state.readbackDigest, state.committedDigest) || text.length > 4096) throw refused();
  const acknowledgement = validatePreparedAcknowledgement(JSON.parse(text), descriptor);
  recoveryAction(state, acknowledgement.msg3Digest32);
  if (acknowledgement.checkpointDigest32 !== bytesToHex(state.readbackDigest)) throw refused();
  state.recoveryReady = acknowledgement;
  const row = await recoveryStore(terms.recoveryCatalog,terms.wallet).completeReady(acknowledgement.locatorId, acknowledgement);
  recoveryAction(state, acknowledgement.msg3Digest32);
  if (row.phase !== 'Ready' || row.descriptor !== descriptor || !row.prepared || Object.keys(acknowledgement).some(key=>row.prepared![key as keyof NativePreparedAcknowledgement]!==acknowledgement[key as keyof NativePreparedAcknowledgement])) throw refused();
  return row.id;
}
