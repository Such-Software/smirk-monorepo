import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { BasicSwapRelays, type RelayOptions } from '../relay';
import { BasicSwapRuntime } from '../runtime';
import type { BasicSwapSession, ConnectionStatus, Delivery } from '../session';

const options: RelayOptions = { enabled: true, network: 'regtest', urls: ['wss://relay.invalid/'] };
const NOW = 1_800_000_000;
const id = (): string => randomBytes(32).toString('hex');
function delivery(): Delivery {
  const eventId = id();
  return { eventId, bytes: [...new TextEncoder().encode(JSON.stringify({ id: eventId, kind: 4859,
    tags: [['t', 'bsx']], content: '' }))], deadline: String(NOW + 3600) };
}
class Socket extends EventTarget {
  readyState = 0;
  bufferedAmount = 0;
  sent: string[] = [];
  afterSend: (() => void) | undefined;
  send(value: string): void { if (this.readyState !== 1) throw new Error('Socket is closed.'); this.sent.push(value); this.afterSend?.(); }
  close(): void { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  open(): void { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  receive(value: unknown): void { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
}
function fixture(urls = options.urls) {
  const controller = new AbortController();
  let time = NOW * 1000;
  const sockets: Socket[] = [];
  const authority = { signal: controller.signal, assertCurrent() { if (controller.signal.aborted) throw new Error('Wallet is locked.'); } };
  const relays = new BasicSwapRelays(authority, { ...options, urls }, () => {
    const socket = new Socket(); sockets.push(socket); return socket;
  }, () => time);
  return { controller, authority, relays, sockets, clock: () => time, setTime(value: number) { time = value; } };
}

test('relay admission is closed by default and rejects implicit or credentialed destinations', () => {
  const authority = { signal: new AbortController().signal, assertCurrent() {} };
  let created = false;
  for (const value of [ { ...options, enabled: false }, { ...options, urls: [] },
    { ...options, urls: ['ws://relay.invalid/'] }, { ...options, urls: ['wss://relay.invalid/?auth=fixture'] },
    { ...options, urls: ['wss://relay.invalid/#fragment'] }, { ...options, urls: [options.urls[0]!, options.urls[0]!] } ]) {
    assert.throws(() => new BasicSwapRelays(authority, value, () => { created = true; return new Socket(); }));
  }
  assert.ok(!created);
});

test('receipt requires a publication on the same active socket and a strict positive OK', () => {
  const f = fixture(); const reserved = delivery();
  f.relays.tick(); const socket = f.sockets[0]!; socket.open();
  socket.receive(['OK', reserved.eventId, true, '']); assert.equal(f.relays.takeReceipt(), undefined);
  assert.equal(f.relays.publish(reserved), 1);
  assert.ok(socket.sent.at(-1) === '["EVENT",' + new TextDecoder().decode(new Uint8Array(reserved.bytes)) + ']');
  socket.receive(['OK', reserved.eventId, 'true', '']); assert.equal(f.relays.takeReceipt(), undefined);
  socket.receive(['OK', id(), true, '']); assert.equal(f.relays.takeReceipt(), undefined);
  socket.receive(['OK', reserved.eventId, true, {}]); assert.equal(f.relays.takeReceipt(), undefined);
  socket.receive(['OK', reserved.eventId, true, '']); assert.equal(f.relays.takeReceipt(), reserved.eventId);
  socket.receive(['OK', reserved.eventId, true, '']); assert.equal(f.relays.takeReceipt(), undefined);
  f.relays.close();
});

test('disconnect drops socket authority, reconnects with bounded backoff and never republishes implicitly', () => {
  const f = fixture(); const reserved = delivery();
  f.relays.tick(); const first = f.sockets[0]!; first.open(); f.relays.publish(reserved); first.close();
  first.receive(['OK', reserved.eventId, true, '']); assert.equal(f.relays.takeReceipt(), undefined);
  f.relays.tick(); assert.equal(f.sockets.length, 1);
  for (let attempt = 1; attempt < 5; attempt++) {
    f.setTime(f.clock() + 31_000); f.relays.tick();
    const next = f.sockets.at(-1)!; next.open();
    assert.ok(next.sent.every((frame) => JSON.parse(frame)[0] === 'REQ'));
    next.close();
  }
  const attempts = f.sockets.length;
  f.setTime(f.clock() + 60_000); f.relays.tick();
  assert.ok(f.relays.status().exhausted > 0 && f.sockets.length === attempts);
  f.relays.close();
});

test('lock between two configured sends suppresses the second relay', () => {
  const f = fixture(['wss://one.invalid/', 'wss://two.invalid/']);
  f.relays.tick(); f.sockets.forEach((socket) => socket.open());
  f.sockets[0]!.afterSend = () => f.controller.abort();
  f.relays.publish(delivery());
  assert.ok(f.sockets[1]!.sent.every((frame) => JSON.parse(frame)[0] !== 'EVENT'));
  assert.throws(() => f.relays.publish(delivery()));
});

test('expired reservations and buffered sockets are not sent', () => {
  const f = fixture(); f.relays.tick(); const socket = f.sockets[0]!; socket.open();
  const reserved = delivery(); f.setTime(Number(reserved.deadline) * 1000);
  assert.equal(f.relays.publish(reserved), 0);
  f.setTime(NOW * 1000); socket.bufferedAmount = 1024 * 1024;
  assert.equal(f.relays.publish(reserved), 0);
  assert.ok(socket.sent.every((frame) => JSON.parse(frame)[0] !== 'EVENT')); f.relays.close();
});

test('inbound candidates are bounded and invalid identifiers do not suppress later copies', () => {
  const f = fixture(); f.relays.tick(); const socket = f.sockets[0]!; socket.open();
  const candidate = JSON.parse(new TextDecoder().decode(new Uint8Array(delivery().bytes)));
  socket.receive(['EVENT', 'other-subscription', candidate]); assert.equal(f.relays.takeEvent(), undefined);
  socket.receive(['EVENT', 'smirk-bsx-regtest', candidate]);
  socket.receive(['EVENT', 'smirk-bsx-regtest', candidate]);
  assert.ok(f.relays.takeEvent() && f.relays.takeEvent());
  for (let n = 0; n < 1000; n++) socket.receive(['EVENT', 'smirk-bsx-regtest', candidate]);
  assert.ok(f.relays.status().queued <= 32);
  f.controller.abort(); assert.ok(f.relays.status().queued === 0);
});

function sessionFixture() {
  const f = fixture(); const reserved = delivery();
  const status: ConnectionStatus = { eventId: reserved.eventId, offerId: id(), attempts: 0,
    deadline: reserved.deadline, nextAttempt: String(NOW), relayAccepted: false, peerKey: null, isAck: false };
  let writes = 0; let failWrite = false; let lockAfterCommit = false; let rejectCandidate = false;
  const session = { ...f.authority, close() { f.controller.abort(); },
    async sessions() { return [{ ...status }]; },
    async nextDelivery() {
      writes += 1;
      if (failWrite) throw new Error('Checkpoint write failed.');
      status.attempts += 1; status.nextAttempt = String(NOW + 5);
      if (lockAfterCommit) f.controller.abort();
      return reserved;
    },
    async relayAccepted() { status.relayAccepted = true; },
    async acceptAck() {
      if (rejectCandidate) { const error = new Error('Candidate ACK rejected.'); error.name = 'BasicSwapRejected'; throw error; }
      status.peerKey = id();
    },
  } as unknown as BasicSwapSession;
  const runtime = new BasicSwapRuntime(session, options, f.clock, f.relays);
  return { ...f, reserved, status, runtime, writes: () => writes, failWrite() { failWrite = true; },
    lockAfterCommit() { lockAfterCommit = true; }, rejectCandidate(value: boolean) { rejectCandidate = value; } };
}

test('idle and disconnected scheduling do not consume persisted attempts', async () => {
  const f = sessionFixture();
  await f.runtime.step(); await f.runtime.step(); assert.equal(f.writes(), 0);
  f.sockets[0]!.open(); await f.runtime.step(); assert.equal(f.writes(), 1);
  await f.runtime.step(); assert.equal(f.writes(), 1); f.runtime.close();
});

for (const failure of ['write', 'lock'] as const) test(failure + ' after reservation admission prevents publication', async () => {
  const f = sessionFixture(); await f.runtime.step(); f.sockets[0]!.open();
  if (failure === 'write') f.failWrite(); else f.lockAfterCommit();
  await assert.rejects(f.runtime.step());
  assert.ok(f.writes() > 0 && f.runtime.status().closed);
  assert.ok(f.sockets[0]!.sent.every((frame) => JSON.parse(frame)[0] !== 'EVENT'));
});

test('relay acceptance cannot complete peer negotiation; malformed candidate preserves retries', async () => {
  const f = sessionFixture(); await f.runtime.step(); const socket = f.sockets[0]!; socket.open(); await f.runtime.step();
  socket.receive(['OK', f.reserved.eventId, true, '']); await f.runtime.step();
  assert.ok(f.status.relayAccepted && f.status.peerKey === null);
  const candidate = JSON.parse(new TextDecoder().decode(new Uint8Array(f.reserved.bytes)));
  f.rejectCandidate(true); socket.receive(['EVENT', 'smirk-bsx-regtest', candidate]); await f.runtime.step();
  assert.ok(!f.runtime.status().closed && f.status.peerKey === null);
  f.rejectCandidate(false); socket.receive(['EVENT', 'smirk-bsx-regtest', candidate]); await f.runtime.step();
  assert.ok(f.status.peerKey !== null); f.runtime.close();
});

test('overlapping ticks cannot duplicate reservations and backwards clock closes the scheduler', async () => {
  const f = sessionFixture(); await f.runtime.step(); f.sockets[0]!.open();
  await Promise.all([f.runtime.step(), f.runtime.step()]); assert.equal(f.writes(), 1);
  f.setTime((NOW - 1) * 1000); await assert.rejects(f.runtime.step()); assert.ok(f.runtime.status().closed);
});


test('sustained relay backpressure does not consume durable retry reservations', async () => {
  const f = sessionFixture(); await f.runtime.step(); const socket = f.sockets[0]!; socket.open();
  socket.bufferedAmount = 300_000;
  for (let n = 0; n < 10; n++) { f.setTime((NOW + n * 30) * 1000); await f.runtime.step(); }
  assert.ok(f.writes() === 0, 'Backpressure consumed a durable attempt before a send was possible.');
  socket.bufferedAmount = 0; f.setTime((NOW + 300) * 1000);
  await f.runtime.step(); assert.equal(f.writes(), 1); f.runtime.close();
});

test('detached preparation input leaves the scheduler available', async () => {
  const f = sessionFixture(); await f.runtime.step(); f.sockets[0]!.open();
  const detached = new Uint8Array(1); structuredClone(detached, { transfer: [detached.buffer] });
  await assert.rejects(f.runtime.prepare({ event: detached }));
  await f.runtime.step();
  assert.ok(f.writes() === 1 && !f.runtime.status().closed, 'Rejected input left the scheduler busy.');
  f.runtime.close();
});
