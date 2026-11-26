/// <reference path="../../../core/src/internal/native-ordinary-leader-platform.d.ts" />
/// <reference path="./native-swap-product-config.d.ts" />
import { extensionPageOk } from '../../../core/dist/internal/extension-page.js';
import { LEGACY_NATIVE_CHAIN_PAIR, type NativeChainPair } from '@smirk/core';
import {currentNativeHistoricalProduct} from '../../../core/dist/internal/native-historical-product.js';
import {nativeHistoricalProductSource} from './native-swap-policy';
/** Presentation gates only; native owners independently enforce genuine source and custody. */
import {configuration} from '@smirk/internal/native-swap-product-config';
import {readOrdinaryLeaderPlatform} from '@smirk/internal/native-ordinary-leader-platform';
import {LTC_SPEND_LEDGER_INSTALLATION_ENABLED,WOW_SPEND_LEDGER_INSTALLATION_ENABLED} from '@smirk/core/internal/wallet-authority';
import {currentOrdinaryReverseMakerAdmission,currentHistoricalReverseMakerSupport,currentOrdinaryReverseRequesterAdmission,currentHistoricalReverseRequesterSupport,type OrdinaryReverseSupport} from '../../../core/dist/internal/native-ordinary-reverse-admission.js';
import {ORDINARY_LEADER_BUILD_SURFACE} from './native-ordinary-leader-source';
import {REVERSE_PRODUCT_SELECTOR} from './native-swap-product-policy';

const selector=REVERSE_PRODUCT_SELECTOR;
function matchesRuntime(policy:Readonly<OrdinaryReverseSupport>|null):boolean{
 if(!policy||policy.surface!==ORDINARY_LEADER_BUILD_SURFACE)return false;
 if(policy.surface==='desktop'){
  const runtime=readOrdinaryLeaderPlatform();return runtime?.surface==='desktop'&&runtime.appIdentifier===policy.appIdentifier&&runtime.appVersion===policy.appVersion
   &&runtime.windowLabel===policy.windowLabel&&policy.bundleTypes.includes(runtime.bundleType);
 }
 const runtime=typeof chrome==='undefined'?undefined:chrome.runtime;
 return typeof location!=='undefined'&&extensionPageOk(policy.extensionId,runtime)
  &&typeof runtime.getManifest==='function'&&runtime.getManifest().manifest_version===3&&typeof window!=='undefined'&&window.top===window;
}
function sameSource(initial:Readonly<OrdinaryReverseSupport>|null,historical:Readonly<OrdinaryReverseSupport>|null):boolean{
 if(!initial||!historical)return false;
 return (['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId'] as const).every(key=>initial.source[key]===historical.source[key]);
}
export function readNativeReverseSourcePolicy(pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR):Readonly<{maker:boolean;requester:boolean;historicalMaker:boolean;historicalRequester:boolean}>{
 let maker=false,requester=false,historicalMaker=false,historicalRequester=false;
 try{const product=configuration.enabled&&configuration.metadata.selector===selector;
  const makerHistory=product?currentHistoricalReverseMakerSupport(ORDINARY_LEADER_BUILD_SURFACE,pair):null;
  const requesterHistory=product?currentHistoricalReverseRequesterSupport(ORDINARY_LEADER_BUILD_SURFACE,pair):null;
  historicalMaker=product&&matchesRuntime(makerHistory)&&currentNativeHistoricalProduct('reverse-maker',ORDINARY_LEADER_BUILD_SURFACE,nativeHistoricalProductSource(),pair);historicalRequester=product&&matchesRuntime(requesterHistory)&&currentNativeHistoricalProduct('reverse-requester',ORDINARY_LEADER_BUILD_SURFACE,nativeHistoricalProductSource(),pair);
  const installed=product&&LTC_SPEND_LEDGER_INSTALLATION_ENABLED&&WOW_SPEND_LEDGER_INSTALLATION_ENABLED;
  const makerInitial=installed&&historicalMaker?currentOrdinaryReverseMakerAdmission(ORDINARY_LEADER_BUILD_SURFACE,pair):null;
  const requesterInitial=installed&&historicalRequester?currentOrdinaryReverseRequesterAdmission(ORDINARY_LEADER_BUILD_SURFACE,pair):null;
  maker=installed&&historicalMaker&&matchesRuntime(makerInitial)&&sameSource(makerInitial,makerHistory);
  requester=installed&&historicalRequester&&matchesRuntime(requesterInitial)&&sameSource(requesterInitial,requesterHistory);
 }catch{/* Unknown source or runtime metadata never advertises a capability. */}
 return Object.freeze({maker,requester,historicalMaker,historicalRequester});
}
