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
  return /evidence is unavailable|NODE_UNAVAILABLE|mined transaction height is unknown|\b50[234]\b|network|fetch failed|timed? ?out/i.test(message);
}
import { readSettlementWowEvidence, settlementWowEvidenceFailure, type SettlementTransportScope } from '../../../core/dist/swaps/basicswap/settlement-transport.js';
/** One bounded read of the privacy-coin evidence for `transaction32`, classified. It never throws for "not yet". */
export async function probePrivacyEvidence(scope: SettlementTransportScope, transaction32: string): Promise<EvidenceProbe> {
  if (!/^[0-9a-f]{64}$/.test(transaction32)) return 'refused';
  let result: unknown;
  try { result = await readSettlementWowEvidence(scope, { transaction: transaction32 }); } catch { return 'unreachable'; }
  return evidenceProbeResult(result, settlementWowEvidenceFailure(result));
}
