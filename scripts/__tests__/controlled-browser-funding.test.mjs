import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runNodeTestFile } from '../ci/run-node-test-file.mjs';

test('closed controlled browser sink guards execute against the actual outbox and cumulative book', () => {
 const result = runNodeTestFile(resolve('scripts/__tests__/controlled-browser-funding-bridge.test.ts'));
 assert.equal(result.error, undefined);
 assert.equal(result.status, 0, result.stdout + result.stderr);
 assert.match(result.stdout + result.stderr, /tests [1-9][0-9]*/);
});
