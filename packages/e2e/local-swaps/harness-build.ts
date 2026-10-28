import { resolve } from 'node:path';
import type { BuildOptions } from 'esbuild';
import { closedPrivateNativeModule } from '../fixtures/closed-private-native-module';

/** The inert desktop IPC fixture uses the app loader with native admission closed. */
export function localSwapHarnessBuildOptions(root: string): BuildOptions & { write: false; metafile: true } {
  return { absWorkingDir: root, entryPoints: [resolve(root, 'packages/e2e/local-swaps/harness.tsx')],
    write: false, metafile: true, bundle: true, format: 'iife', platform: 'browser', target: 'es2022',
    jsx: 'automatic', jsxImportSource: 'preact', logLevel: 'silent', plugins: [closedPrivateNativeModule(root)] };
}
