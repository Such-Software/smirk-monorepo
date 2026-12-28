import { atViewport } from './at-viewport';
import { listThemes } from '../../ui/src/themes/registry';
import { expectBundledFontsReady, expectControlReachable, expectReadable, expectNoHorizontalOverflow } from './theme-layout-assertions';
import { test, expect, type Page } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { buildMessagesHarness, messagesPageFile } from './messages-harness-build';
import type {} from './messages-harness-stubs';

/** UI/routing regression only. Cryptography and relay ACKs have separate core tests. */
const escapedRequests = new WeakMap<Page, string[]>();
test.beforeAll(buildMessagesHarness);
test.beforeEach(async ({ page }) => {
  // A second boundary catches accidental network paths outside the fetch stub.
  const escaped: string[] = [];
  escapedRequests.set(page, escaped);
  await page.route(/^https?:/, route => { escaped.push(route.request().url()); return route.abort('blockedbyclient'); });
  await page.goto(pathToFileURL(messagesPageFile).href);
  if (page.viewportSize()?.width === 380) {
    await page.evaluate(() => document.documentElement.dataset.surface = 'popup');
  }
  await expect.poll(() => page.evaluate(() => window.__messagesHarness?.active())).toBe(
    await page.evaluate(() => window.__messagesHarness.actors.primary.pubkeyHex));
  await expect(page.getByTestId('messages-identity-picker')).toBeVisible();
});
test.afterEach(async ({ page }) => {
  expect(escapedRequests.get(page)).toEqual([]);
  expect(await page.evaluate(() => window.__messagesHarness.unexpected)).toEqual([]);
});

const item = (page: Page, id: string) => page.locator(`[data-testid="message-item"][data-message-id="${id}"]`);
async function alternate(page: Page) {
  await page.getByTestId('messages-identity-picker').click();
  await page.getByRole('option').filter({ hasText: 'Alternate' }).click();
  await expect.poll(() => page.evaluate(() => window.__messagesHarness.active())).toBe(
    await page.evaluate(() => window.__messagesHarness.actors.alternate.pubkeyHex));
}
async function aliceMessage(page: Page, text = 'Original home message') {
  return page.evaluate(text => window.__messagesHarness.emit('alice', text, { senderNip05: 'alice@home.example' }), text);
}

for (const width of [320, 380, 1018]) {
  atViewport({ width, height: 600 }, `Pay in a DM fixes the peer without storing a name or message at ${width}px`, async ({ page }) => {
    const id = await aliceMessage(page, 'private fixture');
    const actor = await page.evaluate(() => window.__messagesHarness.actors.alice.npub);
    const pay = item(page, id).getByTestId('pay-by-key');
    await expect(pay).toBeVisible();
    await pay.click();
    await expect(page.getByTestId('tip-recipient-hint')).toContainText(actor);
    await expect(page.getByTestId('tip-recipient-input')).toHaveCount(0);
    await expect(page.getByTestId('tip-submit-btn')).toBeDisabled();
    const route = await page.evaluate(() => JSON.parse(document.body.dataset.lastRoute!));
    expect(route).toEqual({ current: 'home/pay', params: { id: expect.stringMatching(/^[a-f0-9-]{36}$/) } });
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}

test('home name verifies its author; Reply quotes, cancels, binds recipient and preserves sent parent', async ({ page }) => {
  const id = await aliceMessage(page);
  const row = item(page, id);
  await expect(row.getByTestId('message-from')).toContainText('npub1');
  expect(await page.evaluate(() => window.__messagesHarness.fetches.some(r => r.url.includes('name=alice')))).toBe(false);
  await row.getByTestId('message-verify-handle').click();
  await expect(row.getByTestId('message-from')).toHaveText('alice');
  await expect(row.getByLabel('Verified name')).toBeVisible();
  const actors = await page.evaluate(() => window.__messagesHarness.actors);
  await expect(row.getByTestId('message-copy-npub')).toHaveAttribute('data-npub', actors.alice.npub);
  await row.getByTestId('message-copy-npub').click();
  expect(await page.evaluate(() => window.__messagesHarness.clipboard)).toBe(actors.alice.npub);
  await row.getByTestId('message-reply-btn').click();
  await expect(page.getByTestId('dm-reply-preview')).toContainText('Original home message');
  await expect(page.getByTestId('dm-recipient-input')).toHaveValue(actors.alice.npub);
  await expect(page.getByTestId('dm-recipient-input')).toHaveAttribute('readonly', '');
  await page.getByTestId('dm-reply-cancel').click();
  await expect(page.getByTestId('dm-reply-preview')).toHaveCount(0);
  await expect(page.getByTestId('dm-recipient-input')).toBeEditable();
  await row.getByTestId('message-reply-btn').click();
  await page.getByTestId('dm-text-input').fill('Bound reply');
  await page.getByTestId('dm-send-btn').click();
  await expect.poll(() => page.evaluate(() => window.__messagesHarness.sends.length)).toBe(1);
  const sent = await page.evaluate(() => window.__messagesHarness.sends[0]!);
  expect(sent).toMatchObject({ from: actors.primary.pubkeyHex, to: actors.alice.pubkeyHex,
    text: 'Bound reply', replyToId: id, senderNip05: 'self@home.example' });
  await expect(page.getByTestId('dm-reply-preview')).toHaveCount(0);
  await expect(page.getByTestId('dm-text-input')).toHaveValue('');
  const own = item(page, sent.rumorId);
  await expect(own.getByTestId('message-from')).toHaveText('You');
  await expect(own.getByTestId('message-recipient')).toContainText('alice@home.example');
  await expect(own.getByTestId('message-parent').getByRole('link')).toHaveAttribute('href', `#dm-${id}`);
  await expect(page.getByTestId('messages-delivery-status')).toContainText('recipient');
  // A reply to our own sent copy still addresses the counterparty, never ourselves.
  await own.getByTestId('message-reply-btn').click();
  await expect(page.getByTestId('dm-recipient-input')).toHaveValue(actors.alice.npub);
  // Incoming continuation finds an outgoing parent in the same conversation.
  const incoming = await page.evaluate(parent => window.__messagesHarness.emit('alice', 'Home continuation', { replyToId: parent }), sent.rumorId);
  await expect(item(page, incoming).getByTestId('message-parent').getByRole('link')).toHaveText('Bound reply');
  const unrelated = await page.evaluate(parent => window.__messagesHarness.emit('bob', 'Other conversation', { replyToId: parent }), sent.rumorId);
  await expect(item(page, unrelated).getByTestId('message-parent').getByRole('link')).toHaveCount(0);
});

test('foreign names require opt-in; verified reply routes to that authority and refuses reassignment', async ({ page }) => {
  const id = await page.evaluate(() => window.__messagesHarness.emit('bob', 'Foreign hello', { senderNip05: 'bob@foreign.example' }));
  const row = item(page, id);
  await expect(row.getByTestId('message-verify-handle')).toBeVisible();
  await expect(row.getByTestId('message-from')).toContainText('npub1');
  expect(await page.evaluate(() => window.__messagesHarness.fetches.filter(r => new URL(r.url).hostname === 'foreign.example'))).toEqual([]);
  await row.getByTestId('message-verify-handle').click();
  await expect(row.getByTestId('message-from')).toHaveText('bob·foreign.example');
  const lookup = await page.evaluate(() => window.__messagesHarness.fetches.find(r => new URL(r.url).hostname === 'foreign.example'));
  expect(lookup).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
  await row.getByTestId('message-reply-btn').click();
  await page.getByTestId('dm-text-input').fill('Cross-backend continuation');
  await page.getByTestId('dm-send-btn').click();
  await expect.poll(() => page.evaluate(() => window.__messagesHarness.sends.length)).toBe(1);
  expect(await page.evaluate(() => window.__messagesHarness.sends[0]?.to)).toBe(
    await page.evaluate(() => window.__messagesHarness.actors.bob.pubkeyHex));
  expect(await page.evaluate(() => window.__messagesHarness.fetches.some(r => r.url === 'https://relay.foreign.example/'))).toBe(true);
  await row.getByTestId('message-reply-btn').click();
  await page.evaluate(() => window.__messagesHarness.rename('bob@foreign.example', 'spoof'));
  await page.getByTestId('dm-text-input').fill('Must not reach the reassigned key');
  await page.getByTestId('dm-send-btn').click();
  await expect(page.getByTestId('messages-error')).toContainText('different key');
  expect(await page.evaluate(() => window.__messagesHarness.sends.length)).toBe(1);
  await expect(page.getByTestId('dm-text-input')).toHaveValue('Must not reach the reassigned key');
});

test('a spoofed home hint falls back to the authenticated npub', async ({ page }) => {
  const id = await page.evaluate(() => window.__messagesHarness.emit('spoof', 'False name claim', { senderNip05: 'alice@home.example' }));
  const row = item(page, id);
  await row.getByTestId('message-verify-handle').click();
  await expect(row.getByRole('status')).toContainText('could not be verified');
  await expect(row.getByTestId('message-from')).toContainText('npub1');
  await expect(row.getByTestId('message-from')).not.toContainText('alice');
  await expect(row.getByLabel('Verified name')).toHaveCount(0);
  await expect(row.getByTestId('message-copy-npub')).toHaveAttribute('data-npub',
    await page.evaluate(() => window.__messagesHarness.actors.spoof.npub));
});

test('switching identity clears compose, quote, history and previously verified names', async ({ page }) => {
  const id = await aliceMessage(page);
  await item(page, id).getByTestId('message-verify-handle').click();
  await expect(item(page, id).getByTestId('message-from')).toHaveText('alice');
  await item(page, id).getByTestId('message-reply-btn').click();
  await page.getByTestId('dm-text-input').fill('Private draft for primary identity');
  await alternate(page);
  await expect(page.getByTestId('dm-text-input')).toHaveValue('');
  await expect(page.getByTestId('dm-recipient-input')).toHaveValue('');
  await expect(page.getByTestId('dm-reply-preview')).toHaveCount(0);
  await expect(page.getByTestId('message-item')).toHaveCount(0);
  const fresh = await page.evaluate(() => window.__messagesHarness.emit('alice', 'No hint in this inbox'));
  await expect(item(page, fresh).getByTestId('message-from')).toContainText('npub1');
  expect(await page.evaluate(() => window.__messagesHarness.queries.some(q => q.pubkeyHex === window.__messagesHarness.actors.alice.pubkeyHex))).toBe(false);
  await item(page, fresh).getByTestId('message-verify-handle').click();
  await expect.poll(() => page.evaluate(() => window.__messagesHarness.queries.some(q => q.pubkeyHex === window.__messagesHarness.actors.alice.pubkeyHex))).toBe(true);
  await expect(item(page, fresh).getByLabel('Verified name')).toHaveCount(0);
  expect(await page.evaluate(() => window.__messagesHarness.sends)).toEqual([]);
});

test('a name lookup finishing after identity selection cannot label the new inbox', async ({ page }) => {
  await page.evaluate(() => window.__messagesHarness.pause('alice@home.example'));
  const old = await aliceMessage(page, 'Pending lookup in old inbox');
  await item(page, old).getByTestId('message-verify-handle').click();
  await expect.poll(() => page.evaluate(() => window.__messagesHarness.fetches.some(r => r.url.includes('name=alice')))).toBe(true);
  await alternate(page);
  const id = await page.evaluate(() => window.__messagesHarness.emit('alice', 'New inbox without a name hint'));
  await page.evaluate(() => window.__messagesHarness.release('alice@home.example'));
  // Flush promise and rendering queues after the deliberately delayed response.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(item(page, id).getByTestId('message-from')).toContainText('npub1');
  await expect(item(page, id).getByLabel('Verified name')).toHaveCount(0);
  await expect(page.getByTestId('message-text')).toHaveText('New inbox without a name hint');
});


test('identity selection cancels a reply waiting for recipient lookup before transport', async ({ page }) => {
  const id = await aliceMessage(page);
  await item(page, id).getByTestId('message-verify-handle').click();
  await expect(item(page, id).getByTestId('message-from')).toHaveText('alice');
  await page.evaluate(() => window.__messagesHarness.pause('alice@home.example'));
  const before = await page.evaluate(() => window.__messagesHarness.fetches.length);
  await item(page, id).getByTestId('message-reply-btn').click();
  await page.getByTestId('dm-text-input').fill('Must stay with the original identity');
  await page.getByTestId('dm-send-btn').click();
  await expect.poll(() => page.evaluate(() => window.__messagesHarness.fetches.length)).toBeGreaterThan(before);
  await alternate(page);
  await page.evaluate(() => window.__messagesHarness.release('alice@home.example'));
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await page.evaluate(() => window.__messagesHarness.sends)).toEqual([]);
  await expect(page.getByTestId('dm-text-input')).toHaveValue('');
  await expect(page.getByTestId('messages-error')).toHaveCount(0);
});


test('Unicode limit keeps an oversized draft intact and blocks transport', async ({ page }) => {
  const actors = await page.evaluate(() => window.__messagesHarness.actors);
  await page.getByTestId('dm-recipient-input').fill(actors.alice.npub);
  await page.getByTestId('dm-text-input').fill('😀'.repeat(481));
  await expect(page.getByTestId('dm-text-count')).toContainText('481/480');
  await expect(page.getByTestId('dm-send-btn')).toBeDisabled();
  await expect(page.getByTestId('dm-text-input')).toHaveValue('😀'.repeat(481));
  expect(await page.evaluate(() => window.__messagesHarness.sends.length)).toBe(0);
  await page.getByTestId('dm-text-input').fill('😀'.repeat(480));
  await expect(page.getByTestId('dm-text-count')).toHaveText('480/480');
  await page.getByTestId('dm-send-btn').click();
  await expect.poll(() => page.evaluate(() => window.__messagesHarness.sends.length)).toBe(1);
});

test('burst restriction is local, temporary and does not discard an over-burst draft', async ({ page }) => {
  const actors = await page.evaluate(() => window.__messagesHarness.actors);
  await page.getByTestId('dm-recipient-input').fill(actors.alice.npub);
  // A deterministic page-local monotonic clock keeps UI action speed out of this assertion.
  const chatStart = await page.evaluate(() => {
    const now = performance.now();
    Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
    return now;
  });
  for (const text of ['one', 'two', 'three']) {
    await page.getByTestId('dm-text-input').fill(text);
    await page.getByTestId('dm-send-btn').click();
    await expect(page.getByTestId('dm-text-input')).toHaveValue('');
  }
  await page.getByTestId('dm-text-input').fill('four'); await page.getByTestId('dm-send-btn').click();
  await expect(page.getByTestId('dm-cooldown')).toBeVisible();
  await expect(page.getByTestId('dm-send-btn')).toBeDisabled();
  expect(await page.evaluate(() => window.__messagesHarness.sends.length)).toBe(3);
  await expect(page.getByTestId('dm-text-input')).toHaveValue('four');
  await page.evaluate(now => Object.defineProperty(performance, 'now', { configurable: true, value: () => now }), chatStart + 2000);
  await expect(page.getByTestId('dm-send-btn')).toBeEnabled();
  await page.getByTestId('dm-send-btn').click();
  await expect.poll(() => page.evaluate(() => window.__messagesHarness.sends.length)).toBe(4);
});

for (const width of [380, 1018]) {
  atViewport({ width, height: 600 }, `reply keeps the composer reachable at ${width}px`, async ({ page }) => {

    const id = await aliceMessage(page, 'An incoming message with a long identifier: ' + 'x'.repeat(100));
    await item(page, id).getByRole('button', { name: 'Reply', exact: true }).click();
    const composer = page.getByTestId('dm-text-input');
    await expect(composer).toBeFocused();
    await expect(composer).toBeInViewport();
    await expectNoHorizontalOverflow(page);
    expect(await page.locator('#root').evaluate(root => root.scrollWidth)).toBeLessThanOrEqual(width + 1);
  });
}

test('Chat is first, and switching to Grin or Tips closes direct messaging', async ({ page }) => {
  const chat = page.getByTestId('inbox-messages-btn');
  await expect(chat).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('inbox-grin-btn')).toContainText('2');
  await expect(page.getByTestId('inbox-tips-btn')).toContainText('1');
  await expect(page.getByTestId('inbox-paste-slatepack-btn')).toHaveCount(0);
  await expect(page.getByTestId('messages-public-relays-toggle')).not.toBeChecked();
  await chat.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('inbox-grin-btn')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('inbox-paste-slatepack-btn')).toBeVisible();
  await expect(page.getByTestId('messages-screen')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__messagesHarness.active())).toBeUndefined();
  await page.getByTestId('inbox-tips-btn').click();
  await expect(page.getByTestId('tip-claim-btn')).toBeVisible();
  await expect(page.getByTestId('inbox-grin-cancel-btn')).toHaveCount(0);
  await chat.click();
  await expect(page.getByTestId('dm-text-input')).toBeVisible();
  expect(await page.evaluate(() => window.__messagesHarness.sends)).toEqual([]);
});

for (const [width, height] of [[320, 520], [380, 600], [1018, 723], [1600, 900]] as const) {
  atViewport({ width, height }, `Inbox tabs fit all themes at ${width}px`, async ({ page }) => {
    // Firefox privacy mode can round a 320px viewport up to 500px.
    // Give the wallet its actual space even inside a larger letterbox.
    await page.evaluate(w => { document.body.style.maxWidth = w + 'px'; }, width);
    for (const theme of listThemes()) {
      await test.step(theme.id, async () => {
        await page.evaluate(id => window.__layoutApplyTheme(id), theme.id);
        await expectBundledFontsReady(page);
        const check = async (id: string) => {
          const locator = page.getByTestId(id);
          await expectControlReachable(locator);
          await expectReadable(locator);
          await expectNoHorizontalOverflow(page);
          expect(await page.locator('#root').evaluate(root => root.scrollWidth - root.clientWidth)).toBeLessThanOrEqual(1);
        };
        await check('inbox-messages-btn');
        await check('dm-recipient-input');
        await check('dm-text-input');
        await aliceMessage(page, 'Long message ' + 'a'.repeat(96));
        await check('message-reply-btn');
        await page.getByTestId('inbox-grin-btn').click();
        await expectReadable(page.locator('#inbox-grin .inbox-count'));
        await check('inbox-paste-slatepack-btn');
        await expectControlReachable(page.getByTestId('inbox-grin-cancel-btn').first());
        await page.getByTestId('inbox-tips-btn').click();
        await expectReadable(page.locator('#inbox-tips .inbox-count'));
        await check('inbox-paste-tip-link-btn');
        await check('tip-claim-btn');
        await page.getByTestId('inbox-messages-btn').click();
        await expect(page.getByTestId('messages-identity-picker')).toBeVisible();
      });
    }
  });
}

test('recipient acceptance clears the sent draft across navigation before the history copy finishes', async ({ page }) => {
  await page.evaluate(() => window.__messagesHarness.pause('history-copy'));
  await page.getByTestId('dm-recipient-input').fill('alice@home.example');
  const text = page.getByTestId('dm-text-input');
  await text.fill('Synthetic message');
  await page.getByTestId('dm-send-btn').click();
  await expect.poll(() => page.evaluate(() => window.__messagesHarness.sends.length)).toBe(1);
  await page.getByTestId('inbox-tips-btn').click();
  await page.getByTestId('inbox-messages-btn').click();
  await expect(page.getByTestId('dm-recipient-input')).toHaveValue('alice@home.example');
  await expect(text).toHaveValue('');
  await text.fill('New text');
  await expect(page.getByTestId('dm-send-btn')).toBeDisabled();
  await page.evaluate(() => window.__messagesHarness.release('history-copy'));
  await expect(page.getByTestId('dm-send-btn')).toBeEnabled();
  await expect(text).toHaveValue('New text');
  expect(await page.evaluate(() => window.__messagesHarness.sends.length)).toBe(1);
});
