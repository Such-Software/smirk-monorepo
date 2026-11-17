/// <reference path="../../../core/src/internal/native-ordinary-leader-platform.d.ts" />
import { LEGACY_NATIVE_CHAIN_PAIR, type NativeChainPair } from '@smirk/core';
/** Fixed build-selected source routing, without financial authority. */
import {ORDINARY_LEADER_BUILD_SURFACE,readOrdinaryLeaderPlatform} from '@smirk/internal/native-ordinary-leader-platform';
import {currentOrdinaryLeaderAdmission as readInitial,currentHistoricalLeaderSupport as readHistorical,type OrdinaryLeaderSupport} from '../../../core/dist/internal/native-ordinary-leader-admission.js';
/** Runtime routing only. Core independently checks wallet, storage and the native file platform. */
function selectedRuntime(policy:Readonly<OrdinaryLeaderSupport>|null):boolean{
  if(!policy)return false;
  if(policy.surface==='persistent-browser-mv3')return ORDINARY_LEADER_BUILD_SURFACE==='browser';
  const runtime=readOrdinaryLeaderPlatform();
  return ORDINARY_LEADER_BUILD_SURFACE==='desktop'&&runtime?.surface==='desktop'&&runtime.appIdentifier===policy.appIdentifier
    &&runtime.appVersion===policy.appVersion&&runtime.windowLabel===policy.windowLabel&&policy.bundleTypes.includes(runtime.bundleType);
}
export function currentOrdinaryLeaderAdmission(pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR){const policy=readInitial(ORDINARY_LEADER_BUILD_SURFACE,pair);return selectedRuntime(policy)?policy:null;}
export function currentHistoricalLeaderSupport(pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR){const policy=readHistorical(ORDINARY_LEADER_BUILD_SURFACE,pair);return selectedRuntime(policy)?policy:null;}
export {ORDINARY_LEADER_BUILD_SURFACE};
