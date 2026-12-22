// Run against a packaged ZIP in a fresh Firefox profile. No account or funds.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {GeckoSession} from '../../packages/e2e/fixtures/H-cross-browser-desktop-webdriver.mjs';
import {FirefoxAdapter} from '../../packages/e2e/fixtures/H-cross-browser-desktop-adapters.mjs';

const [zip, firefox, geckodriver] = process.argv.slice(2);
assert(zip && firefox && geckodriver, 'Usage: node scripts/amo/check-reminders.mjs ZIP FIREFOX GECKODRIVER');
const uuid = '5e1f0a31-0d31-4c1a-9b2e-0b0003101204';
const prefs = {
  'extensions.webextensions.uuids': JSON.stringify({'wallet@smirk.cash': uuid}),
  'extensions.update.enabled': false,
  'extensions.autoDisableScopes': 0,
  'browser.shell.checkDefaultBrowser': false,
  'browser.startup.homepage_override.mstone': 'ignore',
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.enabled': false,
  'remote.log.level': 'Fatal',
  'marionette.log.level': 'Fatal',
};
const tmpDir = mkdtempSync(join(tmpdir(), 'smirk-ff-reminder-'));
let session;
try {
  session = await GeckoSession.start({geckodriver: resolve(geckodriver), firefox: resolve(firefox),
    prefs, headless: true, tmpDir, systemAccess: true});
  await session.installTemporaryAddon(resolve(zip));
  for (let i = 0; i < 80 && (await session.handles()).length < 2; i++) await sleep(250);
  const adapter = new FirefoxAdapter(session, 'moz-extension://' + uuid);
  await adapter.goto('popup.html');
  const result = await adapter.evaluate(async () => {
    const now = Math.floor(Date.now()/1000);
    const session32 = '44'.repeat(32);
    const observation = {
      schema: 1, source32: '11'.repeat(32), anchorHeight: '100', anchorHash32: '22'.repeat(32),
      chainMedianTime: String(now), observedAt: String(now), refundMaturesAtMtp: String(now+15360),
      releaseBeforeMtp: String(now+11760), peerRecoveryMaturesAtMtp: null, refundSpendMaturesAtHeight: null,
      trust: 'selected-backend-node', financialAuthority: false,
    };
    const send = (kind, extra = {}) => browser.runtime.sendMessage({type: 'SWAP_REMINDER_' + kind, session32, ...extra});
    const start = await send('SET', {observation});
    const check = await send('GET');
    const stop = await send('STOP');
    const end = await send('GET');
    return {version: browser.runtime.getManifest().version, started: start?.ok, observed: check?.value?.state,
      stopped: stop?.ok, cleared: end?.ok && end?.value === null};
  });
  assert.equal(result.started, true, 'Firefox failed to arm the reminder');
  assert.equal(result.observed, 'fresh');
  assert.equal(result.stopped, true);
  assert.equal(result.cleared, true);
  console.log('Firefox reminder set, read, stop and removal passed on', result.version);
} finally {
  await session?.quit();
  rmSync(tmpDir, {recursive: true, force: true});
}
