import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { api, type UnlockedWallet } from '@smirk/core';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';
import { useSessionState } from '@smirk/ui';
import { walletKeystore } from './singletons';
import { otherUnverifiedPayment } from './send-handoff';
import { readWowRecovery } from './wow-payment-recovery';
import { eigenCheckpointReader } from './eigenswap-checkpoint';
import { desk, deskSnapshot, deskSupported } from './desk-status';
import { statusChanged } from './desk-controls';
import type { WalletSession } from './types';

const assets = ['btc','ltc','xmr','wow','grin'] as const;
type Item = { asset:string; label:string; urgent:boolean };

async function savedPayments(wallet: UnlockedWallet, signal: AbortSignal): Promise<Item[]> {
  const items: Item[] = [];
  for (const asset of ['wow','xmr'] as const) {
    signal.throwIfAborted();
    try {
      const rows = await readWowRecovery(wallet, signal, 0, asset);
      const held = rows.find(row => !['confirmed','submitted','conflict'].includes(row.attempt));
      if (held) items.push({asset, urgent:true, label:
        held.kind.startsWith('Ordinary') && ['Reserved','PreparingStarted'].includes(held.phase)
          ? 'Unsigned payment' : 'Check saved payment'});
    } catch (error) {
      if (!(error instanceof WowLedgerRefusal && error.cause === 'ledger_enrollment_required'))
        items.push({asset, urgent:true, label:'Payment records unavailable'});
    }
  }
  return items;
}

async function eigenStatus(wallet: UnlockedWallet, signal: AbortSignal): Promise<Item | null> {
  try {
    const reader = eigenCheckpointReader(walletKeystore, wallet);
    if (!reader) return null;
    let active = false;
    for (const id of await reader.list()) {
      signal.throwIfAborted();
      const trade = await reader.read(id);
      if (trade.terminal || (!trade.ordinary_execution && !trade.restored_execution)) continue;
      if (trade.stayAwake || trade.notices?.length)
        return {asset:'EigenSwap', label:'Check swap now', urgent:true};
      if (trade.pendingSweepFeePiconero || trade.restored_execution || trade.stage === 'ready-to-lock')
        return {asset:'EigenSwap', label:'Review saved swap', urgent:true};
      active = true;
    }
    return active ? {asset:'EigenSwap', label:'Track settlement', urgent:false} : null;
  } catch { return {asset:'EigenSwap', label:'Swap records unavailable', urgent:true}; }
}

/** Read saved settlement state without resuming, approving or polling a provider. */
export function useSavedEigenActivity(wallet: UnlockedWallet) {
  const [saved,setSaved] = useState<{owner:UnlockedWallet; item: Item|null}>();
  useEffect(() => {
    if (!eigenCheckpointReader(walletKeystore,wallet)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal,walletKeystore.captureSessionSignal(wallet)]);
    let running = false;
    async function check() {
      if (running || signal.aborted || document.visibilityState !== 'visible') return;
      running = true;
      try {
        const item = await eigenStatus(wallet,signal);
        if (!signal.aborted) setSaved({owner:wallet,item});
      } finally { running=false; }
    }
    void check();
    window.addEventListener('focus',check);
    document.addEventListener('visibilitychange',check);
    return () => {
      controller.abort();
      window.removeEventListener('focus',check);
      document.removeEventListener('visibilitychange',check);
    };
  },[wallet]);
  return saved?.owner===wallet ? saved.item : null;
}

// Runs only on Home. Discard late responses after a route, server or wallet change.
export function WalletReview({wallet, basic, tips, hasTips, open, swaps}: {
  wallet: UnlockedWallet; basic: ComponentChildren; tips: ComponentChildren; hasTips:boolean;
  open(asset:string):void; swaps():void;
}) {
  const state = useSessionState();
  const generation = api.getBackendGeneration();
  const [saved,setSaved] = useState<{owner:UnlockedWallet; generation:number; items:Item[]}>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, walletKeystore.captureSessionSignal(wallet)]);
    let running = false;
    async function check() {
      if (signal.aborted || running || document.visibilityState !== 'visible') return;
      running = true;
      try {
        const [payments, swap] = await Promise.all([savedPayments(wallet,signal), eigenStatus(wallet,signal)]);
        if (!signal.aborted && generation === api.getBackendGeneration())
          setSaved({owner:wallet, generation, items:swap ? [...payments,swap] : payments});
      } catch { /* Retired wallet session. */ }
      finally { running = false; }
    }
    const timer = setTimeout(check, 100);
    window.addEventListener('focus',check);
    document.addEventListener('visibilitychange',check);
    return () => {
      clearTimeout(timer); controller.abort();
      window.removeEventListener('focus',check);
      document.removeEventListener('visibilitychange',check);
    };
  },[wallet,generation]);

  const rows = new Map<string,Item>();
  if (saved?.owner === wallet && saved.generation === generation)
    for (const item of saved.items) rows.set(item.asset,item);
  for (const asset of assets) {
    if (otherUnverifiedPayment(state.wizards,asset,wallet.fingerprint,''))
      rows.set(asset,{asset,label:'Verify payment',urgent:true});
    else if (!rows.has(asset) && state.pendingOutgoing?.some(tx => tx.asset === asset))
      rows.set(asset,{asset,label:'View pending activity',urgent:false});
  }
  if (!basic && !hasTips && !rows.size) return null;
  const urgent = !!basic || Array.from(rows.values()).some(row => row.urgent);
  return <details open={!!basic || !!rows.get('EigenSwap')?.urgent} class="wallet-review" data-testid="wallet-review">
    <summary><span aria-hidden="true" style={{color:urgent?'var(--smirk-warning, #e9b54a)':'var(--smirk-accent)'}}>● </span>
      {urgent ? 'Review wallet activity' : 'Pending activity'}</summary>
    {Array.from(rows.values()).map(row => <button type="button" key={row.asset}
      data-testid={'review-'+row.asset} onClick={() => row.asset === 'EigenSwap' ? swaps() : open(row.asset)}>
      <strong>{row.asset === 'EigenSwap' ? row.asset : row.asset.toUpperCase()}</strong>
      <span>{row.label} →</span>
    </button>)}
    {basic}
    {tips}
  </details>;
}

// Only a user-enabled Desktop session publishes. No backend requests or signing.
export function DeskPublisher({wallet,session,swap}: {wallet:UnlockedWallet; session:WalletSession|null; swap:boolean}) {
  const state = useSessionState();
  const [revision,update] = useState(0);
  const [failed,setFailed] = useState(false);
  const generation = api.getBackendGeneration();
  useEffect(() => {
    const changed = () => { setFailed(false); update(n => n+1); };
    window.addEventListener(statusChanged,changed);
    return () => window.removeEventListener(statusChanged,changed);
  },[]);
  useEffect(() => {
    if (!deskSupported()) return;
    const signal = walletKeystore.captureSessionSignal(wallet);
    if (!desk.active(signal)) return;
    const controller = new AbortController();
    const lifetime = AbortSignal.any([signal, controller.signal]);
    let running = false;
    const current = () => !lifetime.aborted && desk.active(signal) && generation === api.getBackendGeneration();
    async function send() {
      if (!current() || running) return;
      running = true;
      try {
        const pending = !!state.pendingOutgoing?.length;
        let review = swap || assets.some(a => !!otherUnverifiedPayment(state.wizards,a,wallet.fingerprint,''));
        if (!pending && !review) {
          const [payments, eigen] = await Promise.all([savedPayments(wallet,lifetime), eigenStatus(wallet,lifetime)]);
          review = !!payments.length || !!eigen;
        }
        if (!current()) return;
        await desk.publish(signal, () => {
          if (!current()) throw Error('Session changed');
          walletKeystore.assertUnlockedWallet(wallet);
          return deskSnapshot(session, pending, review);
        });
      } catch {
        if (!current()) return;
        void desk.stop().catch(() => {});
        window.dispatchEvent(new Event(statusChanged));
        setFailed(true);
      } finally { running = false; }
    }
    void send();
    const timer = setInterval(send, 15_000);
    return () => { controller.abort(); clearInterval(timer); };
  },[wallet,session,swap,revision,state.pendingOutgoing,state.wizards,generation]);
  return failed ? <p role="alert">Local status sharing stopped. Check Desktop settings.</p> : null;
}
