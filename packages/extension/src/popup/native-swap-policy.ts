/// <reference path="./native-swap-product-config.d.ts" />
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
/** Presentation only. Native owners, installers and fixed effects enforce their own admission. */
export function readNativeSwapSourcePolicy(): NativeSwapSourcePolicy {
  const productAvailable = configuration.enabled;
  const maker = productAvailable && LTC_SPEND_LEDGER_INSTALLATION_ENABLED && WOW_SPEND_LEDGER_INSTALLATION_ENABLED;
  const followerProduct=productAvailable&&(configuration.metadata.selector===FOLLOWER_RECOVERY_PRODUCT_SELECTOR
    ||configuration.metadata.selector===REVERSE_PRODUCT_SELECTOR);
  let ordinary=false;
  try{ordinary=maker&&currentOrdinaryLeaderAdmission()!==null&&currentHistoricalLeaderSupport()!==null;}catch{/* Invalid source data cannot advertise a new trade. */}
  let taker=false;
  try{const campaign=currentForwardFollowerCampaign();taker=followerProduct&&(INITIAL_ACTIVE_FOLLOWER_ENABLED||campaign!==null)
    &&(maker||campaign!==null)&&currentOrdinaryFollowerAdmission()!==null&&currentHistoricalFollowerSupport()!==null;}catch{/* Invalid source data cannot advertise a new trade. */}
  return Object.freeze({ productAvailable, makerAuthoring: ordinary ? 'available' : 'unavailable',
    takerAuthoring: taker?'available':'unavailable', funding: 'unavailable', settlementPreparation:ordinary?'available':'unavailable',
    // General funding requires qualified source admission.
    settlementActions:Object.freeze([]),
    followerRecovery:followerProduct?'available':'unavailable',
    historicalRecovery: productAvailable ? 'available' : 'unavailable',
    makerReason: !productAvailable ? 'product-unavailable' : !LTC_SPEND_LEDGER_INSTALLATION_ENABLED || !WOW_SPEND_LEDGER_INSTALLATION_ENABLED ? 'installation-unavailable' : !ordinary ? 'admission-unavailable' : null });
}

/** Public stock mainnet discovery recipient, pinned to BasicSwap 277b46b0. */
export const NATIVE_SWAP_DISCOVERY_RECIPIENT = '035758c4a22d7dd59165db02a56156e790224361eb3191f02197addcb3bde903d2';
