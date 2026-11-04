/** Private desktop enrollment reference. It carries public identity only. */
import { invoke } from '@tauri-apps/api/core';
export { assertNativeFirstLeaderStorage } from './chrome-shim';
export const FIRST_ORIGINAL_LEADER_SURFACE = 'desktop' as const;

type Binding = Readonly<{ walletFingerprint: string; encryptedHeaderDigest: string }>;
type State = { opaqueLease: string; signal: AbortSignal; aborted: () => void; pending: Set<Promise<unknown>>; closed: boolean; closing?: Promise<void> };
const states = new WeakMap<object, State>();
const command = (name: string) => `plugin:native-first-leader|${name}`;
let retirement: Promise<void> | null = null;

function stateFor(reference: object): State {
  const state = states.get(reference);
  if (!state) throw new Error('Desktop enrollment reference is unknown.');
  return state;
}

/** The native host compares this binding to its compiled case and loaded store. */
export async function beginNativeFirstLeaderEnrollment(binding: Binding, signal: AbortSignal): Promise<object> {
  if (!binding || !/^[0-9a-f]{64}$/.test(binding.walletFingerprint)
      || !/^[0-9a-f]{64}$/.test(binding.encryptedHeaderDigest)
      || !(signal instanceof AbortSignal) || signal.aborted) {
    throw new Error('Desktop enrollment input is invalid or canceled.');
  }
  if (retirement) await retirement;
  if (signal.aborted) throw new Error('Desktop enrollment canceled before native begin.');
  const response = await invoke<{ opaqueLease: string }>(command('begin_enrollment'), { binding: { ...binding } });
  if (!response || !/^[0-9a-f]{64}$/.test(response.opaqueLease)) {
    throw new Error('Desktop enrollment lease is invalid.');
  }
  const reference = Object.freeze({});
  const state: State = {
    opaqueLease: response.opaqueLease, signal, pending: new Set(), closed: false,
    aborted: () => { void closeNativeFirstLeaderEnrollment(reference).catch(() => {}); },
  };
  states.set(reference, state);
  try { signal.addEventListener('abort', state.aborted, { once: true }); }
  catch (error) {
    try { await closeNativeFirstLeaderEnrollment(reference); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Desktop enrollment setup retirement failed.'); }
    throw error;
  }
  if (signal.aborted) {
    await closeNativeFirstLeaderEnrollment(reference);
    throw new Error('Desktop enrollment canceled before lease delivery.');
  }
  return reference;
}

export async function checkNativeFirstLeaderEnrollment(reference: object): Promise<void> {
  const state = stateFor(reference);
  if (state.closed || state.signal.aborted) throw new Error('Desktop enrollment lease is closed.');
  const work = invoke<boolean>(command('check_enrollment'), { opaqueLease: state.opaqueLease });
  state.pending.add(work);
  let caught = false;
  let failure: unknown;
  try {
    if (await work !== true || state.closed || state.signal.aborted) throw new Error('Desktop enrollment lease is no longer current.');
  } catch (error) {
    caught = true;
    failure = error;
  } finally {
    state.pending.delete(work);
  }
  if (caught) {
    try { await closeNativeFirstLeaderEnrollment(reference); }
    catch (cleanup) { throw new AggregateError([failure, cleanup], 'Desktop enrollment check retirement failed.'); }
    throw failure;
  }
}

export function closeNativeFirstLeaderEnrollment(reference: object): Promise<void> {
  const state = stateFor(reference);
  if (state.closing) return state.closing;
  state.closed = true;
  let detachFailure: unknown;
  try { state.signal.removeEventListener('abort', state.aborted); }
  catch (error) { detachFailure = error; }
  state.closing = (async () => {
    const failures: unknown[] = [];
    if (detachFailure) failures.push(detachFailure);
    try { await invoke(command('close_enrollment'), { opaqueLease: state.opaqueLease }); }
    catch (error) { failures.push(error); }
    await Promise.allSettled([...state.pending]);
    state.opaqueLease = '';
    if (failures.length) throw new AggregateError(failures, 'Desktop enrollment retirement failed.');
  })();
  retirement = state.closing;
  return state.closing;
}
