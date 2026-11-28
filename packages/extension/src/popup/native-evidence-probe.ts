/**
 * Evidence endpoints answer 503 NODE_UNAVAILABLE while a transaction is still in the mempool, and a network error
 * cannot tell us anything at all. Both mean "not yet", never "refused". 'pending' is a backend that answered "not
 * yet"; 'unreachable' is no answer, so it does not count as a successful check. Scheduling and presentation only:
 * a ready probe grants nothing, and the native owner still verifies the evidence it reads itself.
 */
export type EvidenceProbe = 'ready' | 'pending' | 'unreachable' | 'refused';
const TRANSIENT_HTTP = new Set([408, 425, 429, 500, 502, 503, 504]);
const UNREACHABLE_CODES = new Set(['BOUNDED_TIMEOUT', 'BOUNDED_TRANSPORT_OR_JSON', 'BOUNDED_BODY_UNAVAILABLE']);
/** Classify one evidence response, or the transport's diagnostic for it. Unknown shapes are unreachable, not refused. */
export function evidenceProbeResult(response: unknown, diagnostic?: string): EvidenceProbe {
  if (diagnostic !== undefined) {
    const http = /^wow-evidence-http-(\d{3})$/.exec(diagnostic);
    if (http) return TRANSIENT_HTTP.has(Number(http[1])) ? 'pending' : 'refused';
    return /^wow-evidence-(http-unknown|timeout|transport-or-json|body-unavailable|unknown|scope-or-transport)$/.test(diagnostic) ? 'unreachable' : 'refused';
  }
  if (!response || typeof response !== 'object') return 'unreachable';
  const row = response as { data?: unknown; error?: unknown; code?: unknown; status?: unknown };
  if (!row.error && row.data) return 'ready';
  if (row.code === 'NODE_UNAVAILABLE') return 'pending';
  if (typeof row.status === 'number') return TRANSIENT_HTTP.has(row.status) ? 'pending' : 'refused';
  if (typeof row.code === 'string' && !UNREACHABLE_CODES.has(row.code)) return 'refused';
  return 'unreachable';
}
/** True for a thrown error that only says the evidence read did not complete. */
export function transientEvidenceError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return depositNotYet(error) || /evidence is unavailable|NODE_UNAVAILABLE|mined transaction height is unknown|\b50[234]\b|network|fetch failed|throttl|timed? ?out/i.test(message);
}
/** The native owner's own "not enough confirmations yet" refusal. It means wait, never fail. */
const NOT_YET = /(WOW|XMR|LTC|BTC) deposit confirmations insufficient|evidence pending/i;
export function depositNotYet(error: unknown): boolean {
  if (error instanceof NativeEvidencePending) return true;
  const row = error && typeof error === 'object' ? error as { cause?: unknown; message?: unknown } : null;
  return typeof row?.cause === 'string' && NOT_YET.test(row.cause) || typeof row?.message === 'string' && NOT_YET.test(row.message);
}
/** Raised by the owner for a read-only observation that is not ready yet. The owner stays open. */
export class NativeEvidencePending extends Error {
  readonly reason = 'evidence-pending';
  constructor() { super('Native evidence pending: confirmations insufficient.'); this.name = 'NativeEvidencePending'; }
}
/** The deposit needs this many confirmations before native verification; the native owner enforces the same floor. */
export const PRIVACY_DEPOSIT_MIN_CONFIRMATIONS = 10;
export interface ProbeOutcome { readonly state: EvidenceProbe; readonly confirmations: number | null }
/** Confirmations in an evidence answer: an explicit count, or tip height minus inclusion height plus one. */
export function evidenceConfirmations(data: unknown): number | null {
  if (!data || typeof data !== 'object') return null;
  const row = data as { confirmations?: unknown; inclusion_height?: unknown; tip_height?: unknown };
  if (Number.isSafeInteger(row.confirmations) && (row.confirmations as number) >= 0) return row.confirmations as number;
  const included = row.inclusion_height, tip = row.tip_height;
  if (!Number.isSafeInteger(included) || !Number.isSafeInteger(tip) || (tip as number) < (included as number)) return null;
  return (tip as number) - (included as number) + 1;
}
import { readSettlementWowEvidence, settlementWowEvidenceFailure, type SettlementTransportScope } from '../../../core/dist/swaps/basicswap/settlement-transport.js';
/** One bounded read of the privacy-coin evidence for `transaction32`, classified. It never throws for "not yet". */
export async function probePrivacyEvidence(scope: SettlementTransportScope, transaction32: string, minConfirmations = PRIVACY_DEPOSIT_MIN_CONFIRMATIONS): Promise<ProbeOutcome> {
  if (!/^[0-9a-f]{64}$/.test(transaction32)) return { state: 'refused', confirmations: null };
  let result: unknown;
  // A throttled request ("Request throttled") fails like any network error: unreachable, never refused.
  try { result = await readSettlementWowEvidence(scope, { transaction: transaction32 }); } catch { return { state: 'unreachable', confirmations: null }; }
  return probeOutcome(result, settlementWowEvidenceFailure(result), minConfirmations);
}
/** A readable answer below the confirmation floor is pending: the native owner would refuse it. */
export function probeOutcome(result: unknown, diagnostic: string | undefined, minConfirmations = PRIVACY_DEPOSIT_MIN_CONFIRMATIONS): ProbeOutcome {
  const state = evidenceProbeResult(result, diagnostic);
  if (state !== 'ready') return { state, confirmations: null };
  const confirmations = evidenceConfirmations((result as { data?: unknown }).data);
  if (confirmations === null || confirmations < minConfirmations) return { state: 'pending', confirmations };
  return { state: 'ready', confirmations };
}
