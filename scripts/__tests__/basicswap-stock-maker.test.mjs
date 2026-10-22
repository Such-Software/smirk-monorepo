import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {test} from 'node:test';
test('stock counterpart maker fundless admission and durable intent policy',()=>{
  const result=spawnSync('python3',[resolve('scripts/tests/test_basicswap_stock_maker.py')],{
    env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},encoding:'utf8',timeout:60000,maxBuffer:1024*1024,
  });
  assert.equal(result.error,undefined);
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.match(result.stdout+result.stderr,/Ran [1-9][0-9]* tests/);
});
