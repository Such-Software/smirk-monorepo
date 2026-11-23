import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { MainnetCampaignBudget as Budget, MainnetBudgetError,verifyCampaignBaseline } from './basicswap-mainnet-budget.mjs';

const scope = () => ({ campaignId: 'public-campaign', reviewDigest: 'a'.repeat(64), network: 'mainnet', caps: { LTC: '9000', WOW: '70000' } });
const intent = (overrides = {}) => ({ intentId: 'public-intent', caseId: 'public-case', asset: 'LTC', amount: '1000', maxSourceFee: '90',
  sourceWalletScope: 'operator-wallet-logical-name', backend: 'reviewed-backend', targetIdentity: 'public-target-identity', ...overrides });
const txid = 'b'.repeat(64);
const owned = new WeakMap();
function fixture(t) {
  const parent = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), 'smirk-budget-test-'));
  t.after(() => { for (const ledger of owned.get(t) ?? []) ledger.close(); fs.rmSync(parent, { recursive: true, force: true }); });
  return path.join(parent, 'campaign');
}
function owns(t, ledger) { const list = owned.get(t) ?? []; list.push(ledger); owned.set(t, list); return ledger; }
function refusal(call, code) {
  assert.throws(call, error => error instanceof MainnetBudgetError && (code === undefined || error.code === code));
}
function edit(directory, change) {
  const file = path.join(directory, 'checkpoint.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8')); change(data);
  fs.writeFileSync(file, `${JSON.stringify(data)}\n`);
}

test('amount plus the full source fee is cumulative in each independent asset cap', t => {
  const ledger = owns(t, Budget.create(fixture(t), scope()));
  const first = ledger.reserve(intent({ amount: '8910' }));
  assert.equal(first.cumulativeReserved.LTC, scope().caps.LTC);
  assert.equal(first.cumulativeReserved.WOW, '0');
  assert.equal(first.sendPermission, false);
  assert.equal(first.chainConfirmation, 'unknown');
  refusal(() => ledger.reserve(intent({ intentId: 'excess-ltc', amount: '1', maxSourceFee: '0' })), 'campaign_cap_exceeded');
  ledger.reserve(intent({ intentId: 'wow-case', asset: 'WOW', amount: '69000', maxSourceFee: '1000' }));
  refusal(() => ledger.reserve(intent({ intentId: 'excess-wow', asset: 'WOW', amount: '1' })), 'campaign_cap_exceeded');
  assert.deepEqual(ledger.snapshot().cumulativeReserved, scope().caps);
  for (const method of ['clear', 'release', 'refund', 'finish', 'broadcast']) assert.equal(typeof ledger[method], 'undefined');
  first.reservation.intent.amount = '1';
  assert.deepEqual(ledger.snapshot().cumulativeReserved, scope().caps);
});

test('restart retains the entire reservation and duplicate intents require reconciliation', t => {
  const directory = fixture(t); let ledger = Budget.create(directory, scope());
  assert.equal(ledger.reserve(intent()).status, 'reserved'); ledger.close();
  ledger = owns(t, Budget.open(directory, scope()));
  const retried = ledger.reserve(intent());
  assert.equal(retried.status, 'reconcile_only'); assert.equal(retried.reconciliationRequired, true);
  assert.equal(retried.sendPermission, false); assert.equal(retried.reservation.reportedTransactionId, null);
  assert.equal(retried.cumulativeReserved.LTC, '1090');
  for (const [field, value] of Object.entries({ caseId: 'other-case', asset: 'WOW', amount: '1001', maxSourceFee: '91',
    sourceWalletScope: 'other-wallet', backend: 'other-backend', targetIdentity: 'other-target' })) {
    refusal(() => ledger.reserve(intent({ [field]: value })), 'immutable_intent_conflict');
  }
  assert.equal(ledger.reserve(intent()).sendPermission, false);
});

test('reported public txids are immutable observations and never credits or confirmation', t => {
  const directory = fixture(t); let ledger = Budget.create(directory, scope()); ledger.reserve(intent());
  const report = ledger.recordReportedTransaction(intent().intentId, txid);
  assert.equal(report.reservation.reportedTransactionId, txid); assert.equal(report.chainConfirmation, 'unknown');
  assert.equal(report.sendPermission, false); assert.equal(report.status, 'reconcile_only');
  refusal(() => ledger.recordReportedTransaction('unknown-intent', txid), 'unknown_intent_id');
  refusal(() => ledger.recordReportedTransaction(intent().intentId, 'c'.repeat(64)), 'reported_transaction_conflict');
  refusal(() => ledger.recordReportedTransaction(intent().intentId, { txid }));
  assert.deepEqual(ledger.recordReportedTransaction(intent().intentId, txid), report);
  ledger.close(); ledger = owns(t, Budget.open(directory, scope()));
  assert.equal(ledger.snapshot().reservations[0].reportedTransactionId, txid);
  assert.equal(ledger.snapshot().cumulativeReserved.LTC, '1090');
});

test('atomic input admission rejects numeric coercions, overflows and unsupported assets', t => {
  const directory = fixture(t); const ledger = owns(t, Budget.create(directory, scope()));
  for (const value of [1, 1n, 1.5, NaN, null, '', '00', '01', '+1', '-1', '1.0', '1e3', ' 1', '18446744073709551616']) {
    refusal(() => ledger.reserve(intent({ amount: value })));
    refusal(() => ledger.reserve(intent({ maxSourceFee: value })));
  }
  refusal(() => ledger.reserve(intent({ amount: '0' })));
  refusal(() => ledger.reserve(intent({ asset: 'OTHER' })), 'unsupported_budget_asset');
  refusal(() => ledger.reserve(intent({ backend: 'https://public.invalid/' })));
  refusal(() => ledger.reserve({ ...intent(), credential: 'not-an-admitted-field' }));
  const upper = scope(); upper.caps.LTC = '18446744073709551615';
  const other = owns(t, Budget.create(path.join(path.dirname(directory), 'upper'), upper));
  refusal(() => other.reserve(intent({ amount: upper.caps.LTC, maxSourceFee: '1' })), 'atomic_sum_out_of_range');
  assert.equal(other.reserve(intent({ amount: upper.caps.LTC, maxSourceFee: '0' })).cumulativeReserved.LTC, upper.caps.LTC);
  assert.equal(ledger.reserve(intent({ maxSourceFee: '0' })).cumulativeReserved.LTC, '1000');
});

test('opening requires the exact retained campaign, digest, network and caps', t => {
  const directory = fixture(t); const ledger = Budget.create(directory, scope()); ledger.reserve(intent()); ledger.close();
  for (const changed of [{ ...scope(), campaignId: 'foreign-campaign' }, { ...scope(), reviewDigest: 'c'.repeat(64) },
    { ...scope(), caps: { ...scope().caps, LTC: '9001' } }, { ...scope(), caps: { ...scope().caps, WOW: '70001' } },
    { ...scope(), network: 'testnet' }]) refusal(() => Budget.open(directory, changed));
  assert.equal(owns(t, Budget.open(directory, scope())).snapshot().cumulativeReserved.LTC, '1090');
});

test('creation is explicit and never adopts or resets an existing directory', t => {
  const directory = fixture(t);
  refusal(() => Budget.open(directory, scope()), 'storage_path_missing'); assert.equal(fs.existsSync(directory), false);
  fs.mkdirSync(directory, { mode: 0o700 }); fs.writeFileSync(path.join(directory, 'public-sibling'), 'preserved');
  refusal(() => Budget.create(directory, scope()), 'storage_path_exists');
  assert.equal(fs.readFileSync(path.join(directory, 'public-sibling'), 'utf8'), 'preserved');
  refusal(() => Budget.open(directory, scope()), 'campaign_storage_recovery_required');
});

test('missing or unreadable retained checkpoint never becomes an empty campaign', t => {
  const directory = fixture(t); Budget.create(directory, scope()).close();
  fs.unlinkSync(path.join(directory, 'checkpoint.json'));
  refusal(() => Budget.open(directory, scope()), 'storage_path_missing');
  assert.equal(fs.existsSync(path.join(directory, 'checkpoint.json')), false);
  assert.equal(fs.existsSync(path.join(directory, 'writer.lock')), false);
  const other = path.join(path.dirname(directory), 'unreadable'); Budget.create(other, scope()).close();
  fs.chmodSync(path.join(other, 'checkpoint.json'), 0o000);
  refusal(() => Budget.open(other, scope()), 'unsafe_campaign_file');
});

test('paths, ownership modes, symlinks and linked checkpoints are refused', t => {
  const directory = fixture(t); Budget.create(directory, scope()).close();
  const parent = path.dirname(directory); const alias = path.join(parent, 'alias'); fs.symlinkSync(directory, alias);
  refusal(() => Budget.open(alias, scope())); refusal(() => Budget.create(path.join(alias, 'nested'), scope()));
  for (const bad of [directory + '/', 'relative-campaign', directory + '\n']) {
    refusal(() => Budget.open(bad, scope()));
  }
  refusal(() => Budget.open(`${parent}/../${path.basename(parent)}/campaign`, scope()));
  const checkpoint = path.join(directory, 'checkpoint.json'); const retained = path.join(parent, 'retained');
  fs.renameSync(checkpoint, retained); fs.symlinkSync(retained, checkpoint); refusal(() => Budget.open(directory, scope()));
  fs.unlinkSync(checkpoint); fs.linkSync(retained, checkpoint); refusal(() => Budget.open(directory, scope()), 'unsafe_campaign_file');
  fs.unlinkSync(checkpoint); fs.renameSync(retained, checkpoint);
  fs.chmodSync(checkpoint, 0o640); refusal(() => Budget.open(directory, scope()), 'unsafe_campaign_file'); fs.chmodSync(checkpoint, 0o600);
  fs.chmodSync(directory, 0o750); refusal(() => Budget.open(directory, scope()), 'unsafe_campaign_directory'); fs.chmodSync(directory, 0o700);
  const ledger = owns(t, Budget.open(directory, scope()));
  assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  for (const name of ['checkpoint.json', 'writer.lock']) {
    const stat = fs.statSync(path.join(directory, name)); assert.equal(stat.mode & 0o777, 0o600); assert.equal(stat.nlink, 1);
  }
  assert.equal(ledger.snapshot().campaign.network, 'mainnet');
});

test('malformed, ambiguous and oversized retained records refuse rather than normalize', t => {
  const root = fixture(t); fs.mkdirSync(root, { mode: 0o700 });
  for (const [index, change] of [
    value => value.reservations.push(value.reservations[0]),
    value => { value.reservations[0].intent.amount = '0'; },
    value => { value.campaign.caps.LTC = '1'; },
    value => { value.reservations[0].privateField = 'unadmitted'; },
    value => { value.reservations[0].reportedTransactionId = 'not-a-txid'; },
    value => { value.version = 2; },
  ].entries()) {
    const directory = path.join(root, `malformed-${index}`); const ledger = Budget.create(directory, scope()); ledger.reserve(intent()); ledger.close();
    edit(directory, change); refusal(() => Budget.open(directory, scope()));
  }
  for (const [name, mutate] of [
    ['duplicate-key', text => text.replace('"version":1', '"version":1,"version":1')],
    ['trailing', text => text + '{}'], ['space', text => ' ' + text],
    ['oversize', () => ' '.repeat(300 * 1024)], ['invalid', () => '{'],
  ]) {
    const directory = path.join(root, name); Budget.create(directory, scope()).close();
    const file = path.join(directory, 'checkpoint.json'); fs.writeFileSync(file, mutate(fs.readFileSync(file, 'utf8')));
    refusal(() => Budget.open(directory, scope()));
  }
});

test('same-process exclusive lease and outside replacement close or refuse the writer', t => {
  const directory = fixture(t); const ledger = Budget.create(directory, scope());
  refusal(() => Budget.open(directory, scope()), 'campaign_writer_lease_held');
  ledger.reserve(intent());
  const file = path.join(directory, 'checkpoint.json'); const bytes = fs.readFileSync(file);
  fs.unlinkSync(file); fs.writeFileSync(file, bytes, { mode: 0o600 });
  refusal(() => ledger.snapshot(), 'checkpoint_changed_outside_lease');
  refusal(() => ledger.reserve(intent()), 'campaign_writer_closed');
  // Storage refusal is not evidence that dependent work has retired.
  refusal(() => Budget.open(directory, scope()), 'campaign_writer_lease_held');
  ledger.close();
  // This intact public checkpoint can be reopened only with the exact scope.
  assert.equal(owns(t, Budget.open(directory, scope())).reserve(intent()).status, 'reconcile_only');
});

test('close never unlinks a replaced or linked foreign lease', t => {
  const directory = fixture(t); const ledger = Budget.create(directory, scope()); const lease = path.join(directory, 'writer.lock');
  fs.unlinkSync(lease); fs.writeFileSync(lease, 'replacement-public-lease', { mode: 0o600 });
  refusal(() => ledger.close(), 'campaign_lease_changed');
  assert.equal(fs.readFileSync(lease, 'utf8'), 'replacement-public-lease');
  refusal(() => Budget.open(directory, scope()), 'campaign_writer_lease_held');
});

function child(directory, abandon = false) {
  const module = new URL('./basicswap-mainnet-budget.mjs', import.meta.url).href;
  const code = `import {MainnetCampaignBudget as B} from ${JSON.stringify(module)};
    try { const ledger=B.open(${JSON.stringify(directory)},${JSON.stringify(scope())});
      process.stdout.write('held\\n');
      ${abandon ? 'process.exit(0);' : "process.stdin.once('data',()=>{ledger.close();process.exit(0)});setTimeout(()=>process.exit(3),5000).unref();"}
    } catch(error) { process.stdout.write(error.code==='campaign_writer_lease_held'?'lease_refused\\n':'unexpected_refusal\\n');process.exit(error.code==='campaign_writer_lease_held'?0:2); }`;
  const processChild = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['pipe', 'pipe', 'ignore'] });
  const exit = once(processChild, 'exit');
  const line = new Promise((resolve, reject) => {
    let text = ''; processChild.stdout.on('data', data => { text += data; if (text.length > 128) reject(new Error('oversized_child_status')); if (text.includes('\n')) resolve(text.trim()); });
    processChild.on('error', reject); processChild.on('exit', () => { if (!text) reject(new Error('missing_child_status')); });
  });
  return { process: processChild, line, exit };
}

test('concurrent processes cannot both acquire the checkpoint lease', async t => {
  const directory = fixture(t); Budget.create(directory, scope()).close();
  const left = child(directory); const right = child(directory);
  t.after(() => { left.process.kill(); right.process.kill(); });
  const statuses = await Promise.all([left.line, right.line]);
  assert.ok(statuses.includes('held')); assert.ok(statuses.includes('lease_refused'));
  const runners = [left, right];
  // Refused children close stdin on exit; only the lease holder accepts a release.
  for (const [index, runner] of runners.entries()) {
    if (statuses[index] === 'lease_refused') assert.equal((await runner.exit)[0], 0);
  }
  for (const [index, runner] of runners.entries()) {
    if (statuses[index] === 'held') runner.process.stdin.end('close');
  }
  for (const runner of runners) assert.equal((await runner.exit)[0], 0);
  assert.equal(owns(t, Budget.open(directory, scope())).snapshot().sendPermission, false);
});

test('dead process leases never trigger pid-based automatic takeover', async t => {
  const directory = fixture(t); Budget.create(directory, scope()).close(); const runner = child(directory, true);
  assert.equal(await runner.line, 'held'); assert.equal((await runner.exit)[0], 0);
  refusal(() => Budget.open(directory, scope()), 'campaign_writer_lease_held');
});

test('reservation acknowledgement follows file fsync, atomic rename and directory fsync', t => {
  const directory = fixture(t); const ledger = owns(t, Budget.create(directory, scope())); const events = [];
  const sync = fs.fsyncSync; const rename = fs.renameSync;
  t.mock.method(fs, 'fsyncSync', fd => { events.push(fs.fstatSync(fd).isDirectory() ? 'directory_sync' : 'file_sync'); return sync(fd); });
  t.mock.method(fs, 'renameSync', (...args) => { events.push('rename'); return rename(...args); });
  const result = ledger.reserve(intent()); events.push('acknowledged');
  assert.ok(events.indexOf('file_sync') < events.indexOf('rename'));
  assert.ok(events.indexOf('rename') < events.indexOf('directory_sync'));
  assert.ok(events.indexOf('directory_sync') < events.indexOf('acknowledged'));
  assert.equal(result.reservationPersisted, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'checkpoint.json'), 'utf8')).reservations[0].intent.amount, intent().amount);
});

test('failed replacement never acknowledges and leaves the writer closed with recovery evidence', t => {
  const directory = fixture(t); const ledger = Budget.create(directory, scope());
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('PRIVATE_CANARY_MUST_NOT_ESCAPE'), { code: 'EIO' }); });
  assert.throws(() => ledger.reserve(intent()), error => error.code === 'storage_io_error' && !String(error).includes('PRIVATE_CANARY'));
  refusal(() => ledger.snapshot(), 'campaign_writer_closed');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'checkpoint.json'), 'utf8')).reservations, []);
  refusal(() => Budget.open(directory, scope()), 'campaign_writer_lease_held');
  ledger.close();
  refusal(() => Budget.open(directory, scope()), 'campaign_storage_recovery_required');
});

test('a failed directory flush after replacement remains reserved on restart and requires reconciliation', t => {
  const directory = fixture(t); const ledger = Budget.create(directory, scope()); const sync = fs.fsyncSync; let injected = false;
  t.mock.method(fs, 'fsyncSync', fd => {
    if (!injected && fs.fstatSync(fd).isDirectory()) { injected = true; throw Object.assign(new Error('private-canary'), { code: 'EIO' }); }
    return sync(fd);
  });
  refusal(() => ledger.reserve(intent()), 'storage_io_error'); assert.ok(injected);
  refusal(() => ledger.reserve(intent()), 'campaign_writer_closed');
  refusal(() => Budget.open(directory, scope()), 'campaign_writer_lease_held');
  ledger.close();
  const restored = owns(t, Budget.open(directory, scope())); const result = restored.reserve(intent());
  assert.equal(result.status, 'reconcile_only'); assert.equal(result.sendPermission, false);
  assert.equal(result.cumulativeReserved.LTC, '1090');
});

test('read errors close the writer and report a sanitized filesystem cause', t => {
  const ledger = Budget.create(fixture(t), scope());
  t.mock.method(fs, 'readSync', () => { throw Object.assign(new Error('private-canary'), { code: 'EACCES' }); });
  assert.throws(() => ledger.snapshot(), error => error.code === 'storage_access_denied' && !String(error).includes('private-canary'));
  refusal(() => ledger.snapshot(), 'campaign_writer_closed');
  ledger.close();
});

test('a hardlinked lease is retained and missing or foreign scope never creates state', t => {
  const directory = fixture(t); const ledger = Budget.create(directory, scope()); const lease = path.join(directory, 'writer.lock');
  const link = path.join(path.dirname(directory), 'linked-lease'); fs.linkSync(lease, link);
  refusal(() => ledger.close(), 'unsafe_campaign_file');
  assert.ok(fs.existsSync(lease)); assert.ok(fs.existsSync(link));
  refusal(() => Budget.open(directory, scope()), 'campaign_writer_lease_held');
  const foreign = path.join(path.dirname(directory), 'foreign');
  refusal(() => Budget.create(foreign, { ...scope(), network: 'testnet' }), 'mainnet_scope_required');
  assert.equal(fs.existsSync(foreign), false);
  refusal(() => new Budget()); refusal(() => new Budget(Budget));
});

test('batch reserves all rows with one replacement and reopens reconciliation-only', t => {
  const directory=fixture(t); let ledger=Budget.create(directory,scope());
  const rows=Array.from({length:8},(_,i)=>intent({intentId:`batch-${i}`,caseId:`case-${Math.floor(i/2)}`,asset:i%2?'WOW':'LTC',amount:'100',maxSourceFee:'0'}));
  let renames=0;const rename=fs.renameSync;t.mock.method(fs,'renameSync',(...args)=>{renames++;return rename(...args);});
  const result=ledger.reserveBatch(rows);assert.equal(result.status,'reserved');assert.equal(result.sendPermission,false);assert.equal(renames,1);
  assert.equal(result.reservations.length,8);ledger.close();ledger=owns(t,Budget.open(directory,scope()));
  const second=ledger.reserveBatch(rows);assert.equal(second.status,'reconcile_only');assert.equal(second.reconciliationRequired,true);assert.equal(renames,1);
  assert.deepEqual(ledger.snapshot().cumulativeReserved,{LTC:'400',WOW:'400'});
});

test('batch rejects partial, conflict, accessors, duplicates and caps before writes', t => {
  const directory=fixture(t);const ledger=owns(t,Budget.create(directory,scope()));const one=intent(),two=intent({intentId:'second'});
  ledger.reserve(one);const before=fs.readFileSync(path.join(directory,'checkpoint.json'));
  for(const input of [[one,two],[{...one,amount:'2'}],[two,two],[],Array(9).fill(two),[intent({amount:'9000'})]]) refusal(()=>ledger.reserveBatch(input));
  let invoked=false;const getter={...two};Object.defineProperty(getter,'amount',{enumerable:true,get(){invoked=true;return '1';}});
  refusal(()=>ledger.reserveBatch([getter]));assert.equal(invoked,false);
  assert.deepEqual(fs.readFileSync(path.join(directory,'checkpoint.json')),before);
  assert.equal(ledger.reserveBatch([one]).status,'reconcile_only');
});

for(const stage of ['rename','directory-sync','readback']) test(`batch ${stage} fault refuses and retains the lease`,t=>{
  const directory=fixture(t),ledger=Budget.create(directory,scope());const rows=[intent(),intent({intentId:'batch-wow',asset:'WOW'})];
  const fault=()=>{throw Object.assign(new Error('withheld'),{code:'EIO'});};
  if(stage==='rename')t.mock.method(fs,'renameSync',fault);
  if(stage==='directory-sync'){const sync=fs.fsyncSync;t.mock.method(fs,'fsyncSync',fd=>fs.fstatSync(fd).isDirectory()?fault():sync(fd));}
  if(stage==='readback'){const rename=fs.renameSync,read=fs.readSync;let replaced=false;t.mock.method(fs,'renameSync',(...args)=>{const result=rename(...args);replaced=true;return result;});t.mock.method(fs,'readSync',(...args)=>replaced?fault():read(...args));}
  refusal(()=>ledger.reserveBatch(rows),'storage_io_error');refusal(()=>ledger.snapshot(),'campaign_writer_closed');
  refusal(()=>Budget.open(directory,scope()),'campaign_writer_lease_held');t.mock.reset();ledger.close();
  const records=JSON.parse(fs.readFileSync(path.join(directory,'checkpoint.json'))).reservations;
  assert.equal(records.length,stage==='rename'?0:2);
});

test('batch checks checkpoint size before replacing bytes',t=>{
 const directory=fixture(t);let ledger=Budget.create(directory,scope());ledger.close();
 const long='x'.repeat(150),make=i=>intent({intentId:`row-${i}-${long}`,caseId:long,amount:'1',maxSourceFee:'0',sourceWalletScope:long,backend:long,targetIdentity:long});
 const state={version:1,campaign:scope(),reservations:[]};
 while(Buffer.byteLength(JSON.stringify(state)+'\n')<256*1024-2000)state.reservations.push({intent:make(state.reservations.length),reportedTransactionId:null});
 const file=path.join(directory,'checkpoint.json');fs.writeFileSync(file,JSON.stringify(state)+'\n',{mode:0o600});ledger=owns(t,Budget.open(directory,scope()));
 const before=fs.readFileSync(file),next=Array.from({length:8},(_,i)=>make(state.reservations.length+i));
 refusal(()=>ledger.reserveBatch(next),'checkpoint_too_large');assert.deepEqual(fs.readFileSync(file),before);
});


test('batch arithmetic overflow refuses before replacing bytes',t=>{
 const limit='18446744073709551615',sc=scope();sc.caps.LTC=limit;const directory=fixture(t),ledger=owns(t,Budget.create(directory,sc));
 const before=fs.readFileSync(path.join(directory,'checkpoint.json'));
 refusal(()=>ledger.reserveBatch([intent({amount:limit,maxSourceFee:'0'}),intent({intentId:'overflow',amount:'1',maxSourceFee:'0'})]),'atomic_sum_out_of_range');
 assert.deepEqual(fs.readFileSync(path.join(directory,'checkpoint.json')),before);
});

test('BTC/XMR uses an independent exact cap pair and retains unknown prior charges on restart',t=>{
 const selected={...scope(),campaignId:'public-btc-xmr-case',caps:{BTC:'200000',XMR:'2000000000'}},directory=fixture(t);
 let ledger=Budget.create(directory,selected);
 const old=intent({intentId:'old-btc-unknown',asset:'BTC',amount:'50000',maxSourceFee:'1000'});
 ledger.reserve(old);ledger.close();ledger=owns(t,Budget.open(directory,selected));
 const before=ledger.snapshot();assert.equal(before.cumulativeReserved.BTC,'51000');assert.equal(before.reservations[0].reportedTransactionId,null);
 ledger.reserve(intent({intentId:'new-btc',asset:'BTC',amount:'100000',maxSourceFee:'10000'}));
 ledger.reserve(intent({intentId:'new-xmr',asset:'XMR',amount:'1000000000',maxSourceFee:'100000000'}));
 const after=ledger.snapshot();assert.deepEqual(after.reservations[0],before.reservations[0]);assert.equal(after.cumulativeReserved.BTC,'161000');assert.equal(after.cumulativeReserved.XMR,'1100000000');
 assert.equal(after.sendPermission,false);assert.equal(after.chainConfirmation,'unknown');
 assert.equal(ledger.reserve(old).status,'reconcile_only');
 const bytes=fs.readFileSync(path.join(directory,'checkpoint.json'));
 refusal(()=>ledger.reserve(intent({intentId:'foreign-ltc',asset:'LTC'})),'asset_outside_campaign_pair');
 assert.deepEqual(fs.readFileSync(path.join(directory,'checkpoint.json')),bytes);
});
test('mixed and arbitrary campaign asset scopes refuse instead of relabeling an existing budget',t=>{
 for(const caps of [{BTC:'1',WOW:'1'},{LTC:'1',XMR:'1'},{BTC:'1',XMR:'1',LTC:'1',WOW:'1'},{ETH:'1',XMR:'1'}])refusal(()=>Budget.create(fixture(t),{...scope(),caps}));
 const directory=fixture(t),legacy=Budget.create(directory,scope());legacy.reserve(intent());legacy.close();const bytes=fs.readFileSync(path.join(directory,'checkpoint.json'));
 refusal(()=>Budget.open(directory,{...scope(),caps:{BTC:'9000',XMR:'70000'}}),'campaign_scope_mismatch');assert.deepEqual(fs.readFileSync(path.join(directory,'checkpoint.json')),bytes);
});

test('actual owned budget baseline retains every old charge without inventing reconciliation',t=>{
 const book=owns(t,Budget.create(fixture(t),scope()));book.reserve(intent({intentId:'old-unknown'}));const baseline=book.snapshot();book.reserve(intent({intentId:'new-case'}));const actual=book.snapshot(),result=verifyCampaignBaseline(actual,baseline,['old-unknown']);
 assert.equal(result.originalChargesRetained,true);assert.equal(result.liabilitiesReconciled,false);assert.equal(result.reservationsReleased,false);assert.equal(result.financialAuthority,false);
 for(const change of [v=>v.reservations.shift(),v=>v.reservations[0].intent.amount='1',v=>v.reservations[0].reportedTransactionId=txid,v=>v.cumulativeReserved.LTC='0',v=>v.campaign.reviewDigest='f'.repeat(64),v=>v.sendPermission=true]){const bad=structuredClone(actual);change(bad);refusal(()=>verifyCampaignBaseline(bad,baseline,['old-unknown']));}
 const sorted=value=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'
  ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,sorted(value[key])])):value;
 const stockEvidence=JSON.parse(JSON.stringify(sorted(baseline)));
 assert.notEqual(JSON.stringify(stockEvidence),JSON.stringify(baseline));
 assert.deepEqual(verifyCampaignBaseline(actual,stockEvidence,['old-unknown']),result);
 refusal(()=>verifyCampaignBaseline(actual,baseline,['unrecorded-old-intent']));assert.deepEqual(book.snapshot(),actual);
});
