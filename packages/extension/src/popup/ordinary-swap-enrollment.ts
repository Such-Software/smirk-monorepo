import { WalletKeystore, type UnlockedWallet } from '@smirk/core';
import { LtcLedgerRefusal } from '@smirk/core';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';

/** Inspect both existing ledgers before the authorized installation changes either one. */
export async function ensureOrdinarySwapEnrollment(owner: WalletKeystore, wallet: UnlockedWallet, current: () => void): Promise<void> {
  current();
  let ltcMissing = false;
  const ltc = await owner.beginLtcSpend(wallet);
  try { current(); ltc.assertCurrent(); ltcMissing = ltc.mode === 'legacy'; }
  finally { await ltc.close(); }
  current();
  let wowMissing = false;
  try {
    const wow = await owner.beginWowSpend(wallet);
    try { current(); wow.assertCurrent(); if (wow.mode !== 'ledger') throw new WowLedgerRefusal('ledger_enrollment_required'); }
    finally { await wow.close(); }
  } catch (error) {
    if (error instanceof WowLedgerRefusal && error.cause === 'ledger_enrollment_required') wowMissing = true;
    else throw error;
  }
  current();
  if (ltcMissing) { await owner.installLtcSpendLedger(wallet); current(); }
  if (wowMissing) { await owner.installWowSpendLedger(wallet); current(); }
  const openedLtc = await owner.beginLtcSpend(wallet);
  try { current(); openedLtc.assertCurrent(); if (openedLtc.mode !== 'ledger') throw new LtcLedgerRefusal('ledger_enrollment_required'); }
  finally { await openedLtc.close(); }
  current();
  const openedWow = await owner.beginWowSpend(wallet);
  try { current(); openedWow.assertCurrent(); if (openedWow.mode !== 'ledger') throw new WowLedgerRefusal('ledger_enrollment_required'); }
  finally { await openedWow.close(); }
  current();
}
