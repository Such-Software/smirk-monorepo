import type { Page } from '@playwright/test';
import { test } from '../fixtures/private-test.js';

/** Refuse a different request before any approval or denial button is pressed. */
export async function assertApproval(popup: Page, kind: 'wow' | 'nostr' | 'nip98'): Promise<void> {
  const heading = { wow: 'Connect this site?', nostr: 'Share your Nostr identity?', nip98: 'Sign in with Nostr?' }[kind];
  await test.expect(popup.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  await test.expect(popup.getByText(process.env.FUNDLESS_ORIGIN_URL!, { exact: true })).toBeVisible();
  if (kind === 'wow') await test.expect(popup.getByText(/^wow$/i)).toBeVisible();
}
