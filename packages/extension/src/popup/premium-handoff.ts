/**
 * Paying a premium invoice from this wallet: hand one of the invoice's
 * on-chain destinations to Send.
 *
 * The processor's checkout page offers "pay in wallet", which opens a
 * `bitcoin:` link; nothing claims that link for Smirk, so a buyer already in
 * the wallet ended up copying the address by hand. The backend now lists the
 * invoice's chain destinations, and this opens Send on Compose with the coin,
 * address and exact amount filled in, in one store update (send-handoff.ts).
 */
import type { SessionStateStore, WalletPayOption, WizardState } from '@smirk/core';
import { openSendOnDraft, type SendHandoff } from './send-handoff';

/** Send's Compose step: the coin and the recipient are already chosen. */
const SEND_COMPOSE_STEP = 2;

/** The Send wizard state that pays `option`: Compose, with nothing left from an earlier draft. */
export function premiumPaymentDraft(option: WalletPayOption, now: number = Date.now()): WizardState {
  return {
    step: SEND_COMPOSE_STEP,
    startedAt: now,
    fields: {
      fromAssetId: option.assetId,
      toAddress: option.address,
      amountText: option.amount,
    },
  };
}

/**
 * Open Send on `option`. A Send draft in progress is replaced only when
 * `confirmReplace` agrees, and a Grin payment waiting for its reply never is.
 */
export function openPremiumPaymentInSend(
  store: SessionStateStore,
  option: WalletPayOption,
  confirmReplace: (question: string) => boolean | Promise<boolean>,
  assertCurrent: () => void = () => {},
): Promise<SendHandoff> {
  return openSendOnDraft(store, premiumPaymentDraft(option), 'this premium payment', confirmReplace, assertCurrent);
}
