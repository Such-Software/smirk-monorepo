import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('public source archive preserves canonical inputs and refuses private or malformed content', () => {
  execFileSync('python3', ['-B', 'scripts/tests/test_source_archive.py'], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    timeout: 120000, stdio: 'pipe', env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'},
  });
});
