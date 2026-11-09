import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {test} from 'node:test';

for (const name of ['test_basicswap_case_history.py', 'test_basicswap_expired_unbid_case.py', 'test_basicswap_public_case_history.py']) {
  test(`quiet history and retirement guards: ${name}`, () => {
    const result = spawnSync('python3', [resolve('scripts/tests', name)], {
      env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'}, encoding: 'utf8',
      timeout: 60000, maxBuffer: 1024 * 1024,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /Ran [1-9][0-9]* tests/);
  });
}
