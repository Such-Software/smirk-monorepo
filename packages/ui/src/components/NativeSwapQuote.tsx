import {Button} from './Button';
import {formatDeadline} from './swap-time';

export interface NativeSwapQuoteProps {
  readonly pairLabel: string; readonly youSend: string; readonly youGet: string; readonly rate: string;
  readonly fees: readonly Readonly<{label: string; value: string}>[];
  readonly roughTime: string; readonly expiresAtSec?: number; readonly nowMs?: number;
  readonly notice?: string; readonly busy?: boolean;
  readonly onConfirm: () => void; readonly onBack?: () => void;
}
/** The one review screen before a swap starts. The caller owns the real consent dialog. */
export function NativeSwapQuote(p: NativeSwapQuoteProps) {
  const row = (k: string, v: string) => <div key={k} style={{display:'flex',justifyContent:'space-between',gap:12,fontSize:13}}><span style={{opacity:0.8}}>{k}</span><span style={{textAlign:'right',minWidth:0}}>{v}</span></div>;
  return <section data-testid="native-swap-quote" style={{display:'flex',flexDirection:'column',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
    <h2 style={{margin:0,fontSize:18}}>{p.pairLabel}</h2>
    <div style={{border:'1px solid var(--smirk-border-strong, var(--smirk-border))',borderRadius:12,padding:12,display:'flex',flexDirection:'column',gap:8,background:'var(--smirk-bg-elevated, var(--smirk-bg))'}}>
      <div><div style={{fontSize:12,opacity:0.8}}>You send</div><div style={{fontSize:20,fontWeight:700}}>{p.youSend}</div></div>
      <div><div style={{fontSize:12,opacity:0.8}}>You get</div><div style={{fontSize:20,fontWeight:700}}>{p.youGet}</div></div>
      {row('Rate', p.rate)}
      {p.fees.map(f => row(f.label, f.value))}
      {row('Usually takes', p.roughTime)}
      {p.expiresAtSec !== undefined && row('Offer', formatDeadline(p.expiresAtSec, p.nowMs))}
    </div>
    <p style={{margin:0,fontSize:12,opacity:0.8}}>{p.notice ?? 'Both sides lock funds on-chain. If the other side stops, your funds are refunded automatically.'}</p>
    <Button testid="swap-confirm" disabled={p.busy === true} onClick={p.onConfirm}>{p.busy ? 'Starting...' : 'Confirm and start swap'}</Button>
    {p.onBack && <Button variant="secondary" onClick={p.onBack}>Back</Button>}
  </section>;
}
