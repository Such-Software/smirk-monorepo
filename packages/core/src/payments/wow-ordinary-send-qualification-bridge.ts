/** A dedicated synthetic build replaces this closed bridge. It grants no runtime authority. */
import type { LwsRandomOutput, LwsUnspentOutput } from '../chain/types';
import type { UnlockedWallet, WalletKeystore } from '../keystore';

export interface WowOrdinarySendQualificationBridge {
  readonly owner: () => WalletKeystore;
  readonly run: (wallet: UnlockedWallet, outputs: readonly LwsUnspentOutput[], decoys: readonly LwsRandomOutput[], signal: AbortSignal) => Promise<Readonly<{
    inputCount: number; randomRequests: readonly number[]; submissionCount: number; nativeParsed: boolean;
    amountAtomic: string; feeAtomic: string; txid32: string; journalReadback: boolean;
  }>>;
}
export const WOW_ORDINARY_SEND_QUALIFICATION_BRIDGE: (() => Promise<WowOrdinarySendQualificationBridge>) | null = null;
