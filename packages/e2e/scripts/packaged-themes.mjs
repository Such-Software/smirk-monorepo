import assert from 'node:assert/strict';

// The shell-only layout harness cannot detect a padded input inside real Settings.
// Check actual scroll extents, including browsers configured to hide scrollbars.
export async function checkThemes(page) {
  const settings = page.getByTestId('nav-tab-settings');
  const unit = page.getByTestId('balance-unit');
  const picker = page.locator('#settings-theme');
  const summary = page.getByTestId('extension-connection-options').locator('summary');
  const main = page.locator('main');
  const checkBounds = async (id, panel, fit = false) => {
    const issues = await main.evaluate(async (m, fit) => {
      await document.fonts.ready;
      const failures = [];
      if (m.scrollWidth > m.clientWidth || document.body.scrollWidth > document.body.clientWidth)
        failures.push('horizontal overflow');
      if (fit && m.scrollHeight > m.clientHeight) failures.push('vertical overflow');
      const controls = document.querySelectorAll('.settings-menu button, .settings-menu select, .settings-menu summary, .smirk-bottom-nav button');
      for (const el of controls) {
        const b = el.getBoundingClientRect();
        if (!b.height || !fit) continue;
        const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        if (!el.contains(hit) || b.height < 44 || b.width < 44 || el.scrollWidth > el.clientWidth + 1)
          failures.push(el.getAttribute('data-testid') || el.tagName);
      }
      return failures;
    }, fit);
    assert.deepEqual(issues, [], id + ' ' + panel);
  };

  await settings.click();
  await picker.waitFor();
  const themes = await picker.locator('option').evaluateAll(items => items.map(o => o.value));
  assert(themes.length >= 12);
  for (const id of themes) {
    console.log('Checking packaged theme', id);
    const equivalent = id === 'default' ? 'USD' : 'WOW';
    await picker.selectOption(id);
    await page.locator('html.smirk-theme-' + id).waitFor();
    await unit.selectOption(equivalent);
    await checkBounds(id, 'settings', true);
    const last = await page.getByTestId('settings-recovery-nav').boundingBox();
    const next = await summary.boundingBox();
    assert(next.y >= last.y + last.height + 4, id + ' connection gap');
    await summary.click();
    await page.getByTestId('extension-connection-options').locator('p').first().waitFor();
    await checkBounds(id, 'connections');
    await summary.click();
    for (const [panel, selector] of [
      ['assets', 'input[type=checkbox]'],
      ['security', '[data-testid="require-password-sends"]'],
      ['sites', '[data-testid="settings-connected-sites"]'],
      ['recovery', '[data-testid="settings-reveal-password"]'],
    ]) {
      await page.getByTestId('settings-' + panel + '-nav').click();
      await main.locator(selector).first().waitFor();
      await checkBounds(id, panel);
      // Inspect the first DOM insertion. Waiting for a visible picker alone
      // can miss the temporary default values of a remounted panel.
      await page.evaluate(() => {
        window.__firstPreferences = null;
        const observer = new MutationObserver(() => {
          const field = document.querySelector('#settings-theme');
          const balance = document.querySelector('[data-testid="balance-unit"]');
          if (!field || !balance) return;
          window.__firstPreferences = [field.value, balance.value];
          observer.disconnect();
        });
        observer.observe(document.body, {childList:true, subtree:true});
      });
      await page.getByTestId('settings-back').click();
      await picker.waitFor();
      assert.deepEqual(await page.evaluate(() => window.__firstPreferences), [id, equivalent], panel + ' return preferences');
      assert.equal(await unit.inputValue(), equivalent);
      assert.equal(await picker.inputValue(), id);
    }
    await page.getByTestId('nav-tab-home').click();
    await page.locator('.smirk-home').waitFor();
    await checkBounds(id, 'home', true);
    await settings.click();
  }
  console.log(themes.length, 'packaged themes passed');
}
