/** Dedicated, nonchain ordinary Send qualification. No caller-supplied wallet or plan. */
import { runWowOrdinarySendQualification, wowOrdinaryLedgerQualificationFailure } from '../../core/dist/payments/wow-spend-ledger';
import { ensureWasmInit } from '../../extension/src/popup/wasm-init';
import { syntheticWowDestination, finishSyntheticWowSend } from './wow-ordinary-send-bridge';
let attempted = false;
let pending: Promise<unknown> | undefined;
export function startSyntheticWowSend(password: string): void {
  if (attempted || location.protocol !== 'chrome-extension:' || location.host !== chrome.runtime.id
    || location.pathname !== '/recovery.html' || location.search !== '?phase=import' || location.hash)
    throw new Error('Fixed qualification entry unavailable.');
  attempted = true;
  const controller = new AbortController();
  pending = (async () => {
    try { await ensureWasmInit(); return { ok: true as const, result: await runWowOrdinarySendQualification(password, controller.signal) }; }
    catch (error) { return { ok: false as const, refusal: wowOrdinaryLedgerQualificationFailure(error) }; }
    finally { password = ''; controller.abort(); }
  })();
}
export function syntheticWowSendDestination(): string { return syntheticWowDestination(); }
export function completeSyntheticWowSend(): void { finishSyntheticWowSend(); }
export async function syntheticWowSendResult(): Promise<unknown> {
  if (!pending) throw new Error('Fixed qualification entry unavailable.');
  return pending;
}
