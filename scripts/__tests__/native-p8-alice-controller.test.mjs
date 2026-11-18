import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
test('fixed Alice P8 custody and public bridge stay fundless and source closed',()=>{
 const result=spawnSync('python3',['-B',resolve('scripts/tests/test_native_p8_alice_controller.py')],{env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
 assert.equal(result.error,undefined);assert.equal(result.status,0,result.stdout+result.stderr);
});
