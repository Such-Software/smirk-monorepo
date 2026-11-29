import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';
import { probeDesktopStatus, probeDesktopChains, type DesktopStatusResult } from '../desktop-status';

const feedback: Record<DesktopStatusResult, string> = {
  available: 'Smirk Desktop is running. This extension handles its own swaps and signing.',
  unavailable: 'You can continue in this extension. To check again, open Smirk Desktop and allow your browser in Settings → Backend → Browser extension status.',
  denied: 'To check the desktop app, allow browser access to native applications when prompted.',
  'host-unavailable': 'The browser could not reach the Smirk status helper. In Smirk Desktop, open Settings → Backend → Browser extension status and allow your browser.',
  invalid: 'The helper returned an unrecognized reply. Check that the browser helper and desktop app are compatible.',
  timeout: 'The desktop check timed out. Open Smirk Desktop and try again.',
};

export function DesktopStatusSettings() {
  const [status, setStatus] = useState<DesktopStatusResult | 'checking' | null>(null);
  const [chains, setChains] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); }, []);
  const check = async (backend = false) => {
    if (pending.current) return;
    const operation = new AbortController();
    pending.current = operation;
    setStatus('checking');
    setChains('');
    try {
      if (backend) {
        const result = await probeDesktopChains(operation.signal);
        if (!operation.signal.aborted) {
          setStatus(null);
          setChains(typeof result === 'object' ? (result.chains.length ? 'Enabled through desktop Tor: ' + result.chains.join(', ') : 'This backend reports no enabled chains.')
            : result === 'unavailable' ? 'Enable Tor and allow backend chain checks in Smirk Desktop for the selected backend.' : feedback[result]);
        }
        return;
      }
      const result = await probeDesktopStatus(operation.signal);
      if (!operation.signal.aborted) setStatus(result);
    } catch {
      if (!operation.signal.aborted) setStatus('host-unavailable');
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  };
  return <section data-testid="desktop-status-settings">
    <h2 style={{ fontSize: 14 }}>Desktop app</h2>
    <Button variant="secondary" testid="check-desktop-status" disabled={status === 'checking'} onClick={() => void check()}>
      {status === 'checking' ? 'Checking…' : 'Check Smirk Desktop'}
    </Button>
    <Button variant="secondary" testid="check-desktop-chains" disabled={status === 'checking'} onClick={() => void check(true)}>Check backend chains through desktop Tor</Button>
    {chains && <p role="status" data-testid="desktop-chains-result">{chains}</p>}
    {status && status !== 'checking' && <p role="status" data-testid="desktop-status-result">{feedback[status]}</p>}
  </section>;
}
