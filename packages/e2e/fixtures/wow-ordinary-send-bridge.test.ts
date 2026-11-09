import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = ts.createSourceFile('bridge.tsx', readFileSync(new URL('./wow-ordinary-send-bridge.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const body = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'run');
assert.ok(body);
const js = ts.transpileModule(body.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'h' } }).outputText;

function harness(options: { createFails?: boolean } = {}) {
  const key = new Uint8Array(32).fill(7), events: string[] = [];
  let mounted: any, resolveSend!: (value: unknown) => void;
  const sendPromise = new Promise(resolve => { resolveSend = resolve; });
  const node = { querySelector: () => null, remove: () => events.push('removed') };
  const wallet = { fingerprint: 'synthetic', addresses: { wow: 'synthetic-address' }, keys: { btc: { privateKey: new Uint8Array(32) } } };
  const outputs = Array.from({ length: 30 }, () => ({ amount: '1' }));
  const decoys = Array.from({ length: 630 }, () => ({}));
  const deps: Record<string, unknown> = {
    active: undefined, syntheticBridgeStage: 'not-started', walletKeystore: { assertUnlockedWallet: (value: unknown) => assert.equal(value, wallet) },
    need: (value: unknown) => { if (!value) throw Error('refused'); }, sendJournalKey: () => key,
    setSendJournalScope: (value: unknown) => events.push(value === null ? 'scope-cleared' : 'scope-set'),
    document: { createElement: () => { if (options.createFails) throw Error('create-failed'); return node; }, body: { appendChild: () => events.push('added') } },
    api: { setAccessToken: (value: unknown) => events.push(value === null ? 'token-cleared' : 'token-set') },
    render: (value: unknown) => { if (value) mounted = value; else events.push('unmounted'); },
    h: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }), StateProvider: 'state', SendWizard: 'wizard',
    store: { update: async () => events.push('drained'), destroy: () => events.push('destroyed') }, router: {},
    validateSendRecipient: () => true, parseAmount: () => 1, chainProviders: {}, bytesToHex: () => '', monero: {},
    send: () => { events.push('send-started'); return sendPromise; }, readSendJournal: async () => { events.push('journal-read'); return []; },
    WowLedgerRefusal: class extends Error {}, BASE: 'http://127.0.0.1:1/api/v1',
  };
  const names = Object.keys(deps);
  const run = new Function(...names, js + '; return run;')(...names.map(name => deps[name]));
  const controller = new AbortController();
  return { run: () => run(wallet, outputs, decoys, controller.signal), controller, wallet, key, events, resolveSend,
    wizard: () => mounted.children[0].props };
}

test('a setup failure retires the captured journal scope and key', async () => {
  const previousFetch = globalThis.fetch, h = harness({ createFails: true });
  await assert.rejects(h.run(), /create-failed/);
  assert.deepEqual([...h.key], Array(32).fill(0));
  assert.ok(h.events.includes('scope-cleared'));
  assert.equal(globalThis.fetch, previousFetch);
});

test('cancellation waits for the actual Send callback before retiring fixture resources', async () => {
  const previousFetch = globalThis.fetch, h = harness();
  const operation = h.run();
  const submission = h.wizard().onSubmit({ fromAssetId: 'wow', sweep: true, toAddress: 'synthetic-address' });
  let settled = false; void operation.finally(() => { settled = true; }).catch(() => {});
  h.controller.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false); assert.ok(!h.events.includes('scope-cleared'));
  h.resolveSend({ ok: false, error: 'synthetic-refusal' });
  await submission; await assert.rejects(operation);
  assert.ok(h.events.indexOf('send-started') < h.events.indexOf('scope-cleared'));
  assert.deepEqual([...h.key], Array(32).fill(0));
  assert.equal(globalThis.fetch, previousFetch);
});
