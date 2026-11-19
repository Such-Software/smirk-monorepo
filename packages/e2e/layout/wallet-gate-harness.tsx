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
render(<WalletGateLayout recovery={<a href="popup.html?followerRecovery=1">Open a saved WOW for LTC recovery file</a>}>
  {query.has('locked') ? <LockScreen onUnlock={prohibited} /> : <OnboardingWizard
    generateMnemonic={prohibited} isValidMnemonic={() => false} onComplete={prohibited}
  />}
</WalletGateLayout>, document.getElementById('root')!);
