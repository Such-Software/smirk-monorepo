/** Fixed synthetic source build only. This is never a shipping release row. */
export interface NativeLeaderFundingQualification {
  readonly schema: 1;
  readonly purpose: 'synthetic-native-leader-postsign' | 'synthetic-native-follower-funding' | 'synthetic-native-settlement-wallet' | 'synthetic-native-maker-io';
  readonly origin: string;
  readonly clientSourceCommit40: string;
  readonly nativeSourceDigest32: string;
  readonly productWasmDigest32: string;
  readonly productGlueDigest32: string;
  readonly walletWasmDigest32: string;
}
// Only the owning fixed qualification builder may resolve this module differently.
export const nativeLeaderFundingQualification: Readonly<NativeLeaderFundingQualification> | null = null;
export function currentNativeLeaderFundingQualification(): Readonly<NativeLeaderFundingQualification> {
  const value = nativeLeaderFundingQualification;
  if (!value || value.schema !== 1 || !['synthetic-native-leader-postsign', 'synthetic-native-follower-funding', 'synthetic-native-settlement-wallet', 'synthetic-native-maker-io'].includes(value.purpose)) throw new Error('Synthetic leader qualification source is closed.');
  const url = new URL(value.origin);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.origin !== value.origin
    || typeof location === 'undefined'
    || (value.purpose === 'synthetic-native-leader-postsign'
      ? location.protocol !== 'chrome-extension:'
      : location.protocol !== 'http:' || location.origin !== value.origin)) throw new Error('Synthetic leader qualification surface refused.');
  for (const digest of [value.nativeSourceDigest32,value.productWasmDigest32,value.productGlueDigest32,value.walletWasmDigest32])
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('Synthetic leader qualification tuple refused.');
  if (!/^[0-9a-f]{40}$/.test(value.clientSourceCommit40)) throw new Error('Synthetic leader qualification source refused.');
  return value;
}
