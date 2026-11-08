/** Lab labels wrap the product verifier; receipt verification has one Core owner. */
import {verifyNativeWowCredit,type NativeWowSweepIdentity as ProductSweepIdentity} from '../../core/src/swaps/basicswap/native-wow-recipient-credit';
export {nativeWowCreditFailure,inspectWowneroCreditBlock,verifyHistoricalNativeWowCredit} from '../../core/src/swaps/basicswap/native-wow-recipient-credit';
export type {HistoricalWowSweepIdentity} from '../../core/src/swaps/basicswap/native-wow-recipient-credit';
export interface NativeWowSweepIdentity extends ProductSweepIdentity {
 readonly case32:string;readonly clientSourceCommit40:string;
}
/** Lab labels are supplied only by the original maker binding. */
export function verifyFirstNativeWowCredit(identity:NativeWowSweepIdentity,...args:Parameters<typeof verifyNativeWowCredit> extends [unknown,...infer R]?R:never){
 return Object.freeze({...verifyNativeWowCredit(identity,...args),kind:'first-native-wow-recipient-credit' as const,case32:identity.case32,clientSourceCommit40:identity.clientSourceCommit40});
}
