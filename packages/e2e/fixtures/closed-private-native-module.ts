import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE, DISABLED_READY_BACKUP_CONTINUITY_MODULE } from '../../extension/native-swap-product-disabled-config';

/** Bind Core's private imports to the app's real loader with native admission closed. */
export function closedPrivateNativeModule(root: string): Plugin {
  return { name: 'closed-private-native-module', setup(builder) {
    builder.onResolve({ filter: /^@smirk\/internal\// }, args => {
      if (args.path === '@smirk/internal/protocol-owner-wasm')
        return { path: resolve(root, 'packages/extension/src/popup/native-swap-product-loader.ts') };
      if (args.path === '@smirk/internal/native-first-leader-platform')
        return { path: resolve(root, 'packages/extension/src/popup/native-first-leader-platform.ts') };
      if (args.path === '@smirk/internal/native-ordinary-leader-platform')
        return { path: resolve(root, 'packages/extension/src/popup/native-ordinary-leader-platform.ts') };
      if (args.path === '@smirk/internal/ready-backup-file-platform')
        return { path: resolve(root, 'packages/extension/src/popup/native-ready-backup-file-platform.ts') };
      if (args.path === '@smirk/internal/native-swap-product-config')
        return { path: 'native-product-disabled', namespace: 'closed-private-native-module' };
      if (args.path === '@smirk/internal/ready-backup-continuity-qualification')
        return { path: 'ready-backup-continuity-disabled', namespace: 'closed-private-native-module' };
      throw new Error(`Unadmitted private browser fixture import: ${args.path}`);
    });
    builder.onLoad({ filter: /.*/, namespace: 'closed-private-native-module' }, args => {
      if (args.path !== 'native-product-disabled' && args.path !== 'ready-backup-continuity-disabled')
        throw new Error('Unknown closed private browser fixture module.');
      return { contents: args.path === 'native-product-disabled' ? DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE
        : DISABLED_READY_BACKUP_CONTINUITY_MODULE, loader: 'js' };
    });
  } };
}
