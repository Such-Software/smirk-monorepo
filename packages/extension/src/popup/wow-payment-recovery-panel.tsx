import { useEffect, useRef, useState } from 'preact/hooks';
import type { UnlockedWallet } from '@smirk/core';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';
import { formatAmountWithTicker } from '@smirk/ui';
import { actOnWowRecovery, readWowRecovery, type WowRecoveryAction, type WowRecoveryRow } from './wow-payment-recovery';

/** An explicit read and one explicit action at a time; it never submits on load. */
export function WowPaymentRecoveryPanel({wallet}:{wallet:UnlockedWallet}) {
  const [snapshot,setSnapshot]=useState<{wallet:UnlockedWallet;rows:readonly WowRecoveryRow[]}|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const rows=snapshot?.wallet===wallet?snapshot.rows:null;
  const active=useRef<AbortController|null>(null),generation=useRef(0),mounted=useRef(false),currentWallet=useRef(wallet);currentWallet.current=wallet;
  useEffect(()=>{mounted.current=true;generation.current++;setSnapshot(null);setMessage('');return()=>{mounted.current=false;generation.current++;active.current?.abort();};},[wallet]);
  useEffect(()=>{const hidden=()=>{if(document.visibilityState!=='visible'){generation.current++;active.current?.abort();setSnapshot(null);setBusy(false);}};document.addEventListener('visibilitychange',hidden);return()=>document.removeEventListener('visibilitychange',hidden);},[]);
  const run=async (work:(signal:AbortSignal)=>Promise<readonly WowRecoveryRow[]>)=>{
    if(!mounted.current||currentWallet.current!==wallet||active.current||document.visibilityState!=='visible')return;
    const controller=new AbortController(),epoch=generation.current;active.current=controller;setBusy(true);setMessage('');
    try {const result=await work(controller.signal);if(!controller.signal.aborted&&epoch===generation.current)setSnapshot({wallet,rows:result});}
    catch(error) {if(!controller.signal.aborted&&epoch===generation.current){setSnapshot(null);setMessage(error instanceof WowLedgerRefusal && error.cause==='ledger_enrollment_required'
      ? 'Protected WOW payment records have not been set up on this device. They can be set up when you make a WOW payment.'
      : 'Payment recovery is unavailable. Unlock the same wallet and check the selected server.');}}
    finally {if(active.current===controller)active.current=null;if(epoch===generation.current)setBusy(false);}
  };
  const action=(row:WowRecoveryRow,kind:WowRecoveryAction,label:string)=>{
    if(!mounted.current||currentWallet.current!==wallet||active.current||document.visibilityState!=='visible')return;
    if(!window.confirm(`${label}\n\n${formatAmountWithTicker(BigInt(row.amountAtomic),'wow')} to ${row.recipient}\nMaximum fee: ${formatAmountWithTicker(BigInt(row.maxFeeAtomic),'wow')}`))return;
    void run(async signal=>{const status=await actOnWowRecovery(wallet,row,kind,signal);const result=await readWowRecovery(wallet,signal);
      if(!signal.aborted&&kind==='check')setMessage(status==='confirmed'?'The selected server reported this payment in a block. Network chainwork is not independently checked.':status==='conflicted'?'The selected server reported another transaction spending an input from this payment. Network chainwork is not independently checked.':'The selected server could not confirm this payment yet.');return result;});
  };
  return <details data-testid="wow-payment-recovery"><summary>Review an unfinished WOW payment</summary>
    <p>Review saved payment details before continuing.</p>
    <button type="button" data-testid="wow-recovery-read" disabled={busy} onClick={()=>void run(signal=>readWowRecovery(wallet,signal))}>Check saved payments</button>
    {message&&<p role="status">{message}</p>}
    {rows&&rows.length===0&&<p>No unfinished ordinary WOW payments were found.</p>}
    {rows?.map(row=><section key={row.operation32}>
      <p>{formatAmountWithTicker(BigInt(row.amountAtomic),'wow')} to {row.recipient}</p>
      {row.feeAtomic!==null?<p>Fee: {formatAmountWithTicker(BigInt(row.feeAtomic),'wow')}</p>:<p>Maximum fee: {formatAmountWithTicker(BigInt(row.maxFeeAtomic),'wow')}</p>}
      {row.transaction32&&<p>Transaction: {row.transaction32}</p>}
      {row.kind==='ControlledWow'?<p>This payment requires its original authorization.</p>:
       row.phase==='Signed'&&row.attempt!=='none'?<p>Submission status is unknown. Check the transaction before sending again.</p>:
       row.phase==='PreparingStarted'?<p>Preparation was interrupted before signing.</p>:
       row.phase==='SigningStarted'?<p>Signing was interrupted. You can continue this saved payment.</p>:
       row.phase==='Signed'?<p>Signed payment saved, not yet submitted.</p>:<p>Payment is not yet signed.</p>}
      {row.kind==='OrdinaryWow'&&['Reserved','PreparingStarted'].includes(row.phase)&&<button type="button" data-testid="wow-recovery-release" disabled={busy} onClick={()=>action(row,'release','Release this unsigned payment?')}>Release unsigned payment</button>}
      {row.kind==='OrdinaryWow'&&['Reserved','Prepared','SigningStarted'].includes(row.phase)&&<button type="button" data-testid="wow-recovery-sign" disabled={busy} onClick={()=>action(row,'prepare-sign','Prepare and sign this saved payment?')}>Prepare and sign</button>}
      {row.kind==='OrdinaryWow'&&row.phase==='Signed'&&row.attempt==='none'&&<button type="button" data-testid="wow-recovery-broadcast" disabled={busy} onClick={()=>action(row,'broadcast','Submit this signed payment?')}>Submit signed payment</button>}
      {row.phase==='Signed'&&['intent','unknown'].includes(row.attempt)&&<button type="button" data-testid="wow-recovery-check" disabled={busy} onClick={()=>action(row,'check','Check this payment with the selected server?')}>Check payment</button>}
    </section>)}
  </details>;
}
