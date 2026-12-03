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
  return <section aria-label="Desktop identity signer">
    <h2>Desktop identity signer</h2><p>Register the browser, then pair from the Smirk extension. Each BTC identity proof asks for approval in this wallet.</p>
    <Button disabled={busy} onClick={()=>void run(()=>api!.register('chrome'),'Chrome is registered. Open the Smirk extension to pair.')}>Register Chrome for pairing</Button>
    <Button disabled={busy} onClick={()=>void run(()=>api!.register('brave'),'Brave is registered. Open the Smirk extension to pair.')}>Register Brave for pairing</Button>
    <Button disabled={busy} onClick={()=>void run(()=>api!.register('firefox'),'Firefox is registered. Open the Smirk extension to pair.')}>Register Firefox for pairing</Button>
    <Button disabled={busy} onClick={()=>void run(()=>api!.revoke(),'Browser pairing revoked.')}>Revoke browser pairing</Button>
    {status && <p role="status">{status}</p>}
  </section>;
}
