/** Open the current wallet's WOW admission, with explicit first-use enrollment. */
import { api, BACKEND_CONFIG_KEY, chainProviders, smirkBackendBinding, WalletKeystore, type UnlockedWallet } from '@smirk/core';
import { WowLedgerRefusal, type WowSpendAdmission } from '@smirk/core/internal/wallet-authority';
import { lwsProviderGeneration } from '@smirk/core/internal/wallet-authority';
import { authorizeWowLedgerEnrollment, assertOperationSession } from './operation-auth';
import { storage, walletKeystore } from './singletons';

export class WowEnrollmentConfirmationRefusal extends Error {
  constructor(cause: unknown) { super('WOW payment setup was not confirmed. No payment was sent.', { cause }); }
}

/** Missing state is installed only after a fresh password confirmation. Existing or uncertain state is never replaced. */
export async function enterOrdinaryWowSpend(wallet: UnlockedWallet, cancelSignal?: AbortSignal): Promise<WowSpendAdmission> {
  assertOperationSession(wallet);
  const walletSignal = walletKeystore.captureSessionSignal(wallet), generation = walletKeystore.captureSessionGeneration();
  const source = new AbortController(), signal = AbortSignal.any([walletSignal, source.signal, ...(cancelSignal ? [cancelSignal] : [])]);
  const gate = WalletKeystore.wowSpendGateFor(wallet), provider = chainProviders.lws('wow');
  const epoch = lwsProviderGeneration(chainProviders, 'wow'), binding = smirkBackendBinding(provider);
  const apiGeneration = api.getBackendGeneration(), url = api.getBaseUrl(), dialect = api.getWalletApiStyle();
  const methods = [provider.listOutputs, provider.getRandomOutputs, provider.broadcast, provider.getHistory];
  const apiMethods = [api.getUnspentOuts, api.getRandomOuts, api.submitLwsTx, api.getWowEvidence, api.getLwsHistory, api.request];
  let revoked = false, release = () => {}, admission: WowSpendAdmission | undefined;
  const current = () => {
    assertOperationSession(wallet);
    if (revoked || signal.aborted || walletKeystore.captureSessionSignal(wallet) !== walletSignal || walletKeystore.captureSessionGeneration() !== generation
      || WalletKeystore.wowSpendGateFor(wallet) !== gate || chainProviders.lws('wow') !== provider || lwsProviderGeneration(chainProviders, 'wow') !== epoch
      || epoch === undefined || provider.asset !== 'wow' || binding?.client !== api || binding.asset !== 'wow' || smirkBackendBinding(provider) !== binding
      || api.getBackendGeneration() !== apiGeneration || api.getBaseUrl() !== url || api.getWalletApiStyle() !== dialect
      || methods.some((method, index) => method !== [provider.listOutputs, provider.getRandomOutputs, provider.broadcast, provider.getHistory][index])
      || apiMethods.some((method, index) => method !== [api.getUnspentOuts, api.getRandomOuts, api.submitLwsTx, api.getWowEvidence, api.getLwsHistory, api.request][index]))
      throw new WowLedgerRefusal('routing_changed');
  };
  try {
    release = storage.subscribe(key => { if (key === BACKEND_CONFIG_KEY) { revoked = true; source.abort(); } });
    current();
    try { admission = await gate.enter(wallet, signal); }
    catch (error) {
      current();
      if (!(error instanceof WowLedgerRefusal) || error.cause !== 'ledger_enrollment_required') throw error;
      try { await authorizeWowLedgerEnrollment(wallet, signal); }
      catch (error) { current(); throw new WowEnrollmentConfirmationRefusal(error); }
      current();
      await walletKeystore.installWowSpendLedger(wallet, signal); current();
      admission = await gate.enter(wallet, signal);
      current();
      if (admission.mode !== 'ledger') throw new WowLedgerRefusal('ledger_enrollment_required');
    }
    current();
    const unsubscribe = release; release = () => {}; unsubscribe();
    return admission;
  } catch (error) {
    source.abort();
    const cleanup: unknown[] = [];
    try { release(); } catch (failure) { cleanup.push(failure); }
    try { await admission?.close(); } catch (failure) { cleanup.push(failure); }
    if (cleanup.length) throw new AggregateError([error, ...cleanup], 'WOW enrollment and retirement failed.');
    throw error;
  }
}
