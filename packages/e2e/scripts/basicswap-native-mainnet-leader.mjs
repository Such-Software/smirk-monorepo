/** Fixed Mac stock peer-b owner. Public records and pipe messages are not bearer grants. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MainnetCampaignBudget } from '../fixtures/basicswap-mainnet-budget.mjs';

// Only a separately reviewed source selection can replace this. No environment override.
const ADMISSION = null;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CHILD = path.join(ROOT, 'scripts/control-basicswap-stock-taker.py');
const HASH = /^[0-9a-f]{64}$/;
const CAPS = Object.freeze({ LTC: '10000000', WOW: '100000000000000' });
const HISTORY = Object.freeze({ LTC: 1402000n, WOW: 1402000000000n });
const MAX = (1n << 64n) - 1n;
const failures = new WeakMap();
function refuse(code) { const error = new Error('Fixed stock owner refused'); failures.set(error, code); throw error; }
export function stockOperatorCause(value) { return failures.get(value) ?? 'underlying-cause-withheld'; }
function need(value, code) { if (!value) refuse(code); }
function exact(value, keys) {
  need(value !== null && typeof value === 'object' && !Array.isArray(value), 'record-shape');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  need([Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(descriptors).length === keys.length
    && keys.every(key => Object.hasOwn(descriptors, key) && Object.hasOwn(descriptors[key], 'value')), 'record-fields');
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function same(a, b) { return stable(a) === stable(b); }
function atomic(value) { need(typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value), 'atomic-shape'); const n = BigInt(value); need(n <= MAX, 'atomic-bound'); return n; }
function intent(value) {
  exact(value, ['intentId','caseId','asset','amount','maxSourceFee','sourceWalletScope','backend','targetIdentity']);
  for (const key of ['intentId','caseId','sourceWalletScope','backend','targetIdentity']) need(typeof value[key] === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value[key]), 'intent-identity');
  need(Object.hasOwn(CAPS, value.asset) && atomic(value.amount) > 0n && atomic(value.amount) + atomic(value.maxSourceFee) <= MAX, 'intent-amount');
  return value;
}
/** Readonly comparison only. The caller of this pure verifier receives no live owner. */
export function verifyStockBudgetBinding(review, publicCase, allocationBytes, checkpoint, exported, actual) {
  exact(review.budget_scope, ['campaign','intents']); const campaign = review.budget_scope.campaign;
  exact(campaign, ['campaignId','reviewDigest','network','caps']); exact(campaign.caps, ['LTC','WOW']);
  need(campaign.network === 'mainnet' && same(campaign.caps, CAPS) && HASH.test(campaign.reviewDigest) && campaign.reviewDigest === publicCase.campaign32, 'campaign-binding');
  need(typeof publicCase.case32 === 'string' && HASH.test(publicCase.case32) && hash(allocationBytes) === publicCase.allocationDigest32
    && review.allocation.sha256 === publicCase.allocationDigest32, 'allocation-binding');
  exact(checkpoint, ['version','campaign','reservations']);
  for (const snapshot of [exported, actual]) {
    exact(snapshot, ['version','campaign','reservations','cumulativeReserved','sendPermission','chainConfirmation']);
    need(snapshot.version === 1 && snapshot.sendPermission === false && snapshot.chainConfirmation === 'unknown'
      && same(snapshot.campaign, campaign) && same(snapshot.reservations, checkpoint.reservations), 'complete-snapshot-binding');
  }
  need(checkpoint.version === 1 && same(checkpoint.campaign, campaign) && Array.isArray(checkpoint.reservations)
    && checkpoint.reservations.length >= 4 && checkpoint.reservations.length <= 64, 'checkpoint-binding');
  const totals = { LTC: 0n, WOW: 0n }, historical = { LTC: 0n, WOW: 0n }, own = {}, seen = new Set();
  for (const row of checkpoint.reservations) {
    exact(row, ['intent','reportedTransactionId']); const selected = intent(row.intent);
    need(!seen.has(selected.intentId) && (row.reportedTransactionId === null || typeof row.reportedTransactionId === 'string' && HASH.test(row.reportedTransactionId)), 'reservation-identity'); seen.add(selected.intentId);
    const amount = atomic(selected.amount) + atomic(selected.maxSourceFee); totals[selected.asset] += amount;
    need(totals[selected.asset] <= MAX, 'totals-overflow');
    if (selected.caseId === publicCase.case32) { need(!own[selected.asset] && row.reportedTransactionId === null, 'current-case-not-fresh'); own[selected.asset] = row; }
    else historical[selected.asset] += amount;
  }
  const publicTotals = Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, String(value)]));
  need(Object.keys(own).length === 2 && Object.keys(CAPS).every(asset => own[asset] && historical[asset] >= HISTORY[asset] && totals[asset] <= BigInt(CAPS[asset])), 'history-or-caps');
  need(same(actual.cumulativeReserved, publicTotals) && same(exported.cumulativeReserved, publicTotals), 'complete-totals');
  need(Array.isArray(review.budget_scope.intents) && review.budget_scope.intents.length === 2
    && new Set(review.budget_scope.intents.map(value => intent(value).asset)).size === 2
    && review.budget_scope.intents.every(value => same(own[value.asset].intent, value)), 'requested-intents');
  need(own.LTC.intent.amount === publicCase.proposal.amount_from && own.WOW.intent.amount === publicCase.proposal.amount_to, 'principal-binding');
  const allocation = JSON.parse(allocationBytes.toString('utf8'));
  exact(allocation, ['status','reservationPersisted','reconciliationRequired','sendPermission','budgetEvidenceOnly','chainConfirmation','reservation','cumulativeReserved']);
  need(allocation.status === 'reserved' && allocation.reservationPersisted === true && allocation.reconciliationRequired === false
    && allocation.sendPermission === false && allocation.budgetEvidenceOnly === true && allocation.chainConfirmation === 'unknown'
    && same(allocation.reservation, own.WOW) && same(allocation.cumulativeReserved, publicTotals), 'original-wow-result');
  return Object.freeze({ case32: publicCase.case32, financialAuthority: false, sendPermission: false });
}
function identity(stat) { return ['dev','ino','uid','mode','size','nlink','mtimeNs','ctimeNs'].map(key => String(stat[key])).join(':'); }
function readOwned(file, limit = 256 * 1024) {
  need(typeof file === 'string' && path.isAbsolute(file) && path.resolve(file) === file, 'absolute-owned-path');
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const s = fs.lstatSync(dir); need(s.isDirectory() && !(s.mode & 0o022), 'unsafe-read-ancestor'); if (dir === path.dirname(dir)) break;
  }
  const initial = fs.lstatSync(file, { bigint: true });
  need(initial.isFile() && initial.uid === BigInt(process.getuid()) && initial.nlink === 1n && (initial.mode & 0o7777n) === 0o600n
    && initial.size > 0n && initial.size <= BigInt(limit), 'unsafe-owned-file');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); let primary, caught = false, bytes;
  try {
    need(identity(initial) === identity(fs.fstatSync(fd, { bigint: true })), 'file-replaced'); bytes = fs.readFileSync(fd);
    need(bytes.length === Number(initial.size) && identity(initial) === identity(fs.fstatSync(fd, { bigint: true }))
      && identity(initial) === identity(fs.lstatSync(file, { bigint: true })), 'file-drift');
  } catch (error) { caught = true; primary = error; }
  try { fs.closeSync(fd); } catch (error) { if (caught) throw new AggregateError([primary, error], 'Owned read retirement'); throw error; }
  if (caught) throw primary; return bytes;
}
function reference(ref) { exact(ref, ['path','sha256']); need(typeof ref.sha256 === 'string' && HASH.test(ref.sha256), 'reference-digest'); const bytes = readOwned(ref.path); need(hash(bytes) === ref.sha256, 'reference-changed'); return bytes; }
function parse(args) { need(args.length === 4 && args[0] === '--review' && args[2] === '--expect-review' && HASH.test(args[3]), 'fixed-arguments'); return { file: args[1], digest: args[3] }; }

function ownBoundary(review, caseValue, binding, owner) {
  // No disk-snapshot flag can substitute for this actual retained budget object.
  const checkpoint = JSON.parse(reference(review.campaign_checkpoint));
  const exported = JSON.parse(reference(review.campaign_snapshot)).snapshot;
  verifyStockBudgetBinding(review, caseValue, binding.allocation, checkpoint, exported, owner.snapshot());
  for (const ref of binding.refs) reference(ref);
  need(Date.now() < review.valid_until * 1000, 'review-expired');
}

async function runOwnedStockChild(selection, review, caseValue, binding, owner) {
  let child, terminal, timer, primary, primaryCaught = false, dispatched = false, result, channelPhase = 'binding';
  const pending = new Set(); let sequence = Promise.resolve(), channelBytes = 0, buffer = '';
  const track = job => { pending.add(job); job.then(() => pending.delete(job), () => pending.delete(job)); return job; };
  const childArgs = ['-I','-B',CHILD,'--owned-mv3-child',binding.reviewPath,'--expect-review',binding.reviewDigest];
  try {
    ownBoundary(review, caseValue, binding, owner);
    child = spawn(selection.python, childArgs, { cwd: ROOT, detached: true, shell: false,
      env: { PATH: selection.path, HOME: os.homedir(), PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['ignore','pipe','pipe','pipe','pipe'] });
    terminal = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); }); terminal.catch(() => {});
    const fail = error => { if (!primaryCaught) { primaryCaught = true; primary = error; } child.stdio[4].destroy(); try { process.kill(-child.pid, 'SIGTERM'); } catch (e) { if (e?.code !== 'ESRCH') throw e; } };
    const observed = message => {
      sequence = sequence.then(async () => {
        need(!primaryCaught, 'child-revoked');
        if (channelPhase === 'binding') {
          exact(message, ['schema','phase','case32','reviewSha256']);
          need(message.schema === 1 && message.phase === 'bound' && message.case32 === caseValue.case32 && message.reviewSha256 === binding.reviewDigest, 'child-binding');
          ownBoundary(review, caseValue, binding, owner); channelPhase = 'pre-post'; return;
        }
        if (channelPhase === 'pre-post') {
          exact(message, ['schema','phase','case32','reviewSha256','intentDigest32']);
          need(message.schema === 1 && message.phase === 'pre-post' && message.case32 === caseValue.case32 && message.reviewSha256 === binding.reviewDigest
            && typeof message.intentDigest32 === 'string' && HASH.test(message.intentDigest32) && !dispatched, 'child-pre-post');
          const intentPath = path.join(os.homedir(), 'Library/Application Support', 'Smirk-stock-taker-' + caseValue.case32, 'take.intent.json');
          const raw = readOwned(intentPath); need(hash(raw) === message.intentDigest32, 'durable-intent-digest'); const value = JSON.parse(raw);
          exact(value, ['schema','case_id','review_sha256','operation','path','body','body_sha256','state']);
          need(value.schema === 1 && value.case_id === caseValue.case32 && value.review_sha256 === binding.reviewDigest && value.operation === 'take'
            && value.path === '/json/bids/new' && value.state === 'submission_may_occur' && hash(Buffer.from(stable(value.body))) === value.body_sha256
            && value.body.offer_id === caseValue.offer.offerId28, 'durable-intent-binding');
          ownBoundary(review, caseValue, binding, owner); dispatched = true; channelPhase = 'result';
          await track(new Promise((resolve, reject) => child.stdio[4].write(JSON.stringify({ schema: 1, phase: 'go', case32: caseValue.case32, reviewSha256: binding.reviewDigest, intentDigest32: message.intentDigest32 }) + '\n', error => error ? reject(error) : resolve()))); return;
        }
        exact(message, ['schema','phase','offerId28','bidId28']);
        need(channelPhase === 'result' && dispatched && message.schema === 1 && message.phase === 'result' && message.offerId28 === caseValue.offer.offerId28
          && typeof message.bidId28 === 'string' && /^[0-9a-f]{56}$/.test(message.bidId28), 'child-result');
        result = message; channelPhase = 'completed';
      }); track(sequence); sequence.catch(fail);
    };
    for (const stream of [child.stdout, child.stderr]) { stream.on('data', () => { try { refuse('child-unexpected-output'); } catch (error) { fail(error); } }); stream.on('error', fail); }
    child.stdio[3].on('data', bytes => {
      try {
        channelBytes += bytes.length; need(channelBytes <= 16384 && bytes.every(byte => byte === 10 || byte >= 32 && byte <= 126), 'child-channel-bound');
        buffer += bytes.toString('ascii'); let at;
        while ((at = buffer.indexOf('\n')) >= 0) { const frame = buffer.slice(0, at); buffer = buffer.slice(at + 1); need(frame.length > 0 && frame.length <= 4096, 'child-frame-bound'); observed(JSON.parse(frame)); }
      } catch (error) { fail(error); }
    }); child.stdio[3].on('error', fail);
    timer = setTimeout(() => { try { refuse('child-command-deadline'); } catch (error) { fail(error); } }, Math.max(1, Math.min(90000, review.valid_until * 1000 - Date.now())));
    const outcome = await terminal; await sequence;
    need(outcome.code === 0 && outcome.signal === null && channelPhase === 'completed' && buffer === '' && result, 'child-terminal-refused');
    ownBoundary(review, caseValue, binding, owner);
  } catch (error) { if (!primaryCaught) { primaryCaught = true; primary = error; } }
  const cleanup = []; clearTimeout(timer);
  if (child) {
    try { child.stdio[4].end(); } catch (error) { cleanup.push(error); }
    let joined = false; if (terminal) {
      const stop = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error?.code !== 'ESRCH') cleanup.push(error); } }, 3000);
      try { await terminal; joined = true; } catch (error) { cleanup.push(error); } finally { clearTimeout(stop); }
    }
    for (const job of [...pending]) try { await job; } catch { /* original primary was latched at its actual boundary */ }
    try { process.kill(-child.pid, 0); refuse('child-group-still-visible'); } catch (error) { if (error?.code !== 'ESRCH') cleanup.push(error); }
    if (!joined) { try { refuse('child-terminal-unknown'); } catch (error) { cleanup.push(error); } }
  }
  if (primaryCaught || cleanup.length) throw new AggregateError([...(primaryCaught ? [primary] : []), ...cleanup], 'Fixed stock operation failed');
  return Object.freeze({ schema: 1, kind: 'stock-native-leader-bid', offerId28: result.offerId28, bidId28: result.bidId28,
    stockAcknowledgementOnly: true, makerReceiptVerified: false, settlementVerified: false, financialAuthority: false });
}

export async function main(args = process.argv.slice(2)) {
  // Cheap CLOSED check precedes files, budget, profile, interpreter and child creation.
  need(ADMISSION !== null, 'case-admission-unavailable'); const selection = ADMISSION;
  need(process.platform === 'darwin', 'supported-mac-required'); const input = parse(args);
  const raw = readOwned(input.file); need(hash(raw) === input.digest, 'review-digest'); const review = JSON.parse(raw);
  need(review.schema === 2 && review.operation === 'take_mv3_stock_once' && review.source_sha256 === selection.childSha256, 'fixed-review-kind');
  need(hash(readOwned(CHILD)) === selection.childSha256, 'fixed-child-source');
  const caseValue = JSON.parse(reference(review.case_export));
  need(caseValue.clientSourceCommit40 === selection.clientSourceCommit40 && same(caseValue.source, selection.source) && caseValue.case32 === selection.case32
    && caseValue.campaign32 === selection.campaign32 && caseValue.allocationDigest32 === selection.allocationDigest32, 'selected-case-source');
  const checkpointPath = review.campaign_checkpoint.path; need(path.basename(checkpointPath) === 'checkpoint.json', 'fixed-checkpoint');
  const binding = { reviewPath: input.file, reviewDigest: input.digest, allocation: reference(review.allocation),
    refs: [review.case_export, review.allocation, review.campaign_checkpoint, review.campaign_snapshot, ...Object.values(review.sources)] };
  let owner, primary, caught = false, value; const cleanup = [];
  try { owner = MainnetCampaignBudget.open(path.dirname(checkpointPath), review.budget_scope.campaign); ownBoundary(review, caseValue, binding, owner); value = await runOwnedStockChild(selection, review, caseValue, binding, owner); }
  catch (error) { caught = true; primary = error; }
  if (owner) try { owner.close(); } catch (error) { cleanup.push(error); }
  if (caught || cleanup.length) throw new AggregateError([...(caught ? [primary] : []), ...cleanup], 'Fixed stock owner retired');
  return value;
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().then(value => process.stdout.write(JSON.stringify(value) + '\n'), error => { process.stderr.write(JSON.stringify({ ok: false, cause: stockOperatorCause(error), financialAuthority: false }) + '\n'); process.exitCode = 1; });
}
