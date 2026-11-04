import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';

test('passive stock follower binds current custody without wallet maintenance or spend authority', () => {
  const script = fileURLToPath(new URL('../tests/test_inspect_basicswap_stock_follower.py', import.meta.url));
  const result = spawnSync('python3', [script], {
    env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'},
    encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /Ran [1-9][0-9]* tests/);
});
