import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { waitForReview } from './review.js';

test('review waits for consent or a refusal without disclosing details or taking recovery actions', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({offline:true});
    const log: string[] = [];
    const progress = (line: string) => log.push(line);
    const banner = '<div style="color:var(--smirk-negative)">private fixture text</div>';
    const button = (name: string) =>
      '<div><button data-testid="'+name+'" onclick="window.clicked=true">private fixture</button></div>';
    await page.setContent(banner + '<section>' + button('send-review-submit') + '</section>' + button('operation-password'));
    await waitForReview(page, 'wow', true, progress);
    await page.setContent(button('action-dialog'));
    await waitForReview(page, 'wow', false, progress);
    assert.deepEqual(log, []);
    for (const [name, tag] of [['saved','unresolved payment'],['unlock','password unlock required'],
      ['open-backend','backend selection required'],['submit','unclassified refusal']] as const) {
      await page.setContent('<section>'+banner+button('send-review-'+name)+'</section>');
      await assert.rejects(waitForReview(page,'wow',false,progress), /Fee review was refused/);
      assert.deepEqual(log.splice(0), ['wow review stopped before payment consent: '+tag]);
      assert.equal(await page.evaluate(() => 'clicked' in window),false);
    }
  } finally { await browser.close(); }
});
