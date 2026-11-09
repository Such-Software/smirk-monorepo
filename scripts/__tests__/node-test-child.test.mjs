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
