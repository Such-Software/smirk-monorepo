/** Public cumulative budget evidence only. No broadcast, release or funding authority.
 * Checkpoints require a quiescent owner-controlled POSIX directory. A copied or
 * rolled-back directory is not fenced; a sender needs independent durable intent
 * reconciliation. The financial lane remains closed until that integration exists.
 */
import fs from 'node:fs';
import path from 'node:path';

const C = fs.constants;
const LIMIT = 256 * 1024;
const MAX_ATOMIC = (1n << 64n) - 1n;
const CONSTRUCT = Symbol('MainnetCampaignBudget');
const CHECKPOINT = 'checkpoint.json';
const LEASE = 'writer.lock';
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const ATOMIC = /^(0|[1-9][0-9]{0,19})$/;

export class MainnetBudgetError extends Error {
  constructor(code) { super(code); this.name = 'MainnetBudgetError'; this.code = code; }
}
function refuse(code) { throw new MainnetBudgetError(code); }
function exact(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
      || Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) refuse('invalid_public_record');
}
function identifier(value) {
  if (typeof value !== 'string' || !ID.test(value)) refuse('invalid_public_identifier');
  return value;
}
function atomic(value, positive = false) {
  if (typeof value !== 'string' || !ATOMIC.test(value)) refuse('invalid_atomic_amount');
  const number = BigInt(value);
  if (number > MAX_ATOMIC || (positive && number === 0n)) refuse('atomic_amount_out_of_range');
  return value;
}
function add(a, b) {
  const result = a + b;
  if (result > MAX_ATOMIC) refuse('atomic_sum_out_of_range');
  return result;
}
function campaign(value) {
  exact(value, ['campaignId', 'reviewDigest', 'network', 'caps']);
  const assets=Object.hasOwn(value.caps??{},'BTC')?['BTC','XMR']:['LTC','WOW'];
  exact(value.caps, assets);
  if (value.network !== 'mainnet') refuse('mainnet_scope_required');
  if (typeof value.reviewDigest !== 'string' || !DIGEST.test(value.reviewDigest)) refuse('invalid_review_digest');
  return { campaignId: identifier(value.campaignId), reviewDigest: value.reviewDigest,
    network: 'mainnet', caps: Object.fromEntries(assets.map(asset=>[asset,atomic(value.caps[asset],true)])) };
}
function intent(value) {
  exact(value, ['intentId', 'caseId', 'asset', 'amount', 'maxSourceFee', 'sourceWalletScope', 'backend', 'targetIdentity']);
  if (!['LTC', 'WOW','BTC','XMR'].includes(value.asset)) refuse('unsupported_budget_asset');
  const result = { intentId: identifier(value.intentId), caseId: identifier(value.caseId), asset: value.asset,
    amount: atomic(value.amount, true), maxSourceFee: atomic(value.maxSourceFee),
    sourceWalletScope: identifier(value.sourceWalletScope), backend: identifier(value.backend), targetIdentity: identifier(value.targetIdentity) };
  add(BigInt(result.amount), BigInt(result.maxSourceFee));
  return result;
}
function transaction(value) {
  if (typeof value !== 'string' || !DIGEST.test(value)) refuse('invalid_reported_transaction_id');
  return value;
}
function encode(value) { return `${JSON.stringify(value)}\n`; }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function totals(state) {
  const assets=Object.keys(state.campaign.caps),result=Object.fromEntries(assets.map(asset=>[asset,0n]));
  for (const record of state.reservations) {
    if(!Object.hasOwn(result,record.intent.asset))refuse('asset_outside_campaign_pair');
    result[record.intent.asset] = add(result[record.intent.asset], add(BigInt(record.intent.amount), BigInt(record.intent.maxSourceFee)));
  }
  for (const asset of assets) {
    if (result[asset] > BigInt(state.campaign.caps[asset])) refuse('campaign_cap_exceeded');
  }
  return Object.fromEntries(assets.map(asset=>[asset,result[asset].toString()]));
}
function checkpointState(value, expected) {
  exact(value, ['version', 'campaign', 'reservations']);
  if (value.version !== 1 || !Array.isArray(value.reservations)) refuse('checkpoint_schema_mismatch');
  const state = { version: 1, campaign: campaign(value.campaign), reservations: [] };
  if (encode(state.campaign) !== encode(expected)) refuse('campaign_scope_mismatch');
  const seen = new Set();
  for (const record of value.reservations) {
    exact(record, ['intent', 'reportedTransactionId']);
    const item = { intent: intent(record.intent), reportedTransactionId: record.reportedTransactionId === null ? null : transaction(record.reportedTransactionId) };
    if (seen.has(item.intent.intentId)) refuse('duplicate_intent_id');
    seen.add(item.intent.intentId); state.reservations.push(item);
  }
  totals(state);
  return state;
}
function decode(bytes, expected) {
  if (bytes.length > LIMIT) refuse('checkpoint_too_large');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { refuse('checkpoint_invalid_json'); }
  const state = checkpointState(value, expected);
  // Comparing bytes refuses duplicate JSON keys, noncanonical numbers, unknown
  // fields, trailing material and alternate encodings rather than normalizing them.
  if (!bytes.equals(Buffer.from(encode(state)))) refuse('checkpoint_noncanonical');
  return state;
}
/** Accounting comparison only. The fixed caller reads the approved baseline
 * bytes and supplies a snapshot from its actual live owned budget. Neither a
 * transaction label nor this result proves settlement or releases any charge. */
export function verifyCampaignBaseline(snapshot,baseline,oldCampaignIntentIds){
  const keys=['version','campaign','reservations','cumulativeReserved','sendPermission','chainConfirmation'];
  const checked=value=>{
    exact(value,keys);
    if(value.sendPermission!==false||value.chainConfirmation!=='unknown')refuse('baseline_not_accounting_only');
    const selected=campaign(value.campaign);
    const state=checkpointState({version:value.version,campaign:selected,reservations:value.reservations},selected);
    if(Buffer.byteLength(encode(state))>LIMIT)refuse('checkpoint_too_large');
    const sum=totals(state);
    exact(value.cumulativeReserved,Object.keys(selected.caps));
    for(const asset of Object.keys(selected.caps))if(atomic(value.cumulativeReserved[asset])!==sum[asset])refuse('baseline_totals_mismatch');
    return {state,sum};
  };
  const actual=checked(snapshot),prior=checked(baseline);
  if(encode(actual.state.campaign)!==encode(prior.state.campaign))refuse('baseline_campaign_mismatch');
  if(!Array.isArray(oldCampaignIntentIds)||oldCampaignIntentIds.length>256||new Set(oldCampaignIntentIds).size!==oldCampaignIntentIds.length)refuse('baseline_old_intent_scope');
  for(const id of oldCampaignIntentIds){identifier(id);if(!prior.state.reservations.some(row=>row.intent.intentId===id))refuse('baseline_old_intent_missing');}
  for(const original of prior.state.reservations){const current=actual.state.reservations.find(row=>row.intent.intentId===original.intent.intentId);
    if(!current||encode(current)!==encode(original))refuse('baseline_original_charge_changed');}
  for(const asset of Object.keys(prior.sum))if(BigInt(actual.sum[asset])<BigInt(prior.sum[asset]))refuse('baseline_charge_total_decreased');
  return Object.freeze({originalChargesRetained:true,originalIntentIds:Object.freeze(prior.state.reservations.map(row=>row.intent.intentId)),liabilitiesReconciled:false,reservationsReleased:false,financialAuthority:false,sendPermission:false,chainConfirmation:'unknown'});
}
function errorCode(error) {
  if (error instanceof MainnetBudgetError) return error;
  const known = { ENOENT: 'storage_path_missing', EACCES: 'storage_access_denied', EPERM: 'storage_operation_denied',
    ENOSPC: 'storage_disk_full', EIO: 'storage_io_error', EEXIST: 'storage_path_exists', ELOOP: 'storage_symlink_refused',
    ENOTDIR: 'storage_not_directory', EROFS: 'storage_read_only', EMFILE: 'storage_descriptor_limit', ENFILE: 'storage_system_descriptor_limit' };
  return new MainnetBudgetError(known[error?.code] ?? 'storage_operation_failed');
}
function sameNode(a, b) { return a.dev === b.dev && a.ino === b.ino; }
function safePath(directory) {
  if (process.platform === 'win32' || typeof process.getuid !== 'function') refuse('posix_filesystem_required');
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || /[\x00-\x1f\x7f]/.test(directory)
      || path.resolve(directory) !== directory || directory === path.parse(directory).root) refuse('absolute_canonical_directory_required');
  let part = path.parse(directory).root;
  const components = directory.slice(part.length).split('/');
  for (const component of components.slice(0, -1)) {
    part = path.join(part, component);
    const stat = fs.lstatSync(part);
    if (stat.isSymbolicLink() || !stat.isDirectory()) refuse('unsafe_directory_ancestor');
    if (![0, process.getuid()].includes(stat.uid)) refuse('foreign_directory_ancestor');
    const stickyRoot = stat.uid === 0 && (stat.mode & 0o1000) !== 0;
    if ((stat.mode & 0o022) !== 0 && !stickyRoot) refuse('writable_directory_ancestor');
  }
  return directory;
}
function safeDirectory(stat) {
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o700) refuse('unsafe_campaign_directory');
}
function safeFile(stat) {
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o7777) !== 0o600) refuse('unsafe_campaign_file');
}

/** An exclusive process lease with no automatic stale-lock recovery. */
export class MainnetCampaignBudget {
  #directory; #directoryFd; #directoryStat; #leaseFd; #leaseStat;
  #state; #bytes; #checkpointStat; #closed = false; #counter = 0;
  constructor(token) { if (token !== CONSTRUCT) refuse('use_explicit_create_or_open'); }
  static create(directory, scope) { return this.#acquire(directory, scope, true); }
  static open(directory, scope) { return this.#acquire(directory, scope, false); }
  static #acquire(directory, scope, create) {
    const expected = campaign(scope);
    const ledger = new MainnetCampaignBudget(CONSTRUCT);
    try {
      ledger.#directory = safePath(directory);
      if (create) {
        fs.mkdirSync(directory, { mode: 0o700 });
        const parent = fs.openSync(path.dirname(directory), C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
        try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
      }
      ledger.#directoryStat = fs.lstatSync(directory); safeDirectory(ledger.#directoryStat);
      ledger.#directoryFd = fs.openSync(directory, C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
      if (!sameNode(ledger.#directoryStat, fs.fstatSync(ledger.#directoryFd))) refuse('campaign_directory_changed');
      // Creation never adopts a preexisting path. Opening never creates a checkpoint.
      ledger.#checkDirectory();
      try { ledger.#leaseFd = fs.openSync(ledger.#name(LEASE), C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW, 0o600); }
      catch (error) { if (error?.code === 'EEXIST') refuse('campaign_writer_lease_held'); throw error; }
      ledger.#leaseStat = fs.fstatSync(ledger.#leaseFd); safeFile(ledger.#leaseStat);
      fs.writeFileSync(ledger.#leaseFd, encode({ version: 1, pid: process.pid })); fs.fsyncSync(ledger.#leaseFd); fs.fsyncSync(ledger.#directoryFd);
      ledger.#checkDirectory(); ledger.#checkLease();
      if (create) {
        ledger.#state = { version: 1, campaign: expected, reservations: [] };
        ledger.#persist(true);
      } else {
        ledger.#checkSurface();
        const loaded = ledger.#read(); ledger.#state = decode(loaded.bytes, expected);
        ledger.#bytes = loaded.bytes; ledger.#checkpointStat = loaded.stat;
      }
      return ledger;
    } catch (error) { ledger.#shutdown(); throw errorCode(error); }
  }
  #name(name) { return path.join(this.#directory, name); }
  #checkDirectory() {
    safePath(this.#directory);
    const stat = fs.lstatSync(this.#directory); safeDirectory(stat);
    if (!sameNode(stat, this.#directoryStat) || !sameNode(stat, fs.fstatSync(this.#directoryFd))) refuse('campaign_directory_changed');
  }
  #checkLease() {
    const stat = fs.lstatSync(this.#name(LEASE)); safeFile(stat);
    if (!sameNode(stat, this.#leaseStat) || !sameNode(stat, fs.fstatSync(this.#leaseFd))) refuse('campaign_lease_changed');
  }
  #checkSurface() {
    this.#checkDirectory();
    if (fs.readdirSync(this.#directory).some(name => ![CHECKPOINT, LEASE].includes(name))) refuse('campaign_storage_recovery_required');
  }
  #read() {
    this.#checkDirectory(); this.#checkLease();
    const file = this.#name(CHECKPOINT); const before = fs.lstatSync(file); safeFile(before);
    if (before.size > LIMIT) refuse('checkpoint_too_large');
    const fd = fs.openSync(file, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd); safeFile(stat);
      if (!sameNode(before, stat) || stat.size > LIMIT) refuse('checkpoint_changed');
      const buffer = Buffer.alloc(LIMIT + 1); let size = 0;
      while (size < buffer.length) { const count = fs.readSync(fd, buffer, size, buffer.length - size, null); if (!count) break; size += count; }
      const after = fs.fstatSync(fd);
      if (size > LIMIT) refuse('checkpoint_too_large');
      if (size !== stat.size || stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs
          || !sameNode(after, fs.lstatSync(file))) refuse('checkpoint_changed');
      return { bytes: buffer.subarray(0, size), stat: after };
    } finally { fs.closeSync(fd); }
  }
  #verifyCurrent() {
    const current = this.#read();
    if (!sameNode(current.stat, this.#checkpointStat) || !current.bytes.equals(this.#bytes)) refuse('checkpoint_changed_outside_lease');
  }
  #persist(initial = false) {
    const bytes = Buffer.from(encode(this.#state)); if (bytes.length > LIMIT) refuse('checkpoint_too_large');
    this.#checkDirectory(); this.#checkLease();
    if (!initial) this.#verifyCurrent();
    const temporary = this.#name(`pending-${process.pid}-${++this.#counter}`);
    let fd;
    try {
      fd = fs.openSync(temporary, C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW, 0o600);
      safeFile(fs.fstatSync(fd)); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd);
      const written = fs.fstatSync(fd); fs.closeSync(fd); fd = undefined;
      this.#checkDirectory(); this.#checkLease();
      const candidate = fs.lstatSync(temporary); safeFile(candidate);
      if (!sameNode(written, candidate)) refuse('temporary_checkpoint_changed');
      if (initial) {
        // link is exclusive and cannot overwrite an unexpected checkpoint.
        fs.linkSync(temporary, this.#name(CHECKPOINT)); fs.unlinkSync(temporary);
      } else {
        this.#verifyCurrent(); fs.renameSync(temporary, this.#name(CHECKPOINT));
      }
      fs.fsyncSync(this.#directoryFd);
      const current = this.#read();
      if (!current.bytes.equals(bytes)) refuse('checkpoint_write_mismatch');
      this.#bytes = current.bytes; this.#checkpointStat = current.stat;
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
      // Failed writes leave their candidate file as evidence, with no acknowledgement.
    }
  }
  #operate(operation) {
    if (this.#closed) refuse('campaign_writer_closed');
    try { this.#checkSurface(); this.#verifyCurrent(); return operation(); }
    catch (error) {
      // Revoke operations immediately, but keep the real lease until the owner
      // explicitly retires its work. A storage fault cannot prove child exit.
      this.#closed = true; throw errorCode(error);
    }
  }
  #public(record, status) {
    return { status, reservationPersisted: true, reconciliationRequired: status === 'reconcile_only',
      sendPermission: false, budgetEvidenceOnly: true, chainConfirmation: 'unknown',
      reservation: clone(record), cumulativeReserved: totals(this.#state) };
  }
  reserve(value) {
    const requested = intent(value);
    if (this.#closed) refuse('campaign_writer_closed');
    const existing = this.#state.reservations.find(record => record.intent.intentId === requested.intentId);
    if (existing && encode(existing.intent) !== encode(requested)) refuse('immutable_intent_conflict');
    const candidate = { intent: requested, reportedTransactionId: null };
    // Caller refusals do not close the writer; unexpected storage failures do.
    if (!existing) totals({ ...this.#state, reservations: [...this.#state.reservations, candidate] });
    return this.#operate(() => {
      if (existing) return this.#public(existing, 'reconcile_only');
      this.#state = { ...this.#state, reservations: [...this.#state.reservations, candidate] };
      this.#persist(); return this.#public(candidate, 'reserved');
    });
  }
  /** Atomic accounting only. Existing rows always require reconciliation. */
  reserveBatch(values) {
    if (!Array.isArray(values) || Object.getPrototypeOf(values) !== Array.prototype) refuse('invalid_batch');
    const descriptors = Object.getOwnPropertyDescriptors(values);
    const length = descriptors.length?.value;
    if (!Number.isSafeInteger(length) || length < 1 || length > 8
        || Reflect.ownKeys(descriptors).length !== length + 1
        || Array.from({ length }, (_, index) => String(index)).some(key => !Object.hasOwn(descriptors[key] ?? {}, 'value'))) refuse('invalid_batch');
    const requested = Array.from({ length }, (_, index) => {
      const value = descriptors[String(index)].value;
      const keys = ['intentId', 'caseId', 'asset', 'amount', 'maxSourceFee', 'sourceWalletScope', 'backend', 'targetIdentity'];
      if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) refuse('invalid_public_record');
      const fields = Object.getOwnPropertyDescriptors(value);
      if (Reflect.ownKeys(fields).length !== keys.length || keys.some(key => !Object.hasOwn(fields[key] ?? {}, 'value'))) refuse('invalid_public_record');
      return intent(Object.fromEntries(keys.map(key => [key, fields[key].value])));
    });
    if (new Set(requested.map(row => row.intentId)).size !== length) refuse('duplicate_intent_id');
    if (this.#closed) refuse('campaign_writer_closed');
    const existing = requested.map(row => this.#state.reservations.find(record => record.intent.intentId === row.intentId));
    if (existing.some((record, index) => record && encode(record.intent) !== encode(requested[index]))) refuse('immutable_intent_conflict');
    if (existing.some(Boolean) && !existing.every(Boolean)) refuse('batch_partial_reservation');
    const candidates = requested.map(row => ({ intent: row, reportedTransactionId: null }));
    const state = { ...this.#state, reservations: [...this.#state.reservations, ...candidates] };
    if (!existing.some(Boolean)) {
      totals(state);
      if (Buffer.byteLength(encode(state)) > LIMIT) refuse('checkpoint_too_large');
    }
    return this.#operate(() => {
      const status = existing.every(Boolean) ? 'reconcile_only' : 'reserved';
      if (status === 'reserved') { this.#state = state; this.#persist(); }
      return { status, reservationPersisted: true, reconciliationRequired: status === 'reconcile_only',
        sendPermission: false, budgetEvidenceOnly: true, chainConfirmation: 'unknown',
        reservations: clone(status === 'reserved' ? candidates : existing), cumulativeReserved: totals(this.#state) };
    });
  }
  recordReportedTransaction(intentId, txid) {
    identifier(intentId); transaction(txid);
    if (this.#closed) refuse('campaign_writer_closed');
    const existing = this.#state.reservations.find(record => record.intent.intentId === intentId);
    if (!existing) refuse('unknown_intent_id');
    if (existing.reportedTransactionId !== null && existing.reportedTransactionId !== txid) refuse('reported_transaction_conflict');
    return this.#operate(() => {
      if (existing.reportedTransactionId === null) {
        this.#state = { ...this.#state, reservations: this.#state.reservations.map(record => record === existing ? { ...record, reportedTransactionId: txid } : record) };
        this.#persist();
      }
      return this.#public(this.#state.reservations.find(record => record.intent.intentId === intentId), 'reconcile_only');
    });
  }
  snapshot() { return this.#operate(() => ({ ...clone(this.#state), cumulativeReserved: totals(this.#state), sendPermission: false, chainConfirmation: 'unknown' })); }
  #shutdown() {
    this.#closed = true;
    let failure;
    // Never remove a replaced, linked, or foreign lease. A crash/stale lease needs
    // separately reviewed recovery; missing state never becomes a fresh campaign.
    if (this.#leaseFd !== undefined) {
      try { this.#checkDirectory(); this.#checkLease(); fs.unlinkSync(this.#name(LEASE)); fs.fsyncSync(this.#directoryFd); } catch (error) { failure = error; }
      try { fs.closeSync(this.#leaseFd); } catch (error) { failure ??= error; } this.#leaseFd = undefined;
    }
    if (this.#directoryFd !== undefined) { try { fs.closeSync(this.#directoryFd); } catch (error) { failure ??= error; } this.#directoryFd = undefined; }
    return failure;
  }
  close() { const failure = this.#shutdown(); if (failure) throw errorCode(failure); }
}
