/** Public native projection only. A timing display or reminder never grants a spend. */
export interface NativeSwapDeadlineObservation {
 readonly schema: 1; readonly source32: string; readonly anchorHeight: string; readonly anchorHash32: string;
 readonly chainMedianTime: string; readonly observedAt: string | null;
 readonly refundMaturesAtMtp: string | null; readonly releaseBeforeMtp: string | null;
 readonly peerRecoveryMaturesAtMtp: string | null; readonly refundSpendMaturesAtHeight: string | null;
 readonly trust: 'selected-backend-node'; readonly financialAuthority: false;
}
const fields=['schema','source32','anchorHeight','anchorHash32','chainMedianTime','observedAt','refundMaturesAtMtp','releaseBeforeMtp','peerRecoveryMaturesAtMtp','refundSpendMaturesAtHeight','trust','financialAuthority'];
const decimal=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(v)&&BigInt(v)<=0xffff_ffff_ffff_ffffn;
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)&&/[1-9a-f]/.test(v);
export function nativeSwapDeadlineObservation(input:unknown):Readonly<NativeSwapDeadlineObservation>|null {
 if(input===undefined||input===null)return null;
 if(!input||typeof input!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(input)))throw Error('Swap deadline metadata is invalid.');
 const descriptors=Object.getOwnPropertyDescriptors(input),v=input as Record<string,unknown>;
 if(Reflect.ownKeys(descriptors).length!==fields.length||fields.some(key=>!descriptors[key]||!('value'in descriptors[key]!))
  ||v.schema!==1||v.trust!=='selected-backend-node'||v.financialAuthority!==false||!hash(v.source32)||!hash(v.anchorHash32)
  ||!decimal(v.anchorHeight)||!decimal(v.chainMedianTime)
  ||['observedAt','refundMaturesAtMtp','releaseBeforeMtp','peerRecoveryMaturesAtMtp','refundSpendMaturesAtHeight'].some(key=>v[key]!==null&&!decimal(v[key])))throw Error('Swap deadline metadata is invalid.');
 if(v.releaseBeforeMtp!==null&&(v.refundMaturesAtMtp===null||BigInt(v.releaseBeforeMtp as string)+3600n!==BigInt(v.refundMaturesAtMtp as string)))throw Error('Swap deadline relationship is invalid.');
 if(v.peerRecoveryMaturesAtMtp!==null&&v.refundSpendMaturesAtHeight!==null)throw Error('Swap recovery units are invalid.');
 return Object.freeze(Object.fromEntries(fields.map(key=>[key,v[key]])) as unknown as NativeSwapDeadlineObservation);
}
export type SwapReminderState='fresh'|'stale'|'unknown'|'suspended'|'offline'|'reorg'|'expired'|'clock-changed'|'notifications-unavailable';
export interface SwapReminderClock {readonly wall:number;readonly monotonic:number}
export const SWAP_REMINDER_MAX_AGE_MS=120_000;
export function swapReminderState(observation:NativeSwapDeadlineObservation|null,clock:SwapReminderClock,options:Readonly<{
 until:number;previous?:SwapReminderClock;offline?:boolean;suspended?:boolean;reorg?:boolean;notifications?:boolean;clockChanged?:boolean;
}>):SwapReminderState {
 if(!Number.isSafeInteger(clock.wall)||clock.wall<0||!Number.isFinite(clock.monotonic)||clock.monotonic<0)return 'clock-changed';
 if(options.previous){const wall=clock.wall-options.previous.wall,mono=clock.monotonic-options.previous.monotonic;
  if(wall<0||mono<0||Math.abs(wall-mono)>30_000)return 'clock-changed';}
 if(!Number.isSafeInteger(options.until)||clock.wall>=options.until)return 'expired';
 if(options.notifications===false)return 'notifications-unavailable';
 if(options.clockChanged)return 'clock-changed';
 if(options.offline)return 'offline';if(options.suspended)return 'suspended';if(options.reorg)return 'reorg';
 if(!observation||observation.observedAt===null)return 'unknown';
 const observed=BigInt(observation.observedAt)*1000n;
 if(observed>BigInt(clock.wall))return 'clock-changed';
 // This is a conservative reminder warning, never a BIP68 or financial gate.
 const median=BigInt(observation.chainMedianTime)*1000n;
 if(median>BigInt(clock.wall)+7_200_000n)return 'unknown';
 if(BigInt(clock.wall)-median>10_800_000n)return 'stale';
 return BigInt(clock.wall)-observed>BigInt(SWAP_REMINDER_MAX_AGE_MS)?'stale':'fresh';
}
/** Compare only a repeated selected-source anchor. Increasing height is not a chainwork proof. */
export function changedSwapAnchor(previous:NativeSwapDeadlineObservation,next:NativeSwapDeadlineObservation):boolean {
 return previous.source32!==next.source32||BigInt(next.anchorHeight)<BigInt(previous.anchorHeight)
  ||next.anchorHeight===previous.anchorHeight&&next.anchorHash32!==previous.anchorHash32;
}

/** Real refund time for the UI. Chain median time is what BIP113 uses, so this is when the refund can first confirm. */
export interface NativeRefundTiming {
 /** Unix ms at which the refund timelock matures by chain median time, or null when no verified snapshot exists. */
 readonly refundMaturesAtMs: number | null;
 readonly state: 'unknown' | 'pending' | 'due';
 /** Conservative seconds left, using the median-time lag of the snapshot, never negative. */
 readonly secondsRemaining: number | null;
}
export function nativeRefundTiming(observation:NativeSwapDeadlineObservation|null,nowMs:number):Readonly<NativeRefundTiming> {
 if(!observation||observation.refundMaturesAtMtp===null||observation.observedAt===null||!Number.isSafeInteger(nowMs)||nowMs<0)
  return Object.freeze({refundMaturesAtMs:null,state:'unknown',secondsRemaining:null});
 const matures=Number(BigInt(observation.refundMaturesAtMtp)*1000n);
 // Median time trails wall time. Advance the observed median by the elapsed time since observation.
 const median=Number(BigInt(observation.chainMedianTime)*1000n)+Math.max(0,nowMs-Number(BigInt(observation.observedAt)*1000n));
 const left=Math.max(0,Math.ceil((matures-median)/1000));
 return Object.freeze({refundMaturesAtMs:matures,state:left===0?'due':'pending',secondsRemaining:left});
}
export type NativeAutoRecoveryAction='publish-refund'|'publish-refund-spend';
/**
 * The recovery step a driver may fire without a tap. A refund only returns the user's own funds and the native owner
 * independently refuses before maturity, so this is a scheduling decision, never an authorization.
 */
export function nextAutoRecoveryAction(enabled:readonly string[],observation:NativeSwapDeadlineObservation|null,nowMs:number,refundSubmitted=false):NativeAutoRecoveryAction|null {
 // Both recovery transactions are prepared before funding. A prepared child needs its parent to exist.
 const refundObserved=observation!=null&&(observation.peerRecoveryMaturesAtMtp!==null||observation.refundSpendMaturesAtHeight!==null);
 if(enabled.includes('publish-refund-spend')&&(refundSubmitted||refundObserved))return 'publish-refund-spend';
 if(enabled.includes('publish-refund')&&nativeRefundTiming(observation,nowMs).state==='due')return 'publish-refund';
 return null;
}
