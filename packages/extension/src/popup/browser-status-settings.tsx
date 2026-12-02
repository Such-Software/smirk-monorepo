import { useEffect, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';

export type BrowserStatusChoice = 'chrome' | 'brave' | 'registered' | 'off';
export interface BrowserStatusController {
  customRegistration?: boolean;
  readEnabled(): Promise<boolean>;
  allowRead(allow: boolean): Promise<boolean>;
  enabled(): Promise<boolean>;
  set(choice: BrowserStatusChoice): Promise<boolean>;
}

export function getBrowserStatusController(): BrowserStatusController | undefined {
  return (globalThis as { __smirk_browser_status__?: BrowserStatusController }).__smirk_browser_status__;
}

export function BrowserStatusSettings() {
  const controller = getBrowserStatusController();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [read, setRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!controller) return;
    let alive = true;
    void controller.readEnabled().then(value => { if (alive) setRead(value); }, () => {});
    void controller.enabled().then(value => { if (alive) setEnabled(value); },
      () => { if (alive) setError('Desktop status sharing is unavailable.'); });
    return () => { alive = false; };
  }, [controller]);
  if (!controller) return null;
  const change = async (choice: BrowserStatusChoice) => {
    setBusy(true);
    setError('');
    try { setEnabled(await controller.set(choice)); if (choice === 'off') setRead(false); }
    catch (error) { setError(typeof error === 'string' ? error : 'Could not change browser status sharing.'); }
    finally { setBusy(false); }
  };
  const toggleRead = async () => {
    setBusy(true);
    setError('');
    try { setRead(await controller.allowRead(!read)); }
    catch (e) { setError(typeof e === 'string' ? e : 'Could not change browser Tor access.'); }
    finally { setBusy(false); }
  };
  return <section aria-label="Browser extension status">
    <h2>Browser extension status</h2>
    <p>{enabled ? 'The Smirk extension in every registered browser can check that Desktop is running until you stop sharing or quit.'
      : 'Choose a browser to register. Turning on sharing lets the Smirk extension in every registered browser see when Desktop is running. The extension can check status with any wallet, even before setup. Payments are signed in the wallet that starts them.'}</p>
    {enabled === false && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      <Button disabled={busy} onClick={() => void change('chrome')}>Allow Chrome</Button>
      <Button disabled={busy} onClick={() => void change('brave')}>Allow Brave</Button>
      {controller.customRegistration && <details><summary>Custom browser profile</summary>
        <Button disabled={busy} onClick={() => void change('registered')}>Use existing registration</Button>
      </details>}
    </div>}
    {enabled && <Button disabled={busy} onClick={() => void change('off')}>Stop sharing status</Button>}
    {enabled && <div>
      <p>Registered Smirk extensions can ask which chains your current backend enables. This read uses desktop Tor.</p>
      <Button disabled={busy} onClick={() => void toggleRead()}>{read ? 'Stop sharing backend chains' : 'Allow backend chain checks'}</Button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
