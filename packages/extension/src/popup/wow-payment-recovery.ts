/** Popup access to the current wallet's durable ordinary WOW payment rows. */
import { WalletKeystore, type NativePrivacyAsset,type UnlockedWallet } from '@smirk/core';
import { assertPrivacySpendAdmission } from '@smirk/core/internal/wallet-authority';
import { authorizeOperation, assertOperationSession } from './operation-auth';
import { ensureWasmInit } from './wasm-init';

type RecoverySummary = ReturnType<ReturnType<typeof WalletKeystore.wowSpendGateFor>['listOrdinaryRecovery']>[number];
export type WowRecoveryRow = RecoverySummary;
export type WowRecoveryAction = 'release' | 'prepare-sign' | 'broadcast' | 'retry' | 'check';

export async function readWowRecovery(wallet: UnlockedWallet, signal: AbortSignal, page = 0,asset:NativePrivacyAsset='wow'): Promise<readonly WowRecoveryRow[]> {
  if(signal.aborted)throw Error('Payment recovery was canceled.');
  assertOperationSession(wallet); await ensureWasmInit(); assertOperationSession(wallet);
  const gate=WalletKeystore.privacySpendGateFor(wallet,asset), admission=await gate.enter(wallet,signal);
  let rows:readonly WowRecoveryRow[];
  try { assertOperationSession(wallet); assertPrivacySpendAdmission(admission,wallet,asset); rows=admission.mode==='ledger' ? gate.listOrdinaryRecovery(admission, page) : Object.freeze([]); }
  finally { await admission.close(); }
  assertOperationSession(wallet);if(signal.aborted)throw Error('Payment recovery was canceled.');return rows;
}

/** A click authorizes one operation only. The row is re-read after authorization. */
export async function actOnWowRecovery(wallet: UnlockedWallet, expected: WowRecoveryRow, action: WowRecoveryAction, signal: AbortSignal,asset:NativePrivacyAsset='wow'): Promise<'confirmed'|'conflicted'|'submitted'|'unknown'|null> {
  if(signal.aborted)throw Error('Payment recovery was canceled.');
  assertOperationSession(wallet);
  const ordinary=asset==='wow'?'OrdinaryWow':'OrdinaryXmr',controlled=asset==='wow'?'ControlledWow':'ControlledXmr';
  if(expected.kind!==ordinary&&expected.kind!==controlled)throw Error('This payment belongs to another asset.');
  if(expected.kind!==ordinary&&action!=='check')throw Error('This payment requires its original authorization.');
  const allowed=action==='release'&&['Reserved','PreparingStarted'].includes(expected.phase)
    || action==='prepare-sign'&&['Reserved','Prepared','SigningStarted'].includes(expected.phase)
    || action==='broadcast'&&expected.phase==='Signed'&&expected.attempt==='none'
    || action==='check'&&expected.phase==='Signed'&&['intent','unknown','submitted'].includes(expected.attempt)
    || action==='retry'&&expected.phase==='Signed'&&['intent','unknown'].includes(expected.attempt);
  if(!allowed)throw Error('This payment is not ready for that action.');
  const description=action==='release'?`Release this unsigned ${asset.toUpperCase()} payment reservation.`
    : action==='prepare-sign'?`Prepare and sign the saved ${asset.toUpperCase()} payment to ${expected.recipient}.`
    : action==='broadcast'?`Submit the saved signed ${asset.toUpperCase()} payment to ${expected.recipient}.`
    : action==='retry'?`Resubmit the exact saved signed ${asset.toUpperCase()} payment to ${expected.recipient}. No new transaction is signed.`
    : 'Check the saved payment against the selected server.';
  await authorizeOperation('send',wallet,description,signal);assertOperationSession(wallet);await ensureWasmInit();assertOperationSession(wallet);
  const gate=WalletKeystore.privacySpendGateFor(wallet,asset),admission=await gate.enter(wallet,signal);
  let result:'confirmed'|'conflicted'|'submitted'|'unknown'|null=null;
  try {
    assertOperationSession(wallet);assertPrivacySpendAdmission(admission,wallet,asset);const row=gate.listOrdinaryRecovery(admission, 0, expected.operation32).find(value=>value.operation32===expected.operation32);
    if(!row||JSON.stringify(row)!==JSON.stringify(expected))throw Error('This payment changed. Review it again.');
    const reference=await gate.resumeOrdinary(admission,row.operation32);assertOperationSession(wallet);
    if(action==='release'){
      if(row.phase==='Reserved')await gate.releaseBeforePreparation(admission,reference);
      else await gate.releaseInterruptedPreparation(admission,reference);
    }
    else if(action==='prepare-sign')await gate.prepareAndSignExact(admission,reference);
    else if(action==='broadcast')result=(await gate.broadcastSignedOnce(admission,reference)).state==='submitted'?'submitted':'unknown';
    else if(action==='retry')result=(await gate.retryOrdinarySigned(admission,reference)).state==='submitted'?'submitted':'unknown';
    else result=(await gate.observeOrdinarySigned(admission,reference)).state;
    assertOperationSession(wallet);
  } finally { await admission.close(); }
  assertOperationSession(wallet);if(signal.aborted)throw Error('Payment recovery was canceled.');return result;
}
