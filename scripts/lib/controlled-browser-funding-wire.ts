/** Private bounded IPC for the existing controlled sink. No keys or auth tokens. */
import type { DurableSendSink, PreparedSend, SendAdmissionContext, ControlledFeePlan } from '../../packages/core/src/payments/send-broadcast-checkpoint';

export const FUNDING_BRIDGE_NAME = '__smirkControlledFundingSinkV1';
export const FUNDING_BRIDGE_MAX_BYTES = 4 * 1024 * 1024 + 128 * 1024;
export type FundingBridgeRequest =
  | { schema: 1; operation: 'admit'; payload: SendAdmissionContext }
  | { schema: 1; operation: 'fee-plan'; payload: SendAdmissionContext; plan: ControlledFeePlan }
  | { schema: 1; operation: 'prepare'; payload: PreparedSend }
  | { schema: 1; operation: 'outcome'; payload: PreparedSend; outcome: 'submitted' | 'unknown' };
export class FundingBridgeRefusal extends Error {
  constructor(readonly code: string) { super(code); this.name = 'FundingBridgeRefusal'; }
}
export function fundingBridgeCanonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(fundingBridgeCanonical).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + fundingBridgeCanonical((value as Record<string, unknown>)[key])).join(',') + '}';
  return JSON.stringify(value);
}
export function decodeFundingBridgeRequest(raw: unknown): FundingBridgeRequest {
  if (typeof raw !== 'string' || raw.length > FUNDING_BRIDGE_MAX_BYTES || new TextEncoder().encode(raw).length > FUNDING_BRIDGE_MAX_BYTES) throw new FundingBridgeRefusal('bridge_message_bound');
  let value: FundingBridgeRequest;
  try { value = JSON.parse(raw); } catch { throw new FundingBridgeRefusal('bridge_message_json'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schema !== 1
    || !['admit', 'fee-plan', 'prepare', 'outcome'].includes(value.operation)
    || !value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)) throw new FundingBridgeRefusal('bridge_message_scope');
  const expected = value.operation === 'outcome' ? ['operation', 'outcome', 'payload', 'schema'] : value.operation === 'fee-plan' ? ['operation','payload','plan','schema'] : ['operation', 'payload', 'schema'];
  if (Object.keys(value).sort().join('|') !== expected.join('|')
    || value.operation === 'outcome' && !['submitted', 'unknown'].includes(value.outcome)) throw new FundingBridgeRefusal('bridge_message_scope');
  try { if (fundingBridgeCanonical(value) !== raw) throw new FundingBridgeRefusal('bridge_message_noncanonical'); }
  catch (error) { if (error instanceof FundingBridgeRefusal) throw error; throw new FundingBridgeRefusal('bridge_message_structure'); }
  return value;
}
/** The transport is the one source-installed binding on the original owned page. */
export function browserFundingSink(invoke: (message: string) => Promise<unknown>): DurableSendSink {
  async function call(request: FundingBridgeRequest): Promise<any> {
    const raw = fundingBridgeCanonical(request); decodeFundingBridgeRequest(raw);
    const value = await invoke(raw) as { ok?: unknown; value?: unknown; cause?: unknown } | null;
    if (!value || value.ok !== true) throw new FundingBridgeRefusal('bridge_durable_ack_refused');
    return value.value;
  }
  return Object.freeze({
    admit: (payload: SendAdmissionContext) => call({ schema: 1, operation: 'admit', payload }),
    authorizeFeePlan: (payload: SendAdmissionContext, plan: ControlledFeePlan) => call({schema:1,operation:'fee-plan',payload,plan}),
    prepare: (payload: PreparedSend) => call({ schema: 1, operation: 'prepare', payload }),
    recordOutcome: (payload: PreparedSend, outcome: 'submitted' | 'unknown') => call({ schema: 1, operation: 'outcome', payload, outcome }),
  });
}
