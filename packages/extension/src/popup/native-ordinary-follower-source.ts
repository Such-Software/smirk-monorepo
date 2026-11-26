/// <reference path="../../../core/src/internal/native-ordinary-leader-platform.d.ts" />
import { extensionPageOk } from '../../../core/dist/internal/extension-page.js';
import { LEGACY_NATIVE_CHAIN_PAIR, type NativeChainPair } from '@smirk/core';
/** The build fixes the platform. Data and presentation cannot create a native requester. */
import {ORDINARY_LEADER_BUILD_SURFACE} from './native-ordinary-leader-source';
import {readOrdinaryLeaderPlatform} from '@smirk/internal/native-ordinary-leader-platform';
import {currentOrdinaryFollowerAdmission as initial,currentHistoricalFollowerSupport as historical,type OrdinaryFollowerSupport} from '../../../core/dist/internal/native-ordinary-follower-admission.js';
function available(policy:Readonly<OrdinaryFollowerSupport>|null):boolean{
 if(!policy||policy.surface!==ORDINARY_LEADER_BUILD_SURFACE)return false;
 if(policy.surface==='desktop'){
  const runtime=readOrdinaryLeaderPlatform();return runtime?.surface==='desktop'&&runtime.appIdentifier===policy.appIdentifier
   &&runtime.appVersion===policy.appVersion&&runtime.windowLabel===policy.windowLabel&&policy.bundleTypes.includes(runtime.bundleType);
 }
 const runtime=typeof chrome==='undefined'?undefined:chrome.runtime;
 return typeof location!=='undefined'&&extensionPageOk(policy.extensionId,runtime)&&typeof runtime.getManifest==='function'&&runtime.getManifest().manifest_version===3
  &&typeof window!=='undefined'&&window.top===window;
}
export function currentOrdinaryFollowerAdmission(pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR){const policy=initial(ORDINARY_LEADER_BUILD_SURFACE,pair);return available(policy)?policy:null;}
export function currentHistoricalFollowerSupport(pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR){const policy=historical(ORDINARY_LEADER_BUILD_SURFACE,pair);return available(policy)?policy:null;}
