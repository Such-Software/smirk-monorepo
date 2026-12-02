import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';
import { probeDesktopStatus, probeDesktopChains, supportsDesktopStatus, type DesktopStatusResult } from '../desktop-status';

const feedback: Record<DesktopStatusResult, string> = {
  available: 'Smirk Desktop is running. This extension handles its own swaps and signing.',
  unavailable: 'You can continue in this extension. To check again, open Smirk Desktop and allow your browser in Connections → Browser extension status.',
  reopen: 'Browser access granted. Reopen the extension, then run the check again.',
  denied: 'To check the desktop app, allow browser access to native applications when prompted.',
  'host-unavailable': 'The browser could not reach the Smirk status helper. In Smirk Desktop, open Connections → Browser extension status and allow your browser.',
  invalid: 'The helper returned an unrecognized reply. Check that the browser helper and desktop app are compatible.',
  timeout: 'The desktop check timed out. Open Smirk Desktop and try again.',
};

export function ExtensionConnectionOptions({ welcome = false }: { welcome?: boolean } = {}) {
  const { platform, userAgent } = navigator;
  const runtime = chrome.runtime;
  if (runtime?.id === 'smirk-desktop' || /Android|Mobile|iPhone|iPad|iPod/.test(userAgent)) return null;
  const supported = supportsDesktopStatus(platform, runtime?.id ?? '', userAgent)
    && typeof chrome.permissions?.request === 'function';
  const content = <>
    <p>{welcome
      ? 'To use the same wallet here, choose Import existing and enter its recovery phrase. Choose Create new wallet for a separate wallet.'
      : 'The extension signs payments locally and connects directly to its wallet server. For wallet connections over Tor, use Smirk Desktop.'}</p>
    {supported
      ? <DesktopStatusSettings welcome={welcome} />
      : <p>Checking Desktop requires the Smirk Chrome Web Store extension in Chrome or Brave.</p>}
  </>;
  if (welcome) return <section aria-labelledby="welcome-desktop" data-testid="welcome-desktop" style={{ width: '100%', textAlign: 'left' }}>
    <h2 id="welcome-desktop" style={{ margin: 0, fontSize: 18 }}>Already use Smirk Desktop?</h2>
    {content}
  </section>;
  return <details data-testid="extension-connection-options">
    <summary style={{ cursor: 'pointer' }}>Connection options</summary>
    {content}
  </details>;
}

export function DesktopStatusSettings({ welcome = false }: { welcome?: boolean } = {}) {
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
    <p>{welcome ? 'To check Desktop, first allow your browser in Desktop → Connections → Browser extension status. The extension signs locally and connects directly.'
      : 'In Desktop, open Connections → Browser extension status and allow your browser. Checking status works with any wallet.'}</p>
    <Button variant="secondary" testid="check-desktop-status" disabled={status === 'checking'} onClick={() => void check()}>
      {status === 'checking' ? 'Checking…' : 'Check Smirk Desktop'}
    </Button>
    {!welcome && <Button variant="secondary" testid="check-desktop-chains" disabled={status === 'checking'} onClick={() => void check(true)}>Check chains via Desktop Tor</Button>}
    {chains && <p role="status" data-testid="desktop-chains-result">{chains}</p>}
    {status && status !== 'checking' && <p role="status" data-testid="desktop-status-result">{feedback[status]}</p>}
    {status === 'reopen' && <Button variant="secondary" onClick={() => window.location.reload()}>Reload extension page</Button>}
  </section>;
}
