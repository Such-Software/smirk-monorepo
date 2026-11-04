import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { runNodeTestFile } from '../ci/run-node-test-file.mjs';

test('native settlement backup file persistence and real filesystem fault guards', t => {
  const result = runNodeTestFile(resolve('scripts/__tests__/native-settlement-backup-file.test.ts'));
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const counts = /tests ([1-9][0-9]*)/.exec(result.stdout + result.stderr);
  assert.ok(counts, 'The nested filesystem assertions must execute.');
  t.diagnostic('Nested filesystem cases executed: ' + counts[1]);
});
