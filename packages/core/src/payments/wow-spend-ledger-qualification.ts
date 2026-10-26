/** Build selection only. No wallet, row, producer or runtime activation authority. */
export interface WowLedgerQualificationBuild {
  readonly schema: 1;
  readonly sourceCommit: string;
  readonly walletJavascript32: string;
  readonly walletWasm32: string;
  readonly nativeAdmission32: string;
}
/** Replaced only at this exact compiled identity by the dedicated source-owned builder. */
export const WOW_LEDGER_QUALIFICATION_BUILD: WowLedgerQualificationBuild | null = null;
