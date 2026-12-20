import { useEffect, useRef, useState } from 'preact/hooks';
import {
  api, ethereumAddress, ethereumPayments, formatEth, parseEthereumAccount,
  ethTokens, type EthToken, type EthPayment, type EthReview, type UnlockedWallet,
} from '@smirk/core';
import { Button } from '@smirk/ui';
import { ensureWasmInit } from '../wasm-init';
import { assertOperationSession, authorizeOperation } from '../operation-auth';
import { storage } from '../singletons';

const stages = {
  unknown: 'Unseen. Check fees and retry only this transfer.',
  pending: 'Pending on Ethereum',
  included: 'Included · awaiting finality',
  reverted: 'Reverted · awaiting finality',
  finalized: 'Transfer finalized',
  failed: 'Transfer failed · fee charged',
  nonce_used: 'Missing receipt. Check with another Ethereum server.',
  receipt_missing: 'Missing receipt. Check with another Ethereum server.',
};
type Action = 'receive' | 'check' | 'review' | 'send' | 'status' | 'retry' | 'done';

export function EthereumAccount({ wallet, hidden, transfers, tokens = false, available = true, onBack }: {
  wallet: UnlockedWallet; hidden: boolean; transfers: boolean; tokens?: boolean; available?: boolean; onBack: () => void;
}) {
  const [account, setAccount] = useState<ReturnType<typeof parseEthereumAccount>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [token, setToken] = useState<EthToken>();
  const [receiving, setReceiving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [review, setReview] = useState<EthReview>();
  const [payment, setPayment] = useState<EthPayment>();
  const [retrying, setRetrying] = useState(false);
  const [viewAccount, setViewAccount] = useState(false);
  const [address, setAddress] = useState('');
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
    // Local recovery and Receive must work without a server session. Never
    // repin a transaction review or a retry to a different destination.
    if (action === 'check' || (action === 'status' && (!destination.current || destination.current.sameDestination()))) {
      destination.current = api.captureAuthenticatedBackend();
    }
    const pinned = destination.current;
    let refused = false;
    function local() {
      assertOperationSession(wallet);
      if (signal.aborted) throw Error('Session changed.');
    }
    function current() {
      local();
      if (!available || !pinned?.current()) throw Error('Ethereum server unavailable.');
    }
    async function post(action: string, body: object) {
      current();
      const reply = await api.request<unknown>('/wallet/eth/' + action, {
        method: 'POST', body: JSON.stringify(body), redirect: 'error', cache: 'no-store',
        boundedRead: { signal, timeoutMs: 10000, maxResponseBytes: 4096, assertCurrent: current },
      });
      current();
      if (!reply.data) {
        refused = action === 'broadcast' && (reply.status === 400 || reply.status === 422);
        throw Error('ETH request failed.');
      }
      return reply.data;
    }
    try {
      local();
      await ensureWasmInit();
      local();
      const seed = wallet.seed;
      if (action === 'receive') {
        setAddress(ethereumAddress(seed));
        setReceiving(true);
        return;
      }
      if (action === 'check') {
        setAccount(undefined);
        const saved = await ethereumPayments({storage, seed, current:local, post}).resume();
        if (saved && (!viewAccount || payment?.hash !== saved.hash)) {
          setViewAccount(false);
          setPayment(saved);
          return;
        }
        if (!available) {
          setError('No saved transfer. Use a server with Ethereum support to check balances.');
          return;
        }
        const from = ethereumAddress(seed);
        setAccount(parseEthereumAccount(await post('account', tokens ? {address:from, tokens:true} : {address:from}), from));
        return;
      }
      current();
      const payments = ethereumPayments({storage, seed, current, post});
      if (action === 'status' && payment) {
        setPayment(await payments.status(payment.hash));
        return;
      }
      if (action === 'review' && transfers) {
        setReview(await payments.review(to.trim(), amount.trim(), token));
        return;
      }
      await navigator.locks.request(payments.slot, {signal}, async () => {
        current();
        if (action === 'done' && payment) {
          await payments.acknowledge(payment);
          setPayment(undefined);
          setAccount(undefined);
          setTo('');
          setAmount('');
          return;
        }
        if (!canSend) return;
        const approved = action === 'send' && review ? formatEth(review.transaction.value, review.transaction.token) :
          action === 'retry' && retrying ? payment?.amount : undefined;
        if (!approved) return;
        await authorizeOperation('send', wallet, 'Send ' + approved + ' ' + asset + ' on Ethereum mainnet', signal);
        current();
        try {
          const result = action === 'send' ? await payments.send(review!) : await payments.retry(payment!.hash);
          setPayment(result);
        } catch {
          // A lost response is not permission to create a replacement.
          const saved = await payments.resume();
          if (!saved) throw Error('No saved transfer.');
          setPayment(saved);
          if (refused) setError('Relay refused. Check your ETH balance and fees before retrying.');
        } finally {
          setEditing(false);
          setRetrying(false);
          setReview(undefined);
          setAccount(undefined);
        }
      });
    } catch {
      if (!signal.aborted && payment && (action === 'status' || action === 'done')) {
        const {stage: _stage, fee: _fee, ...unverified} = payment;
        setPayment(unverified);
        setError(action === 'done' ? 'Saved · result unverified' : 'Saved. Status unavailable. Check again later.');
        return;
      }
      if (!signal.aborted) setError(action === 'receive' ? 'Address unavailable. Unlock your wallet again.' :
        action === 'review' ? 'Check recipient, amount and ETH for fees. Use an ordinary wallet address.' :
        action === 'send' || action === 'retry' ? 'Stopped. Check the transfer before trying again.' :
        'Balance unavailable. Reconnect to a server with Ethereum support.');
    } finally {
      pending.current = undefined;
      if (!signal.aborted) setBusy(false);
    }
  }

  const terminal = payment?.stage === 'finalized' || payment?.stage === 'failed';
  const showingPayment = !!payment && !viewAccount;
  const selected = showingPayment ? payment.token : review ? review.transaction.token : token;
  const asset = selected ?? 'ETH';
  const canSend = available && transfers && !viewAccount && !!navigator.locks && !hidden && (!selected || tokens);
  const balance = token ? account?.tokens[token] : account?.balance;
  const needsGas = !hidden && token && account?.balance === 0n;
  function select(next?: EthToken) {
    if (token !== next) {
      setToken(next);
      setAmount('');
      setTo('');
      setError('');
    }
  }
  const field = {
    display:'block', width:'100%', marginTop:5, minHeight:44, padding:10, boxSizing:'border-box',
    fontSize:16, border:'1px solid var(--smirk-border-strong, var(--smirk-border))',
    borderRadius:'var(--smirk-radius, 8px)', background:'var(--smirk-bg-sunken, var(--smirk-bg))',
    color:'var(--smirk-fg)', resize:'none',
  } as const;
  const identifier = {fontFamily:'monospace', fontSize:16, userSelect:'all'} as const;
  function back() {
    setError('');
    if (receiving) setReceiving(false);
    else if (retrying) setRetrying(false);
    else if (review) setReview(undefined);
    else if (editing) setEditing(false);
    else if (viewAccount) { setViewAccount(false); setAccount(undefined); }
    else onBack();
  }
  const offerRetry = payment?.stage === 'unknown' && !retrying && canSend;
  const target = review?.transaction.to ?? payment?.to;
  const value = review ? formatEth(review.transaction.value, review.transaction.token) : payment?.amount;
  const limit = review ? formatEth(review.networkFeeLimit) : payment?.limit;
  return <section style={{display:'grid', gap:payment || review ? 5 : 12, lineHeight:1.25, fontSize:16, overflowWrap:'anywhere', minWidth:0, maxWidth:500, margin:'0 auto'}}>
    <div style={{display:'flex', alignItems:'center', gap:10}}>
      <Button variant="secondary" fullWidth={false} onClick={back} disabled={busy}>‹ {editing || retrying || receiving ? 'Back' : viewAccount ? 'Transfer' : 'Home'}</Button>
      {showingPayment && !retrying ?
        <Button variant="secondary" fullWidth={false} disabled={busy} onClick={() => {
          setError('');
          setToken(payment.token);
          setViewAccount(true);
        }}>View account</Button> :
        <strong>{review ? 'Review · ETH mainnet' : 'Ethereum · Mainnet'}</strong>}
    </div>
    {!wallet.seed ? <span>Unlock with your password to check Ethereum.</span> :
      review || showingPayment ? <>
        {payment && <strong role={error ? 'alert' : 'status'}>{error || (retrying ? 'Retry the same transfer?' :
          !available ? 'Saved. Connect to an ETH server.' :
          payment.stage === 'unknown' && !canSend ? 'Unseen. Check again later.' :
          payment.stage ? stages[payment.stage] : 'Saved · check status')}</strong>}
        <strong style={{fontSize:review ? 21 : 16}}>{hidden ? '••••' : value} {asset}</strong>
        <div>Recipient <span style={identifier}>{target}</span></div>
        <div>{payment?.fee ? 'Fee' : 'Maximum fee'} · {hidden ? '••••' : payment?.fee ?? limit} ETH</div>
        {review && !review.transaction.token && !hidden && <strong>Total up to {formatEth(review.transaction.value + review.networkFeeLimit)} ETH</strong>}
        {payment && <div>Transaction <span style={identifier}>{payment.hash}</span></div>}
        <div style={{display:'grid', gap:8, gridTemplateColumns:offerRetry ? '1fr 1fr' : '1fr'}}>
          {review || retrying ?
            <Button disabled={busy || !canSend} onClick={() => void run(retrying ? 'retry' : 'send')}>
              {retrying ? 'Resend identical transfer' : 'Confirm and send ' + asset}
            </Button> :
            <Button disabled={busy || !available} onClick={() => void run(terminal ? 'done' : 'status')}>
              {terminal ? 'Acknowledge result' : 'Check status'}
            </Button>}
          {offerRetry &&
            <Button variant="secondary" disabled={busy} onClick={() => {setError(''); setRetrying(true);}}>Review retry</Button>}
        </div>
      </> : editing ? <>
        <label>Recipient address
          <textarea style={field} rows={2} spellcheck={false} autoComplete="off" disabled={busy}
            value={to} onInput={e => setTo(e.currentTarget.value)} />
        </label>
        <label>Amount in {asset}
          <input style={field} inputMode="decimal" autoComplete="off" disabled={busy}
            value={amount} onInput={e => setAmount(e.currentTarget.value)} />
        </label>
        {token && <span>Fees are paid in ETH.</span>}
        <Button disabled={!to || !amount || busy} onClick={() => void run('review')}>Review amount and fee</Button>
      </> : receiving ? <>
        <strong>Receive {asset}</strong>
        <span>Use Ethereum mainnet only.</span>
        <span style={identifier}>{address}</span>
        <Button onClick={() => {
          void Promise.resolve().then(() => navigator.clipboard.writeText(address)).then(
            () => setError('Address copied.'),
            () => setError('Select the address to copy it.'),
          );
        }}>Copy address</Button>
      </> : account && tokens ? <>
        <div style={{display:'grid',gap:4}}>
          {([undefined, ...ethTokens] as const).map(item => {
            const units = item ? account.tokens[item] : account.balance;
            const active = item === token;
            const label = item ?? 'ETH';
            return <button key={label} type="button" disabled={busy} aria-pressed={active}
              aria-label={'Select ' + label} aria-describedby={'eth-balance-' + label} onClick={() => select(item)}
              style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,
                minHeight:44,padding:'6px 10px',borderRadius:'var(--smirk-radius, 8px)',
                border:'1px solid ' + (active ? 'var(--smirk-accent)' : 'var(--smirk-border)'),
                background:active ? 'var(--smirk-bg-sunken, var(--smirk-bg))' : 'transparent',
                color:'var(--smirk-fg)',font:'inherit',cursor:'pointer'}}>
              <strong>{active ? '✓ ' : ''}{label}</strong>
              <span id={'eth-balance-' + label} style={{textAlign:'right',fontVariantNumeric:'tabular-nums',overflowWrap:'anywhere',minWidth:0}}>
                {hidden ? '••••' : units === null ? 'Unavailable' : formatEth(units,item)}
              </span>
            </button>;
          })}
        </div>
        {needsGas && <span>Receive ETH first to pay network fees.</span>}
        <div style={{display:'grid',gridTemplateColumns:canSend ? '1fr 1fr' : '1fr', gap:8}}>
          {canSend && <Button disabled={busy || !balance || !!needsGas} onClick={() => setEditing(true)}>Send {asset}</Button>}
          <Button variant="secondary" disabled={busy} onClick={() => void run('receive')}>Receive {asset}</Button>
        </div>
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between'}}>
          <span>At block {account.block}</span>
          <Button variant="secondary" fullWidth={false} disabled={busy} onClick={() => void run('check')}>Refresh</Button>
        </div>
      </> : <>
        {account ? <>
          <strong>{hidden ? '••••' : formatEth(account.balance)} ETH</strong>
          <span>At block {account.block}</span>
          <div>Receive ETH on Ethereum mainnet<br/><span style={identifier}>{account.address}</span></div>
          {canSend && <Button disabled={busy} onClick={() => setEditing(true)}>Send ETH</Button>}
        </> : <>
          <span>{viewAccount ? 'New sends are paused while the saved transfer is unresolved.' :
            available ? 'Account 1 is excluded from the Home total.' : 'Use a server with Ethereum support to check balances.'}</span>
          <Button variant="secondary" disabled={busy} onClick={() => void run('receive')}>Show receive address</Button>
        </>}
        {(available || !viewAccount) &&
          <Button variant={account ? 'secondary' : 'primary'} disabled={busy} onClick={() => void run('check')}>
            {!available ? 'Check saved transfer' : account ? 'Refresh balance' : 'Check ETH balance'}
          </Button>}
      </>}
    {busy && !showingPayment && <span role="status">Checking Ethereum…</span>}
    {error && !showingPayment && <span role="alert">{error}</span>}
  </section>;
}
