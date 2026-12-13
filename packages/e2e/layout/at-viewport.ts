import { test, type Page } from '@playwright/test';

// Firefox privacy mode can coalesce a window resize into the existing
// letterbox and never emit a resize event. Create the page at the target size.
export function atViewport(viewport: { width: number; height: number }, title: string,
  run: (context: { page: Page }) => Promise<void>) {
  test.describe(() => {
    test.use({ viewport });
    test(title, async ({ page }) => run({ page }));
  });
}
