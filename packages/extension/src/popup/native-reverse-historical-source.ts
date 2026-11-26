/// <reference path="./native-swap-product-config.d.ts" />
/** Historical compatibility checks. This object cannot create or register a protocol owner. */
import { extensionPageOk } from '../../../core/dist/internal/extension-page.js';
import {WalletKeystore,type UnlockedWallet} from '../../../core/dist/keystore.js';
import {LEGACY_NATIVE_CHAIN_PAIR,type NativeChainPair,api,ChromeLocalStorage} from '@smirk/core';
import {canonicalJson} from '@smirk/core/internal/wallet-authority';
import {currentHistoricalReverseMakerSupport,currentHistoricalReverseRequesterSupport} from '../../../core/dist/internal/native-ordinary-reverse-admission.js';
import {ORDINARY_LEADER_BUILD_SURFACE} from './native-ordinary-leader-source';
import {nativeBackupArtifactSource} from './native-settlement-backup-export';
import {REVERSE_PRODUCT_SELECTOR} from './native-swap-product-policy';
import {walletKeystore,storage} from './singletons';
import {backendScope} from './backend-generation';

export async function captureReverseHistoricalSource(wallet:UnlockedWallet,participant:'maker'|'requester',pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR){
 if(participant!=='maker'&&participant!=='requester')throw Error('Historical reverse participant refused.');
 const selected=()=>participant==='maker'?currentHistoricalReverseMakerSupport(ORDINARY_LEADER_BUILD_SURFACE,pair):currentHistoricalReverseRequesterSupport(ORDINARY_LEADER_BUILD_SURFACE,pair);
 const policy=selected();if(!policy)throw Error('Historical reverse source is unavailable.');
 const identity=canonicalJson(policy),backend=backendScope(api),generation=api.getBackendGeneration(),signal=walletKeystore.captureSessionSignal(wallet);
 if(policy.surface==='desktop'){
  if(participant==='maker')await walletKeystore.prepareOrdinaryReverseMakerDesktopContext(wallet);else await walletKeystore.prepareOrdinaryReverseRequesterDesktopContext(wallet);
 }
 const [{configuration},wasm]=await Promise.all([import('@smirk/internal/native-swap-product-config'),import('@smirk/wasm')]);
 const check=(initial:boolean)=>{
  if(initial)throw Error('Historical reverse ownership cannot authorize initial funding.');
  walletKeystore.assertUnlockedWallet(wallet);
  if(signal.aborted||walletKeystore.captureSessionSignal(wallet)!==signal||!backend.current()||api.getBackendGeneration()!==generation)throw Error('Historical reverse wallet or backend changed.');
  const current=selected();if(!current||canonicalJson(current)!==identity||!configuration.enabled||configuration.metadata.selector!==REVERSE_PRODUCT_SELECTOR)throw Error('Historical reverse source changed.');
  const proof=wasm.walletWasmArtifactDigest();if(proof.state!=='ready')throw Error('Historical reverse wallet artifact is unavailable.');
  const loaded=nativeBackupArtifactSource(configuration.metadata,proof.digest32);
  if((['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'] as const).some(key=>loaded[key]!==current.source[key]))throw Error('Historical reverse artifact differs.');
  if(current.surface==='desktop'){
   if(participant==='maker')WalletKeystore.assertOrdinaryReverseMakerDesktopContext(wallet,current,storage);else WalletKeystore.assertOrdinaryReverseRequesterDesktopContext(wallet,current,storage);
  }else{
   const runtime=typeof chrome==='undefined'?undefined:chrome.runtime;
   if(Object.getPrototypeOf(storage)!==ChromeLocalStorage.prototype||typeof location==='undefined'||!extensionPageOk(current.extensionId,runtime)||typeof runtime.getManifest!=='function'||runtime.getManifest().manifest_version!==3||typeof window==='undefined'||window.top!==window)throw Error('Historical reverse platform differs.');
  }
 };
 check(false);return Object.freeze({initial:null,check});
}
