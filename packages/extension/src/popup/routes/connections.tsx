import { Button, useRoute } from '@smirk/ui';
import { DesktopSignerSettings } from '../desktop-signer-settings';
import { BrowserStatusSettings } from '../browser-status-settings';
import { TorSettings } from './tor-settings';

export function ConnectionsRoute() {
  const { navigate } = useRoute();
  return (
    <div data-testid="connections-screen" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <h1 style={{ margin: 0 }}>Connections</h1>
      <TorSettings showUnavailable />
      <DesktopSignerSettings />
      <BrowserStatusSettings />
      <div>
        <Button variant="secondary" onClick={() => void navigate('settings/backend')}>
          Change wallet backend
        </Button>
      </div>
    </div>
  );
}
