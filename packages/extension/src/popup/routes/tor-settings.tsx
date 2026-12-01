import { useEffect, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';
import {
  getPrivateTransportController,
  type PrivateTransportController,
  type TorChoice,
  type TorStatusView,
} from '../private-transport-controller';

const muted = 'var(--smirk-fg-muted)';

function describe(status: TorStatusView, choice: TorChoice | null): string {
  switch (status.state) {
    case 'off':
      return choice ? 'Tor is unavailable. Requests are paused.' : 'Off. The backend sees your IP address.';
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
 * Native Tor settings, shared by Connections and the backend recovery screen.
 */
export function TorSettings({
  controller = getPrivateTransportController(),
  showUnavailable = false,
}: { controller?: PrivateTransportController; showUnavailable?: boolean }) {
  const [status, setStatus] = useState<TorStatusView | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [choice, setChoice] = useState<TorChoice | null>(null);
  const [local, setLocal] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!controller) return;
    let stale = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      let delay = 5000;
      try {
        const [next, remembered] = await Promise.all([controller.status(), controller.choice()]);
        if (stale) return;
        setStatus(next);
        setChoice(remembered);
        setUnavailable(false);
        delay = next.state === 'starting' ? 1500 : 15000;
      } catch {
        if (stale) return;
        setStatus(null);
        setUnavailable(true);
      }
      timer = setTimeout(() => void refresh(), delay);
    };
    void refresh();
    void controller.probeLocal().then((ports) => !stale && setLocal(ports), () => {});
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [controller]);

  if (!controller) {
    return showUnavailable ? (
      <section aria-label="Tor" data-testid="settings-tor">
        <h2>Tor</h2>
        <p role="status">Tor is unavailable in this desktop build.</p>
      </section>
    ) : null;
  }

  const run = async (action: () => Promise<TorStatusView>) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await action());
      setUnavailable(false);
      setChoice(await controller.choice());
    } catch (cause) {
      setChoice(await controller.choice().catch(() => null));
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const enable = (next: TorChoice) => controller.enableAfterRestart
    ? controller.enableAfterRestart(next)
    : controller.enable(next);
  const on = choice !== null || (status !== null && status.state !== 'off');
  const restartRequired = !on && controller.restartRequired?.();
  return (
    <section aria-label="Tor" data-testid="settings-tor" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
      <h2 style={{ fontSize: 14, fontWeight: 600, margin: 0 }}>Tor</h2>
      <p style={{ fontSize: 12, color: muted, lineHeight: 1.45, margin: 0 }}>
        Route supported wallet connections through Tor. Browse, external links, updates and the local swap engine are paused in Tor mode.
      </p>
      <p role="status" data-testid="settings-tor-status" style={{ fontSize: 12.5, margin: 0 }}>
        {restartRequired ? 'Restart Smirk to use a direct connection.' : status ? describe(status, choice) : unavailable ? 'Tor status is unavailable. Checking again…' : 'Checking…'}
      </p>
      {error && (
        <p role="alert" style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--smirk-warning)', margin: 0 }}>{error}</p>
      )}
      {restartRequired && (
        <Button variant="primary" disabled={busy} onClick={() => {
          setBusy(true);
          void controller.restartDirect?.().catch((cause) => {
            setError(cause instanceof Error ? cause.message : String(cause));
            setBusy(false);
          });
        }}>Restart Smirk</Button>
      )}
      {!on && !restartRequired && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Button
            variant="primary"
            testid="settings-tor-managed"
            disabled={busy}
            onClick={() => void run(() => enable({ mode: 'managed' }))}
          >
            {busy ? 'Starting…' : controller.enableAfterRestart ? 'Restart with built-in Tor' : 'Use built-in Tor'}
          </Button>
          {local.map((port) => (
            <Button
              key={port}
              variant="secondary"
              testid={`settings-tor-adopt-${port}`}
              disabled={busy}
              onClick={() => void run(() => enable({ mode: 'adopt', port }))}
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
          {controller.restartDirect ? 'Turn off Tor and restart' : 'Turn off Tor'}
        </Button>
      )}
    </section>
  );
}
