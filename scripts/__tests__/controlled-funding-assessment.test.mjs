import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { runNodeTestFile } from '../ci/run-node-test-file.mjs';
test('closed readonly funding owner executes its effect, private-frame and admission regressions',()=>{
 const result=runNodeTestFile(resolve('scripts/__tests__/controlled-funding-assessment.test.ts'));
 assert.equal(result.error,undefined);assert.equal(result.status,0,result.stdout+result.stderr);assert.match(result.stdout+result.stderr,/tests [1-9][0-9]*/);
});
