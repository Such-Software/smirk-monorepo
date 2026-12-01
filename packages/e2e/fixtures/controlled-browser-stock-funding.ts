/** Fixed existing-wallet operator entry. No create, import, restore or key export. */
import { api, ChromeLocalStorage, btcLtcFreshAddrsEnabled, nostrIdentityFromPrivkey,
    buildNip98Event, nip98AuthHeader, readBackendConfig, BACKEND_CONFIG_KEY, type UnlockedWallet } from '@smirk/core';
import { walletWasmArtifactDigest } from '@smirk/wasm';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { storage, walletKeystore } from '../../extension/src/popup/singletons';
import { authorizeSwapSettlement, readOperationPolicy } from '../../extension/src/popup/operation-auth';
import { initializeControlledFundingWallet } from './controlled-browser-funding-wallet';
import { readControlledFundingLedgers, controlledFundingLedgerFailure } from './controlled-browser-funding-ledgers';
import { send } from '../../extension/src/popup/send-handler';
import { currentControlledBrowserFundingSelection, controlledBrowserFundingWowLedgerSelected } from '../../../scripts/lib/controlled-browser-funding-selection';
import { enterOrdinaryPrivacySpend } from '../../extension/src/popup/ordinary-wow-enrollment';
import { createInputAssessmentGuard, fundingTransport, FundingRefusal } from '../../../scripts/lib/controlled-funding-network';
import { browserFundingSink, FUNDING_BRIDGE_NAME, fundingBridgeCanonical } from '../../../scripts/lib/controlled-browser-funding-wire';
import { existingWalletSession } from '../../../scripts/lib/existing-wallet-auth';
import type { ControlledSendReview } from '../../core/src/payments/send-broadcast-checkpoint';
const BASE = 'https://api.smirk.cash/api/v1';
interface Operation { review: ControlledSendReview; asset: 'ltc'|'wow'; sourceAddress: string; destination: string; amountAtomic: string; maxSourceFeeAtomic: string; }
interface PublicReview {
    policy: { walletFingerprint: string; backendUrl: string; operations: Operation[] };
    inputAssessment: { sha256: string }; backendAdmission: { receiptSha256: string };
    reviewedAt: number; validUntil: number; maxRunMs: number; ltcFeeRateSatPerVb: number;
}
function reviewTiming(review: PublicReview) {
    const now = Date.now();
    need(Number.isSafeInteger(review.reviewedAt) && Number.isSafeInteger(review.validUntil)
        && review.reviewedAt <= now && now < review.validUntil && review.validUntil <= review.reviewedAt + 86400000
        && Number.isSafeInteger(review.maxRunMs) && review.maxRunMs >= 1000 && review.maxRunMs <= 300000
        && Array.isArray(review.policy?.operations) && review.policy.operations.length > 0 && review.policy.operations.length <= 2
        && review.policy.operations.every(operation => Number.isSafeInteger(operation.review?.validUntil)
            && now < operation.review.validUntil && operation.review.validUntil <= review.validUntil), 'browser_funding_review_lifetime');
}
let phase: 'not-started'|'unlocking'|'authenticating'|'ready'|'sending'|'reported'|'failed'|'closed' = 'not-started';
let panel: HTMLElement | undefined, pending: Promise<unknown> | undefined, closing: Promise<void> | undefined;
let wallet: UnlockedWallet | undefined, controller: AbortController | undefined, transport: ReturnType<typeof fundingTransport> | undefined;
let capturedFetch: typeof fetch | undefined, selected: ReturnType<typeof currentControlledBrowserFundingSelection> | undefined;
let sessionSignal: AbortSignal | undefined, generation: number | undefined, end = 0, index = 0, expiry: ReturnType<typeof setTimeout> | undefined;
let policy: PublicReview | undefined, firstCause = 'none', unlockAttempted = false, backendEpoch: number | undefined;
let unsubscribeBackend: (() => void) | undefined;
let ledgerReadback: Awaited<ReturnType<typeof readControlledFundingLedgers>>|undefined;
let enrollmentReadback: Readonly<{schema:1;kind:'controlled-wow-enrollment';attempted:boolean;state:'unknown'|'ledger-observed';financialAuthority:false}>|undefined;
const exclusions = { ltc: new Set<string>(), wow: new Set<string>() };
const reports: Readonly<{ operationId: string; asset: 'ltc'|'wow'; status: 'submitted_unconfirmed'; txid: string }>[] = [];
const digest = (text: string) => bytesToHex(sha256(new TextEncoder().encode(text)));
function need(value: unknown, code: string): asserts value { if (!value) throw new FundingRefusal(code); }
function remember(error: unknown) {
    // Only branded fixed causes escape; request bodies, tokens and provider text do not.
    if (firstCause === 'none') firstCause = error instanceof FundingRefusal && /^[a-z][a-z0-9_]{0,95}$/.test(error.code) ? error.code : controlledFundingLedgerFailure(error)??'browser_funding_refused_or_unknown';
    phase = 'failed'; controller?.abort(); transport?.close(); render();
}
function openPreparation() { need(!closing && phase !== 'failed', 'browser_funding_revoked'); }
function surface(admission: ReturnType<typeof currentControlledBrowserFundingSelection>) {
    need(Object.getPrototypeOf(storage) === ChromeLocalStorage.prototype && location.protocol === 'chrome-extension:'
        && location.hostname === admission.extensionId && chrome.runtime.id === admission.extensionId && location.pathname === '/controlled-stock-funding.html'
        && !location.search && !location.hash && chrome.runtime.getManifest().manifest_version === 3, 'browser_funding_original_surface');
}
function current() {
    need(!closing && !controller?.signal.aborted && phase !== 'failed' && selected === currentControlledBrowserFundingSelection(), 'browser_funding_revoked');
    surface(selected);
    const owned = wallet; need(owned && policy, 'browser_funding_wallet_missing'); walletKeystore.assertUnlockedWallet(owned);
    need(owned === walletKeystore.getUnlocked() && owned.fingerprint === policy.policy.walletFingerprint
        && walletKeystore.captureSessionSignal(owned) === sessionSignal && !sessionSignal?.aborted
        && walletKeystore.captureSessionGeneration() === generation, 'browser_funding_wallet_changed');
    need(api.getBaseUrl() === BASE && api.getWalletApiStyle() === 'namespaced' && api.getBackendGeneration() === backendEpoch && globalThis.fetch === transport?.fetch
        && Date.now() < policy.validUntil && performance.now() < end, 'browser_funding_backend_or_lifetime');
    need(policy.policy.operations.every(operation => owned.addresses[operation.asset] === operation.sourceAddress), 'browser_funding_source_address');
    const artifact = walletWasmArtifactDigest();
    need(artifact.state === 'ready' && artifact.digest32 === selected.walletWasmSha256, 'browser_funding_wallet_artifact');
    return owned;
}
function render() {
    if (!panel) return; panel.replaceChildren();
    const status = document.createElement('output'); status.dataset.testid = 'controlled-stock-funding-status'; status.textContent = phase; panel.append(status);
    if (phase !== 'ready' || pending || !policy) return;
    const operation = policy.policy.operations[index]; need(operation, 'browser_funding_operation_missing');
    const button = document.createElement('button'); button.type = 'button'; button.dataset.testid = 'controlled-stock-funding-send';
    button.textContent = 'Send reviewed ' + operation.asset.toUpperCase() + ' stock deposit';
    button.addEventListener('click', event => {
        if (!event.isTrusted || !button.isConnected || !document.hasFocus() || document.visibilityState !== 'visible') { remember(new FundingRefusal('browser_funding_gesture')); return; }
        if (pending || phase !== 'ready') { remember(new FundingRefusal('browser_funding_busy')); return; }
        // Own the promise before any producer or synchronous callback can reenter.
        let yes: (value: unknown) => void, no: (error: unknown) => void;
        pending = new Promise((resolve, reject) => { yes = resolve; no = reject; });
        void pending.catch(remember).finally(() => { pending = undefined; render(); });
        phase = 'sending'; render();
        void perform(operation).then(yes!, no!);
    }); panel.append(button);
}
async function perform(operation: Operation) {
    const owned = current(), review = policy!;
    need(review.policy.operations[index] === operation && transport, 'browser_funding_operation_changed');
    const passwordPolicy = await readOperationPolicy(); current();
    need(passwordPolicy.requirePasswordForSends || passwordPolicy.requirePasswordForSigning, 'browser_funding_operation_password_required');
    const binding = (globalThis as unknown as Record<string, (raw: string) => Promise<unknown>>)[FUNDING_BRIDGE_NAME];
    need(typeof binding === 'function', 'browser_funding_original_sink_required');
    const result = await send(owned, { fromAssetId: operation.asset, amountAtomic: BigInt(operation.amountAtomic), toAddress: operation.destination,
        feeRateSatPerVb: review.ltcFeeRateSatPerVb, sweep: false }, exclusions[operation.asset],
        { mode: 'durable-required', review: operation.review, sink: transport.wrapSink(browserFundingSink(binding)) });
    current(); need(result.ok, 'browser_funding_send_refused_or_unknown');
    for (const input of result.inputs ?? []) exclusions[operation.asset].add(input);
    reports.push(Object.freeze({ operationId: operation.review.operationId, asset: operation.asset, status: 'submitted_unconfirmed', txid: result.txid }));
    index++; phase = index === review.policy.operations.length ? 'reported' : 'ready';
}
/** Existing encrypted profile only. The password arrives through the existing private owner. */
export function unlockControlledStockFunding(publicReview: string, password: string): Promise<Readonly<Record<string, unknown>>> {
    const admission = currentControlledBrowserFundingSelection(); surface(admission);
    need(!unlockAttempted && phase === 'not-started' && !pending && !closing, 'browser_funding_unlock_already_attempted');
    unlockAttempted = true; phase = 'unlocking';
    const task = Promise.resolve().then(async () => {
        need(typeof publicReview === 'string' && publicReview.length <= 65536 && typeof password === 'string'
            && password.length > 0 && password.length <= 1024, 'browser_funding_private_input_bound');
        const review = JSON.parse(publicReview) as PublicReview;
        need(fundingBridgeCanonical(review) === publicReview, 'browser_funding_canonical_review_required');
        reviewTiming(review);
        need(digest('smirk-basicswap-funding-outbox-v1\0policy\0' + fundingBridgeCanonical(review.policy)) === admission.policySha256,
            'browser_funding_selected_review_required');
        const state = await walletKeystore.getState(); need(!closing, 'browser_funding_revoked');
        need(state.kind === 'locked' && state.keystore.fingerprint === review.policy.walletFingerprint, 'browser_funding_original_locked_wallet_required');
        await initializeControlledFundingWallet(); need(!closing, 'browser_funding_revoked');
        const artifact = walletWasmArtifactDigest();
        need(artifact.state === 'ready' && artifact.digest32 === admission.walletWasmSha256, 'browser_funding_wallet_artifact');
        let owned: UnlockedWallet;
        try { owned = await walletKeystore.unlock(password); } finally { password = ''; }
        need(!closing, 'browser_funding_revoked'); walletKeystore.assertUnlockedWallet(owned);
        need(owned.fingerprint === review.policy.walletFingerprint && review.policy.operations.every(operation => owned.addresses[operation.asset] === operation.sourceAddress), 'browser_funding_loaded_wallet_binding');
        phase = 'not-started';
        return Object.freeze({ walletFingerprint: owned.fingerprint, sourceAddresses: Object.freeze({ ltc: owned.addresses.ltc, wow: owned.addresses.wow }),
            walletWasmSha256: artifact.digest32, initializedWallet: false, financialAuthority: false });
    });
    pending = task;
    return task.catch(error => { remember(error); throw error; }).finally(() => { password = ''; pending = undefined; render(); });
}
/** The fixed Node owner validates complete public manifest/backend/target/profile evidence first.
 * This entry independently binds its exact source-selected policy and assessment bytes. */
export function prepareControlledStockFunding(publicReview: string, assessment: string): Promise<void> {
    const admission = currentControlledBrowserFundingSelection(); // CLOSED before wallet, storage or network access.
    need(phase === 'not-started' && !pending && !closing, 'browser_funding_already_started');
    phase = 'authenticating';
    const task = Promise.resolve().then(() => prepare(admission, publicReview, assessment));
    pending = task;
    return task.catch(error => { remember(error); throw error; }).finally(() => { pending = undefined; render(); });
}
async function prepare(admission: ReturnType<typeof currentControlledBrowserFundingSelection>, publicReview: string, assessment: string) {
    need(!closing, 'browser_funding_revoked');
    need(typeof publicReview === 'string' && publicReview.length <= 65536 && typeof assessment === 'string' && assessment.length <= 2 * 1024 * 1024, 'browser_funding_review_bound');
    const review = JSON.parse(publicReview) as PublicReview;
    need(fundingBridgeCanonical(review) === publicReview && Array.isArray(review.policy.operations) && review.policy.operations.length > 0
        && review.policy.operations.length <= 2 && review.policy.backendUrl === BASE
        && digest('smirk-basicswap-funding-outbox-v1\0policy\0' + fundingBridgeCanonical(review.policy)) === admission.policySha256
        && review.inputAssessment.sha256 === admission.inputAssessmentSha256 && digest(assessment) === admission.inputAssessmentSha256
        && review.backendAdmission.receiptSha256 === admission.backendReceiptSha256, 'browser_funding_selected_review_required');
    reviewTiming(review);
    surface(admission);
    need(!btcLtcFreshAddrsEnabled(), 'browser_funding_fresh_address_mode');
    const passwordPolicy = await readOperationPolicy();
    openPreparation();
    unsubscribeBackend ??= storage.subscribe(key => { if (key === BACKEND_CONFIG_KEY) remember(new FundingRefusal('browser_funding_backend_changed')); });
    const backend = await readBackendConfig(storage);
    openPreparation();
    need(backend?.url === BASE && backend.apiStyle === 'namespaced', 'browser_funding_saved_backend_required');
    api.setBaseUrl(backend.url); api.setWalletApiStyle(backend.apiStyle); backendEpoch = api.getBackendGeneration();
    need(passwordPolicy.requirePasswordForSends || passwordPolicy.requirePasswordForSigning, 'browser_funding_operation_password_required');
    need(!closing, 'browser_funding_revoked');
    const owned = walletKeystore.getUnlocked(); walletKeystore.assertUnlockedWallet(owned); need(owned, 'browser_funding_wallet_missing');
    selected = admission; wallet = owned; policy = review;
    generation = walletKeystore.captureSessionGeneration(); sessionSignal = walletKeystore.captureSessionSignal(owned);
    end = performance.now() + Math.min(review.maxRunMs, review.validUntil - Date.now()); controller = new AbortController();
    expiry = setTimeout(() => remember(new FundingRefusal('browser_funding_expired')), Math.max(1, end - performance.now()));
    capturedFetch = globalThis.fetch;
    const inputs = createInputAssessmentGuard(JSON.parse(assessment), review);
    transport = fundingTransport(capturedFetch, review.policy.operations, end, controller.signal, inputs);
    globalThis.fetch = transport.fetch;
    try {
        current();
        phase = 'authenticating'; api.setAccessToken(null);
        const identity = nostrIdentityFromPrivkey(owned.keys.nostr.privateKey);
        const auth = await existingWalletSession({ fingerprint: owned.fingerprint, publicNostr: identity.pubkeyHex,
            publicKeys: ['btc','ltc','xmr','wow','grin'].map(asset => ({ asset, public_key: bytesToHex(asset === 'xmr' || asset === 'wow' ? owned.keys[asset].publicSpendKey : owned.keys[asset as 'btc'|'ltc'|'grin'].publicKey) })),
            loginHeader: () => { current(); return nip98AuthHeader(buildNip98Event({ url: BASE + '/auth/nostr', method: 'POST' }, identity)); } },
            async (path, body, authorization) => {
                current(); const response = await transport!.fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
                current(); need(response.ok, 'browser_funding_existing_auth_http'); return await response.json();
            });
        current(); api.setAccessToken(auth.accessToken);
        ledgerReadback=await readControlledFundingLedgers(walletKeystore,owned,current);current();
        if(review.policy.operations.some(operation=>operation.asset==='wow')) {
            if (controlledBrowserFundingWowLedgerSelected(admission.policySha256)) {
                const installationAttempted=ledgerReadback.wow.mode==='missing';
                enrollmentReadback=Object.freeze({schema:1,kind:'controlled-wow-enrollment',attempted:installationAttempted,state:'unknown',financialAuthority:false});
                // This separately selected qualification lane still records explicit enrollment consent.
                if (installationAttempted) {
                    await authorizeSwapSettlement(owned, 'Confirm your password to send WOW and save payment recovery details on this device.', controller!.signal);
                    current();
                }
                const wow = await enterOrdinaryPrivacySpend(owned, 'wow', controller!.signal);
                try { current(); wow.assertCurrent(); need(wow.mode === 'ledger', 'browser_funding_wow_ledger_required'); }
                finally { await wow.close(); }
                current(); ledgerReadback=await readControlledFundingLedgers(walletKeystore,owned,current);current();
                need(ledgerReadback.wow.mode==='ledger','browser_funding_wow_ledger_required');
                enrollmentReadback=Object.freeze({schema:1,kind:'controlled-wow-enrollment',attempted:installationAttempted,state:'ledger-observed',financialAuthority:false});
            } else need(ledgerReadback.wow.mode==='legacy','browser_funding_enrolled_or_missing_wow_producer_closed');
        }
        panel = document.createElement('section'); panel.dataset.testid = 'controlled-stock-funding'; document.body.append(panel);
        phase = 'ready'; render();
        sessionSignal.addEventListener('abort', () => remember(new FundingRefusal('browser_funding_wallet_revoked')), { once: true });
    } catch (error) { remember(error); throw error; }
}
/** Point-in-time facts only, retained after refusal or closure for the owning public artifact. */
export function controlledStockFundingLedgerReadback(){return ledgerReadback??null;}
export function controlledStockFundingEnrollmentReadback(){return enrollmentReadback??null;}
export function controlledStockFundingView() {
    return Object.freeze({ schema: 1, phase, busy: !!pending, cause: firstCause, reports: Object.freeze([...reports]), settlementVerified: false });
}
export function closeControlledStockFunding(): Promise<void> {
    if (closing) return closing;
    // Mark closure before invoking callbacks or waiting on an owned operation.
    let finish: () => void, refuse: (error: unknown) => void;
    closing = new Promise<void>((resolve, reject) => { finish = resolve; refuse = reject; });
    controller?.abort(); transport?.close(); clearTimeout(expiry); unsubscribeBackend?.(); panel?.remove();
    void (async () => {
        if (pending) await Promise.allSettled([pending]);
        api.setAccessToken(null); await walletKeystore.lock(); wallet = undefined;
        if (transport && globalThis.fetch !== transport.fetch) throw new FundingRefusal('browser_funding_fetch_changed');
        if (capturedFetch) globalThis.fetch = capturedFetch;
        phase = 'closed';
    })().then(finish!, refuse!); return closing;
}
