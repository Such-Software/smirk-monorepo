/** Real IndexedDB/Web Locks qualification for the initiator store, without chain calls. */
import { test } from '../fixtures/private-test';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
let server: Server, base: string;
const broadcastProof = new Map<string, { digest: string; count: number }>();
test.beforeAll(async () => {
  const result = await build({ entryPoints: [resolve(root, 'packages/e2e/fixtures/grin-session.ts')],
    write: false, bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
    alias: {
      '@smirk/core/internal/wallet-authority': resolve(root, 'packages/core/src/internal/wallet-authority.ts'),
      ...Object.fromEntries(['core', 'assets', 'wasm', 'ui', 'dapp-browser']
        .map(name => [`@smirk/${name}`, resolve(root, `packages/${name}/src/index.ts`)])),
    },
  });
  const bundle = result.outputFiles[0]!.text;
  server = createServer((request, response) => {
    if (request.method === 'POST' && request.url?.endsWith('/grin/broadcast')) {
      let body = '', oversized = false;
      request.on('data', chunk => { body += chunk; if (body.length > 64 * 1024) { oversized = true; request.destroy(); } });
      request.on('end', () => {
        if (oversized) return;
        const value = JSON.parse(body) as { tx?: { synthetic_id?: string } }, id = value.tx?.synthetic_id;
        if (!id || !/^[0-9a-f-]{36}$/.test(id)) { response.statusCode = 400; response.end(); return; }
        const prior = broadcastProof.get(id);
        broadcastProof.set(id, { digest: createHash('sha256').update(body).digest('hex'), count: (prior?.count ?? 0) + 1 });
        response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ success: true }));
      });
    } else if (request.url?.startsWith('/broadcast-proof/')) {
      response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(broadcastProof.get(request.url.slice('/broadcast-proof/'.length)) ?? null));
    } else if (request.url === '/fixture.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle); }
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

test('native v1 migration retains more than 256 historical records and enumerates only active reservations', async ({ page }) => {
  await load(page);
  expect(await call(page, 'migrationHistory')).toEqual({ upgraded: true, historyUnchanged: true, onlyActive: true, namedHistoryRetained: true });
});
test('native over-capacity migration permits exact observation-only named retirement before selection resumes', async ({ page }) => {
  await load(page);
  expect(await call(page, 'capacityRecovery')).toEqual({ capacityRefused: true, namedRetiredWithoutSelection: true,
    selectionRecovered: true, firstBindRefused: true, originalRetained: true, phaseUnchanged: true });
});
test('an enrolled owner missing its native manifest refuses without losing named history', async ({ page }) => {
  await load(page);
  expect(await call(page, 'missingManifest')).toEqual({ refused: true, namedReadRetained: true });
});
test('competing native windows cannot allocate one input to two exchange identities', async ({ page, context }) => {
  await load(page); const second = await context.newPage(); await load(second, false);
  const results = await Promise.all([call<{ created: boolean; refused: boolean }>(page, 'competingReservation'),
    call<{ created: boolean; refused: boolean }>(second, 'competingReservation')]);
  expect(results.filter(result => result.created)).toHaveLength(1);
  expect(results.filter(result => result.refused)).toHaveLength(1);
  expect(await call(page, 'reservationCount')).toBe(2);
});
test('native migration authenticates late cancelled history beyond the old total-history cap', async ({ page }) => {
  await load(page); expect(await call(page, 'corruptLateMigration')).toEqual({ refused: true });
});

test('native manifest-write failure atomically aborts the new history record and its input reservation', async ({ page }) => {
  await load(page);
  expect(await call(page, 'abortMembership')).toEqual({ injected: true, nativeAbort: true, refused: true, recordAbsent: true, authorityUnchanged: true });
});

test('durable cancellation survives a Chrome cleanup interruption and exact cache recovery preserves conservative guards', async ({ page }) => {
  await load(page);
  expect(await call(page, 'cancelledCacheInterruption')).toEqual({ interrupted: true, durableCancelled: true, cacheHeldAcrossInterruption: true,
    exactCacheCleaned: true, childIndexPreserved: true, idempotent: true, broadcastKept: true, mismatchRefused: true });
});

test('ready authority refuses named prior-binding mismatches and never recreates a missing active record', async ({ page }) => {
  await load(page);
  expect(await call(page, 'priorMembershipRefusal')).toEqual({ bindRefused: true, retireRefused: true, ghostCreateRefused: true, misplacedReadRefused: true,
    noNewRecord: true, priorRecordNotAdvanced: true, manifestUnchanged: true });
});

test('over-capacity migration permits only exact no-new-nonce named cancellation and restarts its building checkpoint', async ({ page }) => {
  await load(page);
  expect(await call(page, 'capacityNamedCancellation')).toEqual({ capacityRefused: true, staleRefused: true, legacyRefused: true,
    refusedRecordUnchanged: true, cancelledWithoutSelection: true, checkpointStillBuilding: true, selectionRecovered: true,
    originalRetained: true, exactRetry: true });
});

test('blocked migration permits only cached exposure and exact-byte retry/result with fresh custody and unchanged projection', async ({ page }) => {
  await load(page);
  expect(await call(page, 'buildingCachedRecovery')).toEqual({ selectionBlocked: true, producerTransitionsRefused: true,
    cachedExposure: true, exactPostBodies: true, exactSignedBytes: true, checkpointPreserved: true,
    staleRevisionRefused: true, wrongRouteRefused: true, staleCustodyRefused: true, noProducerCalls: true });
});
test('building checkpoint refuses mismatched and missing visited membership for named observation or exposure', async ({ page }) => {
  await load(page);
  expect(await call(page, 'buildingCheckpointRefusals')).toEqual({ observationRefused: true, exposureRefused: true,
    missingVisitedRefused: true, recordUnchanged: true, checkpointNotHealed: true });
});
test('cached recovery abort and postcommit revocation retain exact signed history and unresolved input authority', async ({ page }) => {
  await load(page);
  expect(await call(page, 'buildingRecoveryFaults')).toEqual({ aborted: true, noIntentAfterAbort: true,
    postcommitRevocationUnknown: true, intentRetained: true, exactSignedBytes: true, selectionStillBlocked: true, noPostAcknowledgement: true });
});
