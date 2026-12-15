import type { Page } from '@playwright/test';

/** The extension folds its server actions under the current server on a fresh install.
 * Legacy builds and errors can already have a visible button. */
export async function openServerPicker(page: Page) {
  const choose = page.getByTestId('onboarding-choose-backend');
  await choose.waitFor({ state: 'attached' });
  if (!await choose.isVisible()) {
    await page.locator('details:not([open]) > summary[data-testid="onboarding-selected-server"]').click();
  }
  await choose.click();
}
