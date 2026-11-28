import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, lstat, readdir } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PUBLIC_AMOUNT_EXPECTATIONS } from '../fixtures/native-public-amount-observer.mjs';
import { withChromiumNativeFocus } from './basicswap-native-maker-session.mjs';
const root = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const hash = value => createHash('sha256').update(value).digest('hex');
export function admit(args, env = process.env) {
 if (![10, 12].includes(args.length) || args.length === 12 && (args[10] !== '--case' || args[11] !== 'positive') || args[0] !== '--admission' || args[2] !== '--admission-sha' || args[4] !== '--wallet-pkg' || args[6] !== '--out' || args[8] !== '--browser' || args[9] !== 'chromium' || !/^[0-9a-f]{64}$/.test(args[3])) throw Error('Exact admission, digest, wallet package, new output and Chromium selection required.');
 for (const value of [args[1], args[5], args[7]]) if (!isAbsolute(value) || resolve(value) !== value || dirname(value) === value || value.length > 4096 || value.includes('\0')) throw Error('Normalized absolute admission and output paths required.');
 if (Object.keys(env).some(name => name.startsWith('VITE_') && env[name])) throw Error('Public build environment overrides refused.');
 for (const name of ['PWDEBUG', 'DEBUG', 'NODE_OPTIONS', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH', 'SMIRK_NATIVE_SWAP_ADMISSION', 'SMIRK_NATIVE_SWAP_ADMISSION_SHA256']) if (env[name]) throw Error('Execution override refused.');
 if (args[5] === args[7] || args[7].startsWith(args[5] + '/') || args[5].startsWith(args[7] + '/') || args[1].startsWith(args[7] + '/')) throw Error('Output must be separate from admitted inputs.');
 return Object.freeze({ admission: args[1], admissionSha: args[3], walletPkg: args[5], out: args[7], browser: args[9], runtimeCases: args.length === 12 ? 'positive-only' : 'both' });
}
export function allowedAppRequest(value, origin, files) {
 try {
  const expected = new URL(origin), url = new URL(value);
  if (expected.protocol !== 'http:' || expected.hostname !== '127.0.0.1' || url.username || url.password || url.hash || url.origin !== expected.origin) return false;
  if (['/', '/popup.html'].includes(url.pathname)) {
   if ([...url.searchParams.keys()].some(key => !['ctx', 'nativeIntent'].includes(key))) return false;
   const ctx = url.searchParams.get('ctx'), token = url.searchParams.get('nativeIntent');
   return (!ctx || ['tab', 'popup'].includes(ctx)) && (!token || /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(token));
  }
  return !url.search && (files.has(url.pathname) || ['/fixture/public-session', '/fixture/open-tab', '/fixture/keystore-hold', '/fixture/close-hold'].includes(url.pathname) || url.pathname.startsWith('/api/v1/'));
 } catch { return false; }
}

export function expectedPublicAmountReview(trace) {
 const last = Array.isArray(trace?.events) ? trace.events.at(-1) : null;
 return trace?.schema === 1 && trace.unavailable === false && trace.overflow === false && last?.kind === 'before-open'
  && Object.keys(PUBLIC_AMOUNT_EXPECTATIONS).every(field => last.fields?.[field] === 'expected');
}
export function appPublicFieldsMatch(actual, expected) {
 return Object.entries(expected).every(([field, value]) => typeof value === 'string' && actual[field] === value);
}
export function appHandoffFailure(error) {
 const message = error instanceof Error ? error.message : '';
 const found = /^(page|locator|browserContext)\.(evaluate|bringToFront|click|fill|waitFor|isEnabled|count|goto):/.exec(message);
 return { operation: found ? found[1] + '.' + found[2] : 'unknown', reason: message.includes('Target page, context or browser has been closed') ? 'target-closed' : /Timeout [0-9]+ms exceeded/.test(message) ? 'deadline' : message.includes('app_fixture_control_refused') ? 'fixed-control-refused' : 'unknown' };
}
export function appLauncherCause(error) {
 const clean = value => String(value).split('\n', 1)[0].replace(/(?:https?|wss?):\/\/[^\s)]+/g, '[endpoint]').replace(/(?:\/Users\/|\/private\/|\/tmp\/)[^\s)]+/g, '[path]').slice(0, 384);
 return { name: error instanceof Error ? clean(error.name) : 'Non-Error launcher rejection', message: error instanceof Error ? clean(error.message) : 'No Error cause supplied', underlying: error?.cause instanceof Error ? clean(error.cause.message) : null };
}
export function createAppControlHolds() {
 const rows = new Map(['public', 'close', 'key'].map(name => [name, { armed: false, active: 0, waiting: new Set(), drains: new Set() }]));
 const row = name => { const value = rows.get(name); if (!value) throw Error('Unknown App control hold'); return value; };
 return {
  arm(name) { const value = row(name); if (value.armed || value.active) throw Error('Prior App control requests have not terminated'); value.armed = true; },
  enter(name) {
   const value = row(name); if (value.active >= 8) throw Error('App control request bound exceeded'); value.active++; let finished = false;
   const wait = value.armed ? new Promise(resolve => value.waiting.add(resolve)) : Promise.resolve();
   return { wait, finish() { if (finished) return; finished = true; value.active--; if (!value.active) { for (const resolve of value.drains) resolve(); value.drains.clear(); } } };
  },
  release(name) { const value = row(name); value.armed = false; for (const resolve of value.waiting) resolve(); value.waiting.clear(); },
  drain(name) { const value = row(name); return value.active ? new Promise(resolve => value.drains.add(resolve)) : Promise.resolve(); },
 };
}
export async function retireAppHttp(close, drain) {
 const results = await Promise.allSettled([Promise.resolve().then(close), Promise.resolve().then(drain)]);
 const failures = results.flatMap(value => value.status === 'rejected' ? [value.reason] : []);
 if (failures.length) throw new AggregateError(failures, 'App HTTP or control retirement failed');
}
export async function retireAppServers(relay, http) {
 return Promise.allSettled([Promise.resolve().then(relay), Promise.resolve().then(http)]);
}
export function admitCoreIdentity(modules, sourceRoot = root) {
 const own = join(sourceRoot, 'packages/core/dist') + '/', auxiliary = join(sourceRoot, 'packages/core/src/payments/send-broadcast-checkpoint.ts');
 const observed = [...modules].filter(id => /\/packages\/core\/(src|dist)\//.test(id));
 if (!observed.includes(join(own, 'keystore.js')) || observed.some(id => !id.startsWith(own) && id !== auxiliary)
  || observed.includes(auxiliary) && observed.includes(join(own, 'payments/send-broadcast-checkpoint.js'))) throw Error('One compiled Core authority and sole admitted checkpoint source leaf required.');
 for (const file of ['api/client.js', 'chain/registry.js', 'swaps/basicswap/protocol-bridge-host.js']) if (!modules.has(join(own, file))) throw Error('Actual compiled Core authority graph is incomplete.');
 return { auxiliary: observed.includes(auxiliary) ? auxiliary : null };
}
export async function prepare(options) {
 const require = createRequire(root + '/package.json'), { tsImport } = require('tsx/esm/api'), { build } = require('vite');
 const { nativeSwapProductPlugin, readNativeProductAdmission, nativeCompileInputs } = await tsImport(pathToFileURL(join(root, 'packages/extension/native-swap-product-plugin.ts')).href, import.meta.url);
 const common = await import('./basicswap-protocol-owner.mjs');
 const admitted = readNativeProductAdmission(options.admission, options.admissionSha);
 const envDir = join(options.out, 'empty-environment'); await mkdir(envDir, { mode: 0o700 });
 const directory = await lstat(options.walletPkg); assert.ok(directory.isDirectory() && !directory.isSymbolicLink());
 const boundedFile = async (path, maximum) => { const info = await lstat(path); assert.ok(info.isFile() && !info.isSymbolicLink() && info.size > 8 && info.size <= maximum); const bytes = await readFile(path); assert.equal(bytes.length, info.size); return bytes; };
 const walletJs = await boundedFile(join(options.walletPkg, 'smirk_wasm.js'), 4 * 1024 * 1024), walletWasm = await boundedFile(join(options.walletPkg, 'smirk_wasm_bg.wasm'), 16 * 1024 * 1024);
 const ledger = join(root, 'packages/core/dist/payments/utxo-spend-ledger.js'), originalLedger = await readFile(ledger, 'utf8');
 const activation = common.activateLedgerFixture(originalLedger, ledger), configurations = [];
 const nativeSource = []; for (const path of nativeCompileInputs(root)) nativeSource.push({ path, sha256: hash(await readFile(join(root, path))) });
 for (const positive of [false, true]) {
  const name = positive ? 'positive' : 'closed', outDir = join(options.out, name); let transformed = 0; const consumed = new Map();
  const plugins = [nativeSwapProductPlugin(), {
   name: 'fixed-app-wallet-and-fundless-ledger', enforce: 'pre',
   resolveId(id, importer) { if (id.endsWith('smirk_wasm.js') && importer && resolve(importer) === join(root, 'packages/wasm/dist/index.js')) return '\0native-app-wallet'; return null; },
   load(id) { if (id === '\0native-app-wallet') return walletJs.toString('utf8'); return null; },
   async transform(source, id) {
    if (id.startsWith(root + '/packages/') && !id.includes('?')) { const bytes = await readFile(id); assert.equal(bytes.toString('utf8'), source, 'Actual build source changed before transformation'); consumed.set(id, hash(bytes)); }
    if (resolve(id) === ledger && positive) { assert.equal(source, originalLedger); transformed++; return { code: activation.source, map: null }; } return null; },
   buildStart() { this.emitFile({ type: 'asset', fileName: 'wasm/smirk_wasm_bg.wasm', source: walletWasm }); },
  }];
  if (positive) { process.env.SMIRK_NATIVE_SWAP_ADMISSION = options.admission; process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256 = options.admissionSha; }
  else { delete process.env.SMIRK_NATIVE_SWAP_ADMISSION; delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256; }
  try {
   // Product plugin captures admission at construction, after the explicit env pair.
   plugins[0] = nativeSwapProductPlugin();
   const result = await build({ configFile: false, root, envDir, publicDir: false, logLevel: 'silent', plugins,
    resolve: { alias: { '@smirk/ui': join(root, 'packages/ui/src/index.ts') } },
    esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
    build: { outDir, emptyOutDir: false, minify: false, sourcemap: false, rollupOptions: { input: join(root, 'packages/e2e/fixtures/native-swap-app.ts'), preserveEntrySignatures: 'strict', output: { entryFileNames: 'app-fixture.js' } } } });
   const output = Array.isArray(result) ? result.flatMap(item => item.output) : result.output;
   assert.equal(transformed, positive ? 1 : 0);
   const files = new Map(output.map(value => ['/' + value.fileName, value.type === 'chunk' ? Buffer.from(value.code) : Buffer.from(value.source)]));
   const modules = new Set(output.filter(value => value.type === 'chunk').flatMap(value => Object.keys(value.modules)));
   const identity = admitCoreIdentity(modules);
   assert.ok(modules.has(join(root, 'packages/extension/src/popup/index.tsx'))); assert.ok(modules.has(join(root, 'packages/extension/src/popup/native-swap-session.ts')));
   const source = []; for (const [path, sha256] of [...consumed].sort(([a], [b]) => a.localeCompare(b))) { assert.equal(hash(await readFile(path)), sha256, 'Consumed source changed during build'); source.push({ path, sha256 }); }
   // These public packaged assets contain no runtime wallet data. Never follow symlinks.
   let assetNodes = 0, assetBytes = 0;
   const assets = async (directory, sourceBase, targetBase) => { for (const entry of await readdir(directory, { withFileTypes: true })) {
    assert.ok(++assetNodes <= 4096); const path = join(directory, entry.name), info = await lstat(path); assert.ok(!info.isSymbolicLink());
    if (info.isDirectory()) await assets(path, sourceBase, targetBase); else { assert.ok(info.isFile() && info.size <= 16 * 1024 * 1024); assetBytes += info.size; assert.ok(assetBytes <= 128 * 1024 * 1024); const bytes = await readFile(path); files.set(targetBase + path.slice(sourceBase.length), bytes); source.push({ path, sha256: hash(bytes) }); }
   } };
   for (const [source, target] of [['icons', '/icons'], ['assets/fonts', '/fonts']]) { const directory = join(root, 'packages/extension', source); await assets(directory, directory, target); }
   const doge = join(root, 'packages/extension/assets/doge-mining.webp'); const dogeBytes = await boundedFile(doge, 16 * 1024 * 1024); files.set('/doge-mining.webp', dogeBytes); source.push({ path: doge, sha256: hash(dogeBytes) });
   configurations.push({ name, files, source, positive, coreIdentity: { ...identity, auxiliarySha256: identity.auxiliary ? hash(await readFile(identity.auxiliary)) : null }, activation: positive ? activation.provenance : null,
    artifacts: { native: admitted.metadata, walletJavascript: hash(walletJs), walletWasm: hash(walletWasm) } });
  } finally { delete process.env.SMIRK_NATIVE_SWAP_ADMISSION; delete process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256; }
 }
 return { configurations, nativeSource, walletJs, walletWasm, assertArtifacts: admitted.check };
}
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const until = async (predicate, label, milliseconds = 20000) => { const end = performance.now() + milliseconds; while (!(await predicate())) { if (performance.now() >= end) throw Error(label); await sleep(10); } };
const app = (page, name, ...args) => page.evaluate(async ({ name, args }) => { const fixture = await import('/app-fixture.js'); return fixture[name](...args); }, { name, args });
const fill = async (page, id, text) => { await page.getByTestId(id).fill(text); };
export function appApprovalFor(action) {
 const value = {
  initialize: { control: 'protocol-owner-confirm', dialog: 'Approve offer terms', password: 'Initialize a local journal for the confirmed offer terms.' },
  'prepare-offer': { control: 'protocol-messaging-confirm', dialog: 'Prepare offer messages', password: 'Prepare one local offer and one matching reply. No messages will be sent.' },
  'publish-offer': { control: 'protocol-stage-confirm', dialog: 'Native trade stage', password: 'Publish the approved cached offer messages to the selected relays.', heading: 'Publish the cached offer messages' },
 }[action];
 if (!value) throw Error('Unknown App approval action'); return Object.freeze(value);
}
export function appApprovalMatches(action, observed) {
 const expected = appApprovalFor(action);
 if (observed.control === 'operation-password-confirm') return observed.dialog === 'Confirm with password' && observed.description === expected.password;
 return observed.control === expected.control && observed.dialog === expected.dialog && (!expected.heading || observed.heading === expected.heading);
}
export async function confirmAppApproval(page, password, action) {
 const controls = page.locator('button[data-testid^="protocol-"][data-testid$="-confirm"],button[data-testid="operation-password-confirm"]');
 if (!(await controls.count())) return false;
 if (await controls.count() !== 1) throw Error('app_unexpected_approval');
 const button = controls.first(), observed = await button.evaluate(element => {
  const dialog = element.closest('[role="dialog"]');
  return { control: element.getAttribute('data-testid'), dialog: dialog?.getAttribute('aria-label') ?? dialog?.querySelector('h2')?.textContent,
   heading: dialog?.querySelector('h2')?.textContent, description: dialog?.querySelector('p')?.textContent };
 });
 if (!appApprovalMatches(action, observed)) throw Error('app_unexpected_approval');
 if (observed.control === 'operation-password-confirm') {
  const input = page.getByTestId('operation-password'); if (!(await input.isEnabled())) return false;
  await input.fill(password);
 }
 await button.click(); return true;
}
/** Observe retirement without returning a password value or performing another unlock. */
export async function appUnlockRefusalSettled(page) {
 const input = page.getByTestId('lockscreen-password-input');
 return await page.getByTestId('lockscreen-error').isVisible() && await input.isEditable()
  && await input.evaluate(element => element.value === '')
  && await page.getByTestId('lockscreen-unlock-btn').isDisabled();
}
async function approve(page, password, expected, action) {
 const end = performance.now() + 20000; appApprovalFor(action);
 while (!(await expected())) {
  if (performance.now() >= end) throw Error('app_approval_timeout');
  await confirmAppApproval(page, password, action); await sleep(10);
 }
}
async function openPeer(page) { await page.getByTestId('nav-tab-swap').click(); await page.getByTestId('swap-provider-p2p_nostr').click(); await page.getByTestId('native-swap-route').waitFor(); }
async function publicDraft(page, relay) {
 for (const [field, value] of [...Object.entries(PUBLIC_AMOUNT_EXPECTATIONS), ['feeLtc', '1'], ['feeWow', '0.0004']]) await fill(page, 'native-draft-' + field, value);
 await fill(page, 'native-draft-relays', relay);
}
async function runAppMode(prepared, configuration, options, password) {
 const require = createRequire(root + '/package.json'), { chromium } = require('@playwright/test'), { WebSocketServer } = require('ws'), { verifyEvent } = require('nostr-tools'), { tsImport } = require('tsx/esm/api');
 const { nativeSwapIntent } = await tsImport(pathToFileURL(join(root, 'packages/extension/src/popup/native-swap-intent.ts')).href, import.meta.url);
 const { bounded } = await import('./basicswap-protocol-storage.mjs');
 const files = configuration.files;
 let context, publicSlot = null, target, openingTarget = false, sourcePage, issuerBeforeClose = null, handoffAtFailure = null, publicAdoption = null, issuerRefusalObserved = false, retiring = false, blocked = 0, broadcasts = 0, events = [], relayConnections = 0;
 let closeRequests = 0, keyRequests = 0, publicRequests = 0;
 const controls = createAppControlHolds();
 const hold = async (name, response) => { if (retiring) throw Error('app_fixture_hold_unavailable'); const token = controls.enter(name); response.once('finish', token.finish); response.once('close', token.finish); await token.wait; };
 const release = name => controls.release(name);
 const server = createServer(async (request, response) => {
  const send = (status, value, type = 'application/json') => { response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }); response.end(type === 'application/json' ? JSON.stringify(value) : value); };
  try {
   const url = new URL(request.url, 'http://127.0.0.1'), path = url.pathname;
   if (request.method === 'GET' && ['/', '/popup.html'].includes(path)) {
    const css = [...files.keys()].filter(name => name.endsWith('.css')).map(name => `<link rel="stylesheet" href="${name}">`).join('');
    response.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': `default-src 'none';script-src 'self' 'wasm-unsafe-eval';worker-src 'none';style-src 'self' 'unsafe-inline';img-src 'self' data:;connect-src 'self' ws://127.0.0.1:${server.address().port};base-uri 'none';form-action 'self'` });
    response.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Smirk actual App fixture</title>${css}<div id="root"></div>`); return;
   }
   if (request.method === 'GET' && files.has(path)) { const bytes = files.get(path); send(200, bytes, path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'); return; }
   if (request.method === 'GET' && path === '/fixture/public-session') { send(200, publicSlot); return; }
   if (request.method === 'GET' && path === '/fixture/close-hold') { closeRequests++; await hold('close', response); send(200, { ok: true }); return; }
   if (request.method === 'GET' && path === '/fixture/keystore-hold') { keyRequests++; await hold('key', response); send(200, { ok: true }); return; }
   if (request.method === 'GET' && path === '/api/v1/capabilities') {
    send(200, { version: '0.3.2', features: { prices: false, tips: false, grin_relay: false, nostr_relay: false, feed: false, native_ltc_evidence: true, native_wow_evidence: true },
     chains: Object.fromEntries(['btc', 'ltc', 'xmr', 'wow', 'grin'].map(asset => [asset, { enabled: asset === 'ltc' || asset === 'btc' || asset === 'wow' }])), restore: { policy: 'existing-only' } }); return;
   }
   if (request.method === 'GET' && path === '/api/v1/prices') { send(200, { btc: null, ltc: null, xmr: null, wow: null, grin: null, updated_at: new Date().toISOString() }); return; }
   if (request.method === 'GET' && path === '/api/v1/auth/me') { send(200, { username: null }); return; }
   if (request.method !== 'POST') { send(404, { error: 'Route unavailable in the fundless App fixture' }); return; }
   const chunks = []; let size = 0; for await (const chunk of request) { size += chunk.length; if (size > 65536) { request.destroy(); return; } chunks.push(chunk); }
   const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if (path === '/fixture/public-session') {
    assert.deepEqual(Object.keys(body).sort(), ['intent', 'token']); assert.match(body.token, /^[0-9a-f-]{36}$/);
    publicSlot = { token: body.token, intent: nativeSwapIntent(body.intent, Date.now()) }; publicRequests++;
    await hold('public', response); send(200, { ok: true }); return;
   }
   if (path === '/fixture/open-tab') {
    assert.ok(!retiring && !openingTarget && (!target || target.isClosed())); openingTarget = true;
    assert.deepEqual(Object.keys(body), ['url']); assert.equal(new URL(body.url).origin, origin); assert.equal(new URL(body.url).pathname, '/popup.html');
    target = await context.newPage(); if (retiring) { await target.close(); throw Error('app_fixture_retired'); } await target.setViewportSize({ width: 380, height: 720 }); await target.goto(body.url);
    await app(target, 'boot', { password, relay, locked: true });
    try { issuerBeforeClose = await bounded(app(sourcePage, 'publicAmountTrace'), 'Public issuer observation', 1000); } catch { issuerBeforeClose = { schema: 1, unavailable: true, overflow: false, events: [] }; }
    openingTarget = false; send(200, { ok: true }); return;
   }
   if (path === '/api/v1/wallet/utxo/balance') { send(200, { asset: body.asset, address: body.address, confirmed: 0, unconfirmed: 0 }); return; }
   if (path === '/api/v1/wallet/utxo/utxos') { send(200, { asset: body.asset, address: body.address, utxos: [] }); return; }
   if (path === '/api/v1/wallet/utxo/history') { send(200, { asset: body.asset, address: body.address, transactions: [] }); return; }
   if (path === '/api/v1/wallet/lws/balance') { send(200, { total_received: '0', total_sent: '0', locked_funds: '0', scanned_height: 100, blockchain_height: 100 }); return; }
   if (['/api/v1/wallet/lws/unspent', '/api/v1/wallet/lws/history'].includes(path)) { send(200, { outputs: [], transactions: [], scanned_height: 100, blockchain_height: 100 }); return; }
   if (path === '/api/v1/wallet/utxo/fee') { send(200, { asset: body.asset, sat_per_vb: 1 }); return; }
   if (path.endsWith('/broadcast') || path.endsWith('/submit_tx')) { broadcasts++; send(503, { error: 'Submission is unavailable in this fundless fixture' }); return; }
   send(404, { error: 'Route unavailable in the fundless App fixture' });
  } catch { if (!response.headersSent) send(400, { error: 'Closed App fixture request refused' }); else response.destroy(); }
 });
 const ws = new WebSocketServer({ server, path: '/relay', maxPayload: 72 * 1024 });
 ws.on('connection', socket => { relayConnections++; socket.on('message', data => { try {
  const frame = JSON.parse(data.toString());
  if (frame[0] === 'REQ') { socket.send(JSON.stringify(['EOSE', frame[1]])); return; }
  if (frame[0] === 'CLOSE') return;
  assert.equal(frame[0], 'EVENT'); assert.equal(frame[1].kind, 4859); assert.ok(verifyEvent(frame[1])); assert.ok(frame[1].tags.some(tag => tag[0] === 't' && tag[1] === 'bsx'));
  events.push(hash(data)); socket.send(JSON.stringify(['OK', frame[1].id, true, '']));
 } catch { socket.close(); } }); });
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = `http://127.0.0.1:${server.address().port}`, relay = origin.replace('http:', 'ws:') + '/relay';
 const pageStats = [], properties = [], amountTraces = []; const started = performance.now(); let phase = 'app_before_mount', runtimeFailed = false, observedCounts = null;
 try {
  const execute = async owned => {
   context = owned;
   await context.routeWebSocket(url => url.href !== relay, route => { blocked++; route.close(); });
   await context.route('**/*', route => { if (allowedAppRequest(route.request().url(), origin, new Set(files.keys()))) return route.continue(); blocked++; return route.abort(); });
   const startPage = async (popup = false) => { const page = await context.newPage(); await page.setViewportSize({ width: 380, height: 720 }); await page.goto(origin + (popup ? '/?ctx=popup' : '/?ctx=tab')); await app(page, 'boot', { password, relay }); await page.getByTestId('app-shell-root').waitFor(); await page.bringToFront(); return page; };
   phase = 'app_initial_entry'; let page = await startPage(); await openPeer(page); await publicDraft(page, relay);
   if (!configuration.positive) {
    assert.equal((await app(page, 'stats')).initializations, 0); await page.getByTestId('native-maker-initialize').evaluate(button => { button.disabled = false; button.click(); });
    await sleep(50); assert.equal((await app(page, 'stats')).initializations, 0); assert.equal(events.length, 0); assert.equal(broadcasts, 0);
    await page.getByRole('button', { name: 'Saved swaps', exact: true }).click(); await page.getByTestId('native-recovery-refresh').click(); await sleep(100);
    properties.push('Actual normal closed App renders its recovery UI and refuses forced initialization with zero observed native actors or sends; recovery completion and enrollment writes are not claimed.'); pageStats.push(await app(page, 'stats')); await page.close(); return;
   }
   // Cancel a genuine scoped-to-full unlock while an actual manager close return
   // is held, then race two readonly acquisition requests on the real App path.
   phase = 'app_cancel_and_concurrent_acquisition'; controls.arm('close'); await app(page, 'holdManagerClose', true); await page.getByTestId('native-maker-unlock').click(); await fill(page, 'lockscreen-password-input', password); await page.getByTestId('lockscreen-unlock-btn').click();
   await until(() => closeRequests > 0, 'app_manager_close_not_held'); await page.getByRole('button', { name: 'Cancel full unlock', exact: true }).click();
   await page.getByRole('button', { name: 'Saved swaps', exact: true }).click(); await app(page, 'observeManagerAcquisition');
   await page.getByTestId('native-recovery-refresh').evaluate(button => { button.click(); button.click(); }); await app(page, 'holdManagerClose', false); release('close');
   await until(async () => (await app(page, 'stats')).observedAcquisitions === 1, 'app_acquisition_did_not_converge');
   assert.equal((await app(page, 'stats')).initializations, 0); assert.equal((await app(page, 'stats')).fullCustody, false);
   properties.push('Cancel before installation and concurrent readonly manager acquisition preserve genuine scoped custody and converge on one actual manager; close-return delay is an explicit test seam.');
   phase = 'app_full_unlock_and_original_actor'; await page.getByRole('button', { name: 'My offers', exact: true }).click(); await page.getByTestId('native-maker-unlock').click(); await fill(page, 'lockscreen-password-input', password); await page.getByTestId('lockscreen-unlock-btn').click();
   await until(async () => (await app(page, 'stats')).fullCustody, 'app_full_unlock_not_adopted'); await until(() => page.getByTestId('native-full-unlock').count().then(count => count === 0), 'app_unlock_view_not_retired');
   assert.equal((await app(page, 'stats')).initializations, 0); await app(page, 'installSyntheticLedger');
   phase = 'app_initialize_actor'; observedCounts = await app(page, 'stats'); await page.getByTestId('native-maker-initialize').click(); await approve(page, password, async () => (await app(page, 'stats')).initializations === 1, 'initialize');
   phase = 'app_prepare_offer'; observedCounts = await app(page, 'stats'); await page.getByTestId('native-maker-prepare-offer').click(); await approve(page, password, async () => (await app(page, 'stats')).preparations === 1, 'prepare-offer');
   phase = 'app_publish_offer'; observedCounts = await app(page, 'stats'); await page.getByTestId('native-maker-publish-offer').click(); await approve(page, password, () => events.length === 1, 'publish-offer');
   const originalGeneration = (await app(page, 'stats')).generation; phase = 'app_route_owner_continuity'; await page.getByTestId('native-maker-stop-listening').waitFor(); await page.getByTestId('nav-tab-home').click(); await page.getByTestId('nav-tab-swap').click(); await page.getByTestId('native-swap-route').waitFor();
   assert.equal((await app(page, 'stats')).initializations, 1); assert.equal((await app(page, 'stats')).preparations, 1); assert.equal((await app(page, 'stats')).frees, 0); assert.equal((await app(page, 'stats')).generation, originalGeneration);
   await page.getByTestId('native-maker-publish-offer').click(); await approve(page, password, () => events.length === 2, 'publish-offer'); assert.equal(events[0], events[1]);
   const clipped = await page.evaluate(() => [...document.querySelectorAll('button')].filter(button => button.getBoundingClientRect().width && (button.getBoundingClientRect().right > innerWidth + 1 || button.getBoundingClientRect().left < -1 || button.scrollWidth > button.clientWidth + 1)).length); assert.equal(clipped, 0);
   await page.getByTestId('native-maker-stop-local').click(); await until(async () => (await app(page, 'stats')).frees === 1, 'app_original_actor_not_closed');
   properties.push('Actual App adopts a genuine full wallet before one shipping-product actor, retains it through Home/Swap, and publishes exact cached native bytes under fresh confirmation without another preparation.');
   pageStats.push(await app(page, 'stats')); await page.close();
   // A later genuine ordinary unlock replaces custody while the originating UI
   // is deliberately stale behind a held close, not a fabricated WalletState.
   phase = 'app_stale_ui_custody_replacement'; page = await startPage(); await openPeer(page); await bounded(controls.drain('close'), 'Prior App close controls', 5000); controls.arm('close'); await app(page, 'holdManagerClose', true); const beforeUnlock = await app(page, 'stats'), closeBefore = closeRequests;
   await page.getByTestId('native-maker-unlock').click(); await fill(page, 'lockscreen-password-input', password); await page.getByTestId('lockscreen-unlock-btn').click(); await until(() => closeRequests > closeBefore, 'app_replacement_close_not_held');
   await app(page, 'installOrdinaryReplacement', password); await app(page, 'holdManagerClose', false); release('close'); await sleep(100);
   const replaced = await app(page, 'stats'); assert.equal(replaced.ordinaryReplacementCurrent, true); assert.equal(replaced.nativePermits, beforeUnlock.nativePermits + 1); assert.equal(replaced.nativeUnlocks, beforeUnlock.nativeUnlocks); assert.equal(replaced.initializations, 0);
   properties.push('A genuine later ordinary wallet installation with stale App UI prevents the original admitted attempt from decrypting/installing or replacing that newer custody.'); pageStats.push(replaced); await page.close();
   // Public-only source popup handoff. This adapter creates a real target page;
   // it does not claim privileged extension storage or packaged popup behavior.
   phase = 'app_handoff_source_entry'; page = await startPage(true); sourcePage = page; await openPeer(page); await publicDraft(page, relay); controls.arm('public'); const publicBefore = publicRequests, issuerBefore = await app(page, 'stats');
   phase = 'app_handoff_issuer_pending_write'; if (!expectedPublicAmountReview(await app(page, 'publicAmountMark', 'before-open'))) throw Error('app_public_amount_review_mismatch'); await page.getByTestId('native-maker-persistent').click(); await until(() => publicRequests > publicBefore, 'app_public_write_not_held'); await app(page, 'contextAba'); release('public'); phase = 'app_handoff_issuer_refusal'; await until(async () => (await app(page, 'stats')).publicWritesCompleted > issuerBefore.publicWritesCompleted, 'app_issuer_write_not_completed'); const issuerAfter = await app(page, 'stats'); assert.equal(issuerAfter.publicWriteEpochChanged, true); assert.equal(issuerAfter.publicTabRequests, issuerBefore.publicTabRequests); issuerRefusalObserved = true; assert.equal(target, undefined); assert.equal((await app(page, 'stats')).initializations, 0);
   phase = 'app_handoff_fresh_public_review'; await app(page, 'publicAmountMark', 'dom-review'); await publicDraft(page, relay); const beforeOpenTrace = await app(page, 'publicAmountMark', 'before-open');
   if (beforeOpenTrace.unavailable || beforeOpenTrace.overflow) throw Error('app_public_amount_trace_unknown');
   if (!expectedPublicAmountReview(beforeOpenTrace)) throw Error('app_public_amount_review_mismatch');
   phase = 'app_handoff_fresh_request'; await page.getByTestId('native-maker-persistent').click(); await until(() => Boolean(target), 'app_persistent_target_missing'); phase = 'app_handoff_target_boot'; await target.bringToFront(); await target.getByTestId('lockscreen-root').waitFor();
   if ((await app(target, 'stats')).initializations !== 0) throw Error('app_target_unexpected_actor');
   const expectedPublic = { ...PUBLIC_AMOUNT_EXPECTATIONS, feeLtc: '1', feeWow: '0.0004', offerSeconds: '600', relays: relay };
   const publicPayload = { ...publicSlot.intent.draft, relays: publicSlot.intent.draft.relays.join('\n') };
   publicAdoption = { payloadFields: Object.fromEntries(Object.entries(expectedPublic).map(([key, value]) => [key, publicPayload[key] === value])), payloadMatches: appPublicFieldsMatch(publicPayload, expectedPublic), payloadLockMatches: publicPayload.lockSeconds === '172800', domMatches: false, actorCount: 0 };
   if (!publicAdoption.payloadMatches || !publicAdoption.payloadLockMatches) throw Error('app_handoff_public_payload_mismatch');
   phase = 'app_handoff_target_normal_unlock'; await fill(target, 'lockscreen-password-input', password); await target.getByTestId('lockscreen-unlock-btn').click();
   await until(async () => (await app(target, 'stats')).fullCustody, 'app_target_full_unlock_missing'); await target.getByTestId('native-swap-route').waitFor(); phase = 'app_handoff_public_adoption';
   await until(async () => {
    const current = await app(target, 'stats'); publicAdoption.actorCount = current.initializations;
    if (current.initializations !== 0) throw Error('app_target_unexpected_actor');
    const fields = {}; for (const field of Object.keys(expectedPublic)) fields[field] = await target.getByTestId('native-draft-' + field).inputValue();
    publicAdoption.domFields = Object.fromEntries(Object.entries(expectedPublic).map(([key, value]) => [key, fields[key] === value])); publicAdoption.domMatches = appPublicFieldsMatch(fields, expectedPublic);
    return publicAdoption.domMatches && !new URL(target.url()).searchParams.has('nativeIntent');
   }, 'app_handoff_public_draft_not_adopted');
   const adoptedTarget = await app(target, 'stats'); publicAdoption.actorCount = adoptedTarget.initializations; if (adoptedTarget.initializations !== 0) throw Error('app_target_unexpected_actor');
   properties.push('Issuer API A-B-A completes its public write but creates no tab; a separate explicit current-form review/request reaches a locked target whose genuine full unlock adopts only public preferences and creates no actor.'); pageStats.push(adoptedTarget);
   amountTraces.push({ realm: 'issuer', trace: page.isClosed() ? issuerBeforeClose : await app(page, 'publicAmountTrace') }, { realm: 'normal-target', trace: await app(target, 'publicAmountTrace') });
   await target.close(); if (!page.isClosed()) await page.close();
   // A separate legitimate public entry isolates the target revocation negative
   // from the completed normal handoff. Never restore a canceled nonce.
   phase = 'app_handoff_target_negative_source'; const previousTarget = target; page = await startPage(true); sourcePage = page; await openPeer(page); await publicDraft(page, relay);
   phase = 'app_handoff_target_negative_request'; if (!expectedPublicAmountReview(await app(page, 'publicAmountMark', 'before-open'))) throw Error('app_public_amount_review_mismatch'); await page.getByTestId('native-maker-persistent').click(); await until(() => target !== previousTarget && !target.isClosed(), 'app_second_public_target_missing');
   phase = 'app_handoff_target_negative_boot'; await target.bringToFront(); await target.getByTestId('lockscreen-root').waitFor(); assert.equal((await app(target, 'stats')).initializations, 0);
   controls.arm('key'); await app(target, 'holdKeystoreRead', true); const keyBefore = keyRequests;
   phase = 'app_handoff_target_pending_unlock'; await fill(target, 'lockscreen-password-input', password); await target.getByTestId('lockscreen-unlock-btn').click();
   await until(() => keyRequests > keyBefore, 'app_target_keystore_read_not_held'); await app(target, 'contextAba'); release('key'); phase = 'app_handoff_target_aba_refusal';
   await target.getByTestId('lockscreen-error').waitFor(); await until(() => appUnlockRefusalSettled(target), 'app_target_refusal_not_settled');
   const targetNegative = await app(target, 'stats'); assert.equal(targetNegative.fullCustody, false); assert.equal(targetNegative.initializations, 0);
   pageStats.push({ ...targetNegative, publicIntentPresentAfterRefusal: new URL(target.url()).searchParams.has('nativeIntent') });
   properties.push('A separate fresh public target refuses real API A-B-A during its held encrypted-keystore read, retains no full custody or native actor, and does not retry or restore its public intent.');
   amountTraces.push({ realm: 'negative-issuer', trace: page.isClosed() ? issuerBeforeClose : await app(page, 'publicAmountTrace') }, { realm: 'negative-target', trace: await app(target, 'publicAmountTrace') });
   await target.close(); if (!page.isClosed()) await page.close();
  };
  await withChromiumNativeFocus(chromium, owned => bounded(execute(owned).catch(async error => { const traces = []; for (const [realm, page] of [['issuer', sourcePage], ['target', target]]) { if (page && !page.isClosed()) { try { traces.push({ realm, trace: await bounded(app(page, 'publicAmountTrace'), 'Public amount observation', 1000) }); } catch { traces.push({ realm, unavailable: true }); } } else if (realm === 'issuer' && issuerBeforeClose) traces.push({ realm, boundary: 'before-tab-return', trace: issuerBeforeClose }); } handoffAtFailure = { priorAmountTraces: amountTraces, publicRequests, keyRequests, issuerRefusalObserved, publicAdoption, amountTraces: traces, sourceClosed: sourcePage?.isClosed() ?? null, targetCreated: Boolean(target), targetClosed: target?.isClosed() ?? null, targetIntentPresent: target && !target.isClosed() ? new URL(target.url()).searchParams.has('nativeIntent') : null }; throw error; }), 'genuine actual App UI', 240000), receipt => writeFile(join(options.out, configuration.name + '-browser-terminal.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 }));
  if (amountTraces.some(row => !row.trace || row.trace.unavailable || row.trace.overflow)) throw Error('app_public_amount_trace_unknown');
  assert.equal(blocked, 0); assert.equal(broadcasts, 0); assert.ok(pageStats.every(value => value.walletSigns === 0)); prepared.assertArtifacts();
  for (const row of configuration.source) assert.equal(hash(await readFile(row.path)), row.sha256, 'Actual App input changed during runtime');
  return { schema: 1, ok: true, mode: configuration.name, platform: process.platform, node: process.version, browser: 'headless full Chromium with public noDefaults attachment',
   actualAppEntry: true, actualWalletKeystore: true, actualProductActor: configuration.positive, syntheticWarmBootstrap: true,
   platformStorage: { local: 'indexeddb-backed-e2e-adapter', session: 'RAM plus fixed public-preference loopback slot', privilegedChromeStorage: false },
   declaredLedgerOverlay: configuration.activation, controlledCloseReturnDelay: configuration.positive, publicAdoption, amountTraces, properties, pageStats,
   blocked, broadcasts, relayConnections, deliveredEventCount: events.length, elapsedMonotonicMs: Math.floor(performance.now() - started) };
 } catch (error) {
  runtimeFailed = true;
  const message = error instanceof Error ? error.message : '';
  const cause = /^app_[a-z_]{1,96}$/.test(message) ? message : error?.name === 'AssertionError' ? 'assertion_refused' : error?.name === 'TimeoutError' ? 'browser_deadline' : error?.name === 'TypeError' ? 'script_type_error' : 'unexpected_closed_refusal';
  await writeFile(join(options.out, configuration.name + '-failure.json'), JSON.stringify({ schema: 1, ok: false, phase, cause, observedCounts, handoff: phase.startsWith('app_handoff_') ? { ...handoffAtFailure, caught: appHandoffFailure(error) } : null, launcherCause: phase === 'app_before_mount' ? appLauncherCause(error) : null, blocked, broadcasts, relayConnections, deliveredEventCount: events.length, elapsedMonotonicMs: Math.floor(performance.now() - started) }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  throw Error(`Actual App ${configuration.name} refused at ${phase}: ${cause}`);
 } finally {
  retiring = true; for (const name of ['public', 'close', 'key']) release(name);
  // Both resources receive a retirement attempt even if the other fails.
  const retirements = await retireAppServers(
   async () => { for (const client of ws.clients) client.terminate(); await bounded(new Promise(resolve => ws.close(resolve)), 'App relay termination', 5000); },
   async () => { server.closeAllConnections(); await retireAppHttp(
    () => bounded(new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())), 'App HTTP termination', 5000),
    () => bounded(Promise.all(['public', 'close', 'key'].map(name => controls.drain(name))), 'App control request termination', 5000),
   ); },
  );
  const failures = retirements.flatMap((result, index) => result.status === 'rejected' ? [{ resource: index === 0 ? 'relay' : 'http', cause: result.reason instanceof Error ? result.reason.message.slice(0, 240) : 'Non-Error retirement rejection', underlying: result.reason instanceof AggregateError ? result.reason.errors.map(error => error instanceof Error ? error.message.slice(0, 240) : 'Non-Error retirement rejection') : [] }] : []);
  if (failures.length) {
   try { await writeFile(join(options.out, configuration.name + '-retirement-failure.json'), JSON.stringify({ schema: 1, originalRuntimeFailurePreserved: runtimeFailed, failures }, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
   catch (receiptError) { if (!runtimeFailed) throw receiptError; process.stderr.write('App retirement receipt write failed: ' + (receiptError?.code ?? 'unclassified filesystem refusal') + '\n'); }
   if (!runtimeFailed) throw Error('App fixture retirement failed; owning retirement receipt retained.');
  }
 }
}
export async function main(args = process.argv.slice(2), env = process.env) {
 const options = admit(args, env); await mkdir(options.out, { mode: 0o700 });
 const prepared = await prepare(options);
 await writeFile(join(options.out, 'prepared.json'), JSON.stringify({ schema: 1, runtimeExecuted: false, runtimeCases: options.runtimeCases,
  nativeSource: prepared.nativeSource, configurations: prepared.configurations.map(({ files, ...value }) => ({ ...value, files: [...files].map(([path, bytes]) => ({ path, sha256: hash(bytes), bytes: bytes.length })) })) }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
 let password = randomBytes(32).toString('hex'); const results = [];
 try {
  for (const configuration of prepared.configurations.filter(value => options.runtimeCases === 'both' || value.positive)) { const result = await runAppMode(prepared, configuration, options, password); results.push(result); await writeFile(join(options.out, configuration.name + '-case.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
  await writeFile(join(options.out, 'results.json'), JSON.stringify({ schema: 1, ok: true, runtimeCases: options.runtimeCases, closedCaseExecuted: options.runtimeCases === 'both', results, limits: ['Fundless synthetic warm backend session, no auth or chain-source qualification', 'Declared test-only ledger overlay only in the positive bundle; normal source remains closed', 'Actual App and product WASM on Darwin Chromium, not Linux/Firefox/packaged/mainnet', 'E2E Chrome API adapter, not privileged extension storage', 'No funded settlement, taker, backup, monitoring or release-video qualification'] }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
 } finally { password = ''; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
