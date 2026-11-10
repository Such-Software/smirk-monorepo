/** Public evidence only. All amounts are canonical unsigned atomic-unit strings.
 * No refund, terminal status or unused fee releases a reservation. No method
 * authorizes broadcasting. The financial lane remains closed until an independent
 * durable sender reconciles intents and enforces this evidence before funding.
 *
 * Owner-controlled POSIX filesystem required. Create only a new directory; open
 * requires retained state and an exact expected scope. A dead process lease has
 * no automatic takeover. Filesystem backups, clones, rollback and hostile owners
 * are not fenced by this ledger and need a separately reviewed recovery contract.
 */
export type BudgetAsset = 'LTC' | 'WOW';
export interface CampaignScope {
  readonly campaignId: string;
  readonly reviewDigest: string;
  readonly network: 'mainnet';
  readonly caps: Readonly<Record<BudgetAsset, string>>;
}
export interface FundingIntent {
  readonly intentId: string;
  readonly caseId: string;
  readonly asset: BudgetAsset;
  readonly amount: string;
  readonly maxSourceFee: string;
  /** Logical public wallet scope, never credentials or wallet contents. */
  readonly sourceWalletScope: string;
  /** Logical public backend selector, never a credential-bearing URL. */
  readonly backend: string;
  /** Public destination identity only; no arbitrary metadata. */
  readonly targetIdentity: string;
}
export interface PublicReservation {
  readonly intent: FundingIntent;
  /** Observed caller report only, never broadcast or confirmation evidence. */
  readonly reportedTransactionId: string | null;
}
export interface ReservationEvidence {
  readonly status: 'reserved' | 'reconcile_only';
  readonly reservationPersisted: true;
  readonly reconciliationRequired: boolean;
  readonly sendPermission: false;
  readonly budgetEvidenceOnly: true;
  readonly chainConfirmation: 'unknown';
  readonly reservation: PublicReservation;
  readonly cumulativeReserved: Readonly<Record<BudgetAsset, string>>;
}
export interface CampaignSnapshot {
  readonly version: 1;
  readonly campaign: CampaignScope;
  readonly reservations: readonly PublicReservation[];
  readonly cumulativeReserved: Readonly<Record<BudgetAsset, string>>;
  readonly sendPermission: false;
  readonly chainConfirmation: 'unknown';
}
export class MainnetBudgetError extends Error {
  readonly code: string;
  constructor(code: string);
}
export class MainnetCampaignBudget {
  private constructor();
  static create(directory: string, scope: CampaignScope): MainnetCampaignBudget;
  static open(directory: string, expectedScope: CampaignScope): MainnetCampaignBudget;
  /** Persists before acknowledgement. Every existing ID is reconciliation only. */
  reserve(intent: FundingIntent): ReservationEvidence;
  /** One checkpoint for the entire batch; existing IDs are reconciliation only. */
  reserveBatch(intents: readonly FundingIntent[]): Omit<ReservationEvidence, 'reservation'> & { readonly reservations: readonly PublicReservation[] };
  recordReportedTransaction(intentId: string, publicTxid: string): ReservationEvidence;
  snapshot(): CampaignSnapshot;
  /** Storage faults revoke operations but retain the lease until this explicit
   * retirement. Releases only this process's matching lease, never reservations. */
  close(): void;
}
