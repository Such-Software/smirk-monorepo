import type {NativeSwapDeadlineObservation} from '@smirk/core';
import {nativeSwapDeadlineObservation} from '@smirk/core';
import {formatRelative} from './swap-time';
function time(value:string|null):string {
 if(value===null)return 'Unknown until confirmed parent inclusion is observed';
 const seconds=BigInt(value),milliseconds=seconds*1000n;
 if(milliseconds>8_640_000_000_000_000n)return 'a date too far away to display';
 return `${new Date(Number(milliseconds)).toLocaleString()} (${formatRelative(Number(seconds))})`;
}
/** These estimates never enable a button or authorize a recovery effect. */
export function NativeSwapDeadlines({observation,utxoSymbol='LTC'}:{readonly observation:NativeSwapDeadlineObservation|null;readonly utxoSymbol?:'BTC'|'LTC'}) {
 const chain=utxoSymbol==='BTC'?'Bitcoin':'Litecoin';
 let value:NativeSwapDeadlineObservation|null;try{value=nativeSwapDeadlineObservation(observation);}catch{value=null;}
 return <section class="native-swap-panel native-swap-timing" data-testid="native-swap-deadlines" style={{display:'flex',flexDirection:'column',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Recovery timing</h3>
  <p>Timelocks use {chain} median time or block height. A local countdown cannot establish that a transaction is spendable.</p>
  {!value?<p role="status">Chain timing is unknown. Check the current chain state before continuing.</p>:<>
   <p>Selected backend observation at block {value.anchorHeight}. Chain median time: {time(value.chainMedianTime)}.</p>
   <dl><dt>Original {chain} refund maturity</dt><dd>{time(value.refundMaturesAtMtp)}</dd>
    <dt>Maker release safety cutoff</dt><dd>{time(value.releaseBeforeMtp)}</dd>
    {value.peerRecoveryMaturesAtMtp!==null&&<><dt>Peer {chain} recovery maturity</dt><dd>{time(value.peerRecoveryMaturesAtMtp)}</dd></>}
    {value.refundSpendMaturesAtHeight!==null&&<><dt>Original refund output recovery</dt><dd>{chain} block {value.refundSpendMaturesAtHeight}</dd></>}
    <dt>Observation time</dt><dd>{value.observedAt===null?'Unknown; refresh chain evidence':time(value.observedAt)}</dd></dl>
   <p>These are backend-relative observations, not independent chainwork verification. Fresh native checks and your approval are required for every recovery transaction.</p>
  </>}
 </section>;
}
