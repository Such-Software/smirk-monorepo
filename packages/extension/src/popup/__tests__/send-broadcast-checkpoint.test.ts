import './_chrome-stub';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test, beforeEach, afterEach, mock } from 'node:test';
import { generateMnemonicPhrase, WalletKeystore, api, chainProviders, SmirkApi, SmirkUtxoProvider, SmirkLwsProvider, type UnlockedWallet, type UtxoChainProvider, type LwsChainProvider } from '@smirk/core';
import { bitcoin, monero } from '@smirk/wasm';
import { walletKeystore } from '../singletons';
import { send } from '../send-handler';
import { setSendJournalScope, SEND_JOURNAL_KEY } from '../send-journal';
import { utxoTransactionId, type ControlledSend, type DurableSendSink, type PreparedSend } from '../send-broadcast-checkpoint';
// Public inert serialization, not a valid spend. All signer/network calls below
// are mocks. This exercises actual producer ordering without funds or entropy.
const UTXO_WIRE = '02000000011111111111111111111111111111111111111111111111111111111111111111000000000100ffffffff01e803000000000000015100000000';
const WOW_WIRE = 'deadbeef';
const WOW_ID = '33'.repeat(32);
const originalUtxo = chainProviders.utxo('ltc');
const originalLws = chainProviders.lws('wow');
const originalBase = api.getBaseUrl();
let active: UnlockedWallet;
let historyWrites: string[];
beforeEach(() => {
    historyWrites = [];
    mock.method(walletKeystore, 'assertUnlockedWallet', (wallet: UnlockedWallet) => {
        if (wallet !== active) throw new Error('locked');
        if (wallet.fingerprint !== 'public-fixture-wallet') WalletKeystore.prototype.assertUnlockedWallet.call(walletKeystore, wallet);
    });
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    mock.method(chrome.storage.local, 'set', async (items: Record<string, unknown>) => { await set(items); historyWrites.push(...Object.keys(items).filter((key) => key.startsWith(SEND_JOURNAL_KEY))); });
    setSendJournalScope('public-fixture-wallet');
});
afterEach(async () => {
    await walletKeystore.destroy();
    mock.restoreAll();
    chainProviders.setUtxo('ltc', originalUtxo);
    chainProviders.setLws('wow', originalLws);
    api.setBaseUrl(originalBase);
    setSendJournalScope(null);
});
async function harness(asset: 'ltc' | 'wow') {
    const destination = asset === 'ltc' ? 'ltc1q7r4kygvluu4q8syms7kvxyl35e3aehgquatz2e' : 'PUBLIC-DESTINATION';
    const cn = { privateViewKey: new Uint8Array(32).fill(7), privateSpendKey: new Uint8Array(32).fill(3) };
    const wallet = asset === 'ltc' ? await walletKeystore.createWallet({ mnemonic: generateMnemonicPhrase(), password: randomBytes(24).toString('hex') }) : { fingerprint: 'public-fixture-wallet', mnemonic: 'PUBLIC MOCK SIGNER INPUT', keys: { btc: { privateKey: new Uint8Array(32).fill(1) }, wow: cn }, addresses: { ltc: 'PUBLIC-LTC-SOURCE', wow: 'PUBLIC-WOW-SOURCE' } } as unknown as UnlockedWallet;
    if (asset === 'ltc') wallet.addresses.ltc = 'PUBLIC-LTC-SOURCE';
    active = wallet;
    setSendJournalScope(wallet.fingerprint);
    let signs = 0, broadcasts = 0;
    let onBroadcast = () => { };
    let response: 'success' | 'error' | 'throw' | 'mismatch' | 'false-success' = 'success';
    const events: string[] = [];
    const broadcast = async () => {
        broadcasts++;
        events.push('broadcast');
        onBroadcast();
        if (response === 'throw')
            throw new Error('PRIVATE_RESPONSE_MUST_NOT_ESCAPE');
        if (response === 'error')
            return { error: 'PRIVATE_RESPONSE_MUST_NOT_ESCAPE', status: 503 };
        return { data: asset === 'ltc' ? { txid: response === 'mismatch' ? '44'.repeat(32) : utxoTransactionId(UTXO_WIRE) } : { success: response !== 'false-success', status: 'ok' }, status: 200 };
    };
    const utxo = new SmirkUtxoProvider('ltc', api);
    mock.method(utxo, 'listOutputs', async () => ({ data: { asset: 'ltc', address: 'PUBLIC-LTC-SOURCE', utxos: [{ txid: '11'.repeat(32), vout: 0, value: 1000000, height: 1 }] }, status: 200 }));
    mock.method(utxo, 'broadcast', broadcast as never);
    const lws = new SmirkLwsProvider('wow', api);
    mock.method(lws, 'listOutputs', (async () => ({ data: { outputs: [{ amount: '5000000000000', public_key: 'PUBLIC-OUTPUT', tx_pub_key: '22'.repeat(32), index: 0, global_index: 1, height: 1, rct: 'PUBLIC', spend_key_images: [] }], per_byte_fee: 1, fee_mask: 1 }, status: 200 })) as never);
    mock.method(lws, 'getRandomOutputs', (async () => ({ data: { outputs: Array.from({ length: 42 }, (_, i) => ({ global_index: 100 + i, public_key: 'PUBLIC-DECOY', rct: 'PUBLIC' })) }, status: 200 })) as never);
    mock.method(lws, 'broadcast', broadcast as never);
    chainProviders.setUtxo('ltc', utxo);
    chainProviders.setLws('wow', lws);
    mock.method(bitcoin, 'buildPsbt', () => 'PUBLIC-PSBT');
    mock.method(bitcoin, 'signPsbt', () => { signs++; events.push('sign'); return JSON.stringify({ psbt: 'PUBLIC-PSBT', inputs_total: 1, inputs_signed: 1 }); });
    mock.method(bitcoin, 'extractTx', () => UTXO_WIRE);
    mock.method(monero, 'computeKeyImage', () => JSON.stringify({ success: true, data: '55'.repeat(32) }));
    mock.method(monero, 'estimateFee', () => JSON.stringify({ success: true, data: 1000 }));
    mock.method(monero, 'signTransaction', () => { signs++; events.push('sign'); return JSON.stringify({ success: true, data: { tx_hex: WOW_WIRE, tx_hash: WOW_ID, fee: 1000, tx_key: 'PRIVATE_TX_KEY_MUST_NOT_ESCAPE', outgoing_view_key: 'PRIVATE_OUTGOING_MUST_NOT_ESCAPE' } }); });
    const statements: PreparedSend[] = [];
    const outcomes: string[] = [];
    const sink: DurableSendSink = {
        async admit(context) { events.push('admit'); return { status: 'fresh', admissionId: 'public-admission', operationId: context.review.operationId, contextSha256: context.contextSha256 }; },
        async prepare(statement) { events.push('prepare'); statements.push(statement); return { status: 'fresh', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 }; },
        async recordOutcome(statement, outcome) { events.push('outcome'); outcomes.push(outcome); return { status: 'durable', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 }; },
    };
    const control: ControlledSend = { mode: 'durable-required', review: { caseId: 'public-case', reviewId: 'public-review', operationId: 'public-operation', walletFingerprint: wallet.fingerprint, backendUrl: api.getBaseUrl(), validUntil: Date.now() + 60000 }, sink };
    const invoke = (option: ControlledSend | undefined = control) => send(wallet, { fromAssetId: asset, amountAtomic: asset === 'ltc' ? 1000n : 100000000000n, toAddress: destination, feeRateSatPerVb: 1, sweep: false }, new Set(), option);
    return { wallet, destination, sink, control, statements, outcomes, events, invoke, counts: () => ({ signs, broadcasts }), onBroadcast: (operation: () => void) => { onBroadcast = operation; }, fail: (value: typeof response) => { response = value; }, mutateProviderAsset: () => { Object.assign(asset === 'ltc' ? utxo : lws, { asset: asset === 'ltc' ? 'btc' : 'xmr' }); }, replaceProvider: () => {
            if (asset === 'ltc')
                chainProviders.setUtxo(asset, { ...utxo } as unknown as UtxoChainProvider);
            else
                chainProviders.setLws(asset, { ...lws } as unknown as LwsChainProvider);
        } };
}
async function settleHistory() { await new Promise((resolve) => setTimeout(resolve, 10)); }
for (const asset of ['ltc', 'wow'] as const) {
    test(`${asset}: custom provider or another client is refused before admission/signing/POST`, async () => {
        const h = await harness(asset);
        h.replaceProvider();
        assert.equal((await h.invoke()).ok, false);
        const other = new SmirkApi(api.getBaseUrl());
        if (asset === 'ltc')
            chainProviders.setUtxo(asset, new SmirkUtxoProvider(asset, other));
        else
            chainProviders.setLws(asset, new SmirkLwsProvider(asset, other));
        assert.equal((await h.invoke()).ok, false);
        assert.deepEqual(h.counts(), { signs: 0, broadcasts: 0 });
        assert.deepEqual(h.events, []);
    });
    test(`${asset}: changed provider asset refuses before admission and signing`, async () => {
        const h = await harness(asset);
        h.mutateProviderAsset();
        assert.equal((await h.invoke()).ok, false);
        assert.deepEqual(h.counts(), { signs: 0, broadcasts: 0 });
    });
    for (const phase of ['signer', 'backend'] as const) {
        test(`${asset}: controlled ${phase} PRIVATE_CANARY diagnostics never escape or broadcast`, async () => {
            const h = await harness(asset);
            if (phase === 'signer') {
                if (asset === 'ltc')
                    mock.method(bitcoin, 'signPsbt', () => { throw new Error('PRIVATE_CANARY_SIGNER'); });
                else
                    mock.method(monero, 'signTransaction', () => { throw new Error('PRIVATE_CANARY_SIGNER'); });
            }
            else if (asset === 'ltc')
                mock.method(chainProviders.utxo(asset), 'listOutputs', async () => ({ error: 'PRIVATE_CANARY_BACKEND', status: 503 }));
            else
                mock.method(chainProviders.lws(asset), 'listOutputs', async () => ({ error: 'PRIVATE_CANARY_BACKEND', status: 503 }));
            const result = await h.invoke();
            assert.equal(result.ok, false);
            assert.ok(!JSON.stringify(result).includes('PRIVATE_CANARY'));
            assert.equal(h.counts().broadcasts, 0);
            await settleHistory();
            assert.equal(historyWrites.length, 0);
        });
    }
    test(`${asset}: absent sink, expired review and mismatched loaded wallet refuse before signing`, async () => {
        const h = await harness(asset);
        for (const control of [{ ...h.control, sink: undefined }, { ...h.control, review: { ...h.control.review, validUntil: Date.now() - 1 } }, { ...h.control, review: { ...h.control.review, walletFingerprint: 'different-wallet' } }]) {
            const result = await h.invoke(control as ControlledSend);
            assert.equal(result.ok, false);
        }
        assert.deepEqual(h.counts(), { signs: 0, broadcasts: 0 });
        assert.equal(historyWrites.length, 0);
    });
    test(`${asset}: durable prepare is before POST and receives exact immutable public projection`, async () => {
        const h = await harness(asset);
        const result = await h.invoke();
        assert.equal(result.ok, true);
        assert.deepEqual(h.events, ['admit', 'sign', 'prepare', 'broadcast', 'outcome']);
        const statement = h.statements[0]!;
        assert.equal(statement.submissionMayOccur, true);
        assert.equal(statement.signedWire, asset === 'ltc' ? UTXO_WIRE : WOW_WIRE);
        assert.equal(statement.txid, asset === 'ltc' ? utxoTransactionId(UTXO_WIRE) : WOW_ID);
        assert.equal(statement.walletFingerprint, h.wallet.fingerprint);
        assert.equal(statement.sourceAddress, h.wallet.addresses[asset]);
        assert.equal(statement.destination, h.destination);
        assert.equal(statement.amountAtomic, asset === 'ltc' ? '1000' : '100000000000');
        assert.ok(BigInt(statement.feeAtomic) > 0n);
        assert.ok(Object.isFrozen(statement) && Object.isFrozen(statement.review) && Object.isFrozen(statement.inputIds));
        const serialized = JSON.stringify(statement);
        for (const forbidden of ['mnemonic', 'private', 'viewKey', 'spendKey', 'tx_key', 'outgoing_view_key', 'PRIVATE_', 'MOCK SIGNER'])
            assert.ok(!serialized.includes(forbidden));
        assert.deepEqual(h.outcomes, ['submitted']);
        await settleHistory();
        assert.ok(historyWrites.some((key) => key.includes(h.wallet.fingerprint)));
    });
    for (const refusal of ['duplicate', 'unknown', 'throw', 'wrong-operation', 'wrong-context'] as const) {
        test(`${asset}: ${refusal} admission blocks all signing and submission`, async () => {
            const h = await harness(asset);
            h.sink.admit = async (context) => {
                if (refusal === 'throw')
                    throw new Error('PRIVATE_ADMISSION_DETAIL');
                return { status: refusal === 'wrong-operation' || refusal === 'wrong-context' ? 'fresh' : refusal, admissionId: 'public-admission', operationId: refusal === 'wrong-operation' ? 'other-operation' : context.review.operationId, contextSha256: refusal === 'wrong-context' ? '00'.repeat(32) : context.contextSha256 } as never;
            };
            const result = await h.invoke();
            assert.equal(result.ok, false);
            assert.ok(!JSON.stringify(result).includes('PRIVATE_'));
            assert.deepEqual(h.counts(), { signs: 0, broadcasts: 0 });
            assert.deepEqual(h.statements, []);
            await settleHistory();
            assert.equal(historyWrites.length, 0);
        });
    }
    for (const refusal of ['throw', 'duplicate', 'unknown', 'wrong-digest'] as const) {
        test(`${asset}: ${refusal} prepare cannot grant submission or success history`, async () => {
            const h = await harness(asset);
            h.sink.prepare = async (statement) => {
                h.statements.push(statement);
                if (refusal === 'throw')
                    throw new Error('PRIVATE_SINK_MUST_NOT_ESCAPE');
                return { status: refusal === 'wrong-digest' ? 'fresh' : refusal, admissionId: statement.admissionId, txid: statement.txid, wireSha256: refusal === 'wrong-digest' ? '00'.repeat(32) : statement.wireSha256 } as never;
            };
            const result = await h.invoke();
            assert.equal(result.ok, false);
            assert.ok(!JSON.stringify(result).includes('PRIVATE_'));
            assert.deepEqual(h.counts(), { signs: 1, broadcasts: 0 });
            assert.deepEqual(h.outcomes, []);
            await settleHistory();
            assert.equal(historyWrites.length, 0);
        });
    }
    for (const change of ['expiry', 'wallet', 'fingerprint', 'source', 'provider', 'asset', 'backend'] as const) {
        test(`${asset}: ${change} change during durable prepare refuses before POST`, async () => {
            const h = await harness(asset);
            h.sink.prepare = async (statement) => {
                if (change === 'expiry')
                    mock.method(Date, 'now', () => h.control.review.validUntil + 1);
                if (change === 'wallet')
                    active = {} as UnlockedWallet;
                if (change === 'fingerprint')
                    h.wallet.fingerprint = 'changed';
                if (change === 'source')
                    h.wallet.addresses[asset] = 'CHANGED-PUBLIC-SOURCE';
                if (change === 'asset')
                    h.mutateProviderAsset();
                if (change === 'provider')
                    h.replaceProvider();
                if (change === 'backend')
                    api.setBaseUrl('https://public.invalid/api/v1');
                return { status: 'fresh', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 };
            };
            const result = await h.invoke();
            assert.equal(result.ok, false);
            assert.equal(h.counts().broadcasts, 0);
            await settleHistory();
            assert.equal(historyWrites.length, 0);
        });
    }
    for (const failure of ['error', 'throw', ...(asset === 'ltc' ? ['mismatch'] as const : ['false-success'] as const)] as const) {
        test(`${asset}: ambiguous ${failure} records uncertainty once without rebuilding or success history`, async () => {
            const h = await harness(asset);
            h.fail(failure);
            const consoleCalls = mock.method(console, 'error', () => { });
            const result = await h.invoke();
            assert.equal(result.ok, false);
            assert.ok(!JSON.stringify(result).includes('PRIVATE_'));
            assert.deepEqual(h.counts(), { signs: 1, broadcasts: 1 });
            assert.deepEqual(h.outcomes, ['unknown']);
            assert.equal(consoleCalls.mock.callCount(), 0);
            await settleHistory();
            assert.equal(historyWrites.length, 0);
        });
    }
    test(`${asset}: retained uncertain operation cannot rebuild or resubmit on another invocation`, async () => {
        const h = await harness(asset);
        h.fail('throw');
        let admitted = false;
        h.sink.admit = async (context) => {
            const status = admitted ? 'duplicate' : 'fresh';
            admitted = true;
            return { status, admissionId: 'public-admission', operationId: context.review.operationId, contextSha256: context.contextSha256 } as never;
        };
        const first = await h.invoke(), second = await h.invoke();
        assert.equal(first.ok, false);
        assert.equal(second.ok, false);
        assert.deepEqual(h.counts(), { signs: 1, broadcasts: 1 });
        assert.deepEqual(h.outcomes, ['unknown']);
        await settleHistory();
        assert.equal(historyWrites.length, 0);
    });
    test(`${asset}: another admission cannot acknowledge this prepared wire`, async () => {
        const h = await harness(asset);
        h.sink.prepare = async (statement) => ({ status: 'fresh', admissionId: 'other-admission', txid: statement.txid, wireSha256: statement.wireSha256 });
        assert.equal((await h.invoke()).ok, false);
        assert.equal(h.counts().broadcasts, 0);
        await settleHistory();
        assert.equal(historyWrites.length, 0);
    });
    test(`${asset}: outcome recording remains permitted after admission expiry and lock`, async () => {
        const h = await harness(asset);
        h.onBroadcast(() => {
            mock.method(Date, 'now', () => h.control.review.validUntil + 1);
            active = {} as UnlockedWallet;
        });
        const result = await h.invoke();
        assert.equal(result.ok, true);
        assert.deepEqual(h.outcomes, ['submitted']);
        assert.deepEqual(h.counts(), { signs: 1, broadcasts: 1 });
    });
    test(`${asset}: outcome sink failure holds uncertainty and cannot record success`, async () => {
        const h = await harness(asset);
        h.sink.recordOutcome = async () => { throw Object.assign(new Error('PRIVATE_DISK_CONTEXT'), { code: 'ENOSPC' }); };
        const result = await h.invoke();
        assert.equal(result.ok, false);
        assert.ok(!JSON.stringify(result).includes('PRIVATE_'));
        assert.deepEqual(h.counts(), { signs: 1, broadcasts: 1 });
        await settleHistory();
        assert.equal(historyWrites.length, 0);
    });
    test(`${asset}: no controlled option preserves ordinary send without a sink`, async () => {
        const h = await harness(asset);
        const result = await send(h.wallet, { fromAssetId: asset, amountAtomic: 1000n, toAddress: h.destination, feeRateSatPerVb: 1, sweep: false });
        assert.equal(result.ok, true);
        assert.deepEqual(h.counts(), { signs: 1, broadcasts: 1 });
        assert.deepEqual(h.statements, []);
        assert.deepEqual(h.outcomes, []);
    });
}
