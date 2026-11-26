import {formatDeadline} from './swap-time';
import { Button } from './Button';

export interface NativeSwapRecoverySummary {
  readonly id: string;
  readonly phase: 'Pending' | 'Ready';
  readonly backendIdentity32: string;
  readonly unsignedLockTxid: string;
  readonly fundingValidUntil: string;
}
export type NativeSwapRecoveryResult =
  | Readonly<{ state: 'not-loaded' | 'loading' }>
  | Readonly<{ state: 'ready'; summaries: readonly NativeSwapRecoverySummary[] }>
  | Readonly<{ state: 'unknown'; reason: 'unavailable' | 'conflict' | 'corrupt' | 'locked' }>;
export interface NativeSwapRecoveryProps {
  readonly result: NativeSwapRecoveryResult;
  readonly canRefresh?: boolean;
  readonly currentBackendIdentity32: string | null;
  readonly canOpen?: boolean;
  readonly openingReason?: 'unavailable' | 'full-unlock' | 'persistent-window' | 'active-session';
  readonly onRefresh: () => void;
  readonly onOpen: (id: string) => void;
  readonly onInspectFunded?: (id:string)=>void;
  readonly onOpenPrivateP8?: (id:string)=>void;
}
const hash = (value: string) => /^[0-9a-f]{64}$/.test(value) && /[1-9a-f]/.test(value);
const valid = (row: NativeSwapRecoverySummary) => hash(row.id) && hash(row.backendIdentity32) && hash(row.unsignedLockTxid)
  && (row.phase === 'Pending' || row.phase === 'Ready') && /^[1-9][0-9]{0,19}$/.test(row.fundingValidUntil)
  && BigInt(row.fundingValidUntil) <= 0xffff_ffff_ffff_ffffn;
const unavailable = {
  locked: 'Unlock the wallet to inspect its recovery records.',
  unavailable: 'Recovery records are unavailable. Their presence and status are unknown.',
  conflict: 'Another local operation is using these records. Refresh after it finishes.',
  corrupt: 'Recovery records could not be authenticated. Keep the wallet data available for recovery.',
};
/** Controlled presentation only. Loading and opening require explicit user actions. */
export function NativeSwapRecovery({ result, canRefresh = true, currentBackendIdentity32, canOpen: openingAvailable = false, openingReason = 'unavailable', onRefresh, onOpen, onInspectFunded, onOpenPrivateP8 }: NativeSwapRecoveryProps) {
  const rows = result.state === 'ready' ? result.summaries : null;
  const malformed = rows !== null && (rows.some(row => !valid(row)) || new Set(rows.map(row => row.id)).size !== rows.length);
  return <section class="native-swap-card native-swap-panel" data-testid="native-swap-recovery" style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0, maxWidth: '100%', overflowWrap: 'anywhere' }}>
    <h2>Saved swaps on this device</h2>
    <p>Load your saved records to review or resume a swap.</p>
    {result.state === 'not-loaded' && <p role="status">Your records have not been loaded.</p>}
    {result.state === 'loading' && <p role="status">Loading saved records…</p>}
    {result.state === 'unknown' && <p role="alert">{unavailable[result.reason]}</p>}
    {!openingAvailable && <p role="status">{{ unavailable: 'Saved swaps cannot be opened from here right now. Reopen the wallet window and try again.', 'full-unlock': 'A normal full wallet unlock is required before opening a recovery record.', 'persistent-window': 'Open a persistent wallet surface before opening a recovery record.', 'active-session': 'The current swap session must remain separate from opening another recovery record.' }[openingReason]}</p>}
    {malformed && <p role="alert">Recovery summaries are invalid. Their status is unknown.</p>}
    {rows && !malformed && (rows.length === 0 ? <p role="status">No saved records in the authenticated wallet catalog.</p>
      : <ul>{rows.map(row => {
        const sameBackend = hash(currentBackendIdentity32 ?? '') && currentBackendIdentity32 === row.backendIdentity32;
        const canOpen = openingAvailable && row.phase === 'Ready' && sameBackend;
        return <li key={row.id} data-testid={`native-recovery-${row.id}`}>
          <p><strong>{row.phase === 'Ready' ? 'Recovery record available' : 'Preparation incomplete'}</strong></p>
          <details><summary>Record details</summary><dl>
            <dt>Recovery record</dt><dd>{row.id}</dd>
            <dt>Unsigned lock transaction</dt><dd>{row.unsignedLockTxid}</dd>
            <dt>Backend identity</dt><dd>{row.backendIdentity32}</dd>
            <dt>Funding deadline</dt><dd>{formatDeadline(Number(row.fundingValidUntil))}</dd>
          </dl><p>A ready record does not prove the swap was funded or completed.</p></details>
          {row.phase === 'Pending' && <p>This preparation cannot be opened as a ready recovery record.</p>}
          {!sameBackend && <p>Cannot resume with the chosen backend. Select the original backend before opening this record.</p>}
          <div class="native-swap-stack"><Button testid={`native-recovery-open-${row.id}`} disabled={!canOpen} onClick={() => { if (canOpen) onOpen(row.id); }}>Open recovery record</Button>
          {onInspectFunded && <Button testid={`native-recovery-credit-${row.id}`} variant="secondary" disabled={!canOpen} onClick={() => { if(canOpen)onInspectFunded(row.id); }}>Check received payment</Button>}
          {onOpenPrivateP8 && <Button testid={`native-recovery-p8-${row.id}`} variant="secondary" disabled={!canOpen} onClick={() => { if(canOpen)onOpenPrivateP8(row.id); }}>Continue private Alice P8 case</Button>}</div>
        </li>;
      })}</ul>)}
    <Button testid="native-recovery-refresh" variant="secondary" disabled={!canRefresh || result.state === 'loading'} onClick={() => { if (canRefresh && result.state !== 'loading') onRefresh(); }}>
      {result.state === 'not-loaded' ? 'Load recovery records' : 'Refresh recovery records'}
    </Button>
  </section>;
}
