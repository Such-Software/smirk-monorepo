import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('fresh asset output loads in plain Node without a TypeScript loader', () => {
  const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
  const output = mkdtempSync(join(tmpdir(), 'smirk-assets-native-esm-'));
  const env = { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' };
  try {
    writeFileSync(join(output, 'package.json'), JSON.stringify({ type: 'module' }));
    execFileSync(process.execPath, [
      join(packageRoot, '../../node_modules/typescript/bin/tsc'),
      '-p', join(packageRoot, 'tsconfig.json'), '--outDir', output,
    ], { env, stdio: 'pipe' });
    const loaded = execFileSync(process.execPath, [
      '--input-type=module', '--eval',
      'const {registry} = await import(process.argv[1]); console.log(JSON.stringify(registry.ids()));',
      pathToFileURL(join(output, 'index.js')).href,
    ], { env, encoding: 'utf8' });
    const ids: unknown = JSON.parse(loaded);
    assert.ok(Array.isArray(ids));
    for (const id of ['btc', 'ltc', 'xmr', 'wow']) assert.ok(ids.includes(id));
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});
