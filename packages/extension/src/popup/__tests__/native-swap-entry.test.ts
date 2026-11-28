import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../native-swap-entry.ts', import.meta.url), 'utf8');
const tree = ts.createSourceFile('entry.ts', source, ts.ScriptTarget.Latest, true);
const declaration = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'readNativeSwapEntry');
assert.ok(declaration);
const code = ts.transpileModule(declaration.getText(tree).replace(/^export /, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const ready = { persistent: true, fullUnlock: true, hasRetainedSession: false };
function entry(options: { maker?: boolean; taker?: boolean; reverseMaker?: boolean; reverseRequester?: boolean; history?: boolean; reverseHistory?: boolean; unknown?: boolean } = {}) {
  return new Function('readNativeSwapSourcePolicy', 'readNativeReverseSourcePolicy', 'currentHistoricalLeaderSupport', 'currentHistoricalFollowerSupport', 'nativeDraftPair', code + ';return readNativeSwapEntry;')(
    () => { if (options.unknown) throw new Error('Unknown source'); return { productAvailable: true, makerAuthoring: options.maker ? 'available' : 'unavailable', takerAuthoring: options.taker ? 'available' : 'unavailable', historicalRecovery: 'available' }; },
    () => ({ maker: !!options.reverseMaker, requester: !!options.reverseRequester, historicalMaker: !!options.reverseHistory, historicalRequester: false }),
    () => options.history ? {} : null, () => null, () => undefined,
  ) as (input: typeof ready & { draft?: { pay?: string; sendLtc?: string } }) => 'my-offers' | 'browse' | 'saved' | null;
}

test('a bundled product and callback cannot advertise peer trading with closed role rows', () => {
  assert.equal(entry()(ready), 'saved');
});
test('admitted forward and private reverse authoring keep the peer trade entry', () => {
  for (const allowed of [{ maker: true }, { taker: true }, { reverseMaker: true }, { reverseRequester: true }]) {
    assert.equal(entry(allowed)(ready), 'maker' in allowed || 'reverseMaker' in allowed ? 'my-offers' : 'browse');
  }
});
test('historical source support exposes saved views without advertising new trades', () => {
  for (const history of [{ history: true }, { reverseHistory: true }]) assert.equal(entry(history)(ready), 'saved');
});
test('an existing manager preserves saved access even when current source is unknown', () => {
  assert.equal(entry({ unknown: true })({ ...ready, hasRetainedSession: true }), 'saved');
});
test('partial unlock and popup surfaces cannot advertise new authoring', () => {
  for (const input of [{ ...ready, persistent: false }, { ...ready, fullUnlock: false }]) {
    assert.equal(entry({ reverseRequester: true })(input), 'saved');
    assert.equal(entry({ reverseRequester: true })({ ...input, hasRetainedSession: true }), 'saved');
  }
});
test('unknown source exposes only the recovery entry without asserting a record exists', () => {
  assert.equal(entry({ unknown: true })(ready), 'saved');
});

test('retained work never routes an admitted user into new authoring', () => {
  assert.equal(entry({ reverseRequester: true })({ ...ready, hasRetainedSession: true }), 'saved');
});

test('fresh trades browse, maker drafts reopen, and the selected pay coin is preserved', () => {
  const both = entry({ maker: true, taker: true });
  assert.equal(both(ready), 'browse');
  assert.equal(both({ ...ready, draft: { sendLtc: '1' } }), 'my-offers');
  assert.equal(both({ ...ready, draft: { pay: 'utxo' } }), 'my-offers');
  assert.equal(both({ ...ready, draft: { pay: 'privacy' } }), 'browse');
});
