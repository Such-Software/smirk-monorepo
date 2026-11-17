/** Fixed Node owner of the existing outbox. It cannot sign or broadcast. */
import { FundingOutbox, FundingOutboxError, fundingPolicySha256, type FundingOutboxPolicy } from '../basicswap-funding-outbox';
import { decodeFundingBridgeRequest, FundingBridgeRefusal } from './controlled-browser-funding-wire';

interface Frame { url(): string; }
interface Page { mainFrame(): Frame; }
export interface FundingBridgeSource { page: Page; frame: Frame; }
export interface FundingBridgeOwner {
  readonly page: Page;
  readonly popupUrl: string;
  readonly policy: FundingOutboxPolicy;
  readonly outbox: FundingOutbox;
  /** Existing Node custody/source/deadline owner, not caller-provided clearance. */
  readonly assertCurrent: () => void;
}
/** Caller remains responsible for the original profile and positive retirement.
 * Revocation never closes a book, outbox, profile or lease. */
export function fixedBrowserFundingBridge(owner: FundingBridgeOwner) {
  if (!(owner.outbox instanceof FundingOutbox) || !/^chrome-extension:\/\/[a-p]{32}\/(?:popup|controlled-stock-funding)\.html$/.test(owner.popupUrl))
    throw new FundingBridgeRefusal('bridge_owner_scope');
  const page = owner.page, frame = page.mainFrame(), popupUrl = owner.popupUrl, outbox = owner.outbox;
  const assertCurrent = owner.assertCurrent, policySha256 = fundingPolicySha256(owner.policy);
  const operationIds = new Set(owner.policy.operations.map(operation => operation.review.operationId));
  let revoked = false, retired = false, inFlight = false;
  function identity(source: FundingBridgeSource) {
    if (retired || source.page !== page || source.frame !== frame || page.mainFrame() !== frame || frame.url() !== popupUrl)
      throw new FundingBridgeRefusal('bridge_original_frame_required');
    if (outbox.inspect().policySha256 !== policySha256) throw new FundingBridgeRefusal('bridge_outbox_changed');
  }
  return Object.freeze({
    async dispatch(source: FundingBridgeSource, raw: unknown) {
      try {
        const request = decodeFundingBridgeRequest(raw); identity(source);
        const operationId = request.payload?.review?.operationId;
        if (!operationIds.has(operationId)) throw new FundingBridgeRefusal('bridge_operation_scope');
        if (inFlight) throw new FundingBridgeRefusal('bridge_call_in_flight');
        // Immutable outcome recording can finish after expiry or revocation.
        // It grants no new signing, submission, input or budget authority.
        if (request.operation !== 'outcome') {
          if (revoked) throw new FundingBridgeRefusal('bridge_revoked');
          assertCurrent();
        }
        inFlight = true;
        try {
          const result = request.operation === 'admit' ? await outbox.admit(request.payload)
            : request.operation === 'fee-plan' ? await outbox.authorizeFeePlan(request.payload,request.plan)
            : request.operation === 'prepare' ? await outbox.prepare(request.payload)
              : await outbox.recordOutcome(request.payload, request.outcome);
          identity(source);
          if (request.operation !== 'outcome') {
            if (revoked) throw new FundingBridgeRefusal('bridge_revoked');
            assertCurrent();
          }
          return { ok: true as const, value: result };
        } finally { inFlight = false; }
      } catch (error) {
        const cause = error instanceof FundingBridgeRefusal || error instanceof FundingOutboxError ? error.code : 'bridge_owner_unknown';
        return { ok: false as const, cause };
      }
    },
    revoke() { revoked = true; },
    /** Only the owning browser's positive terminal readback may select this. */
    retired() { retired = true; revoked = true; },
  });
}
