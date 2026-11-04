import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DmChatLimiter, DmChatPolicyError, DmSendAttempt, chatTextSize, assertOutgoingChatText,
  boundedDmCiphertext, MAX_DM_CIPHERTEXT_BYTES } from '../chat-policy';
import { sendDm, fetchDmWraps, dmChatStatus } from '../dm';
import { initSmirkMessaging, messagingProvider, setMessagingProvider } from '../registry';
import { NostrMessagingProvider, wrapToDirectMessage } from '../nostr';
import type { MessagingProvider } from '../provider';
import { getPublicKey } from 'nostr-tools/pure';
import { npubEncode } from 'nostr-tools/nip19';
import { createRumor, createSeal } from 'nostr-tools/nip59';
import { wrapSealWithPow } from '../../nostr/pow-wrap';

const id = (n: number) => { const privateKey = new Uint8Array(32); privateKey[31] = n;
  const pubkeyHex = getPublicKey(privateKey); return { privateKey, pubkeyHex, npub: npubEncode(pubkeyHex), account: -1 }; };
const attempt = () => DmSendAttempt.create();
function fixture() {
  let now = 0;
  const limiter = new DmChatLimiter(() => now);
  const run = (a = attempt(), body = 'message', identity = 'alice') => limiter.run(identity, 'recipient', body, a, async () => 'sent');
  return { limiter, run, set: (n: number) => { now = n; }, advance: (n: number) => { now += n; } };
}
async function refused(p: Promise<unknown>): Promise<DmChatPolicyError> {
  try { await p; assert.fail('must refuse'); } catch (e) { assert.ok(e instanceof DmChatPolicyError); return e; }
}

test('Unicode scalar limit counts astral emoji once, combining and ZWJ components separately', () => {
  assert.deepEqual(chatTextSize('😀e\u0301👩‍💻'), { codePoints: 6, utf8Bytes: 18, valid: true });
  assertOutgoingChatText('😀'.repeat(480));
  assert.equal(chatTextSize('😀'.repeat(480)).utf8Bytes, 1920);
  assert.throws(() => assertOutgoingChatText('😀'.repeat(481)), DmChatPolicyError);
  assert.throws(() => assertOutgoingChatText('a'.repeat(481)), DmChatPolicyError);
  assert.throws(() => assertOutgoingChatText('\ud800'), DmChatPolicyError);
  assert.throws(() => assertOutgoingChatText('   '), DmChatPolicyError);
  assert.equal(chatTextSize('e\u0301').codePoints, 2, 'no normalization');
});

test('three-message burst, fractional refill and one-per-second recovery', async () => {
  const f = fixture(); await f.run(); await f.run(); await f.run();
  f.set(999); assert.equal(f.limiter.status('alice').available, 0);
  f.set(1000); await f.run(); assert.equal(f.limiter.status('alice').available, 0);
  f.set(2000); await f.run();
});

test('fresh overloads escalate to bounded temporary cooldowns, then quiet decays', async () => {
  const f = fixture();
  for (const duration of [2000, 4000, 8000, 16000, 30000, 30000]) {
    while (f.limiter.status('alice').available > 0) await f.run();
    const e = await refused(f.run()); assert.equal(e.retryAfterMs, duration);
    f.advance(duration); await f.run();
  }
  f.advance(5 * 60_000);
  while (f.limiter.status('alice').available > 0) await f.run();
  assert.equal((await refused(f.run())).retryAfterMs, 2000, 'quiet removes escalation');
});

test('repeated refused attempts during cooldown never extend or escalate it', async () => {
  const f = fixture(); await f.run(); await f.run(); await f.run();
  const a = attempt(); assert.equal((await refused(f.run(a))).retryAfterMs, 2000);
  f.advance(500);
  for (let n = 0; n < 20; n++) await refused(f.run(a));
  assert.equal(f.limiter.status('alice').retryAfterMs, 1500);
  f.advance(1500); await f.run(a);
  while (f.limiter.status('alice').available > 0) await f.run();
  assert.equal((await refused(f.run())).retryAfterMs, 4000);
});

test('transport failures do not add strikes or tokens on explicit same-draft retry', async () => {
  const f = fixture(); const a = attempt(); let calls = 0;
  const action = async () => { if (++calls === 1) throw new Error('offline'); return 'accepted'; };
  await assert.rejects(f.limiter.run('alice', 'recipient', 'same', a, action), /offline/);
  assert.equal(await f.limiter.run('alice', 'recipient', 'same', a, action), 'accepted');
  assert.equal(f.limiter.status('alice').available, 2);
  assert.equal(await f.limiter.run('alice', 'recipient', 'same', a, action), 'accepted');
  assert.equal(calls, 2, 'successful duplicate cannot republish');
});

test('concurrent duplicate attempts share one execution, different draft binding refuses', async () => {
  const f = fixture(); const a = attempt(); let release!: () => void; let calls = 0;
  const action = async () => { calls++; await new Promise<void>(r => { release = r; }); return 7; };
  const first = f.limiter.run('alice', 'peer', 'same', a, action);
  const second = f.limiter.run('alice', 'peer', 'same', a, action);
  await Promise.resolve(); release(); assert.deepEqual(await Promise.all([first, second]), [7, 7]);
  assert.equal(calls, 1);
  await assert.rejects(f.limiter.run('alice', 'different peer', 'same', a, action), DmChatPolicyError);
  await assert.rejects(f.limiter.run('alice', 'peer', 'changed text', a, action), DmChatPolicyError);
});

test('backwards clock cannot refill, end cooldown or make quiet decay early', async () => {
  const f = fixture(); f.set(10000); await f.run(); await f.run(); await f.run();
  await refused(f.run()); f.set(1); assert.equal(f.limiter.status('alice').retryAfterMs, 2000);
  await refused(f.run()); f.set(11999); assert.equal(f.limiter.status('alice').retryAfterMs, 1);
  f.set(12000); await f.run();
  f.set(Number.NaN); assert.throws(() => f.limiter.status('alice'), DmChatPolicyError);
});

test('active identity bookkeeping is bounded, quiet idle buckets may be collected', async () => {
  const f = fixture(); let blocked = false;
  for (let n = 0; n < 1000; n++) {
    try { await f.run(attempt(), 'message', 'identity' + n); } catch (e) {
      assert.ok(e instanceof DmChatPolicyError && e.code === 'capacity'); blocked = true; break;
    }
  }
  assert.equal(blocked, true);
  f.advance(60_000); await f.run(attempt(), 'message', 'new after quiet');
});

test('oversized input refuses before lookup, provider send, fetch or any signing', async () => {
  const previous = messagingProvider(); const previousFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw Error('network forbidden'); };
  setMessagingProvider({ queryDmRelayList: async () => { calls++; return []; }, sendDm: async () => { calls++; } } as unknown as MessagingProvider);
  try { await assert.rejects(sendDm(id(1), 'user@never.example', 'x'.repeat(481)), DmChatPolicyError); assert.equal(calls, 0); }
  finally { setMessagingProvider(previous); globalThis.fetch = previousFetch; }
});

test('real send entry rate-limits before lookup and deduplicates accepted attempts', async () => {
  const previous = messagingProvider(); let lookups = 0; let sends = 0;
  setMessagingProvider({ queryDmRelayList: async () => { lookups++; return []; }, sendDm: async () => { sends++; } } as unknown as MessagingProvider);
  initSmirkMessaging({ relayUrl: 'wss://inert.example' });
  try {
    const a = attempt(); const identity = id(2);
    await sendDm(identity, id(3).pubkeyHex, 'same', 0, undefined, { attempt: a });
    await sendDm(identity, id(3).pubkeyHex, 'same', 0, undefined, { attempt: a });
    await sendDm(identity, id(3).pubkeyHex, 'second'); await sendDm(identity, id(3).pubkeyHex, 'third');
    await assert.rejects(sendDm(identity, id(3).pubkeyHex, 'fourth'), DmChatPolicyError);
    assert.equal(lookups, 3); assert.equal(sends, 3);
  } finally { setMessagingProvider(previous); }
});

test('provider body guard blocks raw DM sends; publishWrap remains available during chat restrictions', async () => {
  let published = 0;
  const provider = new NostrMessagingProvider({ publish: (relays) => { published++; return relays.map(() => Promise.resolve('ok')); },
    querySync: async () => [], close() {}, subscribeMany() { throw Error('unused'); } });
  await assert.rejects(provider.sendDm({ identity: id(4), recipientPubkeyHex: id(5).pubkeyHex,
    text: 'x'.repeat(481), relays: ['wss://inert.example'] }), DmChatPolicyError);
  assert.equal(published, 0);
  const previous = messagingProvider(); setMessagingProvider(provider);
  initSmirkMessaging({ relayUrl: 'wss://inert.example' });
  try {
    for (const text of ['one', 'two', 'three']) await sendDm(id(4), id(5).pubkeyHex, text);
    await assert.rejects(sendDm(id(4), id(5).pubkeyHex, 'four'), DmChatPolicyError);
    assert.ok(dmChatStatus(id(4).pubkeyHex).retryAfterMs > 0);
    const before = published;
    await provider.publishWrap({ wrap: { kind: 1059, content: 'structured settlement payload' } as never, relays: ['wss://inert.example'] });
    assert.equal(published, before + 1);
  } finally { setMessagingProvider(previous); }
});

test('legacy longer received text stays complete; oversize ciphertext is refused before decrypt', () => {
  const a = id(6); const b = id(7); const text = 'legacy '.repeat(500);
  const wrap = wrapSealWithPow(createSeal(createRumor({ kind: 14, content: text, tags: [['p', b.pubkeyHex]] }, a.privateKey),
    a.privateKey, b.pubkeyHex), b.pubkeyHex, 0);
  assert.equal(wrapToDirectMessage(wrap, b.privateKey)?.text, text);
  assert.equal(wrapToDirectMessage({ pubkey: 'invalid', content: 'x'.repeat(MAX_DM_CIPHERTEXT_BYTES + 1) }, b.privateKey), null);
  assert.ok(boundedDmCiphertext('a'.repeat(MAX_DM_CIPHERTEXT_BYTES)));
  assert.ok(!boundedDmCiphertext('😀'.repeat(MAX_DM_CIPHERTEXT_BYTES / 2)));
});

test('chat poll filters oversized wraps without changing shared payment query results', async () => {
  const previous = messagingProvider();
  const wraps = [{ content: 'small' }, { content: 'x'.repeat(MAX_DM_CIPHERTEXT_BYTES + 1) }];
  const provider = new NostrMessagingProvider({ publish: () => [], querySync: async () => wraps as never,
    close() {}, subscribeMany() { throw Error('unused'); } });
  setMessagingProvider(provider);
  try { assert.equal((await provider.queryDmWraps({ pubkeyHex: id(1).pubkeyHex, relays: [] })).length, 2);
    assert.equal((await fetchDmWraps(id(1).pubkeyHex)).length, 1); }
  finally { setMessagingProvider(previous); }
});


test('maximum outgoing Unicode and escaped bodies plus reply/name tags fit default event budget', async () => {
  const a = id(8); const b = id(9); const events: { content: string }[] = [];
  const provider = new NostrMessagingProvider({ publish: (relays, event) => { events.push(event); return relays.map(() => Promise.resolve('ok')); },
    querySync: async () => [], close() {}, subscribeMany() { throw Error('unused'); } });
  const name = 'a'.repeat(244) + '@a.example';
  assert.equal(name.length, 254);
  for (const text of ['😀'.repeat(480), '\u0000'.repeat(480)]) {
    await provider.sendDm({ identity: a, recipientPubkeyHex: b.pubkeyHex, text, relays: ['wss://inert.example'],
      senderRelays: ['wss://inert.example'], senderNip05: name, replyToId: 'ab'.repeat(32) });
    assert.equal(wrapToDirectMessage(events.at(-2)! as never, b.privateKey)?.text, text);
  }
  for (const event of events) assert.ok(new TextEncoder().encode(JSON.stringify(event)).byteLength < 65536);
});


test('an admitted transport retry honors a later cooldown without adding a strike', async () => {
  const f = fixture(); const a = attempt();
  await assert.rejects(f.limiter.run('alice', 'recipient', 'message', a, async () => { throw Error('offline'); }));
  await f.run(); await f.run(); await refused(f.run());
  assert.equal((await refused(f.run(a))).retryAfterMs, 2000);
  f.advance(2000); await f.run(a);
  assert.equal(f.limiter.status('alice').available, 2, 'retry does not acquire another new-message token');
});


test('local status and counters cause no discovery or network calls', () => {
  const previous = messagingProvider(); const previousFetch = globalThis.fetch; let calls = 0;
  const forbidden = () => { calls++; throw Error('I/O forbidden'); };
  globalThis.fetch = forbidden;
  setMessagingProvider({ queryDmRelayList: forbidden, sendDm: forbidden } as unknown as MessagingProvider);
  try { assert.equal(dmChatStatus(id(10).pubkeyHex).retryAfterMs, 0);
    assert.equal(chatTextSize('😀').codePoints, 1); assert.equal(calls, 0); }
  finally { setMessagingProvider(previous); globalThis.fetch = previousFetch; }
});

test('scoped prebuilt wrap cannot publish after a late connection completes following abort', async () => {
  let release!: (relay: never) => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  let publishCalls = 0;
  let connectionSignal: AbortSignal | undefined;
  const provider = new NostrMessagingProvider({
    publish() { throw new Error('Unscoped publish must not run'); },
    querySync: async () => [], close() {}, subscribeMany() { throw new Error('unused'); },
    ensureRelay: (_url, options) => {
      connectionSignal = options?.abort; entered();
      return new Promise(resolve => { release = resolve; });
    },
  });
  const cancellation = new AbortController();
  const operation = provider.publishWrap({ wrap: { kind: 1059, content: 'public synthetic envelope' } as never,
    relays: ['wss://inert.example'], options: { signal: cancellation.signal, timeoutMs: 1000, maxResponseBytes: 1024 } });
  await waiting;
  cancellation.abort();
  await assert.rejects(operation);
  assert.ok(connectionSignal?.aborted);
  release({ connected: true, publish: async () => { publishCalls++; return 'ok'; } } as never);
  await Promise.resolve();
  assert.equal(publishCalls, 0);
});

test('scoped prebuilt wrap retires stalled acknowledgement without another dispatch', async () => {
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  let publishCalls = 0;
  let release!: (value: string) => void;
  const provider = new NostrMessagingProvider({
    publish() { throw new Error('Unscoped publish must not run'); },
    querySync: async () => [], close() {}, subscribeMany() { throw new Error('unused'); },
    ensureRelay: async () => ({ connected: true, publish: () => {
      publishCalls++; entered(); return new Promise(resolve => { release = resolve; });
    } }) as never,
  });
  const cancellation = new AbortController();
  const operation = provider.publishWrap({ wrap: { kind: 1059, content: 'public synthetic envelope' } as never,
    relays: ['wss://inert.example'], options: { signal: cancellation.signal, timeoutMs: 1000, maxResponseBytes: 1024 } });
  await waiting; cancellation.abort();
  await assert.rejects(operation);
  release('ok'); await Promise.resolve();
  assert.equal(publishCalls, 1);
});
