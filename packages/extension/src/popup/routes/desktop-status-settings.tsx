import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';
import { probeDesktopStatus, probeDesktopChains, supportsDesktopStatus, type DesktopStatusResult } from '../desktop-status';

const feedback: Record<DesktopStatusResult, string> = {
  available: 'Smirk Desktop is running. Open your wallet in Desktop to sign there.',
  unavailable: 'You can continue in this extension. To check again, open Smirk Desktop and allow your browser in Connections → Chrome and Brave diagnostics.',
  reopen: 'Browser access granted. Reopen the extension, then run the check again.',
  denied: 'To check the desktop app, allow browser access to native applications when prompted.',
  'host-unavailable': 'The browser could not reach the Smirk status helper. In Smirk Desktop, open Connections → Chrome and Brave diagnostics and allow your browser.',
  invalid: 'The helper returned an unrecognized reply. Check that the browser helper and desktop app are compatible.',
  timeout: 'The desktop check timed out. Open Smirk Desktop and try again.',
};

export function ExtensionConnectionOptions() {
  const { platform, userAgent } = navigator;
  const runtime = chrome.runtime;
  if (runtime?.id === 'smirk-desktop' || /Android|Mobile|iPhone|iPad|iPod/.test(userAgent)) return null;
  const supported = supportsDesktopStatus(platform, runtime?.id ?? '', userAgent)
    && typeof chrome.permissions?.request === 'function';
  return <details data-testid="extension-connection-options">
    <summary style={{ cursor: 'pointer' }}>Connection options</summary>
    <p>The extension signs locally and connects directly to its wallet server. For wallet connections over Tor, use Smirk Desktop.</p>
    {supported
      ? <DesktopStatusSettings />
      : <p>Desktop diagnostics are available in the Smirk Chrome Web Store extension for Chrome and Brave.</p>}
  </details>;
}

function DesktopStatusSettings() {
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
          setStatus(result === 'reopen' ? 'reopen' : null);
          if (result === 'reopen') return;
          setChains(typeof result === 'object' ? (result.chains.length ? 'Enabled chains: ' + result.chains.join(', ') : 'This backend reports no enabled chains.')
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
    <p>To enable diagnostics, allow your browser in Smirk Desktop under Connections → Chrome and Brave diagnostics.</p>
    <Button variant="secondary" testid="check-desktop-status" disabled={status === 'checking'} onClick={() => void check()}>
      {status === 'checking' ? 'Checking…' : 'Check Smirk Desktop'}
    </Button>
    <Button variant="secondary" testid="check-desktop-chains" disabled={status === 'checking'} onClick={() => void check(true)}>Check chains via Desktop Tor</Button>
    {chains && <p role="status" data-testid="desktop-chains-result">{chains}</p>}
    {status && status !== 'checking' && <p role="status" data-testid="desktop-status-result">{feedback[status]}</p>}
    {status === 'reopen' && <Button variant="secondary" onClick={() => window.location.reload()}>Reload extension page</Button>}
  </section>;
}
