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
export const reviewedPrivateC8ReadyHistory: Readonly<PrivateC8ReadyHistory> | null = Object.freeze({"evidenceSha256":"77256b76468c6a45af27e03fb349b6ba5f97b4c81c95c62a0113aa2c831a24ae","refundCaseId":"521a9c482797d6f2145f035f3daa1f7815f1931548fd0128a7bc4d47140e6b6f","unsignedCaseId":"43fe57dffbe454b9d7987b7f971d84173e90550162633fb30441a08ffc97cd43","c8CaseId":"1877d5c382fa8f43d29f3ff1a8c137b029208d719974ee884b5e51d827c0d701","inputReceiptSha256":"dc3aad0b279ae25fb6a74698c717d06fc998a89506214199680b3d1f36c75c2b","fundingOfferWireDigest32":"75190d73430507a3d56b299cc78c888b92a2918330420f9c42f6a1599bb33e33","original":{"originalInputSha256":"e36b4ae01d075e1dff995f2fa2717ad61559a8e34d7dbd69160011a1e0210da0","unsignedLockTxid":"f840cdd0ecbe0d4b8d51cb519f57ae409c8cc6ee5bd254479f00215f7093ee6a","unsignedLockWireSha256":"2b9cad96673b721e78bc229d9b2e232c4b39cc0643668d4b03dddf28665ca0c6"}});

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
