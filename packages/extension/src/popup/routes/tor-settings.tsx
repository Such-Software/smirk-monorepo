import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';
import { LocalTorChoices, requireLocalSocks, useLocalSocks, type LocalSocksPort } from './local-tor-choices';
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
      if (!status.adopted) return 'On, through Smirk’s built-in Tor.';
      return choice?.mode === 'adopt'
        ? `Using local SOCKS on port ${choice.port}.`
        : 'Using a local SOCKS listener.';
    case 'failed':
      if (choice?.mode === 'adopt') return `Local SOCKS on port ${choice.port} is unavailable. Requests stay on that route.`;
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
  const local = useLocalSocks(controller);
  const action = useRef(0);
  const acting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStatus(null);
    setChoice(null);
    setBusy(false);
    setError(null);
    setUnavailable(false);
    return () => { action.current++; acting.current = false; };
  }, [controller]);

  useEffect(() => {
    if (!controller || busy) return;
    let stale = false;
    const generation = action.current;
    const current = () => !stale && generation === action.current;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const [next, remembered] = await Promise.allSettled([controller.status(), controller.choice()]);
      if (!current()) return;
      if (remembered.status === 'fulfilled') setChoice(remembered.value);
      const known = next.status === 'fulfilled'
        && (next.value.state !== 'off' || remembered.status === 'fulfilled');
      const value = known ? next.value : null;
      setStatus(value);
      setUnavailable(!known);
      const delay = !value ? 5000 : value.state === 'starting' ? 1500
        : (value.state === 'ready' && value.adopted) || (remembered.status === 'fulfilled' && remembered.value?.mode === 'adopt')
          ? 3000 : 15000;
      timer = setTimeout(() => void refresh(), delay);
    };
    void refresh();
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [controller, busy]);

  if (!controller) {
    return showUnavailable ? (
      <section aria-label="Tor" data-testid="settings-tor">
        <h2>Tor</h2>
        <p role="status">Tor is unavailable in this desktop build.</p>
      </section>
    ) : null;
  }

  const run = async (change: (current: () => boolean) => Promise<TorStatusView | void>) => {
    if (acting.current) return;
    acting.current = true;
    const generation = ++action.current;
    setBusy(true);
    setError(null);
    try {
      const next = await change(() => generation === action.current);
      if (generation !== action.current) return;
      if (next) {
        const remembered = await controller.choice();
        if (generation !== action.current) return;
        setStatus(next);
        setChoice(remembered);
        setUnavailable(false);
      }
    } catch (cause) {
      if (generation === action.current) {
        setError(cause instanceof Error ? cause.message : 'The Tor setting could not be applied.');
      }
    } finally {
      if (generation === action.current) {
        acting.current = false;
        setBusy(false);
      }
    }
  };

  const enable = (next: TorChoice) => controller.enableAfterRestart
    ? controller.enableAfterRestart(next)
    : controller.enable(next);
  const on = choice !== null || (status !== null && status.state !== 'off');
  const restartRequired = !on && controller.restartRequired?.();
  const canChangeTor = !on || status?.state === 'failed' || status?.state === 'off';
  const adopt = (port: LocalSocksPort) => void run(async current => {
    await requireLocalSocks(controller, port);
    if (!current()) return;
    return enable({ mode: 'adopt', port });
  });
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
        <Button variant="primary" disabled={busy}
          onClick={() => void run(() => controller.restartDirect?.() ?? Promise.resolve())}>
          Restart Smirk
        </Button>
      )}
      {canChangeTor && !restartRequired && (
        <Button
          variant="primary"
          testid="settings-tor-managed"
          disabled={busy || status === null}
          onClick={() => void run(() => enable({ mode: 'managed' }))}
        >
          {controller.enableAfterRestart ? 'Restart with built-in Tor' : 'Use built-in Tor'}
        </Button>
      )}
      <LocalTorChoices detection={local} disabled={busy || status === null} testId="settings-tor-adopt"
        restart={!!controller.enableAfterRestart}
        {...(canChangeTor && !restartRequired ? { onAdopt: adopt } : {})} />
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
