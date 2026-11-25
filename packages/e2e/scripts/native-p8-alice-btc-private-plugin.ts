import { createHash } from 'node:crypto';
import { realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

const popupSha256 = '9e6e28de411884ae6976611def5608df185fa98347f03c33e8dc24949ebf09aa';

export const privateAliceBtcMode = 'private-alice-btc-first-use';
export function assertPrivateAliceBtcBuild(command: string, mode: string, env: NodeJS.ProcessEnv): void {
  if (command !== 'build' || mode !== privateAliceBtcMode ||
      ['SMIRK_PUBLIC_RELEASE', 'SMIRK_PRIVATE_CHROME_CANDIDATE', 'SMIRK_PRIVATE_DESKTOP_CANDIDATE'].some(key => env[key] !== undefined))
    throw new Error('Private Alice BTC build mode required.');
}

export function bindPrivateAliceBtcPopup(code: string, frame: string): string {
  if (createHash('sha256').update(code).digest('hex') !== popupSha256)
    throw new Error('Private Alice BTC popup source differs.');
  // The ordinary popup mounts onboarding, cache restoration and polling. This product has its own entry.
  return `import { mountPrivateAliceBtcRead } from ${JSON.stringify(frame)};\nmountPrivateAliceBtcRead();\n`;
}

const coreImports = new Map([
  ['api', 'api/index.js'],
  ['nostr/identity', 'nostr/identity.js'],
  ['nostr/session-roots', 'nostr/session-roots.js'],
  ['state/platform', 'state/platform.js'],
  ['keystore', 'keystore.js'],
  ['payments/utxo-spend-ledger', 'payments/utxo-spend-ledger.js'],
  ['payments/utxo-size', 'payments/utxo-size.js'],
  ['swaps/basicswap/settlement-runtime', 'swaps/basicswap/settlement-runtime.js'],
]);

/** Active only in the private config. Neither popup source nor Core exports change. */
export function privateAliceBtcPlugin(root: string): Plugin {
  const popup = resolve(root, 'packages/extension/src/popup/index.tsx');
  const scripts = resolve(root, 'packages/e2e/scripts');
  const frame = resolve(scripts, 'native-p8-alice-btc-private-frame.ts');
  const coordinator = resolve(scripts, 'native-p8-alice-btc-first-use.ts');
  const dist = resolve(root, 'packages/core/dist');
  const corePrefix = '../../core/src/';
  return {
    name: 'private-alice-btc-first-use-popup',
    enforce: 'pre',
    config(_config, { command, mode }) { assertPrivateAliceBtcBuild(command, mode, process.env); },
    transform(code, id) { return id === popup ? { code: bindPrivateAliceBtcPopup(code, frame), map: null } : null; },
    writeBundle: {
      order: 'post',
      sequential: true,
      handler(options) {
        const output = resolve(root, 'packages/extension/dist');
        if (!options.dir || resolve(options.dir) !== output)
          throw new Error('Private Alice BTC output directory differs.');
        writeFileSync(resolve(output, 'alice-primary-rules.json'), JSON.stringify(loginOnlyRules));
        writeFileSync(resolve(output, 'manifest.json'), JSON.stringify(diagnosticManifest)+'\n');
        writeFileSync(resolve(output, 'background.js'), 'chrome.runtime.onInstalled.addListener(() => {});\n');
      },
    },
    async resolveId(id, importer) {
      if (importer !== coordinator || !id.startsWith(corePrefix)) return null;
      const path = coreImports.get(id.slice(corePrefix.length));
      const core = await this.resolve('@smirk/core', popup, { skipSelf: true });
      if (!path || !core || realpathSync(core.id) !== resolve(dist, 'index.js'))
        throw new Error('Private Alice BTC build must share the popup Core instance.');
      return resolve(dist, path);
    },
  };
}

// The cold popup can authenticate an existing account and observe only the two wallet read routes.
const allowedRequests = [
  {method:'post', path:'auth/nostr'},
  {method:'get', path:'wallet/heights'},
  {method:'post', path:'wallet/utxo/utxos'},
];
const apiBase = 'https://api.smirk.cash/api/v1/';
export const diagnosticManifest = {
  manifest_version:3, name:'Smirk Wallet', version:'0.3.2', permissions:['storage','declarativeNetRequest'],
  host_permissions:['https://api.smirk.cash/*'], action:{default_popup:'popup.html'},
  background:{service_worker:'background.js',type:'module'},
  declarative_net_request:{rule_resources:[{id:'alice_primary',enabled:true,path:'alice-primary-rules.json'}]},
  content_security_policy:{extension_pages:"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "+
    "img-src 'self'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; connect-src "+
    allowedRequests.map(route => apiBase+route.path).join(' ')},
};
const web = '^(https?|wss?|ftp)://';
export const loginOnlyRules = [
  {id:1,priority:1,action:{type:'block'},condition:{regexFilter:web}},
  {id:2,priority:1,action:{type:'block'},condition:{regexFilter:web,resourceTypes:['main_frame']}},
  ...allowedRequests.map((route,index) => ({
    id:3+index,priority:2,action:{type:'allow'},
    condition:{regexFilter:'^https://api[.]smirk[.]cash/api/v1/'+route.path+'$',isUrlFilterCaseSensitive:true,
      initiatorDomains:['bleihakflfjkkellikdlfjkgbcbmcmil'],resourceTypes:['xmlhttprequest'],requestMethods:[route.method]},
  })),
];
