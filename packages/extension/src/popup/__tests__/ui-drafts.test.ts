import test from 'node:test';
import assert from 'node:assert/strict';
import { UiDraftStore, UI_DRAFT_TTL_MS, containsSecretName } from '../ui-drafts';

const memory = () => { const m = new Map<string, unknown>(); return { m, get: async (k: string) => (m.has(k) ? structuredClone(m.get(k)) : null) as any, set: async (k: string, v: unknown) => { m.set(k, structuredClone(v)); }, remove: async (k: string) => { m.delete(k); }, subscribe: () => () => {} }; };

test('a saved form round-trips for the same scope', async () => {
  const s = new UiDraftStore(memory() as any);
  assert.equal(await s.save('send', 'wallet-a', { amount: '1.5', to: 'addr', memo: 'hi' }), true);
  assert.deepEqual(await s.load('send', 'wallet-a'), { amount: '1.5', to: 'addr', memo: 'hi' });
});
test('another wallet never sees the draft and the entry is deleted', async () => {
  const mem = memory(), s = new UiDraftStore(mem as any);
  await s.save('send', 'wallet-a', { amount: '1' });
  assert.equal(await s.load('send', 'wallet-b'), null);
  assert.equal(mem.m.has('smirk.ui-draft.v1:send'), false);
});
test('entries expire', async () => {
  let t = 1_000_000; const s = new UiDraftStore(memory() as any, () => t);
  await s.save('send', 'w', { a: 1 }); t += UI_DRAFT_TTL_MS + 1;
  assert.equal(await s.load('send', 'w'), null);
});
test('secrets are refused, by name and by nested key', async () => {
  const mem = memory(), s = new UiDraftStore(mem as any);
  assert.equal(await s.save('mnemonic', 'w', { a: 1 }), false);
  assert.equal(await s.save('form', 'w', { fields: { password: 'x' } }), false);
  assert.equal(await s.save('form', 'w', { seedPhrase: 'x' }), false);
  assert.equal(containsSecretName({ amount: '1' }), false);
  assert.equal([...mem.m.keys()].length, 0);
});
test('clear removes every draft (lock and wallet switch)', async () => {
  const mem = memory(), s = new UiDraftStore(mem as any);
  await s.save('a', 'w', { x: 1 }); await s.save('b', 'w2', { y: 2 });
  await s.clear();
  assert.equal(mem.m.size, 0);
});
test('oversized drafts are refused', async () => {
  const s = new UiDraftStore(memory() as any);
  assert.equal(await s.save('big', 'w', { text: 'x'.repeat(20000) }), false);
});
