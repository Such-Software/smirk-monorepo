/** Open the current wallet's WOW admission, with explicit first-use enrollment. */
import { api, BACKEND_CONFIG_KEY, chainProviders, smirkBackendBinding, WalletKeystore, type UnlockedWallet,type NativePrivacyAsset } from '@smirk/core';
import { assertPrivacySpendAdmission, WowLedgerRefusal, type WowSpendAdmission } from '@smirk/core/internal/wallet-authority';
import { lwsProviderGeneration } from '@smirk/core/internal/wallet-authority';
import { authorizePrivacyLedgerEnrollment, assertOperationSession } from './operation-auth';
import { storage, walletKeystore } from './singletons';

export class WowEnrollmentConfirmationRefusal extends Error {
  constructor(cause: unknown,asset:NativePrivacyAsset='wow') { super(`${asset.toUpperCase()} payment setup was not confirmed. No payment was sent.`, { cause }); }
}

/** Missing state is installed only after a fresh password confirmation. Existing or uncertain state is never replaced. */
export function enterOrdinaryWowSpend(wallet:UnlockedWallet,cancelSignal?:AbortSignal):Promise<WowSpendAdmission> {
 return enterOrdinaryPrivacySpend(wallet,'wow',cancelSignal);
}
export async function enterOrdinaryPrivacySpend(wallet: UnlockedWallet, asset:NativePrivacyAsset, cancelSignal?: AbortSignal): Promise<WowSpendAdmission> {
  if(asset!=='wow'&&asset!=='xmr')throw new Error('Unsupported payment asset.');
  assertOperationSession(wallet);
  const walletSignal = walletKeystore.captureSessionSignal(wallet), generation = walletKeystore.captureSessionGeneration();
  const source = new AbortController(), signal = AbortSignal.any([walletSignal, source.signal, ...(cancelSignal ? [cancelSignal] : [])]);
  const gate = WalletKeystore.privacySpendGateFor(wallet,asset), provider = chainProviders.lws(asset);
  const epoch = lwsProviderGeneration(chainProviders, asset), binding = smirkBackendBinding(provider);
  const apiGeneration = api.getBackendGeneration(), url = api.getBaseUrl(), dialect = api.getWalletApiStyle();
  const methods = [provider.listOutputs, provider.getRandomOutputs, provider.broadcast, provider.getHistory];
  const apiMethods = [api.getUnspentOuts, api.getRandomOuts, api.submitLwsTx, api.getPrivacyEvidence, api.getLwsHistory, api.request];
  let revoked = false, release = () => {}, admission: WowSpendAdmission | undefined;
  const current = () => {
    assertOperationSession(wallet);
    if (revoked || signal.aborted || walletKeystore.captureSessionSignal(wallet) !== walletSignal || walletKeystore.captureSessionGeneration() !== generation
      || WalletKeystore.privacySpendGateFor(wallet,asset) !== gate || chainProviders.lws(asset) !== provider || lwsProviderGeneration(chainProviders, asset) !== epoch
      || epoch === undefined || provider.asset !== asset || binding?.client !== api || binding.asset !== asset || smirkBackendBinding(provider) !== binding
      || api.getBackendGeneration() !== apiGeneration || api.getBaseUrl() !== url || api.getWalletApiStyle() !== dialect
      || methods.some((method, index) => method !== [provider.listOutputs, provider.getRandomOutputs, provider.broadcast, provider.getHistory][index])
      || apiMethods.some((method, index) => method !== [api.getUnspentOuts, api.getRandomOuts, api.submitLwsTx, api.getPrivacyEvidence, api.getLwsHistory, api.request][index]))
      throw new WowLedgerRefusal('routing_changed');
  };
  try {
    release = storage.subscribe(key => { if (key === BACKEND_CONFIG_KEY) { revoked = true; source.abort(); } });
    current();
    try { admission = await gate.enter(wallet, signal); }
    catch (error) {
      current();
      if (!(error instanceof WowLedgerRefusal) || error.cause !== 'ledger_enrollment_required') throw error;
      try { await authorizePrivacyLedgerEnrollment(wallet,asset,signal); }
      catch (error) { current(); throw new WowEnrollmentConfirmationRefusal(error,asset); }
      current();
      await walletKeystore.installPrivacySpendLedger(wallet,asset,signal); current();
      admission = await gate.enter(wallet, signal);
      current();
      if (admission.mode !== 'ledger') throw new WowLedgerRefusal('ledger_enrollment_required');
    }
    current();
    assertPrivacySpendAdmission(admission,wallet,asset);
    const unsubscribe = release; release = () => {}; unsubscribe();
    return admission;
  } catch (error) {
    source.abort();
    const cleanup: unknown[] = [];
    try { release(); } catch (failure) { cleanup.push(failure); }
    try { await admission?.close(); } catch (failure) { cleanup.push(failure); }
    if (cleanup.length) throw new AggregateError([error, ...cleanup], `${asset.toUpperCase()} enrollment and retirement failed.`);
    throw error;
  }
}
