import type {ComponentChildren} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {Button} from './Button';
import {formatDeadline} from './swap-time';
import {copyText} from '../clipboard';

const shortId = (id: string) => id.length > 18 ? `${id.slice(0, 8)}\u2026${id.slice(-8)}` : id;
function TxRow({t}: {t: SwapTxid}) {
  const [copied, setCopied] = useState(false);
  return <div style={{display:'flex',flexDirection:'column',gap:2}}><dt style={{opacity:0.8}}>{t.label}</dt>
    <dd style={{margin:0,display:'flex',gap:10,alignItems:'center',flexWrap:'wrap'}}><code title={t.id} style={{fontFamily:'monospace',whiteSpace:'nowrap'}}>{shortId(t.id)}</code>
      <button type="button" aria-label={`Copy ${t.label} transaction ID`} onClick={() => { void copyText(t.id).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); }}
        style={{minHeight:32,padding:'2px 10px',font:'inherit',fontSize:12,cursor:'pointer',borderRadius:6,border:'1px solid var(--smirk-border-strong, var(--smirk-border))',background:'transparent',color:'inherit'}}>{copied ? 'Copied' : 'Copy'}</button>
      {t.explorerUrl && <a href={t.explorerUrl} target="_blank" rel="noopener noreferrer" style={{color:'var(--smirk-accent)'}}>View on explorer</a>}</dd></div>;
}

export type SwapStageState = 'done' | 'active' | 'pending' | 'failed';
export interface SwapStage { readonly id: string; readonly label: string; readonly state: SwapStageState; readonly detail?: string | undefined }
export interface SwapConfirmations { readonly label: string; readonly current: number; readonly required: number }
export interface SwapTxid { readonly label: string; readonly id: string; readonly explorerUrl?: string | null | undefined }
/** What happened, whether funds are safe, and what happens next. Required for every warning or error. */
export interface SwapNotice { readonly tone: 'info' | 'warn' | 'error'; readonly what: string; readonly funds: string; readonly next: string }
/** Structured result of a swap. Recorders read it from data-testid="swap-outcome" data-outcome. */
/** 'refund-sent' means the refund broadcast was accepted; 'refunded' is reserved for a confirmed refund. */
export type SwapOutcomeKind = 'in-progress' | 'monitoring-paused' | 'expired' | 'refund-sent' | 'refunded' | 'complete' | 'failed';
export interface SwapOutcome { readonly kind: SwapOutcomeKind; readonly label: string; readonly detail?: string | undefined }
/** Quiet waiting copy. Only `headline` changes are announced; routine check times stay silent. */
export interface SwapWaiting { readonly headline: string; readonly lines: readonly string[]; readonly checked?: string | undefined }
export interface SwapRecoveryInfo { readonly summary: string; readonly refundAtSec?: number | undefined; readonly auto: boolean }
export interface NativeSwapProgressProps {
  readonly title: string;
  readonly youSend: string; readonly youGet: string;
  readonly stages: readonly SwapStage[];
  readonly confirmations?: readonly SwapConfirmations[] | undefined;
  readonly expiresAtSec?: number | undefined; readonly expiresLabel?: string | undefined;
  readonly notice?: SwapNotice | undefined;
  readonly txids?: readonly SwapTxid[] | undefined;
  readonly recovery?: SwapRecoveryInfo | undefined;
  readonly primary?: { readonly label: string; readonly onClick: () => void; readonly disabled?: boolean | undefined } | undefined;
  readonly secondary?: { readonly label: string; readonly onClick: () => void } | undefined;
  readonly done?: boolean | undefined;
  readonly outcome?: SwapOutcome | undefined;
  /** A deadline the user can act on, already phrased, e.g. "Lock your WOW before 11:15 PM". */
  readonly actionDeadline?: string | undefined;
  readonly waiting?: SwapWaiting | undefined;
  /** Collapse the timeline, transaction IDs and recovery text under Details. Defaults to a narrow-viewport check. */
  readonly compact?: boolean | undefined;
  readonly nowMs?: number | undefined;
  readonly children?: ComponentChildren | undefined;
}
const mark: Record<SwapStageState, string> = { done: '✓', active: '●', pending: '○', failed: '!' };
const toneColor = { info: 'var(--smirk-accent)', warn: 'var(--smirk-warning, #b7791f)', error: 'var(--smirk-danger, #c53030)' } as const;
function useNow(fixed?: number): number {
  const [now, setNow] = useState(fixed ?? Date.now());
  useEffect(() => { if (fixed !== undefined) { setNow(fixed); return; } const t = setInterval(() => setNow(Date.now()), 15000); return () => clearInterval(t); }, [fixed]);
  return now;
}
function useNarrow(fixed?: boolean): boolean {
  const query = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 420px)').matches;
  const [narrow, setNarrow] = useState(fixed ?? query());
  useEffect(() => {
    if (fixed !== undefined) { setNarrow(fixed); return; }
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia('(max-width: 420px)'), update = () => setNarrow(list.matches);
    list.addEventListener?.('change', update); return () => list.removeEventListener?.('change', update);
  }, [fixed]);
  return narrow;
}
/** One progress screen for the whole swap. Presentational only: it never authorizes anything. */
export function NativeSwapProgress(p: NativeSwapProgressProps) {
  const now = useNow(p.nowMs), compact = useNarrow(p.compact), [detailsOpen, setDetailsOpen] = useState(false);
  const active = p.stages.findIndex(s => s.state === 'active' || s.state === 'failed');
  const doneCount = p.stages.filter(s => s.state === 'done').length;
  const outcome = p.outcome ?? (p.done ? { kind: 'complete' as const, label: 'Swap complete' } : { kind: 'in-progress' as const, label: p.title });
  const finished = outcome.kind !== 'in-progress';
  const current = active >= 0 ? p.stages[active] : undefined;
  const stepText = outcome.kind === 'complete' ? 'All steps finished' : finished ? outcome.label
    : `Step ${Math.min(active < 0 ? doneCount + 1 : active + 1, p.stages.length)} of ${p.stages.length}${current ? `: ${current.label}` : ''}`;
  const timeline = <ol style={{listStyle:'none',margin:0,padding:0,display:'flex',flexDirection:'column',gap:8}}>
      {p.stages.map(s => <li key={s.id} data-state={s.state} style={{display:'flex',flexDirection:'row',borderTop:'none',paddingTop:0,gap:10,alignItems:'flex-start',opacity:s.state === 'pending' ? 0.55 : 1}}>
        <span aria-hidden="true" style={{width:20,textAlign:'center',flex:'none',color:s.state === 'failed' ? toneColor.error : s.state === 'pending' ? 'inherit' : 'var(--smirk-accent)',fontWeight:700}}>{mark[s.state]}</span>
        <span style={{display:'flex',flexDirection:'column',minWidth:0}}>
          <span style={{fontSize:14,fontWeight:s.state === 'active' ? 600 : 400}}>{s.label}<span class="sr-only" style={{position:'absolute',left:-9999}}> ({s.state})</span></span>
          {s.detail && <span style={{fontSize:12,opacity:0.8}}>{s.detail}</span>}
        </span></li>)}
    </ol>;
  const recovery = p.recovery && <div data-testid="swap-recovery" style={{fontSize:13,border:'1px solid var(--smirk-border)',borderRadius:8,padding:'8px 12px'}}>
      <strong>{p.recovery.auto ? 'Automatic refund is armed.' : 'Your refund path is saved.'}</strong> {p.recovery.summary}
      {p.recovery.refundAtSec !== undefined && <> Refund {formatDeadline(p.recovery.refundAtSec, now, 'matures')}.</>}</div>;
  const txids = p.txids && p.txids.length > 0 && <dl data-testid="swap-txids" style={{margin:0,fontSize:12,display:'flex',flexDirection:'column',gap:6}}>
      {p.txids.map(t => <TxRow key={t.id} t={t}/>)}</dl>;
  return <section data-testid="native-swap-progress" style={{display:'flex',flexDirection:'column',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
    <header style={{display:'flex',flexDirection:'column',gap:4}}>
      <h2 style={{margin:0,fontSize:18}}>{finished ? outcome.label : p.waiting?.headline ?? p.title}</h2>
      <p style={{margin:0,fontSize:14}} data-testid="swap-terms">You send <strong>{p.youSend}</strong>, you get <strong>{p.youGet}</strong>.</p>
      <p data-testid="swap-outcome" data-outcome={outcome.kind} style={{margin:0,fontSize:13,opacity:finished ? 1 : 0.8}}>{finished ? outcome.detail ?? outcome.label : 'In progress'}</p>
      {!finished && p.actionDeadline && <p style={{margin:0,fontSize:14,fontWeight:600}} data-testid="swap-action-deadline">{p.actionDeadline}</p>}
      {!finished && p.expiresAtSec !== undefined && <p style={{margin:0,fontSize:13,opacity:0.8}} data-testid="swap-deadline">{p.expiresLabel ?? 'This swap'} {formatDeadline(p.expiresAtSec, now)}.</p>}
    </header>
    {!finished && p.waiting && <div data-testid="swap-waiting" style={{display:'flex',flexDirection:'column',gap:4,fontSize:13}}>
      {p.waiting.lines.map(line => <p key={line} style={{margin:0}}>{line}</p>)}
      {p.waiting.checked && <p style={{margin:0,opacity:0.8}} data-testid="swap-last-checked">{p.waiting.checked} · <button type="button" data-testid="swap-view-details" onClick={() => setDetailsOpen(true)}
        style={{padding:0,border:'none',background:'transparent',color:'var(--smirk-accent)',font:'inherit',cursor:'pointer',textDecoration:'underline'}}>View details</button></p>}
    </div>}
    {p.notice && <div role={p.notice.tone === 'error' ? 'alert' : 'status'} data-testid="swap-notice"
      style={{borderLeft:`4px solid ${toneColor[p.notice.tone]}`,padding:'8px 12px',background:'var(--smirk-bg-elevated, var(--smirk-bg))',borderRadius:8,fontSize:13,display:'flex',flexDirection:'column',gap:4}}>
      <span><strong>What happened:</strong> {p.notice.what}</span>
      <span><strong>Your funds:</strong> {p.notice.funds}</span>
      <span><strong>Next:</strong> {p.notice.next}</span>
    </div>}
    <div style={{fontSize:12,opacity:0.8}} aria-live="polite" data-testid="swap-step">{stepText}</div>
    {!compact && timeline}
    {p.confirmations?.map(c => <div key={c.label} data-testid="swap-confirmations" style={{fontSize:13}}>
      <div style={{display:'flex',justifyContent:'space-between'}}><span>{c.label}</span><span>{Math.min(c.current, c.required)} of {c.required} confirmations</span></div>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={c.required} aria-valuenow={Math.min(c.current, c.required)} style={{height:6,borderRadius:3,background:'var(--smirk-border)',marginTop:4}}>
        <div style={{height:6,borderRadius:3,background:'var(--smirk-accent)',width:`${Math.min(100, c.required ? c.current / c.required * 100 : 0)}%`}}/></div></div>)}
    {!compact && recovery}
    {!compact && txids}
    {compact && <details data-testid="swap-details" open={detailsOpen} onToggle={event => setDetailsOpen((event.currentTarget as HTMLDetailsElement).open)}>
      <summary>Details</summary><div style={{display:'flex',flexDirection:'column',gap:12,marginTop:8}}>{timeline}{recovery}{txids}</div></details>}
    {p.children}
    {p.primary && <Button testid="swap-primary" disabled={p.primary.disabled === true} onClick={p.primary.onClick}>{p.primary.label}</Button>}
    {p.secondary && <Button testid="swap-secondary" variant="secondary" onClick={p.secondary.onClick}>{p.secondary.label}</Button>}
  </section>;
}
