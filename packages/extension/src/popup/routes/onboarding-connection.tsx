import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';
import { LocalTorChoices, requireLocalSocks, useLocalSocks, type LocalSocksPort } from './local-tor-choices';
import type { DesktopTransportStartup, PrivateTransportController, TorChoice, TorStatusView } from '../private-transport-controller';

type View = 'checking' | 'choose' | 'starting' | 'failed' | 'unreadable';

interface Props {
  controller: PrivateTransportController | undefined;
  startup: DesktopTransportStartup | undefined;
  readDirectChoice(): Promise<boolean>;
  rememberDirectChoice(): Promise<void>;
  onContinue(): void;
}

export function OnboardingConnection({
  controller, startup, readDirectChoice, rememberDirectChoice, onContinue,
}: Props) {
  const [view, setView] = useState<View>('checking');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const local = useLocalSocks(controller);
  const acting = useRef(false);
  const action = useRef(0);

  useEffect(() => () => { action.current++; acting.current = false; }, [controller]);

  const showTorStatus = (status: TorStatusView) => {
    if (status.state === 'ready') onContinue();
    else setView(status.state === 'starting' ? 'starting' : 'failed');
  };

  useEffect(() => {
    let canceled = false;
    setView('checking');
    const read = async () => {
      try {
        if (!startup || (startup !== 'absent' && !controller)) throw Error('Connection setup did not report its state.');
        const remembered = controller ? await controller.choice() : null;
        if (canceled) return;
        if (remembered && startup === 'on' && controller) {
          const status = await controller.status();
          if (!canceled) showTorStatus(status);
        } else if (remembered || startup === 'failed' || startup === 'on') {
          setView('failed');
        } else {
          const direct = await readDirectChoice();
          if (canceled) return;
          if (direct) onContinue();
          else setView('choose');
        }
      } catch {
        if (!canceled) setView('unreadable');
      }
    };
    void read();
    return () => { canceled = true; };
  }, [controller, startup, retry]);

  useEffect(() => {
    if (view !== 'starting' || !controller || busy) return;
    let canceled = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const status = await controller.status();
        if (canceled || acting.current) return;
        showTorStatus(status);
        if (status.state === 'starting') timer = setTimeout(() => void check(), 1_000);
      } catch {
        if (!canceled && !acting.current) setView('failed');
      }
    };
    timer = setTimeout(() => void check(), 1_000);
    return () => { canceled = true; clearTimeout(timer); };
  }, [view, controller, busy]);

  const choose = async (tor: TorChoice | null) => {
    if (acting.current) return;
    acting.current = true;
    const generation = ++action.current;
    setBusy(true);
    setError(null);
    try {
      if (tor) {
        if (!controller) throw Error('Tor is unavailable.');
        if (tor.mode === 'adopt') await requireLocalSocks(controller, tor.port);
        if (generation !== action.current) return;
        setView('starting');
        const status = await controller.enable(tor);
        if (generation === action.current) showTorStatus(status);
      } else {
        if (controller && view !== 'choose') {
          const status = await controller.disable();
          if (status.state !== 'off') throw Error('Tor is still active.');
        }
        if (generation !== action.current) return;
        await rememberDirectChoice();
        if (generation !== action.current) return;
        if (controller?.restartRequired?.()) {
          await controller.restartDirect?.();
          return;
        }
        onContinue();
      }
    } catch (cause) {
      if (generation !== action.current) return;
      setError(cause instanceof Error ? cause.message : 'The connection choice could not be applied.');
      if (!tor) setView('unreadable');
      else setView(current => current === 'starting' ? 'failed' : current);
    } finally {
      if (generation === action.current) {
        acting.current = false;
        setBusy(false);
      }
    }
  };

  const status = {
    checking: 'Checking your connection choice…',
    choose: controller ? 'Tor routes requests to your wallet server.' : 'Built-in Tor is unavailable in this build.',
    starting: 'Connecting to Tor…',
    failed: 'Tor is unavailable. Wallet setup is paused.',
    unreadable: 'Your saved connection choice could not be read.',
  }[view];

  const canChooseTor = view === 'choose' || view === 'failed';
  return (
    <section aria-labelledby="onboarding-connection-title" data-testid="onboarding-connection"
      style={{ display: 'grid', gap: 12 }}>
      <h1 id="onboarding-connection-title" style={{ margin: 0 }}>How should Smirk connect?</h1>
      <p role="status" style={{ margin: 0, color: 'var(--smirk-fg-muted)' }}>{status}</p>
      {error && <p role="alert" style={{ margin: 0 }}>{error}</p>}
      {canChooseTor && controller && (
        <Button variant="primary" testid="onboarding-use-tor" disabled={busy} onClick={() => void choose({ mode: 'managed' })}>
          Use built-in Tor
        </Button>
      )}
      {controller && (canChooseTor || view === 'starting') && (
        <LocalTorChoices detection={local} disabled={busy} testId="onboarding-tor-adopt"
          {...(canChooseTor ? { onAdopt: (port: LocalSocksPort) => void choose({ mode: 'adopt', port }) } : {})} />
      )}
      {view === 'unreadable' && (
        <Button variant="secondary" onClick={() => setRetry(value => value + 1)}>Check again</Button>
      )}
      {view !== 'checking' && startup && (view !== 'unreadable' || controller) && (
        <Button variant="secondary" testid="onboarding-without-tor" disabled={busy} onClick={() => void choose(null)}>
          Continue without Tor
        </Button>
      )}
    </section>
  );
}
