import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access, rm } from 'node:fs/promises';
import { admit, allowedRequest, bounded, withProfile } from './basicswap-protocol-storage.mjs';

test('runner requires both engines and refuses headed, partial and debug overrides', () => {
  for (const engine of ['chromium', 'firefox']) assert.ok(admit([], {}).includes(engine));
  for (const args of [['--headed'], ['--browsers', 'chromium'], ['PRIVATE_CANARY']]) assert.throws(() => admit(args, {}));
  for (const key of ['PWDEBUG', 'DEBUG', 'NODE_OPTIONS', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH']) {
    assert.throws(() => admit([], { [key]: 'PRIVATE_CANARY' }), (error) => !error.message.includes('PRIVATE_CANARY'));
  }
});

test('fixture request policy denies other origins, query credentials and unlisted paths', () => {
  const origin = 'http://127.0.0.1:12345';
  for (const path of ['/', '/fixture.js', '/worker.js']) assert.equal(allowedRequest(origin + path, origin), true);
  for (const url of ['https://example.test/', origin + '/unlisted', origin + '/?token=PRIVATE_CANARY',
    'http://user:PRIVATE_CANARY@127.0.0.1:12345/', 'file:///tmp/a', 'http://127.0.0.1:54321/']) {
    assert.equal(allowedRequest(url, origin), false);
  }
});

test('deadline and rejection cannot produce a successful fixture result', async () => {
  await assert.rejects(bounded(new Promise(() => {}), 'fixture', 10), /deadline/);
  await assert.rejects(bounded(Promise.reject(new Error('refused')), 'fixture'), /refused/);
  assert.equal(await bounded(Promise.resolve(1), 'fixture'), 1);
});

test('owned disposable profile and contexts are closed on restart and failure', async () => {
  let path; const contexts = [];
  const engine = { async launchPersistentContext(profile, options) {
    path = profile; assert.equal(options.headless, true); assert.equal(options.serviceWorkers, 'block');
    const context = { closed: false, setDefaultTimeout() {}, async close() { this.closed = true; } };
    contexts.push(context); return context;
  } };
  await assert.rejects(withProfile(engine, async (_context, restart) => { await restart(); throw new Error('fixture refusal'); }));
  assert.ok(contexts.every((c) => c.closed)); await assert.rejects(access(path));
});

test('a hanging close has a finite refusal and preserves its uncertain profile', async () => {
  let path;
  const engine = { async launchPersistentContext(profile) {
    path = profile; return { setDefaultTimeout() {}, close() { return new Promise(() => {}); } };
  } };
  try {
    await assert.rejects(withProfile(engine, async () => {}, 10), /cleanup unknown.*deadline/);
    await access(path);
  } finally { if (path) await rm(path, { recursive: true, force: true }); }
});
