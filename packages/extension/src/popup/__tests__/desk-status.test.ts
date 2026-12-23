import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deskChannel, deskSnapshot, type DeskSnapshot} from '../desk-status';
import type {WalletSession} from '../types';

test('local status omits amounts, fails closed on stale or missing observations', () => {
  const now = Date.now();
  const session = {balances: {
    btc:{observedAt:now,amount:123n,address:'ignored'},
    ltc:{observedAt:now-121000}, wow:{observedAt:now,scanProgress:{}},
  }} as unknown as WalletSession;
  assert.deepEqual(deskSnapshot(session,false,true), {
    btc:'current',ltc:'unknown',wow:'scanning',xmr:'unknown',pending:false,review:true,
  });
  assert.equal(deskSnapshot({...session,lastRefreshFailed:true},false,false).btc,'unknown');
});

test('sharing requires opt-in, skips queued writes after lock and deletes after the active write', async () => {
  let release!: () => void;
  const block = new Promise<void>(resolve => {release=resolve;});
  const seen: (DeskSnapshot|null)[] = [];
  const channel = deskChannel(async snapshot => { seen.push(snapshot); await block; });
  const owner = new AbortController(), other = new AbortController();
  const snapshot = deskSnapshot(null,false,true);
  await channel.publish(owner.signal,()=>snapshot);
  channel.start(owner.signal);
  await channel.publish(other.signal,()=>snapshot);
  assert.deepEqual(seen,[]);
  const a = channel.publish(owner.signal,()=>snapshot);
  await Promise.resolve();
  const b = channel.publish(owner.signal,()=>snapshot);
  owner.abort();
  assert.equal(channel.active(owner.signal),false);
  assert.throws(()=>channel.start(owner.signal));
  release();
  await Promise.all([a,b]);
  await channel.publish(other.signal,()=>snapshot);
  assert.deepEqual(seen,[snapshot,null]);
  channel.start(other.signal);
  await channel.publish(other.signal,()=>snapshot);
  await channel.stop();
  assert.deepEqual(seen,[snapshot,null,snapshot,null]);
});
