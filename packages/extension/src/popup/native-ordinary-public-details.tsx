import { useLayoutEffect, useRef, useState, useEffect } from 'preact/hooks';
import { Button, copyText } from '@smirk/ui';
import type { NativeSwapSession, NativeSwapSessionView } from './native-swap-session';

interface Props {
 readonly manager: NativeSwapSession | null;
 readonly view: NativeSwapSessionView | null;
 readonly route: string;
 readonly unlocking: boolean;
 readonly walletExpiryMs: number | undefined;
}
type Role = 'forward-maker-leader' | 'forward-requester-follower' | 'reverse-maker-follower' | 'reverse-requester-leader' | 'forward-follower-claim';
interface Details {
 readonly manager: NativeSwapSession;
 readonly scope: string;
 readonly revision: number;
 readonly event: string;
 readonly role: Role;
 readonly route: string;
 readonly epoch: number;
 readonly expiresAt: number;
 readonly text: string;
 readonly claimTx?: string;
}
function eligible(props: Props, state = props.view): Role | null {
 if (!state || state.closed || state.busy || state.notice || props.unlocking || state.firstMaker?.active
  || !Number.isSafeInteger(props.walletExpiryMs) || Date.now() >= props.walletExpiryMs!) return null;
 if ([state.maker, state.taker, state.followerRecovery, state.reverseMaker, state.reverseRequester, state.reverseLeader]
  .some(owner => owner?.busy || owner?.foregroundSuspended)) return null;
 if (props.route === 'swap/native/browse' && state.publicFollowerClaimAvailable === true && !state.reverseMaker && !state.reverseRequester
  && state.taker?.phase === 'completed' && state.taker.claimCredit?.state === 'verified') return 'forward-follower-claim';
 if (!/^(?!0{64}$)[0-9a-f]{64}$/.test(state.captureCase32 ?? '')) return null;
 if (props.route === 'swap/native/my-offers' && state.reverseAvailability.maker && state.reverseMaker?.phase === 'awaiting-connect') return 'reverse-maker-follower';
 if (props.route === 'swap/native/my-offers' && !state.reverseMaker && !state.reverseRequester && state.availability.state === 'ready'
  && state.maker?.phase === 'awaiting-connect') return 'forward-maker-leader';
 if (props.route !== 'swap/native/browse') return null;
 if (state.reverseAvailability.requester && state.reverseRequester?.phase === 'awaiting-accept') return 'reverse-requester-leader';
 if (!state.reverseMaker && !state.reverseRequester && state.takerAvailability === 'available' && state.taker?.phase === 'awaiting-accept') return 'forward-requester-follower';
 return null;
}
/** Explicit read of public retained facts. No trade or clipboard operation follows from render. */
export function NativeOrdinaryPublicDetails(props: Props) {
 const latest = useRef(props); latest.current = props;
 const alive = useRef(false), epoch = useRef(0), pending = useRef(false);
 const inFlight = useRef<{ manager: NativeSwapSession; scope: string; route: string; role: Role; epoch: number; expiresAt: number } | null>(null);
 const [details, setDetails] = useState<Details | null>(null);
 const [preparing, setPreparing] = useState(false), [status, setStatus] = useState<'read-failed' | 'copied' | 'copy-failed' | null>(null);
 useLayoutEffect(() => {
  alive.current = true; epoch.current++; pending.current = false; inFlight.current = null;
  setDetails(null); setPreparing(false); setStatus(null);
  return () => { alive.current = false; epoch.current++; };
 }, [props.manager, props.route, props.unlocking, props.walletExpiryMs, props.view?.scopeKey]);
 const bound = (value: Details): boolean => {
  try {
   const current = latest.current, state = value.manager.view();
   return alive.current && current.manager === value.manager && current.route === value.route && epoch.current === value.epoch
    && state.scopeKey === value.scope && state.revision === value.revision
    && (value.role === 'forward-follower-claim'
     ? state.taker?.claimCredit?.state === 'verified' && state.taker.claimCredit.transaction32 === value.claimTx
       && (!state.captureCase32 || state.captureCase32 === value.event)
     : state.captureCase32 === value.event)
    && eligible(current, state) === value.role && Date.now() < value.expiresAt;
  } catch { return false; }
 };
 const displayed = details && bound(details) ? details : null;
 useEffect(() => {
  if (!displayed) return;
  const timer = setTimeout(() => { setDetails(null); setStatus(null); }, Math.min(2147483647, Math.max(0, displayed.expiresAt - Date.now())));
  return () => clearTimeout(timer);
 }, [displayed]);
 const show = async () => {
  const captured = props, manager = captured.manager, view = captured.view, token = epoch.current;
  const here = () => alive.current && epoch.current === token && latest.current.manager === manager && latest.current.route === captured.route;
  if (!manager || !view || !here() || pending.current) return;
  try {
   const before = manager.view(), role = eligible(captured, before);
   if (!role || before.revision !== view.revision || before.scopeKey !== view.scopeKey) return;
   pending.current = true; inFlight.current = { manager, scope: before.scopeKey, route: captured.route, role, epoch: token, expiresAt: captured.walletExpiryMs! }; setPreparing(true); setDetails(null); setStatus(null);
   if (role === 'forward-follower-claim') {
    const value = await manager.publicOrdinaryFollowerClaimObservation();
    if (!here()) return;
    const after = manager.view(), claim = value.observation.claim;
    const expiresAt = Math.min(value.observation.observedAt * 1000 + 30000, captured.walletExpiryMs!);
    if (eligible(latest.current, after) !== role || after.scopeKey !== before.scopeKey || after.revision <= before.revision
     || after.taker?.claimCredit?.state !== 'verified' || after.taker.claimCredit.transaction32 !== claim.transaction32
     || (after.captureCase32 && after.captureCase32 !== value.offerEventId32)
     || value.schema !== 1 || value.kind !== 'native-ordinary-follower-claim-observation' || value.role !== 'forward-requester-follower' || value.direction !== 'LtcForWow'
     || !/^(?!0{64}$)[0-9a-f]{64}$/.test(value.offerEventId32) || claim.state !== 'verified' || claim.chainTrust !== 'selected-backend-node'
     || claim.chainworkVerified !== false || claim.financialAuthority !== false || value.observation.financialAuthority !== false || value.observation.stockReceiptVerified !== false
     || value.financialAuthority !== false || value.stockReceiptVerified !== false || value.completedStockCustody !== false
     || !Number.isSafeInteger(value.observation.observedAt) || value.observation.observedAt > Math.floor(Date.now() / 1000)
     || !Number.isSafeInteger(expiresAt) || Date.now() >= expiresAt) return;
    const text = JSON.stringify(value, null, 2); if (text.length > 65536) return;
    const result: Details = { manager, scope: after.scopeKey, revision: after.revision, event: value.offerEventId32,
     claimTx: claim.transaction32, role, route: captured.route, epoch: token, expiresAt, text };
    if (bound(result)) setDetails(result);
    return;
   }
   const value = await manager.publicOrdinaryStockCase();
   if (!here()) return;
   const after = manager.view(), expiresAt = Math.min(Number(value.offer.validUntil) * 1000, captured.walletExpiryMs!);
   if (eligible(latest.current, after) !== role || after.scopeKey !== before.scopeKey || after.revision <= before.revision
    || after.captureCase32 !== before.captureCase32 || value.offer.eventId32 !== after.captureCase32
    || value.schema !== 1 || value.kind !== 'native-ordinary-stock-case' || value.role !== role
    || value.financialAuthority !== false || value.stockReceiptVerified !== false || !Number.isSafeInteger(expiresAt) || Date.now() >= expiresAt) return;
   const text = JSON.stringify(value, null, 2); if (text.length > 65536) return;
   const result: Details = { manager, scope: after.scopeKey, revision: after.revision, event: value.offer.eventId32, role,
    route: captured.route, epoch: token, expiresAt, text };
   if (bound(result)) setDetails(result);
  } catch {
   if (here()) setStatus('read-failed');
  } finally {
   if (here()) { pending.current = false; inFlight.current = null; setPreparing(false); }
  }
 };
 const copy = async () => {
  const value = displayed;
  if (!value || !bound(value)) return;
  try {
   setStatus(null); await copyText(value.text);
   if (bound(value)) setStatus('copied');
  } catch {
   if (bound(value)) setStatus('copy-failed');
  }
 };
 const reading = inFlight.current;
 const ownPendingRead = preparing && pending.current && reading && alive.current && epoch.current === reading.epoch
  && props.manager === reading.manager && props.route === reading.route && props.view?.scopeKey === reading.scope
  && !props.unlocking && !props.view.closed && !props.view.notice && Date.now() < reading.expiresAt
  && ![props.view.maker, props.view.taker, props.view.followerRecovery, props.view.reverseMaker, props.view.reverseRequester, props.view.reverseLeader]
   .some(owner => owner?.foregroundSuspended);
 // The owned read emits a busy Session view. Retain its expanded shell while
 // withholding facts, then use the freshly bound result before props catch up.
 if (!eligible(props) && !ownPendingRead && !displayed) return null;
 const claimMode = (eligible(props) ?? displayed?.role ?? (ownPendingRead ? reading?.role : null)) === 'forward-follower-claim';
 return <details data-testid="native-ordinary-public-details" style={{ minWidth: 0 }}>
  <summary>{claimMode ? 'Public Litecoin receipt details' : 'Public swap details'}</summary>
  <p>{claimMode ? 'These details reflect the selected backend’s Litecoin confirmation. They do not confirm the other payment or the full swap.' : 'Share these public terms and identifiers for counterparty review. They do not confirm payment or settlement.'}</p>
  <Button testid={claimMode ? 'native-ordinary-claim-show' : 'native-ordinary-public-show'} variant="secondary" disabled={preparing} onClick={() => { void show(); }}>{claimMode ? 'Show Litecoin receipt details' : 'Show public swap details'}</Button>
  {displayed && <>
   <label>{claimMode ? 'Public Litecoin receipt details JSON' : 'Public swap details JSON'}<textarea data-testid={claimMode ? 'native-ordinary-claim-json' : 'native-ordinary-public-json'} readOnly value={displayed.text} rows={12} style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }} /></label>
   <Button testid={claimMode ? 'native-ordinary-claim-copy' : 'native-ordinary-public-copy'} variant="secondary" onClick={() => { void copy(); }}>{claimMode ? 'Copy Litecoin receipt details' : 'Copy public swap details'}</Button>
  </>}
  {status === 'read-failed' && <p role="status">{claimMode ? 'Litecoin receipt details are unavailable. Check the receipt before trying again.' : 'Public swap details are unavailable. Review the current swap before trying again.'}</p>}
  {displayed && status === 'copied' && <p role="status">{claimMode ? 'Litecoin receipt details copied.' : 'Public swap details copied.'}</p>}
  {displayed && status === 'copy-failed' && <p role="status">Clipboard copy failed. Select and copy the public details manually.</p>}
 </details>;
}
