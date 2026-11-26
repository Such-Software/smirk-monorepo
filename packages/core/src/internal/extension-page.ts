/**
 * True when the running page is this wallet's own extension page. Chrome pins the exact extension id.
 * Firefox gives each install a random host UUID that never equals the add-on id, so there the check is
 * that the page really is a moz-extension page of an installed add-on (runtime.id present).
 */
export function extensionPageOk<T extends { id?: unknown } | undefined>(policyExtensionId: string, runtime: T): runtime is NonNullable<T> {
  if (typeof location === 'undefined' || !runtime) return false;
  const runtimeId = runtime.id;
  if (location.protocol === 'chrome-extension:') return location.hostname === policyExtensionId && runtimeId === policyExtensionId;
  if (location.protocol === 'moz-extension:') return typeof runtimeId === 'string' && runtimeId.length > 0 && location.hostname.length > 0;
  return false;
}
