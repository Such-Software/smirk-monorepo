import { useEffect, useRef, useState } from 'preact/hooks';
import {
  api, ethereumAddress, ethereumPayments, formatEth, parseEthereumAccount,
  type EthPayment, type EthReview, type UnlockedWallet,
} from '@smirk/core';
import { Button } from '@smirk/ui';
import { ensureWasmInit } from '../wasm-init';
import { assertOperationSession, authorizeOperation } from '../operation-auth';
import { storage } from '../singletons';

const stages = {
  unknown: 'Unseen by node. It may still arrive.',
  pending: 'Pending on Ethereum',
  included: 'Included · awaiting finality',
  reverted: 'Reverted · awaiting finality',
  finalized: 'Transfer finalized',
  failed: 'Transfer failed · fee charged',
  nonce_used: 'Nonce used. Check your history before sending again.',
};
type Action = 'check' | 'review' | 'send' | 'status' | 'retry' | 'done';

export function EthereumAccount({ wallet, hidden, transfers, onBack }: {
  wallet: UnlockedWallet; hidden: boolean; transfers: boolean; onBack: () => void;
}) {
  const [account, setAccount] = useState<ReturnType<typeof parseEthereumAccount>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [review, setReview] = useState<EthReview>();
  const [payment, setPayment] = useState<EthPayment>();
  const [retrying, setRetrying] = useState(false);
  const pending = useRef<AbortController>();
  const destination = useRef<ReturnType<typeof api.captureAuthenticatedBackend>>(null);
  useEffect(() => () => pending.current?.abort(), [wallet]);

  async function run(action: Action) {
    if (!wallet.seed || pending.current) return;
    const request = new AbortController();
    const {signal} = request;
    pending.current = request;
    setBusy(true);
    setError('');
    if (action === 'check') destination.current = api.captureAuthenticatedBackend();
    const pinned = destination.current;
    function current() {
      assertOperationSession(wallet);
      if (signal.aborted || !pinned?.current()) throw Error('Session changed.');
    }
    async function post(action: string, body: object) {
      current();
      const reply = await api.request<unknown>('/wallet/eth/' + action, {
        method: 'POST', body: JSON.stringify(body), redirect: 'error', cache: 'no-store',
        boundedRead: { signal, timeoutMs: 10000, maxResponseBytes: 4096, assertCurrent: current },
      });
      current();
      if (!reply.data) throw Error('ETH request failed.');
      return reply.data;
    }
    try {
      current();
      await ensureWasmInit();
      current();
      const seed = wallet.seed;
      const payments = ethereumPayments({storage, seed, current, post});
      if (action === 'check') {
        setAccount(undefined);
        const saved = await payments.resume();
        if (saved) { setPayment(saved); return; }
        const address = ethereumAddress(seed);
        setAccount(parseEthereumAccount(await post('account', {address}), address));
        return;
      }
      if (action === 'status' && payment) {
        setPayment(await payments.status(payment.hash));
        return;
      }
      if (action === 'review' && transfers) {
        setReview(await payments.review(to.trim(), amount.trim()));
        return;
      }
      await navigator.locks.request(payments.slot, {signal}, async () => {
        current();
        if (action === 'done' && payment) {
          await payments.acknowledge(payment.hash);
          setPayment(undefined);
          setAccount(undefined);
          setTo('');
          setAmount('');
          return;
        }
        if (!transfers || hidden) return;
        const approved = action === 'send' && review ? formatEth(review.transaction.value) :
          action === 'retry' && retrying ? payment?.amount : undefined;
        if (!approved) return;
        await authorizeOperation('send', wallet, 'Send ' + approved + ' ETH on Ethereum mainnet', signal);
        current();
        try {
          const result = action === 'send' ? await payments.send(review!) : await payments.retry(payment!.hash);
          setPayment(result);
        } catch {
          // A lost response is not permission to create a replacement.
          const saved = await payments.resume();
          if (!saved) throw Error('No saved transfer.');
          setPayment(saved);
        } finally {
          setEditing(false);
          setRetrying(false);
          setReview(undefined);
          setAccount(undefined);
        }
      });
    } catch {
      if (!signal.aborted) setError(action === 'review' ? 'Check recipient, balance and fees. Only ordinary ETH accounts are supported.' :
        action === 'send' || action === 'retry' ? 'Stopped. Check the transfer before trying again.' :
        'Ethereum unavailable. Check your connection and unlock again.');
    } finally {
      pending.current = undefined;
      if (!signal.aborted) setBusy(false);
    }
  }

  const terminal = payment?.stage === 'finalized' || payment?.stage === 'failed' || payment?.stage === 'nonce_used';
  const canSend = transfers && !!navigator.locks && !hidden;
  const field = {
    display:'block', width:'100%', marginTop:5, minHeight:44, padding:10, boxSizing:'border-box',
    fontSize:16, border:'1px solid var(--smirk-border-strong, var(--smirk-border))',
    borderRadius:'var(--smirk-radius, 8px)', background:'var(--smirk-bg-sunken, var(--smirk-bg))',
    color:'var(--smirk-fg)', resize:'none',
  } as const;
  const identifier = {fontFamily:'monospace', fontSize:16, userSelect:'all'} as const;
  function back() {
    setError('');
    if (retrying) setRetrying(false);
    else if (review) setReview(undefined);
    else if (editing) setEditing(false);
    else onBack();
  }
  const offerRetry = payment?.stage === 'unknown' && !retrying && canSend;
  const target = review?.transaction.to ?? payment?.to;
  const value = review ? formatEth(review.transaction.value) : payment?.amount;
  const limit = review ? formatEth(review.networkFeeLimit) : payment?.limit;
  return <section style={{display:'grid', gap:payment || review ? 7 : 12, fontSize:16, overflowWrap:'anywhere', minWidth:0, maxWidth:500, margin:'0 auto'}}>
    <div style={{display:'flex', alignItems:'center', gap:10}}>
      <Button variant="secondary" fullWidth={false} onClick={back} disabled={busy}>‹ {editing || retrying ? 'Back' : 'Home'}</Button>
      <strong>{review ? 'Review · ETH mainnet' : 'Ethereum · Mainnet'}</strong>
    </div>
    {!wallet.seed ? <span>Unlock with your password to check Ethereum.</span> :
      review || payment ? <>
        {payment && <strong role="status">{retrying ? 'Retry the same transfer?' :
          payment.stage ? stages[payment.stage] : 'Saved · check status'}</strong>}
        <strong style={{fontSize:review ? 21 : 16}}>{hidden ? '••••' : value} ETH</strong>
        <div>Recipient <span style={identifier}>{target}</span></div>
        <div>{payment?.fee ? 'Fee' : 'Maximum fee'} · {hidden ? '••••' : payment?.fee ?? limit} ETH</div>
        {review && !hidden && <strong>Total up to {formatEth(review.transaction.value + review.networkFeeLimit)} ETH</strong>}
        {payment && <div>Transaction <span style={identifier}>{payment.hash}</span></div>}
        <div style={{display:'grid', gap:8, gridTemplateColumns:offerRetry ? '1fr 1fr' : '1fr'}}>
          {review || retrying ?
            <Button disabled={busy || !canSend} onClick={() => void run(retrying ? 'retry' : 'send')}>
              {retrying ? 'Resend identical transfer' : 'Confirm and send ETH'}
            </Button> :
            <Button disabled={busy} onClick={() => void run(terminal ? 'done' : 'status')}>
              {terminal ? 'Acknowledge result' : 'Check status'}
            </Button>}
          {offerRetry &&
            <Button variant="secondary" disabled={busy} onClick={() => {setError(''); setRetrying(true);}}>Review retry</Button>}
        </div>
      </> : editing ? <>
        <label>Recipient address
          <textarea style={field} rows={3} spellcheck={false} autoComplete="off" disabled={busy}
            value={to} onInput={e => setTo(e.currentTarget.value)} />
        </label>
        <label>Amount in ETH
          <input style={field} inputMode="decimal" autoComplete="off" disabled={busy}
            value={amount} onInput={e => setAmount(e.currentTarget.value)} />
        </label>
        <Button disabled={!to || !amount || busy} onClick={() => void run('review')}>Review amount and fee</Button>
      </> : <>
        {account ? <>
          <strong>{hidden ? '••••' : formatEth(account.balance)} ETH</strong>
          <span>At block {account.block}</span>
          <div>Receive ETH on Ethereum mainnet<br/><span style={identifier}>{account.address}</span></div>
          {canSend && <Button disabled={busy} onClick={() => setEditing(true)}>Send ETH</Button>}
        </> : <span>Check account 1 with your wallet server. ETH is separate from the total.</span>}
        <Button variant={account ? 'secondary' : 'primary'} disabled={busy} onClick={() => void run('check')}>
          {account ? 'Refresh balance' : 'Check ETH balance'}
        </Button>
      </>}
    {busy && !payment && <span role="status">Checking Ethereum…</span>}
    {error && <span role="alert">{error}</span>}
  </section>;
}
