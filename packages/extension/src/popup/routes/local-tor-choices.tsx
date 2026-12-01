import { useEffect, useState } from 'preact/hooks';
import { Button } from '@smirk/ui';
import type { PrivateTransportController } from '../private-transport-controller';

const LOCAL_SOCKS_PORTS = [9050, 9150] as const;
export type LocalSocksPort = (typeof LOCAL_SOCKS_PORTS)[number];

type Detection = { state: 'checking' | 'unavailable' }
  | { state: 'sample'; ports: readonly number[] };

const checking: Detection = { state: 'checking' };

export async function requireLocalSocks(controller: PrivateTransportController, port: number): Promise<void> {
  if (!LOCAL_SOCKS_PORTS.some(candidate => candidate === port)) throw Error('This local SOCKS port is unsupported.');
  const ports = await controller.probeLocal();
  if (!ports.includes(port)) throw Error(`The local SOCKS listener on port ${port} stopped answering.`);
}

/** Probe only while the owning screen is visible. A retired read cannot update a new visit. */
export function useLocalSocks(controller: PrivateTransportController | undefined): Detection {
  const [sample, setSample] = useState<{ controller: PrivateTransportController; value: Detection } | null>(null);
  useEffect(() => {
    if (!controller) return;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout>;
    const set = (value: Detection) => setSample({ controller, value });
    const invalidate = () => {
      generation++;
      clearTimeout(timer);
    };
    const probe = async () => {
      const visit = generation;
      let value: Detection;
      try {
        value = { state: 'sample', ports: await controller.probeLocal() };
      } catch {
        value = { state: 'unavailable' };
      }
      if (visit !== generation) return;
      set(value);
      timer = setTimeout(() => void probe(), 3_000);
    };
    const visibility = () => {
      invalidate();
      set(checking);
      if (document.visibilityState !== 'hidden') void probe();
    };
    document.addEventListener('visibilitychange', visibility);
    visibility();
    return () => {
      invalidate();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [controller]);
  return sample && sample.controller === controller ? sample.value : checking;
}

export function LocalTorChoices({ detection, disabled, testId, restart, onAdopt }: {
  detection: Detection;
  disabled: boolean;
  testId: string;
  restart?: boolean;
  onAdopt?: (port: LocalSocksPort) => void;
}) {
  return <div style={{ display: 'grid', gap: 6 }}>
    <p style={{ margin: 0, fontSize: 12, color: 'var(--smirk-fg-muted)' }}>
      Use a local SOCKS listener you know belongs to Tor. Detection checks the listener only.
    </p>
    {LOCAL_SOCKS_PORTS.map(port => {
      const available = detection.state === 'sample' && detection.ports.includes(port);
      const state = detection.state === 'checking' ? 'Checking…'
        : detection.state === 'unavailable' ? 'Check unavailable'
        : available ? 'Detected' : 'Not detected';
      return onAdopt
        ? <Button key={port} variant="secondary" testid={`${testId}-${port}`}
            disabled={disabled || !available} onClick={() => onAdopt(port)}>
            {restart ? 'Restart with' : 'Use'} local SOCKS ({port}) · {state}
          </Button>
        : <p key={port} style={{ margin: 0, fontSize: 12 }}>Local SOCKS ({port}) · {state}</p>;
    })}
  </div>;
}
