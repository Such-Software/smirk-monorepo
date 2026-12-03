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
  async function enableChromiumPairing() {
    setBusy(true);
    const enabled: string[] = [];
    try {
      for (const browser of ['brave', 'chrome'] as const) {
        try {
          await api!.register(browser);
          enabled.push(browser === 'brave' ? 'Brave' : 'Chrome');
        } catch {
          // Each browser has its own host directory and may not be installed.
        }
      }
      setStatus(enabled.length
        ? `Ready in ${enabled.join(' and ')}. Choose Link to Smirk Desktop in the extension.`
        : 'Could not enable pairing. Open Brave or Chrome once, then try again.');
    } finally {
      setBusy(false);
    }
  }
  return <section aria-label="Browser pairing">
    <h2>Browser pairing</h2><p>Enable pairing, then match the code shown in the extension.</p>
    <Button disabled={busy} onClick={() => void enableChromiumPairing()}>Enable pairing for Brave and Chrome</Button>
    <Button disabled={busy} onClick={()=>void run(()=>api!.register('firefox'),'Firefox is registered. Open the Smirk extension to pair.')}>Register Firefox for pairing</Button>
    <Button disabled={busy} onClick={()=>void run(()=>api!.revoke(),'Browser pairing revoked.')}>Revoke browser pairing</Button>
    {status && <p role="status">{status}</p>}
  </section>;
}
