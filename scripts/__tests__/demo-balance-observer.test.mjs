import assert from 'node:assert/strict';
import { runNodeTestFile } from '../ci/run-node-test-file.mjs';
import { resolve } from 'node:path';
import { test } from 'node:test';

test('existing-account balance observer stays fundless and refuses registration', () => {
  const result = runNodeTestFile(resolve('scripts/__tests__/demo-balance-observer.test.ts'));
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
