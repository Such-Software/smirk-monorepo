/** Fixed build-selected native adapter. Extension builds refuse without IPC. */
declare module '@smirk/internal/native-first-leader-platform' {
  export const FIRST_ORIGINAL_LEADER_SURFACE: 'browser'|'desktop';
  export function assertNativeFirstLeaderStorage(storage: import('../state/platform').PlatformStorage): void;
  export function beginNativeFirstLeaderEnrollment(binding: Readonly<{walletFingerprint:string;encryptedHeaderDigest:string}>,signal:AbortSignal):Promise<object>;
  export function checkNativeFirstLeaderEnrollment(reference:object):Promise<void>;
  export function closeNativeFirstLeaderEnrollment(reference:object):Promise<void>;
}
