/** Keep the caller's existing custody and redaction boundary. Only the word
 * index crosses into this helper, never a word or an input value. */
export async function fillImportPages(page, count, fill) {
  if (count !== 12 && count !== 24) throw Error('Expected 12 or 24 recovery words.');
  if (count === 24) await page.getByTestId('phrase-size').selectOption('24');
  for (let i = 0; i < count; i++) {
    if (i === 12) await page.getByTestId('onboarding-import-continue').click();
    await fill(i);
  }
}

/** Returning wallets must resume the saved scans. Do not silently skip a
 * chain or choose a new restore height when the server cannot resume it. */
export async function continueSavedScans(page) {
  const restore = page.getByTestId('import-restore-step');
  for (const asset of ['xmr', 'wow', 'grin']) {
    const mode = restore.getByTestId(`restore-mode-${asset}`);
    await mode.waitFor({ state: 'visible', timeout: 60_000 });
    if (await mode.inputValue() !== 'resume' || !await mode.locator('option[value="resume"]').isEnabled()) {
      throw Error(`The ${asset.toUpperCase()} saved scan cannot be resumed.`);
    }
  }
  await restore.getByTestId('import-restore-continue').click();
}
