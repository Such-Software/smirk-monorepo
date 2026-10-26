/** Dedicated synthetic nonchain persistence entry. No ordinary send or transport authority. */
import { createWowOrdinaryLedgerQualification, resumeWowOrdinaryLedgerQualification,
  wowOrdinaryLedgerQualificationFailure, type WowLedgerQualificationAssociation } from '../../core/dist/payments/wow-spend-ledger';
import { ensureWasmInit } from '../../extension/src/popup/wasm-init';
let attempted = false;
function claim(phase: 'import' | 'verify'): AbortController {
  if (attempted || location.protocol !== 'chrome-extension:' || location.host !== chrome.runtime.id
    || location.pathname !== '/recovery.html' || location.search !== '?phase=' + phase || location.hash)
    throw new Error('Fixed qualification entry unavailable.');
  attempted = true;
  return new AbortController();
}
export async function createWowOrdinaryLedger(password: string) {
  const controller = claim('import');
  try { await ensureWasmInit(); return { ok: true as const, result: await createWowOrdinaryLedgerQualification(password, controller.signal) }; }
  catch (error) { return { ok: false as const, refusal: wowOrdinaryLedgerQualificationFailure(error) }; }
  finally { controller.abort(); }
}
export async function resumeWowOrdinaryLedger(password: string, expected: WowLedgerQualificationAssociation) {
  const controller = claim('verify');
  try { await ensureWasmInit(); return { ok: true as const, result: await resumeWowOrdinaryLedgerQualification(password, expected, controller.signal) }; }
  catch (error) { return { ok: false as const, refusal: wowOrdinaryLedgerQualificationFailure(error) }; }
  finally { controller.abort(); }
}
