import { useState } from 'preact/hooks';
import type { OnboardingIntent } from '@smirk/core';
import { Button } from './Button';

export type RestoreAsset = 'xmr' | 'wow' | 'grin';
export interface ImportRestorePolicy {
  planningSupported: boolean;
  assets: Array<{
    asset: RestoreAsset;
    policy: 'existing-only' | 'create-only' | 'bounded' | 'unlimited' | 'unknown';
    maxDepthDays?: number;
    resumeSupported?: boolean;
    heightSupported?: boolean;
  }>;
}

const restoreNoticeStyle = { padding: 12, border: '1px solid var(--smirk-negative)', borderRadius: 'var(--smirk-radius, 8px)', fontSize: 14, lineHeight: 1.5, margin: '8px 0 0', color: 'var(--smirk-fg)' } as const;

const names: Record<RestoreAsset, string> = { xmr: 'Monero', wow: 'Wownero', grin: 'Grin' };

function policyLabel(rule: ImportRestorePolicy['assets'][number]): string {
  if (rule.heightSupported === false && rule.policy !== 'unknown') return rule.resumeSupported === false
    ? 'Restore is unavailable for this asset on this server.'
    : 'Only a saved scan can resume on this server.';
  switch (rule.policy) {
    case 'unknown': return 'Restore policy is unavailable. Custom historical scans are disabled.';
    case 'existing-only': return 'Only scan histories already admitted on this server can resume.';
    case 'create-only': return 'Custom historical scans are disabled. An existing account may reconnect.';
    case 'bounded': return rule.maxDepthDays === undefined
      ? 'Historical scans have a server-enforced lookback limit.'
      : `New historical scans can look back up to ${rule.maxDepthDays} days.`;
    case 'unlimited': return 'Historical scans may start at any permitted height, including block 0.';
  }
}

export function ImportRestoreSummary({ policy }: { policy: ImportRestorePolicy | undefined }) {
  if (!policy) return <p role="status" data-testid="import-restore-policy-pending">Check the selected server’s restore policy before continuing.</p>;
  return <div data-testid="import-restore-policy-summary" style={{ fontSize: 12, lineHeight: 1.5 }}>
    {!policy.planningSupported
      ? <p data-testid="import-restore-policy-legacy-warning" style={{ margin: 0 }}>
        This server can reconnect a wallet already registered here and resume eligible saved scans.
        Starting a new historical scan requires a server that supports it.
      </p>
      : policy.assets.map(rule => <p key={rule.asset} data-testid={`import-policy-${rule.asset}`} style={{ margin: '0 0 4px' }}>
        <strong>{names[rule.asset]}</strong> · {policyLabel(rule)}
      </p>)}
  </div>;
}

export function ImportRestore({ policy, initial, onContinue, onBack, onRetryPolicy, locked = false }: {
  policy: ImportRestorePolicy | undefined;
  locked?: boolean;
  initial: OnboardingIntent;
  onContinue: (intent: OnboardingIntent) => void;
  onBack: () => void;
  onRetryPolicy?: (() => void) | undefined;
}) {
  const [modes, setModes] = useState<Record<RestoreAsset, 'resume' | 'height' | 'skip'>>(() => ({
    xmr: initial.kind === 'import' ? initial.assets.xmr.kind : 'resume',
    wow: initial.kind === 'import' ? initial.assets.wow.kind : 'resume',
    grin: initial.kind === 'import' ? initial.assets.grin.kind : 'resume',
  }));
  const [heights, setHeights] = useState<Record<RestoreAsset, string>>(() => {
    const height = (asset: RestoreAsset) => initial.kind === 'import' && initial.assets[asset].kind === 'height'
      ? String((initial.assets[asset] as { kind: 'height'; startHeight: number }).startHeight) : '';
    return { xmr: height('xmr'), wow: height('wow'), grin: height('grin') };
  });
  const [error, setError] = useState<string | null>(null);
  const continueImport = () => {
    if (!policy) { setError('The selected server’s restore policy is not available. Return and check the server.'); return; }
    const assets: Extract<OnboardingIntent, { kind: 'import' }>['assets'] = {
      xmr: { kind: 'resume' }, wow: { kind: 'resume' }, grin: { kind: 'resume' },
    };
    for (const rule of policy.assets) {
      const asset = rule.asset;
      if (modes[asset] === 'skip') { assets[asset] = { kind: 'skip' }; continue; }
      if (modes[asset] === 'resume') {
        if (rule.resumeSupported === false) { setError(`${names[asset]} saved scan origins cannot be verified on this server. Skip this asset or choose an updated server.`); return; }
        continue;
      }
      if (!policy.planningSupported || rule.heightSupported === false || (rule.policy !== 'bounded' && rule.policy !== 'unlimited')) {
        setError(`${names[asset]} custom restore heights are disabled by this server.`); return;
      }
      const raw = heights[asset];
      if (!/^(0|[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
        setError(`Enter a nonnegative whole block height for ${names[asset]}.`); return;
      }
      assets[asset] = { kind: 'height', startHeight: Number(raw) };
    }
    setError(null);
    onContinue({ kind: 'import', assets });
  };
  return <section data-testid="import-restore-step" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    <h2 style={{ margin: 0, fontSize: 18 }}>Restore scan history</h2>
    <p style={{ fontSize: 13, lineHeight: 1.5, margin: 0 }}>
      Choose which assets to restore. Resume a saved scan when available.
      Skipped assets stay unavailable until you review their restore choices later.
    </p>
    {policy && !policy.planningSupported && <p data-testid="import-restore-legacy-warning" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
      This server can resume eligible saved scans. Starting a new historical scan requires a server that supports it.
    </p>}
    {locked && <p data-testid="import-restore-locked" style={{ fontSize: 12 }}>
      Wallet setup is already pending. Retry the saved choices; changing them requires an explicit recovery review.
    </p>}
    {policy?.assets.map(rule => {
      const custom = policy.planningSupported && rule.heightSupported !== false && (rule.policy === 'bounded' || rule.policy === 'unlimited');
      return <fieldset key={rule.asset} style={{ border: '1px solid var(--smirk-border)', background: 'var(--smirk-bg-elevated)', borderRadius: 'var(--smirk-radius-lg)', padding: 14, minWidth: 0, margin: 0 }}>
        <legend style={{ fontWeight: 600, padding: '0 4px' }}>{names[rule.asset]}</legend>
        <label htmlFor={`restore-mode-${rule.asset}`}>Scan source</label>
        <select id={`restore-mode-${rule.asset}`} data-testid={`restore-mode-${rule.asset}`}
          value={modes[rule.asset]} disabled={locked} onChange={event => {
            setModes(old => ({ ...old, [rule.asset]: (event.currentTarget as HTMLSelectElement).value as 'resume' | 'height' | 'skip' }));
            setError(null);
          }} style={{ display: 'block', maxWidth: '100%', width: '100%', minHeight: 44, height: 44, margin: '8px 0', padding: '10px 12px', background: 'var(--smirk-bg-sunken)', color: 'var(--smirk-fg)', border: '1px solid var(--smirk-border)', borderRadius: 'var(--smirk-radius, 6px)' }}>
          <option value="resume" disabled={rule.resumeSupported === false}>Resume this server’s saved scan</option>
          <option value="skip">Do not restore this asset</option>
          <option value="height" disabled={!custom}>Choose a historical block height</option>
        </select>
        {rule.resumeSupported === false && modes[rule.asset] === 'resume' && <div role="alert" data-testid={`restore-resume-unavailable-${rule.asset}`} style={restoreNoticeStyle}>
          <strong style={{ color: 'var(--smirk-negative)' }}>Saved {names[rule.asset]} scan unavailable</strong>
          <p style={{ margin: '4px 0 0' }}>This server cannot verify the saved scan. Select “Do not restore this asset” to continue with the other assets. You can review this choice later.</p>
        </div>}
        {modes[rule.asset] === 'skip' && <p style={{ fontSize: 13, margin: '8px 0 0', lineHeight: 1.5 }}>
          {names[rule.asset]} will show as not restored. Review restore choices later to enable it.
        </p>}
        {custom && modes[rule.asset] === 'height' && <div>
          <label htmlFor={`restore-height-${rule.asset}`}>Starting block height</label>
          <input id={`restore-height-${rule.asset}`} data-testid={`restore-height-${rule.asset}`}
            type="text" inputMode="numeric" autoComplete="off" disabled={locked} value={heights[rule.asset]}
            onInput={event => { setHeights(old => ({ ...old, [rule.asset]: event.currentTarget.value })); setError(null); }}
            style={{ width: '100%', minHeight: 44, boxSizing: 'border-box', padding: '10px 12px', marginTop: 6, background: 'var(--smirk-bg-sunken)', color: 'var(--smirk-fg)', border: '1px solid var(--smirk-border)', borderRadius: 'var(--smirk-radius, 6px)' }} />
          {rule.policy === 'unlimited' && <div style={{ marginTop: 8 }}><Button variant="secondary" testid={`restore-genesis-${rule.asset}`}
            disabled={locked} onClick={() => setHeights(old => ({ ...old, [rule.asset]: '0' }))}>
            Scan from block 0
          </Button></div>}
          <p style={{ fontSize: 12, margin: '8px 0 0' }}>The server checks the current allowed range before admitting a scan.</p>
        </div>}
      </fieldset>;
    })}
    {policy && <details style={{ fontSize: 13, lineHeight: 1.5 }}>
      <summary>About scan history</summary>
      <ImportRestoreSummary policy={policy} />
      <p>Missing saved history stops that restore. It will not start a new scan from today.</p>
      {policy.planningSupported && <>
        <p>For a historical scan, choose a height before your first receipt. A later height can leave older funds undiscovered.</p>
        <p data-testid="restore-date-unavailable">Use a known block height. This server does not provide date-to-height resolution.</p>
      </>}
    </details>}
    {error && <div role="alert" data-testid="import-restore-error" style={restoreNoticeStyle}>
      <strong style={{ color: 'var(--smirk-negative)' }}>Restore needs attention</strong>
      <p style={{ margin: '4px 0 0' }}>{error}</p>
    </div>}
    {!policy && onRetryPolicy && <Button variant="secondary" testid="import-restore-retry-policy" onClick={onRetryPolicy}>Retry server policy</Button>}
    <Button testid="import-restore-continue" onClick={continueImport} disabled={!policy}>Continue</Button>
    <Button variant="secondary" onClick={onBack}>Back</Button>
  </section>;
}
