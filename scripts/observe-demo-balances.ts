#!/usr/bin/env -S node --import tsx
/** Existing-account observation only. No registration, scan, send or relay publication.
 * Default --check reads source/artifact metadata, never custody or wallet APIs.
 * --observe --custody-file ABSOLUTE_PATH is an operator action: NIP98 login creates session/login records.
 * JS mnemonic strings cannot be guaranteed erased; use a short-lived private process.
 */
import { existingWalletSession, ExistingAccountRefusal } from './lib/existing-wallet-auth';
import { constants, openSync, closeSync, fstatSync, lstatSync, readFileSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deriveAllKeys, computeSeedFingerprint } from '../packages/core/src/hd';
import { ltcAddress, wowAddress } from '../packages/core/src/address';
import { nostrIdentityFromPrivkey } from '../packages/core/src/nostr/identity';
import { buildNip98Event, nip98AuthHeader } from '../packages/core/src/nostr/nip98';
export const BASE = 'https://api.smirk.cash/api/v1';
export const LABELS = ['alice', 'bob', 'carol'] as const;
export type Label = typeof LABELS[number];
export const PATHS = ['/auth/check-restore', '/auth/nostr', '/wallet/utxo/balance', '/wallet/utxo/utxos', '/wallet/lws/balance'] as const;
type Endpoint = typeof PATHS[number];
type Json = Record<string, any>;
const HERE = dirname(fileURLToPath(import.meta.url));
const U64 = (1n << 64n) - 1n;
const MAX_REPLY = 1024 * 1024;
export class Refusal extends Error {
    constructor(public readonly code: string) { super(code); }
}
function safeCause(error: unknown, fallback = 'observation_refused'): string {
    if (error instanceof Refusal)
        return error.code;
    if (error instanceof ExistingAccountRefusal)
        return ['wallet_or_derivation_unknown', 'invalid_response', 'existing_account_mismatch', 'session_unknown'].includes(error.code) ? error.code : 'existing_account_refused';
    if (!error || typeof error !== 'object')
        return fallback;
    const value = error as {
        name?: unknown;
        code?: unknown;
        cause?: {
            code?: unknown;
        };
    };
    if (value.name === 'AbortError' || value.name === 'TimeoutError')
        return 'request_timeout';
    if (value.name === 'SyntaxError')
        return 'response_json_invalid';
    const code = value.code ?? value.cause?.code;
    const allowed = ['ENOENT', 'EACCES', 'EPERM', 'ELOOP', 'ENOTDIR', 'EBADF', 'EIO', 'EMFILE', 'EINVAL', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_ENCODING_INVALID_ENCODED_DATA'];
    return typeof code === 'string' && allowed.includes(code) ? `cause_${code.toLowerCase()}` : fallback;
}
function need(ok: unknown, code: string): asserts ok {
    if (!ok)
        throw new Refusal(code);
}
function record(value: unknown): Json { need(value !== null && typeof value === 'object' && !Array.isArray(value), 'invalid_response'); return value as Json; }
function integer(value: unknown, maximum = Number.MAX_SAFE_INTEGER): number {
    need(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum, 'invalid_integer');
    return value;
}
function atoms(value: unknown, signed = false): bigint {
    need(typeof value === 'string' && (signed ? /^(0|-?[1-9][0-9]*)$/ : /^(0|[1-9][0-9]*)$/).test(value) && value.length <= 21, 'invalid_amount');
    const n = BigInt(value);
    need(n >= (signed ? -U64 : 0n) && n <= U64, 'invalid_amount');
    return n;
}
function hex32(value: unknown): string { need(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value), 'invalid_public_point'); return value; }
export function decimal(value: bigint, decimals: 8 | 11): string {
    need(value >= 0n, 'negative_amount');
    const s = value.toString().padStart(decimals + 1, '0');
    return `${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
}
function amountReport(n: bigint, decimals: 8 | 11) { return { atoms: n.toString(), units: decimal(n, decimals) }; }
export function parseArgs(args: string[]) {
    let observe = false;
    let check = false;
    let custodyFile: string | undefined;
    const labels: Label[] = [];
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--observe' && !observe && !check)
            observe = true;
        else if (arg === '--check' && !observe && !check)
            check = true;
        else if (arg === '--custody-file' && custodyFile === undefined) {
            const path = args[++i];
            need(typeof path === 'string' && isAbsolute(path) && !path.split('/').some((segment) => segment === '.' || segment === '..'), 'absolute_custody_path_required');
            custodyFile = path;
        }
        else if (arg === '--wallet') {
            const label = args[++i] as Label;
            need(LABELS.includes(label) && !labels.includes(label), 'invalid_wallet_selection');
            labels.push(label);
        }
        else
            throw new Refusal('invalid_arguments');
    }
    need(!observe || custodyFile !== undefined, 'explicit_custody_path_required');
    return { observe, custodyFile, labels: labels.length ? labels : [...LABELS] };
}
/** Read only the requested logical assignments. Never evaluate shell syntax. */
export function parseCustody(text: string, labels: Label[]): Map<Label, string> {
    const found = new Map<Label, string>();
    for (const line of text.split(/\r?\n/)) {
        if (!/^\s*(?:export\s+)?SMOKE_(?:ALICE|BOB|CAROL)_MNEMONIC\s*=/.test(line))
            continue;
        const match = /^\s*(?:export\s+)?SMOKE_(ALICE|BOB|CAROL)_MNEMONIC\s*=\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^#\r\n]*?))\s*(?:#.*)?$/.exec(line);
        need(match, 'invalid_custody_assignment');
        const label = match[1]!.toLowerCase() as Label;
        if (!labels.includes(label))
            continue;
        need(!found.has(label), 'duplicate_custody_assignment');
        const value = (match[2] ?? match[3] ?? match[4] ?? '').trim();
        need(value.length > 0 && value.length <= 512 && /^[a-z]+(?: [a-z]+)*$/.test(value), 'invalid_custody_assignment');
        found.set(label, value);
    }
    for (const label of labels)
        need(found.has(label), 'requested_wallet_missing');
    return found;
}
export function readCustodyFrom(path: string, labels: Label[]) {
    let parent = resolve(path);
    while (true) {
        need(!lstatSync(parent).isSymbolicLink(), 'custody_symlink');
        const next = dirname(parent);
        if (next === parent)
            break;
        parent = next;
    }
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const before = fstatSync(fd);
        need(before.isFile() && before.uid === process.getuid!() && (before.mode & 0o777) === 0o600 && before.nlink === 1 && before.size <= 65536, 'unsafe_custody_file');
        const bytes = Buffer.alloc(65537);
        let count = 0;
        try {
            while (count < bytes.length) {
                const n = readSync(fd, bytes, count, bytes.length - count, null);
                if (n === 0)
                    break;
                count += n;
            }
            need(count <= 65536, 'custody_too_large');
            const after = fstatSync(fd);
            need(count === before.size && before.dev === after.dev && before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs, 'custody_changed');
            return parseCustody(bytes.subarray(0, count).toString('utf8'), labels);
        }
        finally {
            bytes.fill(0);
        }
    }
    finally {
        closeSync(fd);
    }
}
export interface Material {
    fingerprint: string;
    publicKeys: Json[];
    ltcAddress: string;
    wowAddress: string;
    publicNostr: string;
    viewKey: string;
    spendKey: string;
    loginHeader: () => string;
    erase: () => void;
}
function wipe(value: unknown): void {
    if (value instanceof Uint8Array)
        value.fill(0);
    else if (value && typeof value === 'object')
        for (const child of Object.values(value))
            wipe(child);
}
export function deriveMaterial(mnemonic: string): Material {
    const keys = deriveAllKeys(mnemonic, '', 3);
    const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
    const identity = nostrIdentityFromPrivkey(keys.nostr.privateKey);
    return {
        fingerprint: computeSeedFingerprint(mnemonic),
        publicKeys: ['btc', 'ltc', 'xmr', 'wow', 'grin'].map((asset) => ({ asset, public_key: hex(asset === 'xmr' || asset === 'wow' ? keys[asset].publicSpendKey : keys[asset as 'btc' | 'ltc' | 'grin'].publicKey) })),
        ltcAddress: ltcAddress(keys.ltc.publicKey), wowAddress: wowAddress(keys.wow.publicSpendKey, keys.wow.publicViewKey),
        publicNostr: identity.pubkeyHex, viewKey: hex(keys.wow.privateViewKey), spendKey: hex(keys.wow.privateSpendKey),
        loginHeader: () => nip98AuthHeader(buildNip98Event({ url: `${BASE}/auth/nostr`, method: 'POST' }, identity)),
        erase: () => wipe(keys),
    };
}
export type Request = (path: Endpoint, body?: Json, authorization?: string) => Promise<Json>;
export function boundedRequest(fetcher: typeof fetch, deadline: number): Request {
    return async (path, body, authorization) => {
        need(PATHS.includes(path), 'endpoint_not_allowed');
        need(performance.now() < deadline, 'observation_deadline');
        if (path.startsWith('/wallet/'))
            need(authorization?.startsWith('Bearer '), 'session_required');
        if (path === '/auth/nostr')
            need(authorization?.startsWith('Nostr ') && body === undefined, 'invalid_login');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(10000, Math.max(1, deadline - performance.now())));
        try {
            const response = await fetcher(`${BASE}${path}`, { method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal,
                headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
            need(response.ok, response.status === 401 ? 'authentication_refused' : `http_${response.status}`);
            need(!response.redirected && response.url === `${BASE}${path}`, 'response_origin_changed');
            need(response.body, 'empty_response');
            const reader = response.body.getReader();
            let total = 0;
            const chunks: Uint8Array[] = [];
            while (true) {
                const next = await reader.read();
                if (next.done)
                    break;
                total += next.value.length;
                if (total > MAX_REPLY) {
                    await reader.cancel();
                    throw new Refusal('response_too_large');
                }
                chunks.push(next.value);
            }
            const bytes = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.length;
            }
            try {
                return record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
            }
            finally {
                bytes.fill(0);
                for (const chunk of chunks)
                    chunk.fill(0);
            }
        }
        catch (error) {
            if (error instanceof Refusal)
                throw error;
            throw new Refusal(safeCause(error, 'request_unavailable'));
        }
        finally {
            controller.abort();
            clearTimeout(timer);
        }
    };
}
export type KeyImage = (view: string, spend: string, tx: string, index: number, major: number, minor: number) => string;
export function loadKeyImage(): KeyImage {
    const mod = createRequire(import.meta.url)(resolve(HERE, '../crates/smirk-wasm/pkg-node/smirk_wasm.js'));
    need(typeof mod.compute_key_image === 'function', 'wasm_keyimage_unavailable');
    return (...args) => { const result = record(JSON.parse(mod.compute_key_image(...args))); need(result.success === true, 'keyimage_unverifiable'); return hex32(result.data); };
}
export function reconcileWow(reply: Json, material: Material, savedStart: number, keyImage: KeyImage, deadline = performance.now() + 10000): Json {
    need(reply.asset === 'wow', 'wrong_asset');
    const received = atoms(reply.total_received);
    const locked = atoms(reply.locked_balance);
    const pending = atoms(reply.pending_balance);
    const observed = { received: amountReport(received, 11), locked: amountReport(locked, 11), pending: amountReport(pending, 11) };
    try {
        savedStart = integer(savedStart);
        const start = integer(reply.start_height), scanned = integer(reply.scanned_height), tip = integer(reply.blockchain_height);
        need(savedStart > 0 && start > 0 && start <= savedStart && scanned >= start && tip > 0 && scanned === tip, 'scan_coverage_unknown');
        need(Array.isArray(reply.spent_outputs) && reply.spent_outputs.length <= 4096, 'spent_list_unknown');
        const verified = new Set<string>();
        let spent = 0n;
        for (const raw of reply.spent_outputs) {
            need(performance.now() < deadline, 'observation_deadline');
            const output = record(raw);
            const image = hex32(output.key_image);
            const sub = record(output.subaddr_index);
            const major = integer(sub.major, 0xffffffff), minor = integer(sub.minor, 0xffffffff);
            const amount = atoms(output.amount);
            const tx = hex32(output.tx_pub_key);
            const index = integer(output.out_index, 0xffffffff);
            let computed: string;
            try {
                computed = hex32(keyImage(material.viewKey, material.spendKey, tx, index, major, minor));
            }
            catch {
                throw new Refusal('keyimage_unverifiable');
            }
            if (computed === image) {
                need(!verified.has(image), 'duplicate_spent_image');
                verified.add(image);
                spent += amount;
            }
        }
        need(performance.now() < deadline, 'observation_deadline');
        need(spent <= received && locked <= received - spent, 'inconsistent_wow_snapshot');
        return { status: 'observed', ...observed, verifiedSpent: amountReport(spent, 11), available: { status: 'observed', ...amountReport(received - spent - locked, 11) }, scannedHeight: scanned, blockchainHeight: tip };
    }
    catch (error) {
        return { status: 'partial', ...observed, available: publicFailure(error) };
    }
}
export function reconcileLtc(balance: Json, listing: Json, address: string): Json {
    need(balance.asset === 'ltc' && listing.asset === 'ltc' && balance.address === address && listing.address === address, 'wrong_utxo_account');
    const confirmed = BigInt(integer(balance.confirmed));
    need(typeof balance.unconfirmed === 'number' && Number.isSafeInteger(balance.unconfirmed), 'invalid_integer');
    need(Array.isArray(listing.utxos) && listing.utxos.length <= 4096, 'utxo_list_unknown');
    const seen = new Set<string>();
    let available = 0n, pending = 0n;
    for (const raw of listing.utxos) {
        const out = record(raw);
        const txid = hex32(out.txid);
        const index = integer(out.vout, 0xffffffff);
        const id = `${txid}:${index}`;
        need(!seen.has(id), 'duplicate_utxo');
        seen.add(id);
        const value = BigInt(integer(out.value));
        if (integer(out.height) > 0)
            available += value;
        else
            pending += value;
    }
    need(available <= confirmed, 'inconsistent_ltc_snapshot');
    return { status: 'observed', scope: 'v3-primary-address-only', confirmed: amountReport(confirmed, 8), unconfirmedAtoms: BigInt(balance.unconfirmed).toString(), confirmedUnspent: amountReport(available, 8), spendability: 'maturity-and-fees-not-assessed', pendingUtxos: amountReport(pending, 8) };
}
export function publicFailure(error: unknown): Json { return { status: 'unknown', cause: safeCause(error) }; }
export async function observeWallet(label: Label, mnemonic: string, request: Request, keyImage: KeyImage, derive = deriveMaterial, deadline = performance.now() + 10000): Promise<Json> {
    let material: Material | undefined;
    try {
        material = derive(mnemonic);
        const authenticated = await existingWalletSession(material, request);
        const bearer = `Bearer ${authenticated.accessToken}`;
        const [ltc, wow] = await Promise.all([
            Promise.all([request('/wallet/utxo/balance', { asset: 'ltc', address: material.ltcAddress }, bearer), request('/wallet/utxo/utxos', { asset: 'ltc', address: material.ltcAddress }, bearer)])
                .then(([balance, listing]) => reconcileLtc(balance, listing, material!.ltcAddress)).catch(publicFailure),
            request('/wallet/lws/balance', { asset: 'wow', address: material.wowAddress, view_key: material.viewKey }, bearer)
                .then((reply) => reconcileWow(reply, material!, typeof authenticated.wowStartHeight === 'number' ? authenticated.wowStartHeight : 0, keyImage, deadline)).catch(publicFailure),
        ]);
        return { wallet: label, authentication: 'existing-account', ltc, wow };
    }
    catch (error) {
        return { wallet: label, authentication: 'unknown', ltc: publicFailure(error), wow: publicFailure(error) };
    }
    finally {
        material?.erase();
        if (material) {
            material.viewKey = '';
            material.spendKey = '';
        }
    }
}
export function metadata() {
    const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    return { ok: true, mode: 'check', custodyRead: false, networkRequests: 0, base: BASE, endpoints: PATHS,
        sourceSha256: hash(fileURLToPath(import.meta.url)), wasmSha256: hash(resolve(HERE, '../crates/smirk-wasm/pkg-node/smirk_wasm_bg.wasm')), decimals: { ltc: 8, wow: 11 } };
}
export interface Effects {
    keyImage: () => KeyImage;
    custody: (path: string, labels: Label[]) => Map<Label, string>;
    request: (deadline: number) => Request;
    derive?: typeof deriveMaterial;
}
export async function run(args: string[], effects: Effects = { keyImage: loadKeyImage, custody: readCustodyFrom, request: (deadline) => boundedRequest(fetch, deadline) }) {
    const options = parseArgs(args);
    if (!options.observe)
        return metadata();
    need(process.platform !== 'win32' && typeof process.getuid === 'function', 'private_file_platform_unsupported');
    const deadline = performance.now() + 60000;
    const keyImage = effects.keyImage();
    const mnemonics = effects.custody(options.custodyFile!, options.labels);
    const request = effects.request(deadline);
    const wallets = [];
    try {
        for (const label of options.labels) {
            const mnemonic = mnemonics.get(label)!;
            mnemonics.delete(label);
            wallets.push(await observeWallet(label, mnemonic, request, keyImage, effects.derive, deadline));
        }
    }
    finally {
        mnemonics.clear();
    }
    return { mode: 'observe', fundingAuthority: false, authSideEffects: 'check-restore-audit-and-session-login-records', wallets };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    run(process.argv.slice(2)).then((result) => console.log(JSON.stringify(result))).catch((error) => { console.log(JSON.stringify({ ok: false, ...publicFailure(error) })); process.exitCode = 1; });
}
