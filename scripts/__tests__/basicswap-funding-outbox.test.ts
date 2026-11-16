/** Synthetic public fixtures only. No custody, signer, services or chain calls. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';
import { FundingOutbox, FundingOutboxError, fundingPolicySha256, type FundingOutboxPolicy, type FundingOutboxOptions } from '../basicswap-funding-outbox';
import { MainnetCampaignBudget as Budget } from '../../packages/e2e/fixtures/basicswap-mainnet-budget.mjs';
import { admitControlledSend, preparedSend, submitControlled, type PreparedSend } from '../../packages/extension/src/popup/send-broadcast-checkpoint';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i); // Published synthetic bytes, not owner custody.
const WIRE = Buffer.from('PUBLIC_SYNTHETIC_INERT_SIGNED_WIRE_CANARY').toString('hex');
const sha = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
function policy(): FundingOutboxPolicy {
  const walletFingerprint = 'a'.repeat(64), backendUrl = 'https://public.invalid/api';
  return { schema: 1, campaign: { campaignId: 'PUBLICcampaign', reviewDigest: 'b'.repeat(64), network: 'mainnet', caps: { LTC: '50000', WOW: '100000' } },
    walletFingerprint, backendUrl, saltHex: 'c'.repeat(64), operations: (['wow', 'ltc'] as const).map((asset, i) => ({
      review: { caseId: 'PUBLICcase', reviewId: 'd'.repeat(64), operationId: `PUBLICoperation${i}`, walletFingerprint, backendUrl, validUntil: Date.now() + 60000 },
      asset, sourceAddress: `PUBLICsource${asset}`, destination: `PUBLICdestination${asset}`, amountAtomic: '1000', maxSourceFeeAtomic: '100',
    })) };
}
function fixture(t: TestContext, p = policy()) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), 'smirk-funding-outbox-public-')); fs.chmodSync(root, 0o700);
  const budget = Budget.create(path.join(root, 'budget'), p.campaign); const handles: FundingOutbox[] = [];
  let borrows = 0, guards = 0; const controller = new AbortController();
  const options: FundingOutboxOptions = { directory: path.join(root, 'outbox'), policy: p, expectedPolicySha256: fundingPolicySha256(p), budget,
    borrowKey: use => { borrows++; use(KEY); }, assertCurrent: () => { guards++; }, signal: controller.signal };
  const create = (overrides: Partial<FundingOutboxOptions> = {}) => { const h = FundingOutbox.create({ ...options, ...overrides }); handles.push(h); return h; };
  const open = (overrides: Partial<FundingOutboxOptions> = {}) => { const h = FundingOutbox.open({ ...options, ...overrides }); handles.push(h); return h; };
  t.after(() => { t.mock.restoreAll(); for (const h of handles) try { h.close(); } catch {} try { budget.close(); } catch {} fs.rmSync(root, { recursive: true, force: true }); });
  return { root, budget, options, create, open, p, controller, counts: () => ({ borrows, guards }) };
}
function admitted(h: FundingOutbox, p: FundingOutboxPolicy, index = 0) {
  const op = p.operations[index]!;
  return admitControlledSend({ mode: 'durable-required', sink: h, review: op.review }, p.walletFingerprint, p.backendUrl, () => {},
    { asset: op.asset, sourceAddress: op.sourceAddress, destination: op.destination, requestedAmountAtomic: op.amountAtomic, sweep: false });
}
async function prepared(h: FundingOutbox, p: FundingOutboxPolicy, index = 0, selectedInputs?:string[]) {
  const a = admitted(h, p, index); await a.admit(); const op = p.operations[index]!;
  await a.authorizeFeePlan({asset:op.asset,sourceAddress:op.sourceAddress,destination:op.destination,amountAtomic:op.amountAtomic,maxFeeAtomic:op.maxSourceFeeAtomic,
    inputIds:selectedInputs??[op.asset==='wow'?'f'.repeat(64):`${'f'.repeat(64)}:0`],sweep:false});
  const statement = preparedSend(a, { asset: op.asset, walletFingerprint: p.walletFingerprint, sourceAddress: op.sourceAddress,
    destination: op.destination, amountAtomic: op.amountAtomic, feeAtomic: '80', signedWire: WIRE, txid: 'e'.repeat(64),
    inputIds: selectedInputs??[op.asset === 'wow' ? 'f'.repeat(64) : `${'f'.repeat(64)}:0`] });
  return { a, statement };
}
function refuse(error: unknown): boolean { return error instanceof FundingOutboxError; }
function canonical(v: any): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
function decrypted(f: ReturnType<typeof fixture>) {
  const bytes = fs.readFileSync(path.join(f.options.directory, 'checkpoint.aesgcm')), magicLength = Buffer.byteLength('SMIRK-FUNDING-OUTBOX\x01');
  const size = bytes.readUInt32BE(magicLength), end = magicLength + 4 + size;
  const key = Buffer.from(hkdfSync('sha256', KEY, Buffer.from(f.p.saltHex, 'hex'),
    Buffer.concat([Buffer.from('smirk-basicswap-funding-outbox-v1\0key\0'), Buffer.from(f.options.expectedPolicySha256, 'hex')]), 32));
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(end, end + 12)); decipher.setAAD(bytes.subarray(0, end)); decipher.setAuthTag(bytes.subarray(-16));
    const plaintext = Buffer.concat([decipher.update(bytes.subarray(end + 12, -16)), decipher.final()]);
    try { return JSON.parse(plaintext.toString('utf8')); } finally { plaintext.fill(0); }
  } finally { key.fill(0); }
}

test('policy checks are inert and bind all operations, fees, caps and review identity', t => {
  const f = fixture(t); const before = fs.readdirSync(f.root); const digest = fundingPolicySha256(f.p);
  assert.equal(digest, fundingPolicySha256(JSON.parse(JSON.stringify(f.p))));
  for (const change of [
    (p: any) => { p.operations[0].destination = 'DifferentPublicDestination'; },
    (p: any) => { p.operations[0].maxSourceFeeAtomic = '101'; },
    (p: any) => { p.operations[1].review.operationId = 'DifferentOperation'; },
    (p: any) => { p.campaign.caps.LTC = '50001'; },
    (p: any) => { p.campaign.reviewDigest = '1'.repeat(64); },
  ]) {
    const p = JSON.parse(JSON.stringify(f.p)); change(p); assert.notEqual(fundingPolicySha256(p), digest);
    assert.throws(() => f.create({ policy: p }), refuse);
  }
  assert.equal(f.counts().borrows, 0); assert.deepEqual(fs.readdirSync(f.root), before); assert.deepEqual(f.budget.snapshot().reservations, []);
});

test('unknown schema, amounts, identities, URL credentials and policy oversubscription refuse before key borrow', t => {
  const f = fixture(t);
  for (const change of [
    (p: any) => { p.extra = true; }, (p: any) => { p.schema = 2; },
    (p: any) => { p.campaign.network = 'testnet'; }, (p: any) => { p.saltHex = '0'.repeat(64); },
    (p: any) => { p.backendUrl = 'https://public:marker@public.invalid/api'; },
    (p: any) => { p.operations[0].review.walletFingerprint = '9'.repeat(64); },
    (p: any) => { p.operations[1].review.operationId = p.operations[0].review.operationId; },
    (p: any) => { p.operations[0].amountAtomic = '0'; }, (p: any) => { p.operations[0].amountAtomic = '01'; },
    (p: any) => { p.operations[0].maxSourceFeeAtomic = '18446744073709551616'; },
    (p: any) => { p.operations[0].amountAtomic = '99999'; },
    (p: any) => { p.operations[0].review.validUntil = Number.MAX_SAFE_INTEGER + 1; },
  ]) { const p = JSON.parse(JSON.stringify(f.p)); change(p); assert.throws(() => f.create({ policy: p }), refuse); }
  assert.equal(f.counts().borrows, 0); assert.equal(fs.existsSync(f.options.directory), false);
});

test('a passed budget with different actual campaign caps refuses before custody and file creation', t => {
  const f = fixture(t), other = Budget.create(path.join(f.root, 'otherbudget'), { ...f.p.campaign, caps: { ...f.p.campaign.caps, LTC: '50001' } });
  assert.throws(() => f.create({ budget: other }), refuse); assert.equal(f.counts().borrows, 0); other.close();
  assert.throws(() => f.create({ budget: {} as Budget }), refuse); assert.equal(fs.existsSync(f.options.directory), false);
});

test('two fixed deposits use the actual controlled boundary in one retained session and never release capacity', async t => {
  const f = fixture(t), h = f.create(); let broadcasts = 0;
  for (const index of [0, 1]) {
    const { a, statement } = await prepared(h, f.p, index);
    assert.equal(f.budget.snapshot().cumulativeReserved[index === 0 ? 'WOW' : 'LTC'], '1100');
    const result = await submitControlled(a, statement, async () => {
      broadcasts++; const retained = decrypted(f); const e = retained.entries[index];
      assert.equal(e.prepared.signedWire, WIRE); assert.equal(e.prepared.wireSha256, statement.wireSha256);
      assert.equal(e.outcome, null); return true;
    });
    assert.equal(result.ok, true);
  }
  assert.equal(broadcasts, 2); assert.deepEqual(f.budget.snapshot().cumulativeReserved, { LTC: '1100', WOW: '1100' });
  const inspection = h.inspect(); assert.equal(inspection.settlementVerified, false);
  assert.ok(inspection.operations.every(e => e.reportedOutcome === 'submitted')); assert.ok(!JSON.stringify(inspection).includes(WIRE));
  for (const name of ['release', 'refund', 'broadcast', 'replay', 'resolve']) assert.equal(typeof (h as any)[name], 'undefined');
  h.close(); const recovered = f.open(); assert.equal(recovered.inspect().control, 'recovery_only');
  await assert.rejects(recovered.admit(admitted(recovered, f.p).context), refuse);
  assert.equal(broadcasts, 2);
});

test('encrypted checkpoint authenticates the full policy and contains no plain wire or private-key copy', async t => {
  const f = fixture(t), h = f.create(); const { statement } = await prepared(h, f.p); await h.prepare(statement);
  const first = fs.readFileSync(path.join(f.options.directory, 'checkpoint.aesgcm'));
  assert.ok(!first.includes(Buffer.from(WIRE))); assert.ok(!first.includes(Buffer.from(WIRE, 'hex'))); assert.ok(!first.includes(KEY));
  const state = decrypted(f); assert.equal(state.entries[0].prepared.signedWire, WIRE); assert.equal(canonical(state.policy), canonical(f.p));
  await h.recordOutcome(statement, 'submitted'); const second = fs.readFileSync(path.join(f.options.directory, 'checkpoint.aesgcm'));
  assert.notDeepEqual(first, second); assert.equal(fs.statSync(f.options.directory).mode & 0o777, 0o700);
  for (const n of fs.readdirSync(f.options.directory)) { const st = fs.lstatSync(path.join(f.options.directory, n)); assert.equal(st.mode & 0o777, 0o600); assert.equal(st.nlink, 1); }
  h.close(); assert.throws(() => f.open({ borrowKey: use => use(new Uint8Array(32).fill(99)) }), refuse);
});

test('ciphertext tampering refuses ordinary recovery and does not rebuild a checkpoint', async t => {
  const f = fixture(t), h = f.create(); await prepared(h, f.p); h.close(); const file = path.join(f.options.directory, 'checkpoint.aesgcm');
  const raw = fs.readFileSync(file); raw[raw.length - 1] ^= 1; fs.writeFileSync(file, raw);
  assert.throws(() => f.open(), refuse); assert.deepEqual(fs.readFileSync(file), raw);
  assert.equal(f.budget.snapshot().cumulativeReserved.WOW, '1100');
});

test('duplicate invocation cannot obtain another admission or signing opportunity', async t => {
  const f = fixture(t), h = f.create(); const first = admitted(h, f.p); await first.admit(); let signs = 0;
  const repeat = admitted(h, f.p); await assert.rejects(async () => { await repeat.admit(); signs++; }, refuse);
  assert.equal(signs, 0); assert.throws(() => h.inspect(), refuse); assert.equal(f.budget.snapshot().reservations.length, 1);
  assert.ok(fs.existsSync(path.join(f.options.directory, 'writer.lock')));
});

test('one prepare only, including identical bytes; concurrent duplicate cannot create a second grant', async t => {
  const f = fixture(t), h = f.create(); const { statement } = await prepared(h, f.p);
  const results = await Promise.allSettled([h.prepare(statement), h.prepare(statement)]);
  assert.equal(results[0].status, 'fulfilled'); assert.equal(results[1].status, 'rejected');
  assert.throws(() => h.inspect(), refuse); assert.equal(decrypted(f).entries[0].prepared.signedWire, WIRE);
});

test('every prepared scope, amount, fee, wire and input mismatch refuses before a fresh prepare', async t => {
  const changes: Array<(s: any) => void> = [
    s => { s.admissionId = '9'.repeat(64); }, s => { s.admissionContextSha256 = '9'.repeat(64); },
    s => { s.review.caseId = 'other'; }, s => { s.network = 'testnet'; }, s => { s.asset = 'ltc'; },
    s => { s.sourceAddress = 'other'; }, s => { s.destination = 'other'; }, s => { s.amountAtomic = '999'; },
    s => { s.feeAtomic = '101'; }, s => { s.wireSha256 = '9'.repeat(64); }, s => { s.signedWire = '00'; },
    s => { s.inputIds.push(s.inputIds[0]); }, s => { s.inputIds = []; }, s => { s.inputIds = ['bad']; },
    s => { s.signedWire = '00'.repeat(2 * 1024 * 1024 + 1); }, s => { s.privateField = 'PUBLICCANARY'; },
  ];
  for (const change of changes) {
    const f = fixture(t), h = f.create(), { statement } = await prepared(h, f.p); const altered = JSON.parse(JSON.stringify(statement)); change(altered);
    await assert.rejects(h.prepare(altered), refuse); assert.equal(decrypted(f).entries[0].prepared, null);
  }
});

test('reused inputs remain reserved across successful caller reports', async t => {
  const p = policy() as any; p.operations[1].asset = 'wow'; p.operations[1].sourceAddress = p.operations[0].sourceAddress;
  const f = fixture(t, p), h = f.create(), one = await prepared(h, f.p); await h.prepare(one.statement); await h.recordOutcome(one.statement, 'submitted');
  await assert.rejects(prepared(h,f.p,1),refuse);
  assert.equal(decrypted(f).entries[1].prepared, null); assert.equal(f.budget.snapshot().cumulativeReserved.WOW, '2200');
});

test('unknown submission retains exact wire and prevents remaining operation or automatic retry', async t => {
  const f = fixture(t), h = f.create(); const { a, statement } = await prepared(h, f.p); let sends = 0;
  const result = await submitControlled(a, statement, async () => { sends++; throw new Error('PRIVATE_RESPONSE_CANARY'); });
  assert.equal(result.ok, false); assert.ok(!JSON.stringify(result).includes('PRIVATE_RESPONSE_CANARY'));
  assert.equal(h.inspect().operations[0]!.reportedOutcome, 'unknown'); await assert.rejects(admitted(h, f.p, 1).admit(), refuse);
  assert.equal(sends, 1); assert.equal(decrypted(f).entries[0].prepared.signedWire, WIRE);
});

test('immutable outcome recording is idempotent and remains possible after expiry or session abort', async t => {
  const f = fixture(t), h = f.create(), { statement } = await prepared(h, f.p); await h.prepare(statement);
  f.controller.abort(); t.mock.method(Date, 'now', () => f.p.operations[0]!.review.validUntil + 1000);
  const one = await h.recordOutcome(statement, 'unknown'), two = await h.recordOutcome(statement, 'unknown'); assert.deepEqual(one, two);
  assert.equal(h.inspect().control, 'recovery_only'); await assert.rejects(h.recordOutcome(statement, 'submitted'), refuse);
  assert.equal(decrypted(f).entries[0].outcome, 'unknown');
});

test('changed same-ID outcome payload never substitutes another transaction', async t => {
  const f = fixture(t), h = f.create(), { statement } = await prepared(h, f.p); await h.prepare(statement);
  await assert.rejects(h.recordOutcome({ ...statement, txid: '9'.repeat(64) }, 'submitted'), refuse);
  assert.equal(decrypted(f).entries[0].outcome, null);
});

test('reopened admitted, prepared and submitted states all remain recovery-only', async t => {
  for (const phase of ['admitted', 'prepared', 'submitted'] as const) {
    const f = fixture(t), h = f.create(), { statement } = await prepared(h, f.p);
    if (phase !== 'admitted') await h.prepare(statement);
    if (phase === 'submitted') await h.recordOutcome(statement, 'submitted');
    h.close(); const recovered = f.open(); assert.equal(recovered.inspect().control, 'recovery_only');
    if (phase === 'prepared') await recovered.recordOutcome(statement, 'unknown');
    await assert.rejects(recovered.admit(admitted(recovered, f.p, 1).context), refuse);
  }
});

test('admission and preparation acknowledge only after file flush, publish and directory flush', async t => {
  const f = fixture(t), h = f.create(), events: string[] = [];
  const sync = fs.fsyncSync, rename = fs.renameSync;
  t.mock.method(fs, 'fsyncSync', (fd: number) => { events.push(fs.fstatSync(fd).isDirectory() ? 'directory' : 'file'); return sync(fd); });
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => { events.push(String(to).startsWith(f.options.directory) ? 'outbox_publish' : 'budget_publish'); return rename(from, to); });
  const { statement } = await prepared(h, f.p); events.push('admit_ack');
  assert.ok(events.indexOf('budget_publish') < events.indexOf('outbox_publish'));
  assert.ok(events.indexOf('file') < events.indexOf('outbox_publish')); assert.ok(events.lastIndexOf('directory') < events.indexOf('admit_ack'));
  events.length = 0; await h.prepare(statement); events.push('prepare_ack');
  assert.ok(events.indexOf('file') < events.indexOf('outbox_publish')); assert.ok(events.indexOf('outbox_publish') < events.indexOf('directory'));
  assert.ok(events.indexOf('directory') < events.indexOf('prepare_ack'));
});

test('orphan budget reservation freezes the sink; creating a replacement outbox cannot reclaim it', async t => {
  const f = fixture(t), h = f.create(), rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to).startsWith(f.options.directory)) throw Object.assign(new Error('PRIVATE_STORAGE_CANARY'), { code: 'EIO' });
    return rename(from, to);
  });
  await assert.rejects(admitted(h, f.p).admit(), error => refuse(error) && !String(error).includes('PRIVATE_STORAGE_CANARY'));
  assert.equal(f.budget.snapshot().cumulativeReserved.WOW, '1100'); assert.throws(() => h.inspect(), refuse);
  assert.throws(() => f.create({ directory: path.join(f.root, 'replacement') }), refuse); assert.equal(fs.existsSync(path.join(f.root, 'replacement')), false);
  assert.ok(fs.readdirSync(f.options.directory).some(n => n.startsWith('pending-'))); assert.ok(fs.existsSync(path.join(f.options.directory, 'writer.lock')));
});

test('post-publish directory flush uncertainty retains prepared wire, no acknowledgement and a stale lease', async t => {
  const f = fixture(t), h = f.create(), { statement } = await prepared(h, f.p), sync = fs.fsyncSync;
  const inode = fs.statSync(f.options.directory).ino;
  t.mock.method(fs, 'fsyncSync', (fd: number) => { if (fs.fstatSync(fd).ino === inode) throw Object.assign(new Error('PRIVATE'), { code: 'EIO' }); return sync(fd); });
  await assert.rejects(h.prepare(statement), refuse); assert.throws(() => h.inspect(), refuse);
  assert.equal(decrypted(f).entries[0].prepared.signedWire, WIRE); assert.ok(fs.existsSync(path.join(f.options.directory, 'writer.lock')));
});

test('expiry crossing during durable admission cannot return a fresh acknowledgement', async t => {
  const f = fixture(t), h = f.create(), sync = fs.fsyncSync; const inode = fs.statSync(f.options.directory).ino;
  let now = Date.now(); t.mock.method(Date, 'now', () => now);
  t.mock.method(fs, 'fsyncSync', (fd: number) => { const result = sync(fd); if (fs.fstatSync(fd).ino === inode) now = f.p.operations[0]!.review.validUntil; return result; });
  await assert.rejects(admitted(h, f.p).admit(), refuse); assert.equal(decrypted(f).entries.length, 1); assert.throws(() => h.inspect(), refuse);
});

test('external checkpoint replacement, foreign lease and unsafe paths refuse without deleting foreign evidence', t => {
  const f = fixture(t), h = f.create(); assert.throws(() => f.open(), refuse);
  const file = path.join(f.options.directory, 'checkpoint.aesgcm'), bytes = fs.readFileSync(file);
  fs.unlinkSync(file); fs.writeFileSync(file, bytes, { mode: 0o600 }); assert.throws(() => h.inspect(), refuse);
  const f2 = fixture(t), h2 = f2.create(), lease = path.join(f2.options.directory, 'writer.lock');
  fs.unlinkSync(lease); fs.writeFileSync(lease, 'PUBLIC_FOREIGN_LEASE', { mode: 0o600 }); assert.throws(() => h2.close(), refuse);
  assert.equal(fs.readFileSync(lease, 'utf8'), 'PUBLIC_FOREIGN_LEASE');
  for (const directory of ['relative', f.root + '/', f.root + '/dir\n']) assert.throws(() => f.create({ directory }), refuse);
});

test('directory/file modes, symlinks, hardlinks, partial candidates and missing state never become new state', t => {
  for (const mode of ['symlink', 'hardlink', 'mode', 'partial', 'missing'] as const) {
    const f = fixture(t), h = f.create(); h.close(); const file = path.join(f.options.directory, 'checkpoint.aesgcm');
    if (mode === 'symlink') { fs.renameSync(file, path.join(f.root, 'retained')); fs.symlinkSync(path.join(f.root, 'retained'), file); }
    if (mode === 'hardlink') fs.linkSync(file, path.join(f.root, 'linked'));
    if (mode === 'mode') fs.chmodSync(file, 0o640);
    if (mode === 'partial') fs.writeFileSync(path.join(f.options.directory, 'pending-abandoned'), 'PUBLIC', { mode: 0o600 });
    if (mode === 'missing') fs.unlinkSync(file);
    assert.throws(() => f.open(), refuse); assert.equal(f.budget.snapshot().reservations.length, 0);
  }
});

test('factory refuses cancelled, missing and asynchronous key borrows before creating an outbox', t => {
  const f = fixture(t);
  for (const borrowKey of [() => {}, ((use: (key: Uint8Array) => void) => { use(KEY); use(KEY); }), (() => Promise.resolve()) as unknown as FundingOutboxOptions['borrowKey']])
    assert.throws(() => f.create({ borrowKey }), refuse);
  let late: ((key: Uint8Array) => void) | undefined;
  assert.throws(() => f.create({ borrowKey: use => { late = use; } }), refuse);
  assert.throws(() => late!(KEY), refuse);
  f.controller.abort(); assert.throws(() => f.create(), refuse); assert.equal(fs.existsSync(f.options.directory), false);
  assert.deepEqual(KEY, Uint8Array.from({ length: 32 }, (_, i) => i));
});


test('authenticated malformed retained records refuse before recovery inspection', async t => {
  for (const mutate of [
    (s: any) => { s.unknown = true; },
    (s: any) => { s.entries.push(s.entries[0]); },
    (s: any) => { s.entries[0].context.destination = 'other'; },
    (s: any) => { s.entries[0].prepared.inputIds.push(s.entries[0].prepared.inputIds[0]); },
    (s: any) => { s.entries[0].prepared.feeAtomic = '101'; },
    (s: any) => { s.entries[0].outcome = 'confirmed'; },
    (s: any) => { s.policy.campaign.caps.LTC = '99999'; },
  ]) {
    const f = fixture(t), h = f.create(), { statement } = await prepared(h, f.p); await h.prepare(statement);
    const state = decrypted(f); h.close(); mutate(state);
    const magic = Buffer.from('SMIRK-FUNDING-OUTBOX\x01'), plaintext = Buffer.from(canonical(state));
    const raw = Buffer.from(canonical({ schema: 1, algorithm: 'AES-256-GCM', policySha256: f.options.expectedPolicySha256,
      saltHex: f.p.saltHex, payloadBytes: plaintext.length }));
    const size = Buffer.alloc(4); size.writeUInt32BE(raw.length); const aad = Buffer.concat([magic, size, raw]);
    const key = Buffer.from(hkdfSync('sha256', KEY, Buffer.from(f.p.saltHex, 'hex'),
      Buffer.concat([Buffer.from('smirk-basicswap-funding-outbox-v1\0key\0'), Buffer.from(f.options.expectedPolicySha256, 'hex')]), 32));
    try {
      const nonce = Buffer.alloc(12, 7), cipher = createCipheriv('aes-256-gcm', key, nonce); cipher.setAAD(aad);
      const sealed = Buffer.concat([aad, nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
      fs.writeFileSync(path.join(f.options.directory, 'checkpoint.aesgcm'), sealed);
    } finally { key.fill(0); plaintext.fill(0); }
    assert.throws(() => f.open(), refuse);
  }
});

test('revocation inside the final native session guard cannot return a fresh admission', async t => {
  const f = fixture(t); let calls = 0;
  const h = f.create({ assertCurrent: () => { if (++calls === 4) f.controller.abort(); } });
  await assert.rejects(admitted(h, f.p).admit(), refuse);
  assert.equal(decrypted(f).entries.length, 1); assert.equal(f.budget.snapshot().cumulativeReserved.WOW, '1100');
});

test('outcome flush failure leaves the submission report uncertain and cannot free or rebuild the intent', async t => {
  const f = fixture(t), h = f.create(), { statement } = await prepared(h, f.p); await h.prepare(statement);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to).startsWith(f.options.directory)) throw Object.assign(new Error('PRIVATE_OUTCOME_CANARY'), { code: 'ENOSPC' });
    return rename(from, to);
  });
  await assert.rejects(h.recordOutcome(statement, 'submitted'), error => refuse(error) && !String(error).includes('PRIVATE_OUTCOME_CANARY'));
  assert.equal(decrypted(f).entries[0].outcome, null); assert.equal(f.budget.snapshot().cumulativeReserved.WOW, '1100');
  assert.throws(() => h.inspect(), refuse); assert.ok(fs.readdirSync(f.options.directory).some(n => n.startsWith('pending-')));
});


test('independent reviewed outboxes share one cumulative budget without hiding history or resetting capacity', async t => {
  const f = fixture(t), first = f.create(), one = await prepared(first, f.p); await first.prepare(one.statement); await first.recordOutcome(one.statement, 'submitted');
  const secondPolicy = JSON.parse(JSON.stringify(f.p)) as FundingOutboxPolicy;
  for (const op of secondPolicy.operations) Object.assign(op.review, { operationId: `${op.review.operationId}separate`, caseId: 'PUBLICothercase' });
  const secondOptions = { directory: path.join(f.root, 'secondoutbox'), policy: secondPolicy, expectedPolicySha256: fundingPolicySha256(secondPolicy) };
  const second = f.create(secondOptions), two = await prepared(second, secondPolicy,0,['5'.repeat(64)]);
  await second.prepare(two.statement);
  assert.equal(f.budget.snapshot().cumulativeReserved.WOW, '2200'); assert.equal(first.inspect().operations[0]!.reportedOutcome, 'submitted');
  f.budget.reserve({ intentId: 'PUBLICunrelatedreturn', caseId: 'PUBLICothercase', asset: 'LTC', amount: '1000', maxSourceFee: '100',
    sourceWalletScope: 'PUBLICstockwallet', backend: 'PUBLICstock', targetIdentity: 'PUBLICreturndestination' });
  assert.deepEqual(f.budget.snapshot().cumulativeReserved, { LTC: '1100', WOW: '2200' });
  assert.equal(first.inspect().operations.length, 1); assert.equal(second.inspect().operations.length, 1);
  first.close(); second.close(); const reopened = f.open(); assert.equal(reopened.inspect().control, 'recovery_only');
  assert.equal(reopened.inspect().operations[0]!.txid, one.statement.txid);
  const collision = JSON.parse(JSON.stringify(secondPolicy)); collision.operations[0].review.operationId = f.p.operations[0]!.review.operationId;
  const collisionPath = path.join(f.root, 'collision');
  assert.throws(() => f.create({ directory: collisionPath, policy: collision, expectedPolicySha256: fundingPolicySha256(collision) }), refuse);
  assert.equal(fs.existsSync(collisionPath), false);
  assert.throws(() => f.budget.reserve({ intentId: 'PUBLICexcess', caseId: 'PUBLICothercase', asset: 'LTC', amount: '49000', maxSourceFee: '1',
    sourceWalletScope: 'PUBLICstockwallet', backend: 'PUBLICstock', targetIdentity: 'PUBLICreturndestination' }));
  assert.equal(f.budget.snapshot().cumulativeReserved.LTC, '1100');
});

test('a policy-owned orphan inserted into the shared ledger still freezes fresh work and retained reads', t => {
  const f = fixture(t), h = f.create(), op = f.p.operations[1]!;
  f.budget.reserve({ intentId: op.review.operationId, caseId: op.review.caseId, asset: 'LTC', amount: op.amountAtomic,
    maxSourceFee: op.maxSourceFeeAtomic, sourceWalletScope: op.review.walletFingerprint, backend: sha(op.review.backendUrl), targetIdentity: op.destination });
  assert.throws(() => h.inspect(), refuse); assert.equal(f.budget.snapshot().cumulativeReserved.LTC, '1100');
  assert.ok(fs.existsSync(path.join(f.options.directory, 'writer.lock')));
});

test('old sinks and out-of-mandate fee plans refuse before signing or durable wire preparation',async t=>{
 for(const fault of ['old-sink','fee','principal','destination','source','sweep','inputs']){
  const f=fixture(t),h=f.create(),op=f.p.operations[0]!;let signatures=0;
  if(fault==='old-sink'){
   const old={admit:h.admit.bind(h),prepare:h.prepare.bind(h),recordOutcome:h.recordOutcome.bind(h)};
   assert.throws(()=>admitControlledSend({mode:'durable-required',sink:old as never,review:op.review},f.p.walletFingerprint,f.p.backendUrl,()=>{},
    {asset:op.asset,sourceAddress:op.sourceAddress,destination:op.destination,requestedAmountAtomic:op.amountAtomic,sweep:false}));assert.equal(f.budget.snapshot().cumulativeReserved.WOW,'0');continue;
  }
  const a=admitted(h,f.p);await a.admit();const plan={asset:op.asset,sourceAddress:op.sourceAddress,destination:op.destination,amountAtomic:op.amountAtomic,maxFeeAtomic:op.maxSourceFeeAtomic,inputIds:['f'.repeat(64)],sweep:false};
  if(fault==='fee')plan.maxFeeAtomic=(BigInt(op.maxSourceFeeAtomic)+1n).toString();if(fault==='principal')plan.amountAtomic='1001';if(fault==='destination')plan.destination='foreign';if(fault==='source')plan.sourceAddress='foreign';if(fault==='sweep')plan.sweep=true;if(fault==='inputs')plan.inputIds.push(plan.inputIds[0]!);
  await assert.rejects(async()=>{await a.authorizeFeePlan(plan);signatures++;});assert.equal(signatures,0);
 }
});
