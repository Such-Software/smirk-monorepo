/** Fundless restore-policy controls, without mnemonic, authentication or chain access. */
import { render } from 'preact';
import type { OnboardingIntent } from '@smirk/core';
import { ImportRestore, type ImportRestorePolicy } from '../../ui/src/components/ImportRestore';
import { applyTheme } from '../../ui/src/themes';
import { defaultTheme } from '../../ui/src/themes/default';

declare global { interface Window { __restoreIntents: OnboardingIntent[] } }
window.__restoreIntents = [];
applyTheme(defaultTheme);
const params = new URLSearchParams(location.search);
const legacy = params.has('legacy');
const policy: ImportRestorePolicy = {
  planningSupported: !legacy,
  assets: [
    { asset: 'xmr', policy: 'existing-only' },
    { asset: 'wow', policy: 'bounded', maxDepthDays: 365 },
    { asset: 'grin', policy: 'unlimited', ...(legacy ? { resumeSupported: false } : {}) },
  ],
};
render(<ImportRestore
  locked={params.has('locked')}
  policy={params.has('unresolved') ? undefined : policy}
  initial={{ kind: 'import', assets: { xmr: { kind: 'resume' }, wow: { kind: 'resume' }, grin: { kind: 'resume' } } }}
  onContinue={intent => { window.__restoreIntents.push(intent); }} onBack={() => {}}
/>, document.getElementById('root')!);
