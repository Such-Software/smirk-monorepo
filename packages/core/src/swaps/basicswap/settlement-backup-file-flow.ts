/// <reference path="./ready-backup-file-platform.d.ts" />
/** Ciphertext file work only. Original host authentication and readiness belong to its later Core consumer. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from './settlement-backup-format';

export interface ReadyBackupFileFlow { readonly type: 'ready-backup-file-flow' }
export interface ReadyBackupFileProof { readonly type: 'ready-backup-file-proof' }
type Platform = 'browser' | 'desktop';
type Adapter = typeof import('@smirk/internal/ready-backup-file-platform');
type Cause = 'input' | 'reference' | 'closed' | 'busy' | 'platform' | 'readback';
export class ReadyBackupFileFlowRefusal extends Error {
  constructor(readonly cause: Cause) { super(`Backup file flow refused: ${cause}.`); }
}
const fail = (cause: Cause): never => { throw new ReadyBackupFileFlowRefusal(cause); };
const digest = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
type State = {
  controller: AbortController; signal: AbortSignal; abort(): void; attached: boolean;
  closed: boolean; failed: boolean; saved: boolean; consumed: boolean; size: number; digest: string;
  setup: Promise<void>; adapter?: Adapter; handle?: object; platform?: Platform;
  pending?: Promise<ReadyBackupFileProof | undefined>; close?: Promise<void>;
  bytes?: Uint8Array; proof?: ReadyBackupFileProof;
};
const flows = new WeakMap<ReadyBackupFileFlow, State>(), proofs = new WeakMap<ReadyBackupFileProof, State>();
function stateFor(flow: ReadyBackupFileFlow): State { return flows.get(flow) ?? fail('reference'); }
function current(flow: ReadyBackupFileFlow): State {
  const state = stateFor(flow);
  if (state.closed || state.failed || state.signal.aborted || state.controller.signal.aborted) return fail('closed');
  return state;
}
/** The literal lazy module is fully prepared before any gesture action becomes available. */
export async function createReadyBackupFileFlow(archive: Uint8Array, signal: AbortSignal): Promise<ReadyBackupFileFlow> {
  if (!(archive instanceof Uint8Array) || !(archive.buffer instanceof ArrayBuffer) || archive.length < 1
    || archive.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES || !(signal instanceof AbortSignal) || signal.aborted) return fail('input');
  const owned = new Uint8Array(archive), controller = new AbortController();
  const flow: ReadyBackupFileFlow = Object.freeze({ type: 'ready-backup-file-flow' });
  let ready!: () => void;
  const state: State = { controller, signal, attached: false, closed: false, failed: false, saved: false, consumed: false,
    size: owned.length, digest: digest(owned), setup: new Promise<void>(yes => { ready = yes; }),
    abort() { void closeReadyBackupFileFlow(flow).catch(() => {}); } };
  flows.set(flow, state);
  let caught = false, primary: unknown;
  try {
    state.attached = true; signal.addEventListener('abort', state.abort, { once: true }); current(flow);
    const adapter = await import('@smirk/internal/ready-backup-file-platform'); current(flow);
    if ((adapter.READY_BACKUP_FILE_PLATFORM !== 'browser' && adapter.READY_BACKUP_FILE_PLATFORM !== 'desktop')
      || [adapter.beginReadyBackupPlatformFile, adapter.saveReadyBackupPlatformFile,
        adapter.reopenReadyBackupPlatformFile, adapter.closeReadyBackupPlatformFile].some(fn => typeof fn !== 'function')) return fail('platform');
    state.adapter = adapter; state.platform = adapter.READY_BACKUP_FILE_PLATFORM;
    state.handle = adapter.beginReadyBackupPlatformFile(owned, controller.signal);
    if (!state.handle || typeof state.handle !== 'object') return fail('platform'); current(flow);
  } catch (error) { caught = true; primary = error; }
  finally { owned.fill(0); ready(); }
  if (caught) {
    try { await closeReadyBackupFileFlow(flow); }
    catch (cleanup) { throw new AggregateError([primary, cleanup], 'Backup file setup and retirement failed.'); }
    throw primary;
  }
  current(flow); return flow;
}
function operation(flow: ReadyBackupFileFlow, reopen: boolean): Promise<ReadyBackupFileProof | undefined> {
  const state = current(flow);
  if (!state.adapter || !state.handle || state.pending || state.proof || state.consumed) return fail('busy');
  if (reopen ? state.platform !== 'browser' || !state.saved : state.saved) return fail('platform');
  let resolve!: (proof: ReadyBackupFileProof | undefined) => void, reject!: (error: unknown) => void;
  const pending = new Promise<ReadyBackupFileProof | undefined>((yes, no) => { resolve = yes; reject = no; });
  state.pending = pending;
  void pending.then(() => { if (state.pending === pending) delete state.pending; }, () => { if (state.pending === pending) delete state.pending; });
  // Invoke before the first await: browser download/picker activation is never moved to a microtask.
  const run = async () => {
    let raw: Uint8Array | undefined, copy: Uint8Array | undefined;
    try {
      raw = await (reopen ? state.adapter!.reopenReadyBackupPlatformFile(state.handle!) : state.adapter!.saveReadyBackupPlatformFile(state.handle!));
      current(flow);
      if (!reopen && state.platform === 'browser') {
        if (raw !== undefined) return fail('readback');
        state.saved = true; return undefined;
      }
      if (raw === undefined) return fail('readback');
      if (!(raw instanceof Uint8Array) || !(raw.buffer instanceof ArrayBuffer) || raw.length !== state.size
        || raw.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return fail('readback');
      copy = new Uint8Array(raw);
      if (digest(copy) !== state.digest) return fail('readback');
      current(flow);
      const proof: ReadyBackupFileProof = Object.freeze({ type: 'ready-backup-file-proof' });
      state.saved = true; state.bytes = copy; copy = undefined; state.proof = proof; proofs.set(proof, state); return proof;
    } catch (error) { state.failed = true; throw error; }
    finally { if (raw instanceof Uint8Array && raw.buffer instanceof ArrayBuffer) Uint8Array.prototype.fill.call(raw, 0); copy?.fill(0); }
  };
  void run().then(resolve, reject); return pending;
}
export function saveReadyBackupFile(flow: ReadyBackupFileFlow): Promise<ReadyBackupFileProof | undefined> { return operation(flow, false); }
export async function reopenReadyBackupFile(flow: ReadyBackupFileFlow): Promise<ReadyBackupFileProof> {
  const proof = await operation(flow, true); if (!proof) return fail('readback'); return proof;
}
/** Relative Core consumer only. The returned ciphertext grants no wallet, host or funding readiness. */
export function consumeReadyBackupFileReadback(flow: ReadyBackupFileFlow, proof: ReadyBackupFileProof): Uint8Array {
  const state = current(flow);
  if (proofs.get(proof) !== state || state.proof !== proof || state.consumed || !state.bytes) return fail('reference');
  state.consumed = true; proofs.delete(proof); const bytes = state.bytes; delete state.bytes; return bytes;
}
export function readyBackupFilePlatform(flow: ReadyBackupFileFlow): Platform {
  return stateFor(flow).platform ?? fail('platform');
}
export function closeReadyBackupFileFlow(flow: ReadyBackupFileFlow): Promise<void> {
  const state = flows.get(flow); if (!state) return Promise.reject(new ReadyBackupFileFlowRefusal('reference'));
  if (state.close) return state.close;
  let resolve!: () => void, reject!: (error: unknown) => void;
  state.close = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  state.closed = true;
  const cleanup: unknown[] = [];
  const attempt = (fn: () => void) => { try { fn(); } catch (error) { cleanup.push(error); } };
  attempt(() => state.controller.abort());
  attempt(() => { if (state.attached) { state.attached = false; state.signal.removeEventListener('abort', state.abort); } });
  void (async () => {
    await state.setup;
    await state.pending?.catch(() => {});
    if (state.adapter && state.handle) try { await state.adapter.closeReadyBackupPlatformFile(state.handle); } catch (error) { cleanup.push(error); }
    attempt(() => { state.bytes?.fill(0); delete state.bytes; });
    attempt(() => { if (state.proof) proofs.delete(state.proof); delete state.proof; });
    if (cleanup.length) throw new AggregateError(cleanup, 'Backup file flow retirement failed.');
  })().then(resolve, reject);
  return state.close;
}
