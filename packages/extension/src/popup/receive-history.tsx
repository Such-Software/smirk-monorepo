import { useEffect, useState } from 'preact/hooks';
import { sha256 } from '@noble/hashes/sha256';
import {
  api, bytesToHex, decrypt, encrypt, hexToBytes, utxoAddressAt, UtxoAddressBook,
  type BackendCapabilities, type UnlockedWallet,
} from '@smirk/core';
import { WALLET_SPEND_PROFILE_LOCK } from '@smirk/core/internal/wallet-authority';
import { storage } from './singletons';
import { privacyReceiveEnabled, receiveIndexes, subaddressAt } from './receive-subaddress-index';
import { utxoReceiveLimit } from './receive-utxo';
import {
  CoordinatedReceiveIndex, receiveAllocationPolicy,
  type CoordinatedReceiveAsset as Coin, type IssuedReceive,
} from './receive-coordination';

type Caps = BackendCapabilities | null | undefined;
export function hasReceiveHistory(asset: string): asset is Coin {
  return asset === 'btc' || asset === 'ltc' || asset === 'xmr' || asset === 'wow';
}

async function localHistory(wallet: UnlockedWallet, asset: Coin) {
  if (asset === 'btc' || asset === 'ltc') {
    const book = new UtxoAddressBook(storage, wallet.fingerprint, asset);
    return new CoordinatedReceiveIndex(storage, wallet.fingerprint, asset).history(() => book.currentReceiveIndex());
  }
  const {coordinated,legacy} = receiveIndexes(wallet.fingerprint, asset);
  return coordinated.history(() => legacy.currentIssued());
}

function addressAt(wallet: UnlockedWallet, asset: Coin, index: number) {
  if (index === 0) return wallet.addresses[asset];
  if (asset === 'btc' || asset === 'ltc') {
    const xpub = wallet.keys[asset].accountXpub;
    if (!xpub) throw Error('Reopen the wallet to read this address.');
    return utxoAddressAt(asset,xpub,0,index);
  }
  return subaddressAt(wallet,asset,index);
}

// Older profiles only retained the displayed index. Never invent missing
// reservations or discard the old display when its original server upgrades.
export function receiveFallback(caps: Caps, asset: Coin, entry: IssuedReceive) {
  if (entry.index === 0) return;
  if (!caps) return 'Showing your primary address. Scanner support is unknown. Check your connection.';
  const policy = receiveAllocationPolicy(caps,asset);
  const scans = asset === 'btc' || asset === 'ltc' ? utxoReceiveLimit(caps,asset) : privacyReceiveEnabled(caps,asset);
  if (!policy || !scans || policy.max < entry.index || (entry.scope && entry.scope !== policy.scope)) {
    return 'Showing your primary address. Return to the original server to use earlier addresses.';
  }
}

export async function receiveDisplay(wallet: UnlockedWallet, asset: Coin, caps: Caps) {
  const latest = (await localHistory(wallet,asset)).at(-1);
  if (!latest) return wallet.addresses[asset];
  const warning = receiveFallback(caps,asset,latest);
  return warning
    ? {address:wallet.addresses[asset], warning, blockIssuance:true}
    : addressAt(wallet,asset,latest.index);
}

const encoder = new TextEncoder();
function validLabel(text: unknown): text is string {
  return typeof text === 'string' && text.length <= 36 &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text);
}

// Keep names out of grant records and server requests. Domain separation
// also binds each encrypted label to its exact asset and receive index.
export function receiveLabel(wallet: UnlockedWallet, asset: Coin, index: number, current: () => void) {
  const slot = 'smirk:receive-label:v1:' + wallet.fingerprint + ':' + asset + ':' + index;
  function withKey<T>(fn: (key: Uint8Array) => T): T {
    current();
    const key = sha256.create().update(encoder.encode(slot)).update(wallet.keys.btc.privateKey).digest();
    try { return fn(key); } finally { key.fill(0); }
  }
  async function read() {
    current();
    const record = await storage.readPresence?.(slot);
    current();
    if (record?.present === false) return '';
    if (!record || typeof record.value !== 'string' || record.value.length > 512) throw Error('Label unavailable');
    const plain = withKey(key => decrypt(hexToBytes(record.value as string),key));
    try {
      const label = new TextDecoder('utf-8',{fatal:true}).decode(plain);
      if (!validLabel(label)) throw Error('Invalid label');
      return label;
    } finally { plain.fill(0); }
  }
  async function save(text: string, prior: string) {
    if (!validLabel(text)) throw Error('Invalid label');
    await navigator.locks.request(slot, () => navigator.locks.request(WALLET_SPEND_PROFILE_LOCK, {mode:'shared'}, async () => {
      if (await read() !== prior) throw Error('Label changed');
      const markers = await Promise.all(['smirk_native_settlement_quarantine_v1','smirk_follower_recovery_only_v1']
        .map(key => storage.readPresence?.(key)));
      current();
      if (markers.some(marker => marker?.present !== false)) throw Error('Profile unavailable');
      if (text) await storage.set(slot,withKey(key => bytesToHex(encrypt(encoder.encode(text),key))));
      else await storage.remove(slot);
      if (await read() !== text) throw Error('Label write could not be verified');
    }));
  }
  return {read,save};
}

type Props = {
  wallet: UnlockedWallet;
  asset: Coin;
  caps: Caps;
  current: () => void;
  copy: (value: string) => Promise<void> | void;
};

const button = {
  font:'inherit', color:'inherit', cursor:'pointer', padding:'6px 10px', minWidth:0, minHeight:44,
  border:'1px solid var(--smirk-border)', borderRadius:8, background:'var(--smirk-bg-elevated)',
  whiteSpace:'normal', overflowWrap:'anywhere',
} as const;

export function ReceiveHistory(props: Props) {
  const {wallet,asset,current} = props;
  const [rows,setRows] = useState<IssuedReceive[]>();
  const [position,setPosition] = useState(0);
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void localHistory(wallet,asset).then(entries => {
      if (!live) return;
      current();
      setRows([...entries.reverse(),{index:0}]);
    }).catch(() => {if (live) setFailed(true);});
    return () => {live=false;};
  },[wallet,asset]);
  if (failed) return <p role="alert">Address history unavailable. Reopen Receive.</p>;
  const entry = rows?.[position];
  if (!rows || !entry) return <p role="status">Reading address history…</p>;
  return <section style={{width:'100%', maxWidth:480, display:'grid', gridTemplateColumns:'minmax(0,1fr)',
    gap:8, fontSize:14, overflowWrap:'anywhere'}} data-testid="receive-history">
    <div>On this device · {position + 1} of {rows.length}</div>
    <HistoryItem {...props} entry={entry} key={entry.index} />
    {rows.length > 1 && <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:8}}>
      <button type="button" style={button} data-testid="receive-newer" disabled={!position}
        onClick={() => setPosition(position - 1)}>‹ Newer</button>
      <button type="button" style={button} data-testid="receive-older" disabled={position + 1 === rows.length}
        onClick={() => setPosition(position + 1)}>Older ›</button>
    </div>}
  </section>;
}

function HistoryItem({wallet,asset,entry,caps,current,copy}: Props & {entry:IssuedReceive}) {
  const [label,setLabel] = useState<string>();
  const [saved,setSaved] = useState('');
  const [status,setStatus] = useState('');
  const [busy,setBusy] = useState(false);
  const [used,setUsed] = useState<boolean>();
  const warning = receiveFallback(caps,asset,entry);
  let address = '';
  try { address = addressAt(wallet,asset,entry.index); } catch { /* Unavailable derivation. */ }
  useEffect(() => {
    let live = true;
    void receiveLabel(wallet,asset,entry.index,current).read().then(value => {
      if (live) {setLabel(value);setSaved(value);}
    }).catch(() => { if (live) setStatus('Label unavailable.'); });
    return () => {live=false;};
  },[wallet,asset,entry.index]);
  useEffect(() => {
    let live = true;
    if (!address || warning || (asset !== 'btc' && asset !== 'ltc')) return;
    const limit = utxoReceiveLimit(caps,asset);
    if (!limit) return;
    async function activity(coin:'btc'|'ltc', max:number) {
      current();
      const result = await api.getUtxoActivityMulti(coin,[address],max);
      current();
      if (live && !result.error) setUsed(result.data?.addresses[0]?.used);
    }
    void activity(asset,limit).catch(() => { /* No observation. */ });
    return () => {live=false;};
  },[asset,address,warning]);
  async function save() {
    if (busy || label === undefined) return;
    setBusy(true);
    try {
      const next = label.trim();
      await receiveLabel(wallet,asset,entry.index,current).save(next,saved);
      setLabel(next);setSaved(next);setStatus(next ? 'Label saved.' : 'Label removed.');
    } catch {setStatus('Could not save. Reopen history and try again.');}
    finally {setBusy(false);}
  }
  async function copyAddress() {
    if (!address || warning) return;
    try {current();await copy(address);setStatus('Address copied.');}
    catch {setStatus('Copy failed. Reopen Receive.');}
  }
  return <>
    <strong>{entry.index ? 'Address #' + entry.index : 'Primary address'}</strong>
    <div data-testid="receive-history-address" data-no-uppercase style={{fontFamily:'monospace', wordBreak:'break-all'}}>
      {address || 'Address unavailable'}
    </div>
    {warning ? <div role="status">{caps
      ? 'Earlier address. Reconnect to the original server before sharing.'
      : 'Scanner support unknown. Check your connection before sharing.'}</div> :
      <div data-testid="receive-history-activity">{used === undefined ? 'Activity unknown' :
        used ? 'Activity found' : 'No activity reported'}</div>}
    <input type="text" style={{...button, cursor:'text'}} maxLength={36} value={label ?? ''}
      aria-label="Local label" placeholder="Local label" disabled={busy || label === undefined}
      data-testid="receive-label" autoComplete="off" spellcheck={false}
      onInput={event => {setLabel(event.currentTarget.value);setStatus('');}} />
    <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
      <button type="button" data-testid="receive-label-save" style={{...button,flex:'1 1 120px'}}
        disabled={busy || label === undefined || saved === label} onClick={() => void save()}>
        {label?.trim() || !saved ? 'Save label' : 'Remove label'}
      </button>
      {!warning && address && <button type="button" data-testid="receive-history-copy" style={{...button,flex:'1 1 120px'}}
        onClick={() => void copyAddress()}>Copy address</button>}
    </div>
    {status && <div role="status" data-testid="receive-history-status">{status}</div>}
  </>;
}
