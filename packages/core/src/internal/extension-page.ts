import { nativeBuildAdmission } from './native-build-admission';
/**
 * True when the running page is this wallet's own extension page. Chrome pins the exact extension id.
 * Firefox gives each install a random host UUID that never equals the add-on id, so there the check is
 * that the page really is a moz-extension page of an installed add-on (runtime.id present).
 */
export function extensionPageOk<T extends { id?: unknown } | undefined>(policyExtensionId: string, runtime: T): runtime is NonNullable<T> {
  if (typeof location === 'undefined' || !runtime) return false;
  const runtimeId = runtime.id;
  if (location.protocol === 'chrome-extension:') {
    // A build-derived admission describes the build itself, not a store listing, and an unpacked or re-signed
    // extension has a different id than the store key. For those the page must still be its own extension page.
    // Hand-pinned rows keep the exact id pin.
    if (typeof runtimeId !== 'string' || location.hostname !== runtimeId) return false;
    return runtimeId === policyExtensionId || nativeBuildAdmission() !== null;
  }
  if (location.protocol === 'moz-extension:') return typeof runtimeId === 'string' && runtimeId.length > 0 && location.hostname.length > 0;
  return false;
}
