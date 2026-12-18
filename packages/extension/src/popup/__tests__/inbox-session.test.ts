import './_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { InboxTipItem } from '@smirk/ui';
import { InboxSession, checkedTips, TIP_CHECK_FAILED } from '../inbox-session';
import { advanceBackendGeneration, backendScope } from '../backend-generation';

const tip: InboxTipItem = { tipId: 'fixture', assetId: 'wow', amountAtomic: 1n, senderDisplay: null,
  fundingConfirmations: 4, confirmationsRequired: 4, createdAt: new Date().toISOString(), claimKey: 'invalid-fixture' };
const snapshot = (item: InboxTipItem): Awaited<ReturnType<Parameters<InboxSession['refresh']>[0]>> => [
  { items: [{ kind: 'pending_to_sign', relayId: 'fixture', slateId: 'fixture', counterpartyUserId: null,
    amountAtomic: 1n, slatepack: 'invalid', createdAt: item.createdAt, expiresAt: item.createdAt }], loading: false, error: null },
  { tips: [item], error: null },
];

for (const transition of ['wallet', 'backend', 'logout']) {
  test('a late refresh and a retained claim callback cannot cross a ' + transition + ' change', async () => {
    let wallet = 'first', updates = 0;
    const destination = backendScope({ getBaseUrl: () => 'https://fixture.invalid' });
    const first = new InboxSession(() => wallet === 'first' && destination.current(), () => { updates++; });
    await first.refresh(async () => snapshot(tip));
    first.assertClaim(tip);
    const delayed = Promise.withResolvers<void>();
    const work = first.refresh(async () => { await delayed.promise; return snapshot({ ...tip }); });
    const before = updates;
    if (transition === 'wallet') wallet = 'second';
    else if (transition === 'backend') advanceBackendGeneration();
    else first.retire();
    const next = new InboxSession(() => true, () => {});
    assert.throws(() => first.assertClaim(tip), /session changed/);
    assert.throws(() => first.claimed(tip.tipId, true), /session changed/);
    delayed.resolve();
    await work;
    assert.equal(updates, before);
    assert.deepEqual(next.grin.items, []);
    assert.deepEqual(next.tips.tips, []);
    await next.refresh(async () => snapshot({ ...tip }));
    assert.throws(() => next.assertClaim(tip), /Refresh/);
    assert.equal(next.tips.tips[0]?.confirming, undefined);
    first.retire();
    assert.deepEqual(first.tips.tips, []);
    assert.deepEqual(first.grin.items, []);
  });
}

test('a late poll cannot resurrect a completed tip or supersede a newer refresh', async () => {
  const session = new InboxSession(() => true, () => {});
  const delayed = Promise.withResolvers<void>();
  const first = session.refresh(async () => { await delayed.promise; return snapshot({ ...tip, tipId: 'older' }); });
  await session.refresh(async () => snapshot(tip));
  delayed.resolve();
  await first;
  session.assertClaim(tip);
  session.claimed(tip.tipId, true);
  await session.refresh(async () => snapshot(tip));
  assert.equal(session.tips.tips[0]?.confirming, true);
  session.claimed(tip.tipId, false);
  await session.refresh(async () => snapshot(tip));
  assert.deepEqual(session.tips.tips, []);
});

test('partial tip failures retain verified rows and distinguish missing records', async () => {
  const missing = Promise.resolve(null);
  assert.deepEqual(await checkedTips([missing]), { tips: [], error: null });
  const result = await checkedTips([Promise.resolve(tip), missing, Promise.reject(Error('offline'))]);
  assert.deepEqual(result, { tips: [tip], error: TIP_CHECK_FAILED });
});

test('a late public tip response cannot start a claim under a different backend', async t => {
  const { api } = await import('@smirk/core');
  const { walletKeystore } = await import('../singletons');
  const { claimPublicTip } = await import('../tip-claim-handler');
  const destination = backendScope({ getBaseUrl: () => 'https://fixture.invalid' });
  const owner = new InboxSession(destination.current, () => {});
  t.mock.method(walletKeystore, 'assertUnlockedWallet', () => {});
  const started = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<void>();
  t.mock.method(api, 'getPublicSocialTip', async () => {
    started.resolve();
    await delayed.promise;
    return { status: 404, error: 'missing' };
  });
  const claim = t.mock.method(api, 'claimSocialTip', async () => { throw Error('Unexpected claim'); });
  const wallet = { fingerprint: 'public-fixture' } as import('@smirk/core').UnlockedWallet;
  const work = claimPublicTip(wallet, 'user', tip.tipId, tip.claimKey!, undefined, undefined, owner);
  await started.promise;
  advanceBackendGeneration();
  delayed.resolve();
  await assert.rejects(work, /session changed/);
  assert.equal(claim.mock.callCount(), 0);
});
