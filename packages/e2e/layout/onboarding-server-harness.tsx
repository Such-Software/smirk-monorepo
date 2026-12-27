/** Fundless browser harness for the real onboarding and server-picker components. */
import { h, render } from 'preact';
import { useState } from 'preact/hooks';
import { connectBackend, isValidMnemonic } from '@smirk/core';
import { WalletGateLayout } from '../../extension/src/popup/wallet-gate-layout';
import { OnboardingWizard } from '../../ui/src/components/OnboardingWizard';
import type { BackendCurrent, BackendProbeInfo } from '../../ui/src/components/BackendPicker';
import { COMMUNITY_SERVERS } from '../../extension/src/popup/server-directory';
import { applyTheme } from '../../ui/src/themes';
import { defaultTheme } from '../../ui/src/themes/default';

const DEFAULT = 'https://api.smirk.cash/api/v1';
const params = new URLSearchParams(location.search);
window.__onboardingActions = [];
declare global { interface Window { __onboardingActions: string[] } }
applyTheme(defaultTheme);

function Harness() {
  const [current, setCurrent] = useState<BackendCurrent>({ url: DEFAULT, isDefault: true });
  const [resolved, setResolved] = useState(!params.has('unresolved'));
  const [selectionError, setSelectionError] = useState<string | undefined>(params.has('unresolved') ? 'Saved server settings could not be read.' : undefined);
  const [checking, setChecking] = useState(false);
  const policy = params.has('policy-failure') ? {
    registrationResolved: false,
    registrationChecking: checking,
    onRetryRegistration: () => { window.__onboardingActions.push('retry'); setChecking(true); },
  } : {};
  const probe = async (url: string) => {
    const result = await connectBackend(url);
    if (!result.ok || !result.apiStyle) return { ok: false, error: result.error };
    const caps = result.capabilities;
    const info: BackendProbeInfo = {
      url: result.url, apiStyle: result.apiStyle,
      chains: Object.entries(caps?.chains ?? {}).filter(([, chain]) => chain.enabled).map(([chain]) => chain),
      relay: !!caps?.features?.nostr_relay,
      ...(caps?.restore?.policy ? { restorePolicy: caps.restore.policy } : {}),
    };
    return { ok: true, info };
  };
  if (params.has('phrase')) return <WalletGateLayout><OnboardingWizard
    extensionWelcome
    {...policy}
    generateMnemonic={length => Array(length).fill('practice').join(' ')}
    isValidMnemonic={isValidMnemonic}
    onComplete={async () => { throw Error('No live wallet in layout tests.'); }}
  /></WalletGateLayout>;
  return <OnboardingWizard
    {...policy}
    generateMnemonic={() => { throw new Error('Mnemonic generation is outside this fundless harness.'); }}
    isValidMnemonic={() => false}
    onComplete={async () => { throw new Error('Wallet creation is outside this fundless harness.'); }}
    onBegin={() => { window.__onboardingActions.push(`begin:${current.url}`); }}
    onRequestDurableSurface={() => { window.__onboardingActions.push(`create:${current.url}`); }}
    backendPicker={{
      current, defaultUrl: DEFAULT, communityServers: COMMUNITY_SERVERS,
      selectionResolved: resolved, selectionLocked: params.has('locked'),
      ...(selectionError ? { selectionError } : {}),
      onRetrySelection: () => {
        window.__onboardingActions.push('retry-local-settings');
        setSelectionError(undefined); setResolved(true);
      },
      probe,
      onUse: async info => {
        if (params.has('write-failure')) throw new Error('Server settings could not be saved.');
        window.__onboardingActions.push(`use:${info.url}`);
        setCurrent({ url: info.url, isDefault: info.url === DEFAULT, ...(info.restorePolicy ? { restorePolicy: info.restorePolicy } : {}) });
      },
    }}
  />;
}
render(<Harness />, document.getElementById('root')!);
