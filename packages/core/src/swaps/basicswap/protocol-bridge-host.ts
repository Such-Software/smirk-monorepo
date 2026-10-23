import { sha256 } from '@noble/hashes/sha256';
import { concatBytes } from '@noble/hashes/utils';
import { MAX_PROTOCOL_BYTES, ProtocolStoreError, copyBytes, sameBytes,
  type StoreCause, type StoreFailure } from './protocol-indexeddb';
import { ProtocolStorageSupervisor, type ProtocolAdmission, type ProtocolGrant } from './protocol-storage-supervisor';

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
  leader?: { parent: State; approval: Uint8Array; plan: Uint8Array };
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
    return async () => Object.freeze({ ...common(state, operation, 'readback'),
      ciphertext: copyBytes(await state.supervisor.readbackUnderGrant(grant, operation), 40, MAX_PROTOCOL_BYTES) });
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
  plan: Uint8Array, admission: ProtocolAdmission): ProtocolBridgeHost {
  const parent = owner(parentHost);
  try {
    if (!parent.grant || parent.stopped || parent.leader) throw refused();
    parent.supervisor.checkLive(parent.grant);
    const identity = copyBytes(session, 32), maker = copyBytes(approval, 32), template = copyBytes(plan, 32);
    if (!identity.some(Boolean) || !maker.some(Boolean) || !template.some(Boolean) || admission.validUntil > Number(parent.deadline)) throw refused();
    const namespace = sha256(concatBytes(new TextEncoder().encode('Smirk/protocol-vault/async-namespace/v3\0'), identity));
    const child = createProtocolBridgeHost(namespace, identity, parent.generation, admission);
    const state = owner(child, false);
    state.leader = { parent, approval: maker, plan: template };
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
