/** Controller integration against loopback API doubles, not a chain or released wallet. */
import { test } from '../fixtures/private-test';
import { noteStep } from '../fixtures/failure-context';
import { expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, writeFile, mkdir, rm, chmod } from 'node:fs/promises';
import { dirname, resolve, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

type Ref = { namespace: string; slateId: string };
type Summary = { sessionRef: Ref; phase: string; amount: number; fee: number; armored: string; kernelExcessHex?: string };
type Quote = Summary & { quoteId: string };
type Output = { path: number[]; amount: number; commitment_hex: string; proof_hex: string };
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
let server: Server, base = '', fixtureRoot = '', extension = '';
const outputs = new Map<string, Output>();
const posts: { route: string; digest: string }[] = [];
const relayResponses: { route: string; digest: string }[] = [];
let dropNext = false, unexpected = 0, cleanupUnknown = false, scanCalls = 0;
let holdBroadcast = false, broadcastEntered: (() => void) | undefined, releaseBroadcast: (() => void) | undefined;
let holdHeight = false, heightEntered: (() => void) | undefined, releaseHeight: (() => void) | undefined;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function finishBroadcastResponse() { releaseBroadcast?.(); }
function json(response: import('node:http').ServerResponse, value: unknown, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); response.end(JSON.stringify(value));
}
test.beforeAll(async () => {
  // Refuse missing generated inputs before bundling or opening any browser.
  const wasm = await readFile(resolve(root, 'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm'));
  const bundled = await build({ absWorkingDir: root, entryPoints: [resolve(root, 'packages/e2e/fixtures/grin-ceremony.ts')],
    write: false, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', metafile: true });
  const inputs = Object.keys(bundled.metafile!.inputs).map(path => resolve(root, path));
  if (inputs.some(path => /[/\\]packages[/\\](core|wasm)[/\\](src|dist)[/\\]/.test(path)
    && (!path.startsWith(root + sep) || /[/\\]packages[/\\](core|wasm)[/\\]src[/\\]/.test(path))))
    throw new Error('Grin ceremony requires current compiled core and WASM package authority');
  const critical = ['packages/core/dist/keystore.js', 'packages/core/dist/api/client.js', 'packages/core/dist/chain/registry.js',
    'packages/core/dist/payments/slatepack-channel.js', 'packages/core/dist/payments/grin-session-store.js',
    'packages/core/dist/state/session-state.js', 'packages/core/dist/internal/wallet-authority.js', 'packages/wasm/dist/index.js'];
  const packageInputs = [];
  for (const path of critical) {
    const absolute = resolve(root, path);
    if (!inputs.includes(absolute)) throw new Error('Compiled Grin authority input is absent');
    packageInputs.push({ path: absolute, sha256: digest(await readFile(absolute, 'utf8')) });
  }
  if (process.env.GRIN_CEREMONY_EVIDENCE_DIR) {
    await mkdir(process.env.GRIN_CEREMONY_EVIDENCE_DIR, { recursive: true });
    await writeFile(resolve(process.env.GRIN_CEREMONY_EVIDENCE_DIR, 'browser-compiled-authority.json'), JSON.stringify({
      compiledPackages: true, aliases: false, currentWorktree: root, inputs: packageInputs,
      bundleSha256: createHash('sha256').update(bundled.outputFiles[0]!.contents).digest('hex'),
      wasmSha256: createHash('sha256').update(wasm).digest('hex'),
    }, null, 2));
  }
  fixtureRoot = await mkdtemp(join(tmpdir(), 'smirk-grin-ceremony-')); await chmod(fixtureRoot, 0o700);
  extension = join(fixtureRoot, 'extension'); await mkdir(extension, { mode: 0o700 });
  await Promise.all([
    writeFile(join(extension, 'fixture.js'), bundled.outputFiles[0]!.contents),
    writeFile(join(extension, 'smirk_wasm_bg.wasm'), wasm),
    writeFile(join(extension, 'fixture.html'), '<!doctype html><title>Fundless Grin controller</title><script type="module" src="fixture.js"></script>'),
    writeFile(join(extension, 'background.js'), 'chrome.runtime.onInstalled.addListener(() => {});'),
    writeFile(join(extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Fundless Grin controller fixture', version: '1.0.0',
      permissions: ['storage'], host_permissions: ['http://127.0.0.1/*'], background: { service_worker: 'background.js' },
      content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; connect-src 'self' http://127.0.0.1:*" } })),
  ]);
  server = createServer((request, response) => { void (async () => {
    if (request.method === 'OPTIONS') { response.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization', 'access-control-allow-methods': 'GET, POST' }); response.end(); return; }
    const match = /^\/(default|community)\/api\/v1(\/.*)$/.exec(request.url ?? '');
    if (!match) { unexpected++; json(response, { error: 'Unlisted fixture route' }, 404); return; }
    const route = match[1]!, path = match[2]!;
    let body = ''; for await (const chunk of request) { body += chunk; if (body.length > 2 * 1024 * 1024) throw new Error('Fixture request bound exceeded'); }
    const data = body ? JSON.parse(body) as Record<string, unknown> : {};
    if (path === '/fixture/seed') {
      if (typeof data.rewindHash !== 'string' || !/^[0-9a-f]{64}$/.test(data.rewindHash)) throw new Error('Fixture view credential malformed');
      outputs.set(route + ':' + data.rewindHash, data.output as Output); json(response, { seeded: true }); return;
    }
    if (path === '/capabilities') { json(response, { version: 'synthetic-contract', contract_version: 1,
      chains: { grin: { enabled: true, network: 'mainnet' } }, features: { grin_relay: true },
      restore: { policy: 'unlimited', max_depth_days: null, pow_free_days: 0, pow_days_per_bit: 0, pow_max_bits: 0 } }); return; }
    if (path === '/wallet/heights') {
      if (holdHeight) { holdHeight = false; const gate = new Promise<void>(resolve => { releaseHeight = resolve; }); heightEntered?.(); await gate; }
      json(response, { grin: 5000, btc: null, ltc: null, xmr: null, wow: null }); return; }
    if (path === '/wallet/grin/scan') {
      scanCalls++;
      const output = outputs.get(route + ':' + String(data.rewind_hash));
      json(response, { outputs: output ? [{ commit: output.commitment_hex, value: output.amount, height: 100,
        mmr_index: 1, is_coinbase: false, lock_height: 100, key_id: null, n_child: null }] : [],
        total_balance: output?.amount ?? 0, last_pmmr_index: 1, scanned_height: 5000, blockchain_height: 5000 }); return;
    }
    if (path === '/wallet/grin/relay/respond') {
      if (typeof data.slate_id !== 'string' || typeof data.response_slatepack !== 'string') throw new Error('Fixture reply absent');
      relayResponses.push({ route, digest: digest(body) }); json(response, { success: true }); return;
    }
    if (path === '/wallet/grin/broadcast') {
      if (!data.tx || typeof data.tx !== 'object') throw new Error('Fixture transaction absent');
      posts.push({ route, digest: digest(body) });
      if (holdBroadcast) {
        holdBroadcast = false;
        response.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
        response.flushHeaders(); response.write('{"success":');
        releaseBroadcast = () => response.end('true}'); broadcastEntered?.(); return;
      }
      if (dropNext) {
        dropNext = false;
        // Drop after response headers so Chromium cannot transparently replay a stale connection.
        response.writeHead(200, { 'content-type': 'application/json', 'content-length': '100', 'access-control-allow-origin': '*' });
        response.flushHeaders(); response.write('{');
        setTimeout(() => response.destroy(), 10); return;
      }
      json(response, { success: true }); return;
    }
    unexpected++; json(response, { error: 'Unlisted fixture route' }, 404);
  })().catch(() => { unexpected++; if (!response.headersSent) json(response, { error: 'Fixture request refused' }, 400); else response.destroy(); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Loopback fixture unavailable');
  base = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (cleanupUnknown) throw new Error('Grin fixture browser cleanup is incomplete; private profiles retained');
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});
async function call<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  const result = await page.evaluate(async ({ method, args }) => {
    const fixture = (globalThis as unknown as { grinCeremonyFixture: Record<string, (...args: unknown[]) => unknown> }).grinCeremonyFixture;
    try { return { ok: true, value: await fixture[method]!(...args) }; }
    catch (error) {
      const names = new Set(['Error', 'TypeError', 'GrinSessionRefusal', 'WalletLockedError', 'DOMException']);
      const causes = new Set(['arguments', 'wallet_changed', 'wallet_identity', 'authentication', 'schema', 'phase', 'response_changed', 'revision', 'unsupported', 'busy', 'storage', 'closed', 'outcome_unknown', 'legacy_preserved']);
      const value = error as { name?: string; cause?: string; message?: string };
      const message = typeof value?.message === 'string' ? value.message : typeof error === 'string' ? error : '';
      const category = message.startsWith('No spendable Grin outputs') ? 'no_spendable_outputs'
        : message.startsWith('Failed to scan Grin outputs:') ? 'scan_refused'
        : message.includes('is not a function') ? 'missing_callable' : 'other';
      return { ok: false, safe: { method, phase: method === 'boot' ? fixture.currentPhase!() : method,
        class: value?.name && names.has(value.name) ? value.name : typeof error,
        cause: value?.cause && causes.has(value.cause) ? value.cause : category } };
    }
  }, { method, args });
  if (!result.ok) {
    const operations: Record<string, string> = { boot: 'wallet boot', startSend: 'send start', startInvoice: 'invoice start',
      answerSend: 'send reply', quoteInvoice: 'invoice quote', answerInvoice: 'invoice reply', finalize: 'finalize',
      reopen: 'wallet reopen', retry: 'exact retry', noNewInputReuse: 'new selection', pauseInvoiceHold: 'hold pause' };
    const reasons: Record<string, string> = { arguments: 'argument refusal', schema: 'schema refusal', storage: 'storage refusal',
      wallet_changed: 'wallet changed', wallet_identity: 'wallet identity', unsupported: 'unsupported operation', busy: 'selection busy',
      phase: 'phase refusal', outcome_unknown: 'commit unknown', missing_callable: 'missing callable',
      no_spendable_outputs: 'no spendable outputs', scan_refused: 'scan refusal' };
    noteStep(`${operations[method] ?? 'controller'} ${reasons[result.safe?.cause ?? ''] ?? 'operation refused'}`);
    throw new Error('Grin controller fixture operation refused; values withheld');
  }
  return result.value as T;
}

async function actor(label: string, existing?: { profile: string; extensionId: string; password: string }): Promise<{ context: BrowserContext; page: Page; address: string; profile: string; extensionId: string; label: string }> {
  const profile = existing?.profile ?? await mkdtemp(join(fixtureRoot, 'profile-'));
  const context = await chromium.launchPersistentContext(profile, { headless: true, channel: 'chromium',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-first-run', '--disable-background-networking'] });
  try {
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.protocol === 'chrome-extension:' || url.origin === base ? route.continue() : route.abort();
    });
    const id = existing?.extensionId ?? new URL((context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')).url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/fixture.html`);
    await page.waitForFunction(() => Object.hasOwn(globalThis, 'grinCeremonyFixture'));
    const ready = await call<{ ready: boolean; address: string }>(page, 'boot', `${base}/${label}/api/v1`, existing?.password);
    expect(ready.ready).toBe(true); return { context, page, address: ready.address, profile, extensionId: id, label };
  } catch (error) { try { await context.close(); } catch { cleanupUnknown = true; } throw error; }
}
async function pair(first: string, run: (a: Awaited<ReturnType<typeof actor>>, b: Awaited<ReturnType<typeof actor>>) => Promise<void>) {
  outputs.clear(); posts.length = 0; relayResponses.length = 0; dropNext = false; unexpected = 0; scanCalls = 0; holdHeight = false; heightEntered = undefined; releaseHeight = undefined;
  holdBroadcast = false; broadcastEntered = undefined; releaseBroadcast = undefined;
  const owned: Awaited<ReturnType<typeof actor>>[] = [];
  try {
    const a = await actor(first); owned.push(a);
    const b = await actor(first === 'default' ? 'community' : 'default'); owned.push(b);
    await run(a, b); expect(unexpected).toBe(0);
  } finally {
    finishBroadcastResponse();
    const closed = await Promise.allSettled(owned.map(value => value.context.close()));
    if (closed.some(value => value.status === 'rejected')) {
      cleanupUnknown = true;
      throw new Error('Grin fixture browser cleanup is incomplete');
    }
  }
}
for (const first of ['default', 'community']) {
  test(`standard send from ${first} preserves the cached response and posts through the bound API`, async () => {
    await pair(first, async (a, b) => {
      const started = await call<Summary>(a.page, 'startSend', b.address);
      const reply = await call<Summary>(b.page, 'answerSend', started.armored);
      const reopened = await call<{ phase: string }>(b.page, 'reopen', reply.sessionRef);
      expect(reopened.phase).toBe('reply_committed');
      expect(await call(b.page, 'cachedSend', started.armored, reply.armored)).toEqual({ same: true, noNewSigning: true });
      const final = await call<Summary>(a.page, 'finalize', started.sessionRef, reply.armored);
      expect(final.phase === 'submitted' && !!final.kernelExcessHex).toBe(true);
      expect(posts.length === 1 && posts[0]!.route === first).toBe(true);
      expect(await call(a.page, 'noPrivateWizardFields')).toEqual({ absent: true });
    });
  });
  test(`invoice from ${first} approves the quoted payer fee and completes through the bound API`, async () => {
    await pair(first, async (a, b) => {
      const request = await call<Summary>(a.page, 'startInvoice');
      const quote = await call<Quote>(b.page, 'quoteInvoice', request.armored); expect(quote.fee > 0).toBe(true);
      const reply = await call<Summary>(b.page, 'answerInvoice', quote.sessionRef, quote.quoteId, quote.fee);
      const reopened = await call<{ phase: string }>(b.page, 'reopen', reply.sessionRef);
      expect(reopened.phase).toBe('reply_committed');
      expect(await call(b.page, 'cachedInvoice', quote.sessionRef, quote.quoteId, quote.fee, reply.armored)).toEqual({ same: true, noNewSigning: true });
      const final = await call<Summary>(a.page, 'finalize', request.sessionRef, reply.armored);
      expect(final.phase === 'submitted' && !!final.kernelExcessHex).toBe(true);
      expect(posts.length === 1 && posts[0]!.route === first).toBe(true);
    });
  });
}
test('accepted POST with a lost response reopens without dispatch and retries only identical retained bytes', async () => {
  await pair('default', async (a, b) => {
    const started = await call<Summary>(a.page, 'startSend', b.address), reply = await call<Summary>(b.page, 'answerSend', started.armored);
    dropNext = true;
    const unknown = await call<Summary>(a.page, 'finalize', started.sessionRef, reply.armored);
    expect(unknown.phase).toBe('submission_unknown'); expect(await call(a.page, 'holds')).toEqual({ retained: true });
    const reopened = await call<{ phase: string; count: number }>(a.page, 'reopen', started.sessionRef);
    expect(reopened.phase === 'submission_unknown' && posts.length === 1).toBe(true);
    const retried = await call<Summary>(a.page, 'retry', started.sessionRef);
    expect(retried.phase === 'submitted' && posts.length === 2 && posts[0]!.digest === posts[1]!.digest).toBe(true);
    const count = await call<{ finalizeSend: number }>(a.page, 'signingCounts'); expect(count.finalizeSend === reopened.count).toBe(true);
    expect(await call(a.page, 'holds')).toEqual({ retained: true });
  });
});
test('two genuinely valid responses produce only one own final signature', async () => {
  await pair('default', async (a, b) => {
    const started = await call<Summary>(a.page, 'startSend', b.address), reply = await call<Summary>(b.page, 'answerSend', started.armored);
    const alternative = await call<string>(b.page, 'alternativeSend', started.armored);
    expect(await call(a.page, 'race', started.sessionRef, reply.armored, alternative)).toEqual({ bothValidated: true, oneSucceeded: true, oneRefused: true, oneOwnSignature: true });
    expect(posts.length).toBe(1);
  });
});
test('an A-B-A backend change invalidates the original controller without dispatch', async () => {
  await pair('default', async (a, b) => {
    const started = await call<Summary>(a.page, 'startSend', b.address);
    expect(await call(a.page, 'changeBackend', started.sessionRef)).toEqual({ refused: true }); expect(posts.length).toBe(0);
  });
});

test('a clean browser restart retains the original unknown submission without automatic replay', async () => {
  await pair('default', async (a, b) => {
    const started = await call<Summary>(a.page, 'startSend', b.address), reply = await call<Summary>(b.page, 'answerSend', started.armored);
    dropNext = true;
    const unknown = await call<Summary>(a.page, 'finalize', started.sessionRef, reply.armored);
    expect(unknown.phase).toBe('submission_unknown');
    // Only the fresh fixture password crosses into parent memory; it is never logged or persisted.
    let password = await call<string>(a.page, 'handoffForRestart');
    await a.context.close();
    const replacement = await actor(a.label, { profile: a.profile, extensionId: a.extensionId, password });
    password = '';
    Object.assign(a, replacement);
    expect(posts.length).toBe(1);
    expect(await call(a.page, 'holds')).toEqual({ retained: true });
    const retried = await call<Summary>(a.page, 'retry', started.sessionRef);
    expect(retried.phase === 'submitted' && posts.length === 2 && posts[0]!.digest === posts[1]!.digest).toBe(true);
    const count = await call<{ finalizeSend: number }>(a.page, 'signingCounts'); expect(count.finalizeSend).toBe(0);
  });
});

test('an A-B-A provider replacement invalidates the original controller', async () => {
  await pair('default', async (a, b) => {
    const started = await call<Summary>(a.page, 'startSend', b.address);
    expect(await call(a.page, 'changeProvider', started.sessionRef)).toEqual({ refused: true }); expect(posts.length).toBe(0);
  });
});
test('a backend change while the tip read is pending prevents the following view-credential scan', async () => {
  await pair('default', async (a, b) => {
    const entered = new Promise<void>(resolve => { heightEntered = resolve; }); holdHeight = true;
    try {
      expect(await call(a.page, 'beginSend', b.address)).toBe(true);
      await entered;
      expect(await call(a.page, 'changeRouteOnly')).toBe(true);
      releaseHeight?.();
      expect(await call(a.page, 'finishSend')).toEqual({ refused: true });
      expect(scanCalls === 0 && posts.length === 0).toBe(true);
    } finally { releaseHeight?.(); }
  });
});

test('locking during a stalled broadcast body drains the actor and retains exact retry state', async () => {
  await pair('default', async (a, b) => {
    const started = await call<Summary>(a.page, 'startSend', b.address), reply = await call<Summary>(b.page, 'answerSend', started.armored);
    const entered = new Promise<void>(resolve => { broadcastEntered = resolve; }); holdBroadcast = true;
    try {
      expect(await call(a.page, 'beginFinalize', started.sessionRef, reply.armored)).toBe(true);
      await entered;
      const reopened = await call<{ phase: string; count: number }>(a.page, 'reopen', started.sessionRef);
      expect(reopened.phase === 'submission_intent' && posts.length === 1).toBe(true);
      expect(await call(a.page, 'finishFinalization')).toEqual({ refused: true });
      expect(await call(a.page, 'holds')).toEqual({ retained: true });
      finishBroadcastResponse();
      const retried = await call<Summary>(a.page, 'retry', started.sessionRef);
      expect(retried.phase === 'submitted' && posts.length === 2 && posts[0]!.digest === posts[1]!.digest).toBe(true);
      const count = await call<{ finalizeSend: number }>(a.page, 'signingCounts');
      expect(count.finalizeSend === reopened.count).toBe(true);
    } finally { finishBroadcastResponse(); }
  });
});

test('browser termination after durable preparation preserves exclusion for a new send', async () => {
  await pair('default', async (a, b) => {
    const invoice = await call<Summary>(a.page, 'startInvoice');
    let password = await call<string>(b.page, 'handoffForRestart');
    expect(await call(b.page, 'pauseInvoiceHold', invoice.armored)).toBe(true);
    await expect.poll(async () => await call<boolean>(b.page, 'holdWritePaused')).toBe(true);
    await b.context.close();
    const replacement = await actor(b.label, { profile: b.profile, extensionId: b.extensionId, password });
    password = ''; Object.assign(b, replacement);
    expect(await call(b.page, 'noNewInputReuse', a.address)).toEqual({ prepared: true, refused: true, noReplySignature: true });
    expect(posts.length).toBe(0);
  });
});

test('a cached backend reply retains its original route and manual armor after backend change', async () => {
  await pair('default', async (a, b) => {
    const started = await call<Summary>(a.page, 'startSend', b.address);
    const reply = await call<Summary>(b.page, 'answerBackendSend', started.armored);
    expect(await call(b.page, 'deliverCachedReply', reply.sessionRef)).toBe(true);
    expect(relayResponses.length === 1 && relayResponses[0]!.route === 'community').toBe(true);
    expect(await call(b.page, 'reopenReplyOnBackend', reply.sessionRef, `${base}/default/api/v1`, reply.armored))
      .toEqual({ refused: true, manualUnchanged: true, noNewSigning: true });
    expect(relayResponses.length === 1 && posts.length === 0).toBe(true);
  });
});


test('a genuine priced scan retires selection holds without changing the submitted transaction', async () => {
  await pair('default', async (a, b) => {
    const started = await call<Summary>(a.page, 'startSend', b.address);
    const reply = await call<Summary>(b.page, 'answerSend', started.armored);
    expect((await call<Summary>(a.page, 'finalize', started.sessionRef, reply.armored)).phase).toBe('submitted');
    expect(await call(a.page, 'seedExpectedOwnOutput', started.sessionRef)).toBe(true);
    const before = await call(a.page, 'signingCounts'), scansBefore = scanCalls;
    expect(await call(a.page, 'observeReservation', started.sessionRef)).toEqual({ retired: true, phase: 'submitted',
      artifactsUnchanged: true, activeHold: false, cacheHold: false });
    expect(scanCalls > scansBefore && posts.length === 1).toBe(true);
    expect(await call(a.page, 'signingCounts')).toEqual(before);
    // Reopen authenticates the durable retirement, without dispatch or re-signing.
    expect((await call<{ phase: string }>(a.page, 'reopen', started.sessionRef)).phase).toBe('submitted');
    expect(await call(a.page, 'inspectObservation', started.sessionRef)).toEqual({ retired: true, phase: 'submitted',
      artifactsUnchanged: true, activeHold: false, cacheHold: false });
    expect(posts.length).toBe(1);
  });
});

test('a route generation change during observation refuses before the next credential scan or retirement', async () => {
  await pair('default', async (a, b) => {
    const started = await call<Summary>(a.page, 'startSend', b.address);
    const reply = await call<Summary>(b.page, 'answerSend', started.armored);
    expect((await call<Summary>(a.page, 'finalize', started.sessionRef, reply.armored)).phase).toBe('submitted');
    expect(await call(a.page, 'seedExpectedOwnOutput', started.sessionRef)).toBe(true);
    const scansBefore = scanCalls, before = await call(a.page, 'signingCounts');
    const entered = new Promise<void>(resolve => { heightEntered = resolve; }); holdHeight = true;
    try {
      expect(await call(a.page, 'beginObservation', started.sessionRef)).toBe(true);
      await entered;
      expect(await call(a.page, 'changeRouteOnly')).toBe(true);
      releaseHeight?.();
      expect(await call(a.page, 'finishObservation')).toEqual({ refused: true });
      expect(scanCalls === scansBefore && posts.length === 1).toBe(true);
      expect(await call(a.page, 'signingCounts')).toEqual(before);
      expect(await call(a.page, 'inspectObservation', started.sessionRef)).toEqual({ retired: false, phase: 'submitted',
        artifactsUnchanged: true, activeHold: true, cacheHold: true });
    } finally { releaseHeight?.(); }
  });
});
