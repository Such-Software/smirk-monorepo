import { WalletKeystore, LEGACY_NATIVE_CHAIN_PAIR,type NativeChainPair,type UnlockedWallet } from '@smirk/core';
import { LtcLedgerRefusal } from '@smirk/core';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';

/** Inspect both existing ledgers before the authorized installation changes either one. */
export async function ensureOrdinarySwapEnrollment(owner: WalletKeystore, wallet: UnlockedWallet, current: () => void,pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR): Promise<void> {
  current();
  let ltcMissing = false;
  const ltc = await owner.beginUtxoSpend(wallet,pair.utxo);
  try { current(); ltc.assertCurrent(); ltcMissing = ltc.mode === 'legacy'; }
  finally { await ltc.close(); }
  current();
  let wowMissing = false;
  try {
    const wow = await owner.beginPrivacySpend(wallet,pair.privacy);
    try { current(); wow.assertCurrent(); if (wow.mode !== 'ledger') throw new WowLedgerRefusal('ledger_enrollment_required'); }
    finally { await wow.close(); }
  } catch (error) {
    if (error instanceof WowLedgerRefusal && error.cause === 'ledger_enrollment_required') wowMissing = true;
    else throw error;
  }
  current();
  if (ltcMissing) { await owner.installUtxoSpendLedger(wallet,pair.utxo); current(); }
  if (wowMissing) { await owner.installPrivacySpendLedger(wallet,pair.privacy); current(); }
  const openedLtc = await owner.beginUtxoSpend(wallet,pair.utxo);
  try { current(); openedLtc.assertCurrent(); if (openedLtc.mode !== 'ledger') throw new LtcLedgerRefusal('ledger_enrollment_required'); }
  finally { await openedLtc.close(); }
  current();
  const openedWow = await owner.beginPrivacySpend(wallet,pair.privacy);
  try { current(); openedWow.assertCurrent(); if (openedWow.mode !== 'ledger') throw new WowLedgerRefusal('ledger_enrollment_required'); }
  finally { await openedWow.close(); }
  current();
}
