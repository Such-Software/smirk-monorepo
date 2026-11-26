import {Button} from './Button';
import {formatDeadline} from './swap-time';

export interface NativeSwapQuoteProps {
  readonly sendSymbol: string; readonly getSymbol: string; readonly youSend: string; readonly youGet: string; readonly rate: string;
  readonly fees: readonly Readonly<{label: string; value: string}>[];
  readonly roughTime: string; readonly expiresAtSec?: number; readonly nowMs?: number;
  readonly notice?: string | undefined; readonly busy?: boolean | undefined;
  /** Refund wait in hours if the other side stops. */
  readonly refundHours?: number | undefined;
  /** True only once automatic refund has shipped. Until then the copy says the user can refund, not that it happens by itself. */
  readonly autoRefund?: boolean | undefined;
  readonly onConfirm: () => void; readonly onBack?: () => void;
}
function refundCopy(p: NativeSwapQuoteProps): string {
  const when = p.refundHours === undefined ? 'after the lock expires' : `after about ${p.refundHours} h`;
  return p.autoRefund
    ? `Both sides lock funds on-chain. If they stop, your ${p.sendSymbol} is refunded automatically ${when}.`
    : `Both sides lock funds on-chain. If they stop, you can refund your ${p.sendSymbol} ${when}. Keep your recovery file.`;
}
/** The one review screen before a swap starts. The caller owns the real consent dialog. */
export function NativeSwapQuote(p: NativeSwapQuoteProps) {
  const row = (k: string, v: string) => <div key={k} style={{display:'flex',justifyContent:'space-between',gap:12,fontSize:13}}><span style={{opacity:0.8}}>{k}</span><span style={{textAlign:'right',minWidth:0}}>{v}</span></div>;
  return <section data-testid="native-swap-quote" style={{display:'flex',flexDirection:'column',gap:12,minWidth:0,overflowWrap:'anywhere'}}>
    <h2 style={{margin:0,fontSize:18}}>Swap {p.sendSymbol} {'\u2192'} {p.getSymbol}</h2>
    <div style={{border:'1px solid var(--smirk-border-strong, var(--smirk-border))',borderRadius:12,padding:12,display:'flex',flexDirection:'column',gap:8,background:'var(--smirk-bg-elevated, var(--smirk-bg))'}}>
      <div><div style={{fontSize:12,opacity:0.8}}>You send</div><div style={{fontSize:20,fontWeight:700}}>{p.youSend}</div></div>
      <div><div style={{fontSize:12,opacity:0.8}}>You get</div><div style={{fontSize:20,fontWeight:700}}>{p.youGet}</div></div>
      {row('Rate', p.rate)}
      {p.fees.map(f => row(f.label, f.value))}
      {row('Usually takes', p.roughTime)}
      {p.expiresAtSec !== undefined && row('Offer', formatDeadline(p.expiresAtSec, p.nowMs))}
    </div>
    <p style={{margin:0,fontSize:12,opacity:0.8}}>{p.notice ?? refundCopy(p)}</p>
    <Button testid="swap-confirm" disabled={p.busy === true} onClick={p.onConfirm}>{p.busy ? 'Starting...' : 'Confirm and start swap'}</Button>
    {p.onBack && <Button variant="secondary" onClick={p.onBack}>Back</Button>}
  </section>;
}
