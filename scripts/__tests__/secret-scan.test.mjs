import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

test('secret scan refuses untracked credential material without disclosing its value', () => {
  const dir = mkdtempSync(join(tmpdir(), 'smirk-secret-scan-'));
  try {
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
    const secret = ['AK', 'IA', randomBytes(8).toString('hex').toUpperCase()].join('');
    writeFileSync(join(dir, 'untracked.txt'), secret);
    const scanner = fileURLToPath(new URL('../secret-scan.mjs', import.meta.url));
    const env = { ...process.env };
    delete env.SECRET_SCAN_PATTERNS_FILE;
    delete env.SECRET_SCAN_PATTERNS;
    const result = spawnSync(process.execPath, [scanner], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    const output = result.stdout + result.stderr;
    assert.ok(output.includes('untracked.txt:1'));
    assert.ok(!output.includes(secret), 'matched values must never reach output');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function fixture(run) {
  const dir = mkdtempSync(join(tmpdir(), 'smirk-secret-scan-'));
  const privateDir = mkdtempSync(join(tmpdir(), 'smirk-scan-patterns-'));
  try {
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
    const env = { ...process.env };
    delete env.SECRET_SCAN_PATTERNS_FILE;
    delete env.SECRET_SCAN_PATTERNS;
    const scanner = fileURLToPath(new URL('../secret-scan.mjs', import.meta.url));
    const scan = (args = [], patterns) => spawnSync(process.execPath, [scanner, ...args], {
      cwd: dir, encoding: 'utf8', env: { ...env, ...(patterns === undefined ? {} : { SECRET_SCAN_PATTERNS_FILE: patterns }) },
    });
    run({ dir, privateDir, scan });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(privateDir, { recursive: true, force: true });
  }
}

test('required project scan refuses missing, empty, comment-only and invalid configuration without a pass claim', () => {
  fixture(({ privateDir, scan }) => {
    const patterns = join(privateDir, 'patterns.txt');
    for (const text of [null, '', '# no patterns\n', 'label\t\n', 'label\t[\n', 'no-separator']) {
      if (text !== null) writeFileSync(patterns, text, { mode: 0o600 });
      const result = scan(['--require-project-patterns'], patterns);
      assert.notEqual(result.status, 0);
      assert.ok(!result.stdout.includes('checks passed'));
    }
    assert.notEqual(scan(['--require-project-patterns']).status, 0);
  });
});

test('required project scan checks private patterns outside the checkout and withholds matched values', () => {
  fixture(({ dir, privateDir, scan }) => {
    const marker = randomBytes(24).toString('hex');
    const patterns = join(privateDir, 'patterns.txt');
    writeFileSync(patterns, `synthetic\t${marker}\n`, { mode: 0o600 });
    const clean = scan(['--require-project-patterns'], patterns);
    assert.equal(clean.status, 0);
    assert.ok(clean.stdout.includes('generic and project-specific'));
    writeFileSync(join(dir, 'source.txt'), marker);
    const matched = scan(['--require-project-patterns'], patterns);
    assert.equal(matched.status, 1);
    assert.ok(matched.stderr.includes('source.txt:1'));
    assert.ok(!(matched.stdout + matched.stderr).includes(marker));
  });
});

test('local generic-only scan reports its limited scope, while explicit missing input refuses', () => {
  fixture(({ privateDir, scan }) => {
    const result = scan();
    assert.equal(result.status, 0);
    assert.ok(result.stderr.includes('only generic patterns'));
    assert.ok(result.stdout.includes('generic checks passed'));
    assert.notEqual(scan([], join(privateDir, 'missing.txt')).status, 0);
    assert.notEqual(scan(['--unknown']).status, 0);
  });
});
