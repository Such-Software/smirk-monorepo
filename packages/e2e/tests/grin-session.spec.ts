/** Real IndexedDB/Web Locks qualification for the initiator store, without chain calls. */
import { test } from '../fixtures/private-test';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
let server: Server, base: string;
test.beforeAll(async () => {
  const result = await build({ entryPoints: [resolve(root, 'packages/e2e/fixtures/grin-session.ts')],
    write: false, bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
    alias: Object.fromEntries(['core', 'assets', 'wasm', 'ui', 'dapp-browser']
      .map(name => [`@smirk/${name}`, resolve(root, `packages/${name}/src/index.ts`)])),
  });
  const bundle = result.outputFiles[0]!.text;
  server = createServer((request, response) => {
    if (request.url === '/fixture.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle); }
    else if (request.url === '/') { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>Fundless Grin session fixture</title>'); }
    else { response.statusCode = 404; response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback browser fixture unavailable');
  base = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => { if (server) await new Promise<void>(resolve => server.close(() => resolve())); });
async function call<T = unknown>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(async ({ method, args }) => {
    const fixture = (globalThis as unknown as { grinSessionFixture: Record<string, (...args: unknown[]) => unknown> }).grinSessionFixture;
    return await fixture[method]!(...args);
  }, { method, args }) as Promise<T>;
}
async function load(page: Page, create = true, invoice = false) {
  await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.goto(base);
  await page.addScriptTag({ type: 'module', url: `${base}/fixture.js` });
  await page.waitForFunction(() => Object.hasOwn(globalThis, 'grinSessionFixture'));
  expect(await call(page, 'boot', create, invoice)).toBe(true);
}
for (const invoice of [false, true]) {
  test(`${invoice ? 'invoice' : 'send'} initiator retains exact signed artifacts and suppresses duplicate submission intent`, async ({ page }) => {
    await load(page, true, invoice);
    expect(await call(page, 'lifecycle')).toEqual({ sameResponseRetry: true, originalRetained: true, unsignedRefused: true,
      signedBeforeIntent: true, exactBytesAndJson: true, firstIntent: true, duplicateSuppressed: true,
      sameAttempt: true, unknownRetained: true, initiatorOnly: true });
  });
}
test('actual wallets sharing a slate identifier retain separate native IDB records', async ({ page }) => {
  await load(page);
  expect(await call(page, 'namespaces')).toEqual({ differentNamespaces: true, sameSlateId: true, isolated: true, foreignRefRefused: true });
});
test('competing tabs bind exactly one of two different responses', async ({ page, context }) => {
  await load(page);
  const second = await context.newPage(); await load(second, false);
  const results = await Promise.all([call<{ bound: boolean; refused: boolean }>(page, 'raceResponse'),
    call<{ bound: boolean; refused: boolean }>(second, 'raceResponse')]);
  expect(results.filter(result => result.bound)).toHaveLength(1);
  expect(results.filter(result => result.refused)).toHaveLength(1);
  expect(await call(page, 'summary')).toEqual({ bound: true, responsePresent: true, originalPresent: true });
});
test('native mutation commit followed by readback abort reports unknown and retains the record', async ({ page }) => {
  await load(page);
  expect(await call(page, 'readbackFailure')).toEqual({ committed: true, aborted: true, unknown: true, retained: true });
});
test('wallet lock after native commit but before its callback reports unknown and fresh unlock rereads it', async ({ page }) => {
  await load(page);
  expect(await call(page, 'lockAfterCommit')).toEqual({ nativeCommitted: true, locked: true, unknown: true, freshUnlockRetained: true });
});
test('native request error retains close and cross-tab Web Lock until native abort completes', async ({ page, context }) => {
  await load(page);
  const second = await context.newPage(); await load(second, false);
  expect(await call(page, 'beginDelayedError')).toEqual({ requestError: true, abortRequested: true,
    closePending: true, mutationPending: true, nativeAbortPending: true });
  expect(await call(second, 'queueLock')).toBe(true);
  await expect.poll(() => call(second, 'lockState')).toEqual({ acquired: false, held: true, pending: true });
  expect(await call(page, 'delayedPending')).toEqual({ closePending: true, mutationPending: true, nativeAbortPending: true });
  const finished = await call<{ refused: boolean; closed: boolean; nativeAbortSeen: boolean }>(page, 'finishDelayedError');
  expect(finished.refused).toBe(true);
  expect(finished.closed).toBe(true);
  expect(finished.nativeAbortSeen).toBe(true);
  expect(await call(second, 'finishLock')).toBe(true);
  expect(await call(second, 'summary')).toEqual({ bound: false, responsePresent: false, originalPresent: true });
});
