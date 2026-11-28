import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import brand from '../../extension/icons/icon-128.png';
import litecoin from '../../extension/icons/coins/litecoin.svg';
import wownero from '../../extension/icons/coins/wownero.svg';
import { sampleTerms, updateReview, validId, type Action, type SampleReview } from './review';
import './style.css';

const clock = (date:number) => new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'}).format(date);
const stamp = (date:number) => new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(date);
const outcomes = {accepted:'Sample swap accepted',declined:'Sample request declined',expired:'Request expired'} as const;

function TradeTerms() {
  return <div class="terms" aria-label="Swap amounts">
    <div class="leg"><img src={litecoin} alt="" /><div><small>You pay</small><strong>{sampleTerms.pay} <span>{sampleTerms.paySymbol}</span></strong></div></div>
    <div class="leg"><img src={wownero} alt="" /><div><small>You receive</small><strong>{sampleTerms.receive} <span>{sampleTerms.receiveSymbol}</span></strong></div></div>
  </div>;
}

function ReviewInbox() {
  const [review, setReview] = useState<SampleReview | null>(null);
  const [archived, setArchived] = useState(false);
  const [failure, setFailure] = useState('');
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);
  const historyId = () => location.hash.startsWith('#request=') ? location.hash.slice(9) : undefined;
  const heading = useRef<HTMLHeadingElement>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  async function load(action?: Action) {
    if (action && pending.current) return;
    if (action) { pending.current = true; setWorking(true); }
    const sequence = ++generation.current;
    try {
      const id = historyId();
      if (id !== undefined && !validId(id)) throw Error('This saved request is unavailable.');
      const result = await updateReview(action,review?.id,id);
      if (sequence !== generation.current) return;
      if (action === 'open') history.replaceState(null, '', '#request='+result.review.id);
      if (action === 'new' || action === 'back') history.replaceState(null, '', location.pathname+location.search);
      setReview(result.review);
      setArchived(result.archived);
      setFailure('');
      if (action) {
        channel.current?.postMessage('changed');
        requestAnimationFrame(() => heading.current?.focus());
      }
    } catch (error) {
      if (sequence !== generation.current) return;
      setReview(null);
      setFailure(error instanceof Error ? error.message : 'Device storage is unavailable.');
    } finally {
      if (action) { pending.current = false; setWorking(false); }
    }
  }
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    if (typeof BroadcastChannel === 'function') {
      channel.current = new BroadcastChannel('smirk-mobile-demo-inbox');
      channel.current.onmessage = refresh;
    }
    void load();
    window.addEventListener('hashchange',refresh);
    window.addEventListener('pageshow',refresh);
    window.addEventListener('focus',refresh);
    document.addEventListener('visibilitychange',refresh);
    return () => {
      window.removeEventListener('hashchange',refresh);
      window.removeEventListener('pageshow',refresh);
      window.removeEventListener('focus',refresh);
      document.removeEventListener('visibilitychange',refresh);
      channel.current?.close();
    };
  },[]);
  useEffect(() => {
    if (!review || !['pending','reviewing'].includes(review.state)) return;
    const timer = setTimeout(() => void load(),Math.max(0,review.expiresAt-Date.now()));
    return () => clearTimeout(timer);
  },[review?.expiresAt,review?.state]);

  const reviewing = review?.state === 'reviewing';
  const outcome = review && (review.state === 'accepted' || review.state === 'declined' || review.state === 'expired') ? outcomes[review.state] : null;
  return <div class="shell">
    <header><div class="brand"><img src={brand} alt="" width="32" height="32"/><b>Smirk Wallet</b></div><span class="demo">Demo wallet</span></header>
    <section class="content">
      {reviewing && <button class="back" disabled={working} onClick={() => void load('back')}>‹ Back to inbox</button>}
      <h1 ref={heading} tabIndex={-1}>{reviewing ? 'Review swap' : 'Swap inbox'}</h1>
      {failure && <div role="alert" class="alert">{failure} <button onClick={() => void load()}>Reload inbox</button></div>}
      {!review && !failure && <p role="status">Opening inbox…</p>}
      {review && <article class="card">
        <div class="card-head"><span class="protocol">BasicSwap</span><h2 data-testid="request-status" aria-live="polite">{outcome || 'Peer swap request'}</h2>
          <p class="timing">{outcome ? (review.decidedAt !== null ? stamp(review.decidedAt) : `Expired ${stamp(review.expiresAt)}`) : `Expires at ${clock(review.expiresAt)}`}</p>
        </div>
        <TradeTerms/>
        {reviewing && <p class="consent">Accepting records your decision on this device. No funds move.</p>}
        {outcome && !archived && <div class="actions"><button class="primary" disabled={working} data-testid="new-sample" onClick={() => void load('new')}>New sample</button></div>}
        {!outcome && <div class="actions">
          {reviewing ? <>
            <button class="primary" data-testid="accept-request" disabled={working} onClick={() => void load('accept')}>Accept sample swap</button>
            <button class="secondary" data-testid="decline-request" disabled={working} onClick={() => void load('decline')}>Decline request</button>
          </> : <button class="primary" data-testid="review-request" disabled={working} onClick={() => void load('open')}>Review request <span aria-hidden="true">→</span></button>}
        </div>}
      </article>}
      {review && <p class="footnote">{outcome ? 'Saved on this device.' : 'Local sample request. No wallet connection needed.'}</p>}

      {(archived || (failure && historyId())) && <a class="history" href="#">Return to current sample</a>}
      {review?.previousId && !reviewing && <a class="history" href={'#request='+review.previousId}>View previous sample</a>}
    </section>
  </div>;
}
render(<ReviewInbox/>,document.getElementById('app')!);
