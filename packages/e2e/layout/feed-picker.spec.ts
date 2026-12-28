import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const screen = resolve(here, '../../extension/src/popup/routes/feed.tsx');
const core = resolve(here, '../../core/src');
const origin = 'https://feed.example.test/';
let script: string;

test.beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: `import { render } from 'preact';
        import { FeedRoute } from ${JSON.stringify(screen)};
        import { SocialPayProvider, useSocialPay } from ${JSON.stringify(resolve(here, '../../extension/src/popup/social-pay.tsx'))};
        function Screen() {
          const intent = useSocialPay()?.intent;
          return <>
            <FeedRoute wallet={{ fingerprint: 'disposable-feed-fixture' }} caps={null} />
            {intent && <output data-testid="review-key">{intent.recipient.pubkeyHex}</output>}
          </>;
        }
        render(<SocialPayProvider enabled><Screen /></SocialPayProvider>, document.body);`,
      loader: 'tsx',
      resolveDir: here,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    plugins: [{
      name: 'feed-fixture-storage-and-unused-actions',
      setup(builder) {
        builder.onResolve({ filter: /^@smirk\/ui$/ }, () => ({ path: 'ui', namespace: 'feed-fixture' }));
        builder.onLoad({ filter: /^ui$/, namespace: 'feed-fixture' }, () => ({
          resolveDir: here,
          contents: `import { useState } from 'preact/hooks';
            export function IdentityPicker() { throw Error('Outside the read-feed fixture.'); }
            export function useRoute() {
              const [route, setRoute] = useState({ current: 'feed' });
              return { route, navigate: async (current, params) => setRoute({ current, params }) };
            }`,
        }));
        builder.onResolve({ filter: /^@smirk\/core$/ }, () => ({
          path: 'core', namespace: 'feed-fixture',
        }));
        builder.onLoad({ filter: /^core$/, namespace: 'feed-fixture' }, () => ({
          loader: 'js',
          resolveDir: here,
          contents: `
            export const api = { getBaseUrl: () => 'https://backend.example.test/api', getWalletApiStyle: () => 'namespaced' };
            export { BASICSWAP_DEFAULT_RELAYS } from ${JSON.stringify(resolve(core, 'swaps/basicswap/relay-presets.ts'))};
            export { isNostrRecipientKey } from ${JSON.stringify(resolve(core, 'messaging/dm.ts'))};
            export { hexToBytes } from '@noble/hashes/utils';
            export { shortNpub } from ${JSON.stringify(resolve(core, 'nostr/authority.ts'))};
            export { encodeNpub, decodeNpub } from ${JSON.stringify(resolve(core, 'nostr/identity.ts'))};
            export { NostrClient } from ${JSON.stringify(resolve(core, 'nostr/client.ts'))};
            export { postingRequirement, feedSourcesFromCapability, toDisplayNote, NostrNotes } from ${JSON.stringify(resolve(core, 'nostr/notes.ts'))};
          `,
        }));
        builder.onResolve({
          filter: /^(\.\.\/(singletons|ui-drafts-hook|feed-publish|operation-auth|nostr-vault)|\.\/(premium-purchase|public-room))$/,
        }, args => args.importer === screen ? { path: args.path, namespace: 'feed-fixture' } : undefined);
        builder.onLoad({ filter: /.*/, namespace: 'feed-fixture' }, () => ({
          loader: 'js',
          contents: `
            const saved = new Map();
            export const storage = {
              async get(key) { return saved.get(key) ?? null; },
              async set(key, value) { saved.set(key, value); },
              subscribe() { return () => {}; },
            };
            export const uiDrafts = undefined;
            export const useDraft = unexpected;
            export const publishReviewedNote = unexpected;
            export const authorizeOperation = unexpected;
            export const assertOperationSession = unexpected;
            export const getActiveNostrIdentityFromWallet = unexpected;
            export const resolveNostrIdentityForOrigin = unexpected;
            export const listNostrIdentitiesForPicker = unexpected;
            export const PremiumPurchase = unexpected;
            export const PublicRoom = unexpected;
            function unexpected() { throw Error('Outside the read-feed fixture.'); }
          `,
        }));
      },
    }],
  });
  script = bundle.outputFiles[0]!.text;
});

test('Feed opens only the relay explicitly added from the preset or custom picker', async ({ page }) => {
  const sockets: string[] = [];
  const queries: unknown[] = [];
  await page.route('**/*', route => route.request().url() === origin
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Feed fixture</title><body></body>' })
    : route.abort());
  await page.routeWebSocket(/.*/, socket => {
    sockets.push(socket.url());
    socket.onMessage(data => {
      const [action, id, query] = JSON.parse(String(data));
      queries.push([action, query]);
      socket.send(JSON.stringify(['EOSE', id]));
    });
  });
  await page.goto(origin);
  await page.addScriptTag({ content: script });

  const settings = page.getByRole('button', { name: 'Manage feeds' });
  const add = page.getByRole('button', { name: 'Add and read' });
  await settings.click();
  const picker = page.getByLabel('Relay', { exact: true });
  await expect(picker.locator('option')).toHaveText([
    'Choose a relay', 'relay.primal.net', 'nos.lol', 'relay.damus.io', 'relay.momostr.pink',
    'nostr.mom', 'Custom relay…',
  ]);
  await expect(add).toBeDisabled();
  await picker.selectOption({ label: 'relay.momostr.pink' });
  await expect(page.getByLabel('Relay URL')).toHaveCount(0);
  await expect(add).toBeEnabled();
  expect(sockets).toEqual([]);
  await add.click();
  await expect(page.getByText('No matching public notes.')).toBeVisible();
  expect(sockets).toEqual(['wss://relay.momostr.pink/']);
  expect(queries).toEqual([['REQ', { kinds: [1], limit: 50 }]]);

  await settings.click();
  await picker.selectOption('custom');
  await expect(add).toBeDisabled();
  await page.getByLabel('Relay URL').fill('wss://custom-relay.example.test');
  await page.getByLabel('Author or hashtag (optional)').fill('#Wallet');
  expect(sockets).toEqual(['wss://relay.momostr.pink/']);
  await add.click();
  await expect.poll(() => queries.length).toBe(2);
  expect(sockets).toEqual(['wss://relay.momostr.pink/', 'wss://custom-relay.example.test/']);
  await expect(page.getByText('No matching public notes.')).toBeVisible();
  expect(queries[1]).toEqual(['REQ', { kinds: [1], limit: 50, '#t': ['Wallet'] }]);
  await settings.click();
  await page.getByRole('button', { name: 'Remove wss://relay.momostr.pink/' }).click();
  await expect(page.getByRole('option', { name: 'wss://relay.momostr.pink/' })).toHaveCount(0);
  await expect(page.getByLabel('Read feed')).toHaveValue('["wss://custom-relay.example.test/","#Wallet"]');
  expect(sockets).toEqual(['wss://relay.momostr.pink/', 'wss://custom-relay.example.test/']);
});

test('signed profiles label posts and related replies open together', async ({ page }) => {
  const author = generateSecretKey(), respondent = generateSecretKey();
  const root = finalizeEvent({ kind: 1, content: 'Which relay do you use?', created_at: 100, tags: [] }, author);
  const reply = finalizeEvent({ kind: 1, content: 'I use nos.lol.', created_at: 101, tags: [['e', root.id, '', 'root']] }, respondent);
  const profile = finalizeEvent({ kind: 0, content: JSON.stringify({ display_name: 'Alice' }), created_at: 95, tags: [] }, author);
  const requests: number[] = [];
  await page.route('**/*', route => route.request().url() === origin
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Feed test</title><body></body>' })
    : route.abort());
  await page.routeWebSocket(/.*/, socket => socket.onMessage(data => {
    const [, id, filter] = JSON.parse(String(data));
    requests.push(filter.kinds[0]);
    const events = filter.kinds[0] === 1 ? [reply, root] : [
      { ...profile, content: JSON.stringify({ display_name: 'Forged name' }) }, profile,
    ];
    for (const event of events) socket.send(JSON.stringify(['EVENT', id, event]));
    socket.send(JSON.stringify(['EOSE', id]));
  }));
  await page.goto(origin);
  await page.addScriptTag({ content: script });
  await page.getByRole('button', { name: 'Manage feeds' }).click();
  await page.getByLabel('Relay', { exact: true }).selectOption({ label: 'nos.lol' });
  await page.getByRole('button', { name: 'Add and read' }).click();
  await expect(page.getByText('Alice', { exact: true })).toBeVisible();
  await expect(page.getByText('Forged name')).toHaveCount(0);
  await expect(page.getByText(reply.content)).toBeHidden();
  await page.getByText('1 reply', { exact: true }).click();
  await expect(page.getByText(reply.content)).toBeVisible();
  await expect(page.locator('summary bdi').filter({ hasText: /^npub/ })).toBeVisible();
  const card = page.getByTestId('feed-note');
  await card.filter({ hasText: root.content }).getByTestId('pay-by-key').click();
  await expect(page.getByTestId('review-key')).toHaveText(root.pubkey);
  await card.filter({ hasText: reply.content }).getByTestId('pay-by-key').click();
  await expect(page.getByTestId('review-key')).toHaveText(reply.pubkey);
  expect(requests).toEqual([1, 0]);
});
