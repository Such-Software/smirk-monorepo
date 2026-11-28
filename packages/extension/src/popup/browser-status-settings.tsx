import { useEffect, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';

export type BrowserStatusChoice = 'chrome' | 'brave' | 'registered' | 'off';
export interface BrowserStatusController {
  enabled(): Promise<boolean>;
  set(choice: BrowserStatusChoice): Promise<boolean>;
}

export function BrowserStatusSettings() {
  const controller = (globalThis as { __smirk_browser_status__?: BrowserStatusController }).__smirk_browser_status__;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!controller) return;
    let alive = true;
    void controller.enabled().then(value => { if (alive) setEnabled(value); },
      () => { if (alive) setError('Desktop status sharing is unavailable.'); });
    return () => { alive = false; };
  }, [controller]);
  if (!controller) return null;
  const change = async (choice: BrowserStatusChoice) => {
    setBusy(true);
    setError('');
    try { setEnabled(await controller.set(choice)); }
    catch (error) { setError(typeof error === 'string' ? error : 'Could not change browser status sharing.'); }
    finally { setBusy(false); }
  };
  return <section aria-label="Browser extension status">
    <h2>Browser extension status</h2>
    <p>{enabled ? 'The Smirk extension in every registered browser can check that Desktop is running until you stop sharing or quit.'
      : 'Choose a browser to register. Turning on sharing lets the Smirk extension in every registered browser see when Desktop is running. Your wallet data stays here.'}</p>
    {enabled === false && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      <Button disabled={busy} onClick={() => void change('chrome')}>Allow Chrome</Button>
      <Button disabled={busy} onClick={() => void change('brave')}>Allow Brave</Button>
      <details><summary>Custom browser profile</summary>
        <Button disabled={busy} onClick={() => void change('registered')}>Use existing registration</Button>
      </details>
    </div>}
    {enabled && <Button disabled={busy} onClick={() => void change('off')}>Stop sharing status</Button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
