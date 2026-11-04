/** Reserve-only bridge for a reviewed stock return. No signing or broadcast.
 * Default check validates public stdin only. Explicit reservation opens an
 * existing cumulative campaign; no create, credit, retry or takeover exists.
 */
import {createHash} from 'node:crypto';
import {readFileSync, lstatSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGET = join(ROOT, 'packages/e2e/fixtures/basicswap-mainnet-budget.mjs');
const HEX = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const U64 = (1n << 64n) - 1n;
export class ReturnBudgetRefusal extends Error {
  constructor(code) { super(code); this.code = code; }
}
function need(value, code) { if (!value) throw new ReturnBudgetRefusal(code); }
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export const hash = value => createHash('sha256').update(value).digest('hex');
function exact(value, keys) {
  need(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join('|') === [...keys].sort().join('|'), 'return_budget_fields_invalid');
}
function text(value, maximum) {
  need(typeof value === 'string' && value.length > 0 && value.length <= maximum && /^[\x21-\x7e]+$/.test(value), 'return_budget_public_text_invalid');
}
function atoms(value, positive = false) {
  need(typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value), 'return_budget_atoms_invalid');
  const n = BigInt(value);
  need(n <= U64 && (!positive || n > 0n), 'return_budget_atoms_out_of_range');
  return n;
}
export function checkRequest(request, {now = Date.now(), home = homedir()} = {}) {
  exact(request, ['schema','planSha256','campaignDirectory','campaign','intent','budgetSourceSha256','reviewedAt','validUntil']);
  need(request.schema === 1 && HEX.test(request.planSha256) && HEX.test(request.budgetSourceSha256), 'return_budget_review_invalid');
  need(Number.isSafeInteger(request.reviewedAt) && request.reviewedAt > 0 && request.reviewedAt <= now
    && Number.isSafeInteger(request.validUntil) && request.validUntil > now
    && request.validUntil <= request.reviewedAt + 86400000, 'return_budget_review_expired_or_invalid');
  const directory = request.campaignDirectory;
  const prefix = join(home, 'Library/Application Support/Smirk-controlled-funding') + '/';
  need(typeof directory === 'string' && isAbsolute(directory) && resolve(directory) === directory
    && directory.startsWith(prefix) && directory.length <= 2048 && !/[\x00-\x1f\x7f]/.test(directory), 'return_budget_directory_invalid');
  const c = request.campaign;
  exact(c, ['campaignId','reviewDigest','network','caps']);
  exact(c.caps, ['LTC','WOW']);
  need(typeof c.campaignId === 'string' && ID.test(c.campaignId) && HEX.test(c.reviewDigest) && c.network === 'mainnet', 'return_budget_campaign_invalid');
  const caps = {LTC:atoms(c.caps.LTC, true),WOW:atoms(c.caps.WOW, true)};
  const i = request.intent;
  exact(i, ['intentId','caseId','asset','amount','maxSourceFee','sourceWalletScope','backend','targetIdentity']);
  need(typeof i.intentId === 'string' && ID.test(i.intentId) && typeof i.caseId === 'string' && ID.test(i.caseId)
    && ['LTC','WOW'].includes(i.asset), 'return_budget_intent_invalid');
  need(HEX.test(i.sourceWalletScope) && HEX.test(i.backend), 'return_budget_source_binding_invalid');
  text(i.targetIdentity, 160);
  need(/^[A-Za-z0-9]+$/.test(i.targetIdentity), 'return_budget_destination_invalid');
  const gross = atoms(i.amount, true) + atoms(i.maxSourceFee);
  need(gross <= U64 && gross <= caps[i.asset], 'return_budget_intent_exceeds_cap');
  return {ok:true,planSha256:request.planSha256,status:'check_only',intentSha256:hash(canonical(i)),campaignSha256:hash(canonical(c))};
}
export async function reserveRequest(request, expectedPlan, options = {}) {
  const result = checkRequest(request, options);
  need(HEX.test(expectedPlan) && request.planSha256 === expectedPlan, 'return_budget_explicit_review_required');
  const source = lstatSync(BUDGET);
  need(source.isFile() && !source.isSymbolicLink() && source.nlink === 1
    && (source.uid === 0 || source.uid === process.getuid()) && !(source.mode & 0o022), 'return_budget_source_metadata_invalid');
  need(hash(readFileSync(BUDGET)) === request.budgetSourceSha256, 'return_budget_source_changed');
  // The existing ledger validates the private directory, exact cumulative scope
  // and exclusive lease. It never creates missing state in this bridge.
  const {MainnetCampaignBudget} = await import(pathToFileURL(BUDGET).href);
  const budget = MainnetCampaignBudget.open(request.campaignDirectory, request.campaign);
  let reservation;
  try {
    checkRequest(request, options);
    reservation = budget.reserve(request.intent);
    need(reservation.status === 'reserved', 'return_budget_intent_requires_reconciliation');
  } finally {
    budget.close();
  }
  return {...result,status:'reserved'};
}
export function publicCause(error) {
  if (error instanceof ReturnBudgetRefusal) return error.code;
  if (typeof error?.code === 'string' && /^[a-z][a-z0-9_]{0,100}$/.test(error.code)) return 'return_budget_' + error.code;
  return ({ENOENT:'return_budget_required_path_missing',EACCES:'return_budget_path_access_denied',ENOSPC:'return_budget_storage_full',EIO:'return_budget_storage_io_error'})[error?.code] ?? 'return_budget_operation_failed_state_preserved';
}
async function readRequest() {
  const chunks = [];
  let size = 0;
  const timeout = setTimeout(() => process.stdin.destroy(new ReturnBudgetRefusal('return_budget_stdin_timeout')), 10000);
  try {
    for await (const chunk of process.stdin) {
      size += chunk.length;
      need(size <= 32768, 'return_budget_stdin_too_large');
      chunks.push(chunk);
    }
    need(size > 0, 'return_budget_stdin_required');
    let value;
    const raw = Buffer.concat(chunks).toString('utf8');
    try { value = JSON.parse(raw); }
    catch { throw new ReturnBudgetRefusal('return_budget_json_invalid'); }
    need(raw === canonical(value), 'return_budget_canonical_json_required');
    return value;
  } finally { clearTimeout(timeout); }
}
export async function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write('reserve-basicswap-return-budget.mjs [--check | --reserve --expect-plan SHA256]\nPublic review JSON is read from stdin. Reservation is accounting only.\n');
    return;
  }
  const reserve = args.length === 3 && args[0] === '--reserve' && args[1] === '--expect-plan' && HEX.test(args[2]);
  need(reserve || args.length === 0 || args.length === 1 && args[0] === '--check', 'return_budget_arguments_invalid');
  const request = await readRequest();
  const result = reserve ? await reserveRequest(request, args[2]) : checkRequest(request);
  process.stdout.write(JSON.stringify(result) + '\n');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stdout.write(JSON.stringify({ok:false,cause:publicCause(error)}) + '\n');
    process.exitCode = 1;
  });
}
