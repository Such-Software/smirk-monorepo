import { WalletGateLayout } from '../../extension/src/popup/wallet-gate-layout';
/** Fundless restore-policy controls, without mnemonic, authentication or chain access. */
import { render } from 'preact';
import type { OnboardingIntent } from '@smirk/core';
import { ImportRestore, type ImportRestorePolicy } from '../../ui/src/components/ImportRestore';
import { applyTheme } from '../../ui/src/themes';
import { defaultTheme, getTheme } from '../../ui/src/themes/registry';

declare global { interface Window { __restoreIntents: OnboardingIntent[] } }
window.__restoreIntents = [];
const params = new URLSearchParams(location.search);
// Use the same context marker as the toolbar popup even on letterboxed Firefox.
if (params.has('popup')) document.documentElement.dataset.surface = 'popup';
applyTheme(getTheme(params.get('theme') ?? '') ?? defaultTheme);
const legacy = params.has('legacy');
const policy: ImportRestorePolicy = {
  planningSupported: !legacy,
  assets: [
    { asset: 'xmr', policy: 'existing-only' },
    { asset: 'wow', policy: 'bounded', maxDepthDays: 365 },
    { asset: 'grin', policy: 'unlimited', ...(legacy ? { resumeSupported: false } : {}) },
  ],
};
render(<WalletGateLayout recovery={null}><ImportRestore
  locked={params.has('locked')}
  policy={params.has('unresolved') ? undefined : policy}
  initial={{ kind: 'import', assets: { xmr: { kind: 'resume' }, wow: { kind: 'resume' }, grin: { kind: 'resume' } } }}
  onContinue={intent => { window.__restoreIntents.push(intent); }} onBack={() => {}}
/></WalletGateLayout>, document.getElementById('root')!);
