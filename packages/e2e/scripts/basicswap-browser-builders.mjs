import { build } from 'esbuild';
import { join } from 'node:path';
import { tsImport } from 'tsx/esm/api';

let closedResolver;
/** Load the existing closed app resolver for these fundless builders. */
async function closedModule(root) {
  closedResolver ??= tsImport(new URL('../fixtures/closed-private-native-module.ts', import.meta.url).href, import.meta.url);
  return (await closedResolver).closedPrivateNativeModule(root);
}

/** Keep admitted fixture bindings first and all remaining app imports closed. */
export async function nativeWalletBundle(root, options) {
  let alias = options.alias;
  if (alias?.['@smirk/core'] === join(root, 'packages/core/src/index.ts')) {
    const checkpoint = join(root, 'packages/core/src/payments/send-broadcast-checkpoint.ts');
    const name = '@smirk/core/internal/send-broadcast-checkpoint';
    if (Object.hasOwn(alias, name) && alias[name] !== checkpoint)
      throw new Error('Source wallet fixture checkpoint must share its Core authority.');
    alias = { ...alias, [name]: checkpoint };
  }
  return build({ ...options, alias, plugins: [...(options.plugins ?? []), await closedModule(root)] });
}

export async function wasmCodecBundle(root) {
  return nativeWalletBundle(root, {
    entryPoints: [join(root, 'packages/e2e/fixtures/basicswap-wasm.ts')],
    bundle: true, write: false, format: 'iife', globalName: 'wasmFixture', platform: 'browser', metafile: true,
  });
}

export async function protocolStorageBundles(root) {
  const bundles = new Map(), plugin = await closedModule(root);
  for (const [url, file, format, globalName] of [
    ['/fixture.js', 'basicswap-protocol-storage.ts', 'iife', 'protocolStorageFixture'],
    ['/worker.js', 'basicswap-protocol-storage-worker.ts', 'esm', undefined],
  ]) {
    bundles.set(url, await build({ entryPoints: [join(root, 'packages/e2e/fixtures', file)],
      bundle: true, write: false, format, globalName, platform: 'browser', metafile: true, plugins: [plugin] }));
  }
  return bundles;
}

export async function runtimeBundles(root) {
  const plugin = await closedModule(root);
  const [fixture, worker] = await Promise.all([
    build({ entryPoints: [join(root, 'packages/e2e/fixtures/basicswap-runtime.ts')], bundle: true, write: false,
      format: 'iife', globalName: 'runtimeFixture', platform: 'browser', metafile: true, plugins: [plugin] }),
    build({ entryPoints: [join(root, 'packages/core/src/swaps/basicswap/worker-entry.ts')], bundle: true, write: false,
      format: 'esm', platform: 'browser', metafile: true, plugins: [plugin] }),
  ]);
  return { fixture, worker };
}

export async function protocolVaultBuildOptions(root, pkg, admitted) {
  const host = join(root, 'packages/core/src/swaps/basicswap/protocol-bridge-host.ts');
  const driver = join(root, 'packages/e2e/fixtures/basicswap-protocol-vault-bridge.ts');
  // The admitted Rust imports and the fixture keep the same sealed host registry.
  const source = `import * as wasm from 'smirk-fixture-wasm-module';
    import { createProtocolBridgeHost } from ${JSON.stringify(host)};
    import { bind } from ${JSON.stringify(driver)};
    globalThis.protocolVaultBridgeReady = (async () => {
      const response = await fetch('/swap_core_bg.wasm', {cache:'no-store'});
      if (!response.ok) throw new Error('Bridge WASM route unavailable.');
      await wasm.default({module_or_path:await response.arrayBuffer()});
      globalThis.protocolVaultBridge = bind(wasm, createProtocolBridgeHost);
      return true;
    })();`;
  return { stdin: { contents: source, loader: 'ts', resolveDir: root }, bundle: true,
    write: false, format: 'esm', platform: 'browser', metafile: true,
    alias: { '@smirk/internal/protocol-bridge-host': host },
    plugins: [{ name: 'admitted-wasm-bindings', setup(builder) {
      builder.onResolve({ filter: /^@smirk\/internal\/protocol-bridge-host$/ }, () => ({ path: host }));
      builder.onResolve({ filter: /^smirk-fixture-wasm-module$/ }, () => ({ path: 'bindings', namespace: 'admitted' }));
      builder.onLoad({ filter: /^bindings$/, namespace: 'admitted' }, () => ({ contents: admitted.js, loader: 'js', resolveDir: pkg }));
    } }, await closedModule(root)] };
}
