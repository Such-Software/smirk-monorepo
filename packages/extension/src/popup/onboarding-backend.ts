import type { BackendCurrent, BackendProbeInfo } from '@smirk/ui';
import type { BackendConfig, WalletApiStyle, BackendCapabilities } from '@smirk/core';
import type { ImportRestorePolicy } from '@smirk/ui';
import { supportsRestorePlanning, supportsGrinRetainedOrigin } from '@smirk/core';
import { backendScope, type BackendScope } from './backend-generation';

type BackendApi = { getBaseUrl(): string };

class OnboardingBackendError extends Error {}

/** Only errors produced by these local guards are suitable for display. */
export function onboardingSelectionFailure(error: unknown): string {
  return error instanceof OnboardingBackendError
    ? error.message
    : 'Could not verify the saved server selection. Retry the local selection check.';
}

/** Snapshot the applied selection without contacting its server. */
export function currentOnboardingBackend(
  api: BackendApi,
  defaultUrl: string,
  metadata?: Pick<BackendCurrent, 'url' | 'instanceName' | 'restorePolicy'>,
): BackendCurrent {
  const url = api.getBaseUrl();
  return {
    url,
    isDefault: url === defaultUrl,
    ...(metadata?.url === url && metadata.instanceName ? { instanceName: metadata.instanceName } : {}),
    ...(metadata?.url === url && metadata.restorePolicy ? { restorePolicy: metadata.restorePolicy } : {}),
  };
}

export async function resolveOnboardingBackend(
  applied: Promise<void>,
  api: BackendApi & { getWalletApiStyle(): WalletApiStyle },
  fallback: { url: string; apiStyle: WalletApiStyle },
  read: () => Promise<BackendConfig | null>,
): Promise<BackendCurrent> {
  try { await applied; } catch (error) {
    if (error instanceof OnboardingBackendError) throw error;
    throw new OnboardingBackendError('Could not read and apply the saved server selection on this device. Retry the local selection check.');
  }
  let config: BackendConfig | null;
  try { config = await read(); } catch {
    throw new OnboardingBackendError('Could not read the saved server selection from this device. Retry the local selection check.');
  }
  if (config !== null && (!config.url || !['flat', 'namespaced'].includes(config.apiStyle))) {
    throw new OnboardingBackendError('The saved server selection is invalid. Check it and retry.');
  }
  const expected = config ?? fallback;
  if (api.getBaseUrl() !== expected.url || api.getWalletApiStyle() !== expected.apiStyle) {
    throw new OnboardingBackendError('The saved server selection has not been applied. Retry the selection check.');
  }
  return currentOnboardingBackend(api, fallback.url, config ?? undefined);
}

/** Persist before invalidating local policy or applying a different selection. */
export async function selectOnboardingBackend(
  info: BackendProbeInfo,
  effects: {
    write(config: BackendConfig): Promise<void>;
    apply(config: { url: string; apiStyle: WalletApiStyle }): void;
    invalidatePolicy(): void;
    now(): number;
  },
): Promise<void> {
  const apiStyle = info.apiStyle as WalletApiStyle;
  await effects.write({
    url: info.url,
    apiStyle,
    ...(info.instanceName ? { instanceName: info.instanceName } : {}),
    chosenAt: effects.now(),
  });
  effects.invalidatePolicy();
  effects.apply({ url: info.url, apiStyle });
}

/** A response belongs to the selection and component that started its read. */
export async function readOnboardingCapabilities<T>(
  scope: BackendScope, read: () => Promise<T>, active: () => boolean,
): Promise<{ stale: true } | { stale: false; response: T }> {
  const response = await read();
  return active() && scope.current() ? { stale: false, response } : { stale: true };
}

/** A captive portal or partial response must never open registration.
 * Older servers omit registration entirely and still describe their chains. */
export function usableOnboardingPolicy(data: BackendCapabilities | undefined): data is BackendCapabilities {
  if (!data?.chains || typeof data.chains !== 'object' || Array.isArray(data.chains)
    || !Object.values(data.chains).some(chain => typeof chain?.enabled === 'boolean')) return false;
  const reg = data.registration;
  return reg === undefined || (!!reg && typeof reg.invite_required === 'boolean'
    && typeof reg.payment_required === 'boolean'
    && (reg.registration_mode === undefined || reg.registration_mode === 'all' || reg.registration_mode === 'any'));
}

export function onboardingRestorePolicy(
  current: BackendCurrent | undefined, scope: BackendScope, policy: string | undefined,
): BackendCurrent | undefined {
  if (!current || !scope.current() || current.url !== scope.url) return current;
  return {
    url: current.url,
    isDefault: current.isDefault,
    ...(current.instanceName ? { instanceName: current.instanceName } : {}),
    ...(policy ? { restorePolicy: policy } : {}),
  };
}

/** Keep wallet creation and invoice reuse attached to their original backend. */
export function createOnboardingWorkGuard(
  api: BackendApi, readWalletState: () => Promise<{ kind: string }>,
) {
  let started: BackendScope | null = null;
  let selecting = false;
  return {
    begin(): BackendScope {
      if (selecting) throw new OnboardingBackendError('Wait for the server selection to finish.');
      if (started) assertOnboardingWorkScope(started);
      started ??= backendScope(api);
      return started;
    },
    async select(change: () => Promise<void>): Promise<void> {
      if (started || selecting) throw new OnboardingBackendError('Server choice is locked after wallet setup starts. Close and reopen Smirk to continue safely.');
      selecting = true;
      const scope = backendScope(api);
      try {
        const state = await readWalletState();
        if (state.kind !== 'empty' || started) throw new OnboardingBackendError('A wallet is already saved on this device. Close and reopen Smirk before changing servers.');
        assertOnboardingWorkScope(scope);
        await change();
      } finally { selecting = false; }
    },
  };
}

export function assertOnboardingWorkScope(scope: BackendScope): void {
  if (!scope.current()) throw new OnboardingBackendError('The server changed during wallet setup. Close and reopen Smirk to resume at the correct server.');
}

/** Retain a minted invoice at its issuing backend even if the window moved. */
export async function retainOnboardingInvoice(scope: BackendScope, persist: () => Promise<void>): Promise<void> {
  await persist();
  assertOnboardingWorkScope(scope);
}

/** Present only the selected server's advertised rules; this does not request a scan. */
export function onboardingImportPolicy(caps: BackendCapabilities): ImportRestorePolicy {
  const restore = caps.restore;
  const supported = supportsRestorePlanning(caps);
  const assets: ImportRestorePolicy['assets'] = [];
  for (const asset of ['xmr', 'wow', 'grin'] as const) {
    if (caps.chains[asset]?.enabled !== true) continue;
    const rule = restore?.assets?.[asset] ?? restore;
    if (!rule || !['existing-only', 'create-only', 'bounded', 'unlimited'].includes(rule.policy)) {
      assets.push({ asset, policy: 'unknown' });
      continue;
    }
    assets.push({ asset, policy: rule.policy, ...(!supportsRestorePlanning(caps, asset) ? { heightSupported: false } : {}), ...(asset === 'grin' && !supportsRestorePlanning(caps, asset) && !supportsGrinRetainedOrigin(caps) ? { resumeSupported: false } : {}), ...(rule.policy === 'bounded' && Number.isSafeInteger(rule.max_depth_days) && (rule.max_depth_days ?? 0) > 0
      ? { maxDepthDays: rule.max_depth_days! } : {}) });
  }
  return { planningSupported: supported, assets };
}
