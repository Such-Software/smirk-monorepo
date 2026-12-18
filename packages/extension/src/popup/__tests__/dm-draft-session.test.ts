import './_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryStorage } from '@smirk/core';
import { UiDraftStore } from '../ui-drafts';
import { DmDraftSession } from '../dm-draft-session';

const tick = () => new Promise(resolve => setImmediate(resolve));
const original = { recipient: 'alice', text: 'First message' };
const current = () => true;

test('detached recipient acceptance updates the correct persisted draft before sender history', async () => {
  const wallet = {}, store = new UiDraftStore(new InMemoryStorage());
  await store.save('dm-compose', 'primary', original);
  const primary = DmDraftSession.for(wallet, store, 'primary', current);
  const close = primary.subscribe(() => {});
  await tick();
  assert.deepEqual(primary.value, original);
  assert.equal(await store.load('dm-compose', 'primary'), null);
  const attempt = primary.begin(primary.value)!;
  close();
  const alternate = DmDraftSession.for(wallet, store, 'alternate', current);
  const detach = alternate.subscribe(() => {});
  alternate.set(() => ({ ...original, text: 'Alternate identity' }));
  detach();
  attempt.accepted();
  await tick();
  const resumed = DmDraftSession.for(wallet, store, 'primary', current);
  assert.equal(resumed.sending, true);
  assert.equal(resumed.begin(resumed.value), undefined);
  assert.equal(resumed.value.text, '');
  attempt.finish();
  assert.equal(resumed.sending, false);
  const reopened = DmDraftSession.for({}, store, 'primary', current);
  const stop = reopened.subscribe(() => {});
  await tick();
  assert.deepEqual(reopened.value, { ...original, text: '' });
  assert.equal(alternate.value.text, 'Alternate identity');
  stop();
});

test('a late acceptance preserves a newer edit, even if the same content was typed again', () => {
  const session = DmDraftSession.for({}, new UiDraftStore(new InMemoryStorage()), 'alice', current);
  session.set(() => original);
  const attempt = session.begin(session.value)!;
  session.set(() => ({ ...original, text: 'Other text' }));
  session.set(() => ({ ...original }));
  attempt.accepted();
  attempt.finish();
  assert.deepEqual(session.value, original);
  session.flush();
});

test('a retired session cannot save a draft after lock and clear', async () => {
  const store = new UiDraftStore(new InMemoryStorage());
  let valid = true;
  const session = DmDraftSession.for({}, store, 'scope', () => valid);
  session.set(() => original);
  const attempt = session.begin(session.value)!;
  session.flush();
  await tick();
  valid = false;
  await store.clear();
  attempt.accepted();
  attempt.finish();
  session.flush();
  await tick();
  const reopened = DmDraftSession.for({}, store, 'scope', current);
  const stop = reopened.subscribe(() => {});
  await tick();
  assert.deepEqual(reopened.value, { recipient: '', text: '' });
  stop();
});
