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
type Role = 'forward-requester-follower' | 'reverse-maker-follower' | 'reverse-requester-leader';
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
}
function eligible(props: Props, state = props.view): Role | null {
 if (!state || state.closed || state.busy || state.notice || props.unlocking || state.firstMaker?.active
  || !Number.isSafeInteger(props.walletExpiryMs) || Date.now() >= props.walletExpiryMs!
  || !/^(?!0{64}$)[0-9a-f]{64}$/.test(state.captureCase32 ?? '')) return null;
 if ([state.maker, state.taker, state.followerRecovery, state.reverseMaker, state.reverseRequester, state.reverseLeader]
  .some(owner => owner?.busy || owner?.foregroundSuspended)) return null;
 if (props.route === 'swap/native/my-offers' && state.reverseAvailability.maker && state.reverseMaker?.phase === 'awaiting-connect') return 'reverse-maker-follower';
 if (props.route !== 'swap/native/browse') return null;
 if (state.reverseAvailability.requester && state.reverseRequester?.phase === 'awaiting-accept') return 'reverse-requester-leader';
 if (!state.reverseMaker && !state.reverseRequester && state.takerAvailability === 'available' && state.taker?.phase === 'awaiting-accept') return 'forward-requester-follower';
 return null;
}
/** Explicit read of public retained facts. No trade or clipboard operation follows from render. */
export function NativeOrdinaryPublicDetails(props: Props) {
 const latest = useRef(props); latest.current = props;
 const alive = useRef(false), epoch = useRef(0), pending = useRef(false);
 const inFlight = useRef<{ manager: NativeSwapSession; scope: string; route: string; epoch: number; expiresAt: number } | null>(null);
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
    && state.scopeKey === value.scope && state.revision === value.revision && state.captureCase32 === value.event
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
   pending.current = true; inFlight.current = { manager, scope: before.scopeKey, route: captured.route, epoch: token, expiresAt: captured.walletExpiryMs! }; setPreparing(true); setDetails(null); setStatus(null);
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
 return <details data-testid="native-ordinary-public-details" style={{ minWidth: 0 }}>
  <summary>Public swap details</summary>
  <p>Share these public terms and identifiers for counterparty review. They do not confirm payment or settlement.</p>
  <Button testid="native-ordinary-public-show" variant="secondary" disabled={preparing} onClick={() => { void show(); }}>Show public swap details</Button>
  {displayed && <>
   <label>Public swap details JSON<textarea data-testid="native-ordinary-public-json" readOnly value={displayed.text} rows={12} style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }} /></label>
   <Button testid="native-ordinary-public-copy" variant="secondary" onClick={() => { void copy(); }}>Copy public swap details</Button>
  </>}
  {status === 'read-failed' && <p role="status">Public swap details are unavailable. Review the current swap before trying again.</p>}
  {displayed && status === 'copied' && <p role="status">Public swap details copied.</p>}
  {displayed && status === 'copy-failed' && <p role="status">Clipboard copy failed. Select and copy the public details manually.</p>}
 </details>;
}
