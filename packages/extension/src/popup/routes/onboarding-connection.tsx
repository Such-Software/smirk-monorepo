import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';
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
  const [choice, setChoice] = useState<TorChoice | null>(null);
  const acting = useRef(false);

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
        setChoice(remembered);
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
        if (!canceled) setView('failed');
      }
    };
    timer = setTimeout(() => void check(), 1_000);
    return () => { canceled = true; clearTimeout(timer); };
  }, [view, controller, busy]);

  const choose = async (useTor: boolean) => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    try {
      if (useTor) {
        if (!controller) throw Error('Built-in Tor is unavailable.');
        const selected = choice ?? { mode: 'managed' };
        setChoice(selected);
        setView('starting');
        showTorStatus(await controller.enable(selected));
      } else {
        if (controller && view !== 'choose') {
          const status = await controller.disable();
          if (status.state !== 'off') throw Error('Tor is still active.');
        }
        await rememberDirectChoice();
        if (controller?.restartRequired?.()) {
          await controller.restartDirect?.();
          return;
        }
        onContinue();
      }
    } catch {
      setView(useTor ? 'failed' : 'unreadable');
    } finally {
      acting.current = false;
      setBusy(false);
    }
  };

  const status = {
    checking: 'Checking your connection choice…',
    choose: controller ? 'Tor routes requests to your wallet server.' : 'Built-in Tor is unavailable in this build.',
    starting: 'Connecting to Tor…',
    failed: 'Tor is unavailable. Wallet setup is paused.',
    unreadable: 'Your saved connection choice could not be read.',
  }[view];

  return (
    <section aria-labelledby="onboarding-connection-title" data-testid="onboarding-connection"
      style={{ display: 'grid', gap: 12 }}>
      <h1 id="onboarding-connection-title" style={{ margin: 0 }}>How should Smirk connect?</h1>
      <p role="status" style={{ margin: 0, color: 'var(--smirk-fg-muted)' }}>{status}</p>
      {view !== 'checking' && view !== 'unreadable' && controller && view !== 'starting' && (
        <Button variant="primary" testid="onboarding-use-tor" disabled={busy} onClick={() => void choose(true)}>
          {view === 'failed' ? 'Retry Tor' : 'Use Tor'}
        </Button>
      )}
      {view === 'unreadable' && (
        <Button variant="secondary" onClick={() => setRetry(value => value + 1)}>Check again</Button>
      )}
      {view !== 'checking' && startup && (view !== 'unreadable' || controller) && (
        <Button variant="secondary" testid="onboarding-without-tor" disabled={busy} onClick={() => void choose(false)}>
          Continue without Tor
        </Button>
      )}
    </section>
  );
}
