import { useEffect, useRef, useState } from 'preact/hooks';
import type { NativePrivacyAsset,UnlockedWallet } from '@smirk/core';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';
import { formatAmountWithTicker } from '@smirk/ui';
import { actOnWowRecovery, readWowRecovery, type WowRecoveryAction, type WowRecoveryRow } from './wow-payment-recovery';
import { confirmAction, confirmUnsignedRelease } from './action-dialog';

/** An explicit read and one explicit action at a time; it never submits on load. */
export function WowPaymentRecoveryPanel({wallet, asset='wow', panelRef, onReleased, tipReview=false}: {
  wallet: UnlockedWallet;
  asset?: NativePrivacyAsset;
  panelRef?: { current: HTMLDetailsElement | null };
  onReleased?: () => void;
  /** A tip can inspect or release an unsigned reservation, never fund a saved recipient. */
  tipReview?: boolean;
}) {
  const [snapshot,setSnapshot]=useState<{wallet:UnlockedWallet;rows:readonly WowRecoveryRow[];asset:NativePrivacyAsset}|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[confirming,setConfirming]=useState(false);
  const [page,setPage]=useState(0);
  const rows=snapshot?.wallet===wallet&&snapshot.asset===asset?snapshot.rows:null;
  const active=useRef<AbortController|null>(null),consent=useRef<AbortController|null>(null),generation=useRef(0),mounted=useRef(false),currentWallet=useRef(wallet),currentAsset=useRef(asset),currentRows=useRef(rows);currentWallet.current=wallet;currentAsset.current=asset;currentRows.current=rows;
  const releasing = useRef<AbortSignal | null>(null);
  const retirePending=()=>{active.current?.abort();consent.current?.abort();active.current=null;consent.current=null;releasing.current=null;};
  useEffect(()=>{mounted.current=true;generation.current++;setPage(0);setSnapshot(null);setMessage('');setBusy(false);setConfirming(false);return()=>{mounted.current=false;generation.current++;retirePending();};},[wallet,asset]);
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === 'visible') return;
      const interrupted = releasing.current !== null;
      generation.current++;
      retirePending();
      setSnapshot(null);
      setMessage(interrupted ? 'Release status unknown. Check saved payments again.' : '');
      setBusy(false);
      setConfirming(false);
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, []);
  const run=async (work:(signal:AbortSignal)=>Promise<readonly WowRecoveryRow[]>)=>{
    if(!mounted.current||(currentWallet.current!==wallet||currentAsset.current!==asset)||active.current||consent.current||document.visibilityState!=='visible')return;
    const controller=new AbortController(),epoch=generation.current;active.current=controller;setBusy(true);setMessage('');
    try {const result=await work(controller.signal);if(!controller.signal.aborted&&mounted.current&&(currentWallet.current===wallet&&currentAsset.current===asset)&&epoch===generation.current)setSnapshot({wallet,asset,rows:result});}
    catch(error) {if(!controller.signal.aborted&&mounted.current&&(currentWallet.current===wallet&&currentAsset.current===asset)&&epoch===generation.current){setSnapshot(null);setMessage(error instanceof WowLedgerRefusal && error.cause==='ledger_enrollment_required'
      ? `Protected ${asset.toUpperCase()} payment records have not been set up on this device. They can be set up when you make a payment.`
      : error instanceof WowLedgerRefusal && error.cause === 'original_operation_route'
      ? 'This payment belongs to another server. Select its original server in Settings, then check again.'
      : error instanceof WowLedgerRefusal && error.cause === 'ledger_snapshot_changed'
      ? 'This payment changed. Check saved payments again.'
      : releasing.current === controller.signal
      ? 'Release status unknown. Check saved payments again.'
      : 'Payment recovery is unavailable. Unlock the same wallet and check the selected server.');}}
    finally {if(releasing.current===controller.signal)releasing.current=null;if(active.current===controller)active.current=null;if(mounted.current&&(currentWallet.current===wallet&&currentAsset.current===asset)&&epoch===generation.current)setBusy(false);}
  };
  const action=async (row:WowRecoveryRow,kind:WowRecoveryAction,label = '')=>{
    if(tipReview && kind !== 'release' && kind !== 'check') return;
    if(!mounted.current||(currentWallet.current!==wallet||currentAsset.current!==asset)||active.current||consent.current||!currentRows.current?.includes(row)||document.visibilityState!=='visible')return;
    const controller=new AbortController(),epoch=generation.current;consent.current=controller;setConfirming(true);
    try {
      const details = `${formatAmountWithTicker(BigInt(row.amountAtomic),asset)} to ${row.recipient}\nMaximum fee: ${formatAmountWithTicker(BigInt(row.maxFeeAtomic),asset)}`;
      const agreed = kind === 'release'
        ? await confirmUnsignedRelease(details, controller.signal)
        : await confirmAction(`${label}\n\n${details}`, controller.signal);
      if(!agreed||controller.signal.aborted||!mounted.current||(currentWallet.current!==wallet||currentAsset.current!==asset)||epoch!==generation.current||!currentRows.current?.includes(row)||document.visibilityState!=='visible')return;
      consent.current=null;setConfirming(false);
      await run(async signal=>{
        if (kind === 'release') releasing.current = signal;
        const status=await actOnWowRecovery(wallet,row,kind,signal,asset);const result=await readWowRecovery(wallet,signal,page,asset);
        if(!signal.aborted&&mounted.current&&(currentWallet.current===wallet&&currentAsset.current===asset)&&epoch===generation.current){
          if (kind === 'release') {
            if (result.some(saved => saved.operation32 === row.operation32)) {
              setMessage('Release could not be verified. Check saved payments again.');
            } else {
              setMessage(`Unsigned ${asset.toUpperCase()} payment released. Nothing was sent.`);
              onReleased?.();
            }
          } else if(kind==='check')setMessage(status==='confirmed'?'The selected server reported this payment in a block. Network chainwork is not independently checked.':status==='conflicted'?'The selected server reported another transaction spending an input from this payment. Network chainwork is not independently checked.':'The selected server could not confirm this payment yet.');
          else if(kind==='retry'||kind==='broadcast')setMessage(status==='submitted'?'The selected server accepted the saved transaction. Confirmation is still required.':'The submission outcome is unknown. The same signed payment remains saved.');
        }return result;});
    } catch {
      if(mounted.current&&(currentWallet.current===wallet&&currentAsset.current===asset)&&epoch===generation.current)setMessage('Payment recovery confirmation is unavailable. Close this screen and try again.');
    } finally {
      if(consent.current===controller){consent.current=null;if(mounted.current&&(currentWallet.current===wallet&&currentAsset.current===asset))setConfirming(false);}
    }
  };
  return <details open={tipReview || undefined} ref={panelRef ?? null} style={{overflowWrap:'anywhere', minWidth:0}} data-testid={`${asset}-payment-recovery`}><summary style={tipReview ? {minHeight:44, cursor:'pointer'} : undefined}>Review saved {asset.toUpperCase()} payments</summary>
    {!tipReview && <p>Check the amount and recipient before continuing.</p>}
    <button type="button" style={{minHeight:44, maxWidth:'100%', whiteSpace:'normal'}} data-testid={`${asset}-recovery-read`} disabled={busy||confirming} onClick={()=>void run(signal=>readWowRecovery(wallet,signal,page,asset))}>Check saved payments</button>
    {!tipReview && <button type="button" style={{minHeight:44}} disabled={busy||confirming||page===0} onClick={()=>{const next=page-1;setPage(next);void run(signal=>readWowRecovery(wallet,signal,next,asset));}}>Newer records</button>}
    {!tipReview && <button type="button" style={{minHeight:44}} disabled={busy||confirming} onClick={()=>{const next=page+1;setPage(next);void run(signal=>readWowRecovery(wallet,signal,next,asset));}}>Older records</button>}
    {message&&<p role="status" data-testid={`${asset}-recovery-status`}>{message}</p>}
    {!message&&rows&&rows.length===0&&<p>No ordinary {asset.toUpperCase()} payments were found on this page.</p>}
    {rows?.filter(row => !tipReview || row.attempt !== 'submitted').map(row=><section key={row.operation32}>
      <p>{formatAmountWithTicker(BigInt(row.amountAtomic),asset)} to {row.recipient}</p>
      {row.feeAtomic!==null?<p>Fee: {formatAmountWithTicker(BigInt(row.feeAtomic),asset)}</p>:<p>Maximum fee: {formatAmountWithTicker(BigInt(row.maxFeeAtomic),asset)}</p>}
      {row.transaction32&&<p>Transaction: {row.transaction32}</p>}
      {row.kind===(asset==='wow'?'ControlledWow':'ControlledXmr')?<p>This payment requires its original authorization.</p>:
       tipReview && row.phase==='Signed' && row.attempt==='none'?<p>Review this saved payment in Send before continuing. Do not send it twice.</p>:
       tipReview && ['Prepared','SigningStarted'].includes(row.phase)?<p>This payment was never signed. Release it to free its funds.</p>:
       row.attempt==='confirmed'?<p>Last check found this payment on chain.</p>:
       row.attempt==='conflict'?<p>Last check found another transaction spending these inputs.</p>:
       row.phase==='Signed'&&row.attempt==='submitted'?<p>The server accepted this payment. Check its current block inclusion below.</p>:
       row.phase==='Signed'&&row.attempt!=='none'?<p>Submission status is unknown. Check the transaction before sending again.</p>:
       row.phase==='PreparingStarted'?<p>Preparation was interrupted before signing.</p>:
       row.phase==='SigningStarted'?<p>Signing was interrupted. You can continue this saved payment.</p>:
       row.phase==='Signed'?<p>Signed payment saved, not yet submitted.</p>:<p>Payment is not yet signed.</p>}
      {row.kind===(asset==='wow'?'OrdinaryWow':'OrdinaryXmr')&&['Reserved','PreparingStarted','Prepared','SigningStarted'].includes(row.phase)&&row.transaction32===null&&<button type="button" style={{minHeight:44, maxWidth:'100%', whiteSpace:'normal'}} data-testid={`${asset}-recovery-release`} disabled={busy||confirming} aria-live="polite" onClick={()=>void action(row,'release')}>{busy && releasing.current ? 'Releasing…' : 'Release unsigned payment'}</button>}
      {!tipReview&&row.kind===(asset==='wow'?'OrdinaryWow':'OrdinaryXmr')&&['Reserved','Prepared','SigningStarted'].includes(row.phase)&&<button type="button" data-testid={`${asset}-recovery-sign`} disabled={busy||confirming} onClick={()=>void action(row,'prepare-sign','Prepare and sign this saved payment?')}>Prepare and sign</button>}
      {!tipReview&&row.kind===(asset==='wow'?'OrdinaryWow':'OrdinaryXmr')&&row.phase==='Signed'&&row.attempt==='none'&&<button type="button" data-testid={`${asset}-recovery-broadcast`} disabled={busy||confirming} onClick={()=>void action(row,'broadcast','Submit this signed payment?')}>Submit signed payment</button>}
      {!tipReview&&row.kind===(asset==='wow'?'OrdinaryWow':'OrdinaryXmr')&&row.phase==='Signed'&&['intent','unknown'].includes(row.attempt)&&<button type="button" data-testid={`${asset}-recovery-retry`} disabled={busy||confirming} onClick={()=>void action(row,'retry','Resubmit the exact saved signed payment?')}>Resubmit exact payment</button>}
      {row.phase==='Signed'&&['intent','unknown','submitted','confirmed','conflict'].includes(row.attempt)&&<button type="button" data-testid={`${asset}-recovery-check`} disabled={busy||confirming} onClick={()=>void action(row,'check','Check this payment with the selected server?')}>Check payment</button>}
    </section>)}
  </details>;
}
