/** Fundless component proof. A fictional profile and mocked source never authorize funding. */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, lstat, realpath } from 'node:fs/promises';
import { join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { nativeWalletBundle } from './basicswap-browser-builders.mjs';
import { nativeMakerPrivateBindings, sameOwnedChromiumProfile } from './basicswap-native-maker-session.mjs';
import { FundingOutbox, fundingPolicySha256 } from '../../../scripts/basicswap-funding-outbox.ts';
import { fixedBrowserFundingBridge } from '../../../scripts/lib/controlled-browser-funding-bridge.ts';
import { FUNDING_BRIDGE_NAME } from '../../../scripts/lib/controlled-browser-funding-wire.ts';
import { MainnetCampaignBudget } from '../fixtures/basicswap-mainnet-budget.mjs';
const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const EXPECTED_JS = '3d3fecd9d2fa66f1ef096fb94ea2a597d149f41af6f65175795e486d1533261c';
const EXPECTED_WASM = '6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0';
const hash = raw => createHash('sha256').update(raw).digest('hex');
const bounded = (work, ms) => { let timer; return Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Proof deadline.')), ms); })]).finally(() => clearTimeout(timer)); };
let phase = 'arguments', context, bridge, budget, outbox, retired = true, password = '', key;
async function sourceSnapshot(paths) {
 const rows = {};
 for (const path of paths) { const info = await lstat(path); assert.ok(info.isFile() && !info.isSymbolicLink() && info.size <= 4 * 1024 * 1024); rows[path] = hash(await readFile(path)); }
 return rows;
}
const profileIdentity = value => ({ directory: value.isDirectory(), symbolicLink: value.isSymbolicLink(), device: value.dev.toString(), inode: value.ino.toString(), birthNs: value.birthtimeNs.toString() });
async function main() {
 const args = process.argv.slice(2); assert.equal(args.length, 4); assert.equal(args[0], '--wallet-pkg'); assert.equal(args[2], '--out');
 for (const p of [args[1], args[3]]) assert.ok(isAbsolute(p) && resolve(p) === p);
 const wallet = args[1], out = args[3]; await mkdir(out, { mode: 0o700 });
 const extension = join(out, 'extension'), profile = join(out, 'profile'); await mkdir(extension, { mode: 0o700 }); await mkdir(profile, { mode: 0o700 });
 const profileBefore = profileIdentity(await lstat(profile, { bigint: true })); assert.equal(await realpath(profile), profile);
 const substitute = join(out, 'unadmitted-empty-profile'); await mkdir(substitute, { mode: 0o700 });
 assert.equal(sameOwnedChromiumProfile(profileBefore, profileIdentity(await lstat(substitute, { bigint: true }))), false);
 const js = await readFile(join(wallet, 'smirk_wasm.js')), wasm = await readFile(join(wallet, 'smirk_wasm_bg.wasm'));
 assert.equal(hash(js), EXPECTED_JS); assert.equal(hash(wasm), EXPECTED_WASM);
 phase = 'bundle';
 const built = await nativeWalletBundle(ROOT, { entryPoints: [join(ROOT, 'packages/e2e/fixtures/controlled-browser-funding.ts')], bundle: true, write: false, format: 'esm', platform: 'browser', metafile: true,
  jsx: 'automatic', jsxImportSource: 'preact', define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"test"' },
  alias: { '@smirk/core/internal/wallet-authority': join(ROOT, 'packages/core/src/internal/wallet-authority.ts'), '@smirk/core': join(ROOT, 'packages/core/src/index.ts'), '@smirk/wasm': join(ROOT, 'packages/wasm/src/index.ts'), '@smirk/assets': join(ROOT, 'packages/assets/src/index.ts') },
  plugins: [nativeMakerPrivateBindings(ROOT), { name: 'fixed-admitted-wallet-only', setup(builder) {
   builder.onResolve({ filter: /smirk_wasm\.js$/ }, args => { assert.equal(resolve(args.importer), join(ROOT, 'packages/wasm/src/index.ts')); return { path: 'wallet', namespace: 'funding-proof-admitted' }; });
   builder.onLoad({ filter: /^wallet$/, namespace: 'funding-proof-admitted' }, () => ({ contents: js.toString('utf8'), loader: 'js' }));
  } }] });
 const inputs = Object.keys(built.metafile.inputs); assert.equal(inputs.filter(p => /core\/src\/keystore\.ts$/.test(p)).length, 1); assert.equal(inputs.filter(p => /popup\/singletons\.ts$/.test(p)).length, 1);
 assert.ok(!inputs.some(p => p.includes('/core/dist/')));
 assert.ok(Object.values(built.metafile.outputs).every(value => value.imports.every(item => !item.path.startsWith('@smirk/internal/'))));
 await writeFile(join(out, 'metafile.json'), JSON.stringify(built.metafile, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
 const virtualInputs = inputs.filter(path => ['<define:import.meta.env>', 'funding-proof-admitted:wallet', 'closed-private-native-module:native-product-disabled'].includes(path));
 const graphPaths = inputs.filter(path => !virtualInputs.includes(path)).map(path => resolve(ROOT, path));
 assert.ok(graphPaths.every(path => path.startsWith(ROOT + '/')));
 const parentPaths = ['scripts/lib/controlled-browser-funding-wire.ts', 'scripts/lib/controlled-browser-funding-bridge.ts', 'scripts/lib/controlled-funding-network.ts', 'scripts/basicswap-funding-outbox.ts', 'packages/e2e/fixtures/basicswap-mainnet-budget.mjs', 'packages/e2e/scripts/controlled-browser-funding-proof.mjs', 'packages/e2e/scripts/basicswap-browser-builders.mjs', 'packages/e2e/scripts/basicswap-native-maker-session.mjs'];
 const sourcePaths = [...new Set([...graphPaths, ...parentPaths.map(path => join(ROOT, path))])].sort();
 const sourceBefore = await sourceSnapshot(sourcePaths);
 await writeFile(join(out, 'source-before.json'), JSON.stringify(sourceBefore, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
 for (const [name, bytes] of [['fixture.js', built.outputFiles[0].contents], ['wallet.wasm', wasm], ['background.js', 'chrome.runtime.onInstalled.addListener(() => {});'],
  ['popup.html', '<!doctype html><meta charset="utf-8"><script type="module" src="fixture.js"></script>'], ['manifest.json', JSON.stringify({ manifest_version: 3, name: 'Smirk fictional controlled funding proof', version: '0.0.0', permissions: ['storage'], background: { service_worker: 'background.js' }, content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'" } })]])
  await writeFile(join(extension, name), bytes, { flag: 'wx', mode: 0o600 });
 key = randomBytes(32); password = randomBytes(32).toString('hex'); let blocked = 0, pageErrors = 0;
 async function open() {
  retired = false;
  context = await chromium.launchPersistentContext(profile, { executablePath: chromium.executablePath(), headless: true, args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] });
  await context.route('**/*', route => { const url = new URL(route.request().url()); return ['chrome-extension:', 'about:'].includes(url.protocol) ? route.continue() : (blocked++, route.abort()); });
  await context.routeWebSocket(() => true, route => { blocked++; route.close(); });
  let worker = context.serviceWorkers()[0]; if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 10000 });
  const id = await worker.evaluate(() => chrome.runtime.id); assert.match(id, /^[a-p]{32}$/);
  const page = await context.newPage(); page.on('pageerror', () => { pageErrors++; }); await page.goto('chrome-extension://' + id + '/popup.html');
  await page.waitForFunction(() => !!globalThis.controlledFundingFixture);
  return { page, url: 'chrome-extension://' + id + '/popup.html' };
 }
 async function close() {
  bridge?.revoke(); const browser = context.browser(); assert.ok(browser);
  await bounded(context.close(), 15000); assert.equal(browser.isConnected(), false); context = undefined; retired = true;
  bridge?.retired(); assert.equal(sameOwnedChromiumProfile(profileBefore, profileIdentity(await lstat(profile, { bigint: true }))), true);
 }
 phase = 'synthetic-owner-create'; const first = await open();
 const binding = await first.page.evaluate(input => globalThis.controlledFundingFixture.bootstrap(input), { password, create: true });
 assert.equal(binding.storageMode, 'legacy'); assert.equal(binding.realIndexedDB, true); assert.equal(binding.realChromeStorage, true);
 const review = { caseId: 'public-fictional-funding-case', reviewId: hash('public-fictional-review'), operationId: 'public-fictional-wow-operation', walletFingerprint: binding.wallet32, backendUrl: 'https://api.smirk.cash/api/v1', validUntil: Date.now() + 60000 };
 const campaign = { campaignId: 'public-fictional-funding-campaign', reviewDigest: review.reviewId, network: 'mainnet', caps: { LTC: '1000000000000', WOW: '1000000000000' } };
 let prior = MainnetCampaignBudget.create(join(out, 'budget'), campaign); prior.reserve({ intentId: 'prior-fictional-ltc', caseId: 'prior-case', asset: 'LTC', amount: '100', maxSourceFee: '10', sourceWalletScope: 'prior-fictional-source', backend: 'prior-fictional-backend', targetIdentity: 'prior-fictional-target' }); prior.close();
 budget = MainnetCampaignBudget.open(join(out, 'budget'), campaign);
 const policy = { schema: 1, campaign, walletFingerprint: binding.wallet32, backendUrl: review.backendUrl, saltHex: hash('fictional-outbox-salt'), operations: [{ review, asset: 'wow', sourceAddress: binding.sourceAddress, destination: binding.sourceAddress, amountAtomic: '100000000000', maxSourceFeeAtomic: '1000000' }] };
 const options = { directory: join(out, 'outbox'), policy, expectedPolicySha256: fundingPolicySha256(policy), budget, borrowKey: use => use(key), assertCurrent() { assert.equal(retired, false); } };
 outbox = FundingOutbox.create(options); bridge = fixedBrowserFundingBridge({ page: first.page, popupUrl: first.url, policy, outbox, assertCurrent() { assert.equal(retired, false); } });
 await first.page.exposeBinding(FUNDING_BRIDGE_NAME, (source, raw) => bridge.dispatch(source, raw));
 phase = 'controlled-native-sign';
 const pending = first.page.evaluate(review => globalThis.controlledFundingFixture.operate(review), review);
 await first.page.getByTestId('operation-password').fill(password); await first.page.getByTestId('operation-password-confirm').click();
 const result = await bounded(pending, 60000); assert.equal(result.ok, true); assert.equal(result.sharedAssessmentAndWirePermit, true); assert.equal(result.posts, 1); assert.match(result.txid, /^[0-9a-f]{64}$/);
 assert.ok(result.vector&&result.vector.transaction32===result.txid&&/^(?:[0-9a-f]{2})+$/.test(result.vector.wireHex)&&result.vector.keyImages32.every(value=>/^[0-9a-f]{64}$/.test(value)));
 await writeFile(join(out,'public-wow-native-vector.json'),JSON.stringify({schema:1,kind:'fictional-native-wow-wire',...result.vector,financialAuthority:false})+'\n',{flag:'wx',mode:0o600});
 const retained = outbox.inspect(); assert.equal(retained.operations[0].reportedOutcome, 'submitted'); assert.equal(retained.operations[0].txid, result.txid);
 phase = 'first-owner-retirement'; await first.page.evaluate(() => globalThis.controlledFundingFixture.lock()); await close();
 // Reopen while no browser remains, preserving the actual original campaign.
 phase = 'outbox-recovery-open'; outbox.close(); outbox = FundingOutbox.open({ ...options, assertCurrent() {} });
 assert.equal(outbox.inspect().control, 'recovery_only');
 phase = 'cold-browser-open'; const cold = await open();
 phase = 'cold-owner-unlock';
 const reopened = await cold.page.evaluate(input => globalThis.controlledFundingFixture.bootstrap(input), { password, create: false, expectedWallet32: binding.wallet32 });
 phase = 'cold-wallet-binding'; assert.equal(reopened.wallet32, binding.wallet32);
 phase = 'cold-storage-mode'; assert.equal(reopened.storageMode, binding.storageMode);
 let duplicateCause;
 bridge = fixedBrowserFundingBridge({ page: cold.page, popupUrl: cold.url, policy, outbox, assertCurrent() { assert.equal(retired, false); } });
 await cold.page.exposeBinding(FUNDING_BRIDGE_NAME, async (source, raw) => { const value = await bridge.dispatch(source, raw); if (!value.ok) duplicateCause = value.cause; return value; });
 phase = 'cold-recovery-duplicate-refusal';
 const duplicate = cold.page.evaluate(review => globalThis.controlledFundingFixture.operate(review), review);
 await cold.page.getByTestId('operation-password').fill(password); await cold.page.getByTestId('operation-password-confirm').click();
 const repeated = await bounded(duplicate, 10000); assert.equal(repeated.ok, false); assert.equal(repeated.posts, 0); assert.equal(repeated.queries, 0);
 assert.equal(duplicateCause, 'outbox_recovery_only_or_revoked');
 phase = 'cold-owner-lock'; await cold.page.evaluate(() => globalThis.controlledFundingFixture.lock());
 phase = 'cold-owner-retirement'; await close();
 phase = 'network-readback'; assert.equal(blocked, 0);
 phase = 'page-error-readback'; assert.equal(pageErrors, 0);
 phase = 'campaign-readback'; const totals = budget.snapshot().cumulativeReserved;
 assert.equal(totals.LTC, '110'); assert.equal(totals.WOW, '100001000000');
 phase = 'source-after-readback'; const sourceAfter = await sourceSnapshot(sourcePaths); assert.deepEqual(sourceAfter, sourceBefore);
 await writeFile(join(out, 'source-after.json'), JSON.stringify(sourceAfter, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
 assert.equal(hash(await readFile(join(wallet, 'smirk_wasm.js'))), EXPECTED_JS); assert.equal(hash(await readFile(join(wallet, 'smirk_wasm_bg.wasm'))), EXPECTED_WASM);
 const receipt = { schema: 1, ok: true, kind: 'controlled-browser-funding-component-proof', source: ROOT, browser: 'owned persistent Chromium extension',
  walletJavascriptSha256: EXPECTED_JS, walletWasmSha256: EXPECTED_WASM, browserGraphAndFixedParentsBeforeAfterMatch: true, compilerVirtualInputs: virtualInputs, sourceBeforeSha256: hash(await readFile(join(out, 'source-before.json'))), sourceAfterSha256: hash(await readFile(join(out, 'source-after.json'))), compilerMetafileSha256: hash(await readFile(join(out, 'metafile.json'))), wallet32: binding.wallet32, sourceAddressSha256: hash(binding.sourceAddress),
  realChromeStorage: true, realIndexedDB: true, realWebLocks: true, storageMode: binding.storageMode, actualNativeWalletSigner: true,
  syntheticOutputAndTransport: true, sharedAssessmentAndWirePermit: result.sharedAssessmentAndWirePermit, actualEncryptedOutbox: true, originalReopenedCumulativeBook: true, nativeSubmittedReports: 1,
  coldSameProfileReadback: true, freshProfileSubstitutionRefused: true, duplicatePostRefused: true, coldDuplicateQueries: repeated.queries, duplicateCause, outboxReopenRecoveryOnly: true, poisonedOutboxWriterRetained: true, profileRetained: true,
  contextClosed: retired, processGroupAbsenceIndependentlyProven: false, liveCustodyBorrowQualified: false, existingAccountAuthQualified: false,
  operatorEntrypointQualified: false, financialActivation: false, settlementQualified: false };
 return { out, receipt };
}
let result, primary;
try { result = await main(); }
catch (error) {
 const name = ['AssertionError','Error','TypeError','FundingOutboxError','FundingBridgeRefusal'].includes(error?.name) ? error.name : 'caught-error';
 const code = ['ERR_ASSERTION','ENOENT','EEXIST'].includes(error?.code) ? error.code : null;
 primary = { ok: false, phase, name, code, financialActivation: false };
}
finally {
 password = ''; bridge?.revoke();
 if (context) { try { const browser = context.browser(); await bounded(context.close(), 15000); retired = !!browser && !browser.isConnected(); } catch { retired = false; } }
 // Unknown browser retirement retains both writer files; never infer child exit.
 if (retired) {
  let outboxRetired = true;
  try { outbox?.close(); } catch { outboxRetired = false; primary ??= { ok: false, phase: 'outbox-retirement', financialActivation: false }; }
  // Unknown outbox retirement also retains the shared campaign writer.
  if (outboxRetired) try { budget?.close(); } catch { primary ??= { ok: false, phase: 'budget-retirement', financialActivation: false }; }
 } else primary ??= { ok: false, phase: 'browser-retirement-unknown', financialActivation: false };
 key?.fill(0);
}
if (primary) { console.error(JSON.stringify(primary)); process.exitCode = 1; }
else if (result) {
 await writeFile(join(result.out, 'results.json'), JSON.stringify(result.receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
 console.log(JSON.stringify({ ok: true, receipt: join(result.out, 'results.json'), sha256: hash(await readFile(join(result.out, 'results.json'))), financialActivation: false }));
}
