/** Separate backup-purpose provider. Default check reads public plan and custody metadata only.
 * HKDF-SHA256 uses the normalized BIP39 seed, public 32-byte salt and info:
 * UTF8(domain) || 0x00 || SHA256(canonical full review context), output 32 bytes.
 * Execution binds both source files, plan, logical wallet and public fingerprint.
 * Raw output is confined to a caller-inherited pipe, with a bounded async write.
 * No wallet/service/Keychain API or key file. This shares loss/compromise of the
 * original wallet seed; it is independent only of the new engine profiles.
 * JS strings and library temporaries cannot be promised erased. Execute requires
 * inherited core-dump limit zero and a trusted same-owner host/dependency graph.
 */
import { constants, openSync, closeSync, fstatSync, readSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Socket } from 'node:net';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { isValidMnemonic, mnemonicToSeed } from '../packages/core/src/hd';
export const DOMAIN = 'smirk/stock-profile-backup/v1';
const SOURCE = fileURLToPath(import.meta.url);
const PIN = '277b46b0278f1cc76199f7e847988647a1b36e38';
const HEX = /^[0-9a-f]{64}$/;
export class Refusal extends Error {}
function need(value: unknown, cause: string): asserts value { if (!value) throw new Refusal(cause); }
export function canonical(value: any): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export function digest(value: string | Uint8Array) { return createHash('sha256').update(value).digest('hex'); }
function exact(value: any, keys: string[]) { need(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join('|') === keys.sort().join('|'), 'unexpected_record_fields'); }
function integer(value: any, maximum: number) { need(Number.isSafeInteger(value) && value > 0 && value <= maximum, 'integer_out_of_bounds'); }
function safePath(path: string) {
  need(typeof path === 'string' && isAbsolute(path) && resolve(path) === path && Buffer.byteLength(path) <= 2048, 'canonical_absolute_path_required');
  let part = path;
  for (;;) {
    const st = lstatSync(part);
    need(!st.isSymbolicLink() && (st.uid === 0 || st.uid === process.getuid!()), 'unsafe_path_ancestor');
    need((st.mode & 0o022) === 0 || st.uid === 0 && (st.mode & 0o1000) !== 0, 'writable_path_ancestor');
    const parent = dirname(part); if (parent === part) break; part = parent;
  }
}
function privateMetadata(path: string) {
  safePath(path); const st = lstatSync(path);
  need(st.isFile() && st.uid === process.getuid!() && (st.mode & 0o777) === 0o600 && st.nlink === 1 && st.size <= 65536, 'unsafe_private_file'); return st;
}
function publicPlan(path: string) {
  const st = privateMetadata(path), fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd); need(before.dev === st.dev && before.ino === st.ino, 'plan_identity_changed');
    const bytes = Buffer.alloc(65537); let size = 0;
    while (size < bytes.length) { const n = readSync(fd, bytes, size, bytes.length - size, null); if (!n) break; size += n; }
    const after = fstatSync(fd); need(size === before.size && size <= 65536 && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs, 'plan_changed');
    const raw = bytes.subarray(0, size), value = JSON.parse(raw.toString('utf8'));
    // Canonical input also rejects duplicate JSON fields and alternate encodings.
    need(Buffer.from(canonical(value)).equals(raw), 'canonical_plan_required');
    return { value, hash: digest(raw) };
  } finally { closeSync(fd); }
}
export function validateContext(c: any) {
  exact(c, ['domain','network','backup_id','review_sha256','source_commit','helper_sha256','provider_sha256','provider_path','salt','wallet_label','wallet_fingerprint','profile','profile_node','recovery_directory','admission_sha256','limits']);
  need(c.domain === DOMAIN && c.network === 'mainnet' && c.source_commit === PIN, 'reviewed_scope_required');
  need(typeof c.backup_id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(c.backup_id), 'invalid_backup_identity');
  for (const k of ['review_sha256','helper_sha256','provider_sha256','salt','wallet_fingerprint','admission_sha256']) need(typeof c[k] === 'string' && HEX.test(c[k]), 'invalid_scope_digest');
  need(c.salt !== '0'.repeat(64) && ['alice','bob','carol'].includes(c.wallet_label), 'explicit_private_recovery_scope_required');
  exact(c.profile_node, ['device','inode']); for (const v of Object.values(c.profile_node)) need(typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v), 'invalid_profile_identity');
  for (const k of ['profile','provider_path','recovery_directory']) need(typeof c[k] === 'string' && isAbsolute(c[k]) && resolve(c[k]) === c[k] && Buffer.byteLength(c[k]) <= 2048, 'canonical_absolute_path_required');
  exact(c.limits, ['entries','file_bytes','total_bytes']); integer(c.limits.entries,4096); integer(c.limits.file_bytes,64*1024*1024); integer(c.limits.total_bytes,256*1024*1024); need(c.limits.file_bytes <= c.limits.total_bytes, 'invalid_archive_limits');
  return c;
}
export function derive(mnemonic: string, context: any): Uint8Array {
  validateContext(context); need(isValidMnemonic(mnemonic), 'invalid_bip39_custody');
  const seed = mnemonicToSeed(mnemonic);
  try {
    need(Buffer.from(sha256(sha256(seed))).toString('hex') === context.wallet_fingerprint, 'wallet_fingerprint_mismatch');
    const info = Buffer.concat([Buffer.from(DOMAIN + '\0'), Buffer.from(digest(canonical(context)), 'hex')]);
    return hkdf(sha256, seed, Buffer.from(context.salt, 'hex'), info, 32);
  } finally { seed.fill(0); }
}
export async function run(args: string[]) {
  const values: Record<string,string> = {}; let execute = false;
  for (let i=0;i<args.length;i++) {
    const arg=args[i]!;
    if (arg === '--execute' && !execute) execute=true;
    else if (['--plan','--wallet','--custody-file','--key-fd','--expect-plan','--expect-source'].includes(arg) && !(arg in values)) { need(typeof args[i+1] === 'string' && !args[i+1]!.startsWith('--'), 'missing_public_argument'); values[arg]=args[++i]!; }
    else throw new Refusal('invalid_public_arguments');
  }
  need(values['--plan'], 'explicit_plan_required'); const {value:plan,hash}=publicPlan(values['--plan']); exact(plan,['schema','context','admission_path','custody_file']); need(plan.schema === 1, 'unsupported_plan_schema');
  const c=validateContext(plan.context); safePath(SOURCE); const selfHash=digest(readFileSync(SOURCE));
  need(c.provider_path === realpathSync(SOURCE) && c.provider_sha256 === selfHash, 'provider_source_changed');
  const helper=join(dirname(SOURCE),'backup-basicswap-mainnet-profile.py'); safePath(helper); need(digest(readFileSync(helper)) === c.helper_sha256, 'helper_source_changed');
  need(typeof plan.custody_file === 'string', 'explicit_custody_path_required'); privateMetadata(plan.custody_file);
  if (!execute) return {ok:true,action:'check',custody_read:false,key_written:false,scope_sha256:digest(canonical(c))};
  need(values['--expect-plan'] === hash && values['--expect-source'] === selfHash, 'exact_source_and_plan_review_required');
  need(values['--custody-file'] === plan.custody_file && values['--wallet'] === c.wallet_label, 'explicit_custody_scope_required');
  need(/^[1-9][0-9]{0,8}$/.test(values['--key-fd'] ?? ''), 'inherited_key_pipe_required'); const fd=Number(values['--key-fd']); need(fd >= 3 && fstatSync(fd).isFIFO(), 'inherited_key_pipe_required');
  const limits=spawnSync('/bin/sh',['-c','ulimit -c'], {encoding:'utf8',timeout:1000,env:{PATH:'/usr/bin:/bin',LANG:'C'},maxBuffer:64}); need(limits.status === 0 && limits.stdout.trim() === '0', 'core_dump_limit_zero_required');
  const {readCustodyFrom,Refusal:CustodyRefusal}=await import('./observe-demo-balances');
  const sink=new Socket({fd,readable:false,writable:true}); sink.on('error',()=>{});
  let key: Uint8Array | undefined;
  try {
    let wallets;
    try {wallets=readCustodyFrom(plan.custody_file,[c.wallet_label]);}
    catch(error) {if(error instanceof CustodyRefusal) throw new Refusal(error.message);throw error;}
    try {key=derive(wallets.get(c.wallet_label)!,c);} finally {wallets.clear();}
    await new Promise<void>((yes,no)=>{
      const deadline=setTimeout(()=>{sink.destroy();no(new Refusal('key_pipe_deadline'));},5000);
      sink.write(key!,error=>{clearTimeout(deadline);if(error) no(new Refusal('key_pipe_write_failed'));else yes();});
    });
    sink.end();
    return {ok:true,action:'derive',scope_sha256:digest(canonical(c)),key_written:true};
  } finally { key?.fill(0); sink.destroy(); }
}
if (process.argv[1] && resolve(process.argv[1]) === SOURCE) {
  run(process.argv.slice(2)).then(v=>console.log(JSON.stringify(v))).catch(error=>{
    const code=error instanceof Refusal ? error.message : ({ENOENT:'required_path_missing',EACCES:'private_path_access_denied',EPIPE:'key_pipe_closed',EBADF:'invalid_key_pipe'} as Record<string,string>)[error?.code] ?? 'provider_refused_unknown';
    console.log(JSON.stringify({ok:false,cause:code,key_write_status:'unknown_or_not_started'})); process.exitCode=1;
  });
}
