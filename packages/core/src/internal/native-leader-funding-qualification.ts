/** Fixed synthetic source build only. This is never a shipping release row. */
export interface NativeLeaderFundingQualification {
  readonly schema: 1;
  readonly purpose: 'synthetic-native-leader-postsign' | 'synthetic-native-follower-funding' | 'synthetic-native-settlement-wallet' | 'synthetic-native-maker-io';
  readonly origin: string;
  readonly clientSourceCommit40: string;
  readonly nativeBuildSourceCommit40?: string;
  readonly nativeSourceDigest32: string;
  readonly productWasmDigest32: string;
  readonly productGlueDigest32: string;
  readonly walletWasmDigest32: string;
  /** One actual original controller case, bound by the owning cold-bundle builder. */
  readonly historicalId32?: string;
  readonly historicalSession32?: string;
  readonly historicalGraphDigest32?: string;
}
// Only the owning fixed qualification builder may resolve this module differently.
export const nativeLeaderFundingQualification: Readonly<NativeLeaderFundingQualification> | null = null;
function readNativeLeaderFundingQualification(): Readonly<NativeLeaderFundingQualification> {
  const value = nativeLeaderFundingQualification;
  if(value&&Reflect.ownKeys(value).some(key=>{const field=Object.getOwnPropertyDescriptor(value,key);return !field||!('value'in field);}))
    throw new Error('Synthetic qualification accessors refused.');
  if (!value || value.schema !== 1 || !['synthetic-native-leader-postsign', 'synthetic-native-follower-funding', 'synthetic-native-settlement-wallet', 'synthetic-native-maker-io'].includes(value.purpose)) throw new Error('Synthetic leader qualification source is closed.');
  const url = new URL(value.origin);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.origin !== value.origin
    || typeof location === 'undefined'
    || (value.purpose === 'synthetic-native-leader-postsign'
      ? location.protocol !== 'chrome-extension:'
      : location.protocol !== 'http:' || location.origin !== value.origin)) throw new Error('Synthetic leader qualification surface refused.');
  for (const digest of [value.nativeSourceDigest32,value.productWasmDigest32,value.productGlueDigest32,value.walletWasmDigest32])
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('Synthetic leader qualification tuple refused.');
  if (value.nativeBuildSourceCommit40!==undefined&&!/^[0-9a-f]{40}$/.test(value.nativeBuildSourceCommit40))throw new Error('Synthetic native build source refused.');
  if (!/^[0-9a-f]{40}$/.test(value.clientSourceCommit40)) throw new Error('Synthetic leader qualification source refused.');
  return value;
}

/** Existing creator APIs cannot read a cold-only generation. */
export function currentNativeLeaderFundingQualification(): Readonly<NativeLeaderFundingQualification> {
  const value=readNativeLeaderFundingQualification();
  if(['historicalId32','historicalSession32','historicalGraphDigest32'].some(key=>Object.hasOwn(value,key)))
    throw new Error('Historical-only qualification cannot create an original wallet or journal.');
  return value;
}
const syntheticClientSourceIdentity=(import.meta as ImportMeta&{readonly __SMIRK_FIRST_NATIVE_LEADER_CLIENT_SOURCE_COMMIT40__?:unknown}).__SMIRK_FIRST_NATIVE_LEADER_CLIENT_SOURCE_COMMIT40__;
export type SyntheticHistoricalSettlementQualification = Readonly<NativeLeaderFundingQualification & {
  nativeBuildSourceCommit40:string; historicalId32: string; historicalSession32: string; historicalGraphDigest32: string;
}>;
/** Separate synthetic custody, never persistent extension or initial-funding admission. */
export function currentSyntheticHistoricalSettlementQualification(): SyntheticHistoricalSettlementQualification {
  const value = readNativeLeaderFundingQualification();
  if (value.clientSourceCommit40!==syntheticClientSourceIdentity||typeof value.nativeBuildSourceCommit40!=='string'
    ||!/^[0-9a-f]{40}$/.test(value.nativeBuildSourceCommit40)||!/[1-9a-f]/.test(value.nativeBuildSourceCommit40)
    ||Object.keys(value).sort().join()!==['schema','purpose','origin','clientSourceCommit40','nativeBuildSourceCommit40','nativeSourceDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','historicalId32','historicalSession32','historicalGraphDigest32'].sort().join()
    ||value.purpose !== 'synthetic-native-settlement-wallet' || !Object.isFrozen(value)
    || typeof window === 'undefined' || window.top !== window
    || [value.historicalId32,value.historicalSession32,value.historicalGraphDigest32]
      .some(field => typeof field !== 'string' || !/^[0-9a-f]{64}$/.test(field) || !/[1-9a-f]/.test(field)))
    throw new Error('Synthetic historical settlement qualification is closed.');
  return value as SyntheticHistoricalSettlementQualification;
}
/** Inputs must come from the actual loaded product and authenticated stored case. */
export function assertSyntheticHistoricalSettlementBinding(id: string, source: unknown,
  stored?: Readonly<{session32: string; graphDigest32: string}>): SyntheticHistoricalSettlementQualification {
  const value = currentSyntheticHistoricalSettlementQualification();
  if (id !== value.historicalId32 || !source || typeof source !== 'object')
    throw new Error('Synthetic historical settlement case refused.');
  const fields = Object.getOwnPropertyDescriptors(source);
  const expected = {sourceCommit40:value.nativeBuildSourceCommit40,nativeInputsDigest32:value.nativeSourceDigest32,
    productWasmDigest32:value.productWasmDigest32,productGlueDigest32:value.productGlueDigest32,walletWasmDigest32:value.walletWasmDigest32};
  for (const [key,wanted] of Object.entries(expected)) {
    const field = fields[key];
    if (!field || !('value' in field) || field.value !== wanted)
      throw new Error('Synthetic historical settlement artifact refused.');
  }
  if(stored){
    const fields=Object.getOwnPropertyDescriptors(stored);
    for(const[key,wanted]of Object.entries({session32:value.historicalSession32,graphDigest32:value.historicalGraphDigest32})){
      const field=fields[key];if(!field||!('value'in field)||field.value!==wanted)throw new Error('Synthetic historical settlement stored identity refused.');
    }
  }
  return value;
}
