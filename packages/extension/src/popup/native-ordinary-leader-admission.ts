/** Ordinary UI projections. The immutable admission policy is owned by Core. */
import type {NativeSwapSettlementMetadata,NativeSwapSettlementActionName} from '@smirk/ui';
export {currentOrdinaryLeaderAdmission,currentHistoricalLeaderSupport,parseOrdinaryLeaderSupport,assertOrdinaryLeaderTerms,ordinaryLeaderArtifactMatches,OrdinaryLeaderAdmissionRefusal} from '../../../core/dist/internal/native-ordinary-leader-admission.js';
export type {OrdinaryLeaderAdmission,OrdinaryLeaderSupport} from '../../../core/dist/internal/native-ordinary-leader-admission.js';
export type OrdinaryFundingPhase='ReservedUnsigned'|'ExactBroadcastIntent'|'Unknown'|'Submitted';
/** Conservative display only. Native execution independently checks chain evidence and phase. */
export function ordinaryLeaderActionProjection(metadata:NativeSwapSettlementMetadata,phase:OrdinaryFundingPhase,original:boolean,backupVerified:boolean):readonly NativeSwapSettlementActionName[]{
  const actions:NativeSwapSettlementActionName[]=[];
  if(phase==='ReservedUnsigned'){
    if(original){actions.push('register-wow-watch');if(backupVerified&&metadata.watchAcknowledged)actions.push('fund-lock');}
    return Object.freeze(actions);
  }
  if(phase==='ExactBroadcastIntent'||phase==='Unknown')actions.push('retry-funding-intent');
  // These are evidence-gathering or fixed-effect attempts, never assertions of chain readiness.
  actions.push('register-wow-watch','observe-wow');
  const pending=(kind:string)=>metadata.effects.some(effect=>effect.kind===kind&&['prepared','intent','unknown'].includes(effect.state));
  if(pending('msg4'))actions.push('publish-msg4');
  if(pending('refund'))actions.push('publish-recovery:refund');
  if(pending('refund-spend'))actions.push('publish-recovery:refund-spend');
  if(metadata.fundingObserved&&pending('msg5'))actions.push('release-msg5');
  const msg5=metadata.effects.find(effect=>effect.kind==='msg5');
  if(msg5&&msg5.attempts>0&&['submitted','confirmed','unknown'].includes(msg5.state)&&!metadata.effects.some(effect=>effect.kind==='wow-sweep'))actions.push('prepare-wow-sweep');
  if(pending('wow-sweep'))actions.push('publish-recovery:wow-sweep');
  return Object.freeze(actions);
}
