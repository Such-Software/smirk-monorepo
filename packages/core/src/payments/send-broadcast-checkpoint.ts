/** Optional controlled-send boundary. No sink is installed by default.
 * A durable prepare is conservative evidence that submission may occur, never
 * permission to replay. Only a fresh acknowledgement permits this one call.
 * The sink owns exact mandate/amount/destination/fee policy and durable storage.
 */
import { sha256 } from '@noble/hashes/sha256';
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
export interface ControlledSendReview {
    readonly caseId: string;
    readonly reviewId: string;
    readonly operationId: string;
    readonly walletFingerprint: string;
    /** Shared API binding, not independent provenance of an arbitrary provider. */
    readonly backendUrl: string;
    readonly validUntil: number;
}
export interface SendAdmissionContext {
    readonly review: Readonly<ControlledSendReview>;
    readonly asset: 'btc' | 'ltc' | 'xmr' | 'wow';
    readonly network: 'mainnet';
    readonly walletFingerprint: string;
    readonly sourceAddress: string;
    readonly backendUrl: string;
    readonly destination: string;
    readonly requestedAmountAtomic: string;
    readonly sweep: boolean;
    readonly contextSha256: string;
}
export interface PreparedSend {
    readonly schema: 'smirk-controlled-send-v1';
    readonly submissionMayOccur: true;
    readonly admissionId: string;
    readonly admissionContextSha256: string;
    readonly review: Readonly<ControlledSendReview>;
    readonly asset: 'btc' | 'ltc' | 'xmr' | 'wow';
    readonly network: 'mainnet';
    readonly walletFingerprint: string;
    readonly sourceAddress: string;
    readonly destination: string;
    readonly amountAtomic: string;
    readonly feeAtomic: string;
    readonly inputIds: readonly string[];
    readonly signedWire: string;
    readonly txid: string;
    readonly wireSha256: string;
}
export interface ControlledFeePlan {
    readonly asset: 'btc' | 'ltc' | 'xmr' | 'wow'; readonly sourceAddress: string; readonly destination: string;
    readonly amountAtomic: string; readonly maxFeeAtomic: string; readonly inputIds: readonly string[]; readonly sweep: boolean;
}
export function controlledFeePlanDigest(plan: ControlledFeePlan): string {
    return hex.encode(sha256(new TextEncoder().encode(JSON.stringify({asset:plan.asset,sourceAddress:plan.sourceAddress,destination:plan.destination,
        amountAtomic:plan.amountAtomic,maxFeeAtomic:plan.maxFeeAtomic,inputIds:[...plan.inputIds],sweep:plan.sweep}))));
}
export interface DurableSendSink {
    /** Existing mandate owner validates this exact public plan before a signature. */
    authorizeFeePlan(context: SendAdmissionContext, plan: ControlledFeePlan): Promise<{
        status: 'authorized'; admissionId: string; operationId: string; planSha256: string;
    }>;
    /** Atomic operation reservation. Prior/uncertain operations must never be fresh.
     * The outbox owns cross-invocation operation IDs, budget and input inventory.
     */
    admit(context: SendAdmissionContext): Promise<{
        status: 'fresh';
        admissionId: string;
        operationId: string;
        contextSha256: string;
    }>;
    /** Must atomically refuse every prior intent, including identical wire. */
    prepare(statement: PreparedSend): Promise<{
        status: 'fresh';
        admissionId: string;
        txid: string;
        wireSha256: string;
    }>;
    recordOutcome(statement: PreparedSend, outcome: 'submitted' | 'unknown'): Promise<{
        status: 'durable';
        admissionId: string;
        txid: string;
        wireSha256: string;
    }>;
}
export interface ControlledSend {
    readonly mode: 'durable-required';
    readonly review: ControlledSendReview;
    readonly sink?: DurableSendSink;
}
export class CheckpointRefusal extends Error {
}
const refuse = (cause: string): never => { throw new CheckpointRefusal(cause); };
const text = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 4096;
export function checkpointError(error: unknown): string {
    if (error instanceof CheckpointRefusal) {
        const causes = ['durable_sink_required', 'invalid_controlled_review', 'controlled_binding_mismatch', 'invalid_admission_context', 'controlled_review_expired', 'invalid_fee_plan', 'fee_plan_not_authorized', 'fee_plan_changed', 'submission_already_attempted_or_unadmitted', 'fresh_admission_required', 'admission_already_attempted', 'sink_deadline', 'invalid_signed_transaction', 'invalid_prepared_context', 'fresh_durable_prepare_required', 'durable_outcome_required', 'active_wallet_unavailable', 'controlled_request_changed', 'controlled_binding_changed', 'submission_unknown', 'authorization_refused'];
        return causes.includes(error.message) ? error.message : 'checkpoint_refused';
    }
    const value = error as {
        code?: unknown;
        name?: unknown;
    } | null;
    if (value && ['EIO', 'ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'ENOENT'].includes(String(value.code)))
        return `sink_${String(value.code).toLowerCase()}`;
    if (value?.name === 'AbortError' || value?.name === 'TimeoutError')
        return 'sink_timeout';
    return 'sink_exception';
}
const safeFailures = new WeakSet<object>();
export function controlledFailure(error: unknown, uncertain = false): {
    ok: false;
    error: string;
} {
    const result = { ok: false as const, error: `${uncertain ? 'Controlled send outcome unknown; reconcile retained intent' : 'Controlled send refused'}: ${checkpointError(error)}` };
    safeFailures.add(result);
    return result;
}
/** The ordinary producer's legacy errors can contain signer/backend details.
 * Only known source phases and internally marked causes leave this boundary.
 */
export function sanitizeControlledResult<T extends {
    ok: boolean;
    error?: string;
}>(result: T): T | {
    ok: false;
    error: string;
} {
    if (result.ok || safeFailures.has(result))
        return result;
    const phases: Array<[
        string,
        string
    ]> = [['Sign tx failed:', 'signer_failed'], ['Sign PSBT failed:', 'signer_failed'], ['Build PSBT failed:', 'psbt_build_failed'], ['Extract tx failed:', 'tx_extract_failed']];
    const cause = phases.find(([prefix]) => result.error?.startsWith(prefix))?.[1] ?? 'preparation_refused';
    const sanitized = { ok: false as const, error: `Controlled send refused: ${cause}` };
    safeFailures.add(sanitized);
    return sanitized;
}
export interface AdmittedSend {
    readonly review: Readonly<ControlledSendReview>;
    readonly sink: DurableSendSink;
    readonly admissionId: string;
    readonly context: SendAdmissionContext;
    admit(): Promise<void>;
    authorizeFeePlan(plan: ControlledFeePlan): Promise<void>;
    consumeSubmissionAttempt(): void;
    assertCurrent(): void;
    bounded<T>(operation: () => Promise<T>): Promise<T>;
}
const admittedOwners = new WeakSet<object>();
const approvedFeePlans = new WeakMap<object, ControlledFeePlan>();
/** A copied statement or caller-supplied object cannot authorize the retained WOW wire. */
export function assertAdmittedSendOwner(value: AdmittedSend): AdmittedSend {
    if (!value || typeof value !== 'object' || !admittedOwners.has(value))
        refuse('fresh_admission_required');
    value.assertCurrent();
    void value.admissionId;
    return value;
}
/** Caller guard checks the exact active wallet object and captured provider/base. */
export function admitControlledSend(control: ControlledSend, walletFingerprint: string, backendUrl: string, guard: () => void, request: Pick<SendAdmissionContext, 'asset' | 'sourceAddress' | 'destination' | 'requestedAmountAtomic' | 'sweep'>): AdmittedSend {
    if (control.mode !== 'durable-required' || !control.sink || typeof control.sink.admit !== 'function' || typeof control.sink.authorizeFeePlan !== 'function' || typeof control.sink.prepare !== 'function' || typeof control.sink.recordOutcome !== 'function')
        refuse('durable_sink_required');
    const review = Object.freeze({ caseId: control.review?.caseId, reviewId: control.review?.reviewId, operationId: control.review?.operationId, walletFingerprint: control.review?.walletFingerprint, backendUrl: control.review?.backendUrl, validUntil: control.review?.validUntil });
    if (![review.caseId, review.reviewId, review.operationId, review.walletFingerprint, review.backendUrl].every(text) || !Number.isSafeInteger(review.validUntil))
        refuse('invalid_controlled_review');
    if (review.walletFingerprint !== walletFingerprint || review.backendUrl !== backendUrl)
        refuse('controlled_binding_mismatch');
    if (![request.sourceAddress, request.destination].every(text) || !/^(0|[1-9][0-9]*)$/.test(request.requestedAmountAtomic) || BigInt(request.requestedAmountAtomic) > 0xffffffffffffffffn || typeof request.sweep !== 'boolean')
        refuse('invalid_admission_context');
    const publicContext = { review, asset: request.asset, network: 'mainnet' as const, walletFingerprint, sourceAddress: request.sourceAddress, backendUrl, destination: request.destination, requestedAmountAtomic: request.requestedAmountAtomic, sweep: request.sweep };
    const context = Object.freeze({ ...publicContext, contextSha256: hex.encode(sha256(new TextEncoder().encode('smirk-controlled-admission-v1\0' + JSON.stringify(publicContext)))) });
    const wall = Date.now();
    const end = performance.now() + review.validUntil - wall;
    const selectedSink = control.sink!, methods = [selectedSink.admit, selectedSink.authorizeFeePlan, selectedSink.prepare, selectedSink.recordOutcome];
    const assertCurrent = () => {
        if ([selectedSink.admit, selectedSink.authorizeFeePlan, selectedSink.prepare, selectedSink.recordOutcome].some((method,index)=>method!==methods[index])) refuse('durable_sink_required');
        if (Date.now() < wall || Date.now() >= review.validUntil || performance.now() >= end)
            refuse('controlled_review_expired');
        guard();
    };
    assertCurrent();
    const sink = control.sink!;
    let admissionId: string | undefined;
    let admissionAttempted = false;
    let submissionAttempted = false;
    const admitted: AdmittedSend = { review, sink, context, assertCurrent,
        get admissionId() { return admissionId ?? refuse('fresh_admission_required'); },
        consumeSubmissionAttempt() {
            if (!admissionId || submissionAttempted)
                refuse('submission_already_attempted_or_unadmitted');
            submissionAttempted = true;
        },
        async admit() {
            if (admissionAttempted)
                refuse('admission_already_attempted');
            admissionAttempted = true;
            const ack = await admitted.bounded(() => sink.admit(context));
            if (ack?.status !== 'fresh' || !text(ack.admissionId) || ack.operationId !== review.operationId || ack.contextSha256 !== context.contextSha256)
                refuse('fresh_admission_required');
            assertCurrent();
            admissionId = ack.admissionId;
        },
        async authorizeFeePlan(plan: ControlledFeePlan) {
            assertCurrent();
            if (!admissionId || approvedFeePlans.has(admitted) || !plan || plan.asset !== context.asset || plan.sourceAddress !== context.sourceAddress
                || plan.destination !== context.destination || plan.sweep !== context.sweep || !/^[1-9][0-9]{0,19}$/.test(plan.amountAtomic)
                || !/^(0|[1-9][0-9]{0,19})$/.test(plan.maxFeeAtomic) || BigInt(plan.amountAtomic)+BigInt(plan.maxFeeAtomic)>0xffffffffffffffffn
                || !context.sweep && plan.amountAtomic !== context.requestedAmountAtomic || !Array.isArray(plan.inputIds) || !plan.inputIds.length
                || plan.inputIds.length>4096 || new Set(plan.inputIds).size!==plan.inputIds.length || !plan.inputIds.every(text)) refuse('invalid_fee_plan');
            const captured = Object.freeze({...plan,inputIds:Object.freeze([...plan.inputIds])}), digest=controlledFeePlanDigest(captured);
            const ack = await admitted.bounded(()=>sink.authorizeFeePlan(context,captured));
            assertCurrent();
            if (ack?.status!=='authorized'||ack.admissionId!==admissionId||ack.operationId!==review.operationId||ack.planSha256!==digest) refuse('fee_plan_not_authorized');
            approvedFeePlans.set(admitted,captured);
        },
        async bounded<T>(operation: () => Promise<T>): Promise<T> {
            assertCurrent();
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                return await Promise.race([Promise.resolve().then(operation), new Promise<T>((_resolve, reject) => { timer = setTimeout(() => reject(new CheckpointRefusal('sink_deadline')), Math.max(1, Math.min(10000, end - performance.now()))); })]);
            }
            finally {
                clearTimeout(timer);
            }
        } };
    Object.freeze(admitted);
    admittedOwners.add(admitted);
    return admitted;
}
export function preparedSend(admitted: AdmittedSend, actual: Omit<PreparedSend, 'schema' | 'submissionMayOccur' | 'review' | 'network' | 'wireSha256' | 'admissionId' | 'admissionContextSha256'>): PreparedSend {
    const approved = approvedFeePlans.get(assertAdmittedSendOwner(admitted));
    if (!approved || actual.asset!==approved.asset || actual.sourceAddress!==approved.sourceAddress || actual.destination!==approved.destination
        || actual.amountAtomic!==approved.amountAtomic || BigInt(actual.feeAtomic)>BigInt(approved.maxFeeAtomic)
        || JSON.stringify(actual.inputIds)!==JSON.stringify(approved.inputIds)) refuse('fee_plan_changed');
    if (!/^(?:[0-9a-f]{2})+$/.test(actual.signedWire) || actual.signedWire.length > 4 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(actual.txid))
        refuse('invalid_signed_transaction');
    if (![actual.walletFingerprint, actual.sourceAddress, actual.destination].every(text) || ![actual.amountAtomic, actual.feeAtomic].every((n) => /^(0|[1-9][0-9]*)$/.test(n) && BigInt(n) <= 0xffffffffffffffffn) || BigInt(actual.amountAtomic) <= 0n || actual.inputIds.length === 0 || !actual.inputIds.every(text))
        refuse('invalid_prepared_context');
    if (actual.walletFingerprint !== admitted.review.walletFingerprint || actual.asset !== admitted.context.asset || actual.sourceAddress !== admitted.context.sourceAddress || actual.destination !== admitted.context.destination || (!admitted.context.sweep && actual.amountAtomic !== admitted.context.requestedAmountAtomic))
        refuse('controlled_binding_mismatch');
    return Object.freeze({ asset: actual.asset, walletFingerprint: actual.walletFingerprint, sourceAddress: actual.sourceAddress, destination: actual.destination, amountAtomic: actual.amountAtomic, feeAtomic: actual.feeAtomic, txid: actual.txid, signedWire: actual.signedWire, inputIds: Object.freeze([...actual.inputIds]), schema: 'smirk-controlled-send-v1', submissionMayOccur: true, admissionId: admitted.admissionId, admissionContextSha256: admitted.context.contextSha256, network: 'mainnet', review: admitted.review, wireSha256: hex.encode(sha256(hex.decode(actual.signedWire))) });
}
export function utxoTransactionId(wire: string): string {
    return Transaction.fromRaw(hex.decode(wire), { allowUnknownOutputs: true }).id;
}
/** No rebuild/retry. Any post-prepare doubt is held for reconciliation. */
export async function submitControlled(admitted: AdmittedSend, statement: PreparedSend, broadcast: () => Promise<boolean>): Promise<{
    ok: true;
} | {
    ok: false;
    error: string;
}> {
    try {
        admitted.consumeSubmissionAttempt();
        const ack = await admitted.bounded(() => admitted.sink.prepare(statement));
        if (ack?.status !== 'fresh' || ack.admissionId !== statement.admissionId || ack.txid !== statement.txid || ack.wireSha256 !== statement.wireSha256)
            refuse('fresh_durable_prepare_required');
        admitted.assertCurrent();
    }
    catch (error) {
        return controlledFailure(error);
    }
    let outcome: 'submitted' | 'unknown' = 'unknown';
    try {
        if (await broadcast())
            outcome = 'submitted';
    }
    catch { /* Submission may have reached the network. */ }
    try {
        // Outcome persistence must still be attempted after review expiry or lock.
        // Its fixed bound does not extend authority to submit another transaction.
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const ack = await Promise.race([admitted.sink.recordOutcome(statement, outcome), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new CheckpointRefusal('sink_deadline')), 10000); })]);
            if (ack?.status !== 'durable' || ack.admissionId !== statement.admissionId || ack.txid !== statement.txid || ack.wireSha256 !== statement.wireSha256)
                refuse('durable_outcome_required');
        }
        finally {
            clearTimeout(timer);
        }
    }
    catch (error) {
        return controlledFailure(error, true);
    }
    return outcome === 'submitted' ? { ok: true } : controlledFailure(new CheckpointRefusal('submission_unknown'), true);
}
