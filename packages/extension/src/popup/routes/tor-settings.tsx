import { useEffect, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';
import {
  privateTransport,
  type PrivateTransportController,
  type TorChoice,
  type TorStatusView,
} from '../private-transport-controller';

const muted = 'var(--smirk-fg-muted)';

function describe(status: TorStatusView, choice: TorChoice | null): string {
  switch (status.state) {
    case 'off':
      return 'Off. The backend sees your IP address.';
    case 'starting':
      return `Starting Tor… ${Math.round(status.fraction * 100)}%${status.blocked ? ` (${status.blocked})` : ''}`;
    case 'ready':
      return status.adopted && choice?.mode === 'adopt'
        ? `On, through your Tor on port ${choice.port}.`
        : 'On, through Smirk’s built-in Tor.';
    case 'failed':
      return `Tor could not start: ${status.reason}. Requests to the backend are not sent until Tor works or you turn it off.`;
  }
}

/**
 * Settings → Backend → Tor (desktop builds with the private transport).
 * Rendered only when the desktop shell installed the controller.
 */
export function TorSettings({ controller = privateTransport }: { controller?: PrivateTransportController }) {
  const [status, setStatus] = useState<TorStatusView | null>(null);
  const [choice, setChoice] = useState<TorChoice | null>(null);
  const [local, setLocal] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!controller) return;
    let stale = false;
    const refresh = async () => {
      const [next, remembered] = await Promise.all([controller.status(), controller.choice()]);
      if (stale) return;
      setStatus(next);
      setChoice(remembered);
    };
    void refresh();
    void controller.probeLocal().then((ports) => !stale && setLocal(ports), () => {});
    // Bootstrap progress: poll while it moves.
    const timer = setInterval(() => void refresh().catch(() => {}), 1500);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [controller]);

  if (!controller) return null;

  const run = async (action: () => Promise<TorStatusView>) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await action());
      setChoice(await controller.choice());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const on = status !== null && status.state !== 'off';
  return (
    <section data-testid="settings-tor" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
      <h2 style={{ fontSize: 14, fontWeight: 600, margin: 0 }}>Tor</h2>
      <p style={{ fontSize: 12, color: muted, lineHeight: 1.45, margin: 0 }}>
        Send this wallet’s backend requests and its connections to Nostr and swap relays through Tor, so they see a Tor
        exit or an onion instead of your IP address. Nothing falls back to a direct connection while Tor is on. Price
        quotes from outside swap providers still connect directly for now.
      </p>
      <p data-testid="settings-tor-status" style={{ fontSize: 12.5, margin: 0 }}>
        {status ? describe(status, choice) : 'Checking…'}
      </p>
      {error && (
        <p style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--smirk-warning)', margin: 0 }}>{error}</p>
      )}
      {!on && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Button
            variant="primary"
            testid="settings-tor-managed"
            disabled={busy}
            onClick={() => void run(() => controller.enable({ mode: 'managed' }))}
          >
            {busy ? 'Starting…' : 'Use built-in Tor'}
          </Button>
          {local.map((port) => (
            <Button
              key={port}
              variant="secondary"
              testid={`settings-tor-adopt-${port}`}
              disabled={busy}
              onClick={() => void run(() => controller.enable({ mode: 'adopt', port }))}
            >
              {port === 9150 ? 'Use my Tor Browser (port 9150)' : 'Use my Tor (port 9050)'}
            </Button>
          ))}
        </div>
      )}
      {on && (
        <Button
          variant="secondary"
          testid="settings-tor-off"
          disabled={busy}
          onClick={() => void run(() => controller.disable())}
        >
          Turn off Tor
        </Button>
      )}
    </section>
  );
}
