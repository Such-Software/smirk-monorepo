import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, encryptWithAad, decryptWithAad } from './crypto';
import { ethTokens, type EthToken, ethereumAddress, parseEthereumAccount, reviewEthereumTransfer, signApprovedEth } from './ethereum';
import type { PlatformStorage } from './state/platform';

type Review = ReturnType<typeof reviewEthereumTransfer>;
type Stage = 'unknown' | 'pending' | 'included' | 'reverted' | 'finalized' | 'failed' | 'nonce_used' | 'receipt_missing';
type Checkpoint = { token?: EthToken; raw: string; hash: string; nonce: number; to: string; amount: string; limit: string };
export type EthPayment = Omit<Checkpoint,'raw'> & { stage?: Stage; fee?: string };
export type EthReview = Review;
type Context = {
  storage: PlatformStorage;
  seed: Uint8Array;
  current(): void;
  post(action: 'estimate'|'broadcast'|'receipt', body: object): Promise<unknown>;
};

function precision(token?: EthToken) {
  if (token === undefined || token === 'DAI') return 18;
  if (token === 'USDC' || token === 'USDT') return 6;
  throw Error('Unsupported Ethereum asset.');
}

export function formatEth(units: bigint, token?: EthToken) {
  const decimals = precision(token);
  const text = units.toString().padStart(decimals + 1, '0');
  return (text.slice(0, -decimals) + '.' + text.slice(-decimals)).replace(/\.?0+$/, '');
}

export function parseEth(amount: string, token?: EthToken) {
  const decimals = precision(token);
  if (typeof amount !== 'string' || !/^(?:0|[1-9]\d{0,77})(?:\.\d{1,18})?$/.test(amount)) throw Error('Enter an exact amount.');
  const [whole, fraction = ''] = amount.split('.');
  if (fraction.length > decimals) throw Error('Too many decimal places.');
  const value = BigInt(whole + fraction.padEnd(decimals, '0'));
  if (value <= 0n || value >= 2n ** 256n) throw Error('Invalid transfer amount.');
  return value;
}

// One encrypted, wallet-scoped outbox across backend changes. Call all mutations
// under the same origin-wide wallet lock. No automatic retry or replacement.
export function ethereumPayments({storage, seed, current, post}: Context) {
  current();
  const from = ethereumAddress(seed);
  const slot = 'smirk.eth.1.outbox.v1.' + bytesToHex(sha256(sha256(seed)));
  const aad = new TextEncoder().encode(slot);
  function crypt(bytes: Uint8Array, encrypt: boolean) {
    current();
    const key = hkdf(sha256, seed, undefined, aad, 32);
    try { return (encrypt ? encryptWithAad : decryptWithAad)(bytes, key, aad); }
    finally { key.fill(0); }
  }
  async function read(): Promise<Checkpoint | null> {
    current();
    if (!storage.readPresence) throw Error('Wallet storage unavailable.');
    const saved = await storage.readPresence(slot);
    current();
    if (!saved.present) return null;
    if (typeof saved.value !== 'string' || saved.value.length > 4096) throw Error('Invalid ETH checkpoint.');
    const bytes = crypt(hexToBytes(saved.value), false);
    try {
      const item = JSON.parse(new TextDecoder().decode(bytes));
      if (!item || !/^0x[0-9a-f]{64}$/.test(item.hash) || !/^0x02[0-9a-f]+$/.test(item.raw) ||
          !Number.isSafeInteger(item.nonce) || item.nonce < 0 || !/^0x[0-9a-fA-F]{40}$/.test(item.to)) {
        throw Error('Invalid ETH checkpoint.');
      }
      parseEth(item.amount, item.token);
      parseEth(item.limit);
      return item;
    } finally { bytes.fill(0); }
  }
  function summary({raw: _, ...payment}: Checkpoint): EthPayment { return payment; }
  async function quote(to: string, amount: string, token?: EthToken) {
    current();
    const value = parseEth(amount, token);
    if (!/^0x[0-9a-fA-F]{40}$/.test(to) || /^0x0{36}/.test(to) || to.toLowerCase() === from.toLowerCase()) {
      throw Error('Invalid recipient.');
    }
    const request = { ...(token ? {token} : {}), from, to, value: '0x' + value.toString(16) };
    const data = await post('estimate', request) as Record<string, unknown>;
    current();
    if (data?.to !== to || data.value !== request.value || (data.token ?? undefined) !== token ||
        typeof data.gas !== 'number' || !Number.isSafeInteger(data.gas) ||
        (token ? !ethTokens.includes(token) || data.gas <= 21000 || data.gas > 150000 : data.gas !== 21000)) {
      throw Error('Estimate mismatch.');
    }
    const raw = data.account as Record<string,unknown>;
    const account = parseEthereumAccount(token ? {...raw,tokens:{[token]:data.token_balance}} : raw, from);
    return {account, gas:BigInt(data.gas), value};
  }
  async function existing(hash: string) {
    const saved = await read();
    if (!saved || saved.hash !== hash) throw Error('Check the current transfer.');
    return saved;
  }
  async function relay(item: Checkpoint): Promise<EthPayment> {
    current();
    const result = await post('broadcast', {hash:item.hash, raw:item.raw}) as {hash?: string};
    current();
    if (result?.hash !== item.hash) throw Error('Unconfirmed ETH relay.');
    return summary(item);
  }
  async function status(hash: string): Promise<EthPayment> {
    const item = await existing(hash);
    const transfer = item.token && {token:item.token, to:item.to, value:'0x' + parseEth(item.amount,item.token).toString(16)};
    const result = await post('receipt', {hash, from, nonce:item.nonce, ...(transfer ? {transfer} : {})}) as Record<string, unknown>;
    current();
    const stage = result?.stage as Stage;
    if (result?.hash !== hash || !['unknown','pending','included','reverted','finalized','failed','nonce_used','receipt_missing'].includes(stage)) {
      throw Error('Invalid ETH receipt.');
    }
    if (['unknown','pending','nonce_used','receipt_missing'].includes(stage)) {
      if (result.fee !== null || result.block !== null) throw Error('Unexpected receipt data.');
      return {...summary(item), stage};
    }
    if (typeof result.block !== 'number' || !Number.isSafeInteger(result.block) || result.block <= 0 ||
        typeof result.fee !== 'string' || !/^0x[1-9a-f][0-9a-f]{0,63}$/.test(result.fee) ||
        BigInt(result.fee) > parseEth(item.limit)) throw Error('Invalid block or fee.');
    return {...summary(item), stage, fee:formatEth(BigInt(result.fee))};
  }
  return {
    slot, status,
    async resume() {
      const saved = await read();
      return saved && summary(saved);
    },
    async review(to: string, amount: string, token?: EthToken) {
      if (await read()) throw Error('Check the previous transfer.');
      const {account, value, gas} = await quote(to, amount, token);
      return reviewEthereumTransfer(account, to, value, gas, Date.now(), token);
    },
    async send(approved: Review) {
      if (await read()) throw Error('Check the previous transfer.');
      const tx = approved.transaction;
      const amount = formatEth(tx.value, tx.token);
      const {account, gas} = await quote(tx.to, amount, tx.token);
      if (gas > tx.gas) throw Error('Review the higher gas limit.');
      current();
      const signed = signApprovedEth(seed, account, approved);
      const item = {...signed, ...(tx.token ? {token:tx.token} : {}), nonce:tx.nonce, to:tx.to, amount, limit:formatEth(approved.networkFeeLimit)};
      const plain = new TextEncoder().encode(JSON.stringify(item));
      let sealed: string;
      try { sealed = bytesToHex(crypt(plain, true)); } finally { plain.fill(0); }
      await storage.set(slot, sealed);
      const saved = await existing(item.hash);
      if (saved.raw !== item.raw) throw Error('ETH checkpoint mismatch.');
      return relay(saved);
    },
    async retry(hash: string) {
      const result = await status(hash);
      if (result.stage !== 'unknown') return result;
      return relay(await existing(hash));
    },
    async acknowledge(displayed: EthPayment) {
      const {stage, fee} = await status(displayed.hash);
      if (stage !== 'finalized' && stage !== 'failed') throw Error('Not finalized.');
      // Never dismiss a different outcome from the one the user reviewed.
      if (stage !== displayed.stage || fee !== displayed.fee) throw Error('ETH result changed.');
      current();
      await storage.remove(slot);
      if (await read()) throw Error('ETH checkpoint still present.');
    },
  };
}
