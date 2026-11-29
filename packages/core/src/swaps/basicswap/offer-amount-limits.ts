/**
 * Per-coin offer amount floors. This is the one place Smirk keeps them.
 *
 * The values mirror stock BasicSwap 0.19.2 mainnet chainparams
 * (`basicswap/interface/<coin>/chainparams.py`, key `min_amount`, atomic units).
 * Stock `validateOfferAmounts` (`basicswap.py:4220-4223`) requires BOTH totals of an
 * offer to be STRICTLY greater than the coin's floor, and it runs again when a peer
 * receives the offer. An offer at or below a floor is therefore refused on publish
 * ("From/To amount below min value for chain") and dropped by a stock 0.19.2 peer.
 *
 * Every coin's floor happens to be 0.001 coin, but the atomic value differs with the
 * coin's decimals: 0.001 XMR is ten times as many atoms as 0.001 WOW.
 */
import type { NativeChainPair } from './chain-pair';

export type BasicSwapFloorAsset = 'btc' | 'ltc' | 'xmr' | 'wow' | 'part';

/** Stock mainnet `min_amount`, in atomic units. An amount must be greater than this. */
export const BASICSWAP_MIN_AMOUNT_ATOMS: Readonly<Record<BasicSwapFloorAsset, bigint>> = Object.freeze({
  btc: 100_000n, // 0.001 BTC, 8 decimals
  ltc: 100_000n, // 0.001 LTC, 8 decimals
  part: 100_000n, // 0.001 PART, 8 decimals
  xmr: 1_000_000_000n, // 0.001 XMR, 12 decimals
  wow: 100_000_000n, // 0.001 WOW, 11 decimals
});
/** Proposed chainparams in BasicSwap PR 880, revision a2446a0b. Advisory for new drafts only.
 * No peer capability on the offer identifies its chainparams version. */
const PROPOSED_MIN_AMOUNT_ATOMS: Readonly<Record<BasicSwapFloorAsset, bigint>> = Object.freeze({
  btc: 10_000n, ltc: 1_000_000n, part: 10_000_000n, xmr: 1_000_000_000n, wow: 100_000_000_000n,
});

/** For a draft accepted by our tagged baseline, name only stricter proposed peer limits it misses. */
export function swapPeerMinimumHint(pair: Pick<NativeChainPair, 'utxo' | 'privacy'>, utxo: bigint, privacy: bigint): string | null {
  const limits = ([[pair.utxo, utxo], [pair.privacy, privacy]] as const).flatMap(([asset, atoms]) => {
    const proposed = PROPOSED_MIN_AMOUNT_ATOMS[floorAsset(asset)];
    return atoms > basicSwapMinAmountAtoms(asset) && atoms <= proposed ? [swapAmountLabel(proposed, asset)] : [];
  });
  return limits.length ? `Peers testing the proposed BasicSwap limits require more than ${limits.join(' and more than ')}.` : null;
}

/** Mirrors chainparams `decimal_places`; the test pins it to the asset registry. */
export const BASICSWAP_DECIMALS: Readonly<Record<BasicSwapFloorAsset, number>> = Object.freeze({ btc: 8, ltc: 8, part: 8, xmr: 12, wow: 11 });

/**
 * Native authoring ceilings (exclusive). These predate this module and are at or below
 * stock `max_amount` (10,000,000 coins) for every coin.
 */
export const NATIVE_MAX_UTXO_ATOMS = 1_000_000_000_000_000n;
export const NATIVE_MAX_PRIVACY_ATOMS = 1_000_000_000_000_000_000n;

function floorAsset(asset: string): BasicSwapFloorAsset {
  if (!Object.hasOwn(BASICSWAP_MIN_AMOUNT_ATOMS, asset)) throw Error('No BasicSwap amount floor is known for this asset.');
  return asset as BasicSwapFloorAsset;
}
/** The stock floor for one coin. The amount must be strictly greater. */
export function basicSwapMinAmountAtoms(asset: string): bigint { return BASICSWAP_MIN_AMOUNT_ATOMS[floorAsset(asset)]; }
/** The smallest amount a stock peer accepts: one atomic unit above the floor. */
export function basicSwapSmallestAmountAtoms(asset: string): bigint { return basicSwapMinAmountAtoms(asset) + 1n; }

/** Atomic units as trimmed decimal text: no trailing zeros, no float math. */
export function swapAmountText(atoms: bigint, asset: string): string {
  const places = BASICSWAP_DECIMALS[floorAsset(asset)];
  const padded = atoms.toString().padStart(places + 1, '0');
  const fraction = padded.slice(padded.length - places).replace(/0+$/, '');
  const whole = padded.slice(0, padded.length - places);
  return fraction ? `${whole}.${fraction}` : whole;
}
const grouped = (atoms: bigint) => atoms.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const usesSats = (asset: string) => asset === 'btc' || asset === 'ltc';
/** "0.00100001 LTC (100,001 sats)" for Bitcoin-style coins, "0.00100000001 WOW" otherwise. */
export function swapAmountLabel(atoms: bigint, asset: string): string {
  const text = `${swapAmountText(atoms, asset)} ${asset.toUpperCase()}`;
  return usesSats(asset) ? `${text} (${grouped(atoms)} sats)` : text;
}
/** The always-visible hint under an amount field, e.g. "Minimum: more than 0.001 BTC (100,000 sats)". */
export function swapMinimumHint(asset: string): string { return `Minimum: more than ${swapAmountLabel(basicSwapMinAmountAtoms(asset), asset)}`; }

export type SwapAmountSide = 'utxo' | 'privacy';
export interface SwapAmountIssue {
  readonly side: SwapAmountSide;
  readonly asset: string;
  readonly reason: 'too-small' | 'too-large';
  /** The exclusive bound that was hit. */
  readonly boundAtoms: bigint;
  /** For 'too-small': the smallest amount that works. */
  readonly smallestAtoms: bigint | null;
  /** Plain words: which side, why, and the amount that works. */
  readonly message: string;
}
function sideIssue(side: SwapAmountSide, asset: string, atoms: bigint, maximum: bigint): SwapAmountIssue | null {
  const floor = basicSwapMinAmountAtoms(asset), symbol = asset.toUpperCase();
  if (atoms <= floor) {
    const smallest = floor + 1n;
    return Object.freeze({ side, asset, reason: 'too-small' as const, boundAtoms: floor, smallestAtoms: smallest,
      message: `The ${symbol} amount is too small. BasicSwap 0.19.2 rejects offers at or below ${swapAmountLabel(floor, asset)}. The smallest ${symbol} amount for this version is ${swapAmountLabel(smallest, asset)}.` });
  }
  if (atoms >= maximum) return Object.freeze({ side, asset, reason: 'too-large' as const, boundAtoms: maximum, smallestAtoms: null,
    message: `The ${symbol} amount is too large. Enter less than ${swapAmountText(maximum, asset)} ${symbol}.` });
  return null;
}
/**
 * Every side of an offer that a stock peer would refuse. Empty means both totals pass.
 * Smirk authors and takes full fills only: a bid always equals the offered total, whatever minimum
 * bid a peer's offer allows, so this same check covers the bid floor.
 */
export function nativeOfferAmountIssues(pair: Pick<NativeChainPair, 'utxo' | 'privacy'>, utxoAtoms: bigint, privacyAtoms: bigint): readonly SwapAmountIssue[] {
  return Object.freeze([sideIssue('utxo', pair.utxo, utxoAtoms, NATIVE_MAX_UTXO_ATOMS), sideIssue('privacy', pair.privacy, privacyAtoms, NATIVE_MAX_PRIVACY_ATOMS)]
    .filter((issue): issue is SwapAmountIssue => issue !== null));
}
/** True when a stock BasicSwap peer accepts both totals. */
export function nativeOfferAmountsAccepted(pair: Pick<NativeChainPair, 'utxo' | 'privacy'>, utxoAtoms: bigint, privacyAtoms: bigint): boolean {
  return nativeOfferAmountIssues(pair, utxoAtoms, privacyAtoms).length === 0;
}
