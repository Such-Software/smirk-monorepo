import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { publicPageInitScript } from './public-auth-page.mjs';
import { PUBLIC_AUTH } from './public-auth-policy.mjs';

function page(storage = new Map()) {
  const messages = [], handlers = new Map(), sent = [], requests = [], fetches = [], guardEvents = [];
  class XMLHttpRequest {
    open(method) { if (method === 'INVALID()') throw new Error('Invalid method fixture.'); }
    send(body) { requests.push(body); }
  }
  const window = { __publicAuthGuardEvent: kind => { guardEvents.push(kind); return Promise.resolve(); }, location: { origin: PUBLIC_AUTH.origin, href: PUBLIC_AUTH.origin + '/' }, XMLHttpRequest, fetch: async (...args) => { fetches.push(args); return {}; }, addEventListener: (kind, handler, capture) => { if (kind === 'message') messages.push({ handler, capture }); } };
  const sessionStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  const context = vm.createContext({ window, sessionStorage, navigator: { serviceWorker: { register() {} } }, Date, Error, Object, Array, Number, Math, URL, WeakMap });
  vm.runInContext(publicPageInitScript(), context);
  let options;
  window.io = input => { options = input; return { on: (event, handler) => handlers.set(event, handler), emit: (...args) => sent.push(args) }; };
  const socket = window.io({ autoConnect: false });
  return { window, socket, sent, options, handlers, messages, requests, fetches, guardEvents, storage };
}

test('page guard forces polling and refuses queue/payment/provider operations before transport', () => {
  const p = page();
  assert.deepEqual(Array.from(p.options.transports), ['polling']); assert.equal(p.options.upgrade, false);
  p.socket.emit('identity:get'); assert.equal(p.sent[0][0], 'identity:get');
  assert.throws(() => p.socket.emit('match_queue', { economy: 'free' }));
  assert.equal(p.sent.some(([name]) => name === 'match_queue'), false);
  const message = p.messages[0]; assert.equal(message.capture, true);
  let blocked = false;
  message.handler({ source: p.window, origin: PUBLIC_AUTH.origin, data: { type: 'SMIRK_REQUEST', v: 1, id: 1, method: 'requestPayment', params: {} }, stopImmediatePropagation: () => { blocked = true; } });
  assert.equal(blocked, true); assert.equal(p.window.__publicAuthFacts.unsafe, true);
});

test('disconnect/reconnect withdraws consent and unexpected money state remains sticky', () => {
  const p = page(), state = p.window.__publicAuthFacts;
  state.armUntil = Date.now() + 10000; state.mode = true; state.connected = true;
  p.handlers.get('connect')();
  p.handlers.get('disconnect')(); assert.equal(state.armUntil, 0); assert.equal(state.mode, false);
  p.handlers.get('connect')(); assert.equal(state.connected, false); assert.equal(state.mode, false);
  assert.equal(state.unsafe, true);
  p.handlers.get('payment_created')(); assert.equal(state.unsafe, true);
  p.handlers.get('connect')(); assert.equal(state.unsafe, true);
  assert.throws(() => new p.window.WebSocket('wss://play.wowne.ro/socket.io/'));
});

test('polling bearer and event validation stays inside the page before XHR send', () => {
  const p = page();
  const allowed = new p.window.XMLHttpRequest(); allowed.open('POST', '/socket.io/?EIO=4&transport=polling');
  allowed.send('40{"resumeToken":"synthetic-page-only"}');
  const blocked = new p.window.XMLHttpRequest(); blocked.open('POST', '/socket.io/?EIO=4&transport=polling');
  assert.throws(() => blocked.send('42["buy_credits",{}]'));
  assert.equal(p.window.__publicAuthFacts.unsafe, true);
});


test('XHR polling POST casing cannot bypass page-local body inspection', () => {
  for (const method of ['POST', 'post', 'pOsT']) {
    const p = page(), xhr = new p.window.XMLHttpRequest();
    xhr.open(method, '/socket.io/?EIO=4&transport=polling');
    xhr.send('42["identity:get"]');
    assert.equal(p.requests.length, 1);
    assert.throws(() => xhr.send('42["buy_credits",{}]'));
    assert.equal(p.requests.length, 1);
    assert.equal(p.window.__publicAuthFacts.unsafe, true);
  }
});

test('fetch polling POST casing and Request bodies remain inspected before transport', async () => {
  for (const method of ['POST', 'post', 'pOsT']) {
    const p = page(), url = '/socket.io/?EIO=4&transport=polling';
    await p.window.fetch(url, { method, body: '42["identity:get"]' });
    assert.equal(p.fetches.length, 1);
    await assert.rejects(p.window.fetch(url, { method, body: '42["buy_credits",{}]' }));
    assert.equal(p.fetches.length, 1);
    assert.equal(p.window.__publicAuthFacts.unsafe, true);
    const q = page();
    await assert.rejects(q.window.fetch({ url: PUBLIC_AUTH.origin + url, method,
      clone: () => ({ text: async () => '42["buy_credits",{}]' }) }));
    assert.equal(q.fetches.length, 0);
  }
});

test('invalid method inputs refuse and unsuccessful XHR open retains the actual previous request guard', async () => {
  const p = page(), xhr = new p.window.XMLHttpRequest();
  xhr.open('post', '/socket.io/?EIO=4&transport=polling');
  assert.throws(() => xhr.open('INVALID()', '/tavern'));
  assert.throws(() => xhr.send('42["buy_credits",{}]'));
  assert.equal(p.requests.length, 0);
  const q = page(), unknown = new q.window.XMLHttpRequest();
  assert.throws(() => unknown.open({}, '/socket.io/'));
  await assert.rejects(q.window.fetch('/socket.io/', { method: {} }));
  assert.equal(q.fetches.length, 0);
  assert.equal(q.window.__publicAuthFacts.unsafe, true);
});


test('guard readiness is announced only after hook installation and a policy failure survives a new document', () => {
  const storage = new Map(), initial = page(storage);
  assert.equal(initial.window.__publicAuthFacts.installComplete, true);
  assert.equal(initial.window.__publicAuthFacts.pollingGuard, true);
  assert.deepEqual(initial.guardEvents, ['READY']);
  assert.throws(() => initial.socket.emit('buy_credits', {}));
  assert.equal(storage.get('__smirk_public_auth_unsafe'), '1');
  const renewed = page(storage);
  assert.equal(renewed.window.__publicAuthFacts.unsafe, true);
  assert.deepEqual(renewed.guardEvents, ['UNSAFE']);
  renewed.handlers.get('connect')();
  assert.equal(renewed.window.__publicAuthFacts.unsafe, true);
});

test('only the first socket connection in a document is admissible', () => {
  const p = page();
  p.handlers.get('connect')();
  p.handlers.get('connect')();
  assert.equal(p.window.__publicAuthFacts.unsafe, true);
  assert.equal(p.storage.get('__smirk_public_auth_unsafe'), '1');
  assert.deepEqual(p.guardEvents, ['READY', 'CONNECT', 'UNSAFE']);
});


test('unavailable persistent safety storage never produces a safe document', () => {
  for (const storage of [
    { get() { throw new Error('private storage failure'); }, set() {}, delete() {} },
    { get() { return undefined; }, set() { throw new Error('private storage failure'); }, delete() {} },
  ]) {
    const p = page(storage);
    assert.equal(p.window.__publicAuthFacts.unsafe, true);
    assert.deepEqual(p.guardEvents, ['UNSAFE']);
  }
});
