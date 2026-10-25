/** Fixed desktop ciphertext bridge. No installation, UI or backup-readiness setter. */
import { saveNativeReadyBackupFile } from './native-ready-backup-file';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES } from '../../core/dist/swaps/basicswap/settlement-backup-format.js';
export const READY_BACKUP_FILE_PLATFORM = 'desktop' as const;
type State = { bytes: Uint8Array; signal: AbortSignal; controller: AbortController; abort(): void; attached: boolean; saved: boolean; closed: boolean; pending?: Promise<Uint8Array>; close?: Promise<void> };
const handles = new WeakMap<object, State>();
function stateFor(handle: object): State { const state = handles.get(handle); if (!state) throw new Error('Desktop backup platform reference refused.'); return state; }
export function beginReadyBackupPlatformFile(archive: Uint8Array, signal: AbortSignal): object {
  if (!(archive instanceof Uint8Array) || !(archive.buffer instanceof ArrayBuffer) || archive.length < 1
    || archive.length > MAX_NATIVE_SETTLEMENT_BACKUP_BYTES || !(signal instanceof AbortSignal) || signal.aborted) throw new Error('Desktop backup platform input refused.');
  const handle = Object.freeze({}), controller = new AbortController();
  const state: State = { bytes: new Uint8Array(archive), signal, controller, attached: true, saved: false, closed: false,
    abort() { controller.abort(); } };
  handles.set(handle, state);
  try { signal.addEventListener('abort', state.abort, { once: true }); if (signal.aborted) state.abort(); }
  catch (error) { state.bytes.fill(0); try { signal.removeEventListener('abort', state.abort); } catch (cleanup) {
    throw new AggregateError([error, cleanup], 'Desktop backup platform setup retirement failed.'); } throw error; }
  return handle;
}
export function saveReadyBackupPlatformFile(handle: object): Promise<Uint8Array> {
  const state = stateFor(handle);
  if (state.closed || state.saved || state.signal.aborted) throw new Error('Desktop backup platform closed.');
  state.saved = true;
  let resolve!: (bytes: Uint8Array) => void, reject!: (error: unknown) => void;
  const pending = new Promise<Uint8Array>((yes, no) => { resolve = yes; reject = no; }); state.pending = pending;
  void (async () => {
    const bytes = await saveNativeReadyBackupFile(state.bytes, state.controller.signal);
    if (state.closed || state.signal.aborted || state.controller.signal.aborted) {
      bytes.fill(0); throw new Error('Desktop backup platform closed before readback.');
    }
    return bytes;
  })().then(resolve, reject);
  return pending;
}
export async function reopenReadyBackupPlatformFile(_handle: object): Promise<never> { throw new Error('Desktop backup uses native save readback.'); }
export function closeReadyBackupPlatformFile(handle: object): Promise<void> {
  const state = stateFor(handle); if (state.close) return state.close;
  let resolve!: () => void, reject!: (error: unknown) => void;
  state.close = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); state.closed = true;
  const errors: unknown[] = [];
  for (const work of [() => state.controller.abort(), () => { if (state.attached) { state.attached = false; state.signal.removeEventListener('abort', state.abort); } }])
    try { work(); } catch (error) { errors.push(error); }
  void (async () => {
    await state.pending?.catch(() => {});
    try { state.bytes.fill(0); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Desktop backup platform retirement failed.');
  })().then(resolve, reject);
  return state.close;
}
