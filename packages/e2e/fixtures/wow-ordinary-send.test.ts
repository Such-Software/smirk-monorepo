import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = ts.createSourceFile('entry.ts', readFileSync(new URL('./wow-ordinary-send.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const node = source.statements.find(value => ts.isFunctionDeclaration(value) && value.name?.text === 'syntheticWowFailure');
assert.ok(node);
const js = ts.transpileModule(node.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const failure = new Function('wowOrdinaryLedgerQualificationFailure','wowOrdinarySendQualificationStage','syntheticWowBridgeStage',js+';return syntheticWowFailure;')(
  () => ({ cause: 'qualification_failed' }), () => 'create-wallet', () => 'not-started');

test('nested synthetic diagnostic never reads array getters or a proxy get trap', () => {
  let touched = 0;
  const nested = new Proxy([new Error('private')], { get() { touched++; throw Error('private'); } });
  const original = new AggregateError([]);
  Object.defineProperty(original, 'errors', { value: nested });
  const result = failure(original, 'owner');
  assert.equal(touched, 0); assert.deepEqual(result.diagnostic.nestedCauses, ['qualification_failed']);
  const accessor: unknown[] = []; Object.defineProperty(accessor, '0', { get() { touched++; return 'private'; } });
  Object.defineProperty(original, 'errors', { value: accessor });
  assert.deepEqual(failure(original, 'owner').diagnostic.nestedCauses, []); assert.equal(touched, 0);
});
