/** Inert public receipt and durable-directory guards. No wallet or account imports. */
import { createHash } from 'node:crypto';
import { constants,openSync,closeSync,fstatSync,lstatSync,readSync } from 'node:fs';
import { dirname,isAbsolute,join,resolve } from 'node:path';
import { FundingRefusal } from './controlled-funding-network';
function need(value: unknown, code: string): asserts value { if (!value) throw new FundingRefusal(code); }
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
function canonical(value:any):string {
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
 return JSON.stringify(value);
}
function absolute(path:unknown):asserts path is string {
 need(typeof path==='string'&&isAbsolute(path)&&resolve(path)===path&&path.length<=2048&&!/[\x00-\x1f\x7f]/.test(path),'canonical_absolute_path_required');
}
export interface FundingStorageScope {
 outboxDirectory:string;
 budgetDirectory:string;
 budgetMode:'create'|'open';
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
export function preflightStorage(m: FundingStorageScope) {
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
