import { fromAtomic, toAtomic } from '../fixtures/live-send.js';

export const terms = {
  ltc: { recipient: 'bob', amount: '0.001', feeCap: '0.00005', confirmations: 1 },
  wow: { recipient: 'carol', amount: '0.1', feeCap: '0.01', confirmations: 4 },
  xmr: { recipient: 'bob', amount: '0.001', feeCap: '0.0005', confirmations: 10 },
} as const;
export type Asset = keyof typeof terms;

export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

export function verifyFee(asset: Asset, destination: string, message: string): bigint {
  const { amount, feeCap } = terms[asset];
  const ticker = asset.toUpperCase();
  const fee = /^Maximum network fee: (\d+(?:\.\d+)?) [A-Z]+$/m.exec(message)?.[1];
  check(fee, 'Missing network fee');
  const atomic = toAtomic(asset, fee);
  check(atomic > 0n && atomic <= toAtomic(asset, feeCap), 'Network fee outside budget');
  const total = toAtomic(asset, amount) + atomic;
  check(message === [
    `Send ${amount} ${ticker} to ${destination}`,
    `Maximum network fee: ${fromAtomic(asset, atomic)} ${ticker}`,
    `Total debit: ${fromAtomic(asset, total)} ${ticker}`,
  ].join('\n'), 'Final payment facts changed');
  return atomic;
}

/** Refuse all early, repeat, wrong-wallet, wrong-chain or alternate backend requests. */
export function relayGate(asset: Asset) {
  let armed = false, seen = 0, allowed = 0;
  const path = asset === 'ltc' ? 'utxo/broadcast' : 'lws/submit_tx';
  return {
    arm() {
      check(!armed && seen === 0, 'A prior submission attempt was observed');
      armed = true;
    },
    permit(source: string, method: string, url: string, payloadAsset: unknown) {
      seen++;
      if (!armed || seen !== 1 || method !== 'POST' || source !== 'alice' || payloadAsset !== asset ||
          url !== 'https://api.smirk.cash/api/v1/wallet/' + path) return false;
      allowed++;
      return true;
    },
    verify(count: number) {
      check(seen === count && allowed === count, 'Unexpected submission count or route');
    },
  };
}

// Electrum reports mined heights without a chain tip. That proves inclusion
// (one confirmation) but never a greater depth. WOW and XMR need the scanner tip.
export function isConfirmed(asset: Asset, status: string | undefined) {
  if (!status) return false;
  if (asset === 'ltc' && /^Block #[1-9]\d*$/.test(status)) return true;
  const match = /^([1-9]\d*) confirmations? \(block #[1-9]\d*\)$/.exec(status);
  return !!match && Number(match[1]) >= terms[asset].confirmations;
}
