import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, readFile, rm, chmod, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { admitReadyBackup, admitReadyBackupRealms, validateReadyBackupSummary, allowedReadyBackupRequest, syntheticLtcPreflight, retireReadyBackupResources, withReadyBackupPage, isReadyBackupEvent, finalizeReadyBackupReport, readyBackupFailureDiagnostic, validateReadyBackupDiagnostic, READY_BACKUP_RUN_SCOPE, main } from './basicswap-native-ready-backup.mjs';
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
async function fixtureHelper() { const { tsImport } = await import('tsx/esm/api'); return tsImport(new URL('../fixtures/native-ready-backup.ts', import.meta.url).href, import.meta.url); }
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
  const { register } = await import('tsx/esm/api');
  const loader=register({namespace:'ready-backup-owning-refusal-test'});
  try {
  const { projectReadyBackupRefusal } = await loader.import(new URL('../fixtures/native-ready-backup.ts',import.meta.url).href,import.meta.url);
  const { NativeSettlementBackupRefusal } = await loader.import(new URL('../../core/dist/swaps/basicswap/settlement-backup.js',import.meta.url).href,import.meta.url);
  const actual=new NativeSettlementBackupRefusal('association');
  assert.deepEqual(projectReadyBackupRefusal(actual),{cause:'backup-record:association',causeDigest32:null});
  assert.equal(validateReadyBackupDiagnostic({phase:'archive-open',cause:'backup-record:authentication',causeDigest32:null}).cause,'backup-record:authentication');
  for(const value of [new NativeSettlementBackupRefusal('arbitrary_private_cause'),Object.assign(new Error('Withheld'),{cause:'association'}),{cause:'association'}])
    assert.deepEqual(projectReadyBackupRefusal(value),{cause:'unknown-refusal',causeDigest32:null});
  let invoked=false;Object.defineProperty(actual,'cause',{get(){invoked=true;throw new Error('Withheld');}});
  assert.deepEqual(projectReadyBackupRefusal(actual),{cause:'unknown-refusal',causeDigest32:null});assert.equal(invoked,false);
  assert.throws(()=>validateReadyBackupDiagnostic({phase:'archive-open',cause:'backup-record:arbitrary_private_cause',causeDigest32:null}));
  } finally { await loader.unregister(); }
});

test('failed attempt scope never independently claims archive authentication', async () => {
  let written; const primary=new Error('Public inert refusal');
  await assert.rejects(finalizeReadyBackupReport({status:'failed',result:null,scope:READY_BACKUP_RUN_SCOPE},[{stage:'primary',error:primary}],async report=>{written=report;}));
  assert.equal(written.scope.archiveAuthenticationClaim,false);assert.equal(written.result,null);assert.ok(Object.isFrozen(written.scope));
});

test('case association uses the wallet store namespace and rejects the native protocol namespace', async () => {
  const { assertReadyBackupCaseIdentity, projectReadyBackupRefusal } = await fixtureHelper();
  const { tsImport } = await import('tsx/esm/api');
  const { settlementCaseId, settlementNamespace } = await tsImport(new URL('../../core/dist/swaps/basicswap/settlement-record.js', import.meta.url).href, import.meta.url);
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
