/** Only a separately reviewed Alice build can retain C8 as a third Ready history row. */
import { currentPrivateBrowserCandidatePin } from './native-private-browser-candidate';
import type { NativeRetainedHistory } from '../swaps/basicswap/settlement-backup';

export interface PrivateC8ReadyHistory {
  readonly evidenceSha256: string;
  readonly refundCaseId: string;
  readonly unsignedCaseId: string;
  readonly c8CaseId: string;
  readonly inputReceiptSha256: string;
  /** Selected only after stock returns this case's authenticated offer wire. */
  readonly fundingOfferWireDigest32?: string;
  readonly original: Extract<NativeRetainedHistory,{disposition:'retained-unsigned'}>['original'];
}

// The complete C8 native input identity and its reviewed custody readback are still required.
export const reviewedPrivateC8ReadyHistory: Readonly<PrivateC8ReadyHistory> | null = null;

export function selectedPrivateC8ReadyHistory(fingerprint: string): Readonly<PrivateC8ReadyHistory> | null {
  const reviewed = reviewedPrivateC8ReadyHistory as Readonly<PrivateC8ReadyHistory> | null;
  if (!reviewed) return null;
  const compiled = (import.meta as ImportMeta & {
    __SMIRK_PRIVATE_LTC_RETAINED_HISTORY__?: { evidenceSha256: string; c8InputReceiptSha256?: string };
  }).__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__;
  if (compiled?.evidenceSha256 !== reviewed.evidenceSha256 || compiled.c8InputReceiptSha256 !== reviewed.inputReceiptSha256) return null;
  const pin = currentPrivateBrowserCandidatePin(reviewed.evidenceSha256);
  if (!pin || pin.walletFingerprint !== fingerprint || pin.initial.source.algorithmId !== 'BasicSwap/LTC-WOW/reverse-settlement/v1') return null;
  return reviewed;
}

export function matchesCreatedReadyHistory(rows: readonly NativeRetainedHistory[],
  selected: Readonly<PrivateC8ReadyHistory> | null): boolean {
  if (selected === null) return rows.length === 2 && new Set(rows.map(row => row.disposition)).size === 2;
  if (rows.length !== 3 || new Set(rows.map(row => row.caseId)).size !== 3) return false;
  const refund = rows.find(row => row.caseId === selected.refundCaseId);
  const unsigned = rows.find(row => row.caseId === selected.unsignedCaseId);
  const c8 = rows.find(row => row.caseId === selected.c8CaseId);
  return refund?.disposition === 'confirmed-refund' && unsigned?.disposition === 'retained-unsigned'
    && c8?.disposition === 'retained-unsigned'
    && c8.original.unsignedLockTxid === selected.original.unsignedLockTxid
    && c8.original.unsignedLockWireSha256 === selected.original.unsignedLockWireSha256
    && c8.original.originalInputSha256 === selected.original.originalInputSha256;
}
