import {controlledFeePlanDigest} from '../send-broadcast-checkpoint';
import {keepUtxoInstallationForSendTests} from '../../../../core/src/__tests__/closed-native-source-fixture.mjs';
import './_chrome-stub';
import {installFeeConsentDom} from './fee-consent-dom';
import {Transaction,p2wpkh} from '@scure/btc-signer';
import {HDKey} from '@scure/bip32';
import type {BtcBuildPsbtParams} from '@smirk/wasm';
import {base64,hex} from '@scure/base';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test, beforeEach, afterEach, mock } from 'node:test';
import type {UnlockedWallet,UtxoChainProvider,LwsChainProvider} from '@smirk/core';
keepUtxoInstallationForSendTests();
const {generateMnemonicPhrase,WalletKeystore,UTXO_RELAY_NOTICE,api,chainProviders,SmirkApi,SmirkUtxoProvider,SmirkLwsProvider} = await import('@smirk/core');
const {bitcoin,monero} = await import('@smirk/wasm');
const {walletKeystore} = await import('../singletons');
const {send} = await import('../send-handler');
const {setSendJournalScope,SEND_JOURNAL_KEY} = await import('../send-journal');
import type {ControlledSend,DurableSendSink,PreparedSend} from '../send-broadcast-checkpoint';
const {utxoTransactionId} = await import('../send-broadcast-checkpoint');
const {prepareSyntheticWowSpendFixture} = await import('./_wow-spend-fixture');
const feeUi=installFeeConsentDom();
// Synthetic IDB for these UI tests. The two-tab qualification uses a real browser.
function installUtxoIndexedDbFixture() {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')!;
    const privacy = globalThis.indexedDB;
    const records = new Map<string, Map<string, unknown>>();
    const open = (name: string) => {
        if (!/^smirk-wallet-(btc|ltc)-/.test(name)) return privacy.open(name);
        if (!records.has(name)) records.set(name, new Map());
        const data = records.get(name)!;
        const database = {version: 1, objectStoreNames: {length: 1, contains: (key: string) => key === 'wallets'}, close() {},
            transaction(_store: string, _mode: string, options?: {durability: string}) {
                let aborted = false;
                const tx = {durability: options?.durability, oncomplete() {}, onabort() {},
                    abort() { aborted = true; queueMicrotask(() => tx.onabort()); },
                    objectStore: () => ({
                        get(key: string) {
                            const request = {result: structuredClone(data.get(key)), onsuccess() {}};
                            queueMicrotask(() => {
                                request.onsuccess();
                                if (!aborted) queueMicrotask(() => { if (!aborted) tx.oncomplete(); });
                            });
                            return request;
                        },
                        put(value: unknown, key: string) { data.set(key, structuredClone(value)); return {}; },
                    }),
                };
                return tx;
            },
        };
        const request = {result: database, onsuccess() {}};
        queueMicrotask(() => request.onsuccess());
        return request;
    };
    const adapted = {open};
    Object.defineProperty(globalThis, 'indexedDB', {configurable: true, value: adapted});
    return () => { if (globalThis.indexedDB === (adapted as unknown)) Object.defineProperty(globalThis, 'indexedDB', previous); };
}
function syntheticSignedUtxo(wallet: UnlockedWallet, asset: 'btc' | 'ltc', params: BtcBuildPsbtParams, altered = false) {
    const network = asset === 'ltc' ? {bech32: 'ltc', pubKeyHash: 0x30, scriptHash: 0x32, wif: 0xb0} : undefined;
    const key = HDKey.fromMasterSeed(wallet.seed!).derive(asset === 'ltc' ? "m/84'/2'/0'/0/0" : "m/84'/0'/0'/0/0");
    const sender = p2wpkh(key.publicKey!, network);
    assert.equal(sender.address, wallet.addresses[asset]);
    const tx = new Transaction({version: 2});
    for (const input of params.inputs) tx.addInput({txid: input.txid, index: input.vout, sequence: 0xfffffffd,
        witnessUtxo: {script: sender.script, amount: BigInt(input.valueSat)}});
    tx.addOutputAddress(params.recipientAddress, BigInt(params.recipientSat), network);
    if (params.changeSat) tx.addOutputAddress(params.changeAddress!, BigInt(params.changeSat), network);
    const unsigned = base64.encode(tx.toPSBT());
    if (altered) tx.updateOutput(0, {amount: BigInt(params.recipientSat) - 1n});
    tx.sign(key.privateKey!);
    tx.finalize();
    return {unsigned, wire: hex.encode(tx.extract())};
}

// Public inert serialization, not a valid spend. Signer and network calls are mocks.
const UTXO_WIRE = '02000000011111111111111111111111111111111111111111111111111111111111111111000000000100ffffffff01e803000000000000015100000000';
const WOW_WIRE = 'deadbeef';
const WOW_ID = '33'.repeat(32);
const originalUtxo = chainProviders.utxo('ltc');
const originalLws = chainProviders.lws('wow');
const originalBase = api.getBaseUrl();
let active: UnlockedWallet;
let historyWrites: string[];
beforeEach(async (t) => {
    historyWrites = [];
    await prepareSyntheticWowSpendFixture(t);
    const restore = installUtxoIndexedDbFixture();
    t.after(restore);
    mock.method(walletKeystore, 'assertUnlockedWallet', (wallet: UnlockedWallet) => {
        if (wallet !== active) throw new Error('locked');
        WalletKeystore.prototype.assertUnlockedWallet.call(walletKeystore, wallet);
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
    const wallet = await walletKeystore.createWallet({ mnemonic: generateMnemonicPhrase(), password: randomBytes(24).toString('hex'), iterations: 1_000 });
    wallet.addresses.wow = 'PUBLIC-WOW-SOURCE';
    active = wallet;
    setSendJournalScope(wallet.fingerprint);
    let signs = 0, broadcasts = 0,wire=UTXO_WIRE;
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
        return { data: asset === 'ltc' ? { txid: response === 'mismatch' ? '44'.repeat(32) : utxoTransactionId(wire) } : { success: response !== 'false-success', status: 'ok' }, status: 200 };
    };
    const utxo = new SmirkUtxoProvider('ltc', api);
    mock.method(utxo, 'listOutputs', async () => ({ data: { asset: 'ltc', address: wallet.addresses.ltc, utxos: [{ txid: '11'.repeat(32), vout: 0, value: 1000000, height: 1 }] }, status: 200 }));
    mock.method(utxo, 'broadcast', broadcast as never);
    const lws = chainProviders.lws('wow');
    mock.method(lws, 'listOutputs', (async () => ({ data: { outputs: [{ amount: '5000000000000', public_key: 'PUBLIC-OUTPUT', tx_pub_key: '22'.repeat(32), index: 0, global_index: 1, height: 1, rct: 'PUBLIC', spend_key_images: [] }], per_byte_fee: 1, fee_mask: 1 }, status: 200 })) as never);
    mock.method(lws, 'getRandomOutputs', (async () => ({ data: { outputs: Array.from({ length: 42 }, (_, i) => ({ global_index: 100 + i, public_key: 'PUBLIC-DECOY', rct: 'PUBLIC' })) }, status: 200 })) as never);
    mock.method(lws, 'broadcast', broadcast as never);
    chainProviders.setUtxo('ltc', utxo);
    chainProviders.setLws('wow', lws);
    mock.method(bitcoin, 'buildPsbt', params => {
        const signed = syntheticSignedUtxo(wallet, 'ltc', params);
        wire = signed.wire;
        return signed.unsigned;
    });
    mock.method(bitcoin, 'signPsbt', () => { signs++; events.push('sign'); return JSON.stringify({ psbt: 'PUBLIC-PSBT', inputs_total: 1, inputs_signed: 1 }); });
    mock.method(bitcoin, 'extractTx', () => wire);
    mock.method(monero, 'computeKeyImage', () => JSON.stringify({ success: true, data: '55'.repeat(32) }));
    mock.method(monero, 'estimateFee', () => JSON.stringify({ success: true, data: 1000 }));
    mock.method(monero,'quoteTransaction',json=>{const params=JSON.parse(json);return JSON.stringify({success:true,data:{fee_atomic:'1000',recipient_atomic:String(params.destinations[0].amount),input_atomic:params.inputs.reduce((n:bigint,input:any)=>n+BigInt(input.output.amount),0n).toString()}});});
    mock.method(monero, 'signTransaction', () => { signs++; events.push('sign'); return JSON.stringify({ success: true, data: { tx_hex: WOW_WIRE, tx_hash: WOW_ID, fee: 1000, tx_key: 'PRIVATE_TX_KEY_MUST_NOT_ESCAPE', outgoing_view_key: 'PRIVATE_OUTGOING_MUST_NOT_ESCAPE' } }); });
    const statements: PreparedSend[] = [];
    const outcomes: string[] = [];
    const sink: DurableSendSink = {
            async authorizeFeePlan(context,plan){return {status:'authorized',admissionId:'public-admission',operationId:context.review.operationId,planSha256:controlledFeePlanDigest(plan)};},
        async admit(context) { events.push('admit'); return { status: 'fresh', admissionId: 'public-admission', operationId: context.review.operationId, contextSha256: context.contextSha256 }; },
        async prepare(statement) { events.push('prepare'); statements.push(statement); return { status: 'fresh', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 }; },
        async recordOutcome(statement, outcome) { events.push('outcome'); outcomes.push(outcome); return { status: 'durable', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 }; },
    };
    const control: ControlledSend = { mode: 'durable-required', review: { caseId: 'public-case', reviewId: 'public-review', operationId: 'public-operation', walletFingerprint: wallet.fingerprint, backendUrl: api.getBaseUrl(), validUntil: Date.now() + 60000 }, sink };
    const invoke = (option: ControlledSend | undefined = control) => send(wallet, { fromAssetId: asset, amountAtomic: asset === 'ltc' ? 1000n : 100000000000n, toAddress: destination, feeRateSatPerVb: 1, sweep: false }, new Set(), option);
    return { wire:()=>wire, wallet, destination, sink, control, statements, outcomes, events, invoke, counts: () => ({ signs, broadcasts }), onBroadcast: (operation: () => void) => { onBroadcast = operation; }, fail: (value: typeof response) => { response = value; }, mutateProviderAsset: () => { Object.assign(asset === 'ltc' ? utxo : lws, { asset: asset === 'ltc' ? 'btc' : 'xmr' }); }, replaceProvider: () => {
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
        for (const control of [{ ...h.control, sink: undefined }, { ...h.control, sink:{...h.sink,authorizeFeePlan:undefined} }, { ...h.control, review: { ...h.control.review, validUntil: Date.now() - 1 } }, { ...h.control, review: { ...h.control.review, walletFingerprint: 'different-wallet' } }]) {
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
        assert.equal(statement.signedWire, asset === 'ltc' ? h.wire() : WOW_WIRE);
        assert.equal(statement.txid, asset === 'ltc' ? utxoTransactionId(h.wire()) : WOW_ID);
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
        // The protected UTXO owner cannot commit success after its wallet session ends.
        assert.equal(result.ok, asset === 'wow');
        assert.deepEqual(h.outcomes, [asset === 'ltc' ? 'unknown' : 'submitted']);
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

for(const asset of ['ltc','wow'] as const)for(const fault of ['denied','mismatched-ack'] as const)test(`${asset}: ${fault} fee-plan acknowledgment cannot reach signer or broadcaster`,async()=>{
 const h=await harness(asset);mock.method(h.sink,'authorizeFeePlan',async(context,plan)=>{if(fault==='denied')throw Error('synthetic fee mandate refusal');return {status:'authorized' as const,admissionId:'public-admission',operationId:context.review.operationId,planSha256:'0'.repeat(64)};});
 const result=await h.invoke();assert.equal(result.ok,false);assert.deepEqual(h.counts(),{signs:0,broadcasts:0});assert.equal(h.events.includes('prepare'),false);
});

test('actual dapp send revokes pending fee consent on navigation after exactly one document commit',async()=>{
 const h=await harness('ltc'),controller=new AbortController();let commits=0;feeUi.beforeContinue(()=>controller.abort());
 const result=await send(h.wallet,{fromAssetId:'ltc',amountAtomic:1000n,toAddress:h.destination,feeRateSatPerVb:1,sweep:false},new Set(),undefined,{signal:controller.signal,async commit(){if(commits++)throw Error('document already committed');}});
 assert.equal(result.ok,false);assert.equal(commits,1);assert.deepEqual(h.counts(),{signs:0,broadcasts:0});
});

for(const mode of ['matching','altered','warning','foreign-id','network-error'] as const)test(`BTC exact send with ${mode}`,async()=>{
 const altered = mode === 'altered';
 const h=await harness('ltc'),prior=chainProviders.utxo('btc'),provider=new SmirkUtxoProvider('btc',api);let posts=0,wire='', checkpointed = false;
 mock.method(provider,'listOutputs',async()=>({data:{asset:'btc',address:h.wallet.addresses.btc,utxos:[{txid:'12'.repeat(32),vout:0,value:1000000,height:1}]},status:200}));
 mock.method(provider,'broadcast',async()=>{
  assert.equal(checkpointed, true);
  posts++;
  if(mode==='network-error') throw Error('PRIVATE_RELAY_WARNING');
  const txid = mode==='warning' ? '<br/>A relay warning<br/>' : mode==='foreign-id' ? 'ab'.repeat(32) : utxoTransactionId(wire);
  return {data:{txid},status:200,...(mode==='warning'?{relayWarning:UTXO_RELAY_NOTICE}:{})};
 });chainProviders.setUtxo('btc',provider);
 mock.method(bitcoin,'buildPsbt',params=>{
  const signed=syntheticSignedUtxo(h.wallet,'btc',params,altered);
  wire=signed.wire;
  return signed.unsigned;
 });
 mock.method(bitcoin,'extractTx',()=>wire);
 try{const result=await send(h.wallet,{fromAssetId:'btc',amountAtomic:1000n,toAddress:h.wallet.addresses.btc,feeRateSatPerVb:1,sweep:false,beforeBroadcast:async (txid)=>{
  assert.equal(posts,0); assert.equal(txid,utxoTransactionId(wire)); checkpointed=true;
 }});assert.equal(result.ok,mode==='matching');assert.equal(h.counts().signs,1);assert.equal(posts,altered?0:1);assert.equal(checkpointed,!altered);
 if (!result.ok) {
  assert.ok(!result.error.includes('PRIVATE_RELAY_WARNING'));
  assert.equal(result.submissionUnknown, altered ? undefined : true);
  if (mode === 'warning') {
    assert.equal(result.relayWarning, UTXO_RELAY_NOTICE);
    assert.ok(!JSON.stringify(result).includes('A relay warning'));
  }
  else assert.equal(result.relayWarning, undefined);
 }
 await settleHistory();
 if(mode!=='matching')assert.equal(historyWrites.length,0);}finally{chainProviders.setUtxo('btc',prior);}
});
