/** Recognized protocol units and identities, never a funding admission. */
import { registry } from '@smirk/assets';

export type NativeUtxoAsset = 'btc' | 'ltc';
export type NativePrivacyAsset = 'xmr' | 'wow';
export type NativePairId = `${NativeUtxoAsset}-${NativePrivacyAsset}`;
export type NativePairRole = 'leader-settlement' | 'follower-recovery' | 'reverse-settlement';
export interface NativeChainPair {
  readonly id: NativePairId;
  readonly utxo: NativeUtxoAsset;
  readonly privacy: NativePrivacyAsset;
  readonly utxoAsset: NativeUtxoAsset;
  readonly privacyAsset: NativePrivacyAsset;
  readonly utxoCoinId: '2' | '3';
  readonly privacyCoinId: '6' | '9';
  readonly utxoBlockSeconds:150|600;
  readonly privacyBlockSeconds:120|300;
  readonly utxoDecimals: number;
  readonly privacyDecimals: number;
}
const profiles = new Map<NativePairId, Readonly<NativeChainPair>>();
for (const utxoAsset of ['btc', 'ltc'] as const) for (const privacyAsset of ['xmr', 'wow'] as const) {
  const id = `${utxoAsset}-${privacyAsset}` as NativePairId;
  profiles.set(id, Object.freeze({ id, utxo: utxoAsset, privacy: privacyAsset, utxoAsset, privacyAsset,
    utxoCoinId: utxoAsset === 'btc' ? '2' : '3', privacyCoinId: privacyAsset === 'xmr' ? '6' : '9',
    utxoBlockSeconds:utxoAsset==='btc'?600:150,privacyBlockSeconds:privacyAsset==='xmr'?120:300,
    utxoDecimals: registry.mustGet(utxoAsset).decimals, privacyDecimals: registry.mustGet(privacyAsset).decimals }));
}
export class NativeChainPairRefusal extends Error {
  constructor(readonly cause: 'pair' | 'coin_ids' | 'algorithm' | 'binding') { super(`Native chain pair refused: ${cause}.`); }
}
export function nativePairFromAssets(utxoAsset: unknown, privacyAsset: unknown): Readonly<NativeChainPair> {
  if ((utxoAsset !== 'btc' && utxoAsset !== 'ltc') || (privacyAsset !== 'xmr' && privacyAsset !== 'wow'))
    throw new NativeChainPairRefusal('pair');
  return profiles.get(`${utxoAsset}-${privacyAsset}`)!;
}
export const LEGACY_NATIVE_CHAIN_PAIR = nativePairFromAssets('ltc', 'wow');
export type NativePairDirection = `${NativeUtxoAsset}-for-${NativePrivacyAsset}` | `${NativePrivacyAsset}-for-${NativeUtxoAsset}`;
export function nativePairFromDirection(value: unknown): Readonly<{ pair: Readonly<NativeChainPair>; utxoFirst: boolean }> {
  if (typeof value !== 'string') throw new NativeChainPairRefusal('binding');
  for (const pair of profiles.values()) {
    if (value === `${pair.utxoAsset}-for-${pair.privacyAsset}`) return Object.freeze({pair, utxoFirst: true});
    if (value === `${pair.privacyAsset}-for-${pair.utxoAsset}`) return Object.freeze({pair, utxoFirst: false});
  }
  throw new NativeChainPairRefusal('binding');
}
/** Callers use native-validated offer coin IDs. Parsing these public IDs grants no authority. */
export function nativeChainPair(coinFrom: unknown, coinTo: unknown): Readonly<{ pair: Readonly<NativeChainPair>; utxoFirst: boolean }> {
  const coin = (value: unknown): string => {
    if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
    if (typeof value === 'string' && /^(2|3|6|9)$/.test(value)) return value;
    throw new NativeChainPairRefusal('coin_ids');
  };
  const from = coin(coinFrom), to = coin(coinTo);
  const utxoFirst = from === '2' || from === '3';
  const u = utxoFirst ? from : to, p = utxoFirst ? to : from;
  if (!['2', '3'].includes(u) || !['6', '9'].includes(p)) throw new NativeChainPairRefusal('coin_ids');
  return Object.freeze({ pair: nativePairFromAssets(u === '2' ? 'btc' : 'ltc', p === '6' ? 'xmr' : 'wow'), utxoFirst });
}
export function nativePairAlgorithm(pair: NativeChainPair, role: NativePairRole): string {
  const fixed = nativePairFromAssets(pair.utxoAsset, pair.privacyAsset);
  if (fixed.id !== pair.id || !['leader-settlement', 'follower-recovery', 'reverse-settlement'].includes(role))
    throw new NativeChainPairRefusal('algorithm');
  return `BasicSwap/${fixed.utxoAsset.toUpperCase()}-${fixed.privacyAsset.toUpperCase()}/${role}/v1`;
}
export function nativePairFromAlgorithm(value: unknown, role: NativePairRole): Readonly<NativeChainPair> {
  for (const pair of profiles.values()) if (value === nativePairAlgorithm(pair, role)) return pair;
  throw new NativeChainPairRefusal('algorithm');
}
/** The legacy descriptor omits pair; an explicit legacy pair is noncanonical. */
export function nativePairFromDescriptor(value: unknown): Readonly<NativeChainPair> {
  if (value === undefined) return LEGACY_NATIVE_CHAIN_PAIR;
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    throw new NativeChainPairRefusal('binding');
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).length !== 2 || !fields.utxo || !('value' in fields.utxo) || !fields.privacy || !('value' in fields.privacy))
    throw new NativeChainPairRefusal('binding');
  const u = fields.utxo.value, p = fields.privacy.value;
  if (!['bitcoin', 'litecoin'].includes(u) || !['monero', 'wownero'].includes(p)) throw new NativeChainPairRefusal('binding');
  const pair = nativePairFromAssets(u === 'bitcoin' ? 'btc' : 'ltc', p === 'monero' ? 'xmr' : 'wow');
  if (pair === LEGACY_NATIVE_CHAIN_PAIR) throw new NativeChainPairRefusal('binding');
  return pair;
}

/** Native owner/session domain tags. Existing two directions retain their historical values. */
export function nativePairDirectionTag(pair:NativeChainPair,utxoFirst:boolean):number {
 const fixed=nativePairFromAssets(pair.utxoAsset,pair.privacyAsset);
 const base=fixed.id==='ltc-wow'?1:fixed.id==='btc-xmr'?3:fixed.id==='btc-wow'?5:7;
 return base+(utxoFirst?0:1);
}

/** Both source-observation windows plus the fixed safety margin, in seconds. */
export function nativePairCompletionBudgetSeconds(pair:NativeChainPair):number {
 const fixed=nativePairFromAssets(pair.utxoAsset,pair.privacyAsset);if(pair.id!==fixed.id)throw new NativeChainPairRefusal('binding');
 return 2*(6*fixed.utxoBlockSeconds+10*fixed.privacyBlockSeconds)+3600;
}
export function nativePairMinimumFundingCsvSeconds(pair:NativeChainPair):number{return nativePairCompletionBudgetSeconds(pair)+3600;}
