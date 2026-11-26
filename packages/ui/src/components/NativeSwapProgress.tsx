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
  readonly done?: boolean | undefined;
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
/** One progress screen for the whole swap. Presentational only: it never authorizes anything. */
export function NativeSwapProgress(p: NativeSwapProgressProps) {
  const now = useNow(p.nowMs);
  const active = p.stages.findIndex(s => s.state === 'active' || s.state === 'failed');
  const doneCount = p.stages.filter(s => s.state === 'done').length;
  return <section data-testid="native-swap-progress" style={{display:'flex',flexDirection:'column',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
    <header style={{display:'flex',flexDirection:'column',gap:4}}>
      <h2 style={{margin:0,fontSize:18}}>{p.done ? 'Swap complete' : p.title}</h2>
      <p style={{margin:0,fontSize:14}}>You send <strong>{p.youSend}</strong>, you get <strong>{p.youGet}</strong>.</p>
      {!p.done && p.expiresAtSec !== undefined && <p style={{margin:0,fontSize:13,opacity:0.8}} data-testid="swap-deadline">{p.expiresLabel ?? 'This swap'} {formatDeadline(p.expiresAtSec, now)}.</p>}
    </header>
    {p.notice && <div role={p.notice.tone === 'error' ? 'alert' : 'status'} data-testid="swap-notice"
      style={{borderLeft:`4px solid ${toneColor[p.notice.tone]}`,padding:'8px 12px',background:'var(--smirk-bg-elevated, var(--smirk-bg))',borderRadius:8,fontSize:13,display:'flex',flexDirection:'column',gap:4}}>
      <span><strong>What happened:</strong> {p.notice.what}</span>
      <span><strong>Your funds:</strong> {p.notice.funds}</span>
      <span><strong>Next:</strong> {p.notice.next}</span>
    </div>}
    <div style={{fontSize:12,opacity:0.8}} aria-live="polite">{p.done ? 'All steps finished' : `Step ${Math.min(active < 0 ? doneCount + 1 : active + 1, p.stages.length)} of ${p.stages.length}`}</div>
    <ol style={{listStyle:'none',margin:0,padding:0,display:'flex',flexDirection:'column',gap:8}}>
      {p.stages.map(s => <li key={s.id} data-state={s.state} style={{display:'flex',flexDirection:'row',borderTop:'none',paddingTop:0,gap:10,alignItems:'flex-start',opacity:s.state === 'pending' ? 0.55 : 1}}>
        <span aria-hidden="true" style={{width:20,textAlign:'center',flex:'none',color:s.state === 'failed' ? toneColor.error : s.state === 'pending' ? 'inherit' : 'var(--smirk-accent)',fontWeight:700}}>{mark[s.state]}</span>
        <span style={{display:'flex',flexDirection:'column',minWidth:0}}>
          <span style={{fontSize:14,fontWeight:s.state === 'active' ? 600 : 400}}>{s.label}<span class="sr-only" style={{position:'absolute',left:-9999}}> ({s.state})</span></span>
          {s.detail && <span style={{fontSize:12,opacity:0.8}}>{s.detail}</span>}
        </span></li>)}
    </ol>
    {p.confirmations?.map(c => <div key={c.label} data-testid="swap-confirmations" style={{fontSize:13}}>
      <div style={{display:'flex',justifyContent:'space-between'}}><span>{c.label}</span><span>{Math.min(c.current, c.required)} of {c.required} confirmations</span></div>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={c.required} aria-valuenow={Math.min(c.current, c.required)} style={{height:6,borderRadius:3,background:'var(--smirk-border)',marginTop:4}}>
        <div style={{height:6,borderRadius:3,background:'var(--smirk-accent)',width:`${Math.min(100, c.required ? c.current / c.required * 100 : 0)}%`}}/></div></div>)}
    {p.recovery && <div data-testid="swap-recovery" style={{fontSize:13,border:'1px solid var(--smirk-border)',borderRadius:8,padding:'8px 12px'}}>
      <strong>{p.recovery.auto ? 'Automatic refund is armed.' : 'Your refund path is saved.'}</strong> {p.recovery.summary}
      {p.recovery.refundAtSec !== undefined && <> Refund {formatDeadline(p.recovery.refundAtSec, now, 'matures')}.</>}</div>}
    {p.txids && p.txids.length > 0 && <dl data-testid="swap-txids" style={{margin:0,fontSize:12,display:'flex',flexDirection:'column',gap:6}}>
      {p.txids.map(t => <TxRow key={t.id} t={t}/>)}</dl>}
    {p.children}
    {p.primary && <Button testid="swap-primary" disabled={p.primary.disabled === true} onClick={p.primary.onClick}>{p.primary.label}</Button>}
  </section>;
}
