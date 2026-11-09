import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtemp, writeFile, readFile, rm, chmod, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { admitReadyBackup, admitReadyBackupRealms, validateReadyBackupSummary, validateReadyBackupContinuitySummary, allowedReadyBackupRequest, syntheticLtcPreflight, retireReadyBackupResources, withReadyBackupPage, isReadyBackupEvent, finalizeReadyBackupReport, readyBackupFailureDiagnostic, validateReadyBackupDiagnostic, READY_BACKUP_RUN_SCOPE, main } from './basicswap-native-ready-backup.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');
const root = '/owned/worktree';
const args = out => ['--admission', root + '/admission.json', '--admission-sha', hash('public admission'), '--peer-pkg', root + '/peer', '--wallet-pkg', root + '/wallet', '--out', out, '--browser', 'chromium'];
const expected = { productWasmDigest32: hash('public product'), walletWasmDigest32: hash('public wallet') };
const result = () => ({ schema: 1, kind: 'synthetic-ready-backup', state: 'authenticated-prefunding-export', archiveDigest32: hash('public archive label'), archiveBytes: 1024,
  metadataDigest32: hash('public metadata'), descriptorDigest32: hash('public descriptor'), ...expected, originalProduct: true, firstWatchAcknowledged: true, archiveAuthenticated: true,
  unsignedReservation: true, observedWalletFundingSigns: 0, forbiddenFinancialRequests: 0, privilegedChromeStorage: false });
test('fixed producer CLI admits only explicit roles and literal supported browser', () => {
  const value = admitReadyBackup(args(root + '/new-output'), {}); assert.ok(Object.isFrozen(value)); assert.equal(value.browser, 'chromium');
  for (const input of [[], args('relative'), args(root + '/new-output').slice(0, -2), [...args(root + '/new-output'), '--archive', '/unread'], args(root + '/peer/nested'), args(root + '/').map((v, i) => i === 11 ? 'firefox' : v)]) assert.throws(() => admitReadyBackup(input, {}));
  for (const name of ['VITE_NATIVE', 'NODE_OPTIONS', 'PWDEBUG', 'SMIRK_NATIVE_SWAP_ADMISSION', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH']) assert.throws(() => admitReadyBackup(args(root + '/new-output'), { [name]: 'public override' }));
});
test('existing output refuses before unavailable artifacts, tooling or browser work', async () => {
  const out = await mkdtemp(join(tmpdir(), 'ready-backup-guard-')); const marker = join(out, 'retained');
  try { await writeFile(marker, 'public retained marker'); await assert.rejects(main(args(out), {}), error => error.code === 'EEXIST'); assert.equal(await readFile(marker, 'utf8'), 'public retained marker'); }
  finally { await rm(out, { recursive: true, force: true }); }
});
test('authority closure refuses source/foreign Core, duplicate wrappers and missing actual owner', () => {
  const modules = new Set(['keystore.js', 'api/client.js', 'chain/registry.js', 'swaps/basicswap/protocol-bridge-host.js'].map(name => root + '/packages/core/dist/' + name));
  modules.add(root + '/packages/wasm/dist/index.js'); modules.add(root + '/packages/extension/src/popup/protocol-owner.tsx'); modules.add(root + '/packages/extension/src/popup/wasm-init.ts');
  admitReadyBackupRealms(modules, root);
  for (const extra of [root + '/packages/core/src/keystore.ts', '/foreign/packages/core/dist/keystore.js', root + '/packages/wasm/src/index.ts', '/foreign/packages/wasm/dist/index.js']) assert.throws(() => admitReadyBackupRealms(new Set([...modules, extra]), root));
  const missing = new Set(modules); missing.delete(root + '/packages/extension/src/popup/protocol-owner.tsx'); assert.throws(() => admitReadyBackupRealms(missing, root));
});
test('public result is closed, bounded and never credits financial or privileged storage authority', () => {
  assert.ok(Object.isFrozen(validateReadyBackupSummary(result(), expected)));
  for (const bad of [null, [], { ...result(), archive: new Uint8Array(1) }, { ...result(), archiveBytes: 0 }, { ...result(), archiveBytes: 32 * 1024 * 1024 + 1 },
    { ...result(), firstWatchAcknowledged: false }, { ...result(), unsignedReservation: false }, { ...result(), observedWalletFundingSigns: 1 }, { ...result(), privilegedChromeStorage: true }, { ...result(), productWasmDigest32: hash('wrong') }]) assert.throws(() => validateReadyBackupSummary(bad, expected));
  let invoked = false; const accessor = result(); Object.defineProperty(accessor, 'archiveDigest32', { get() { invoked = true; return hash('unused'); } }); assert.throws(() => validateReadyBackupSummary(accessor, expected)); assert.equal(invoked, false);
});
test('application routes remain fixed loopback sources, never signing or transaction submission', () => {
  const origin = 'http://127.0.0.1:12345', files = new Set(['/backup-fixture.js']);
  for (const path of ['/wallet/heights', '/capabilities']) assert.equal(allowedReadyBackupRequest(origin + '/api/v1' + path, origin, files), true);
  for (const path of ['/wallet/lws/unspent_outs', '/wallet/lws/wow_watch', '/wallet/utxo/ltc_evidence']) assert.equal(allowedReadyBackupRequest(origin + '/api/v1' + path, origin, files, 'POST'), true);
  for (const path of ['/wallet/utxo/broadcast', '/wallet/lws/submit_tx', '/wallet/lws/wow_evidence', '/wallet/lws/random_outs', '/unknown']) assert.equal(allowedReadyBackupRequest(origin + '/api/v1' + path, origin, files, 'POST'), false);
  for (const value of ['https://external.invalid/', origin + '/?secret=unused', origin + '/#x', origin.replace('127.0.0.1', 'localhost') + '/', origin.replace('12345', '12346') + '/']) assert.equal(allowedReadyBackupRequest(value, origin, files), false);
});
test('synthetic LTC source supplies actual linked header bytes and unknown null roles', () => {
  const body = { lock_txid: hash('lock'), refund_txid: hash('refund'), claim_txid: hash('claim'), lock_script_pubkey: '00', refund_script_pubkey: '01' };
  const value = syntheticLtcPreflight(body); assert.equal(value.lock, null); assert.equal(value.claim, null); assert.equal(value.refund, null); assert.deepEqual(value.unspent.lock.rows, []);
  const headers = value.tip.headers; assert.equal(headers.length, 11);
  for (let i = 1; i < headers.length; i++) { const previous = Buffer.from(headers[i - 1].hex, 'hex'), current = Buffer.from(headers[i].hex, 'hex'); const digest = createHash('sha256').update(createHash('sha256').update(previous).digest()).digest(); assert.ok(current.subarray(4, 36).equals(digest)); }
  const advanced = syntheticLtcPreflight({ ...body, prior_tip_height: value.tip.height, prior_tip_hash: value.tip.hash }); assert.equal(advanced.prior_anchor.hash, value.tip.hash);
  for (const bad of [{ ...body, arbitrary_rpc: true }, { ...body, lock_txid: 'bad' }, { ...body, prior_tip_height: '105', prior_tip_hash: hash('wrong') }]) assert.throws(() => syntheticLtcPreflight(bad));
});
test('retirement attempts every independent resource and preserves actual failure identity', async () => {
  const error = new Error('Public inert retirement refusal'), attempted = [];
  await assert.rejects(retireReadyBackupResources([() => { attempted.push('relay'); throw error; }, async () => { attempted.push('http'); }]), failure => failure instanceof AggregateError && failure.errors.includes(error));
  assert.deepEqual(attempted, ['relay', 'http']);
});
let fixtureModule, fixtureLoader;
after(async () => { await fixtureLoader?.unregister(); });
function fixtureHelper() {
  return fixtureModule ??= (async () => {
    const { register } = await import('tsx/esm/api');
    fixtureLoader = register({ namespace: 'ready-backup-unit-fixture' });
    return fixtureLoader.import(new URL('../fixtures/native-ready-backup.ts', import.meta.url).href, import.meta.url);
  })();
}
test('actual prompt helper observes an already failed operation and never waits for an absent dialog', async () => {
  const { approveReadyBackupOperation } = await fixtureHelper(), original = globalThis.document; let queried = 0; const refusal = new Error('Public inert operation refusal');
  globalThis.document = { querySelector() { queried++; return null; } };
  try { await assert.rejects(approveReadyBackupOperation(Promise.reject(refusal), '', [{ control: 'protocol-stage-confirm', title: 'Fixed', passwordDescription: 'Fixed' }]), error => error === refusal); assert.ok(queried > 0); }
  finally { globalThis.document = original; }
});
test('actual prompt helper submits once and does not refill a busy password verifier', async () => {
  const { approveReadyBackupOperation } = await fixtureHelper(), original = globalThis.document; const password = randomBytes(32).toString('hex'); let finish, fills = 0, clicks = 0, confirmed = false;
  const operation = new Promise(resolve => { finish = resolve; }); const input = { disabled: false, closest: () => ({ querySelector: () => ({ textContent: 'Fixed password action' }) }), dispatchEvent() {}, set value(value) { fills++; assert.ok(value === password); } };
  const confirm = { disabled: false, click() { clicks++; input.disabled = true; setTimeout(() => finish('terminal'), 1); } };
  const stage = { closest: () => ({ querySelector: () => ({ textContent: 'Fixed stage' }) }), click() { confirmed = true; } };
  globalThis.document = { querySelector(selector) { if (selector.includes('protocol-stage-confirm')) return confirmed ? null : stage; if (selector.includes('operation-password-confirm')) return confirmed ? confirm : null; if (selector.includes('operation-password')) return confirmed ? input : null; return null; } };
  try { assert.equal(await approveReadyBackupOperation(operation, password, [{ control: 'protocol-stage-confirm', title: 'Fixed stage', passwordDescription: 'Fixed password action' }]), 'terminal'); assert.equal(fills, 1); assert.equal(clicks, 1); }
  finally { globalThis.document = original; finish('terminal'); }
});

test('unexpected concurrent confirmation is refused without any click', async () => {
  const { approveReadyBackupOperation } = await fixtureHelper(), original = globalThis.document; let finish, clicked = false;
  const operation = new Promise(resolve => { finish = resolve; });
  const button = { click() { clicked = true; }, closest: () => ({ querySelector: () => ({ textContent: 'Fixed' }) }) };
  globalThis.document = { querySelector(selector) { return selector.includes('protocol-stage-confirm') || selector.includes('settlement-approve') ? button : null; } };
  try { await assert.rejects(approveReadyBackupOperation(operation, '', [{ control: 'protocol-stage-confirm', title: 'Fixed', passwordDescription: 'Fixed' }])); assert.equal(clicked, false); }
  finally { globalThis.document = original; finish(); }
});

test('nonprivate output parent refuses before unavailable inputs or tooling', async () => {
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'ready-backup-parent-'));
  try { await chmod(parent, 0o750); await assert.rejects(main(args(join(parent, 'new-output')), {})); }
  finally { await chmod(parent, 0o700); await rm(parent, { recursive: true, force: true }); }
});

test('actual context adapter installs routes before creating and owning the real page', async () => {
  const order = [], page = { async goto() { order.push('goto'); }, async bringToFront() { order.push('foreground'); }, async evaluate() { order.push('evaluate'); return 'public'; }, async close() { order.push('close'); } };
  const context = { async route() { order.push('route'); }, async routeWebSocket() { order.push('websocket'); }, async newPage() { order.push('newPage'); return page; } };
  const value = await withReadyBackupPage(context, async actual => { assert.equal(actual, context); await actual.route(); await actual.routeWebSocket(); }, async actual => { assert.equal(actual, page); await actual.goto(); await actual.bringToFront(); return actual.evaluate(); });
  assert.equal(value, 'public'); assert.deepEqual(order, ['route', 'websocket', 'newPage', 'goto', 'foreground', 'evaluate']);
  const failures = []; try { await withReadyBackupPage(context, async () => {}, async () => { throw undefined; }); } catch (error) { failures.push(error); }
  assert.deepEqual(failures, [undefined]); assert.equal(order.includes('close'), false);
});
test('relay and incoming event admission requires the actual protocol tag pair', () => {
  assert.equal(isReadyBackupEvent({ kind: 4859, tags: [['t', 'bsx']] }), true);
  for (const tags of [[['bsx']], [['t', 'other']], [['other', 'bsx']], [null], []]) assert.equal(isReadyBackupEvent({ kind: 4859, tags }), false);
  assert.equal(isReadyBackupEvent({ kind: 1, tags: [['t', 'bsx']] }), false);
});
test('report write failure preserves all primary and cleanup causes including falsy values', async () => {
  const writeError = new Error('Public inert write refusal'); let written;
  const values = [undefined, false, 0, null], failures = values.map((error, index) => ({ stage: index ? 'retirement' : 'primary', error }));
  await assert.rejects(finalizeReadyBackupReport({ status: 'failed' }, failures, async value => { written = value; throw writeError; }), error => error instanceof AggregateError && error.errors.length === 5 && error.errors.every((value, index) => value === [...values, writeError][index]));
  assert.equal(written.status, 'failed'); let caught = false;
  try { await finalizeReadyBackupReport({}, [{ stage: 'primary', error: undefined }], async () => {}); } catch (error) { caught = true; assert.ok(error instanceof AggregateError); assert.equal(error.errors[0], undefined); } assert.equal(caught, true);
  assert.equal((await finalizeReadyBackupReport({ status: 'passed' }, [], async () => {})).status, 'passed');
});
test('operation rejection during password input yield preserves undefined and prevents late confirm', async () => {
  const { approveReadyBackupOperation } = await fixtureHelper(), original = globalThis.document; let reject, confirmed = false, clicked = 0;
  const operation = new Promise((_, fail) => { reject = fail; });
  const input = { disabled: false, closest: () => ({ querySelector: () => ({ textContent: 'Fixed password' }) }), set value(_) {}, dispatchEvent() { queueMicrotask(() => reject(undefined)); } };
  const stage = { closest: () => ({ querySelector: () => ({ textContent: 'Fixed stage' }) }), click() { confirmed = true; } };
  globalThis.document = { querySelector(selector) { if (selector.includes('protocol-stage-confirm')) return confirmed ? null : stage; if (selector.includes('operation-password-confirm')) return { disabled: false, click() { clicked++; } }; if (selector.includes('operation-password')) return confirmed ? input : null; return null; } };
  let caught = false;
  try { await approveReadyBackupOperation(operation, '', [{ control: 'protocol-stage-confirm', title: 'Fixed stage', passwordDescription: 'Fixed password' }]); }
  catch (error) { caught = true; assert.equal(error, undefined); }
  finally { globalThis.document = original; }
  assert.equal(caught, true); assert.equal(clicked, 0); await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(clicked, 0);
});

test('outer browser owner receives control without awaiting an inner page close', async () => {
  let closes = 0, outerRetired = false;
  const page = { close() { closes++; return new Promise(() => {}); } };
  const context = { async newPage() { return page; } };
  try { await withReadyBackupPage(context, async () => {}, async actual => { assert.equal(actual, page); throw false; }); }
  catch (error) { assert.equal(error, false); }
  finally { outerRetired = true; }
  assert.equal(outerRetired, true); assert.equal(closes, 0);
});
test('missing report retains separate safe CLI diagnostics without raw thrown payloads', async () => {
  const retirement = Object.assign(new Error('PRIVATE_PAYLOAD'), { code: 'ETIMEDOUT' });
  const write = Object.assign(new Error('PRIVATE_PATH'), { code: 'EACCES' });
  let captured;
  try { await finalizeReadyBackupReport({}, [{ stage: 'primary', error: undefined }, { stage: 'retirement', error: retirement }], async () => { throw write; }); } catch (error) { captured = error; }
  assert.ok(captured instanceof AggregateError); assert.deepEqual(captured.errors, [undefined, retirement, write]);
  const safe = readyBackupFailureDiagnostic(captured); assert.deepEqual(safe.map(row => row.stage), ['primary', 'retirement', 'report-write']);
  assert.equal(safe[1].cause, 'ETIMEDOUT'); assert.equal(safe[2].cause, 'EACCES'); assert.equal(JSON.stringify(safe).includes('PRIVATE_'), false); assert.ok(Object.isFrozen(safe));
  assert.equal(JSON.stringify(readyBackupFailureDiagnostic(new AggregateError([write], 'PRIVATE_PAYLOAD'))).includes('PRIVATE_'), false);
});

test('native peer refusal projection uses only bounded own data and never invokes diagnostic accessors', async () => {
  const { projectReadyBackupRefusal } = await fixtureHelper();
  const receipt = { schema: 1, kind: 'Refused', cause: 'Public static peer refusal', notWritten: null, operation: 0n };
  const safe = projectReadyBackupRefusal(receipt);
  assert.equal(safe.cause, 'native-peer-refused'); assert.match(safe.causeDigest32, /^[0-9a-f]{64}$/); assert.equal(JSON.stringify(safe).includes(receipt.cause), false);
  assert.equal(safe.causeDigest32, projectReadyBackupRefusal({ ...receipt }).causeDigest32);
  assert.notEqual(safe.causeDigest32, projectReadyBackupRefusal({ ...receipt, cause: 'Other public static refusal' }).causeDigest32);
  let invoked = false; const accessor = { ...receipt }; Object.defineProperty(accessor, 'cause', { get() { invoked = true; throw new Error('Private payload withheld'); } });
  for (const value of [accessor, { cause: receipt.cause }, { ...receipt, operation: 1n }, { ...receipt, schema: 2 }, { ...receipt, extra: true }, { ...receipt, cause: 'x'.repeat(257) }, { ...receipt, cause: 'nonprintable\n' }, undefined]) {
    assert.deepEqual(projectReadyBackupRefusal(value), { cause: 'unknown-refusal', causeDigest32: null });
  }
  assert.equal(invoked, false); assert.deepEqual(projectReadyBackupRefusal({ cause: 'clock' }), { cause: 'clock', causeDigest32: null });
});

test('only fixed ACK and peer subphases with closed refusal metadata enter the report', () => {
  for (const phase of ['ack-answer','ack-publish','ack-listener','peer-bid','bid-delivery','bid-wait','bid-verify']) {
    const accepted = validateReadyBackupDiagnostic({ phase, cause: 'native-peer-refused', causeDigest32: hash('public refusal') }); assert.equal(accepted.phase, phase); assert.ok(Object.isFrozen(accepted));
  }
  for (const value of [{ phase:'arbitrary',cause:'clock',causeDigest32:null },{ phase:'peer-bid',cause:'raw private error',causeDigest32:null },{ phase:'peer-bid',cause:'native-peer-refused',causeDigest32:null },{ phase:'peer-bid',cause:'clock',causeDigest32:hash('wrong') },{ phase:'peer-bid',cause:'clock',causeDigest32:null,raw:'withheld' }]) assert.throws(() => validateReadyBackupDiagnostic(value));
  let invoked = false; const value = { phase:'peer-bid',cause:'clock',causeDigest32:null }; Object.defineProperty(value, 'cause', { get() { invoked = true; return 'clock'; } }); assert.throws(() => validateReadyBackupDiagnostic(value)); assert.equal(invoked,false);
});

test('synthetic timing leaves the real 600-second materializer budget after a bounded handshake', async () => {
  const { readyBackupSyntheticTiming } = await fixtureHelper(), now = 1800000000;
  for (const remaining of [840,841,900,1199,1200,1320,1800,3600]) {
    const actualExpiry = (now+remaining)*1000+999, value = readyBackupSyntheticTiming(now,actualExpiry);
    assert.ok(Object.isFrozen(value)); assert.ok(value.timeValid-120>=600);
    for (const preOfferDelay of [0,1,60,120]) {
      const sentAt=now+preOfferDelay, offerExpiresAt=sentAt+value.timeValid;
      assert.ok(offerExpiresAt<=value.deadline); assert.ok(offerExpiresAt-(sentAt+120)>=600);
    }
    assert.ok(now+value.timeValid<=Math.floor(actualExpiry/1000)); assert.ok(value.deadline<=Math.floor(actualExpiry/1000));
    assert.equal(value.deadline,Math.min(now+1800,Math.floor(actualExpiry/1000)));
    assert.equal(value.timeValid,Math.min(1200,remaining-120));
  }
  const unlimited = readyBackupSyntheticTiming(now); assert.equal(unlimited.deadline,now+1800); assert.equal(unlimited.timeValid,1200);
});
test('synthetic timing refuses expired, too-short, fractional, nonfinite and overflow setup', async () => {
  const { readyBackupSyntheticTiming } = await fixtureHelper(), now = 1800000000;
  for (const value of [NaN,Infinity,-1,now+0.5,Number.MAX_SAFE_INTEGER,Math.floor(Number.MAX_SAFE_INTEGER/1000)]) assert.throws(()=>readyBackupSyntheticTiming(value));
  for (const value of [NaN,Infinity,-1,0,(now+840)*1000+0.5,Number.MAX_SAFE_INTEGER+1,(now-1)*1000,(now+839)*1000+999]) assert.throws(()=>readyBackupSyntheticTiming(now,value));
  assert.equal(readyBackupSyntheticTiming(now,(now+840)*1000).timeValid,720);
});

test('actual fixture guard branding projects only known local failures, never caller labels or copies', async () => {
  const { approveReadyBackupOperation, projectReadyBackupRefusal } = await fixtureHelper(), original = globalThis.document;
  let finish; const operation = new Promise(resolve => { finish = resolve; });
  const button = { click() { throw new Error('Unexpected test click'); }, closest: () => ({ querySelector: () => ({ textContent:'Fixed' }) }) };
  globalThis.document = { querySelector(selector) { return selector.includes('protocol-stage-confirm') || selector.includes('settlement-approve') ? button : null; } };
  let failure;
  try { await approveReadyBackupOperation(operation,'',[{control:'protocol-stage-confirm',title:'Fixed',passwordDescription:'Fixed'}]); } catch (error) { failure=error; }
  finally { globalThis.document=original; finish(); }
  const safe=projectReadyBackupRefusal(failure); assert.equal(safe.cause,'fixture-guard:unexpected-confirmation'); assert.equal(safe.causeDigest32,null);
  const sameFixture=await fixtureHelper();assert.deepEqual(sameFixture.projectReadyBackupRefusal(failure),safe);
  for (const value of [new Error('archive-association'),Object.assign(new Error('Withheld'),{cause:'fixture-guard:archive-association'}),{cause:safe.cause},{...failure}])
    assert.deepEqual(projectReadyBackupRefusal(value),{cause:'unknown-refusal',causeDigest32:null});
  let invoked=false; const accessor={};Object.defineProperty(accessor,'cause',{get(){invoked=true;throw new Error('Withheld');}});
  assert.deepEqual(projectReadyBackupRefusal(accessor),{cause:'unknown-refusal',causeDigest32:null});assert.equal(invoked,false);
});
test('export report accepts only declared guard labels and fixed export subphases', () => {
  for(const phase of ['export-request','export-returned','archive-open','archive-association','archive-source','archive-final']) {
    const safe=validateReadyBackupDiagnostic({phase,cause:'fixture-guard:archive-association',causeDigest32:null});assert.equal(safe.phase,phase);
  }
  assert.throws(()=>validateReadyBackupDiagnostic({phase:'archive-open',cause:'fixture-guard:arbitrary-caller-label',causeDigest32:null}));
  assert.throws(()=>validateReadyBackupDiagnostic({phase:'arbitrary-export-phase',cause:'fixture-guard:archive-association',causeDigest32:null}));
  assert.throws(()=>validateReadyBackupDiagnostic({phase:'archive-open',cause:'fixture-guard:archive-association',causeDigest32:hash('not applicable')}));
});

test('exact owning backup refusal class has only finite static cause projection', async () => {
  const { projectReadyBackupRefusal } = await fixtureHelper();
  const { NativeSettlementBackupRefusal } = await fixtureLoader.import(new URL('../../core/dist/swaps/basicswap/settlement-backup.js',import.meta.url).href,import.meta.url);
  const actual=new NativeSettlementBackupRefusal('association');
  assert.deepEqual(projectReadyBackupRefusal(actual),{cause:'backup-record:association',causeDigest32:null});
  assert.equal(validateReadyBackupDiagnostic({phase:'archive-open',cause:'backup-record:authentication',causeDigest32:null}).cause,'backup-record:authentication');
  for(const value of [new NativeSettlementBackupRefusal('arbitrary_private_cause'),Object.assign(new Error('Withheld'),{cause:'association'}),{cause:'association'}])
    assert.deepEqual(projectReadyBackupRefusal(value),{cause:'unknown-refusal',causeDigest32:null});
  let invoked=false;Object.defineProperty(actual,'cause',{get(){invoked=true;throw new Error('Withheld');}});
  assert.deepEqual(projectReadyBackupRefusal(actual),{cause:'unknown-refusal',causeDigest32:null});assert.equal(invoked,false);
  assert.throws(()=>validateReadyBackupDiagnostic({phase:'archive-open',cause:'backup-record:arbitrary_private_cause',causeDigest32:null}));
});

test('failed attempt scope never independently claims archive authentication', async () => {
  let written; const primary=new Error('Public inert refusal');
  await assert.rejects(finalizeReadyBackupReport({status:'failed',result:null,scope:READY_BACKUP_RUN_SCOPE},[{stage:'primary',error:primary}],async report=>{written=report;}));
  assert.equal(written.scope.archiveAuthenticationClaim,false);assert.equal(written.result,null);assert.ok(Object.isFrozen(written.scope));
});

test('case association uses the wallet store namespace and rejects the native protocol namespace', async () => {
  const { assertReadyBackupCaseIdentity, projectReadyBackupRefusal } = await fixtureHelper();
  const { settlementCaseId, settlementNamespace } = await fixtureLoader.import(new URL('../../core/dist/swaps/basicswap/settlement-record.js', import.meta.url).href, import.meta.url);
  const walletNamespace = settlementNamespace(hash('public synthetic wallet identity'));
  const nativeNamespace = hash('separate public native protocol namespace');
  assert.notEqual(walletNamespace, nativeNamespace);
  const policy = JSON.stringify({ schema: 1, wowDestination: 'W'.repeat(97), wowMaxFee: '1000000000', wowFeePerWeight: '260000', wowFeeMask: '10000', wowRestoreOrigin: '883200', fundingValidUntil: '2000000000', wowMinConfirmations: 10, ltcLockMinConfirmations: 6, ltcReleaseMarginSeconds: 3600, refundSpendMinConfirmations: 6 });
  const recovery = JSON.stringify({ schema: 1 });
  const descriptorJson = JSON.stringify({ schema: 1, session32: hash('session'), graphDigest32: hash('graph'), sourceV5Digest32: hash('source'), readyLocatorId: hash('locator'), readyPreparedDigest32: hash('prepared'), settlementNamespace32: nativeNamespace, readyAcknowledgementDigest32: hash('acknowledgment'), reservationOperation32: hash('reservation'), planDigest32: hash('plan'), authorityHistory32: hash('history'), backendIdentity32: hash('backend'), unsignedLockTxid: hash('unsigned transaction'), policyJson: policy, policyDigest32: hash(policy), recoveryDescriptorJson: recovery, recoveryDescriptorDigest32: hash(recovery) });
  const caseId = settlementCaseId(walletNamespace, descriptorJson);
  const bundle = { selected: { caseId, descriptorJson }, components: { settlement: { namespace32: walletNamespace } } };
  assert.equal(assertReadyBackupCaseIdentity(bundle), undefined);
  const nativeCaseId = settlementCaseId(nativeNamespace, descriptorJson);
  assert.notEqual(caseId, nativeCaseId);
  for (const changed of [
    { ...bundle, selected: { caseId: nativeCaseId, descriptorJson } },
    { ...bundle, components: { settlement: { namespace32: hash('another wallet store') } } },
  ]) assert.throws(() => assertReadyBackupCaseIdentity(changed), error => projectReadyBackupRefusal(error).cause === 'fixture-guard:archive-association');
});

// Actual private transfer code with inert pages only, never native/export/restore authority.
async function privateHandoffSource() {
  const sourcePath = new URL('./basicswap-native-ready-backup.mjs', import.meta.url);
  let source = await readFile(sourcePath, 'utf8');
  source = source.replace(/from (['"])(\.[^'"]+)\1/g, (_all, _quote, path) => 'from ' + JSON.stringify(new URL(path, sourcePath).href));
  const directory = await mkdtemp(join(tmpdir(), 'ready-handoff-source-')), path = join(directory, 'source.mjs');
  await writeFile(path, source + '\nexport {createReadyBackupHandoff as __handoff,completeReadyBackupRecovery as __complete};\n');
  try { return { api: await import(pathToFileURL(path).href), close: () => rm(directory, {recursive:true}) }; }
  catch (error) { await rm(directory,{recursive:true}); throw error; }
}
function inertHandoff() {
  const origin='http://127.0.0.1:12345',context={},frame={url:()=>origin+'/'};let callback,url=origin+'/';
  const page={mainFrame:()=>frame,context:()=>context,url:()=>url,async exposeBinding(_name,work){callback=work;}};
  const walletWasm=Buffer.from('public inert wallet module bytes'),prepared={walletWasm,recoveryAlgorithm:'BasicSwap/LTC-WOW/leader-settlement/v1',native:{metadata:{buildSourceCommit:'1'.repeat(40),sourceManifestSha256:hash('native inputs'),wasmSha256:expected.productWasmDigest32,moduleSha256:hash('product glue')}}};
  const restore={caseId:hash('case'),descriptorDigest32:hash('descriptor'),metadataDigest32:hash('metadata'),backendUrl:origin+'/api/v1',apiStyle:'namespaced',
    source:{sourceCommit40:prepared.native.metadata.buildSourceCommit,nativeInputsDigest32:prepared.native.metadata.sourceManifestSha256,
      productWasmDigest32:prepared.native.metadata.wasmSha256,productGlueDigest32:prepared.native.metadata.moduleSha256,walletWasmDigest32:hash(walletWasm),algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'}};
  const archive=Buffer.from('public inert encrypted archive label'),summary={...result(),archiveDigest32:hash(archive),archiveBytes:archive.length,descriptorDigest32:restore.descriptorDigest32,metadataDigest32:restore.metadataDigest32,walletWasmDigest32:hash(walletWasm)};
  const payload=()=>({archive:Array.from(archive),archiveDigest32:hash(archive),expected:structuredClone(restore)});
  return {page,context,frame,origin,prepared,restore,archive,summary,payload,source:()=>({page,context,frame}),call:(source,payload)=>callback(source,payload),setUrl:value=>{url=value;}};
}
const handoffDeferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const handoffTurn=()=>new Promise(resolve=>setImmediate(resolve));

test('fixed one-use binding requires its exact page/frame/context/origin before copying',async()=>{
 const f=await privateHandoffSource();
 try{
  for(const wrong of ['page','frame','context','origin']){
   const h=inertHandoff(),owner=f.api.__handoff(h.page,h.context,h.origin,h.prepared);await owner.install();
   const source=h.source();if(wrong==='origin')h.setUrl(h.origin+'/?foreign');else source[wrong]={};
   let payloadRead=false;const hostile={get archive(){payloadRead=true;throw Error('inert diagnostic canary');}};
   await assert.rejects(h.call(source,hostile));assert.equal(payloadRead,false);owner.retireSource();
   await assert.rejects(owner.consume(h.summary,Buffer.alloc(32),async()=>assert.fail('no payload after refusal')));owner.close();
  }
 }finally{await f.close();}
});

test('handoff copies ciphertext once, wipes serialization, retains no getter and consumes once after source retirement',async()=>{
 const f=await privateHandoffSource();
 try{
  const h=inertHandoff(),owner=f.api.__handoff(h.page,h.context,h.origin,h.prepared);await owner.install();const serialized=h.payload();
  await h.call(h.source(),serialized);assert(serialized.archive.every(byte=>byte===0));assert.equal('archive' in owner,false);
  await assert.rejects(owner.consume(h.summary,Buffer.alloc(32),async()=>assert.fail('source is still active')));
  owner.retireSource();let held;
  await owner.consume(h.summary,Buffer.alloc(32),async payload=>{held=payload.archive;assert.equal(hash(held),h.summary.archiveDigest32);assert(Object.isFrozen(payload.expected));assert(Object.isFrozen(payload.expected.source));assert.equal('seed' in payload,false);});
  assert(held.every(byte=>byte===0));await assert.rejects(owner.consume(h.summary,Buffer.alloc(32),async()=>assert.fail('no second consumption')));owner.close();
 }finally{await f.close();}
});

test('duplicate, malformed, oversized or changed handoff data poisons the transfer without raw diagnostics',async()=>{
 const f=await privateHandoffSource();
 try{
  for(const mode of ['duplicate','sparse','oversized','byte','digest','descriptor','source','backend','extra']){
   const h=inertHandoff(),owner=f.api.__handoff(h.page,h.context,h.origin,h.prepared);await owner.install();const value=h.payload();
   if(mode==='duplicate')await h.call(h.source(),h.payload());
   if(mode==='sparse')value.archive=new Array(2);
   if(mode==='oversized')value.archive=new Array(32*1024*1024+1);
   if(mode==='byte')value.archive[0]=256;
   if(mode==='digest')value.archiveDigest32=hash('changed');
   if(mode==='descriptor')value.expected.metadataDigest32='inert diagnostic canary';
   if(mode==='source')value.expected.source.productGlueDigest32=hash('foreign');
   if(mode==='backend')value.expected.backendUrl='https://example.invalid/';
   if(mode==='extra')value.unadmitted='inert diagnostic canary';
   await assert.rejects(h.call(h.source(),value),error=>!String(error).includes('inert diagnostic canary'));
   owner.retireSource();await assert.rejects(owner.consume(h.summary,Buffer.alloc(32),async()=>assert.fail('failed transfer unusable')));owner.close();
  }
 }finally{await f.close();}
});

test('producer terminal and source check precede consumption; all failures wipe buffers and retain falsy primary',async()=>{
 const f=await privateHandoffSource();
 try{
  const h=inertHandoff(),owner=f.api.__handoff(h.page,h.context,h.origin,h.prepared);await owner.install();await h.call(h.source(),h.payload());
  const terminal=handoffDeferred(),passwordBytes=randomBytes(32),order=[];let consumed=false;
  const recovery={handoff:owner,passwordBytes};
  const completed=f.api.__complete(recovery,async()=>{await terminal.promise;owner.retireSource();order.push('producer-terminal');return {status:'passed',result:h.summary};},async()=>{order.push('source-check');},async()=>{consumed=true;order.push('consume');});
  await handoffTurn();assert.equal(consumed,false);terminal.resolve();await completed;
  assert.deepEqual(order,['producer-terminal','source-check','consume','source-check']);assert(passwordBytes.every(byte=>byte===0));
  for(const mode of ['producer','source','consumer','close']){
   const value=inertHandoff(),transfer=f.api.__handoff(value.page,value.context,value.origin,value.prepared);await transfer.install();await value.call(value.source(),value.payload());transfer.retireSource();
   const bytes=randomBytes(32),cleanup=Object.freeze({cause:'inert cleanup'});let calls=0;
   const wrapped={consume:(...args)=>transfer.consume(...args),close(){transfer.close();if(mode==='close')throw cleanup;}};
   await assert.rejects(f.api.__complete({handoff:wrapped,passwordBytes:bytes},async()=>{if(mode==='producer')throw undefined;return {status:'passed',result:value.summary};},async()=>{if(mode==='source')throw undefined;},async()=>{calls++;if(mode==='consumer')throw undefined;}),error=>error instanceof AggregateError&&error.errors[0]===(mode==='close'?cleanup:undefined));
   assert(bytes.every(byte=>byte===0));assert.equal(calls,mode==='producer'||mode==='source'?0:1);
   await assert.rejects(transfer.consume(value.summary,bytes,async()=>assert.fail('no payload after failure')));
  }
 }finally{await f.close();}
});


test('a valid-looking but different archive association is consumed and wiped without retry',async()=>{
 const f=await privateHandoffSource();
 try{
  const h=inertHandoff(),owner=f.api.__handoff(h.page,h.context,h.origin,h.prepared);await owner.install();await h.call(h.source(),h.payload());owner.retireSource();
  await assert.rejects(owner.consume({...h.summary,descriptorDigest32:hash('other descriptor')},Buffer.alloc(32),async()=>assert.fail('wrong association')));
  await assert.rejects(owner.consume(h.summary,Buffer.alloc(32),async()=>assert.fail('mismatch cannot retry')));owner.close();
 }finally{await f.close();}
});

test('actual fixture transfer helper wipes its owned serialization after a rejected fixed binding',async()=>{
 const fixture=new URL('../fixtures/native-ready-backup.ts',import.meta.url);const {build}=await import('esbuild');
 const compiled=await build({stdin:{contents:`export {handoffReadyBackupRecovery as handoff} from ${JSON.stringify(fixture.pathname)};`,loader:'ts',resolveDir:tmpdir()},bundle:true,write:false,format:'esm',platform:'browser',metafile:true,logLevel:'silent',
  plugins:[{name:'pure-actual-fixture-handoff',setup(builder){builder.onResolve({filter:/.*/},args=>args.importer===fixture.pathname?{path:args.path,external:true,sideEffects:false}:undefined);builder.onLoad({filter:/native-ready-backup\.ts$/},async args=>({contents:await readFile(args.path,'utf8')+'\nexport {handoffReadyBackupRecovery};',loader:'ts'}));}}]});
 assert(Object.values(compiled.metafile.outputs).every(value=>value.imports.length===0));
 const {handoff}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
 const old=Object.getOwnPropertyDescriptor(globalThis,'__smirkReadyBackupRecovery');let serialized;const archive=Buffer.from('public inert encrypted bytes');
 Object.defineProperty(globalThis,'__smirkReadyBackupRecovery',{configurable:true,value:async payload=>{serialized=payload.archive;throw undefined;}});
 try{let caught=false;try{await handoff(archive,hash(archive),{});}catch(error){caught=true;assert.equal(error,undefined);}assert(caught);assert(serialized.every(byte=>byte===0));assert.equal(archive.toString(),'public inert encrypted bytes');}
 finally{archive.fill(0);if(old)Object.defineProperty(globalThis,'__smirkReadyBackupRecovery',old);else delete globalThis.__smirkReadyBackupRecovery;}
});

// These extract the actual private owner bodies into inert boundaries; they do not qualify a browser or Core host.
async function savedFileOwners(bindings = {}) {
  const ts = (await import('typescript')).default;
  const source = ts.createSourceFile('owner.mjs', await readFile(new URL('./basicswap-native-ready-backup.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const names=['createFirstLeaderSavedFileInteraction','prepareFirstLeaderSavedFilePage','createReadySavedFileInteraction','normalizeReadySavedFile','inspectReadySavedFile','savedFileFailure','cause'];
  const refusal=source.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='Refusal');assert.ok(refusal);
  const exportCauses=source.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>ts.isIdentifier(item.name)&&item.name.text==='exportGuardCauses'));assert.ok(exportCauses);
  const bodies=refusal.getText(source)+'\n'+exportCauses.getText(source)+'\n'+names.map(name=>{const node=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert.ok(node);return node.getText(source).replace(/^export\s+/,'');}).join('\n');
  const {FundedGuardRefusal}=await import('../../../scripts/basicswap-funded-leader-wasm.mjs');
  const defaults={FundedGuardRefusal,prepareReadyBackupSavedFilePage:async()=>{},prepareReadyQualificationPage:async()=>{},savedFileFailureProjections:new WeakMap(),errno:new Set(),need:(value,cause)=>{if(!value)throw Object.assign(new Error('Inert guard'),{cause});},join,hash,MAX_NATIVE_SETTLEMENT_BACKUP_BYTES:32*1024*1024};
  const values={...defaults,...bindings};return new Function(...Object.keys(values),bodies+'\nreturn {createFirstLeaderSavedFileInteraction,prepareFirstLeaderSavedFilePage,createReadySavedFileInteraction,normalizeReadySavedFile,inspectReadySavedFile,savedFileFailure,cause};')(...Object.values(values));
}
function savedSummary(){return {schema:1,kind:'synthetic-ready-backup-saved-file',state:'authenticated-prefunding-saved-file',platform:'browser',metadataDigest32:hash('metadata'),descriptorDigest32:hash('descriptor'),...expected,
  originalProduct:true,originalHandle:true,firstWatchAcknowledged:true,fileFlowVerified:true,unsignedReservation:true,trustedBlurObserved:true,pendingFileObserved:true,sameMakerResumed:true,canonicalFundingRefused:true,
  observedWalletFundingSigns:0,forbiddenFinancialRequests:0,privilegedChromeStorage:false};}
test('saved-file mode is one fixed terminal option and cannot alter legacy result authority',async()=>{
  const {validateReadyBackupSavedFileSummary}=await import('./basicswap-native-ready-backup.mjs');
  const legacy=admitReadyBackup(args(root+'/fresh'),{});assert.equal(Object.hasOwn(legacy,'savedFile'),false);
  assert.equal(admitReadyBackup([...args(root+'/fresh'),'--saved-file'],{}).savedFile,true);
  for(const suffix of [['--saved-file','true'],['--saved-file','--saved-file'],['--file'],['--saved-file=1']])assert.throws(()=>admitReadyBackup([...args(root+'/fresh'),...suffix],{}));
  assert.ok(Object.isFrozen(validateReadyBackupSavedFileSummary(savedSummary(),expected)));
  for(const value of [result(),{...savedSummary(),archive:new Uint8Array(1)},{...savedSummary(),fileFlowVerified:false},{...savedSummary(),trustedBlurObserved:false},{...savedSummary(),canonicalFundingRefused:false},{...savedSummary(),observedWalletFundingSigns:1},{...savedSummary(),productWasmDigest32:hash('foreign')}])assert.throws(()=>validateReadyBackupSavedFileSummary(value,expected));
  let invoked=false;const value=savedSummary();Object.defineProperty(value,'sameMakerResumed',{get(){invoked=true;return true;}});assert.throws(()=>validateReadyBackupSavedFileSummary(value,expected));assert.equal(invoked,false);
});
async function savedInteractionModel({failure,foreign=false,hold=false,ownerSignal,cleanupFailure=false,waitFailure,unknownPhase=false,statusFailure=false,holdStatus=false,original=false,holdAuxiliary=false}={}){
  const {EventEmitter}=await import('node:events');const events=new EventEmitter(),order=[],origin=original?'chrome-extension://'+'a'.repeat(32):'http://127.0.0.1:9001',pageUrl=origin+(original?'/popup.html':'/');let selected,phase='ready-to-save',auxiliary,closed=0,resume=0,release;
  const bytes=Buffer.from('Public inert ciphertext representation');const identity={isFile:()=>true,isSymbolicLink:()=>false,nlink:1n,uid:BigInt(process.getuid()),mode:0o600n,size:BigInt(bytes.length),dev:1n,ino:2n,birthtimeNs:3n,mtimeNs:4n,ctimeNs:5n};
  const file={chmod:async mode=>{identity.mode=BigInt(mode);order.push('chmod');},stat:async()=>identity,read:async(buffer,offset,length,position)=>{const count=Math.min(length,Math.max(0,bytes.length-position));bytes.copy(buffer,offset,position,position+count);return{bytesRead:count};},close:async()=>{order.push('file-close');if(cleanupFailure)throw false;}};
  let sampleClock=0;const bindings={...(waitFailure?{performance:{now:()=>{sampleClock+=statusFailure==='after-first'?10001:20001;return sampleClock;}}}:{}),prepareReadyBackupSavedFilePage:async(page)=>{assert.equal(page,auxiliary);order.push('disable-focus-emulation');},lstat:async()=>identity,open:async(path,flags)=>{order.push(flags==='wx'?'reserve':'read');return file;},fsConstants:{O_RDONLY:0,O_NOFOLLOW:1}};
  const ownerApi=await savedFileOwners(bindings);const {createReadySavedFileInteraction}=ownerApi;
  const handle={evaluate:async()=>true,dispose:async()=>{closed++;order.push('dispose-input');}};
  const download={page:()=>foreign?{}:page,failure:async()=>null,saveAs:async path=>{assert.equal(typeof path,'string');order.push('saveAs');phase='needs-reopen';if(failure==='save')throw undefined;},cancel:async()=>{order.push('cancel-download');}};
  const chooser={page:()=>page,isMultiple:()=>false,element:()=>handle,setFiles:async path=>{selected=path;assert.equal(typeof path,'string');order.push('setFiles');phase='pending-verification';if(hold)await new Promise(resolve=>{release=resolve;});}};
  let releaseStatus,statusSamples=0;const page={evaluate:async fn=>{statusSamples++;if(holdStatus)await new Promise(resolve=>{releaseStatus=resolve;});const state={getAttribute:name=>{if((statusFailure===true||statusFailure==='after-first'&&statusSamples>1)&&name==='data-suspended')throw undefined;return name==='data-phase'?(unknownPhase?'PRIVATE_DOM_TEXT':phase):waitFailure==='blur'&&name==='data-blur'?'false':'true';}};const resume={getClientRects:()=>phase==='pending-verification'&&waitFailure!=='resume'?[{}]:[]};return new Function('document','getComputedStyle','return ('+fn.toString()+')()')({querySelector:selector=>selector.includes('-state')?state:resume},()=>({visibility:'visible'}));},on:(name,listener)=>events.on(name,listener),off:(name,listener)=>events.off(name,listener),context:()=>context,mainFrame:()=>({url:()=>pageUrl}),url:()=>pageUrl,bringToFront:async()=>{order.push('producer-front');},
    getByTestId(id){return{isVisible:async()=>id.endsWith('save')?phase==='ready-to-save':id.endsWith('reopen')?phase==='needs-reopen':(waitFailure==='resume'?false:phase==='pending-verification'),getAttribute:async name=>{if((statusFailure===true||statusFailure==='after-first'&&statusSamples>1)&&name==='data-suspended')throw undefined;return name==='data-phase'?(unknownPhase?'PRIVATE_DOM_TEXT':phase):waitFailure==='blur'&&name==='data-blur'?'false':'true';},click:async()=>{
      order.push('click:'+id);if(id.endsWith('save')){assert.ok(events.listenerCount('download')>1);events.emit('download',download);}else if(id.endsWith('reopen')){assert.ok(events.listenerCount('filechooser')>1);events.emit('filechooser',chooser);}else{resume++;phase='verified';}
    }};}};
  let releaseAuxiliary,claimed=false;let owner;
  const context={newCDPSession:async()=>({send:async()=>{order.push('disable-focus-emulation');},detach:async()=>{order.push('focus-detach');}}),pages:()=>auxiliary?[page,auxiliary]:[page],newPage:async()=>{order.push('newPage');auxiliary={context:()=>context,url:()=>'about:blank',bringToFront:async()=>{order.push('blur');},close:async()=>{order.push('aux-close');}};if(original){claimed=owner.claimAuxiliaryPage(auxiliary);assert.ok(claimed);assert.equal(owner.claimAuxiliaryPage(auxiliary),false);}if(holdAuxiliary)await new Promise(resolve=>{releaseAuxiliary=resolve;});return auxiliary;}};
  owner=original?ownerApi.createFirstLeaderSavedFileInteraction(page,context,origin,'/owned/new-case',ownerSignal??new AbortController().signal,pageUrl):createReadySavedFileInteraction(page,context,origin,'/owned/new-case',ownerSignal);return{owner,events,page,order,releaseAuxiliary:()=>releaseAuxiliary?.(),get claimed(){return claimed;},diagnose:ownerApi.cause,wrap:ownerApi.savedFileFailure,get selected(){return selected;},get closed(){return closed;},get resumed(){return resume;},release:()=>release?.(),releaseStatus:()=>releaseStatus?.()};
}
test('actual saved-file owner registers events before clicks and chooses only the saved pathname',async()=>{
  const model=await savedInteractionModel();const receipt=await model.owner.run();await model.owner.close();assert.equal(receipt.file.digest32,hash('Public inert ciphertext representation'));assert.equal(model.selected,'/owned/new-case/saved-recovery.smkr');assert.equal(model.resumed,1);
  assert.ok(model.order.indexOf('saveAs')<model.order.indexOf('setFiles'));assert.ok(model.order.indexOf('disable-focus-emulation')<model.order.indexOf('blur'));assert.ok(model.order.indexOf('blur')<model.order.indexOf('setFiles'));assert.ok(model.order.indexOf('aux-close')<model.order.indexOf('click:ready-backup-file-resume'));assert.equal(model.closed,1);assert.equal(model.events.eventNames().length,0);
});
test('actual saved-file owner retains falsy failures and refuses wrong-page events',async()=>{
  for(const options of [{failure:'save'},{foreign:true}]){const model=await savedInteractionModel(options);await assert.rejects(model.owner.run(),error=>options.foreign?error.cause==='saved-file-download-owner':error===undefined);await model.owner.close();assert.equal(model.resumed,0);assert.equal(model.selected,undefined);assert.equal(model.events.eventNames().length,0);}
});
test('close joins a held path selection and forbids late resume',async()=>{
  const model=await savedInteractionModel({hold:true});const operation=model.owner.run();void operation.catch(()=>{});
  while(!model.selected)await new Promise(resolve=>setTimeout(resolve,1));let terminal=false;const closing=model.owner.close();void closing.then(()=>{terminal=true;},()=>{terminal=true;});await new Promise(resolve=>setTimeout(resolve,2));assert.equal(terminal,false);model.release();await assert.rejects(operation);await closing;assert.equal(model.resumed,0);assert.equal(model.closed,1);
});
test('idle duplicate download cannot qualify a successful saved-file interaction',async()=>{
  const model=await savedInteractionModel();await model.owner.run();model.events.emit('download',{page:()=>model.page});await assert.rejects(model.owner.close());assert.equal(model.events.eventNames().length,0);
});
async function actualSavedFlowModel(){
  const ts=(await import('typescript')).default;const source=ts.createSourceFile('fixture.ts',await readFile(new URL('../fixtures/native-ready-backup.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const functions=['readyBackupSavedFileFlow','savedFileFixtureFailure','projectReadyBackupRefusal'];
  const variables=['check','fixtureGuardLabels','fixtureGuardCauses','fixtureFailures','savedFileRefusals','ownerCauses','backupRefusalLabels','backupRefusalCauses'];
  const selected=source.statements.filter(node=>ts.isFunctionDeclaration(node)?functions.includes(node.name?.text):ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>ts.isIdentifier(item.name)&&variables.includes(item.name.text)));
  const compiled=ts.transpileModule(selected.map(node=>node.getText(source).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  const buttons=new Map(),listeners=new Map();const document={body:{append(node){if(node.dataset.testid?.startsWith('ready-backup-file-'))buttons.set(node.dataset.testid,node);}},createElement(){const handlers=new Map();return{dataset:{},addEventListener:(name,fn)=>handlers.set(name,fn),removeEventListener:(name)=>handlers.delete(name),remove(){buttons.delete(this.dataset.testid);},dispatch(value){handlers.get('click')?.({...value,currentTarget:this});}};}};
  const window={addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)};
  await fixtureHelper();const {NativeSettlementBackupRefusal}=await fixtureLoader.import(new URL('../../core/src/swaps/basicswap/settlement-backup.ts',import.meta.url).href,import.meta.url);
  const api=new Function('document','window','approveSavedFileVerification','NativeSettlementBackupRefusal','let phase;'+compiled+';return {flow:readyBackupSavedFileFlow,project:projectReadyBackupRefusal,wrap:savedFileFixtureFailure};')(document,window,work=>work,NativeSettlementBackupRefusal);
  return{...api,buttons,listeners};
}
test('actual private controls invoke fixed methods on the click stack and join the same suspension before resume',async()=>{
  const model=await actualSavedFlowModel(),pending=new Set();let phase='ready-to-save',suspended=false,clicking=false,releaseRead,releasePause,verified=0;
  const settlement={readyBackupFileView:()=>({phase,platform:'browser'}),saveReadyBackupFile:()=>{assert.equal(clicking,true);assert.ok(pending.size>0);phase='needs-reopen';return Promise.resolve();},reopenReadyBackupFile:()=>{assert.equal(clicking,true);assert.ok(pending.size>0);return new Promise(resolve=>{releaseRead=()=>{phase='pending-verification';resolve();};});},verifyReadyBackupFile:async()=>{verified++;phase='verified';}};
  const maker={view:()=>({foregroundSuspended:suspended}),suspendForeground:()=>{suspended=true;return new Promise(resolve=>{releasePause=resolve;});},resumeForeground:()=>{assert.equal(suspended,true);suspended=false;}};
  const work=model.flow(settlement,maker,'',new AbortController().signal,pending,()=>{});
  const button=async kind=>{for(let i=0;i<20;i++){const item=model.buttons.get('ready-backup-file-'+kind);if(item)return item;await new Promise(resolve=>setTimeout(resolve,0));}throw Error('Inert control absent');};
  clicking=true;(await button('save')).dispatch({isTrusted:true});clicking=false;
  clicking=true;(await button('reopen')).dispatch({isTrusted:true});clicking=false;model.listeners.get('blur')({isTrusted:true});releaseRead();await new Promise(resolve=>setTimeout(resolve,0));assert.equal(model.buttons.has('ready-backup-file-resume'),false);releasePause();(await button('resume')).dispatch({isTrusted:true});await work;assert.equal(verified,1);assert.equal(pending.size,0);assert.equal(model.listeners.size,0);
});
test('private saved-file controls reject untrusted and duplicate work without invoking a producer',async()=>{
  const model=await actualSavedFlowModel();let calls=0;const work=model.flow({readyBackupFileView:()=>({phase:'ready-to-save',platform:'browser'}),saveReadyBackupFile:async()=>{calls++;}}, {view:()=>({foregroundSuspended:false})},'',new AbortController().signal,new Set(),()=>{});
  model.buttons.get('ready-backup-file-save').dispatch({isTrusted:false});await assert.rejects(work);assert.equal(calls,0);assert.equal(model.listeners.size,0);
});

test('saved-file events outside their immediate action and foreign main frames refuse without a click',async()=>{
  const model=await savedInteractionModel();model.events.emit('download',{page:()=>model.page});await assert.rejects(model.owner.run());await model.owner.close();assert.equal(model.order.some(item=>item.startsWith('click:')),false);
  const foreign=await savedInteractionModel();foreign.page.mainFrame=()=>({url:()=>'http://127.0.0.1:9002/'});await assert.rejects(foreign.owner.run());await foreign.owner.close();assert.equal(foreign.order.some(item=>item.startsWith('click:')),false);
});
test('ciphertext observer refuses unsafe shape before opening and wipes bounded buffers on failure',async()=>{
  const {constants}=await import('node:fs');let opens=0;
  const shape={isFile:()=>true,isSymbolicLink:()=>false,nlink:1n,uid:BigInt(process.getuid()),mode:0o600n,size:1n,dev:1n,ino:2n,birthtimeNs:3n,mtimeNs:4n,ctimeNs:5n};
  for(const changed of [{isSymbolicLink:()=>true},{nlink:2n},{mode:0o644n},{size:BigInt(32*1024*1024+1)},{size:0n}]){
    const {inspectReadySavedFile}=await savedFileOwners({lstat:async()=>({...shape,...changed}),open:async()=>{opens++;},fsConstants:constants});await assert.rejects(inspectReadySavedFile('/owned/new-case/saved-recovery.smkr'));
  }assert.equal(opens,0);
  let captured,closed=0;const {inspectReadySavedFile}=await savedFileOwners({lstat:async()=>shape,fsConstants:constants,open:async()=>({stat:async()=>shape,read:async buffer=>{captured=buffer;buffer.fill(7);throw false;},close:async()=>{closed++;}})});
  await assert.rejects(inspectReadySavedFile('/owned/new-case/saved-recovery.smkr'),error=>error instanceof AggregateError&&error.errors[0]===false);assert.ok(captured.every(value=>value===0));assert.equal(closed,1);
});
test('actual saved-file control abort retires its pending button and leaves no later action',async()=>{
  const model=await actualSavedFlowModel(),controller=new AbortController();let calls=0;
  const work=model.flow({readyBackupFileView:()=>({phase:'ready-to-save',platform:'browser'}),saveReadyBackupFile:async()=>{calls++;}},{view:()=>({foregroundSuspended:false})},'',controller.signal,new Set(),()=>{});
  const stale=model.buttons.get('ready-backup-file-save');controller.abort();await assert.rejects(work);stale.dispatch({isTrusted:true});assert.equal(calls,0);assert.equal(model.listeners.size,0);
});

test('actual evaluation branch preserves legacy bounds and gives only saved-file its fixed larger bound',async()=>{
 const ts=(await import('typescript')).default;const source=ts.createSourceFile('runner.mjs',await readFile(new URL('./basicswap-native-ready-backup.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let statement;
 const visit=node=>{if(!statement&&ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>ts.isIdentifier(item.name)&&item.name.text==='raw'&&item.initializer?.getText(source).includes('evaluation')))statement=node;ts.forEachChild(node,visit);};visit(source);assert.ok(statement);
 const actual=new (Object.getPrototypeOf(async function(){}).constructor)('options','deadline','evaluation','interactionTask',statement.getText(source)+';return raw;');
 const seen=[];const deadline=async(work,ms)=>{seen.push(ms);return work;};assert.equal(await actual({},deadline,Promise.resolve('legacy'),undefined),'legacy');assert.equal(await actual({savedFile:true},deadline,Promise.resolve('saved'),Promise.resolve('file')),'saved');assert.deepEqual(seen,[120000,420000]);
});

test('post-copy mode normalization checks the owned fd before chmod and closes once',async()=>{
 const {constants}=await import('node:fs');let mode=0o644n,chmods=0,closes=0;
 const stat=()=>({isFile:()=>true,isSymbolicLink:()=>false,nlink:1n,uid:BigInt(process.getuid()),mode,size:12n,dev:1n,ino:2n,birthtimeNs:3n,mtimeNs:4n,ctimeNs:5n});
 const {normalizeReadySavedFile}=await savedFileOwners({lstat:async()=>stat(),fsConstants:constants,open:async()=>({stat:async()=>stat(),chmod:async value=>{chmods++;mode=BigInt(value);},close:async()=>{closes++;}})});
 await normalizeReadySavedFile('/owned/new-case/saved-recovery.smkr');assert.equal(mode,0o600n);assert.equal(chmods,1);assert.equal(closes,1);
 for(const changed of [{isSymbolicLink:()=>true},{nlink:2n},{size:0n},{uid:BigInt(process.getuid())+1n},{size:BigInt(32*1024*1024+1)}]){
  const helper=await savedFileOwners({lstat:async()=>({...stat(),...changed}),open:async()=>{throw Error('must not open');},fsConstants:constants});await assert.rejects(helper.normalizeReadySavedFile('/owned/new-case/saved-recovery.smkr'));
 }
 for(const changed of [{ino:9n},{ctimeNs:99n}]){let altered=false;const helper=await savedFileOwners({lstat:async()=>stat(),fsConstants:constants,open:async()=>({stat:async()=>({...stat(),...changed}),chmod:async()=>{altered=true;},close:async()=>{}})});await assert.rejects(helper.normalizeReadySavedFile('/owned/new-case/saved-recovery.smkr'));assert.equal(altered,false);}
});
test('normalization retains a falsy chmod failure before close failure and safe known diagnostics survive wrappers',async()=>{
 const {constants}=await import('node:fs'),shape={isFile:()=>true,isSymbolicLink:()=>false,nlink:1n,uid:BigInt(process.getuid()),mode:0o644n,size:1n,dev:1n,ino:2n,birthtimeNs:3n,mtimeNs:4n,ctimeNs:5n};const closeError=new Error('PRIVATE_CLOSE');
 const helper=await savedFileOwners({lstat:async()=>shape,fsConstants:constants,open:async()=>({stat:async()=>shape,chmod:async()=>{throw undefined;},close:async()=>{throw closeError;}})});
 await assert.rejects(helper.normalizeReadySavedFile('/owned/new-case/saved-recovery.smkr'),error=>error instanceof AggregateError&&error.errors[0]===undefined&&error.errors[1]===closeError);
 const known=Object.assign(new Error('PRIVATE_LABEL'),{cause:'private-label'});let invoked=false;Object.defineProperty(known,'code',{get(){invoked=true;throw Error('PRIVATE_CODE');}});
 for(const first of [undefined,false,known]){const wrapped=helper.savedFileFailure(true,first,[closeError],'PRIVATE_WRAPPER');const outer=helper.savedFileFailure(true,wrapped,[],'PRIVATE_OUTER');assert.deepEqual(helper.cause(outer),{kind:'unknown',cause:'underlying-payload-withheld'});assert.equal(JSON.stringify(helper.cause(outer)).includes('PRIVATE'),false);}assert.equal(invoked,false);
});

test('actual private guard projection survives saved-flow wrapping and never upgrades an unknown first cause',async()=>{
 const model=await actualSavedFlowModel();const work=model.flow({readyBackupFileView:()=>({phase:'ready-to-save',platform:'browser'})},{view:()=>({foregroundSuspended:false})},'',new AbortController().signal,new Set(),()=>{});
 model.buttons.get('ready-backup-file-save').dispatch({isTrusted:false});let failure;try{await work;}catch(error){failure=error;}
 assert.equal(model.project(failure).cause,'fixture-guard:saved-file-trust');const nested=model.wrap(true,failure,[new Error('PRIVATE_CLEANUP')]);assert.equal(model.project(nested).cause,'fixture-guard:saved-file-trust');
 for(const primary of [undefined,false,null,Object.defineProperty({},'cause',{get(){throw Error('PRIVATE_GETTER');}})]){
  const wrapper=model.wrap(true,primary,[failure]);assert.deepEqual(model.project(wrapper),{cause:'unknown-refusal',causeDigest32:null});assert.equal(JSON.stringify(model.project(wrapper)).includes('PRIVATE'),false);assert.equal(wrapper.errors[0],primary);
 }
});
test('actual run primary remains private and is not duplicated as cleanup after successful drain',async()=>{
 const model=await savedInteractionModel({foreign:true});let primary;try{await model.owner.run();}catch(error){primary=error;}
 await model.owner.close();assert.ok(primary);assert.equal(model.diagnose(primary).cause,'saved-file-download-owner');
 const helper=await savedFileOwners();assert.equal(helper.cause(primary).cause,'underlying-payload-withheld');
 const outer=model.wrap(true,primary,[false],'PRIVATE_WRAPPER');assert.equal(model.diagnose(outer).cause,'saved-file-download-owner');
 for(const first of [undefined,false])assert.equal(model.diagnose(model.wrap(true,first,[primary],'PRIVATE_WRAPPER')).cause,'underlying-payload-withheld');
 let invoked=false;Object.defineProperty(outer,'errors',{get(){invoked=true;throw Error('PRIVATE_ERRORS');}});assert.equal(model.diagnose(outer).cause,'saved-file-download-owner');assert.equal(invoked,false);
});

test('saved-only outer revocation stops all later clicks while held selection remains joined',async()=>{
 const controller=new AbortController(),model=await savedInteractionModel({hold:true,ownerSignal:controller.signal});const work=model.owner.run();void work.catch(()=>{});
 while(!model.selected)await new Promise(resolve=>setTimeout(resolve,1));controller.abort();const closed=model.owner.close();void closed.catch(()=>{});model.release();await assert.rejects(work);await closed;assert.equal(model.resumed,0);assert.equal(model.diagnose(model.wrap(true,undefined,[],'' )).cause,'underlying-payload-withheld');
});

test('actual saved-only finalizer registers the exact close before its bounded race and preserves falsy primary',async()=>{
 const ts=(await import('typescript')).default;const source=ts.createSourceFile('runner.mjs',await readFile(new URL('./basicswap-native-ready-backup.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let finalizer;
 const visit=node=>{if(ts.isTryStatement(node)&&node.finallyBlock){let registers=false;const scan=child=>{if(ts.isCallExpression(child)&&ts.isIdentifier(child.expression)&&child.expression.text==='trackReadyQualificationRetirement')registers=true;ts.forEachChild(child,scan);};scan(node.finallyBlock);if(registers)finalizer=node.finallyBlock;}ts.forEachChild(node,visit);};visit(source);assert.ok(finalizer);
 const helper=await savedFileOwners(),closing=new Promise(()=>{}),order=[];let registered;
 const actual=new (Object.getPrototypeOf(async function(){}).constructor)('interaction','ownerSignal','trackReadyQualificationRetirement','deadline','savedFileFailure','let password="",savedFileDiagnostic;const evaluationCaught=true,evaluationPrimary=undefined;try{}finally'+finalizer.getText(source));
 await assert.rejects(actual({diagnostic(){return Object.freeze({phase:'not-waiting',status:null});},close(){order.push('close');return closing;}},{},(_signal,promise)=>{order.push('register');registered=promise;},async promise=>{order.push('race');assert.equal(promise,registered);throw false;},helper.savedFileFailure),error=>error instanceof AggregateError&&error.errors[0]===undefined&&error.errors[1]===false);
 assert.equal(registered,closing);assert.deepEqual(order,['close','register','race']);
});

test('actual main page focus preparation follows navigation and precedes first fixture work only in saved mode',async()=>{
 const ts=(await import('typescript')).default;const source=ts.createSourceFile('runner.mjs',await readFile(new URL('./basicswap-native-ready-backup.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let statements;
 const visit=node=>{if(ts.isBlock(node)){const items=node.statements;const at=items.findIndex(item=>ts.isExpressionStatement(item)&&ts.isAwaitExpression(item.expression)&&ts.isCallExpression(item.expression.expression)&&ts.isPropertyAccessExpression(item.expression.expression.expression)&&item.expression.expression.expression.name.text==='goto');if(at>=0&&!statements)statements=items.slice(at,at+3);}ts.forEachChild(node,visit);};visit(source);assert.equal(statements?.length,3);
 const run=new Function('page','origin','options','ownerSignal','prepareReadyQualificationPage','return(async()=>{'+statements.map(node=>node.getText(source)).join('\n')+'})();');
 for(const savedFile of [true,false]){const order=[];const page={async goto(){order.push('navigation-initialized');},async bringToFront(){order.push('front');}};await run(page,'http://127.0.0.1:1',{savedFile},{},async actual=>{assert.equal(actual,page);order.push('disable-dom-focus');});assert.deepEqual(order,savedFile?['navigation-initialized','disable-dom-focus','front']:['navigation-initialized','front']);}
});

test('genuine resource close failure stays cleanup failure even when run also failed with a falsy value',async()=>{
 const model=await savedInteractionModel({cleanupFailure:true});let caught=false;try{await model.owner.run();}catch(error){caught=true;assert.equal(error,false);}assert(caught);
 await assert.rejects(model.owner.close(),error=>error instanceof AggregateError&&error.errors[0]===false);assert.equal(model.events.eventNames().length,0);assert.equal(model.resumed,0);
});

test('fulfilled interaction owner cancellation drains while separate verification failure remains the primary',async()=>{
 const controller=new AbortController(),model=await savedInteractionModel({ownerSignal:controller.signal});await model.owner.run();let rejectVerification;const verification=new Promise((_,reject)=>{rejectVerification=reject;});void verification.catch(()=>{});
 controller.abort();await model.owner.close();assert.equal(model.events.eventNames().length,0);rejectVerification(undefined);let caught=false;try{await verification;}catch(error){caught=true;assert.equal(error,undefined);}assert(caught);
});
test('owner cancellation cannot hide an unexpected late foreign download after interaction fulfilled',async()=>{
 const controller=new AbortController(),model=await savedInteractionModel({ownerSignal:controller.signal});await model.owner.run();controller.abort();model.events.emit('download',{page:()=>({})});
 await assert.rejects(model.owner.close(),error=>error instanceof AggregateError);assert.equal(model.events.eventNames().length,0);
});

function continuitySummary(){return {...savedSummary(),kind:'synthetic-ready-backup-fundless-continuity',state:'validated-final-release-refusal',continuityValidated:true,bindingConsumed:true,releaseGranted:false,releaseStage:'release-table',ownerRetired:true,postCheckUnsignedReservation:true};}
test('continuity is a separate fixed terminal producer mode with an exact final-boundary result',()=>{
 const options=admitReadyBackup([...args(root+'/fresh'),'--saved-file-continuity'],{});assert.equal(options.savedFile,true);assert.equal(options.continuity,true);
 assert.equal(Object.hasOwn(admitReadyBackup([...args(root+'/fresh'),'--saved-file'],{}),'continuity'),false);
 for(const suffix of [['--saved-file','--saved-file-continuity'],['--saved-file-continuity','true'],['--saved-file-continuity=1']])assert.throws(()=>admitReadyBackup([...args(root+'/fresh'),...suffix],{}));
 const accepted=validateReadyBackupContinuitySummary(continuitySummary(),expected);assert(Object.isFrozen(accepted));assert.equal(accepted.releaseGranted,false);
 for(const value of [savedSummary(),{...continuitySummary(),bindingConsumed:false},{...continuitySummary(),ownerRetired:false},{...continuitySummary(),postCheckUnsignedReservation:false},{...continuitySummary(),releaseGranted:true},{...continuitySummary(),releaseStage:'source-check'},{...continuitySummary(),observedWalletFundingSigns:1},{...continuitySummary(),forbiddenFinancialRequests:1},{...continuitySummary(),walletWasmDigest32:hash('foreign')},{...continuitySummary(),proof:{}}])assert.throws(()=>validateReadyBackupContinuitySummary(value,expected));
 let reads=0;const accessor=continuitySummary();Object.defineProperty(accessor,'continuityValidated',{get(){reads++;throw Error('PRIVATE_CANARY');}});assert.throws(()=>validateReadyBackupContinuitySummary(accessor,expected));assert.equal(reads,0);
});
test('actual producer consumes only its privately paired original preparation options',async()=>{
 const ts=(await import('typescript')).default,source=ts.createSourceFile('runner.mjs',await readFile(new URL('./basicswap-native-ready-backup.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const fn=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='runPrepared');assert(fn&&fn.body);
 const guard=fn.body.statements.slice(0,3).map(statement=>statement.getText(source)).join('\n'),actual=new Function('preparations','preparationOptions','need','options','prepared',guard+';return true;');
 const preparations=new WeakSet(),optionsByPreparation=new WeakMap(),options={},copy={},prepared={};preparations.add(prepared);optionsByPreparation.set(prepared,options);
 const need=(value)=>{if(!value)throw Error('Inert original-preparation refusal');};
 assert.throws(()=>actual(preparations,optionsByPreparation,need,copy,prepared));assert.equal(preparations.has(prepared),true);
 assert.equal(actual(preparations,optionsByPreparation,need,options,prepared),true);assert.equal(preparations.has(prepared),false);assert.equal(optionsByPreparation.has(prepared),false);assert.throws(()=>actual(preparations,optionsByPreparation,need,options,prepared));
});

test('saved-file waits retain distinct closed boolean snapshots without changing their predicates',async()=>{
 for(const branch of ['blur','resume']){const model=await savedInteractionModel({waitFailure:branch});await assert.rejects(model.owner.run(),error=>error.cause==='saved-file-'+branch+'-deadline');const snapshot=model.owner.diagnostic();assert.equal(snapshot.phase,branch==='blur'?'waiting-trusted-blur':'waiting-resume');assert.equal(snapshot.status.blur,branch!=='blur');assert.equal(snapshot.status.pending,true);assert.equal(snapshot.status.suspended,true);assert.equal(snapshot.status.resumeVisible,false);assert.ok(['needs-reopen','pending-verification'].includes(snapshot.status.phase));assert.equal(model.resumed,0);await model.owner.close();assert.ok(Object.isFrozen(snapshot)&&Object.isFrozen(snapshot.status));}
});

test('wait diagnostics withhold unknown DOM labels and observation failure cannot replace the deadline',async()=>{
 const unknown=await savedInteractionModel({unknownPhase:true});await unknown.owner.run();const snapshot=unknown.owner.diagnostic();assert.equal(snapshot.status.phase,'unknown');assert.equal(JSON.stringify(snapshot).includes('PRIVATE_DOM_TEXT'),false);await unknown.owner.close();
 const failed=await savedInteractionModel({waitFailure:'blur',statusFailure:true});await assert.rejects(failed.owner.run(),error=>error.cause==='saved-file-blur-deadline');assert.equal(failed.owner.diagnostic().status,null);await failed.owner.close();
});

test('held diagnostic observation is bounded while its exact job remains owned until retirement',async()=>{
 const model=await savedInteractionModel({waitFailure:'blur',holdStatus:true});await assert.rejects(model.owner.run(),error=>error.cause==='saved-file-blur-deadline');assert.equal(model.owner.diagnostic().status,null);let terminal=false;const closing=model.owner.close();void closing.then(()=>{terminal=true;});await new Promise(resolve=>setTimeout(resolve,5));assert.equal(terminal,false);model.releaseStatus();await closing;assert.equal(terminal,true);
});

test('a later failed immediate observation clears a previously successful snapshot',async()=>{const model=await savedInteractionModel({waitFailure:'blur',statusFailure:'after-first'});await assert.rejects(model.owner.run(),error=>error.cause==='saved-file-blur-deadline');assert.equal(model.owner.diagnostic().status,null);await model.owner.close();});

test('signed-intent purpose is a literal isolated mode and cannot combine with old source purposes',()=>{
 const value=admitReadyBackup([...args(root+'/postsign'),'--signed-intent'],{});
 assert.equal(value.signedIntent,true);assert.equal(value.savedFile,true);assert.equal(value.continuity,undefined);
 for(const flags of[['--signed-intent','--saved-file'],['--signed-intent','--saved-file-continuity'],['--signed-intent=1'],['--signed-intent','--origin','http://127.0.0.1:1']])assert.throws(()=>admitReadyBackup([...args(root+'/postsign'),...flags],{}));
});
async function postsignPrivateFunctions(names,bindings={}){
 const ts=(await import('typescript')).default,source=ts.createSourceFile('runner.mjs',await readFile(new URL('./basicswap-native-ready-backup.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const functions=names.map(name=>{const declaration=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(declaration);return declaration.getText(source).replace(/^export\s+/,'');}).join('\n');
 const values={need:(ok,cause)=>{if(!ok)throw Object.assign(new Error('Fixed inert refusal'),{cause});},closed:(value,keys)=>{assert.deepEqual(Object.keys(value).sort(),[...keys].sort());return value;},hex:value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value),...bindings};
 return new Function(...Object.keys(values),functions+';return {'+names.join(',')+'};')(...Object.values(values));
}
test('qualification page focus separates failed operation from a successful joined detach',async()=>{
 const controller=new AbortController(),owner={jobs:new Set(),cleanup:[],closed:false};const owners=new WeakMap([[controller.signal,owner]]);let detached=0;const primary=undefined;
 const {prepareReadyQualificationPage}=await postsignPrivateFunctions(['trackReadyQualificationRetirement','prepareReadyQualificationPage'],{persistentLeaderSignals:owners,prepareReadyBackupSavedFilePage:()=>assert.fail('Wrong purpose'),trackReadyBackupSavedFileRetirement:()=>assert.fail('Wrong tracker')});
 const context={newCDPSession:async()=>({send:async()=>{throw primary;},detach:async()=>{detached++;}})};owner.context=context;const page={context:()=>context};
 let caught=false;try{await prepareReadyQualificationPage(page,controller.signal);}catch(error){caught=true;assert.equal(error,primary);}assert(caught);
 await Promise.allSettled([...owner.jobs]);assert.equal(detached,1);assert.deepEqual(owner.cleanup,[]);
});

test('actual persistent qualification owner retains exact profile across two public contexts and requires external physical proof',async()=>{
 const {mkdir,lstat}=await import('node:fs/promises'),out=await realpath(await mkdtemp(join(tmpdir(),'leader-persistent-inert-')));await chmod(out,0o700);
 try{
  const options=admitReadyBackup([...args(out),'--signed-intent'],{}),prepared={},activeLeaderPreparations=new WeakMap([[options,prepared]]),persistentLeaderProfiles=new WeakMap(),persistentLeaderSignals=new WeakMap(),admitted=new WeakSet([options]);
  let releaseObservation;const observationStarted=Promise.withResolvers();const observationTimer=(work,ms)=>{if(ms===250){releaseObservation=work;observationStarted.resolve();return;}return setTimeout(work,ms);};
  const closes=[],launches=[],receipts=[];const context=()=>({serviceWorkers:()=>[{url:()=>`chrome-extension://${'a'.repeat(32)}/recovery-identity.js`}],pages:()=>[],close:async()=>{closes.push('context');}});
  const chromium={executablePath:()=>'/owned/pinned/chromium',async launchPersistentContext(directory,configuration){launches.push({directory,configuration});return context();}};
  class Refusal extends Error{constructor(cause){super('Inert refusal');this.cause=cause;}}
  const {withPersistentLeaderPhase}=await postsignPrivateFunctions(['readyBackupLeaderEntry','ownedLeaderDeadline','withPersistentLeaderPhase'],{setTimeout:observationTimer,admitted,activeLeaderPreparations,persistentLeaderProfiles,persistentLeaderSignals,join,mkdir,lstat,realpath,Refusal,savedFileFailure:(caught,primary,cleanup)=>new AggregateError([...(caught?[primary]:[]),...cleanup],'Inert all-cause refusal')});
  const original=await withPersistentLeaderPhase(chromium,options,prepared,'original',async(_context,_downloads,signal)=>{assert.equal(signal.aborted,false);return 'original';},value=>receipts.push(value));
  assert.equal(original,'original');const first=await lstat(join(out,'profile'),{bigint:true});
  const retry=withPersistentLeaderPhase(chromium,options,prepared,'retry',async()=> 'retry',value=>receipts.push(value));
  await observationStarted.promise;assert.deepEqual(closes,['context']);assert.equal(launches.length,1);
  await assert.rejects(withPersistentLeaderPhase(chromium,options,prepared,'retry',async()=>assert.fail('No overlapping retry')));
  releaseObservation();await retry;const after=await lstat(join(out,'profile'),{bigint:true});
  assert.equal(first.dev,after.dev);assert.equal(first.ino,after.ino);assert.equal(launches[0].directory,launches[1].directory);assert.deepEqual(closes,['context','context']);
  for(const {configuration}of launches){assert.equal(configuration.acceptDownloads,true);assert.equal(configuration.handleSIGTERM,false);assert.equal(configuration.executablePath,'/owned/pinned/chromium');}
  for(const receipt of receipts){assert.equal(receipt.profile.state,'retained');assert.equal(receipt.profile.identityUnchanged,true);assert.equal(receipt.cleanupFailed,false);assert.equal(receipt.physicalProcessProof,'external-supervisor-required');}
  await assert.rejects(withPersistentLeaderPhase(chromium,options,prepared,'retry',async()=>assert.fail('No repeat')));
 }finally{await rm(out,{recursive:true,force:true});}
});
test('actual preparation consumes CLI admission and transfers only its paired one-use runtime identity',async()=>{
 const ts=(await import('typescript')).default,source=ts.createSourceFile('runner.mjs',await readFile(new URL('./basicswap-native-ready-backup.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const body=name=>{const declaration=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(declaration?.body);return declaration.body.statements;};
 const preparation=body('prepareReadyBackup'),run=body('runPrepared'),phase=body('withPersistentLeaderPhase');const runtimeAdmission=run.slice(0,run.findIndex(statement=>ts.isIfStatement(statement))+1);
 const registration=preparation.filter(statement=>ts.isExpressionStatement(statement)&&ts.isCallExpression(statement.expression)&&ts.isPropertyAccessExpression(statement.expression.expression)&&['preparations','preparationOptions'].includes(statement.expression.expression.expression.getText(source)));
 const admitted=new WeakSet(),preparations=new WeakSet(),preparationOptions=new WeakMap(),activeLeaderPreparations=new WeakMap(),options=admitReadyBackup([...args(root+'/transition'),'--signed-intent'],{}),prepared=Object.freeze({});admitted.add(options);
 const need=ok=>{if(!ok)throw Error('Inert authority refused');},values={admitted,preparations,preparationOptions,activeLeaderPreparations,need};
 const actual=(statements,extra)=>new Function(...Object.keys(values),...Object.keys(extra),statements.map(node=>node.getText(source)).join('\n')+';return true;')(...Object.values(values),...Object.values(extra));
 actual(preparation.slice(0,2),{options});assert.equal(admitted.has(options),false);
 actual(registration,{value:prepared,options});assert.equal(preparations.has(prepared),true);
 assert.throws(()=>actual(runtimeAdmission,{options:{...options},prepared}));
 actual(runtimeAdmission,{options,prepared});assert.equal(preparations.has(prepared),false);assert.equal(preparationOptions.has(prepared),false);
 assert.equal(actual(phase.slice(0,1),{options,prepared}),true);assert.equal(admitted.has(options),false);
 assert.throws(()=>actual(phase.slice(0,1),{options:{...options},prepared}));assert.throws(()=>actual(phase.slice(0,1),{options,prepared:undefined}));
 assert.throws(()=>actual(runtimeAdmission,{options,prepared}));
});

test('fixed real-case file owner claims only its pending auxiliary and preserves trusted ordering',async()=>{
 const model=await savedInteractionModel({original:true});assert.equal(model.owner.claimAuxiliaryPage({}),false);
 await model.owner.run();await model.owner.close();assert.equal(model.claimed,true);
 assert.ok(model.order.indexOf('disable-focus-emulation')<model.order.indexOf('blur'));assert.ok(model.order.indexOf('blur')<model.order.indexOf('setFiles'));
 assert.equal(model.order.filter(value=>value==='aux-close').length,1);
});
test('fixed real-case late auxiliary acquisition remains owned and closes exactly once',async()=>{
 const model=await savedInteractionModel({original:true,holdAuxiliary:true});const running=model.owner.run();void running.catch(()=>{});
 while(!model.claimed)await new Promise(resolve=>setImmediate(resolve));let terminal=false;const closing=model.owner.close();closing.then(()=>terminal=true,()=>terminal=true);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(terminal,false);model.releaseAuxiliary();await assert.rejects(running);await closing;assert.equal(model.order.filter(value=>value==='aux-close').length,1);
});
