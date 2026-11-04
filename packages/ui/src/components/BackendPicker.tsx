/**
 * BackendPicker: choose which smirk-backend the wallet talks to.
 *
 * The wallet is backend-agnostic: the default public instance, a self-hosted
 * smirk-backend-core, or another operator's. This one presentational component
 * is reused in two places:
 *   - onboarding (server choice before wallet creation or import)
 *   - Settings -> Backend (switch later)
 *
 * It stays platform-free: the caller injects `probe` (wraps core `connectBackend`,
 * which validates https + fetches `/capabilities`) and `onUse` (writes the durable
 * config + re-points the api singleton + re-bootstraps auth). The component owns
 * only the URL input, the probe-result card, and the switch/privacy copy.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from './Button';

/** Display-ready summary of a probed backend (mapped by the caller from the
 *  backend's `/capabilities`). */
export interface BackendProbeInfo {
  /** Normalized absolute API base, e.g. `https://api.smirk.cash/api/v1`. */
  url: string;
  /** UTXO route dialect the backend speaks (`namespaced` | `flat`). */
  apiStyle: string;
  /** Operator-advertised instance name, if any. */
  instanceName?: string;
  /** Enabled chain ids, e.g. `['btc','ltc','xmr','wow','grin']`. */
  chains: string[];
  /** `create-only` | `bounded` | `unlimited`. */
  restorePolicy?: string;
  /** Whether the instance runs a first-party Nostr relay (DM inbox). */
  relay: boolean;
}

export interface BackendCurrent {
  url: string;
  instanceName?: string;
  isDefault: boolean;
  restorePolicy?: string;
}

/** Bundled directory metadata. Entries are not contacted until explicitly checked. */
export interface CommunityServer {
  name: string;
  url: string;
}

export interface BackendPickerProps {
  /** The currently selected backend. */
  current?: BackendCurrent;
  /** The built-in default backend URL, for the "reset to default" affordance. */
  defaultUrl?: string;
  /** Validate + probe a candidate URL. Never commits: pure read. */
  probe: (url: string) => Promise<{ ok: boolean; info?: BackendProbeInfo; error?: string }>;
  /** Commit the probed backend (write config + re-point + re-bootstrap). */
  onUse: (info: BackendProbeInfo) => Promise<void>;
  /** Reset to the built-in default backend (Settings only). */
  onResetDefault?: () => Promise<void>;
  /** Back out without changing anything. */
  onBack?: () => void;
  /** Copy framing. Defaults to `settings`. */
  context?: 'onboarding' | 'settings';
  communityServers?: readonly CommunityServer[];
}

const muted = 'var(--smirk-fg-muted)';

export function BackendPicker({
  current,
  defaultUrl,
  probe,
  onUse,
  onResetDefault,
  onBack,
  context = 'settings',
  communityServers = [],
}: BackendPickerProps) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<false | 'probe' | 'use' | 'reset'>(false);
  const [info, setInfo] = useState<BackendProbeInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [communityVisible, setCommunityVisible] = useState(false);
  const [checkedInput, setCheckedInput] = useState<string | null>(null);
  const probeGeneration = useRef(0);
  useEffect(() => () => { probeGeneration.current++; }, []);

  const editUrl = (next: string) => {
    if (busy === 'use' || busy === 'reset') return;
    probeGeneration.current++;
    setUrl(next);
    setInfo(null);
    setCheckedInput(null);
    setError(null);
    setBusy(false);
  };

  const runProbe = async () => {
    if (!url.trim() || busy) return;
    const candidate = url;
    const generation = ++probeGeneration.current;
    setBusy('probe');
    setError(null);
    setInfo(null);
    setCheckedInput(null);
    try {
      const r = await probe(candidate);
      if (generation !== probeGeneration.current) return;
      if (r.ok && r.info) {
        setInfo(r.info);
        setCheckedInput(candidate);
      } else setError(r.error ?? 'Could not reach that server.');
    } catch (e) {
      if (generation === probeGeneration.current) {
        setError(e instanceof Error ? e.message : 'Could not reach that server.');
      }
    } finally {
      if (generation === probeGeneration.current) setBusy(false);
    }
  };

  const runUse = async () => {
    if (!info || busy || checkedInput !== url) return;
    setBusy('use');
    setError(null);
    try {
      await onUse(info);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to select that server.');
      setBusy(false);
    }
  };

  const runReset = async () => {
    if (!onResetDefault || busy) return;
    setBusy('reset');
    setError(null);
    try {
      await onResetDefault();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to reset the server.');
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="backend-picker"
      style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
    >
      {onBack && (
        <button
          onClick={onBack}
          disabled={busy === 'use' || busy === 'reset'}
          style={{
            alignSelf: 'flex-start',
            background: 'transparent',
            border: 'none',
            color: 'inherit',
            cursor: 'pointer',
            fontSize: 12,
            padding: '4px 0',
            opacity: 0.7,
          }}
        >
          ‹ Back
        </button>
      )}

      <div>
        <h2 style={{ fontSize: 16, margin: 0 }}>Wallet server</h2>
        <p style={{ fontSize: 12, color: muted, lineHeight: 1.45, margin: '4px 0 0' }}>
          Use the default Smirk server, a community server, or one you run.
          Your recovery phrase and spending keys stay on this device. Operators
          can see your requests and the viewing information used for light-wallet scans.
        </p>
      </div>

      {current && (
        <div
          data-testid="backend-current"
          style={{
            border: '1px solid var(--smirk-border)',
            background: 'var(--smirk-bg-sunken)',
            borderRadius: 8,
            padding: '10px 12px',
          }}
        >
          <div style={{ fontSize: 11, color: muted }}>
            Selected server{current.isDefault ? ' (default)' : ''}
          </div>
          <div style={{ fontSize: 13, wordBreak: 'break-all', marginTop: 2 }}>
            {current.instanceName ? (
              <>
                <strong>{current.instanceName}</strong>{' '}
                <span style={{ color: muted }}>· {current.url}</span>
              </>
            ) : (
              current.url
            )}
          </div>
        </div>
      )}

      {defaultUrl && (
        <Button
          variant="secondary"
          testid="backend-choose-default"
          disabled={busy === 'use' || busy === 'reset'}
          onClick={() => editUrl(defaultUrl)}
        >
          Select default server
        </Button>
      )}

      {communityServers.length > 0 && (
        <section aria-label="Community servers">
          <button
            type="button"
            data-testid="backend-community-toggle"
            aria-expanded={communityVisible}
            aria-controls="backend-community-list"
            onClick={() => setCommunityVisible((visible) => !visible)}
            style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, font: 'inherit' }}
          >
            {communityVisible ? 'Hide community servers' : 'Show community servers'}
          </button>
          {communityVisible && (
            <div id="backend-community-list" data-testid="backend-community-list" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
              <p style={{ fontSize: 12, color: muted, margin: 0 }}>
                Supported assets and restore policies vary across community servers.
                A server is contacted only when you press Check server.
              </p>
              {communityServers.map((server) => (
                <button
                  key={server.url}
                  type="button"
                  data-testid="backend-community-choice"
                  disabled={busy === 'use' || busy === 'reset'}
                  onClick={() => editUrl(server.url)}
                  style={{ textAlign: 'left', padding: 10, border: '1px solid var(--smirk-border)', borderRadius: 8, background: 'var(--smirk-bg-sunken)', color: 'inherit', cursor: 'pointer' }}
                >
                  <strong>{server.name}</strong>
                  <span style={{ display: 'block', fontSize: 11, marginTop: 3, overflowWrap: 'anywhere' }}>{server.url}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label htmlFor="backend-url" style={{ fontSize: 11, color: muted }}>
          Your own or another Smirk server URL
        </label>
        <input
          id="backend-url"
          data-testid="backend-url-input"
          disabled={busy === 'use' || busy === 'reset'}
          type="url"
          inputMode="url"
          autocomplete="off"
          autocorrect="off"
          spellcheck={false}
          value={url}
          placeholder="https://backend.example.com"
          onInput={(e) => editUrl((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void runProbe();
          }}
          style={{
            fontSize: 13,
            padding: '9px 11px',
            borderRadius: 8,
            border: '1px solid var(--smirk-border)',
            background: 'var(--smirk-bg-sunken)',
            color: 'var(--smirk-fg)',
            outline: 'none',
          }}
        />
        <Button
          variant="secondary"
          testid="backend-connect-btn"
          disabled={!url.trim() || busy !== false}
          onClick={() => void runProbe()}
        >
          {busy === 'probe' ? 'Checking…' : 'Check server'}
        </Button>
      </div>

      {error && (
        <div
          data-testid="backend-error"
          role="alert"
          style={{
            background: 'var(--smirk-bg-sunken)',
            color: 'var(--smirk-negative)',
            border: '1px solid var(--smirk-negative)',
            padding: '10px 12px',
            borderRadius: 8,
            fontSize: 12.5,
          }}
        >
          {error}
        </div>
      )}

      {info && (
        <div
          data-testid="backend-probe-result"
          style={{
            border: '1px solid var(--smirk-border)',
            borderRadius: 8,
            padding: '12px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ fontSize: 14, fontWeight: 600 }}>
            {info.instanceName ?? 'Server capabilities'}
          </div>
          <div style={{ fontSize: 11.5, color: muted, wordBreak: 'break-all' }}>
            {info.url}
          </div>
          <div style={{ fontSize: 12.5, marginTop: 2 }}>
            <span style={{ color: muted }}>Chains: </span>
            {info.chains.length ? info.chains.join(', ').toUpperCase() : 'none advertised'}
          </div>
          {info.restorePolicy && (
            <div style={{ fontSize: 12.5 }}>
              <span style={{ color: muted }}>Restore: </span>
              {restoreLabel(info.restorePolicy)}
            </div>
          )}
          <RestorePolicyNotice policy={info.restorePolicy} />
          <div style={{ fontSize: 12.5 }}>
            <span style={{ color: muted }}>Messaging relay: </span>
            {info.relay ? 'yes' : 'no'}
          </div>

          {context === 'settings' && (
            <p
              style={{
                fontSize: 12,
                color: muted,
                lineHeight: 1.45,
                margin: '6px 0 2px',
              }}
            >
              Switching signs you out. Accounts, handles and scan history are
              separate per server. A new server may require registration and scanning.
              Your on-chain funds remain controlled by your spending keys.
            </p>
          )}

          <Button
            variant="primary"
            testid="backend-use-btn"
            disabled={busy !== false || checkedInput !== url}
            onClick={() => void runUse()}
          >
            {busy === 'use' ? 'Selecting…' : 'Use this server'}
          </Button>
        </div>
      )}

      {onResetDefault && current && !current.isDefault && (
        <button
          data-testid="backend-reset-default"
          title={defaultUrl}
          onClick={() => void runReset()}
          disabled={busy !== false}
          style={{
            alignSelf: 'flex-start',
            background: 'transparent',
            border: 'none',
            color: muted,
            cursor: busy ? 'default' : 'pointer',
            fontSize: 12,
            padding: '2px 0',
            textDecoration: 'underline',
          }}
        >
          {busy === 'reset' ? 'Resetting…' : 'Reset to the default Smirk server'}
        </button>
      )}
    </div>
  );
}

function restoreLabel(policy: string): string {
  switch (policy) {
    case 'unlimited':
      return 'any date';
    case 'create-only':
      return 'new wallets only';
    case 'bounded':
      return 'recent history';
    default:
      return policy;
  }
}


export function RestorePolicyNotice({ policy }: { policy: string | undefined }) {
  if (policy !== 'create-only') return null;
  return (
    <p data-testid="backend-restore-warning" style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--smirk-warning)', margin: '4px 0' }}>
      This server does not scan older wallets on first registration.
      An account already registered here may reconnect. Choose a server
      with historical scanning to import older funds for the first time.
    </p>
  );
}
