import { bundledThemeFonts } from './theme-layout-assertions';
import { build, type Plugin } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const messagesPageFile = join(here, '../test-results/messages-harness/index.html');

/** Keep the screen, presentation components and messaging logic real; replace custody and transport. */
export async function buildMessagesHarness() {
  const stub = join(here, 'messages-harness-stubs.ts');
  const source = (path: string) => JSON.stringify(join(here, path));
  const aliases: Plugin = { name: 'fundless-messages-seams', setup(b) {
    b.onResolve({ filter: /^@smirk\/(core|ui)$/ }, args => ({ path: args.path, namespace: 'messages-facade' }));
    b.onLoad({ filter: /.*/, namespace: 'messages-facade' }, args => ({ resolveDir: here, loader: 'ts', contents: args.path === '@smirk/ui'
      ? `import { useState } from 'preact/hooks';
         export function useRoute() {
           const [route, setRoute] = useState({ current: 'inbox' });
           return { route, navigate: async (current, params) => {
             document.body.dataset.lastRoute = JSON.stringify({current,params});
             setRoute({current,params});
           } };
         } export * from ${source('../../ui/src/components/IdentityPicker.tsx')}; export * from ${source('../../ui/src/components/CopyableNpub.tsx')};`
      : `export { api } from ${JSON.stringify(stub)};
         export * from ${source('../../core/src/messaging/registry.ts')};
         export * from ${source('../../core/src/messaging/dm.ts')};
         export * from ${source('../../core/src/messaging/chat-policy.ts')};
         export * from ${source('../../core/src/messaging/sender.ts')};
         export { hexToBytes } from '@noble/hashes/utils';
         export { encodeNpub } from ${source('../../core/src/nostr/identity.ts')};
         export { shortNpub, formatNostrAuthority } from ${source('../../core/src/nostr/authority.ts')};` }));
    b.onResolve({ filter: /^\.\.\/(singletons|operation-auth|nostr-vault|nip05|ui-shared)$/ }, args =>
      args.importer.endsWith('/routes/messages.tsx') ? { path: stub } : undefined);
  } };
  const outDir = dirname(messagesPageFile);
  mkdirSync(outDir, { recursive: true });
  await build({ entryPoints: [join(here, 'messages-harness.tsx')], bundle: true, format: 'iife',
    platform: 'browser', target: 'es2022', jsx: 'automatic', jsxImportSource: 'preact',
    outfile: join(outDir, 'harness.js'), logLevel: 'silent', plugins: [aliases, bundledThemeFonts()] });
  writeFileSync(join(outDir, 'popup.css'), readFileSync(join(here, '../../extension/src/popup/styles.css')));
  writeFileSync(messagesPageFile, '<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="popup.css"></head><body><div id="root" style="height:100%;overflow:auto;padding:16px"></div><script src="harness.js"></script></body></html>');
}
