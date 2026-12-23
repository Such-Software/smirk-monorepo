import type { Page } from '@playwright/test';
import type { Asset } from './terms.js';

// A refusal can replace the fee prompt before or after password entry. Never
// click a recovery action or put the text of a wallet error in the run log.
export async function waitForReview(page: Page, asset: Asset, allowPassword: boolean,
  progress: (line: string) => void) {
  const id = (name: string) => page.getByTestId(name);
  const dialog = id('action-dialog');
  const prompt = allowPassword ? dialog.or(id('operation-password')) : dialog;
  const recovery = id('send-review-saved').or(id('send-review-unlock')).or(id('send-review-open-backend'));
  // FieldError is a sibling of the PrimaryButton wrapper. Ignore warnings
  // outside the Send review, including other assets' payment notices.
  const warning = id('send-review-submit').locator('../..')
    .locator(':scope > div[style*="--smirk-negative"]').filter({hasText:/./});
  const refusal = recovery.or(warning).filter({visible:true});
  await prompt.filter({visible:true}).or(refusal).first().waitFor({timeout:120_000});
  if (!await refusal.first().isVisible()) return;
  const label = await refusal.first().innerText();
  const reason = await id('send-review-saved').isVisible() ? 'unresolved payment'
    : await id('send-review-unlock').isVisible() ? 'password unlock required'
    : await id('send-review-open-backend').isVisible() ? 'backend selection required'
    : /unlocked balance/.test(label) ? 'locked inputs'
    : /fee/i.test(label) ? 'fee unavailable or changed'
    : /server/i.test(label) ? 'server unavailable'
    : 'unclassified refusal';
  progress(asset + ' review stopped before payment consent: ' + reason);
  throw Error('Fee review was refused');
}
