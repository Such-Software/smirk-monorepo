/** Dedicated, nonchain ordinary Send qualification. No caller-supplied wallet or plan. */
import { runWowOrdinarySendQualification, wowOrdinaryLedgerQualificationFailure, wowOrdinarySendQualificationStage } from '../../core/dist/payments/wow-spend-ledger';
import { ensureWasmInit } from '../../extension/src/popup/wasm-init';
import { syntheticWowDestination, finishSyntheticWowSend, syntheticWowBridgeStage } from './wow-ordinary-send-bridge';
let attempted = false;
let pending: Promise<unknown> | undefined;
function syntheticWowFailure(error: unknown, step: string) {
  const errorClass = error instanceof AggregateError ? 'AggregateError' : error instanceof ReferenceError ? 'ReferenceError'
    : error instanceof TypeError ? 'TypeError' : error instanceof SyntaxError ? 'SyntaxError' : error instanceof Error ? 'Error' : 'unknown';
  let wasmCause: string | null = null, nestedCauses: string[] = [];
  try {
    if (error && typeof error === 'object') {
      const field = Object.getOwnPropertyDescriptor(error, 'cause');
      if (step === 'wasm-init' && field && 'value' in field && typeof field.value === 'string'
        && ['timeout','response','bounds','body','length','transport','retirement'].includes(field.value)) wasmCause = field.value;
      const nested = Object.getOwnPropertyDescriptor(error, 'errors');
      if (nested && 'value' in nested && Array.isArray(nested.value)) {
        const fields = Object.getOwnPropertyDescriptors(nested.value) as Record<string, PropertyDescriptor>, length = fields.length?.value;
        if (Number.isSafeInteger(length) && length >= 0 && length <= 4 && Reflect.ownKeys(fields).length === length + 1
          && Array.from({ length }, (_, i) => fields[String(i)]).every(field => field && 'value' in field))
          nestedCauses = Array.from({ length }, (_, i) => wowOrdinaryLedgerQualificationFailure(fields[String(i)]!.value).cause);
      }
    }
  } catch { /* Unknown diagnostic values stay withheld. */ }
  return { ok: false as const, refusal: wowOrdinaryLedgerQualificationFailure(error), diagnostic: {
    step, ownerStage: wowOrdinarySendQualificationStage(), bridgeStage: syntheticWowBridgeStage(), errorClass, wasmCause, nestedCauses } };
}
export function startSyntheticWowSend(password: string): void {
  if (attempted || location.protocol !== 'chrome-extension:' || location.host !== chrome.runtime.id
    || location.pathname !== '/recovery.html' || location.search !== '?phase=import' || location.hash)
    throw new Error('Fixed qualification entry unavailable.');
  attempted = true;
  const controller = new AbortController();
  pending = (async () => {
    let step = 'wasm-init';
    try { await ensureWasmInit(); step = 'owner'; return { ok: true as const, result: await runWowOrdinarySendQualification(password, controller.signal) }; }
    catch (error) { return syntheticWowFailure(error, step); }
    finally { password = ''; controller.abort(); }
  })();
}
export function syntheticWowSendDestination(): string { return syntheticWowDestination(); }
export function completeSyntheticWowSend(): void { finishSyntheticWowSend(); }
export async function syntheticWowSendResult(): Promise<unknown> {
  if (!pending) throw new Error('Fixed qualification entry unavailable.');
  return pending;
}
