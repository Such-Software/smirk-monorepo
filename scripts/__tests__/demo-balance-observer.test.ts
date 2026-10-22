import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, chmodSync, linkSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BASE, PATHS, Refusal, boundedRequest, decimal, observeWallet, parseArgs, parseCustody, reconcileLtc, reconcileWow, run, publicFailure, readCustodyFrom, deriveMaterial, loadKeyImage, type Material, type Request } from '../observe-demo-balances';
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64);
const fake = (): Material => ({ fingerprint: 'PUBLIC-FINGERPRINT', publicKeys: [], ltcAddress: 'PUBLIC-LTC-ADDRESS', wowAddress: 'PUBLIC-WOW-ADDRESS', publicNostr: A,
    viewKey: 'PUBLIC-VIEW-MARKER', spendKey: 'PUBLIC-SPEND-MARKER', loginHeader: () => 'Nostr PUBLIC_AUTH_MARKER', erase() { } });
const wow = () => ({ asset: 'wow', total_received: '100000000000000', locked_balance: '200000000000', pending_balance: '300000000000', start_height: 100, scanned_height: 200, blockchain_height: 200, spent_outputs: [] as any[] });
const spend = (tx = B, image = A) => ({ amount: '100000000000', key_image: image, tx_pub_key: tx, out_index: 7, subaddr_index: { major: 2, minor: 3 } });
const ltc = () => ({ asset: 'ltc', address: 'PUBLIC-LTC-ADDRESS', confirmed: 10000000, unconfirmed: -2000000 });
const outs = () => ({ asset: 'ltc', address: 'PUBLIC-LTC-ADDRESS', utxos: [{ txid: A, vout: 0, value: 8000000, height: 100 }, { txid: B, vout: 1, value: 500000, height: 0 }] });
function requestWith(overrides: Record<string, any> = {}) {
    const calls: Array<{
        path: string;
        body: any;
        auth: string | undefined;
    }> = [];
    const request: Request = async (path, body, auth) => {
        calls.push({ path, body, auth });
        if (path in overrides) {
            const v = overrides[path];
            if (v instanceof Error)
                throw v;
            return v;
        }
        if (path === '/auth/check-restore')
            return { exists: true, keys_valid: true, wow_start_height: 100 };
        if (path === '/auth/nostr')
            return { is_new: false, user: { id: 'PUBLIC-USER-ID', nostr_pubkey: A }, access_token: 'PUBLIC_SESSION_MARKER' };
        if (path === '/wallet/utxo/balance')
            return ltc();
        if (path === '/wallet/utxo/utxos')
            return outs();
        if (path === '/wallet/lws/balance')
            return wow();
        throw new Error('unexpected endpoint');
    };
    return { request, calls };
}
function response(body: unknown, path: string, status = 200) {
    const value = new Response(JSON.stringify(body), { status });
    Object.defineProperty(value, 'url', { value: `${BASE}${path}` });
    return value;
}
test('default and explicit check cannot read custody, instantiate WASM or request an account', async () => {
    const forbidden = () => { throw new Error('effect called from check'); };
    for (const args of [[], ['--check'], ['--wallet', 'bob'], ['--check', '--custody-file', '/public/path/that/does/not/exist']]) {
        const result = await run(args, { keyImage: forbidden, custody: forbidden, request: forbidden });
        assert.equal(result.mode, 'check');
        assert.equal('custodyRead' in result && result.custodyRead, false);
        assert.equal('networkRequests' in result && result.networkRequests, 0);
    }
    for (const args of [['--observe'], ['--observe', '--custody-file', 'relative'], ['--observe', '--check'], ['--wallet', 'other'], ['--wallet', 'alice', '--wallet', 'alice'], ['--mnemonic', 'PUBLIC']])
        assert.throws(() => parseArgs(args));
});
test('custody assignments are parsed without shell expansion, duplicate or missing requested values', () => {
    const found = parseCustody('export SMOKE_ALICE_MNEMONIC="public marker"\nSMOKE_BOB_MNEMONIC=other marker # public comment', ['alice']);
    assert.equal(found.get('alice'), 'public marker');
    assert.equal(found.has('bob'), false);
    for (const text of ['SMOKE_ALICE_MNEMONIC=$(public command)', 'SMOKE_ALICE_MNEMONIC=public marker\nSMOKE_ALICE_MNEMONIC=other marker', 'SMOKE_BOB_MNEMONIC=public marker'])
        assert.throws(() => parseCustody(text, ['alice']));
});
test('exact atomic decimal conversions include WOW eleven decimals and LTC eight', () => {
    assert.equal(decimal(100000000000000n, 11), '1000.00000000000');
    assert.equal(decimal(10000000n, 8), '0.10000000');
    assert.equal(decimal(9007199254740993n, 11), '90071.99254740993');
});
test('WOW verifies real spends, skips ring decoys and passes the spent output subaddress', () => {
    const reply = wow();
    reply.spent_outputs = [spend(B), spend(C)];
    const args: unknown[][] = [];
    const result = reconcileWow(reply, fake(), 100, (...values) => { args.push(values); return values[2] === B ? A : C; });
    assert.equal(result.available.atoms, '99700000000000');
    assert.equal(result.received.atoms, '100000000000000');
    assert.equal(result.verifiedSpent.atoms, '100000000000');
    assert.deepEqual(args.map((a) => a.slice(2)), [[B, 7, 2, 3], [C, 7, 2, 3]]);
});
test('WOW keeps received observation while unavailable coverage or crypto never becomes available zero', () => {
    const scenarios = [
        { ...wow(), scanned_height: 199 }, { ...wow(), start_height: 101 }, { ...wow(), blockchain_height: 0 },
        { ...wow(), spent_outputs: [{ ...spend(), subaddr_index: undefined }] },
        { ...wow(), spent_outputs: [spend(), spend()] },
        { ...wow(), locked_balance: '100000000000001' },
    ];
    for (const reply of scenarios) {
        const result = reconcileWow(reply, fake(), 100, () => A);
        assert.equal(result.status, 'partial');
        assert.equal(result.received.atoms, '100000000000000');
        assert.equal(result.available.status, 'unknown');
        assert.equal('atoms' in result.available, false);
    }
    const broken = reconcileWow({ ...wow(), spent_outputs: [spend()] }, fake(), 100, () => { throw new Error('PUBLIC_PRIVATE_MARKER'); });
    assert.equal(broken.available.status, 'unknown');
    assert.ok(!JSON.stringify(broken).includes('PUBLIC_PRIVATE_MARKER'));
    assert.equal(reconcileWow(wow(), fake(), 100, () => A, -1).available.status, 'unknown');
});
test('malformed and lossy WOW amounts refuse instead of coercing', () => {
    for (const value of [42, '-1', '01', '1e4', '18446744073709551616'])
        assert.throws(() => reconcileWow({ ...wow(), total_received: value }, fake(), 100, () => A));
});
test('LTC reconciles actual confirmed unspent outputs and separates mempool amounts', () => {
    const result = reconcileLtc(ltc(), outs(), 'PUBLIC-LTC-ADDRESS');
    assert.equal(result.confirmed.atoms, '10000000');
    assert.equal(result.confirmedUnspent.atoms, '8000000');
    assert.equal(result.pendingUtxos.atoms, '500000');
    assert.equal(result.unconfirmedAtoms, '-2000000');
    assert.ok(result.spendability.includes('not-assessed'));
    for (const listing of [{ ...outs(), address: 'other' }, { ...outs(), utxos: [outs().utxos[0], outs().utxos[0]] }, { ...outs(), utxos: [{ ...outs().utxos[0], value: Number.MAX_SAFE_INTEGER + 1 }] }])
        assert.throws(() => reconcileLtc(ltc(), listing, 'PUBLIC-LTC-ADDRESS'));
});
test('unknown seed/version or unlinked auth never falls back to creating or registering', async () => {
    for (const override of [
        { '/auth/check-restore': { exists: false } }, { '/auth/check-restore': { exists: true, keys_valid: false } },
        { '/auth/nostr': new Refusal('authentication_refused') }, { '/auth/nostr': { is_new: true, user: { id: 'PUBLIC', nostr_pubkey: A }, access_token: 'PUBLIC' } },
        { '/auth/nostr': { is_new: false, user: { id: 'PUBLIC', nostr_pubkey: B }, access_token: 'PUBLIC' } },
    ]) {
        const { request, calls } = requestWith(override);
        const result = await observeWallet('alice', 'PUBLIC-MARKER', request, () => A, fake);
        assert.equal(result.authentication, 'unknown');
        assert.ok(calls.every((c) => !c.path.startsWith('/wallet/')));
        assert.ok(calls.every((c) => PATHS.includes(c.path as any)));
    }
});
test('successful observation uses only existing APIs and never sends a spend key', async () => {
    const { request, calls } = requestWith();
    let erased = false;
    const material = fake();
    material.erase = () => { erased = true; };
    const result = await observeWallet('bob', 'PUBLIC-MARKER', request, () => A, () => material);
    assert.equal(result.authentication, 'existing-account');
    assert.equal(result.wow.available.status, 'observed');
    assert.ok(erased);
    assert.ok(!JSON.stringify(calls).includes('PUBLIC-SPEND-MARKER'));
    assert.ok(calls.filter((c) => c.path.startsWith('/wallet/')).every((c) => c.auth === 'Bearer PUBLIC_SESSION_MARKER'));
    const text = JSON.stringify(result);
    for (const value of ['PUBLIC_SESSION_MARKER', 'PUBLIC-VIEW-MARKER', 'PUBLIC-SPEND-MARKER', 'PUBLIC-LTC-ADDRESS', 'PUBLIC-WOW-ADDRESS'])
        assert.ok(!text.includes(value));
});
test('one asset refusal remains unknown while the other observation survives', async () => {
    const { request } = requestWith({ '/wallet/lws/balance': new Error('PRIVATE_RESPONSE_MARKER') });
    const result = await observeWallet('carol', 'PUBLIC-MARKER', request, () => A, fake);
    assert.equal(result.ltc.status, 'observed');
    assert.equal(result.wow.status, 'unknown');
    assert.ok(!JSON.stringify(result).includes('PRIVATE_RESPONSE_MARKER'));
});
test('bounded transport pins origin, disables redirects and cannot call mutation routes', async () => {
    const calls: any[] = [];
    const request = boundedRequest((async (url: any, options: any) => { calls.push({ url, options }); return response({ exists: true }, '/auth/check-restore'); }) as typeof fetch, performance.now() + 5000);
    await request('/auth/check-restore', {});
    assert.equal(calls[0].url, `${BASE}/auth/check-restore`);
    assert.equal(calls[0].options.redirect, 'error');
    assert.equal(calls[0].options.credentials, 'omit');
    for (const path of ['/wallet/lws/register', '/auth/extension', '/auth/nostr/link', '/wallet/utxo/broadcast', 'https://other.invalid'])
        await assert.rejects(request(path as any, {}));
    assert.equal(calls.length, 1);
});
test('HTTP denial, cross-origin responses and oversized responses produce no raw payload', async () => {
    const cases = [() => response({ error: 'PRIVATE_RESPONSE_MARKER' }, '/auth/check-restore', 401), () => { const r = response({}, '/auth/check-restore'); Object.defineProperty(r, 'url', { value: 'https://other.invalid' }); return r; }, () => response({ value: 'PRIVATE_RESPONSE_MARKER'.repeat(60000) }, '/auth/check-restore')];
    for (const make of cases) {
        const request = boundedRequest((async () => make()) as typeof fetch, performance.now() + 5000);
        await assert.rejects(request('/auth/check-restore', {}), (error: unknown) => error instanceof Refusal && !error.message.includes('PRIVATE_RESPONSE_MARKER'));
    }
});
test('saved scan height must be a positive safe integer before availability can be observed', () => {
    for (const height of [Infinity, NaN, 100.5, Number.MAX_SAFE_INTEGER + 1, undefined, 0]) {
        const result = reconcileWow(wow(), fake(), height as number, () => A);
        assert.equal(result.received.atoms, '100000000000000');
        assert.equal(result.available.status, 'unknown');
    }
});
test('only private regular unlinked custody fixtures are accepted and reads are bounded', () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'smirk-balance-policy-'));
    const file = join(root, 'public-custody.env');
    try {
        writeFileSync(file, 'SMOKE_ALICE_MNEMONIC="public marker"\n', { mode: 0o600 });
        assert.equal(readCustodyFrom(file, ['alice']).get('alice'), 'public marker');
        chmodSync(file, 0o644);
        assert.throws(() => readCustodyFrom(file, ['alice']));
        chmodSync(file, 0o600);
        linkSync(file, join(root, 'hardlink'));
        assert.throws(() => readCustodyFrom(file, ['alice']));
        rmSync(join(root, 'hardlink'));
        symlinkSync(file, join(root, 'symlink'));
        assert.throws(() => readCustodyFrom(join(root, 'symlink'), ['alice']));
        writeFileSync(file, 'X'.repeat(65537));
        assert.throws(() => readCustodyFrom(file, ['alice']));
    }
    finally {
        rmSync(root, { recursive: true, force: true });
    }
});
test('production core derivation and actual Node WASM key-image path integrate on an existing public BIP39 vector', () => {
    // Standard published BIP39 zero-entropy vector, never an owner wallet.
    const material = deriveMaterial('abandon '.repeat(11) + 'about');
    try {
        assert.ok(material.ltcAddress.startsWith('ltc1'));
        assert.equal(material.publicNostr.length, 64);
        const actual = loadKeyImage();
        const computed = actual(material.viewKey, material.spendKey, '58' + '66'.repeat(31), 0, 0, 0);
        const reply = wow();
        reply.spent_outputs = [{ amount: '100000000000', key_image: computed, tx_pub_key: '58' + '66'.repeat(31), out_index: 0, subaddr_index: { major: 0, minor: 0 } }];
        const result = reconcileWow(reply, material, 100, actual);
        assert.equal(result.available.status, 'observed');
        assert.equal(result.verifiedSpent.atoms, '100000000000');
    }
    finally {
        material.erase();
        material.viewKey = '';
        material.spendKey = '';
    }
});
test('safe caught causes distinguish missing custody, denial and network timeout without raw context', async () => {
    const absent = '/private/tmp/smirk-absent-balance-fixture-' + process.pid;
    const denied = new Error('PRIVATE_PATH_AND_BODY');
    Object.assign(denied, { code: 'EACCES' });
    const result = await run(['--observe', '--custody-file', '/public/custody-fixture.env', '--wallet', 'alice'], { keyImage: () => () => A, custody: () => { throw denied; }, request: () => requestWith().request }).catch((error) => error);
    const redacted = publicFailure(result);
    assert.ok(redacted.cause.includes('eacces'));
    assert.ok(!JSON.stringify(redacted).includes('PRIVATE_PATH_AND_BODY'));
    assert.throws(() => readCustodyFrom(absent, ['alice']), (error: any) => error.code === 'ENOENT');
    for (const failure of [Object.assign(new Error('PRIVATE_NETWORK_DETAIL'), { name: 'AbortError' }), Object.assign(new Error('PRIVATE_NETWORK_DETAIL'), { cause: { code: 'ENOTFOUND' } })]) {
        const request = boundedRequest((async () => { throw failure; }) as typeof fetch, performance.now() + 5000);
        await assert.rejects(request('/auth/check-restore', {}), (error: unknown) => error instanceof Refusal && !error.code.includes('PRIVATE') && error.code !== 'request_unavailable');
    }
});
