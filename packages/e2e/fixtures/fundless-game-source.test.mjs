/** Explicit cross-repository source guard, not a browser or wallet test.
 * Inputs are clean local source directories only; both accepted commits are fixed in code.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertGameSource, assertInvoiceGameSource, GAME_SOURCE, INVOICE_GAME_SOURCE } from './fundless-game.mjs';

const git = (directory, args) => execFileSync('/usr/bin/git', ['-C', directory, ...args], {
  env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 30000,
});

test('fixed source wrappers accept their clean actual commits, reject cross-lane substitution and share custody refusals', () => {
  const auth = process.env.FUNDLESS_AUTH_GAME_SOURCE, invoice = process.env.FUNDLESS_INVOICE_GAME_SOURCE;
  assert.ok(auth && invoice, 'Explicit clean local auth and invoice source fixture paths are required.');
  // Refuse fixture source drift before making any disposable clone.
  assert.equal(assertGameSource(auth).source, GAME_SOURCE);
  assert.equal(assertInvoiceGameSource(invoice).source, INVOICE_GAME_SOURCE);
  const root = mkdtempSync(join(tmpdir(), 'smirk-game-source-'));
  try {
    const clones = [join(root, 'auth'), join(root, 'invoice')];
    for (const [source, destination, pin] of [[auth, clones[0], GAME_SOURCE], [invoice, clones[1], INVOICE_GAME_SOURCE]]) {
      git(root, ['clone', '--shared', '--no-checkout', '--', source, destination]);
      git(destination, ['checkout', '--detach', pin]);
      appendFileSync(join(destination, '.git', 'info', 'exclude'), '\n.env\n.npmrc\nsrc/.env\nsrc/.npmrc\n');
    }
    assert.equal(assertGameSource(clones[0]).source, GAME_SOURCE);
    assert.equal(assertInvoiceGameSource(clones[1]).source, INVOICE_GAME_SOURCE);
    // Passing extra caller data cannot change either wrapper's expected commit.
    assert.throws(() => assertGameSource(clones[1], INVOICE_GAME_SOURCE));
    assert.throws(() => assertInvoiceGameSource(clones[0], GAME_SOURCE));
    for (const [directory, admit] of [[clones[0], assertGameSource], [clones[1], assertInvoiceGameSource]]) {
      writeFileSync(join(directory, 'untracked-marker'), 'public source guard');
      assert.throws(() => admit(directory)); rmSync(join(directory, 'untracked-marker'));
      for (const file of ['.env', '.npmrc', 'src/.env', 'src/.npmrc']) {
        writeFileSync(join(directory, file), 'not-a-credential');
        // These are deliberately ignored: the real surface guard must refuse them even when Git is clean.
        assert.equal(git(directory, ['status', '--porcelain']).trim(), '');
        assert.throws(() => admit(directory)); rmSync(join(directory, file));
      }
      assert.ok(admit(directory).lockSha256);
    }
    writeFileSync(join(root, '.env'), 'not-a-credential');
    assert.throws(() => assertGameSource(clones[0]));
    assert.throws(() => assertInvoiceGameSource(clones[1]));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
