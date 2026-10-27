/** Fixed recovery-profile admission. Metadata is not a spending grant. */
import { tsImport } from 'tsx/esm/api';
const policyUrl = new URL('../../packages/extension/src/popup/native-swap-product-policy.ts', import.meta.url).href;
const pluginUrl = new URL('../../packages/extension/native-swap-product-plugin.ts', import.meta.url).href;
export async function assertRecoveryProductSurface(selector, entries) {
  const policy = await tsImport(policyUrl, import.meta.url);
  if (!policy.nativeProductModuleNames(selector).includes('PlatformFollowerRecovery'))
    throw new Error('Native recovery profile is required.');
  policy.assertNativeProductExports(entries, selector);
}
export async function readRecoveryNativeProduct(path, sha256) {
  const plugin = await tsImport(pluginUrl, import.meta.url);
  const admitted = plugin.readNativeProductAdmission(path, sha256);
  await assertRecoveryProductSurface(admitted.metadata.selector, WebAssembly.Module.exports(new WebAssembly.Module(new Uint8Array(admitted.wasm).buffer)));
  return admitted;
}
