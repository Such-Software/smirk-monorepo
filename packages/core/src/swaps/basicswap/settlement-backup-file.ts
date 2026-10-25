/** Browser ciphertext save/readback only. No wallet, restore or funding authority. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from './settlement-backup-format';

export interface BrowserReadyBackupFile { readonly type: 'browser-ready-backup-file' }
export interface BrowserReadyBackupReadback { readonly type: 'browser-ready-backup-readback' }
type Cause = 'reference' | 'closed' | 'busy' | 'gesture' | 'platform' | 'selection' | 'size' | 'bytes' | 'canceled' | 'retirement';
export class BrowserReadyBackupFileRefusal extends Error {
  constructor(readonly cause: Cause) { super(`Swap backup file refused: ${cause}.`); }
}
const fail = (cause: Cause): never => { throw new BrowserReadyBackupFileRefusal(cause); };
const digest = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
type State = {
  signal: AbortSignal; revoked: boolean; closed: boolean; downloaded: boolean; claimed: boolean;
  size: number; digest: string; blob?: Blob; url?: string; pending?: Promise<BrowserReadyBackupReadback>;
  bytes?: Uint8Array; proof?: BrowserReadyBackupReadback; close?: Promise<void>; abortRead?(): void; retirementError?: unknown; retirementFailed: boolean; abort(): void;
};
const files = new WeakMap<BrowserReadyBackupFile, State>();
const proofs = new WeakMap<BrowserReadyBackupReadback, State>();
function current(ref: BrowserReadyBackupFile): State {
  const state = files.get(ref);
  if (!state) return fail('reference');
  if (state.revoked || state.closed || state.signal.aborted) return fail('closed');
  return state;
}
function gesture(): void {
  if (typeof document === 'undefined' || !document.body || typeof navigator === 'undefined') return fail('platform');
  if (navigator.userActivation?.isActive !== true) return fail('gesture');
}
/** Own the encrypted copy before file interaction; no keys or foreground grant are retained. */
export function beginBrowserReadyBackupFile(archive: Uint8Array, signal: AbortSignal): BrowserReadyBackupFile {
  if (!(archive instanceof Uint8Array) || !(archive.buffer instanceof ArrayBuffer) || archive.length < 1
    || archive.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES || !(signal instanceof AbortSignal) || signal.aborted) return fail('size');
  const copy = new Uint8Array(archive);
  const ref: BrowserReadyBackupFile = Object.freeze({ type: 'browser-ready-backup-file' });
  const state: State = { signal, revoked: false, closed: false, downloaded: false, claimed: false, retirementFailed: false,
    size: copy.length, digest: digest(copy), abort() { state.revoked = true; state.abortRead?.(); } };
  try { state.blob = new Blob([copy.buffer as ArrayBuffer], { type: 'application/octet-stream' }); }
  finally { copy.fill(0); }
  files.set(ref, state);
  signal.addEventListener('abort', state.abort, { once: true });
  if (signal.aborted) state.abort();
  return ref;
}
/** Starts a download only. Success here proves neither persistence nor readback. */
export function downloadBrowserReadyBackupFile(ref: BrowserReadyBackupFile): void {
  const state = current(ref); gesture();
  if (state.pending || state.claimed || !state.blob) return fail('busy');
  const anchor = document.createElement('a');
  try {
    state.url ??= URL.createObjectURL(state.blob);
    anchor.href = state.url; anchor.download = 'smirk-swap-recovery.smkr';
    anchor.hidden = true; document.body.append(anchor); anchor.click();
    current(ref); state.downloaded = true;
  } finally {
    try { anchor.remove(); } catch (error) { state.retirementFailed = true; state.retirementError = error; state.revoked = true; throw error; }
  }
}
/** Fixed adapter-owned picker. Caller File objects and readback DTOs are never accepted. */
export function reopenBrowserReadyBackupFile(ref: BrowserReadyBackupFile): Promise<BrowserReadyBackupReadback> {
  const state = current(ref); gesture();
  if (!state.downloaded || state.pending || state.proof || state.claimed) return fail('busy');
  const input = document.createElement('input'); input.type = 'file'; input.hidden = true;
  let resolve!: (proof: BrowserReadyBackupReadback) => void, reject!: (error: unknown) => void;
  const pending = new Promise<BrowserReadyBackupReadback>((yes, no) => { resolve = yes; reject = no; });
  state.pending = pending;
  void pending.then(() => { if (state.pending === pending) delete state.pending; },
    () => { if (state.pending === pending) delete state.pending; });
  let terminal = false;
  const detach = () => {
    const errors: unknown[] = [];
    for (const close of [() => input.removeEventListener('change', change), () => input.removeEventListener('cancel', cancel), () => input.remove()])
      try { close(); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Backup picker retirement failed.');
  };
  const finish = async () => {
    let bytes: Uint8Array | undefined, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let cancelRead: Promise<unknown> | undefined, caught = false, primary: unknown;
    const cleanup: unknown[] = [];
    const abortReader = () => { state.revoked = true; if (reader && !cancelRead) {
      cancelRead = Promise.resolve().then(() => reader!.cancel()); void cancelRead.catch(() => {});
    } };
    try {
      current(ref);
      const selected = input.files?.length === 1 ? input.files.item(0) ?? undefined : undefined;
      if (!selected || Object.getPrototypeOf(selected) !== File.prototype) return fail('selection');
      if (selected.size !== state.size || selected.size > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES) return fail('size');
      bytes = new Uint8Array(state.size); reader = Blob.prototype.stream.call(selected).getReader();
      state.abortRead = abortReader; state.signal.addEventListener('abort', abortReader, { once: true }); current(ref);
      let offset = 0, chunks = 0;
      for (;;) {
        const item = await reader.read(); current(ref);
        if (item.done) break;
        if (!(item.value instanceof Uint8Array) || item.value.length === 0 || ++chunks > 4096
          || item.value.length > bytes.length - offset) return fail('bytes');
        bytes.set(item.value, offset); offset += item.value.length;
      }
      if (offset !== state.size || digest(bytes) !== state.digest) return fail('bytes');
      current(ref);
    } catch (error) { caught = true; primary = error; }
    finally {
      for (const close of [() => state.signal.removeEventListener('abort', abortReader),
        async () => { if (reader) {
          cancelRead ??= Promise.resolve().then(() => reader!.cancel());
          const ended = await Promise.allSettled([cancelRead, Promise.resolve().then(() => reader!.closed)]);
          const errors = ended.flatMap(row => row.status === 'rejected' ? [row.reason] : []);
          if (errors.length) throw new AggregateError(errors, 'Backup reader cancellation or closed observation failed.');
        } },
        () => reader?.releaseLock(), () => { delete state.abortRead; }, detach]) try { await close(); } catch (error) { cleanup.push(error); }
    }
    try { current(ref); } catch (error) { if (!caught) { caught = true; primary = error; } }
    if (caught || cleanup.length || !bytes) {
      if (cleanup.length) { state.retirementFailed = true; state.retirementError = new AggregateError(cleanup, 'Backup reader retirement failed.'); state.revoked = true; }
      bytes?.fill(0); reject(cleanup.length ? new AggregateError([...(caught ? [primary] : []), ...cleanup], 'Backup file read or retirement failed.') : primary);
      return;
    }
    const proof: BrowserReadyBackupReadback = Object.freeze({ type: 'browser-ready-backup-readback' });
    state.bytes = bytes; state.proof = proof; proofs.set(proof, state); resolve(proof);
  };
  const change = (event: Event) => {
    if (!event.isTrusted || event.target !== input || terminal) return;
    terminal = true;
    void finish();
  };
  const cancel = (event: Event) => {
    if (!event.isTrusted || event.target !== input || terminal) return;
    terminal = true;
    try { detach(); reject(new BrowserReadyBackupFileRefusal(state.revoked ? 'closed' : 'canceled')); }
    catch (error) { state.retirementFailed = true; state.retirementError = error; state.revoked = true; reject(new AggregateError([error], 'Backup picker retirement failed.')); }
  };
  try {
    input.addEventListener('change', change); input.addEventListener('cancel', cancel);
    document.body.append(input); input.click();
  } catch (error) { terminal = true; try { detach(); } catch (cleanup) { state.retirementFailed = true; state.retirementError = cleanup; state.revoked = true; error = new AggregateError([error, cleanup], 'Backup picker setup retirement failed.'); } reject(error); }
  // An abort does not prove the native picker closed. Close joins its actual terminal.
  return pending;
}
/** Relative Core consumer owns and must wipe the returned ciphertext. This grants no readiness. */
export function consumeBrowserReadyBackupReadback(ref: BrowserReadyBackupFile, proof: BrowserReadyBackupReadback): Uint8Array {
  const state = current(ref);
  if (proofs.get(proof) !== state || state.proof !== proof || state.claimed || !state.bytes) return fail('reference');
  state.claimed = true; proofs.delete(proof); const bytes = state.bytes; delete state.bytes; return bytes;
}
export function closeBrowserReadyBackupFile(ref: BrowserReadyBackupFile): Promise<void> {
  const state = files.get(ref); if (!state) return Promise.reject(new BrowserReadyBackupFileRefusal('reference'));
  if (state.close) return state.close;
  state.closed = true; state.abort();
  state.close = (async () => {
    await state.pending?.catch(() => {});
    state.bytes?.fill(0); delete state.bytes; if (state.proof) proofs.delete(state.proof);
    const cleanup: unknown[] = state.retirementFailed ? [state.retirementError] : [];
    for (const close of [() => state.signal.removeEventListener('abort', state.abort), () => { if (state.url) URL.revokeObjectURL(state.url); }])
      try { close(); } catch (error) { cleanup.push(error); }
    delete state.blob;
    if (cleanup.length) throw new AggregateError(cleanup, 'Backup file retirement failed.');
  })();
  return state.close;
}
