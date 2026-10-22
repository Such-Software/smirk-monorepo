/** Local admission for an already-unlocked wallet, before any session network work. */
import { readBackendConfig, type PlatformStorage, type SmirkApi, type WalletApiStyle } from '@smirk/core';
import { backendScope, type BackendScope } from './backend-generation';
import { resolveOnboardingBackend, onboardingSelectionFailure } from './onboarding-backend';
import { readPendingImport, type PendingImport } from './pending-import';
import { readPendingCreate, type PendingCreate } from './pending-create';

export class SessionOnboardingError extends Error {
  constructor(readonly kind: 'selection' | 'pending', message: string) { super(message); }
}
export interface SessionOnboarding {
  scope: BackendScope;
  pendingImport: PendingImport | null;
  pendingCreate: PendingCreate | null;
}
/** Recheck current durable selection; never await a failed startup promise again.
 * No capabilities, authentication, prices, scans or key operations run here. */
export async function readSessionOnboarding(storage: PlatformStorage,
  api: Pick<SmirkApi, 'getBaseUrl' | 'getWalletApiStyle' | 'getBackendGeneration'>,
  fallback: { url: string; apiStyle: WalletApiStyle }, fingerprint: string): Promise<SessionOnboarding> {
  const host = backendScope(api), generation = api.getBackendGeneration();
  const scope = { url: host.url, current: () => host.current() && api.getBackendGeneration() === generation };
  const current = () => {
    if (!scope.current()) throw new SessionOnboardingError('selection', 'The selected server changed while reading local session settings. Retry the selection check.');
  };
  try {
    await resolveOnboardingBackend(Promise.resolve(), api, fallback, () => readBackendConfig(storage));
  } catch (error) {
    throw new SessionOnboardingError('selection', onboardingSelectionFailure(error));
  }
  current();
  let pendingImport: PendingImport | null, pendingCreate: PendingCreate | null;
  try {
    pendingImport = await readPendingImport(storage, scope.url, fingerprint); current();
    pendingCreate = await readPendingCreate(storage, scope.url, fingerprint); current();
    if (pendingImport && pendingCreate) throw new Error('Conflicting public onboarding records.');
  } catch (error) {
    if (error instanceof SessionOnboardingError) throw error;
    throw new SessionOnboardingError('pending', 'Could not verify this wallet’s saved setup choices. No scan was started. Review restore choices or retry local storage.');
  }
  return { scope, pendingImport, pendingCreate };
}
