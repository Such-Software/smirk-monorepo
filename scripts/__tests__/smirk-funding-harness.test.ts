import {controlledFeePlanDigest} from '../../packages/extension/src/popup/send-broadcast-checkpoint';
import '../../packages/core/src/__tests__/closed-native-source-fixture.mjs';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync, linkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { createHash } from 'node:crypto';
import { Transaction } from '@scure/btc-signer';
import { hex } from '@scure/base';
import { fundingPolicySha256, FundingOutbox, type FundingOutboxPolicy } from '../basicswap-funding-outbox';
import { MainnetCampaignBudget } from '../../packages/e2e/fixtures/basicswap-mainnet-budget.mjs';
import { BASE, publicFailure } from '../observe-demo-balances';
import { ExistingAccountRefusal, existingWalletSession } from '../lib/existing-wallet-auth';
import { BACKEND_SOURCE, createInputAssessmentGuard, checkInputAssessment, assertCoreDumpDisabled, assertNoShadowModules, sourceTreeHash, dependencyTreeHash, runtimeLinkAllowed, canonical, sourceHashes, run, parseArgs, fundingTransport, loadMemoryProducer, memoryChrome, validateManifest, checkBackendReceipt, preflightStorage, hash, type FundingManifest } from '../fund-basicswap-from-smirk';
import type { DurableSendSink, PreparedSend } from '../../packages/extension/src/popup/send-broadcast-checkpoint';
import { installFixtureWebLocks } from '../../packages/extension/src/popup/__tests__/web-locks';
const assessmentDirectory = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-input-assessments-'));
let assessmentSequence = 0;
after(() => rmSync(assessmentDirectory, { recursive: true, force: true }));
const FINGERPRINT = '11'.repeat(32), REVIEW = '22'.repeat(32);
function policy(): FundingOutboxPolicy {
    return { schema: 1, walletFingerprint: FINGERPRINT, backendUrl: BASE, saltHex: '33'.repeat(32), campaign: { campaignId: 'publiccampaign', reviewDigest: REVIEW, network: 'mainnet', caps: { LTC: '1000000', WOW: '10000000000000' } }, operations: [{ review: { caseId: 'publiccase', reviewId: REVIEW, operationId: 'publicoperation', walletFingerprint: FINGERPRINT, backendUrl: BASE, validUntil: Date.now() + 30000 }, asset: 'ltc', sourceAddress: 'PublicSource', destination: 'PublicDestination', amountAtomic: '1000', maxSourceFeeAtomic: '10000' }] };
}
const publicLtcRows = [{ txid: '11'.repeat(32), vout: 0, value: 100000, height: 1 }];
function assessmentValue(p: FundingOutboxPolicy, ltcRows = publicLtcRows, wowRows: any[] = [], spentIds = new Set<string>()) {
    const now = Date.now(), result: any = { schema: 1, kind: 'smirk-existing-account-funding-assessment', wallet: 'alice', checkedAt: now - 2000, reviewSha256: 'aa'.repeat(32), sourceSha256: 'bb'.repeat(32), backendReceiptSha256: '66'.repeat(32), walletFingerprint: p.walletFingerprint, network: 'mainnet', fundingAuthority: false };
    for (const asset of ['ltc', 'wow'] as const) {
        const operations = p.operations.filter(o => o.asset === asset); if (!operations.length) continue;
        const target = operations.reduce((n, o) => n + BigInt(o.amountAtomic), 0n).toString();
        const common = { asset: asset.toUpperCase(), sourceAddress: operations[0]!.sourceAddress, planning: { targetAtomic: target, feeEstimateOnly: true }, fundingAuthority: false };
        if (asset === 'ltc') result.ltc = { ...common, tipHeight: 200, candidateInputs: ltcRows.map(o => ({ txid: o.txid, vout: o.vout, valueAtomic: String(o.value), height: o.height, confirmations: 201 - o.height, observedInputSha256: hash(canonical(o)), maturity: 'conservative-depth-101', coinbaseClassification: 'unknown' })) };
        else result.wow = { ...common, blockchainHeight: 200, candidateInputs: wowRows.filter(o => !spentIds.has(o.tx_hash + ':' + o.index)).map(o => ({ txid: o.tx_hash, index: o.index, globalIndex: o.global_index, amountAtomic: o.amount, height: o.height, subaddress: o.subaddr_index, unlockTime: 0, observedInputSha256: hash(canonical(o)), maturity: 'explicit-block-unlock-and-age4' })), observedInventory: wowRows.map(o => ({ txid: o.tx_hash, index: o.index, observedInputSha256: hash(canonical(o)), candidacy: spentIds.has(o.tx_hash + ':' + o.index) ? 'computed-spent' : 'candidate' })), feeParameters: { perByteAtomic: '1', maskAtomic: '1', forkVersion: 16 } };
    }
    return result;
}
function testGuard(p = policy(), ltcRows = publicLtcRows, wowRows: any[] = [], spentIds = new Set<string>()) {
    return createInputAssessmentGuard(assessmentValue(p, ltcRows, wowRows, spentIds), { policy: p, reviewedAt: Date.now() - 1000, validUntil: Date.now() + 60000, backendAdmission: { receiptSha256: '66'.repeat(32) } } as any);
}
let fixtureSource: ReturnType<typeof sourceHashes> | undefined;
function manifest(): FundingManifest {
    const p = policy(), now = Date.now();
    const directory = join(userInfo().homedir, 'Library', 'Application Support', 'Smirk-controlled-funding');
    const assessment = assessmentValue(p), assessmentPath = join(assessmentDirectory, String(assessmentSequence++) + '.json');
    writeFileSync(assessmentPath, canonical(assessment), { mode: 0o600 });
    return { schema: 1, inputAssessment: { path: assessmentPath, sha256: hash(canonical(assessment)) }, policy: p, policySha256: fundingPolicySha256(p), walletLabel: 'alice', custodyFile: '/public/nonexistent-custody.env', outboxDirectory: join(directory, 'public-outbox'), budgetDirectory: join(directory, 'public-budget'), budgetMode: 'create', ltcFeeRateSatPerVb: 1.1, maxRunMs: 60000, source: fixtureSource ??= sourceHashes(), backendAdmission: { sourceCommit: BACKEND_SOURCE, buildCommit: '4'.repeat(40), runningBinarySha256: '55'.repeat(32), receiptPath: '/public/nonexistent-backend-admission.json', receiptSha256: '66'.repeat(32), checkedAt: now - 1000, validUntil: now + 120000 }, reviewedAt: now - 1000, validUntil: now + 60000 };
}
function reply(path: string, body: unknown, status = 200) {
    const response = new Response(JSON.stringify(body), { status });
    Object.defineProperty(response, 'url', { value: BASE + path });
    return response;
}
function permitStatement(): PreparedSend {
    const p = policy(), wire = 'deadbeef';
    return { schema: 'smirk-controlled-send-v1', submissionMayOccur: true, admissionId: 'public-admission', admissionContextSha256: '77'.repeat(32), review: p.operations[0]!.review, asset: 'ltc', network: 'mainnet', walletFingerprint: p.walletFingerprint, sourceAddress: 'PublicSource', destination: 'PublicDestination', amountAtomic: '1000', feeAtomic: '200', inputIds: ['88'.repeat(32) + ':0'], signedWire: wire, txid: '99'.repeat(32), wireSha256: createHash('sha256').update(Buffer.from(wire, 'hex')).digest('hex') };
}
function sink(): DurableSendSink {
    return { async authorizeFeePlan(c,p){return {status:'authorized',admissionId:'public-admission',operationId:c.review.operationId,planSha256:controlledFeePlanDigest(p)};}, async admit(c) { return { status: 'fresh', admissionId: 'public-admission', operationId: c.review.operationId, contextSha256: c.contextSha256 }; }, async prepare(s) { return { status: 'fresh', admissionId: s.admissionId, txid: s.txid, wireSha256: s.wireSha256 }; }, async recordOutcome(s) { return { status: 'durable', admissionId: s.admissionId, txid: s.txid, wireSha256: s.wireSha256 }; } };
}
test('default check validates public source metadata without custody, WASM initialization, auth or durable-store creation', async () => {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-funding-check-'));
    const priorFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error('network from check'); }) as typeof fetch;
    try {
        const m = manifest(), path = join(directory, 'public-review.json');
        writeFileSync(path, canonical(m), { mode: 0o600 });
        const result = await run(['--review', path]);
        assert.equal(result.ok, true);
        assert.equal('custodyRead' in result && result.custodyRead, false);
        assert.equal('wasmInitialized' in result && result.wasmInitialized, false);
        assert.equal('networkRequests' in result && result.networkRequests, 0);
        assert.equal('chrome' in globalThis, false);
        for (const args of [['--execute', '--review', path], ['--review', path, '--rpc', 'public'], ['--check', '--execute', '--review', path]])
            assert.throws(() => parseArgs(args));
    }
    finally {
        globalThis.fetch = priorFetch;
        rmSync(directory, { recursive: true, force: true });
    }
});
test('WOW and mixed operator execution refuse before custody, network, runtime or dispatch', async () => {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-wow-operator-closed-'));
    const priorFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = (async () => { requests++; throw new Error('Unexpected network before admission'); }) as typeof fetch;
    try {
        for (const mixed of [false, true]) {
            const base = manifest(), operation = base.policy.operations[0]!;
            const wow = { ...operation, asset: 'wow' as const, review: { ...operation.review, operationId: 'public-wow-operation' } };
            const policy = { ...base.policy, operations: mixed ? [operation, wow] : [wow] };
            const m = { ...base, policy, policySha256: fundingPolicySha256(policy) };
            const path = join(directory, mixed ? 'mixed.json' : 'wow.json');
            const text = canonical(m);
            writeFileSync(path, text, { mode: 0o600 });
            await assert.rejects(run(['--execute', '--review', path, '--expect-review', hash(text)]),
                (error: any) => error.code === 'wow_operator_browser_storage_unqualified');
            assert.equal('chrome' in globalThis, false);
        }
        assert.equal(requests, 0);
    } finally {
        globalThis.fetch = priorFetch;
        rmSync(directory, { recursive: true, force: true });
    }
});
test('core-dump admission requires an affirmative zero limit and preserves a safe probe cause', () => {
    const result = { pid: 1, output: [], stdout: '0\n', stderr: '', signal: null, status: 0 };
    assert.doesNotThrow(() => assertCoreDumpDisabled(() => result));
    for (const change of [{ stdout: 'unlimited\n' }, { stdout: '1\n' }, { status: 1 }, { signal: 'SIGTERM' as const }])
        assert.throws(() => assertCoreDumpDisabled(() => ({ ...result, ...change })));
    assert.throws(() => assertCoreDumpDisabled(() => ({ ...result, error: Object.assign(new Error('PRIVATE_CANARY'), { code: 'ENOENT' }) })), (error: any) => !error.message.includes('PRIVATE_') && error.message.toLowerCase().includes('enoent'));
});
test('runtime source admission refuses unbound links and shadow module directories', () => {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-runtime-links-'));
    try {
        const source = join(directory, 'source');
        mkdirSync(source, { mode: 0o700 });
        writeFileSync(join(source, 'module.js'), 'export const publicFixture = 1;', { mode: 0o600 });
        const first = sourceTreeHash(source);
        writeFileSync(join(source, 'module.js'), 'export const publicFixture = 2;');
        assert.notEqual(sourceTreeHash(source), first);
        symlinkSync('../unhashed.js', join(source, 'linked.js'));
        assert.throws(() => sourceTreeHash(source));
        assert.equal(runtimeLinkAllowed('@smirk/core', 'packages/core'), true);
        assert.equal(runtimeLinkAllowed('fixture/dependency', 'node_modules/fixture-target'), true);
        assert.equal(runtimeLinkAllowed('@smirk/core', 'packages/unhashed'), false);
        assert.equal(runtimeLinkAllowed('unreviewed', 'packages/core'), false);
        assert.equal(runtimeLinkAllowed('unreviewed', '../owner-data'), false);
        mkdirSync(join(directory, 'scripts'), { mode: 0o700 });
        assertNoShadowModules(directory);
        mkdirSync(join(directory, 'scripts/node_modules'), { mode: 0o700 });
        assert.throws(() => assertNoShadowModules(directory));
    } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('dependency hardlinks require every physical alias inside the hashed tree', () => {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-runtime-hardlinks-'));
    try {
        const dependencies = join(directory, 'node_modules');
        mkdirSync(dependencies, { mode: 0o700 });
        const first = join(dependencies, 'binary-a');
        writeFileSync(first, 'public executable fixture', { mode: 0o600 });
        const initial = dependencyTreeHash(dependencies);
        linkSync(first, join(dependencies, 'binary-b'));
        assert.notEqual(dependencyTreeHash(dependencies), initial);
        assert.throws(() => sourceTreeHash(dependencies));
        const outside = join(directory, 'outside-alias');
        linkSync(first, outside);
        assert.throws(() => dependencyTreeHash(dependencies), (e: any) => e.code === 'dependency_hardlink_outside_tree');
        rmSync(outside);
        assert.doesNotThrow(() => dependencyTreeHash(dependencies));
        chmodSync(first, 0o620);
        assert.throws(() => dependencyTreeHash(dependencies));
    } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('manifest refuses changed policy, malformed caps, expired source scope and unreviewed durable paths', () => {
    for (const mutate of [
        (m: FundingManifest) => { m.policySha256 = '0'.repeat(64); },
        (m: FundingManifest) => { (m.policy.campaign.caps as any).WOW = '0'; },
        (m: FundingManifest) => { m.validUntil = Date.now() - 1; },
        (m: FundingManifest) => { m.outboxDirectory = '/public/elsewhere'; },
        (m: FundingManifest) => { m.backendAdmission.sourceCommit = '0'.repeat(40); },
    ]) {
        const m = manifest();
        mutate(m);
        assert.throws(() => validateManifest(m, fundingPolicySha256));
    }
});
test('public backend receipt binds actual process/source bytes without rewriting the evidence', () => {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-backend-evidence-'));
    try {
        const m = manifest(), a = m.backendAdmission;
        a.receiptPath = join(directory, 'public-backend.json');
        const receipt = { ok: true, active_main_pid: true, process_lifetime_stable: true, process_uid_matches_inventory: true, running_executable_matches_inventory: true, matches_installed_artifact: true, source_commit: a.sourceCommit, build_commit: a.buildCommit, running_binary_sha256: a.runningBinarySha256, checked_at: new Date(a.checkedAt).toISOString() };
        const bytes = JSON.stringify(receipt, null, 2) + '\n';
        writeFileSync(a.receiptPath, bytes, { mode: 0o644 });
        a.receiptSha256 = hash(bytes);
        checkBackendReceipt(m);
        writeFileSync(a.receiptPath, JSON.stringify({ ...receipt, running_binary_sha256: '0'.repeat(64) }));
        assert.throws(() => checkBackendReceipt(m));
    }
    finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
test('cheap storage metadata refuses retained outbox and budget lease without opening custody', () => {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-preflight-'));
    try {
        const root = join(directory, 'Smirk-controlled-funding');
        mkdirSync(root, { mode: 0o700 });
        const m = manifest();
        m.outboxDirectory = join(root, 'outbox');
        m.budgetDirectory = join(root, 'budget');
        preflightStorage(m);
        mkdirSync(m.outboxDirectory, { mode: 0o700 });
        assert.throws(() => preflightStorage(m));
        rmSync(m.outboxDirectory, { recursive: true });
        mkdirSync(m.budgetDirectory, { mode: 0o700 });
        m.budgetMode = 'open';
        writeFileSync(join(m.budgetDirectory, 'writer.lock'), 'PUBLIC', { mode: 0o600 });
        assert.throws(() => preflightStorage(m));
    }
    finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
test('memory Chrome storage is isolated and never adopts browser profile contents', async () => {
    const a = memoryChrome(), b = memoryChrome();
    await a.api.storage.local.set({ public: { v: 1 } });
    assert.deepEqual(await b.api.storage.local.get('public'), {});
    const first = await a.api.storage.local.get('public');
    (first.public as any).v = 2;
    assert.deepEqual(await a.api.storage.local.get('public'), { public: { v: 1 } });
    a.clear();
    assert.deepEqual(await a.api.storage.local.get('public'), {});
});
test('shared existing-only auth refuses new/unlinked/mismatched accounts with precise safe causes', async () => {
    const identity = { fingerprint: FINGERPRINT, publicKeys: [], publicNostr: 'aa'.repeat(32), loginHeader: () => 'Nostr PUBLIC' };
    for (const [preflight, auth] of [[{ exists: false, keys_valid: true }, {}], [{ exists: true, keys_valid: false }, {}], [{ exists: true, keys_valid: true }, { is_new: true, user: { id: 'public', nostr_pubkey: identity.publicNostr }, access_token: 'PUBLIC' }], [{ exists: true, keys_valid: true }, { is_new: false, user: { id: 'public', nostr_pubkey: 'bb'.repeat(32) }, access_token: 'PUBLIC' }]]) {
        const calls: string[] = [];
        await assert.rejects(existingWalletSession(identity, async (path) => { calls.push(path); return (path === '/auth/check-restore' ? preflight : auth)!; }), (error: unknown) => error instanceof ExistingAccountRefusal && publicFailure(error).cause !== 'observation_refused');
        assert.ok(calls.every((p) => p === '/auth/check-restore' || p === '/auth/nostr'));
    }
    assert.equal(publicFailure(new ExistingAccountRefusal('PRIVATE_CANARY')).cause, 'existing_account_refused');
});
test('strict transport refuses registration, foreign origin, absent permit and changed wire before original fetch', async () => {
    let calls = 0;
    const p = policy(), controller = new AbortController();
    const transport = fundingTransport((async (url: string) => { calls++; return reply(url.slice(BASE.length), { public: true }); }) as typeof fetch, p.operations, performance.now() + 5000, controller.signal, testGuard(p));
    for (const path of ['/auth/extension', '/wallet/lws/register', '/wallet/lws/restore', '/wallet/lws/scan', '/wallet/utxo/broadcast'])
        await assert.rejects(transport.fetch(BASE + path, { method: 'POST', body: JSON.stringify({ asset: 'ltc', tx_hex: 'deadbeef' }) }));
    await assert.rejects(transport.fetch('https://public.invalid/api/v1/auth/nostr', { method: 'POST' }));
    assert.equal(calls, 0);
    const statement = permitStatement();
    await transport.wrapSink(sink()).prepare(statement);
    await assert.rejects(transport.fetch(BASE + '/wallet/utxo/broadcast', { method: 'POST', body: JSON.stringify({ asset: 'ltc', tx_hex: 'deadbeee' }) }));
    assert.equal(calls, 0);
    await transport.fetch(BASE + '/wallet/utxo/broadcast', { method: 'POST', body: JSON.stringify({ asset: 'ltc', tx_hex: statement.signedWire }) });
    await assert.rejects(transport.fetch(BASE + '/wallet/utxo/broadcast', { method: 'POST', body: JSON.stringify({ asset: 'ltc', tx_hex: statement.signedWire }) }));
    assert.equal(calls, 1);
    transport.close();
});
test('a fresh wire permit expires at the reviewed operation deadline before original fetch', async () => {
    const statement = permitStatement();
    let calls = 0;
    const controller = new AbortController();
    const transport = fundingTransport((async () => { calls++; return reply('/wallet/utxo/broadcast', {}); }) as typeof fetch, policy().operations, performance.now() + 5000, controller.signal, testGuard());
    await transport.wrapSink(sink()).prepare(statement);
    const originalNow = Date.now;
    Date.now = () => statement.review.validUntil + 1;
    try {
        await assert.rejects(transport.fetch(BASE + '/wallet/utxo/broadcast', { method: 'POST', body: JSON.stringify({ asset: 'ltc', tx_hex: statement.signedWire }) }));
        assert.equal(calls, 0);
    }
    finally {
        Date.now = originalNow;
        transport.close();
    }
});
test('transport overrides redirects/credentials, bounds response and keeps ambiguous write permit consumed', async () => {
    const controller = new AbortController();
    const p = policy();
    let calls = 0;
    const transport = fundingTransport((async (_url, init) => { calls++; assert.equal(init?.redirect, 'error'); assert.equal(init?.credentials, 'omit'); throw new Error('PRIVATE_NETWORK_CANARY'); }) as typeof fetch, p.operations, performance.now() + 5000, controller.signal, testGuard(p));
    const statement = permitStatement();
    await transport.wrapSink(sink()).prepare(statement);
    await assert.rejects(transport.fetch(BASE + '/wallet/utxo/broadcast', { method: 'POST', body: JSON.stringify({ asset: 'ltc', tx_hex: statement.signedWire }) }), (error: any) => !error.message.includes('PRIVATE_'));
    await assert.rejects(transport.fetch(BASE + '/wallet/utxo/broadcast', { method: 'POST', body: JSON.stringify({ asset: 'ltc', tx_hex: statement.signedWire }) }));
    assert.equal(calls, 1);
    transport.close();
});
test('transport retains allowlisted caught network causes without private diagnostics', async () => {
    const controller = new AbortController();
    const transport = fundingTransport((async () => { throw Object.assign(new Error('PRIVATE_CANARY'), { cause: { code: 'ECONNREFUSED' } }); }) as typeof fetch, policy().operations, performance.now() + 5000, controller.signal, testGuard());
    try {
        await assert.rejects(transport.fetch(BASE + '/auth/check-restore', { method: 'POST', body: '{}' }), (error: any) => error.message.includes('econnrefused') && !error.message.includes('PRIVATE_'));
    } finally { transport.close(); }
});
test('transport refuses redirects, oversized data and expired requests without leaking raw errors', async () => {
    for (const kind of ['redirect', 'size', 'expired'] as const) {
        let calls = 0;
        const controller = new AbortController();
        const transport = fundingTransport((async () => {
            calls++;
            const response = kind === 'size' ? new Response(new Uint8Array(4 * 1024 * 1024 + 1)) : reply('/auth/check-restore', { public: true });
            if (kind === 'redirect')
                Object.defineProperty(response, 'url', { value: 'https://public.invalid' });
            else if (kind === 'size')
                Object.defineProperty(response, 'url', { value: BASE + '/auth/check-restore' });
            return response;
        }) as typeof fetch, policy().operations, performance.now() + (kind === 'expired' ? -1 : 5000), controller.signal, testGuard());
        await assert.rejects(transport.fetch(BASE + '/auth/check-restore', { method: 'POST', body: '{}' }));
        assert.equal(calls, kind === 'expired' ? 0 : 1);
        transport.close();
    }
});
async function refusedRealListing(runtime: any, wallet: any, p: FundingOutboxPolicy, listing: unknown, guard: ReturnType<typeof createInputAssessmentGuard>) {
    const requests: string[] = []; let prepared = 0;
    const route = p.operations[0]!.asset === 'ltc' ? '/wallet/utxo/utxos' : '/wallet/lws/unspent_outs';
    const controller = new AbortController(), transport = fundingTransport((async (url: string) => { requests.push(url.slice(BASE.length)); return reply(route, listing); }) as typeof fetch, p.operations, performance.now() + 5000, controller.signal, guard);
    const priorFetch = globalThis.fetch; globalThis.fetch = transport.fetch;
    const publicSink = sink(); publicSink.prepare = async () => { prepared++; throw new Error('unexpected signing/prepare'); };
    try {
        const operation = p.operations[0]!;
        const result = await runtime.send(wallet, { fromAssetId: operation.asset, amountAtomic: BigInt(operation.amountAtomic), toAddress: operation.destination, feeRateSatPerVb: 1.1, sweep: false }, new Set(), { mode: 'durable-required', review: { ...operation.review, operationId: operation.review.operationId + '-refused-input' }, sink: transport.wrapSink(publicSink) });
        assert.equal(result.ok, false); assert.equal(prepared, 0); assert.deepEqual(requests, [route]);
    } finally { transport.close(); globalThis.fetch = priorFetch; }
}
test('real memory-backed WalletKeystore, production WASM, actual send producer and encrypted sink integrate on a public inert LTC fixture', async (t) => {
    // Published BIP39 zero-entropy vector only. Its fictional outpoint does not
    // exist, and every HTTP request is intercepted by this local fake fetch.
    const webLocks = installFixtureWebLocks();
    t.after(() => webLocks.restore());
    const runtime = await loadMemoryProducer();
    const wallet = await runtime.walletKeystore.createWallet({ mnemonic: 'abandon '.repeat(11) + 'about', password: 'public-test-only', iterations: 1000 });
    runtime.walletKeystore.assertUnlockedWallet(wallet);
    const p = policy();
    (p as any).walletFingerprint = wallet.fingerprint;
    (p.operations[0] as any).sourceAddress = wallet.addresses.ltc;
    (p.operations[0] as any).destination = wallet.addresses.ltc;
    (p.operations[0]!.review as any).walletFingerprint = wallet.fingerprint;
    const directory = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-funding-producer-'));
    const budget = MainnetCampaignBudget.create(join(directory, 'budget'), p.campaign);
    const controller = new AbortController();
    const paths: string[] = [];
    let txid = '';
    const transport = fundingTransport((async (url: string, init) => {
        const path = url.slice(BASE.length);
        paths.push(path);
        if (path === '/wallet/utxo/utxos')
            return reply(path, { asset: 'ltc', address: wallet.addresses.ltc, utxos: [{ txid: '11'.repeat(32), vout: 0, value: 100000, height: 1 }] });
        assert.equal(path, '/wallet/utxo/broadcast');
        const wire = JSON.parse(String(init?.body)).tx_hex;
        const tx = Transaction.fromRaw(hex.decode(wire));
        txid = tx.id;
        assert.equal(tx.getOutput(0).amount, 1000n);
        assert.ok(tx.getInput(0).finalScriptWitness?.length);
        return reply(path, { txid });
    }) as typeof fetch, p.operations, performance.now() + 30000, controller.signal, testGuard(p));
    const outbox = FundingOutbox.create({ directory: join(directory, 'outbox'), policy: p, expectedPolicySha256: fundingPolicySha256(p), budget, borrowKey: (use) => use(wallet.keys.btc.privateKey), assertCurrent: () => runtime.walletKeystore.assertUnlockedWallet(wallet) });
    const { api } = await import('@smirk/core');
    const priorFetch = globalThis.fetch;
    globalThis.fetch = transport.fetch;
    api.setBaseUrl(BASE);
    api.setWalletApiStyle('namespaced');
    api.setAccessToken('PUBLIC-FAKE-SESSION');
    try {
        await refusedRealListing(runtime, wallet, p, { asset: 'ltc', address: wallet.addresses.ltc, utxos: [{ ...publicLtcRows[0]!, value: 100001 }] }, testGuard(p));
        const fields = { fromAssetId: 'ltc', amountAtomic: 1000n, toAddress: wallet.addresses.ltc, feeRateSatPerVb: 1.1, sweep: false };
        const control = { mode: 'durable-required', review: p.operations[0]!.review, sink: transport.wrapSink(outbox) };
        const result = await runtime.send(wallet, fields, new Set(), control);
        assert.equal(result.ok, true);
        assert.equal(result.txid, txid);
        assert.deepEqual(paths, ['/wallet/utxo/utxos', '/wallet/utxo/broadcast']);
        const repeated = await runtime.send(wallet, fields, new Set(), control);
        assert.equal(repeated.ok, false);
        assert.deepEqual(paths, ['/wallet/utxo/utxos', '/wallet/utxo/broadcast']);
        const encrypted = readFileSync(join(directory, 'outbox', 'checkpoint.aesgcm'));
        assert.ok(!encrypted.includes(Buffer.from(wallet.addresses.ltc)));
        assert.ok(!encrypted.includes(Buffer.from('abandon')));
        await runtime.walletKeystore.lock();
        assert.throws(() => runtime.walletKeystore.assertUnlockedWallet(wallet));
    }
    finally {
        transport.close();
        globalThis.fetch = priorFetch;
        api.setAccessToken(null);
        outbox.close();
        budget.close();
        await runtime.walletKeystore.lock();
        runtime.clear();
        await assert.rejects(loadMemoryProducer(), (error: any) => error.code === 'memory_producer_retired');
        rmSync(directory, { recursive: true, force: true });
    }
});
test('real WOW producer signs a self-consistent fictional owned output, parser accepts class/fee, corrupted ownership/commitment refuse', async (t) => {
    const { ed25519 } = await import('@noble/curves/ed25519');
    const { keccak_256 } = await import('@noble/hashes/sha3');
    const { monero, FeeLimitedWalletApiError } = await import('@smirk/wasm');
    const runtime = await loadMemoryProducer();
    const { api } = await import('@smirk/core');
    api.setBaseUrl(BASE);
    api.setWalletApiStyle('namespaced');
    // Establish the synthetic profile lock host before wallet creation as well as send admission.
    const { prepareSyntheticWowSpendFixture } = await import('../../packages/extension/src/popup/__tests__/_wow-spend-fixture');
    await prepareSyntheticWowSpendFixture(t);
    const wallet = await runtime.walletKeystore.createWallet({ mnemonic: 'abandon '.repeat(11) + 'about', password: 'public-test-only', iterations: 1000 });
    // Known public BIP39 vector; no owner account. Primary output construction
    // follows signing.rs on_chain_output/output.rs shared-secret tests. H is
    // pinned monero-oxide31c26d9 ed25519/compressed_point.rs CompressedPoint::H.
    const Point = ed25519.ExtendedPoint, G = Point.BASE;
    const H = Point.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
    const le = (bytes: Uint8Array) => BigInt('0x' + Buffer.from(bytes).reverse().toString('hex'));
    const R = G.multiply(13n), shared = R.multiply((8n * le(wallet.keys.wow.privateViewKey)) % ed25519.CURVE.n);
    const derivation = new Uint8Array([...shared.toRawBytes(), 0]);
    const offset = le(keccak_256(derivation)) % ed25519.CURVE.n;
    const P = G.multiply(offset).add(Point.fromHex(wallet.keys.wow.publicSpendKey));
    const amount = 5000000000000n, commitment = G.add(H.multiply(amount));
    const output = { tx_hash: '22'.repeat(32), subaddr_index: { major: 0, minor: 0 }, amount: amount.toString(), public_key: P.toHex(), tx_pub_key: R.toHex(), index: 0, global_index: 100, height: 1, rct: commitment.toHex(), spend_key_images: [] };
    const decoys = Array.from({ length: 42 }, (_, i) => ({ global_index: 200 + i, public_key: G.multiply(BigInt(i + 40)).toHex(), rct: G.multiply(BigInt(i + 2)).add(H.multiply(amount)).toHex() }));
    const p = policy();
    (p as any).walletFingerprint = wallet.fingerprint;
    (p.operations[0] as any).asset = 'wow';
    (p.operations[0] as any).amountAtomic = '100000000000';
    (p.operations[0] as any).maxSourceFeeAtomic = '1000000';
    (p.operations[0] as any).sourceAddress = wallet.addresses.wow;
    (p.operations[0] as any).destination = wallet.addresses.wow;
    (p.operations[0]!.review as any).walletFingerprint = wallet.fingerprint;
    const directory = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-wow-producer-'));
    const budget = MainnetCampaignBudget.create(join(directory, 'budget'), p.campaign);
    const controller = new AbortController();
    const paths: string[] = [];
    let parsedFee = 0n;
    const transport = fundingTransport((async (url: string, init) => {
        const path = url.slice(BASE.length);
        paths.push(path);
        if (path === '/wallet/lws/unspent_outs')
            return reply(path, { asset: 'wow', outputs: [output], per_byte_fee: 1, fee_mask: 1, fork_version: 16 });
        if (path === '/wallet/lws/random_outs')
            return reply(path, { asset: 'wow', amount_outs: [{ amount: '0', outputs: decoys }] });
        assert.equal(path, '/wallet/lws/submit_tx');
        const wire = JSON.parse(String(init?.body)).tx_hex;
        const parsed = JSON.parse(monero.parseTx(wire));
        assert.equal(parsed.success, true);
        assert.deepEqual(parsed.data, { inputs: 1, outputs: 2, version: 2 });
        // Supplement the real parser's shape result with bounded public wire fields.
        // Recipient amounts are confidential and are not exposed by parseTx.
        const bytes = Buffer.from(wire, 'hex');
        let at = 0;
        const vi = () => { let n = 0n, shift = 0n; for (let i = 0; i < 10; i++) {
            assert.ok(at < bytes.length);
            const b = bytes[at++]!;
            n |= BigInt(b & 127) << shift;
            if (!(b & 128))
                return n;
            shift += 7n;
        } throw new Error('invalid public varint'); };
        assert.equal(vi(), 2n);
        vi();
        assert.equal(vi(), 1n);
        assert.equal(bytes[at++], 2);
        vi();
        assert.equal(vi(), 22n);
        for (let i = 0; i < 22; i++)
            vi();
        at += 32;
        assert.equal(vi(), 2n);
        for (let i = 0; i < 2; i++) {
            vi();
            const target = bytes[at++]!;
            assert.ok(target === 2 || target === 3);
            at += 32 + (target === 3 ? 1 : 0);
        }
        const extra = Number(vi());
        at += extra;
        assert.equal(bytes[at++], 8);
        parsedFee = vi();
        assert.ok(parsedFee > 0n && parsedFee <= 1000000n);
        // Match the namespaced backend acknowledgement; the provider normalizes it.
        return reply(path, { ok: true });
    }) as typeof fetch, p.operations, performance.now() + 30000, controller.signal, testGuard(p, publicLtcRows, [output]));
    const outbox = FundingOutbox.create({ directory: join(directory, 'outbox'), policy: p, expectedPolicySha256: fundingPolicySha256(p), budget, borrowKey: (use) => use(wallet.keys.btc.privateKey), assertCurrent: () => runtime.walletKeystore.assertUnlockedWallet(wallet) });
    const priorFetch = globalThis.fetch;
    globalThis.fetch = transport.fetch;
    api.setAccessToken('PUBLIC-FAKE-SESSION');
    try {
        await refusedRealListing(runtime, wallet, p, { asset: 'wow', outputs: [{ ...output, height: 2 }], per_byte_fee: 1, fee_mask: 1, fork_version: 16 }, testGuard(p, publicLtcRows, [output]));
        const result = await runtime.send(wallet, { fromAssetId: 'wow', amountAtomic: 100000000000n, toAddress: wallet.addresses.wow, feeRateSatPerVb: 1.1, sweep: false }, new Set(), { mode: 'durable-required', review: p.operations[0]!.review, sink: transport.wrapSink(outbox) });
        assert.equal(result.ok, true);
        assert.equal(result.feeAtomic, parsedFee);
        assert.deepEqual(paths, ['/wallet/lws/unspent_outs', '/wallet/lws/random_outs', '/wallet/lws/submit_tx']);
        const params = { inputs: [{ output, decoys: decoys.slice(0, 21) }], destinations: [{ address: wallet.addresses.wow, amount: '100000000000' }], change_address: wallet.addresses.wow, fee_per_byte: 1, fee_mask: 1, view_key: hex.encode(wallet.keys.wow.privateViewKey), spend_key: hex.encode(wallet.keys.wow.privateSpendKey), network: 'mainnet', coin: 'wow' };
        // A missing approval must refuse at the wrapper; a supplied insufficient
        // cap must reach native construction and refuse without a signed result.
        assert.throws(() => monero.signTransaction(JSON.stringify(params)), FeeLimitedWalletApiError);
        const quote = JSON.parse(monero.quoteTransaction(JSON.stringify(params)));
        assert.equal(quote.success, true);
        assert.ok(BigInt(quote.data.fee_atomic) > 0n);
        const approvedParams = { ...params, max_fee: p.operations[0]!.maxSourceFeeAtomic };
        assert.ok(BigInt(quote.data.fee_atomic) <= BigInt(approvedParams.max_fee));
        const capped = JSON.parse(monero.signTransaction(JSON.stringify({ ...approvedParams, max_fee: '0' })));
        assert.equal(capped.success, false);
        assert.equal('data' in capped, false);
        assert.match(capped.error, /fee.*maximum/i);
        for (const bad of [{ ...output, public_key: G.multiply(99n).toHex() }, { ...output, rct: G.add(H.multiply(amount + 1n)).toHex() }]) {
            const refusal = JSON.parse(monero.signTransaction(JSON.stringify({ ...approvedParams, inputs: [{ output: bad, decoys: decoys.slice(0, 21) }] })));
            assert.equal(refusal.success, false);
            assert.equal('data' in refusal, false);
        }
    }
    finally {
        transport.close();
        globalThis.fetch = priorFetch;
        api.setAccessToken(null);
        outbox.close();
        budget.close();
        await runtime.walletKeystore.lock();
        runtime.clear();
        await assert.rejects(loadMemoryProducer(), (error: any) => error.code === 'memory_producer_retired');
        rmSync(directory, { recursive: true, force: true });
    }
});

test('assessment admission refuses stale, future, wrong backend/network/wallet/source/target and immature candidates', () => {
    const p = policy(), now = Date.now();
    const scope = { policy: p, reviewedAt: now - 1000, validUntil: now + 60000, backendAdmission: { receiptSha256: '66'.repeat(32) } } as any;
    for (const mutate of [
        (a: any) => { a.checkedAt = now - 86400001; },
        (a: any) => { a.checkedAt = now + 1; },
        (a: any) => { a.backendReceiptSha256 = '77'.repeat(32); },
        (a: any) => { a.network = 'testnet'; },
        (a: any) => { a.walletFingerprint = '77'.repeat(32); },
        (a: any) => { a.ltc.sourceAddress = 'WrongSource'; },
        (a: any) => { a.ltc.planning.targetAtomic = '1001'; },
        (a: any) => { a.fundingAuthority = true; },
        (a: any) => { a.ltc.candidateInputs[0].confirmations = 100; },
        (a: any) => { a.ltc.candidateInputs.push(a.ltc.candidateInputs[0]); },
    ]) {
        const a = assessmentValue(p); mutate(a);
        assert.throws(() => createInputAssessmentGuard(a, scope));
    }
    const guard = createInputAssessmentGuard(assessmentValue(p), scope);
    const prior = Date.now;
    Date.now = () => now + 86400000;
    try { assert.doesNotThrow(() => guard.assertCurrent()); }
    finally { Date.now = prior; }
});
test('assessment file hash is mandatory before custody and remains bound throughout the session', () => {
    const m = manifest(), guard = checkInputAssessment(m);
    guard.assertCurrent();
    writeFileSync(m.inputAssessment.path, canonical({ ...assessmentValue(m.policy), network: 'testnet' }));
    assert.throws(() => guard.assertCurrent());
    assert.throws(() => checkInputAssessment(m));
    const missing = manifest(); delete (missing as any).inputAssessment;
    assert.throws(() => validateManifest(missing, fundingPolicySha256));
});
test('LTC provider gate refuses new, missing, changed, duplicate and wrong-scope listings before returning inputs', () => {
    const guard = testGuard(), route = '/wallet/utxo/utxos';
    const listing = { asset: 'ltc', address: 'PublicSource', utxos: publicLtcRows };
    assert.deepEqual(guard.filter(route, listing), listing);
    for (const changed of [
        { ...listing, asset: 'btc' }, { ...listing, address: 'WrongSource' },
        { ...listing, utxos: [] }, { ...listing, utxos: [...publicLtcRows, ...publicLtcRows] },
        { ...listing, utxos: [{ ...publicLtcRows[0]!, txid: '77'.repeat(32) }] },
        { ...listing, utxos: [{ ...publicLtcRows[0]!, value: 100001 }] },
        { ...listing, utxos: [{ ...publicLtcRows[0]!, height: 2 }] },
    ]) assert.throws(() => guard.filter(route, changed));
    const a = assessmentValue(policy()); a.ltc.candidateInputs[0].valueAtomic = '100001';
    const wrongFields = createInputAssessmentGuard(a, { policy: policy(), reviewedAt: Date.now() - 1000, validUntil: Date.now() + 60000, backendAdmission: { receiptSha256: '66'.repeat(32) } } as any);
    assert.throws(() => wrongFields.filter(route, listing));
});
test('WOW provider gate preserves full observed row commitments and exposes only reviewed spendable candidates', () => {
    const p = policy(); (p.operations[0] as any).asset = 'wow';
    const candidate = { tx_hash: '44'.repeat(32), index: 1, amount: '100000', height: 1, global_index: 42, subaddr_index: { major: 0, minor: 1 }, tx_pub_key: 'aa'.repeat(32), public_key: 'bb'.repeat(32), rct: 'cc'.repeat(32), spend_key_images: [] };
    const spent = { ...candidate, tx_hash: '55'.repeat(32), spend_key_images: ['dd'.repeat(32)] };
    const guard = testGuard(p, publicLtcRows, [candidate, spent], new Set([spent.tx_hash + ':1']));
    const route = '/wallet/lws/unspent_outs', listing = { asset: 'wow', outputs: [spent, candidate], per_byte_fee: 1, fee_mask: 1, fork_version: 16 };
    assert.deepEqual(guard.filter(route, listing), { ...listing, outputs: [candidate] });
    for (const changed of [
        { ...listing, outputs: [candidate] }, { ...listing, outputs: [candidate, spent, spent] },
        { ...listing, outputs: [candidate, { ...spent, tx_hash: '66'.repeat(32) }] },
        { ...listing, outputs: [candidate, { ...spent, spend_key_images: [] }] },
        { ...listing, outputs: [spent, { ...candidate, public_key: 'ee'.repeat(32) }] },
        { ...listing, outputs: [spent, { ...candidate, amount: '100001' }] },
        { ...listing, per_byte_fee: 2 }, { ...listing, fee_mask: 2 }, { ...listing, fork_version: 17 },
    ]) assert.throws(() => guard.filter(route, changed));
    assert.equal(JSON.stringify(assessmentValue(p, publicLtcRows, [candidate, spent], new Set([spent.tx_hash + ':1']))).includes('dd'.repeat(32)), false);
});

test('WOW unknown reported fork metadata zero is retained exactly without a consensus-version claim', () => {
    const p = policy(); (p.operations[0] as any).asset = 'wow';
    const row = { tx_hash: '44'.repeat(32), index: 0, amount: '100000', height: 1, global_index: 42, subaddr_index: { major: 0, minor: 0 }, spend_key_images: [] };
    const a = assessmentValue(p, publicLtcRows, [row]); a.wow.feeParameters.forkVersion = 0;
    const scope = { policy: p, reviewedAt: Date.now() - 1000, validUntil: Date.now() + 60000, backendAdmission: { receiptSha256: '66'.repeat(32) } } as any;
    const guard = createInputAssessmentGuard(a, scope), route = '/wallet/lws/unspent_outs';
    const listing = { asset: 'wow', outputs: [row], per_byte_fee: 1, fee_mask: 1, fork_version: 0 };
    assert.deepEqual(guard.filter(route, listing), listing);
    for (const value of [1, -1, 256]) assert.throws(() => guard.filter(route, { ...listing, fork_version: value }));
    for (const value of [-1, 256]) { const bad = structuredClone(a); bad.wow.feeParameters.forkVersion = value; assert.throws(() => createInputAssessmentGuard(bad, scope)); }
});
