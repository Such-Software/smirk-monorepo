/// <reference path="./native-swap-product-config.d.ts" />
import { nativePairFromAssets, LEGACY_NATIVE_CHAIN_PAIR, type NativeChainPair } from '@smirk/core';
import {currentNativeHistoricalProduct} from '../../../core/dist/internal/native-historical-product.js';
import {ORDINARY_LEADER_BUILD_SURFACE} from './native-ordinary-leader-source';
import { configuration } from '@smirk/internal/native-swap-product-config';
import { currentOrdinaryLeaderAdmission,currentHistoricalLeaderSupport } from './native-ordinary-leader-source';
import { INITIAL_ACTIVE_FOLLOWER_ENABLED } from './native-follower-activation';
import {currentOrdinaryFollowerAdmission,currentHistoricalFollowerSupport} from './native-ordinary-follower-source';
import { FOLLOWER_RECOVERY_PRODUCT_SELECTOR, REVERSE_PRODUCT_SELECTOR } from './native-swap-product-policy';
import type { NativeSwapSettlementActionName } from '@smirk/ui';
import { LTC_SPEND_LEDGER_INSTALLATION_ENABLED, WOW_SPEND_LEDGER_INSTALLATION_ENABLED, currentForwardFollowerCampaign } from '@smirk/core/internal/wallet-authority';

export interface NativeSwapSourcePolicy {
  readonly productAvailable: boolean;
  readonly makerAuthoring: 'available' | 'unavailable';
  readonly takerAuthoring: 'available' | 'unavailable';
  readonly funding: 'unavailable';
  readonly settlementPreparation:'available'|'unavailable';
  readonly settlementActions:readonly NativeSwapSettlementActionName[];
  readonly followerRecovery:'available'|'unavailable';
  readonly historicalRecovery: 'available' | 'unavailable';
  readonly makerReason: 'product-unavailable' | 'installation-unavailable' | 'admission-unavailable' | null;
}
/** Build-owned identity only; provenance labels and caller flags cannot supply compatibility. */
export function nativeHistoricalProductSource():unknown {
 if(!configuration.enabled||!/^[a-f0-9]{40}$/.test(configuration.clientSourceCommit40)
  ||!/^[a-f0-9]{40}$/.test(configuration.metadata.buildSourceCommit)||!/[1-9a-f]/.test(configuration.clientSourceCommit40)||!/[1-9a-f]/.test(configuration.metadata.buildSourceCommit))return undefined;
 return Object.freeze({nativeInputsDigest32:configuration.metadata.sourceManifestSha256,productWasmDigest32:configuration.metadata.wasmSha256,
  productGlueDigest32:configuration.metadata.moduleSha256,walletWasmDigest32:configuration.walletWasmSha256});
}
/** Presentation only. Native owners, installers and fixed effects enforce their own admission. */
export function readNativeSwapSourcePolicy(pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR): NativeSwapSourcePolicy {
  const productAvailable = configuration.enabled;
  const tuple=nativeHistoricalProductSource();
  const supported=(role:'leader'|'follower'|'reverse-maker'|'reverse-requester')=>currentNativeHistoricalProduct(role,ORDINARY_LEADER_BUILD_SURFACE,tuple,pair);
  const maker = productAvailable && LTC_SPEND_LEDGER_INSTALLATION_ENABLED && WOW_SPEND_LEDGER_INSTALLATION_ENABLED;
  const followerProduct=productAvailable&&(configuration.metadata.selector===FOLLOWER_RECOVERY_PRODUCT_SELECTOR
    ||configuration.metadata.selector===REVERSE_PRODUCT_SELECTOR);
  let ordinary=false;
  try{ordinary=maker&&currentOrdinaryLeaderAdmission(pair)!==null&&currentHistoricalLeaderSupport(pair)!==null;}catch{/* Invalid source data cannot advertise a new trade. */}
  let taker=false;
  try{const campaign=currentForwardFollowerCampaign();taker=followerProduct&&(INITIAL_ACTIVE_FOLLOWER_ENABLED||campaign!==null)
    &&(maker||campaign!==null)&&currentOrdinaryFollowerAdmission(pair)!==null&&currentHistoricalFollowerSupport(pair)!==null;}catch{/* Invalid source data cannot advertise a new trade. */}
  return Object.freeze({ productAvailable, makerAuthoring: ordinary ? 'available' : 'unavailable',
    takerAuthoring: taker?'available':'unavailable', funding: 'unavailable', settlementPreparation:ordinary?'available':'unavailable',
    // General funding requires qualified source admission.
    settlementActions:Object.freeze([]),
    followerRecovery:followerProduct&&(supported('follower')||supported('reverse-maker'))?'available':'unavailable',
    historicalRecovery: productAvailable&&(['leader','follower','reverse-maker','reverse-requester'] as const).some(supported) ? 'available' : 'unavailable',
    makerReason: !productAvailable ? 'product-unavailable' : !LTC_SPEND_LEDGER_INSTALLATION_ENABLED || !WOW_SPEND_LEDGER_INSTALLATION_ENABLED ? 'installation-unavailable' : !ordinary ? 'admission-unavailable' : null });
}

/** Saved records retain their original pair; the current authoring draft cannot hide recovery. */
export function readNativeSwapRecoverySourcePolicy():Readonly<Pick<NativeSwapSourcePolicy,'historicalRecovery'|'followerRecovery'>> {
 let historical=false,follower=false;
 for(const u of ['btc','ltc']as const)for(const q of ['xmr','wow']as const){
  const policy=readNativeSwapSourcePolicy(nativePairFromAssets(u,q));
  historical||=policy.historicalRecovery==='available';follower||=policy.followerRecovery==='available';
 }
 return Object.freeze({historicalRecovery:historical?'available':'unavailable',followerRecovery:follower?'available':'unavailable'});
}

/** Public stock mainnet discovery recipient, pinned to BasicSwap 277b46b0. */
export const NATIVE_SWAP_DISCOVERY_RECIPIENT = '035758c4a22d7dd59165db02a56156e790224361eb3191f02197addcb3bde903d2';
