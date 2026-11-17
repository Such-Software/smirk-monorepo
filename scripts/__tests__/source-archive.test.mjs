import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('public source archive preserves canonical inputs and refuses private or malformed content', () => {
  execFileSync('python3', ['-B', 'scripts/tests/test_source_archive.py'], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    timeout: 120000, stdio: 'pipe', env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'},
  });
});

test('the actual canonical source archive retains all public inputs and no known private bindings', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const output = mkdtempSync(join(tmpdir(), 'smirk-source-zip-'));
  try {
    const archive = join(output, 'source.zip');
    execFileSync('git', ['archive', '--format=zip', `--output=${archive}`, 'HEAD'], {cwd: root, timeout: 30000, stdio: 'pipe'});
    execFileSync('python3', ['-B', 'scripts/verify-source-archive.py', '--root', root,
      '--archive', archive, '--receipt', join(output, 'provenance.json')], {cwd: root, timeout: 60000, stdio: 'pipe'});
  } finally {
    rmSync(output, {recursive: true, force: true});
  }
});
