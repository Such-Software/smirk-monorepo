/** Dev-only gallery: renders every swap stage with mocked state. Never shipped; no network, no funds. */
import { render } from 'preact';
import { NativeSwapQuote, NativeSwapProgress } from '@smirk/ui';
import { NativeFollowerPanel } from '../src/popup/native-follower-panel';

const NOW = Date.UTC(2026, 10, 26, 15, 0, 0);
const sec = NOW / 1000;
const pair: any = { id: 'ltc-wow', utxo: 'ltc', privacy: 'wow', utxoDecimals: 8, privacyDecimals: 11 };
const offer: any = { digest32: 'a'.repeat(64), sender33: 'b'.repeat(66), validUntil: String(sec + 9 * 60),
  proposal: { amount_from: 100000000n, amount_to: 4200000000000n, fee_from: 1000, fee_to: 1000000000n } };
const taker = (phase: string, extra: any = {}): any => ({ phase, busy: false, listening: false, foregroundSuspended: false, tradeDeadline: sec + 6 * 3600,
  acks: [], accepts: [], messages: [], deliveries: [], backupFile: { phase: 'not-prepared', platform: 'browser' }, backupVersion: 'none',
  signedDeposit: null, depositOutcome: 'none', economic: null, claimCredit: null, ...extra });
const view = (t: any, offers: any[] = []): any => ({ revision: 1, closed: false, busy: false, taker: t, takerAvailability: 'available', offers, offerScan: 'elapsed', maker: null, relays: ['wss://relay.example'] });
const noop = () => {};
const panel = (t: any, message: string | null = null, offers: any[] = []) => <NativeFollowerPanel pair={pair} nowMs={NOW} autoAdvance={false} message={message}
  sourceAvailable availability={{ state: 'ready' }} view={view(t, offers)} relays={['wss://relay.example']} maxFee="0.5" onRelays={noop} onMaxFee={noop}
  canTake onScan={noop} onStopScan={noop} onTake={noop} onAction={noop} onFile={noop} onSettings={noop} onUnlock={noop} onPersistent={noop} initialFundingAvailable />;
const txid = 'c0ffee'.repeat(10) + 'abcd';
const frames: Record<string, any> = {
  '01-browse-offers': panel(null as any, null, [offer]),
  '02-quote': <NativeSwapQuote sendSymbol="WOW" getSymbol="LTC" refundHours={6} youSend="42 WOW" youGet="1 LTC" rate="42 WOW per LTC" fees={[{ label: 'LTC network fee', value: '~0.00002 LTC' }, { label: 'WOW network fee', value: '~0.001 WOW' }]}
    roughTime="30 to 60 minutes" expiresAtSec={sec + 9 * 60} nowMs={NOW} onConfirm={noop} onBack={noop} />,
  '03-ready-to-start': panel(taker('selected'), null, [offer]),
  '04-waiting-for-peer': panel(taker('awaiting-ack', { listening: true }), null, [offer]),
  '05-waiting-for-their-lock': panel(taker('awaiting-msg4', { listening: true }), null, [offer]),
  '06-fund-confirm': panel(taker('recovery-ready', { backupVersion: 'none' }), null, [offer]),
  '07-locked-recovery-armed': panel(taker('deposit-submitted', { depositOutcome: 'submitted', backupVersion: 'signed', signedDeposit: { operation32: 'd'.repeat(64), txid32: txid, feeAtoms: '1000000000' } }), null, [offer]),
  '08-claim-confirmations': panel(taker('claim-submitted', { claimCredit: { state: 'waiting', confirmations: 1, minimumConfirmations: 3 }, signedDeposit: { operation32: 'd'.repeat(64), txid32: txid, feeAtoms: '1' } }), null, [offer]),
  '09-done': panel(taker('completed', { claimCredit: { state: 'verified', receivedAtoms: '99990000', feeAtoms: '10000', confirmations: 3, minimumConfirmations: 3 }, signedDeposit: { operation32: 'd'.repeat(64), txid32: txid, feeAtoms: '1' }, economic: { effect: { kind: 'claim', outcome: 'submitted', localId: 'e'.repeat(64) } } }), null, [offer]),
  '10-error-before-funding': panel(taker('awaiting-accept', { listening: false }), 'The other side did not answer in time.', [offer]),
  '11-error-after-funding': panel(taker('deposit-unknown', { depositOutcome: 'unknown', backupVersion: 'signed' }), 'We could not reach the Wownero node.', [offer]),
};
const params = new URLSearchParams(location.search);
const name = params.get('frame') ?? '01-browse-offers';
const theme = params.get('theme') === 'light' ? { bg: '#ffffff', fg: '#111114', elev: '#f4f4f6', border: '#d4d4d8', strong: '#a1a1aa' } : { bg: '#0e0e10', fg: '#f5f5f5', elev: '#1a1a1e', border: '#2e2e34', strong: '#52525b' };
const r = document.documentElement.style;
r.setProperty('--smirk-bg', theme.bg); r.setProperty('--smirk-fg', theme.fg); r.setProperty('--smirk-bg-elevated', theme.elev);
r.setProperty('--smirk-border', theme.border); r.setProperty('--smirk-border-strong', theme.strong); r.setProperty('--smirk-accent', '#7c3aed'); r.setProperty('--smirk-accent-fg', '#ffffff');
document.body.style.cssText = `margin:0;background:${theme.bg};color:${theme.fg};font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px`;
render(<div class="native-swap-page" style={{ padding: 16, boxSizing: 'border-box' }}>{frames[name]}</div>, document.getElementById('root')!);
(window as any).__frames = Object.keys(frames);
