/** Fixed build-selected runtime adapter. Metadata is not package or signature attestation. */
declare module '@smirk/internal/native-ordinary-leader-platform' {
  export const ORDINARY_LEADER_BUILD_SURFACE: 'browser'|'desktop';
  export interface DesktopRuntimeIdentity {
    readonly surface:'desktop'; readonly appIdentifier:string; readonly appVersion:string;
    readonly windowLabel:'main'; readonly bundleType:'app'|'appimage'|'deb'|'rpm'|'msi'|'nsis';
  }
  export function initializeOrdinaryLeaderPlatform():Promise<void>;
  export function readOrdinaryLeaderPlatform():Readonly<{surface:'browser'}>|DesktopRuntimeIdentity|undefined;
  export function captureOrdinaryLeaderStorage(storage:import('../state/platform').PlatformStorage,signal:AbortSignal):object;
  export function readOrdinaryLeaderStorage(reference:object,storage:import('../state/platform').PlatformStorage):DesktopRuntimeIdentity;
  export function closeOrdinaryLeaderStorage(reference:object):void;
}
