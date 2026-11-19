import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runNodeTestFile } from '../ci/run-node-test-file.mjs';

test('nested test execution runs child assertions and propagates their failures', t => {
  const root = mkdtempSync(join(tmpdir(), 'smirk-node-child-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const child = join(root, 'fixture.test.ts');
  writeFileSync(child, "import { test } from 'node:test'; test('public child fixture', () => { throw new Error('PUBLIC_CHILD_ASSERTION'); });\n");
  const failed = runNodeTestFile(child);
  assert.equal(failed.error, undefined);
  assert.notEqual(failed.status, 0, 'the failing child must execute');
  assert.ok((failed.stdout + failed.stderr).includes('PUBLIC_CHILD_ASSERTION'));
  writeFileSync(child, "import { test } from 'node:test'; test('public child fixture', () => { console.log('PUBLIC_CHILD_EXECUTED'); });\n");
  const passed = runNodeTestFile(child);
  assert.equal(passed.error, undefined);
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.ok(passed.stdout.includes('PUBLIC_CHILD_EXECUTED'));
  writeFileSync(child, "import { test } from 'node:test'; test('public selected fixture', () => { console.log('PUBLIC_SELECTED_EXECUTED'); }); test('public excluded fixture', () => { throw new Error('PUBLIC_EXCLUDED_ASSERTION'); });\n");
  for (const result of [runNodeTestFile(child, '^public selected fixture$'), runNodeTestFile(child, undefined, '^public excluded fixture$')]) {
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(result.stdout.includes('PUBLIC_SELECTED_EXECUTED'));
    assert.ok(!result.stdout.includes('PUBLIC_EXCLUDED_ASSERTION'));
  }
});


test('explicit child deadlines remain bounded and actually terminate a stalled child', t => {
  const root = mkdtempSync(join(tmpdir(), 'smirk-node-deadline-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const child = join(root, 'deadline.test.ts');
  writeFileSync(child, "import { test } from 'node:test'; test('bounded child', async () => { await new Promise(resolve => setTimeout(resolve, 100)); });\n");
  for (const timeoutMs of [0, -1, Infinity, NaN, 180_001, '1000'])
    assert.throws(() => runNodeTestFile(child, undefined, undefined, { timeoutMs }), RangeError);
  const stopped = runNodeTestFile(child, undefined, undefined, { timeoutMs: 1 });
  assert.equal(stopped.error?.code, 'ETIMEDOUT');
  const completed = runNodeTestFile(child, undefined, undefined, { timeoutMs: 10_000 });
  assert.equal(completed.error, undefined);
  assert.equal(completed.status, 0, completed.stdout + completed.stderr);
  assert.match(completed.stdout, /tests [1-9][0-9]*/);
});
