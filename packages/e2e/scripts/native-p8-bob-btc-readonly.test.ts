import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import type { BoundedReadOptions } from '../../core/src/api/client';
import { assessAdmittedBobBtcPrimary, bobBtcRetainedPacketMaxBytes } from './native-p8-bob-btc-readonly';

const code = readFileSync(new URL('./native-p8-bob-btc-readonly.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('native-p8-bob-btc-readonly.ts', code, ts.ScriptTarget.Latest, true);
const raw = ast.statements.find(value => ts.isFunctionDeclaration(value) && value.name?.text === 'runFixedPrimaryBtcRead');
assert.ok(raw);
const js = ts.transpileModule(raw.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function fixture({ lastHeight = 100, missingTerminal = false, cancelOnClose = false }: { lastHeight?: number; missingTerminal?: boolean; cancelOnClose?: boolean } = {}) {
  const events: string[] = [], controller = new AbortController();
  const wallet = { addresses: { btc: 'synthetic-primary', ltc: 'other-asset' } };
  const inventory = {};
  const retainedInputs = [{ txid: 'synthetic-retained', vout: 0 }];
  const snapshot = {
    assertCurrent() {},
    async read() { events.push('snapshot'); return inventory; },
    async close() { events.push('close'); if (cancelOnClose) controller.abort(); },
  };
  const providerListing = { asset: 'btc', address: wallet.addresses.btc, utxos: [] };
  const project = (actual: unknown, owner: unknown, input: unknown) => {
    assert.equal(actual, inventory);
    assert.equal(owner, wallet);
    assert.deepEqual(input, { listing: providerListing, heightBefore: 100, heightAfter: 100, retainedInputs });
    events.push('project');
    return { financialAuthority: false };
  };
  const run = new Function('assessBtcUnreservedPrimary', js + '\nreturn runFixedPrimaryBtcRead;')(project);
  let checkpoints = 0, retired: (() => void) | undefined;
  const terminal = new Promise<void>(resolve => { retired = resolve; });
  let heights = 0;
  const height = async (options: { assertCurrent(): void; trackTerminal(p: Promise<void>): void }) => {
    options.assertCurrent();
    const first = heights++ === 0;
    events.push(first ? 'height-before' : 'height-after');
    if (!missingTerminal) options.trackTerminal(first ? terminal : Promise.resolve());
    return { status: 200, data: { height: first ? 100 : lastHeight } };
  };
  const listing = async (address: string, options: { signal: AbortSignal; trackTerminal(p: Promise<void>): void }) => {
    assert.equal(address, wallet.addresses.btc);
    assert.equal(options.signal, controller.signal);
    events.push('primary-listing');
    options.trackTerminal(Promise.resolve());
    return { status: 200, data: providerListing };
  };
  return { events, controller, retired,
    invoke: () => run(snapshot, wallet, retainedInputs, controller.signal, () => { checkpoints++; }, height, listing),
    checkpoints: () => checkpoints };
}

test('closed Bob read refuses before evaluating an owner, packet or browser', async () => {
  const forbidden = new Proxy({}, { get() { throw new Error('synthetic input was touched'); } });
  await assert.rejects(assessAdmittedBobBtcPrimary(forbidden as never, forbidden as never,
    forbidden as never, () => { throw new Error('owner was touched'); }), /bob-btc-read-closed/);
});

test('read coordinator uses only the primary listing after first height transport retires', async () => {
  const f = fixture();
  const pending = f.invoke();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(f.events, ['snapshot', 'height-before']);
  f.retired!();
  assert.deepEqual(await pending, { financialAuthority: false });
  assert.deepEqual(f.events, ['snapshot', 'height-before', 'primary-listing', 'height-after', 'project', 'close']);
  assert.ok(f.checkpoints() > 3);
});

test('changed height, missing transport terminal and cancellation never project a result', async () => {
  const changed = fixture({ lastHeight: 101 });
  changed.retired!();
  await assert.rejects(changed.invoke());
  assert.deepEqual(changed.events, ['snapshot', 'height-before', 'primary-listing', 'height-after', 'close']);

  const missing = fixture({ missingTerminal: true });
  await assert.rejects(missing.invoke());
  assert.deepEqual(missing.events, ['snapshot', 'height-before', 'close']);

  const cancelled = fixture();
  const pending = cancelled.invoke();
  await new Promise<void>(resolve => setImmediate(resolve));
  cancelled.controller.abort();
  cancelled.retired!();
  await assert.rejects(pending);
  assert.deepEqual(cancelled.events, ['snapshot', 'height-before', 'close']);
});

test('an owner cancellation during snapshot close suppresses an otherwise valid result', async () => {
  const f = fixture({ cancelOnClose: true });
  f.retired!();
  await assert.rejects(f.invoke());
  assert.equal(f.events.at(-1), 'close');
});

test('private packet requires the reviewed exact bytes and canonical previous-input shape', () => {
  const parser = ast.statements.find(value => ts.isFunctionDeclaration(value) &&
    value.name?.text === 'retainedInputsForSelection');
  assert.ok(parser);
  const source = ts.transpileModule(parser.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const parse = new Function('sha256', 'bytesToHex', 'bobBtcRetainedPacketMaxBytes',
    source + '\nreturn retainedInputsForSelection;')(
    (bytes: Uint8Array) => bytes, hash, bobBtcRetainedPacketMaxBytes);
  const data = [{ txid: 'a'.repeat(64), vout: 3 }];
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  assert.deepEqual(parse(bytes, hash(bytes)), data);
  const altered = new TextEncoder().encode(JSON.stringify(data) + '\n');
  assert.throws(() => parse(altered, hash(bytes)));
  assert.throws(() => parse(altered, hash(altered)));
  const extra = new TextEncoder().encode(JSON.stringify([{ ...data[0], amount: 99 }]));
  assert.throws(() => parse(extra, hash(extra)));
});

test('existing login binds the returned account, retires transport, and keeps the bearer out of the shared client', async () => {
  const method = ast.statements.find(value => ts.isFunctionDeclaration(value) && value.name?.text === 'withBobExistingLogin');
  assert.ok(method);
  const js = ts.transpileModule(method.getText(ast), {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const linked = 'a'.repeat(64);
  const id = '00000000-0000-4000-a000-000000000001';
  for (const scenario of ['ok','new','wrong-key','no-account','missing-terminal','warm','read-fails']) {
    const events: string[] = [];
    const identity = {pubkeyHex:linked, privateKey:new Uint8Array([1])};
    const wallet = {};
    const client = {
      getAccessToken: () => scenario === 'warm' ? 'synthetic-existing' : null,
      async nostrLogin(input: unknown, opts: BoundedReadOptions) {
        events.push('login');
        assert.equal(input, identity);
        if (scenario !== 'missing-terminal') opts.trackTerminal!(Promise.resolve().then(() => { events.push('retired'); }));
        if (scenario === 'no-account') return {error:'synthetic-401', status:401};
        return {data: {isNew:scenario === 'new', user:{id,nostrPubkey:scenario === 'wrong-key' ? 'b'.repeat(64) : linked},
          accessToken:'synthetic-only'}};
      },
    };
    const go = new Function('api','deriveNostrIdentity','requireNostrKeySource', js + '\nreturn withBobExistingLogin;')(
      client, () => identity, (value: unknown) => { assert.equal(value,wallet); return value; });
    const invoke = () => go(wallet, new AbortController().signal, () => {}, async (headers: object) => {
      assert.deepEqual(headers,{Authorization:'Bearer synthetic-only'});
      assert.deepEqual(events,['login','retired']);
      assert.ok(identity.privateKey.every(b => b === 0));
      events.push('read');
      if (scenario === 'read-fails') throw new Error('synthetic failure');
      return 'aggregate only';
    });
    if (scenario === 'ok') assert.equal(await invoke(), 'aggregate only');
    else await assert.rejects(invoke());
    assert.equal(events.includes('read'),scenario === 'ok' || scenario === 'read-fails');
    if (scenario === 'warm') assert.deepEqual(events,[]);
    else assert.ok(identity.privateKey.every(b => b === 0));
  }
});
