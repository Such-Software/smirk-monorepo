import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

const popupSha256 = '65902b77bfc7bfffbcf93772e43de4b0196d1a2c3a15a7e9c29f390abd02da62';
const popupAnchor = '<StateProvider store={store} router={router}>';

export const privateBobBtcMode = 'private-bob-btc-readonly';
export function assertPrivateBobBtcBuild(command: string, mode: string, env: NodeJS.ProcessEnv): void {
  if (command !== 'build' || mode !== privateBobBtcMode ||
      ['SMIRK_PUBLIC_RELEASE', 'SMIRK_PRIVATE_CHROME_CANDIDATE', 'SMIRK_PRIVATE_DESKTOP_CANDIDATE'].some(key => env[key] !== undefined))
    throw new Error('Private Bob BTC build mode required.');
}

export function bindPrivateBobPopup(code: string, frame: string, coordinator: string): string {
  if (createHash('sha256').update(code).digest('hex') !== popupSha256 ||
      code.indexOf(popupAnchor) < 0 || code.indexOf(popupAnchor) !== code.lastIndexOf(popupAnchor))
    throw new Error('Private Bob BTC popup source differs.');
  return `import { PrivateBobBtcRead } from ${JSON.stringify(frame)};
import { assessAdmittedBobBtcPrimary, bobBtcReadonlySelected } from ${JSON.stringify(coordinator)};
` + code.replace(popupAnchor, `${popupAnchor}
      {bobBtcReadonlySelected() && session?.bootstrap?.userId && !session.error ? (
        <PrivateBobBtcRead run={(packet, signal) => {
          const wallet = nativeCurrentWallet();
          const owner = nativeOwnerNow();
          const selected = backendScope(api);
          return assessAdmittedBobBtcPrimary(walletKeystore, packet, signal, () => {
            if (!nativeAppAlive.current || document.visibilityState !== 'visible' || !document.hasFocus() ||
                nativeCurrentWallet() !== wallet || !sameNativeContextOwner(owner, nativeOwnerNow()) || !selected.current())
              throw new Error('Private Bob BTC owner changed.');
          });
        }} />
      ) : null}`);
}

const coreImports = new Map([
  ['api', 'api/index.js'],
  ['chain/registry', 'chain/registry.js'],
  ['chain/smirk-backend', 'chain/smirk-backend.js'],
  ['internal/native-private-browser-candidate', 'internal/native-private-browser-candidate.js'],
  ['keystore', 'keystore.js'],
  ['payments/utxo-spend-ledger', 'payments/utxo-spend-ledger.js'],
]);

/** Active only in the private config. Neither popup source nor Core exports change. */
export function privateBobBtcPlugin(root: string): Plugin {
  const popup = resolve(root, 'packages/extension/src/popup/index.tsx');
  const scripts = resolve(root, 'packages/e2e/scripts');
  const frame = resolve(scripts, 'native-p8-bob-btc-private-frame.ts');
  const coordinator = resolve(scripts, 'native-p8-bob-btc-readonly.ts');
  const dist = resolve(root, 'packages/core/dist');
  const corePrefix = '../../core/src/';
  return {
    name: 'private-bob-btc-readonly-popup',
    enforce: 'pre',
    config(_config, { command, mode }) { assertPrivateBobBtcBuild(command, mode, process.env); },
    transform(code, id) { return id === popup ? { code: bindPrivateBobPopup(code, frame, coordinator), map: null } : null; },
    async resolveId(id, importer) {
      if (importer !== coordinator || !id.startsWith(corePrefix)) return null;
      const path = coreImports.get(id.slice(corePrefix.length));
      const core = await this.resolve('@smirk/core', popup, { skipSelf: true });
      if (!path || !core || realpathSync(core.id) !== resolve(dist, 'index.js'))
        throw new Error('Private Bob BTC build must share the popup Core instance.');
      return resolve(dist, path);
    },
  };
}
