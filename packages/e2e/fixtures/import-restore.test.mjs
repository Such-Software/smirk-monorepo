import test from 'node:test';
import assert from 'node:assert/strict';
import { continueSavedScans, fillImportPages } from './import-restore.mjs';

function wizard(unavailable) {
  const steps = [];
  const page = { getByTestId(id) {
    if (id === 'import-restore-step') return page;
    return {
      click: async () => { steps.push(id); },
      selectOption: async value => { steps.push(id + '-' + value); },
      waitFor: async () => { steps.push(id); },
      inputValue: async () => 'resume',
      locator: () => ({ isEnabled: async () => id !== unavailable }),
    };
  } };
  return { page, steps };
}

test('the second import page appears only after the first twelve fields', async () => {
  for (const count of [12, 24]) {
    const {page,steps} = wizard();
    await fillImportPages(page, count, async i => { steps.push(i); });
    const indices = Array.from({length:count}, (_,i) => i);
    assert.deepEqual(steps, count === 12 ? indices :
      ['phrase-size-24', ...indices.slice(0,12),'onboarding-import-continue', ...indices.slice(12)]);
  }
});

test('all saved scan policies precede password setup and unsupported scans stop the lane', async () => {
  const {page,steps} = wizard();
  await continueSavedScans(page);
  assert.deepEqual(steps,['restore-mode-xmr','restore-mode-wow','restore-mode-grin','import-restore-continue']);
  for (const id of steps.slice(0,3)) {
    const blocked = wizard(id);
    await assert.rejects(continueSavedScans(blocked.page), /cannot be resumed/);
    assert.equal(blocked.steps.includes('import-restore-continue'), false);
  }
});
