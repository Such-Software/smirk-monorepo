/** Commit-independent source freeze for the separately reviewed public-auth lane. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FundlessRefusal } from './fundless-error.mjs';

const repository = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
export function publicAuthSourceProof() {
  try {
    const raw = execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-C', repository, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
      'packages/e2e', 'package.json', 'package-lock.json', 'tsconfig.base.json'],
    { env: { PATH: '/usr/bin:/bin' }, timeout: 10000, maxBuffer: 2 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    const paths = [...new Set(raw.toString('utf8').split('\0').filter(Boolean))].sort();
    if (!paths.includes('packages/e2e/scripts/public-auth-release.mjs') || !paths.includes('package-lock.json')) throw new Error();
    const hash = createHash('sha256');
    for (const path of paths) {
      if (!/^[A-Za-z0-9_./-]+$/.test(path) || path.split('/').some(part => part === '..')) throw new Error();
      const file = join(repository, path), before = lstatSync(file);
      if (!before.isFile() || before.isSymbolicLink() || before.uid !== process.getuid?.() || (before.mode & 0o022) || realpathSync(file) !== file || before.size > 4 * 1024 * 1024) throw new Error();
      const bytes = readFileSync(file), after = lstatSync(file);
      if (['dev', 'ino', 'uid', 'gid', 'mode', 'size', 'mtimeMs', 'ctimeMs'].some(key => before[key] !== after[key]) || bytes.length !== before.size) throw new Error();
      hash.update(path + '\0' + (before.mode & 0o777).toString(8) + '\0' + bytes.length + '\0'); hash.update(bytes);
    }
    return { sha256: hash.digest('hex') };
  } catch { throw new FundlessRefusal('Public auth reviewed source freeze refused; private details withheld.'); }
}

/** Bind the fixed PostgreSQL tool names before either owned child is created. */
export function publicAuthPostgresProof(directory) {
  try {
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(directory) !== directory || (info.mode & 0o022)) throw new Error();
    const tools = {};
    for (const name of ['initdb', 'pg_ctl', 'createdb', 'psql', 'postgres']) {
      const path = join(directory, name), fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const before = fstatSync(fd);
        if (!before.isFile() || ![0, process.getuid?.()].includes(before.uid) || (before.mode & 0o022) || !(before.mode & 0o111)) throw new Error();
        tools[name] = createHash('sha256').update(readFileSync(fd)).digest('hex');
        const after = fstatSync(fd), surface = lstatSync(path);
        if (['dev', 'ino', 'uid', 'gid', 'mode', 'size', 'mtimeMs', 'ctimeMs'].some(key => before[key] !== after[key] || before[key] !== surface[key])) throw new Error();
      } finally { closeSync(fd); }
    }
    return createHash('sha256').update(JSON.stringify(tools)).digest('hex');
  } catch { throw new FundlessRefusal('Public auth admitted PostgreSQL tool bytes differ; private details withheld.'); }
}
