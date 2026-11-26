import { resolve } from 'node:path';
import type { BuildOptions } from 'esbuild';
import { closedPrivateNativeModule } from './closed-private-native-module';

type BrowserFixtureBuildOptions = BuildOptions & { write: false; metafile: true };

export function grinSessionBuildOptions(root: string): BrowserFixtureBuildOptions {
  return { absWorkingDir: root, entryPoints: [resolve(root, 'packages/e2e/fixtures/grin-session.ts')],
    write: false, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', metafile: true,
    alias: {
      '@smirk/core/internal/wallet-authority': resolve(root, 'packages/core/src/internal/wallet-authority.ts'),
      '@smirk/core/internal/send-broadcast-checkpoint': resolve(root, 'packages/core/src/payments/send-broadcast-checkpoint.ts'),
      ...Object.fromEntries(['core', 'assets', 'wasm', 'ui', 'dapp-browser']
        .map(name => [`@smirk/${name}`, resolve(root, `packages/${name}/src/index.ts`)])),
    }, plugins: [closedPrivateNativeModule(root)] };
}

export function grinCeremonyBuildOptions(root: string): BrowserFixtureBuildOptions {
  return { absWorkingDir: root, entryPoints: [resolve(root, 'packages/e2e/fixtures/grin-ceremony.ts')],
    write: false, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', metafile: true,
    plugins: [closedPrivateNativeModule(root)] };
}

export function grinDraftBuildOptions(root: string): BrowserFixtureBuildOptions {
  return { absWorkingDir: root, entryPoints: [resolve(root, 'packages/e2e/fixtures/grin-draft.tsx')],
    write: false, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', metafile: true,
    jsx: 'automatic', jsxImportSource: 'preact',
    alias: Object.fromEntries(['core', 'assets', 'wasm', 'ui', 'dapp-browser'].map(name => [`@smirk/${name}`, resolve(root, `packages/${name}/src/index.ts`)])),
    plugins: [closedPrivateNativeModule(root)] };
}
