/** Diagnostic projection only. These labels never grant settlement authority. */
import type { ApiResponse } from '../../api/client';
const sourceCodes = Object.freeze({
  BOUNDED_TIMEOUT: 'timeout', BOUNDED_ABORTED: 'aborted', BOUNDED_AUTHORITY_CHANGED: 'authority-changed',
  BOUNDED_BODY_LIMIT: 'body-limit', BOUNDED_BODY_UNAVAILABLE: 'body-unavailable',
  BOUNDED_TRANSPORT_OR_JSON: 'transport-or-json', BOUNDED_INVALID_OPTIONS: 'transport-options',
  WOW_SOURCE_REQUEST: 'request', WOW_SOURCE_SCHEMA: 'schema', WOW_SOURCE_TRANSPORT: 'transport-required',
} as const);
export type WowEvidenceDiagnostic = `wow-evidence-${typeof sourceCodes[keyof typeof sourceCodes]}` |
  `wow-evidence-proof-${typeof proofCauses[keyof typeof proofCauses]}` | `wow-evidence-http-${number}` |
  'wow-evidence-http-unknown' | 'wow-evidence-unknown' | 'wow-evidence-api-unavailable' |
  'wow-evidence-untracked-io' | 'wow-evidence-scope-or-transport' | 'wow-evidence-ring-real-index';
export function wowEvidenceResponseDiagnostic(response: ApiResponse<unknown>): WowEvidenceDiagnostic {
  if (response.code === 'BOUNDED_HTTP_ERROR') return typeof response.status === 'number' && Number.isInteger(response.status) && response.status >= 100 && response.status <= 599
    ? `wow-evidence-http-${response.status}` : 'wow-evidence-http-unknown';
  return `wow-evidence-${response.code && Object.hasOwn(sourceCodes, response.code) ? sourceCodes[response.code as keyof typeof sourceCodes] : 'unknown'}`;
}
const proofCauses = Object.freeze({
  'WOW evidence bounds': 'bounds', 'WOW evidence malformed': 'malformed', 'WOW evidence unsupported': 'unsupported',
  'WOW evidence binding differs': 'binding', 'WOW output ownership differs': 'ownership',
  'WOW output amount differs': 'amount', 'WOW output immature': 'immature',
  'WOW deposit confirmations insufficient': 'deposit-confirmations', 'WOW ring output locked': 'ring-locked',
  'WOW ring output confirmations insufficient': 'ring-young', 'WOW ring output keys duplicate': 'ring-duplicate-keys',
  'WOW source reorg': 'reorg', 'WOW evidence unknown': 'unknown',
} as const);
/** Only the native fixed Refused shape and fixed proof labels are projected; no arbitrary error text. */
export function wowEvidenceNativeDiagnostic(error: unknown): WowEvidenceDiagnostic | undefined {
  try {
    if (!error || typeof error !== 'object') return;
    const keys = ['schema', 'kind', 'cause', 'operation', 'notWritten'];
    if (Object.keys(error).some(key => !keys.includes(key))) return;
    const values = keys.map(key => Object.getOwnPropertyDescriptor(error, key));
    if (values.some(value => !value || !('value' in value))) return;
    const [schema, kind, cause, operation, notWritten] = values.map(value => value!.value);
    if (schema !== 1 || kind !== 'Refused' || typeof cause !== 'string' || !Object.hasOwn(proofCauses, cause) ||
        typeof operation !== 'bigint' || operation !== 0n || notWritten !== null) return;
    return `wow-evidence-proof-${proofCauses[cause as keyof typeof proofCauses]}`;
  } catch { return; }
}
