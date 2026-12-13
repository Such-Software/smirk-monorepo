import { render } from 'preact';
import { WalletGateLayout } from '../../extension/src/popup/wallet-gate-layout';
import { LockScreen } from '../../ui/src/components/LockScreen';
import { OnboardingWizard } from '../../ui/src/components/OnboardingWizard';
import { applyTheme } from '../../ui/src/themes/apply';
import { defaultTheme, getTheme } from '../../ui/src/themes/registry';

const query = new URLSearchParams(location.search);
applyTheme(getTheme(query.get('theme') ?? '') ?? defaultTheme);
document.documentElement.dataset.surface = query.has('popup') ? 'popup' : 'desktop';
const prohibited = () => { throw new Error('Wallet operations are outside this layout fixture.'); };
const recovery = <details style={{ marginTop: 4, padding: '10px 0', textAlign: 'center', fontSize: 12, lineHeight: 1.5 }}>
  <summary>Swap recovery</summary>
  <a href="popup.html?followerRecovery=1" style={{ display: 'inline-block', marginTop: 6, color: 'var(--smirk-fg)' }}>Open a swap recovery file</a>
</details>;
// Desktop boot removes the startup placeholder before mounting the wallet.
document.getElementById('desktop-startup')?.remove();
render(<WalletGateLayout recovery={query.has('locked') ? recovery : undefined}>
  {query.has('locked') ? <LockScreen onUnlock={prohibited} /> : <OnboardingWizard
    generateMnemonic={prohibited} isValidMnemonic={() => false} onComplete={prohibited}
    welcomeFooter={recovery}
  />}
</WalletGateLayout>, document.getElementById('root')!);
