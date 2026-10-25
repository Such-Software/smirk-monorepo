/** Explicit operator lane, not packaged UI qualification. Default check only.
 * Actual execution requires an independently reviewed complete public manifest,
 * existing-account auth and one live durable outbox/budget for all operations.
 * No register/import/restore/scan, generic sender, wire replay or retry exists.
 * No normal wallet-history or private payment-proof durability is provided.
 * Reconciliation needs the retained wire commitment and independently observed
 * dedicated recipient output; a submitted report does not establish settlement.
 */
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { constants, openSync, closeSync, fstatSync, lstatSync, readSync, readFileSync, readdirSync, realpathSync, readlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { userInfo } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { UnlockedWallet } from '@smirk/core';
import type { DurableSendSink, PreparedSend } from '../packages/extension/src/popup/send-broadcast-checkpoint';
import type { FundingOutboxPolicy } from './basicswap-funding-outbox';
import { existingWalletSession } from './lib/existing-wallet-auth';
import { BASE, boundedRequest, readCustodyFrom, publicFailure, type Label } from './observe-demo-balances';
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BACKEND_SOURCE = 'd40bc7039ad9abfa951a80c13ed1a8274272775d';
export const SOURCE_INPUTS = [
    'scripts/fund-basicswap-from-smirk.ts', 'scripts/lib/existing-wallet-auth.ts', 'scripts/observe-demo-balances.ts', 'scripts/basicswap-funding-outbox.ts',
    'packages/extension/src/popup/send-handler.ts', 'packages/extension/src/popup/send-broadcast-checkpoint.ts', 'packages/extension/src/popup/singletons.ts',
    'packages/extension/src/popup/operation-auth.ts', 'packages/extension/src/popup/operation-auth-policy.ts',
    'packages/core/package.json', 'packages/wasm/package.json', 'packages/assets/package.json', 'packages/e2e/fixtures/basicswap-mainnet-budget.mjs',
    'crates/smirk-wasm/pkg/smirk_wasm.js', 'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', 'package-lock.json',
] as const;
const TREE_INPUTS = ['packages/core/dist', 'packages/core/src', 'packages/wasm/dist', 'packages/assets/dist', 'packages/extension/src/popup', 'node_modules'] as const;
const ORIGINAL_FETCH = globalThis.fetch;
const HEX = /^[0-9a-f]{64}$/;
export class FundingRefusal extends Error {
    constructor(readonly code: string) { super(code); }
}
function need(value: unknown, code: string): asserts value { if (!value)
    throw new FundingRefusal(code); }
export const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export function canonical(value: any): string {
    if (Array.isArray(value))
        return '[' + value.map(canonical).join(',') + ']';
    if (value !== null && typeof value === 'object')
        return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
    return JSON.stringify(value);
}
function exact(value: any, keys: readonly string[]) { need(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join('|') === [...keys].sort().join('|'), 'unexpected_manifest_fields'); }
function absolute(path: unknown): asserts path is string { need(typeof path === 'string' && isAbsolute(path) && resolve(path) === path && path.length <= 2048 && !/[\x00-\x1f\x7f]/.test(path), 'canonical_absolute_path_required'); }
function integer(value: unknown, min: number, max: number): asserts value is number { need(typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max, 'invalid_public_integer'); }
function fileIdentity(st: Stats): string {
    return [st.dev, st.ino, st.nlink, st.size, st.mode, st.uid, st.mtimeMs, st.ctimeMs].join(':');
}
function sourceFile(path: string, dependencyLinks = false, observed?: (st: Stats) => void): Buffer {
    const st = lstatSync(path);
    need(!st.isSymbolicLink(), 'source_input_symlink_refused');
    need(st.isFile(), 'source_input_not_regular');
    need(dependencyLinks || st.nlink === 1, 'source_input_hardlink_refused');
    need(st.uid === 0 || st.uid === process.getuid!(), 'source_input_foreign_owner');
    need(!(st.mode & 0o022), 'source_input_writable_by_others');
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        need(fileIdentity(fstatSync(fd)) === fileIdentity(st), 'source_input_changed');
        const bytes = readFileSync(fd);
        const after = fstatSync(fd);
        need(fileIdentity(after) === fileIdentity(st) && bytes.length === after.size, 'source_input_changed');
        observed?.(after);
        return bytes;
    } finally { closeSync(fd); }
}
const WORKSPACE_LINKS: Readonly<Record<string, string>> = Object.freeze({
    '@such-software/smirk-dapp-api': 'packages/dapp-api', '@smirk/ui': 'packages/ui',
    '@smirk/core': 'packages/core', '@smirk/extension': 'packages/extension',
    '@smirk/swap': 'packages/swap', '@smirk/wasm': 'packages/wasm',
    '@smirk/desktop': 'packages/desktop', '@smirk/keymap': 'packages/keymap',
    '@smirk/e2e': 'packages/e2e', '@smirk/assets': 'packages/assets',
    '@smirk/dapp-browser': 'packages/dapp-browser',
});
export function runtimeLinkAllowed(link: string, target: string): boolean {
    return target.startsWith('node_modules/') || WORKSPACE_LINKS[link] === target;
}
function treeHash(path: string, dependencies = false): string {
    const rows: Array<[string, string]> = [];
    const aliases = new Map<string, { links: number; identity: string; digest: string; paths: Set<string> }>();
    function walk(directory: string) {
        const st = lstatSync(directory);
        need(st.isDirectory() && !st.isSymbolicLink() && (st.uid === 0 || st.uid === process.getuid!()) && !(st.mode & 0o022), 'unsafe_runtime_tree');
        for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const child = join(directory, entry.name);
            if (entry.isSymbolicLink()) {
                need(dependencies, 'source_tree_symlink_refused');
                const target = realpathSync(child);
                need(runtimeLinkAllowed(relative(path, child), relative(ROOT, target)), 'unhashed_runtime_link_refused');
                // Internal targets are hashed by this traversal. Exact workspace
                // links are not followed; executed workspace trees are pinned.
                rows.push([relative(path, child), hash('link\0' + readlinkSync(child) + '\0' + relative(ROOT, target))]);
            } else if (entry.isDirectory()) {
                need(dependencies || entry.name !== 'node_modules', 'nested_runtime_modules_refused');
                walk(child);
            } else {
                let observed: Stats | undefined;
                const bytes = sourceFile(child, dependencies, file => { observed = file; });
                const digest = hash(bytes);
                if (dependencies) {
                    need(observed !== undefined, 'dependency_file_snapshot_missing');
                    const file = observed;
                    const id = `${file.dev}:${file.ino}`;
                    const identity = fileIdentity(file);
                    const group = aliases.get(id) ?? { links: file.nlink, identity, digest, paths: new Set<string>() };
                    need(group.identity === identity && group.digest === digest, 'dependency_hardlinks_changed');
                    group.paths.add(child);
                    aliases.set(id, group);
                }
                rows.push([relative(path, child), digest]);
            }
            need(rows.length <= 50000, 'runtime_tree_entry_bound');
        }
    }
    walk(path);
    // Some installers hard-link binaries inside node_modules. Every physical
    // alias must belong to this hashed tree; an outside alias remains unsafe.
    for (const group of aliases.values()) {
        need(group.paths.size === group.links, 'dependency_hardlink_outside_tree');
        for (const alias of group.paths)
            need(fileIdentity(lstatSync(alias)) === group.identity, 'dependency_hardlinks_changed');
    }
    return hash(canonical(rows));
}
export function sourceTreeHash(path: string): string { return treeHash(path); }
export function dependencyTreeHash(path: string): string { return treeHash(path, true); }
export function assertNoShadowModules(root = ROOT) {
    for (const directory of ['scripts', 'scripts/lib', 'packages', 'packages/core', 'packages/wasm', 'packages/assets', 'packages/extension', 'packages/extension/src']) {
        try { lstatSync(join(root, directory, 'node_modules')); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
        throw new FundingRefusal('shadow_runtime_modules_refused');
    }
}
/** Probe the inherited limit without changing it. The operator wrapper must
 * establish a clean environment and disabled core dumps before starting Node.
 */
export function assertCoreDumpDisabled(probe = () => spawnSync('/bin/sh', ['-c', 'ulimit -c'], { encoding: 'utf8', timeout: 1000, env: { PATH: '/usr/bin:/bin', LANG: 'C' }, maxBuffer: 64 })) {
    const result = probe();
    if (result.error) throw new FundingRefusal('core_dump_probe_' + publicFailure(result.error).cause);
    need(result.status === 0 && !result.signal && result.stdout.trim() === '0', 'core_dump_limit_zero_required');
}
export function sourceHashes() {
    assertNoShadowModules();
    return { files: Object.fromEntries(SOURCE_INPUTS.map((p) => [p, hash(sourceFile(join(ROOT, p)))])), trees: Object.fromEntries(TREE_INPUTS.map((p) => [p, treeHash(join(ROOT, p), p === 'node_modules')])), node: { version: process.version, sha256: hash(readFileSync(process.execPath)) } };
}
export function readPublicJson(path: string, maximum = 65536, canonicalRequired = true, privateMode = true) {
    absolute(path);
    const st = lstatSync(path);
    need(st.isFile() && !st.isSymbolicLink() && st.uid === process.getuid!() && (privateMode ? (st.mode & 0o7777) === 0o600 : !(st.mode & 0o022)) && st.nlink === 1 && st.size <= maximum, 'unsafe_public_review_file');
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const before = fstatSync(fd);
        need(before.dev === st.dev && before.ino === st.ino, 'review_identity_changed');
        const bytes = Buffer.alloc(maximum + 1);
        let count = 0;
        try {
            while (count < bytes.length) {
                const n = readSync(fd, bytes, count, bytes.length - count, null);
                if (!n)
                    break;
                count += n;
            }
            const after = fstatSync(fd);
            need(count === before.size && count <= maximum && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'public_review_changed');
            const raw = bytes.subarray(0, count);
            const value = JSON.parse(raw.toString('utf8'));
            need(!canonicalRequired || canonical(value) === raw.toString('utf8'), 'canonical_review_required');
            return { value, sha256: hash(raw) };
        }
        finally {
            bytes.fill(0);
        }
    }
    finally {
        closeSync(fd);
    }
}
export interface FundingManifest {
    schema: 1;
    policy: FundingOutboxPolicy;
    policySha256: string;
    walletLabel: Label;
    custodyFile: string;
    outboxDirectory: string;
    budgetDirectory: string;
    budgetMode: 'create' | 'open';
    ltcFeeRateSatPerVb: number;
    maxRunMs: number;
    source: ReturnType<typeof sourceHashes>;
    inputAssessment: { path: string; sha256: string };
    backendAdmission: {
        sourceCommit: string;
        buildCommit: string;
        runningBinarySha256: string;
        receiptPath: string;
        receiptSha256: string;
        checkedAt: number;
        validUntil: number;
    };
    reviewedAt: number;
    validUntil: number;
}
export function validateManifest(value: unknown, policyHash: (p: FundingOutboxPolicy) => string, now = Date.now(), home = userInfo().homedir): FundingManifest {
    const m = value as FundingManifest;
    exact(m, ['schema', 'policy', 'policySha256', 'walletLabel', 'custodyFile', 'outboxDirectory', 'budgetDirectory', 'budgetMode', 'ltcFeeRateSatPerVb', 'maxRunMs', 'source', 'inputAssessment', 'backendAdmission', 'reviewedAt', 'validUntil']);
    need(m.schema === 1 && ['alice', 'bob', 'carol'].includes(m.walletLabel) && ['create', 'open'].includes(m.budgetMode), 'unsupported_funding_scope');
    integer(m.reviewedAt, 1, now);
    integer(m.validUntil, now + 1, m.reviewedAt + 86400000);
    integer(m.maxRunMs, 1000, 300000);
    need(HEX.test(m.policySha256) && m.policySha256 === policyHash(m.policy) && m.policy.backendUrl === BASE && m.policy.campaign.network === 'mainnet', 'reviewed_policy_mismatch');
    need(typeof m.ltcFeeRateSatPerVb === 'number' && Number.isFinite(m.ltcFeeRateSatPerVb) && m.ltcFeeRateSatPerVb >= 1.1 && m.ltcFeeRateSatPerVb <= 1000, 'invalid_reviewed_ltc_fee_rate');
    for (const operation of m.policy.operations)
        integer(operation.review.validUntil, now + 1, m.validUntil);
    for (const p of [m.custodyFile, m.outboxDirectory, m.budgetDirectory])
        absolute(p);
    const appData = join(home, 'Library', 'Application Support', 'Smirk-controlled-funding') + '/';
    need(m.outboxDirectory.startsWith(appData) && m.budgetDirectory.startsWith(appData) && m.outboxDirectory !== m.budgetDirectory && !m.outboxDirectory.startsWith(m.budgetDirectory + '/') && !m.budgetDirectory.startsWith(m.outboxDirectory + '/'), 'dedicated_private_appdata_required');
    exact(m.inputAssessment, ['path', 'sha256']);
    absolute(m.inputAssessment.path);
    need(m.inputAssessment.path !== m.custodyFile && HEX.test(m.inputAssessment.sha256), 'input_assessment_reference_required');
    const a = m.backendAdmission;
    exact(a, ['sourceCommit', 'buildCommit', 'runningBinarySha256', 'receiptPath', 'receiptSha256', 'checkedAt', 'validUntil']);
    absolute(a.receiptPath);
    need(a.receiptPath !== m.custodyFile && a.sourceCommit === BACKEND_SOURCE && /^[0-9a-f]{40}$/.test(a.buildCommit) && HEX.test(a.runningBinarySha256) && HEX.test(a.receiptSha256), 'backend_source_admission_required');
    integer(a.checkedAt, 1, now);
    integer(a.validUntil, now + 1, a.checkedAt + 86400000);
    need(m.validUntil <= a.validUntil, 'review_exceeds_backend_admission');
    exact(m.source, ['files', 'trees', 'node']);
    exact(m.source.files, SOURCE_INPUTS);
    exact(m.source.trees, TREE_INPUTS);
    exact(m.source.node, ['version', 'sha256']);
    need(Object.values(m.source.files).every((v) => typeof v === 'string' && HEX.test(v)) && Object.values(m.source.trees).every((v) => typeof v === 'string' && HEX.test(v)) && HEX.test(m.source.node.sha256), 'source_hashes_required');
    return m;
}
/** This public receipt is operator-reviewed point-in-time evidence, not chain
 * proof or an input lock. Whole-row commitments also bind fields consumed by
 * the actual signer without exporting prospective WOW key images.
 */
export interface InputContinuityGuard {
    assertCurrent(): void;
    filter(path: string, response: unknown): unknown;
}
type AssessmentScope = Pick<FundingManifest, 'policy' | 'reviewedAt' | 'validUntil' | 'backendAdmission'>;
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
        const candidates = new Map<string, string>(), candidateFields = new Map<string, string>();
        for (const raw of rowList(item.candidateInputs)) {
            const r = record(raw), id = identifierRow(wow ? { tx_hash: r.txid, index: r.index } : r, wow);
            need(!candidates.has(id) && typeof r.observedInputSha256 === 'string' && HEX.test(r.observedInputSha256), 'input_assessment_duplicate_or_unknown_candidate');
            integer(r.height, 1, tip);
            need(atomic(wow ? r.amountAtomic : r.valueAtomic) > 0n, 'input_assessment_zero_input');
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
        need(candidates.size > 0, 'input_assessment_candidates_missing');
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
            for (const [id, digest] of candidates) rows.set(id, { digest, candidate: true });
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
                const id = identifierRow(row, wow), prior = expected.rows.get(id);
                need(!seen.has(id) && prior && hash(canonical(row)) === prior.digest, 'input_listing_new_changed_or_duplicate');
                seen.add(id);
                if (prior.candidate) {
                    if (!wow) integer(row.value, 1, Number.MAX_SAFE_INTEGER);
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
export function checkInputAssessment(m: FundingManifest): InputContinuityGuard {
    const proof = m.inputAssessment;
    const read = readPublicJson(proof.path, 2 * 1024 * 1024, false);
    need(read.sha256 === proof.sha256 && read.value.wallet === m.walletLabel, 'input_assessment_artifact_mismatch');
    return createInputAssessmentGuard(read.value, m, () => { need(readPublicJson(proof.path, 2 * 1024 * 1024, false).sha256 === proof.sha256, 'input_assessment_artifact_changed'); });
}

export function checkBackendReceipt(m: FundingManifest) {
    const { value, sha256 } = readPublicJson(m.backendAdmission.receiptPath, 65536, false, false);
    const a = m.backendAdmission;
    need(sha256 === a.receiptSha256 && value.ok === true && value.active_main_pid === true && value.process_lifetime_stable === true && value.process_uid_matches_inventory === true && value.running_executable_matches_inventory === true && value.matches_installed_artifact === true && value.source_commit === a.sourceCommit && value.build_commit === a.buildCommit && value.running_binary_sha256 === a.runningBinarySha256 && Date.parse(value.checked_at) === a.checkedAt, 'current_backend_binding_unknown');
}
/** Cheap metadata guards precede custody/PBKDF2/auth. Factories repeat their
 * complete lease/checkpoint validation before any durable acknowledgement.
 */
export function preflightStorage(m: FundingManifest) {
    for (const target of [m.outboxDirectory, m.budgetDirectory]) {
        let parent = dirname(target);
        for (;;) {
            const st = lstatSync(parent);
            need(st.isDirectory() && !st.isSymbolicLink() && (st.uid === 0 || st.uid === process.getuid!()) && (!(st.mode & 0o022) || st.uid === 0 && !!(st.mode & 0o1000)), 'unsafe_durable_ancestor');
            if (parent.includes('/Smirk-controlled-funding'))
                need(st.uid === process.getuid!() && (st.mode & 0o7777) === 0o700, 'private_appdata_required');
            const next = dirname(parent);
            if (next === parent)
                break;
            parent = next;
        }
    }
    const absent = (path: string) => { try {
        lstatSync(path);
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT')
            return true;
        throw e;
    } return false; };
    need(absent(m.outboxDirectory), 'retained_outbox_recovery_required');
    if (m.budgetMode === 'create')
        need(absent(m.budgetDirectory), 'retained_budget_explicit_open_required');
    else {
        const st = lstatSync(m.budgetDirectory);
        need(st.isDirectory() && !st.isSymbolicLink() && st.uid === process.getuid!() && (st.mode & 0o7777) === 0o700, 'unsafe_budget_directory');
        need(absent(join(m.budgetDirectory, 'writer.lock')), 'budget_lease_requires_reconciliation');
    }
}
export function memoryChrome() {
    const maps = [new Map<string, unknown>(), new Map<string, unknown>()];
    const area = (map: Map<string, unknown>) => ({
        async get(keys?: string | string[]) { return Object.fromEntries((keys === undefined ? [...map.keys()] : Array.isArray(keys) ? keys : [keys]).filter((k) => map.has(k)).map((k) => [k, structuredClone(map.get(k))])); },
        async set(items: Record<string, unknown>) { for (const [k, v] of Object.entries(items))
            map.set(k, structuredClone(v)); },
        async remove(keys: string | string[]) { for (const k of Array.isArray(keys) ? keys : [keys])
            map.delete(k); },
    });
    return { api: { storage: { local: area(maps[0]!), session: area(maps[1]!), onChanged: { addListener() { }, removeListener() { } } } }, clear() { for (const map of maps)
            map.clear(); } };
}
let producer: Promise<any> | undefined;
export async function loadMemoryProducer() {
    if (producer)
        return producer;
    need(!('chrome' in globalThis), 'existing_browser_context_refused');
    const memory = memoryChrome();
    Object.defineProperty(globalThis, 'chrome', { value: memory.api, configurable: true });
    producer = (async () => {
        const singleton = await import('../packages/extension/src/popup/singletons');
        const { send } = await import('../packages/extension/src/popup/send-handler');
        const wasm = await import('@smirk/wasm');
        await wasm.initialize(Uint8Array.from(sourceFile(join(ROOT, 'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm'))));
        return { ...singleton, send, clear: () => memory.clear() };
    })();
    return producer;
}
const READ_ROUTES = ['/auth/check-restore', '/auth/nostr', '/wallet/utxo/utxos', '/wallet/lws/unspent_outs', '/wallet/lws/random_outs'] as const;
/** Captures original fetch, fixed origin and one exact durable wire permit.
 * Never logs a request, auth header, response body or signed wire.
 */
export function fundingTransport(fetcher: typeof fetch, operations: FundingOutboxPolicy['operations'], deadline: number, signal: AbortSignal, assessment: InputContinuityGuard) {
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
            need(permit && permit.asset === body.asset && permit.digest === hash(Buffer.from(body.tx_hex, 'hex')) && Date.now() < permit.validUntil && performance.now() < permit.monotonicEnd, 'fresh_wire_permit_required');
            permit = undefined;
            prepared = false;
        }
        need(++count <= 4 + operations.length * 4, 'request_bound_exceeded');
        const controller = new AbortController();
        controllers.add(controller);
        const abort = () => controller.abort();
        signal.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(abort, Math.max(1, Math.min(path.endsWith('/random_outs') ? 90000 : 30000, deadline - performance.now())));
        try {
            const response = await fetcher(input, { ...init, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal });
            need(!response.redirected && response.url === input, 'response_origin_changed');
            const reader = response.body?.getReader();
            need(reader, 'empty_response');
            const chunks: Uint8Array[] = [];
            let total = 0;
            try {
                while (true) {
                    const r = await reader.read();
                    if (r.done)
                        break;
                    chunks.push(r.value);
                    total += r.value.length;
                    need(total <= 4 * 1024 * 1024, 'response_too_large');
                }
                const bytes = Buffer.concat(chunks);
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
            const cause = publicFailure(error).cause;
            throw new FundingRefusal(controller.signal.aborted ? 'request_timeout_or_cancelled' : cause === 'observation_refused' ? 'request_unavailable' : cause);
        }
        finally {
            clearTimeout(timer);
            controllers.delete(controller);
            signal.removeEventListener('abort', abort);
        }
    };
    return { fetch: wrapped, requests: () => count, close() { closed = true; permit = undefined; for (const c of controllers)
            c.abort(); }, wrapSink(sink: DurableSendSink): DurableSendSink {
            return { admit: (context) => sink.admit(context), recordOutcome: (statement, outcome) => sink.recordOutcome(statement, outcome), async prepare(statement: PreparedSend) {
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
export function parseArgs(args: string[]) {
    let mode = 'check', selected = false;
    const values: Record<string, string> = {};
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if ((arg === '--check' || arg === '--execute') && !selected) {
            mode = arg.slice(2);
            selected = true;
        }
        else if ((arg === '--review' || arg === '--expect-review') && !(arg in values)) {
            need(typeof args[i + 1] === 'string' && !args[i + 1]!.startsWith('--'), 'missing_public_argument');
            values[arg] = args[++i]!;
        }
        else
            throw new FundingRefusal('invalid_public_arguments');
    }
    absolute(values['--review']);
    need(mode !== 'execute' || HEX.test(values['--expect-review'] ?? ''), 'exact_review_required');
    return { mode, review: values['--review'], expected: values['--expect-review'] };
}
export async function run(args: string[]) {
    const options = parseArgs(args);
    const { FundingOutbox, fundingPolicySha256 } = await import('./basicswap-funding-outbox');
    const read = readPublicJson(options.review);
    const m = validateManifest(read.value, fundingPolicySha256);
    if (options.mode === 'execute') {
        need(read.sha256 === options.expected, 'exact_review_required');
        // This Node lane cannot provide the browser's WOW inventory storage.
        // Refuse the whole policy before a mixed batch can submit its LTC leg.
        need(m.policy.operations.every(operation => operation.asset !== 'wow'), 'wow_operator_browser_storage_unqualified');
        need(process.platform === 'darwin' && typeof process.getuid === 'function', 'macos_operator_scope_only');
        assertCoreDumpDisabled();
        preflightStorage(m);
        checkBackendReceipt(m);
    }
    const inputAssessment = checkInputAssessment(m);
    need(canonical(sourceHashes()) === canonical(m.source), 'reviewed_source_inputs_changed');
    need(realpathSync(fileURLToPath(import.meta.resolve('@smirk/core'))) === realpathSync(join(ROOT, 'packages/core/dist/index.js')) && realpathSync(fileURLToPath(import.meta.resolve('@smirk/wasm'))) === realpathSync(join(ROOT, 'packages/wasm/dist/index.js')) && realpathSync(fileURLToPath(import.meta.resolve('@smirk/assets'))) === realpathSync(join(ROOT, 'packages/assets/dist/index.js')), 'runtime_package_binding_mismatch');
    if (options.mode === 'check')
        return { ok: true, mode: 'check', reviewSha256: read.sha256, policySha256: m.policySha256, sourceInputsMatch: true, custodyRead: false, wasmInitialized: false, networkRequests: 0, financialAuthority: false };
    const deadline = performance.now() + Math.min(m.maxRunMs, m.validUntil - Date.now());
    const controller = new AbortController(), transport = fundingTransport(ORIGINAL_FETCH, m.policy.operations, deadline, controller.signal, inputAssessment);
    const priorFetch = globalThis.fetch;
    let runtime: any, wallet: UnlockedWallet | undefined, budget: any, outbox: any;
    const reports: Record<string, unknown>[] = [];
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const timer = setTimeout(stop, Math.max(1, deadline - performance.now()));
    try {
        globalThis.fetch = transport.fetch;
        runtime = await loadMemoryProducer();
        need(canonical(sourceHashes()) === canonical(m.source), 'source_changed_during_runtime_load');
        const { api, btcLtcFreshAddrsEnabled, nostrIdentityFromPrivkey, buildNip98Event, nip98AuthHeader } = await import('@smirk/core');
        need(!btcLtcFreshAddrsEnabled(), 'fresh_address_mode_refused');
        need(!controller.signal.aborted && performance.now() < deadline && Date.now() < m.validUntil, 'funding_session_expired');
        const phrases = readCustodyFrom(m.custodyFile, [m.walletLabel]);
        // Only an ephemeral memory-keystore password, never a new recovery root.
        // JS strings cannot be guaranteed erased; this is a bounded private process.
        const random = randomBytes(32);
        let password = random.toString('hex');
        random.fill(0);
        try {
            wallet = await runtime.walletKeystore.createWallet({ mnemonic: phrases.get(m.walletLabel)!, password });
        }
        finally {
            password = '';
            phrases.clear();
        }
        runtime.walletKeystore.assertUnlockedWallet(wallet);
        need(wallet!.fingerprint === m.policy.walletFingerprint && m.policy.operations.every((o) => wallet!.addresses[o.asset] === o.sourceAddress), 'loaded_wallet_binding_mismatch');
        const assertCurrent = () => { runtime.walletKeystore.assertUnlockedWallet(wallet); need(!controller.signal.aborted && performance.now() < deadline && Date.now() < m.validUntil, 'funding_session_expired'); };
        globalThis.fetch = transport.fetch;
        api.setBaseUrl(BASE);
        api.setWalletApiStyle('namespaced');
        api.setAccessToken(null);
        const hex = (b: Uint8Array) => Buffer.from(b).toString('hex'), identity = nostrIdentityFromPrivkey(wallet!.keys.nostr.privateKey);
        const auth = await existingWalletSession({ fingerprint: wallet!.fingerprint, publicNostr: identity.pubkeyHex, publicKeys: ['btc', 'ltc', 'xmr', 'wow', 'grin'].map((asset) => ({ asset, public_key: hex(asset === 'xmr' || asset === 'wow' ? wallet!.keys[asset].publicSpendKey : wallet!.keys[asset as 'btc' | 'ltc' | 'grin'].publicKey) })), loginHeader: () => nip98AuthHeader(buildNip98Event({ url: BASE + '/auth/nostr', method: 'POST' }, identity)) }, boundedRequest(transport.fetch, deadline));
        api.setAccessToken(auth.accessToken);
        const { MainnetCampaignBudget } = await import('../packages/e2e/fixtures/basicswap-mainnet-budget.mjs');
        budget = m.budgetMode === 'create' ? MainnetCampaignBudget.create(m.budgetDirectory, m.policy.campaign) : MainnetCampaignBudget.open(m.budgetDirectory, m.policy.campaign);
        outbox = FundingOutbox.create({ directory: m.outboxDirectory, policy: m.policy, expectedPolicySha256: m.policySha256, budget, assertCurrent, signal: controller.signal, borrowKey(use: (key: Uint8Array) => void) { assertCurrent(); const key = wallet!.keys.btc.privateKey.slice(); try {
                use(key);
            }
            finally {
                key.fill(0);
            } } });
        const excludes = { ltc: new Set<string>(), wow: new Set<string>() };
        for (const operation of m.policy.operations) {
            assertCurrent();
            const result = await runtime.send(wallet, { fromAssetId: operation.asset, amountAtomic: BigInt(operation.amountAtomic), toAddress: operation.destination, feeRateSatPerVb: m.ltcFeeRateSatPerVb, sweep: false }, excludes[operation.asset], { mode: 'durable-required', review: operation.review, sink: transport.wrapSink(outbox) });
            if (!result.ok) {
                const cause = /: ([a-z_]+)$/.exec(result.error)?.[1] ?? 'controlled_send_refused_or_unknown';
                reports.push({ operationId: operation.review.operationId, asset: operation.asset, status: 'refused_or_unknown', cause });
                break;
            }
            for (const input of result.inputs ?? [])
                excludes[operation.asset].add(input);
            reports.push({ operationId: operation.review.operationId, asset: operation.asset, status: 'submitted_unconfirmed', txid: result.txid, amountAtomic: result.amountAtomic?.toString(), feeAtomic: result.feeAtomic?.toString() });
        }
        return { ok: reports.length === m.policy.operations.length && reports.every((r) => r.status === 'submitted_unconfirmed'), mode: 'execute', reports, settlementVerified: false, networkRequests: transport.requests() };
    }
    finally {
        clearTimeout(timer);
        controller.abort();
        transport.close();
        globalThis.fetch = priorFetch;
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        const { api } = await import('@smirk/core');
        api.setAccessToken(null);
        try {
            outbox?.close();
        }
        finally {
            try {
                budget?.close();
            }
            finally {
                if (runtime) {
                    await runtime.walletKeystore.lock();
                    runtime.clear();
                }
            }
        }
    }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    run(process.argv.slice(2)).then((result) => { console.log(JSON.stringify(result)); if (!result.ok)
        process.exitCode = 1; }).catch((error) => { const code = error instanceof FundingRefusal ? error.code : publicFailure(error).cause; console.log(JSON.stringify({ ok: false, cause: code, settlementVerified: false })); process.exitCode = 1; });
}
