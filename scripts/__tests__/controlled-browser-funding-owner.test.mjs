import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { tsImport } = require('tsx/esm/api');
const { currentControlledBrowserFundingSelection } = await tsImport('../lib/controlled-browser-funding-selection.ts', import.meta.url);
const { FundingRefusal } = await tsImport('../lib/controlled-funding-network.ts', import.meta.url);
const text = readFileSync(new URL('../../packages/e2e/fixtures/controlled-browser-stock-funding.ts', import.meta.url), 'utf8');
const parsed = ts.createSourceFile('entry.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
// Execute the actual module body against explicit modeled browser owners.
// This is lifecycle coverage, not native signing, storage or source activation.
const body = parsed.statements.filter(node => !ts.isImportDeclaration(node) && !(ts.isExportDeclaration(node) && node.moduleSpecifier)).map(node => node.getText(parsed)).join('\n');
const emitted = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
function model({ selection = currentControlledBrowserFundingSelection, readPolicy = async () => ({ requirePasswordForSends: true }), url = '/controlled-stock-funding.html' } = {}) {
 const effects = { storageReads: 0, walletReads: 0, locks: 0, auth: 0, fetches: 0 };
 const api = { setBaseUrl() {}, setWalletApiStyle() {}, getBackendGeneration: () => 1, setAccessToken() { effects.auth++; } };
 const bindings = { BACKEND_CONFIG_KEY: 'smirk_backend_v1', readBackendConfig: async () => ({ url: 'https://api.smirk.cash/api/v1', apiStyle: 'namespaced' }), exports: {}, FundingRefusal, controlledFundingLedgerFailure:()=>undefined, currentControlledBrowserFundingSelection: selection,
  readOperationPolicy: async () => { effects.storageReads++; return readPolicy(); },
  fundingBridgeCanonical: JSON.stringify, sha256: () => new Uint8Array(32), bytesToHex: () => 'a'.repeat(64),
  ChromeLocalStorage: class { subscribe() { return () => {}; } }, walletKeystore: { async getState(){effects.walletReads++;throw Error('modeled keystore must remain unread');}, getUnlocked() { effects.walletReads++; throw Error('must not reach wallet'); }, async lock() { effects.locks++; } },
  globalThis: Object.create(null, { fetch: { get() { effects.fetches++; throw Error('modeled network must remain unused'); } } }),
  btcLtcFreshAddrsEnabled: () => false, api, location: { protocol: 'chrome-extension:', hostname: 'b'.repeat(32), pathname: url, search: '', hash: '' },
  chrome: { runtime: { id: 'b'.repeat(32), getManifest: () => ({ manifest_version: 3 }) } },
 };
 bindings.storage = new bindings.ChromeLocalStorage();
 new Function(...Object.keys(bindings), emitted)(...Object.values(bindings));
 return { ...bindings.exports, effects };
}
const selected = Object.freeze({ extensionId: 'b'.repeat(32), policySha256: 'a'.repeat(64), inputAssessmentSha256: 'a'.repeat(64), backendReceiptSha256: 'a'.repeat(64) });
const review = JSON.stringify({ policy: { backendUrl: 'https://api.smirk.cash/api/v1', operations: [{ review: { validUntil: Date.now() + 60000 } }] },
 reviewedAt: Date.now(), inputAssessment: { sha256: 'a'.repeat(64) }, backendAdmission: { receiptSha256: 'a'.repeat(64) }, validUntil: Date.now() + 60000, maxRunMs: 60000 });
test('source-admission refusal propagates before storage wallet auth or child effects', () => {
 const closed = new Error('modeled source-admission refusal');
 const owner = model({ selection: () => { throw closed; } });
 assert.throws(() => owner.unlockControlledStockFunding('unread', 'unread'), error => error === closed);
 assert.throws(() => owner.prepareControlledStockFunding('unread', 'unread'), error => error === closed);
 assert.deepEqual(owner.effects, { storageReads: 0, walletReads: 0, locks: 0, auth: 0, fetches: 0 });
});
test('a foreign popup surface refuses before reading operation policy or wallet', async () => {
 const owner = model({ selection: () => selected, url: '/saved.html' });
 await assert.rejects(owner.prepareControlledStockFunding(review, 'assessment'), error => error.code === 'browser_funding_original_surface');
 assert.equal(owner.effects.storageReads, 0); assert.equal(owner.effects.walletReads, 0);
});
test('preparation publishes ownership before its first await and close joins its late result', async () => {
 let release; const held = new Promise(resolve => { release = resolve; });
 const owner = model({ selection: () => selected, readPolicy: () => held });
 const prepared = owner.prepareControlledStockFunding(review, 'assessment');
 assert.equal(owner.controlledStockFundingView().busy, true);
 await new Promise(resolve => setImmediate(resolve)); assert.equal(owner.effects.storageReads, 1);
 const closed = owner.closeControlledStockFunding(); assert.equal(closed, owner.closeControlledStockFunding());
 let terminal = false; void closed.then(() => { terminal = true; });
 await new Promise(resolve => setImmediate(resolve)); assert.equal(terminal, false);
 release({ requirePasswordForSends: true });
 await assert.rejects(prepared, error => error.code === 'browser_funding_revoked'); await closed;
 assert.equal(owner.effects.walletReads, 0); assert.equal(owner.effects.locks, 1); assert.equal(terminal, true);
 assert.equal(owner.controlledStockFundingView().phase, 'closed');
});
test('missing operation-password policy refuses before selecting an unlocked wallet', async () => {
 const owner = model({ selection: () => selected, readPolicy: async () => ({ requirePasswordForSends: false, requirePasswordForSigning: false }) });
 await assert.rejects(owner.prepareControlledStockFunding(review, 'assessment'), error => error.code === 'browser_funding_operation_password_required');
 assert.equal(owner.effects.walletReads, 0);
});


test('stale or malformed unlock timing refuses before any keystore read',async()=>{
 const valid=JSON.parse(review),now=Date.now();
 const cases=[{...valid,validUntil:now-1},{...valid,reviewedAt:now+60000},{...valid,reviewedAt:undefined},{...valid,maxRunMs:300001},
  {...valid,policy:{...valid.policy,operations:[{review:{validUntil:now-1}}]}},
  {...valid,policy:{...valid.policy,operations:[{review:{validUntil:valid.validUntil+1}}]}}];
 for(const candidate of cases){const owner=model({selection:()=>selected});await assert.rejects(owner.unlockControlledStockFunding(JSON.stringify(candidate),'inert modeled input'),error=>error.code==='browser_funding_review_lifetime');assert.equal(owner.effects.walletReads,0);assert.equal(owner.effects.storageReads,0);assert.equal(owner.effects.auth,0);assert.equal(owner.effects.fetches,0);}
});
