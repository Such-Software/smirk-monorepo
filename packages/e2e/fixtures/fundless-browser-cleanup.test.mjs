/** Generic cached Chromium only: no extension, wallet, registration or capture. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { availablePort, privateCommand, sandboxProfile } from './fundless-sandbox.mjs';

test('normal leader completion drains a private Chromium group after its worker is killed', async () => {
  assert.equal(process.platform, 'darwin', 'this explicit native proof is Mac-only');
  const executable = chromium.executablePath();
  assert.equal(existsSync(executable), true, 'the pinned browser must already be cached');
  const root = mkdtempSync('/private/tmp/smirk-fundless-');
  const receipt = join(root, 'owned-pids.json');
  const require = createRequire(import.meta.url);
  const worker = `
    let stage = 'native-denials';
    (async () => {
      const { assertNativeDenials } = await import(process.env.FUNDLESS_GUARD);
      await assertNativeDenials(Number(process.env.FUNDLESS_DENIED_PORT));
      stage = 'browser-launch';
      const { chromium } = require(process.env.FUNDLESS_PLAYWRIGHT);
      const context = await chromium.launchPersistentContext(process.env.FUNDLESS_PROFILE, {
        executablePath: process.env.FUNDLESS_BROWSER, headless: true,
        args: ['--no-sandbox', '--disable-background-networking', '--disable-breakpad', '--disable-crash-reporter', '--disable-logging'],
      });
      process.send('ready');
      setInterval(() => {}, 1000);
    })().catch(error => {
      require('node:fs').writeFileSync(process.env.FUNDLESS_RECEIPT, JSON.stringify({ failedStage: stage,
        privateIpcRefusal: /Operation not permitted|Permission denied/.test(String(error.message)) && /socket|Socket|Singleton/.test(String(error.message)),
        bindFailure: /bind.*Operation not permitted/i.test(String(error.message)),
        socketFailure: /socket.*Operation not permitted/i.test(String(error.message)),
        outsideFixtureTemp: /\\/(?:private\\/)?var\\/folders\\//.test(String(error.message)) }));
      process.exit(12);
    });`;
  const leader = `
    (async () => {
      const { ownedProcesses } = await import(process.env.FUNDLESS_PROCESSES);
      const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(worker)}], {
        env: process.env, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      let ready = false;
      child.on('message', () => {
        ready = true;
        const owned = ownedProcesses(child.pid).discover();
        require('node:fs').writeFileSync(process.env.FUNDLESS_RECEIPT, JSON.stringify(owned));
        setTimeout(() => child.kill('SIGKILL'), 300);
      });
      child.on('exit', code => process.exit(ready ? 0 : code || 14));
    })().catch(() => process.exit(13));`;
  let safeToDelete = false;
  try {
    const allowed = await availablePort(), denied = await availablePort();
    await privateCommand('/usr/bin/sandbox-exec', [
      '-p', sandboxProfile([allowed], join(root, 'socket')), process.execPath, '-e', leader,
    ], { timeout: 30000, cwd: fileURLToPath(new URL('../', import.meta.url)), env: {
      HOME: root, TMPDIR: root, MAC_CHROMIUM_TMPDIR: root, PATH: '/usr/bin:/bin',
      FUNDLESS_GUARD: new URL('./fundless-sandbox.mjs', import.meta.url).href,
      FUNDLESS_PROCESSES: new URL('./fundless-processes.mjs', import.meta.url).href,
      FUNDLESS_PLAYWRIGHT: require.resolve('@playwright/test'), FUNDLESS_BROWSER: executable,
      FUNDLESS_PROFILE: join(root, 'profile'), FUNDLESS_RECEIPT: receipt, FUNDLESS_DENIED_PORT: String(denied),
    } });
    safeToDelete = true;
    const owned = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.equal(owned.some(item => item.pgid !== owned[0].pgid), true, 'Chromium must exercise a distinct descendant group');
    for (const { pid } of owned) assert.throws(() => process.kill(pid, 0), error => error.code === 'ESRCH');
    safeToDelete = true;
  } finally {
    if (safeToDelete) rmSync(root, { recursive: true, force: true });
  }
});
