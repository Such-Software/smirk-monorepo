import { useState } from 'preact/hooks';
import { Button } from '@smirk/ui';

export type DesktopSignerSettingsApi = { register(browser: 'chrome'|'brave'|'firefox'):Promise<void>; revoke():Promise<void> };
export function DesktopSignerSettings() {
  const api = (globalThis as { __smirk_desktop_signer__?: DesktopSignerSettingsApi }).__smirk_desktop_signer__;
  const [status,setStatus] = useState(''), [busy,setBusy] = useState(false);
  if (!api) return null;
  async function run(job:()=>Promise<void>, message:string) {
    setBusy(true);
    try {await job();setStatus(message);} catch {setStatus('Could not change the desktop link.');}
    finally {setBusy(false);}
  }
  async function enablePairing() {
    setBusy(true);
    const enabled: string[] = [];
    try {
      for (const browser of ['brave', 'chrome', 'firefox'] as const) {
        try {
          await api!.register(browser);
          enabled.push({ brave: 'Brave', chrome: 'Chrome', firefox: 'Firefox' }[browser]);
        } catch {
          // Each browser has its own host directory and may not be installed.
        }
      }
      setStatus(enabled.length
        ? `Ready in ${enabled.join(', ')}. Choose Link to Smirk Desktop in the extension.`
        : 'Could not enable pairing. Open your browser once, then try again.');
    } finally {
      setBusy(false);
    }
  }
  return <section aria-label="Link a browser extension">
    <h2>Link a browser extension</h2>
    <p>Enable pairing here, then choose <strong>Link to Smirk Desktop</strong> in the extension.</p>
    <Button fullWidth={false} disabled={busy} onClick={() => void enablePairing()}>Enable pairing</Button>
    {status && <p role="status">{status}</p>}
    <details style={{ marginTop: 12 }}>
      <summary>Manage pairing</summary>
      <Button variant="secondary" fullWidth={false} disabled={busy} onClick={() => void run(() => api!.revoke(), 'Browser pairing revoked.')}>Revoke browser pairing</Button>
    </details>
  </section>;
}
