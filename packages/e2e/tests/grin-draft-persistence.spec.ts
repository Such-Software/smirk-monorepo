import { test, expect } from '../fixtures/extension.js';
import { importAndUnlock } from '../fixtures/onboard.js';

/**
 * Losing focus must never lose a Grin exchange in progress. A slatepack pasted
 * into the Inbox's Paste screen and not yet submitted survives closing the popup
 * and reopening it, together with the screen it was on. The text is not a secret
 * (a slatepack is the public protocol message), no phrase or key is involved,
 * and nothing is signed, sent or broadcast: the text is never submitted.
 *
 * Needs a backend and SMOKE_ALICE_MNEMONIC like the other import specs.
 */
const MNEMONIC = process.env.SMOKE_ALICE_MNEMONIC?.trim();
test.skip(!MNEMONIC, 'SMOKE_ALICE_MNEMONIC not set: source secrets/smoke-mnemonics.env');

const DRAFT = 'BEGINSLATEPACK. e2e draft not a real slate ENDSLATEPACK.';

test('a half-pasted Grin slatepack survives closing and reopening the popup', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await importAndUnlock(page, { extensionId, mnemonic: MNEMONIC! });
  await expect(page.getByTestId('bottom-nav')).toBeVisible({ timeout: 40_000 });
  // Keep the wallet unlocked across the close, as a user with auto-lock set does.
  await page.getByTestId('nav-tab-settings').click();
  await page.getByTestId('settings-autolock-select').selectOption({ value: '240' });
  await page.waitForTimeout(750);

  await page.getByTestId('nav-tab-inbox').click();
  await page.getByTestId('inbox-grin-btn').click();
  await page.getByTestId('inbox-paste-slatepack-btn').click();
  const box = page.getByTestId('grin-incoming');
  await expect(box).toBeVisible({ timeout: 15_000 });
  await box.fill(DRAFT);
  // Save, then the popup goes away.
  await page.waitForTimeout(800);
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto(`chrome-extension://${extensionId}/popup.html`);
  const restored = reopened.getByTestId('grin-incoming');
  await expect(restored).toBeVisible({ timeout: 40_000 });
  await expect(restored).toHaveValue(DRAFT);
  // Closing immediately after typing (immediately after typing) must keep it too.
  await restored.fill(`${DRAFT} more`);
  await reopened.close();
  const third = await context.newPage();
  await third.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(third.getByTestId('grin-incoming')).toHaveValue(`${DRAFT} more`, { timeout: 40_000 });
});
