import { useEffect, useState } from 'preact/hooks';
import type { UnlockedWallet } from '@smirk/core';
import { desk, deskSupported } from './desk-status';
import { walletKeystore } from './singletons';

export const statusChanged = 'smirk-desk-status-change';
export function DeskControls({wallet}: {wallet: UnlockedWallet}) {
  const signal = walletKeystore.captureSessionSignal(wallet);
  const [enabled, setEnabled] = useState(desk.active(signal));
  const [message, setMessage] = useState('');
  useEffect(() => {
    const update = () => setEnabled(desk.active(signal));
    window.addEventListener(statusChanged, update);
    return () => window.removeEventListener(statusChanged, update);
  }, [signal]);
  if (!deskSupported()) return null;
  async function toggle() {
    try {
      walletKeystore.assertUnlockedWallet(wallet);
      if (desk.active(signal)) await desk.stop();
      else desk.start(signal);
      setMessage('');
    } catch { setMessage('Status could not be updated. Any previous report expires in 45 seconds.'); }
    window.dispatchEvent(new Event(statusChanged));
  }
  return <details style={{overflowWrap:'anywhere'}}>
    <summary style={{minHeight:44}}>Local automation{enabled ? ' · Sharing' : ''}</summary>
    <p>Share sync status and payment alerts with apps on this computer until lock. No balances, addresses or spending access.</p>
    <button type="button" data-testid="desk-status-toggle" style={{minHeight:44,maxWidth:'100%'}} onClick={() => void toggle()}>
      {enabled ? 'Stop sharing' : 'Share local status'}
    </button>
    {message && <p role="status">{message}</p>}
  </details>;
}
