import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../index.tsx', import.meta.url), 'utf8');
const tree = ts.createSourceFile('index.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const failure = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'walletStartupFailure');
assert.ok(failure);
const js = ts.transpileModule(failure.getText(tree) + ';return walletStartupFailure;', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const project = new Function(js)() as (value: unknown) => string;

test('startup refusal reports only safe known storage causes', () => {
  assert.match(project(new Error('Wallet storage refused: wallet-store-bundled-main-required.')), /wallet-store-bundled-main-required/);
  for (const cause of ['wallet-store-ipc-acl-denied','wallet-store-ipc-command-not-found']) assert.match(project(new Error(`Wallet storage refused: ${cause}.`)), new RegExp(cause));
  assert.equal(project(new Error('Native wallet storage is unavailable. No replacement store was opened.')), 'Native wallet storage is unavailable.');
  for (const value of [new Error('PRIVATE_CANARY'), new Error('Wallet storage refused: wallet-store-private-canary.'), {message:'PRIVATE_CANARY'}, null]) {
    assert.equal(project(value), 'Wallet startup could not finish.');
  }
  const hostile = new Error(); Object.defineProperty(hostile, 'message', { get() { throw Error('PRIVATE_CANARY'); } });
  assert.equal(project(hostile), 'Wallet startup could not finish.');
});

test('actual mount rejection handler reports failures and stops after unmount', async () => {
  let handler: ts.ExpressionStatement | undefined;
  const walk = (node: ts.Node) => {
    if (ts.isExpressionStatement(node) && node.getText(tree).startsWith('void refresh().catch(')) handler = node;
    ts.forEachChild(node, walk);
  };
  walk(tree); assert.ok(handler);
  const compiled = ts.transpileModule(handler.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const start = new Function('refresh', 'setWalletStartupError', 'walletStartupFailure', `let mounted = true; ${compiled} return () => { mounted = false; };`);
  const seen: string[] = [];
  start(() => Promise.reject(new Error('Wallet storage refused: wallet-store-owner-refused.')), (value: string) => seen.push(value), project);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ['Wallet storage refused (wallet-store-owner-refused).']);
  let reject!: (error: unknown) => void;
  const pending = new Promise((_resolve, fail) => { reject = fail; });
  const stop = start(() => pending, (value: string) => seen.push(value), project);
  stop(); reject(new Error('PRIVATE_CANARY')); await new Promise(resolve => setImmediate(resolve));
  assert.equal(seen.length, 1);
  start(() => Promise.resolve(), (value: string) => seen.push(value), project);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(seen.length, 1);
});

test('startup failure presentation is alert-only and does not synthesize an empty wallet', () => {
  let branch: ts.IfStatement | undefined;
  const walk = (node: ts.Node) => {
    if (ts.isIfStatement(node) && node.expression.getText(tree) === '!walletState && walletStartupError') branch = node;
    ts.forEachChild(node, walk);
  };
  walk(tree); assert.ok(branch);
  const text = branch.thenStatement.getText(tree);
  assert.match(text, /role="alert"/); assert.match(text, /walletStartupError/);
  assert.doesNotMatch(text, /setWalletState|kind:\s*['"]empty|onClick/);
});

test('actual refresh waits for legacy detection before exposing an empty wallet', async () => {
  let initializer: ts.Expression | undefined;
  const walk = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'refresh' && node.initializer && ts.isArrowFunction(node.initializer)) initializer = node.initializer;
    ts.forEachChild(node, walk);
  };
  walk(tree); assert.ok(initializer);
  const compiled = ts.transpileModule(`const refresh = ${initializer.getText(tree)}; return refresh;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const make = new Function('tryRestoreSessionCache', 'walletKeystore', 'walletStateRef', 'sessionStartEpoch', 'clearRestoreContext', 'detectLegacyWallet', 'storage', 'setNeedsMigration', 'setWalletState', compiled);
  const updates: unknown[] = [];
  const setup = (detect: () => Promise<boolean>) => make(async () => null, {getState: async () => ({kind:'empty'})}, {current:null}, {current:0}, () => {}, detect, {}, (value: unknown) => updates.push(['legacy',value]), (value: unknown) => updates.push(['wallet',value]));
  await assert.rejects(setup(async () => { throw Error('PRIVATE_CANARY'); })());
  assert.deepEqual(updates, []);
  await setup(async () => true)();
  assert.deepEqual(updates, [['legacy',true],['wallet',{kind:'empty'}]]);
});
