import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { runNodeTestFile } from '../ci/run-node-test-file.mjs';
// Each actual signer owns one process; retirement intentionally forbids reuse.
const wowProducer = '^real WOW producer signs ';
for (const [name, file, pattern, skip] of [
  ['controlled real-producer fundless harness', 'scripts/__tests__/smirk-funding-harness.test.ts', undefined, wowProducer],
  ['isolated real WOW producer fundless harness', 'scripts/__tests__/smirk-funding-harness.test.ts', wowProducer],
  ['durable encrypted outbox adversarial regression', 'scripts/__tests__/basicswap-funding-outbox.test.ts'],
  ['existing-only observer auth regression', 'scripts/__tests__/demo-balance-observer.test.ts'],
]) {
  test(name, () => {
    const result = runNodeTestFile(resolve(file), pattern, skip);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /tests [1-9][0-9]*/);
  });
}
