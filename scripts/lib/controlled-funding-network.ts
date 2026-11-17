/** Shared existing operator input and exact-wire gates. No custody or activation. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import type { DurableSendSink, PreparedSend } from '../../packages/core/src/payments/send-broadcast-checkpoint';
const BASE = 'https://api.smirk.cash/api/v1';
const HEX = /^[0-9a-f]{64}$/;
export class FundingRefusal extends Error {
    constructor(readonly code: string) { super(code); }
}
function need(value: unknown, code: string): asserts value { if (!value) throw new FundingRefusal(code); }
function integer(value: unknown, min: number, max: number): asserts value is number {
    need(typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max, 'invalid_public_integer');
}
function exact(value: any, keys: readonly string[]) {
    need(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join('|') === [...keys].sort().join('|'), 'unexpected_manifest_fields');
}
const hash = (bytes: string | Uint8Array) => bytesToHex(sha256(typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes));
function canonical(value: any): string {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
    return JSON.stringify(value);
}
export interface InputContinuityGuard {
    assertCurrent(): void;
    filter(path: string, response: unknown): unknown;
}
export interface FundingNetworkPolicy {
    walletFingerprint: string;
    operations: ReadonlyArray<{ asset: 'ltc' | 'wow'; sourceAddress: string; amountAtomic: string }>;
}
export interface AssessmentScope {
    policy: FundingNetworkPolicy; reviewedAt: number; validUntil: number;
    backendAdmission: { receiptSha256: string };
}
function record(value: any): Record<string, any> { need(value !== null && typeof value === 'object' && !Array.isArray(value), 'assessment_record_required'); return value; }
function rowList(value: any): any[] { need(Array.isArray(value) && value.length <= 4096, 'assessment_inventory_bound'); return value; }
function atomic(value: any): bigint { need(typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) <= (1n << 64n) - 1n, 'assessment_atomic_amount_invalid'); return BigInt(value); }
function identifierRow(row: any, wow: boolean): string {
    record(row);
    const txid = wow ? row.tx_hash : row.txid, index = wow ? row.index : row.vout;
    need(typeof txid === 'string' && HEX.test(txid), 'assessment_input_identifier_invalid');
    integer(index, 0, 0xffffffff);
    return txid + ':' + index;
}
export function createInputAssessmentGuard(value: unknown, scope: AssessmentScope, unchanged = () => {}): InputContinuityGuard {
    const a = record(value), now = Date.now();
    need(a.schema === 1 && a.kind === 'smirk-existing-account-funding-assessment' && a.network === 'mainnet' && a.fundingAuthority === false, 'input_assessment_scope_invalid');
    need(a.wallet === 'alice' || a.wallet === 'bob' || a.wallet === 'carol', 'input_assessment_wallet_unknown');
    need(a.walletFingerprint === scope.policy.walletFingerprint && a.backendReceiptSha256 === scope.backendAdmission.receiptSha256, 'input_assessment_binding_mismatch');
    need(HEX.test(a.reviewSha256) && HEX.test(a.sourceSha256), 'input_assessment_provenance_missing');
    integer(a.checkedAt, 1, Math.min(now, scope.reviewedAt));
    const checkedAt: number = a.checkedAt;
    const expires = Math.min(scope.validUntil, checkedAt + 86400000);
    need(now < expires, 'input_assessment_expired');
    const monotonicEnd = performance.now() + expires - now;
    const maps = new Map<string, { sourceAddress: string; rows: Map<string, { digest: string; candidate: boolean }>; candidateFields: Map<string, string>; fees?: { perByte: bigint; mask: bigint; fork: number } }>();
    for (const asset of ['ltc', 'wow'] as const) {
        const operations = scope.policy.operations.filter(o => o.asset === asset);
        if (!operations.length) continue;
        const item = record(a[asset]), wow = asset === 'wow';
        need(item.asset === (wow ? 'WOW' : 'LTC') && item.fundingAuthority === false && item.sourceAddress === operations[0]!.sourceAddress && operations.every(o => o.sourceAddress === item.sourceAddress), 'input_assessment_source_mismatch');
        const target = operations.reduce((sum, o) => sum + atomic(o.amountAtomic), 0n);
        need(atomic(record(item.planning).targetAtomic) === target && record(item.planning).feeEstimateOnly === true, 'input_assessment_target_mismatch');
        const tip = wow ? item.blockchainHeight : item.tipHeight;
        integer(tip, 1, Number.MAX_SAFE_INTEGER);
        const candidates = new Map<string, string>(), candidateFields = new Map<string, string>();let candidateTotal=0n;
        for (const raw of rowList(item.candidateInputs)) {
            const r = record(raw), id = identifierRow(wow ? { tx_hash: r.txid, index: r.index } : r, wow);
            need(!candidates.has(id) && typeof r.observedInputSha256 === 'string' && HEX.test(r.observedInputSha256), 'input_assessment_duplicate_or_unknown_candidate');
            integer(r.height, 1, tip);
            const value=atomic(wow ? r.amountAtomic : r.valueAtomic);need(value>0n, 'input_assessment_zero_input');candidateTotal+=value;
            if (wow) {
                integer(r.globalIndex, 0, Number.MAX_SAFE_INTEGER);
                const sub = record(r.subaddress); integer(sub.major, 0, 0xffffffff); integer(sub.minor, 0, 0xffffffff);
                integer(r.unlockTime, 0, Math.min(tip, 499999999));
                need(r.height + 4 <= tip && r.maturity === 'explicit-block-unlock-and-age4', 'input_assessment_wow_maturity_unknown');
            } else {
                integer(r.confirmations, 101, Number.MAX_SAFE_INTEGER);
                need(r.confirmations === tip - r.height + 1 && r.maturity === 'conservative-depth-101', 'input_assessment_ltc_maturity_unknown');
            }
            candidates.set(id, r.observedInputSha256);
            candidateFields.set(id, canonical(wow ? { height: r.height, amount: r.amountAtomic, globalIndex: r.globalIndex, subaddress: { major: r.subaddress.major, minor: r.subaddress.minor } } : { height: r.height, valueAtomic: r.valueAtomic }));
        }
        need(candidates.size > 0, 'input_assessment_candidates_missing');need(candidateTotal>=target&&candidateTotal<=(1n<<64n)-1n,'input_assessment_candidate_value_insufficient');
        const rows = new Map<string, { digest: string; candidate: boolean }>();
        if (wow) {
            for (const raw of rowList(item.observedInventory)) {
                const r = record(raw), id = identifierRow({ tx_hash: r.txid, index: r.index }, true);
                need(!rows.has(id) && typeof r.observedInputSha256 === 'string' && HEX.test(r.observedInputSha256) && (r.candidacy === 'candidate' || r.candidacy === 'computed-spent'), 'input_assessment_inventory_invalid');
                const candidate = r.candidacy === 'candidate';
                need(candidate ? candidates.get(id) === r.observedInputSha256 : !candidates.has(id), 'input_assessment_candidacy_mismatch');
                rows.set(id, { digest: r.observedInputSha256, candidate });
            }
            need([...candidates.keys()].every(id => rows.get(id)?.candidate), 'input_assessment_inventory_incomplete');
            const f = record(item.feeParameters), perByte = atomic(f.perByteAtomic), mask = atomic(f.maskAtomic);
            need(perByte > 0n && mask > 0n, 'input_assessment_wow_fee_unknown');
            integer(f.forkVersion, 0, 255);
            maps.set(asset, { sourceAddress: item.sourceAddress, rows, candidateFields, fees: { perByte, mask, fork: f.forkVersion } });
        } else {
            if(item.observedInventory!==undefined){
                for(const raw of rowList(item.observedInventory)){
                    const r=record(raw),id=identifierRow(r,false);need(!rows.has(id)&&typeof r.observedInputSha256==='string'&&HEX.test(r.observedInputSha256),'input_assessment_inventory_invalid');
                    integer(r.height,0,tip);integer(r.confirmations,0,Number.MAX_SAFE_INTEGER);need(atomic(r.valueAtomic)>0n&&r.coinbaseClassification==='unknown','input_assessment_ltc_inventory_metadata');
                    const confirmations=r.height===0?0:tip-r.height+1,candidate=confirmations>=101,reason=r.height===0?'unconfirmed':candidate?'conservative-depth-101':'below-conservative-depth-101';
                    need(r.confirmations===confirmations&&r.candidacy===(candidate?'candidate':'noncandidate')&&r.reason===reason,'input_assessment_ltc_inventory_classification');
                    const fields=canonical({height:r.height,valueAtomic:r.valueAtomic});
                    need(candidate?candidates.get(id)===r.observedInputSha256&&candidateFields.get(id)===fields:!candidates.has(id),'input_assessment_candidacy_mismatch');
                    candidateFields.set(id,fields);rows.set(id,{digest:r.observedInputSha256,candidate});
                }
                need([...candidates.keys()].every(id=>rows.get(id)?.candidate),'input_assessment_inventory_incomplete');
            }else{
                // Retained candidate-only assessments still require that exact complete candidate listing.
                for (const [id, digest] of candidates) rows.set(id, { digest, candidate: true });
            }
            maps.set(asset, { sourceAddress: item.sourceAddress, rows, candidateFields });
        }
    }
    const assertCurrent = () => { need(performance.now() < monotonicEnd, 'input_assessment_expired'); unchanged(); };
    return {
        assertCurrent,
        filter(route, response) {
            assertCurrent();
            const wow = route === '/wallet/lws/unspent_outs';
            need(wow || route === '/wallet/utxo/utxos', 'input_assessment_route_invalid');
            const expected = maps.get(wow ? 'wow' : 'ltc'), reply = record(response);
            need(expected && reply.asset === (wow ? 'wow' : 'ltc') && (wow || reply.address === expected.sourceAddress), 'input_listing_scope_mismatch');
            if (wow) {
                integer(reply.per_byte_fee, 1, Number.MAX_SAFE_INTEGER); integer(reply.fee_mask, 1, Number.MAX_SAFE_INTEGER); integer(reply.fork_version, 0, 255);
                need(BigInt(reply.per_byte_fee) === expected.fees!.perByte && BigInt(reply.fee_mask) === expected.fees!.mask && reply.fork_version === expected.fees!.fork, 'input_listing_fee_parameters_changed');
            }
            const seen = new Set<string>(), kept: unknown[] = [];
            for (const row of rowList(wow ? reply.outputs : reply.utxos)) {
                if(!wow)need(Object.keys(record(row)).sort().join('|')==='height|txid|value|vout','input_listing_ltc_fields_unknown');
                const id = identifierRow(row, wow), prior = expected.rows.get(id);
                need(!seen.has(id) && prior && hash(canonical(row)) === prior.digest, 'input_listing_new_changed_or_duplicate');
                seen.add(id);
                if(!wow){integer(row.value,1,Number.MAX_SAFE_INTEGER);need(canonical({height:row.height,valueAtomic:String(row.value)})===expected.candidateFields.get(id),'input_listing_candidate_metadata_changed');}
                if (prior.candidate) {
                    const fields = wow ? { height: row.height, amount: row.amount, globalIndex: row.global_index, subaddress: { major: row.subaddr_index?.major, minor: row.subaddr_index?.minor } } : { height: row.height, valueAtomic: String(row.value) };
                    need(canonical(fields) === expected.candidateFields.get(id), 'input_listing_candidate_metadata_changed');
                    kept.push(row);
                }
            }
            need(seen.size === expected.rows.size && [...expected.rows.keys()].every(id => seen.has(id)), 'input_listing_inventory_missing');
            assertCurrent();
            return { ...reply, [wow ? 'outputs' : 'utxos']: kept };
        },
    };
}
const READ_ROUTES = ['/auth/check-restore', '/auth/nostr', '/wallet/utxo/utxos', '/wallet/lws/unspent_outs', '/wallet/lws/random_outs'] as const;
/** Captures original fetch, fixed origin and one exact durable wire permit.
 * Never logs a request, auth header, response body or signed wire.
 */
export function fundingTransport(fetcher: typeof fetch, operations: FundingNetworkPolicy['operations'], deadline: number, signal: AbortSignal, assessment: InputContinuityGuard, networkCause: (error: unknown) => string = () => 'request_unavailable') {
    let permit: {
        asset: string;
        digest: string;
        validUntil: number;
        monotonicEnd: number;
    } | undefined;
    let prepared = false, closed = false, count = 0;
    const controllers = new Set<AbortController>();
    const assertCurrent = () => { need(!closed && !signal.aborted && performance.now() < deadline, 'funding_transport_deadline'); need(assessment, 'input_assessment_required'); assessment.assertCurrent(); };
    const wrapped: typeof fetch = async (input, init) => {
        assertCurrent();
        need(!init?.signal?.aborted, 'request_timeout_or_cancelled');
        need(typeof input === 'string' && input.startsWith(BASE + '/') && init?.method === 'POST' && typeof init.body !== 'object', 'request_scope_refused');
        const path = input.slice(BASE.length), broadcast = path === '/wallet/utxo/broadcast' || path === '/wallet/lws/submit_tx';
        need((READ_ROUTES as readonly string[]).includes(path) || broadcast, 'endpoint_not_allowed');
        let body: any;
        try {
            body = init.body === undefined ? undefined : JSON.parse(String(init.body));
        }
        catch {
            throw new FundingRefusal('request_json_invalid');
        }
        if (path.startsWith('/wallet/')) {
            need(body && typeof body === 'object' && operations.some((o) => o.asset === body.asset), 'request_asset_mismatch');
            if (path.startsWith('/wallet/utxo/'))
                need(body.asset === 'ltc', 'request_asset_mismatch');
            if (path.startsWith('/wallet/lws/'))
                need(body.asset === 'wow', 'request_asset_mismatch');
            if (path.endsWith('/utxos') || path.endsWith('/unspent_outs'))
                need(operations.some((o) => o.asset === body.asset && o.sourceAddress === body.address), 'request_source_mismatch');
        }
        if (broadcast) {
            exact(body, ['asset', 'tx_hex']);
            need(typeof body.tx_hex === 'string' && /^(?:[0-9a-f]{2})+$/.test(body.tx_hex), 'invalid_broadcast_wire');
            need(permit && permit.asset === body.asset && permit.digest === hash(Uint8Array.from(body.tx_hex.match(/../g)!, (pair: string) => parseInt(pair, 16))) && Date.now() < permit.validUntil && performance.now() < permit.monotonicEnd, 'fresh_wire_permit_required');
            permit = undefined;
            prepared = false;
        }
        need(++count <= 4 + operations.length * 4, 'request_bound_exceeded');
        const controller = new AbortController();
        controllers.add(controller);
        const abort = () => controller.abort();
        const requestSignal = init.signal;
        signal.addEventListener('abort', abort, { once: true });
        requestSignal?.addEventListener('abort', abort, { once: true });
        if (signal.aborted || requestSignal?.aborted) abort();
        const timer = setTimeout(abort, Math.max(1, Math.min(path.endsWith('/random_outs') ? 90000 : 30000, deadline - performance.now())));
        try {
            need(!controller.signal.aborted, 'request_timeout_or_cancelled');
            const response = await fetcher(input, { ...init, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal });
            need(!controller.signal.aborted, 'request_timeout_or_cancelled');
            need(!response.redirected && response.url === input, 'response_origin_changed');
            const reader = response.body?.getReader();
            need(reader, 'empty_response');
            const chunks: Uint8Array[] = [];
            let total = 0;
            try {
                while (true) {
                    const r = await reader.read();
                    need(!controller.signal.aborted, 'request_timeout_or_cancelled');
                    if (r.done)
                        break;
                    chunks.push(r.value);
                    total += r.value.length;
                    need(total <= 4 * 1024 * 1024, 'response_too_large');
                }
                const bytes = new Uint8Array(total);
                let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
                let content: BodyInit = bytes;
                if (path === '/wallet/utxo/utxos' || path === '/wallet/lws/unspent_outs') {
                    need(response.status === 200, 'input_listing_http_' + response.status);
                    let listing: unknown;
                    try { listing = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
                    catch { throw new FundingRefusal('input_listing_json_invalid'); }
                    content = JSON.stringify(assessment.filter(path, listing));
                    bytes.fill(0);
                }
                const headers = new Headers(response.headers);
                headers.delete('content-length'); headers.delete('content-encoding');
                const result = new Response(content, { status: response.status, headers });
                Object.defineProperty(result, 'url', { value: input });
                return result;
            }
            finally {
                for (const chunk of chunks)
                    chunk.fill(0);
                await reader.cancel().catch(() => { });
            }
        }
        catch (error) {
            if (error instanceof FundingRefusal)
                throw error;
            const cause = networkCause(error);
            throw new FundingRefusal(controller.signal.aborted ? 'request_timeout_or_cancelled' : cause === 'observation_refused' ? 'request_unavailable' : cause);
        }
        finally {
            clearTimeout(timer);
            controllers.delete(controller);
            signal.removeEventListener('abort', abort);
            requestSignal?.removeEventListener('abort', abort);
        }
    };
    return { fetch: wrapped, requests: () => count, close() { closed = true; permit = undefined; for (const c of controllers)
            c.abort(); }, wrapSink(sink: DurableSendSink): DurableSendSink {
            return { admit: (context) => sink.admit(context), authorizeFeePlan: (context,plan) => {assertCurrent();return sink.authorizeFeePlan(context,plan);}, recordOutcome: (statement, outcome) => sink.recordOutcome(statement, outcome), async prepare(statement: PreparedSend) {
                    assertCurrent();
                    need(!permit && !prepared, 'wire_permit_already_issued');
                    const ack = await sink.prepare(statement);
                    if (ack?.status === 'fresh' && ack.admissionId === statement.admissionId && ack.txid === statement.txid && ack.wireSha256 === statement.wireSha256) {
                        assertCurrent();
                        need(Date.now() < statement.review.validUntil, 'wire_permit_expired');
                        permit = { asset: statement.asset, digest: statement.wireSha256, validUntil: statement.review.validUntil, monotonicEnd: performance.now() + statement.review.validUntil - Date.now() };
                        prepared = true;
                    }
                    return ack;
                } };
        } };
}
