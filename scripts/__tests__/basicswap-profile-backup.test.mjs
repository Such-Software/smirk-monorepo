import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {resolve} from 'node:path';
import {runNodeTestFile} from '../ci/run-node-test-file.mjs';
test('stock same-root backup portable filesystem policy',()=>{
 const result=spawnSync('python3',[resolve('scripts/tests/test_basicswap_profile_backup.py')],{env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},encoding:'utf8',timeout:60000,maxBuffer:1024*1024});
 assert.equal(result.error,undefined);assert.equal(result.status,0,result.stdout+result.stderr);
});
test('backup provider scope and default-closed policy',()=>{
 const result=runNodeTestFile(resolve('scripts/__tests__/basicswap-backup-key.test.ts'));
 assert.equal(result.error,undefined);assert.equal(result.status,0,result.stdout+result.stderr);
});
