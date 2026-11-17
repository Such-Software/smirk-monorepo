import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { WowLedgerRefusal } from '../wow-spend-ledger-record';

async function fixture() {
  const source = await readFile(new URL('../wow-spend-ledger.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('ledger.ts', source, ts.ScriptTarget.Latest, true);
  const cls = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'WalletWowSpendGate');
  assert.ok(cls && ts.isClassDeclaration(cls));
  const method = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(tree) === 'install'); assert.ok(method);
  const code = ts.transpileModule('class Probe {' + method.getText(tree) + '}; return Probe;', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const events: string[] = [], wallet = { seed: new Uint8Array(64) }, parent = new AbortController(), caller = new AbortController();
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; }), writing = new Promise<void>(resolve => { reached = resolve; });
  const owner = { async capturePrivacyLedgerCodec(_wallet:unknown,asset:unknown) { assert.equal(asset,'wow'); return { fingerprint: 'a'.repeat(64), namespace: 'b'.repeat(64) }; }, captureSessionSignal() { return parent.signal; } };
  const storage = { async set(_key: string, value: { state: string }) { events.push('set:' + value.state); reached(); await held; } };
  const gateApi = { isPortableFollowerOnly: () => false, consumeForwardCampaignInstallation: () => false,
    privacySpendGateFor: (_wallet:unknown,asset:unknown) => {assert.equal(asset,'wow');return probe;}, assertWowLedgerCodec: () => {}, assertForwardCampaignInstallation: () => {}, forwardCampaignInstallationSignal: () => parent.signal };
  const Database = { async open(_signal: AbortSignal, create?: boolean) { events.push(create ? 'database:create' : 'database:probe'); return null; } };
  const Probe = new Function('WalletKeystore','WOW_SPEND_LEDGER_INSTALLATION_ENABLED','qualifiedWallet','storageAuthority','fail','lock','WALLET_SPEND_PROFILE_LOCK',
    'qualificationWallets','qualificationCurrent','privacyLedgerLatchKey','presence','requiredProfiles','Database','randomId',code)(
    gateApi, true, () => false, () => 'persistent', (cause: string) => { throw new WowLedgerRefusal(cause); },
    async (_name: string, mode: string, signal: AbortSignal) => { assert.equal(mode, 'exclusive'); assert.equal(signal.aborted, false); return { async close() { events.push('close'); } }; }, 'profile',
    new WeakMap(), () => {}, (_fingerprint:unknown,asset:unknown) => {assert.equal(asset,'wow');return 'latch';}, async () => ({ present: false }), new Set(), Database, () => 'c'.repeat(64));
  const probe = new Probe(); probe.asset='wow'; probe.owner = owner; probe.storage = storage;
  return { probe, wallet, caller, events, writing, release };
}

test('revocation during a begun latch write leaves it installing and refuses later work', async () => {
  const f = await fixture(), pending = f.probe.install(f.wallet, f.caller.signal);
  await f.writing; f.caller.abort(); f.release();
  await assert.rejects(pending, (error: unknown) => error instanceof WowLedgerRefusal && error.cause === 'admission_revoked');
  assert.deepEqual(f.events, ['database:probe','set:Installing','close']);
});

test('an already canceled request refuses before installer custody or one-use work', async () => {
  const f = await fixture(); f.caller.abort();
  await assert.rejects(f.probe.install(f.wallet, f.caller.signal), (error: unknown) => error instanceof WowLedgerRefusal && error.cause === 'admission_revoked');
  assert.deepEqual(f.events, []);
});
