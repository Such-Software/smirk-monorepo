// Installed Chrome qualification for a disposable, old-source forward LTC/WOW or BTC/XMR follower.
// Run --check-refusal with unpacked 0.3.2 or 0.3.5 and the candidate to verify the untrusted-file boundary alone.
// A synthetic producer calls qualifyFundedUpgrade directly; profile secrets stay in memory.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { InMemoryStorage } from '../../core/dist/state/platform.js';
import { WalletKeystore, createKeystore } from '../../core/dist/keystore.js';
import { generateMnemonicPhrase } from '../../core/dist/hd.js';
import { privacyBrowserArgs, startPrivacyProxy } from '../fixtures/startup-privacy-proxy.ts';
import { assertPrivateCapture, failureSite } from '../capture-policy.mjs';

const backend = 'https://127.0.0.1:18443/api/v1';
const endpoint = new URL(backend).origin;
const hex = /^[0-9a-f]{64}$/;
const assetsByPair = new Map([
  ['ltc-wow', { privacy: 'WOW', utxo: 'LTC' }],
  ['btc-xmr', { privacy: 'XMR', utxo: 'BTC' }],
]);
const baselineCommit = 'c598d23636a6d5d999565881cfad95502e404f2d';

async function seedForRefusal({ worker, password }) {
  const key = await createKeystore(generateMnemonicPhrase(), password);
  await worker.evaluate((key) => chrome.storage.local.set({ smirk_keystore_v1: key }), key);
  return { fingerprint: key.fingerprint, archive: randomBytes(128) };
}

// Derive the two public tip-encryption keys independently from the disposable donor,
// before launching either candidate. Never use a value supplied by a request as its oracle.
async function expectedStartupRegistrationKeys(worker, password) {
  const encrypted = await worker.evaluate(
    async () => (await chrome.storage.local.get('smirk_keystore_v1')).smirk_keystore_v1,
  );
  const storage = new InMemoryStorage();
  await storage.set('smirk_keystore_v1', encrypted);
  const owner = new WalletKeystore(storage);
  try {
    const wallet = await owner.unlock(password);
    return Object.fromEntries(
      ['xmr', 'wow'].map((asset) => [
        asset,
        Buffer.from(wallet.keys.enc[asset].publicKey).toString('hex'),
      ]),
    );
  } finally {
    await owner.lock();
  }
}

function jsonBody(request) {
  try {
    return request.postDataJSON();
  } catch {
    return null;
  }
}

/**
 * prepareOriginal({page, worker, password, backend}) populates only a new baseline profile.
 * It returns {sourceCommit, fingerprint, archive: Uint8Array, transactionId} from a synthetic,
 * native-produced funded follower. The original archive must open in BOTH packaged clients.
 */
export async function qualifyFundedUpgrade({
  baseline,
  candidate,
  closedControl,
  prepareOriginal,
  pair = 'ltc-wow',
  checkCounts = false,
  password,
}) {
  if (typeof prepareOriginal !== 'function')
    throw Error('A synthetic v0.3.2 funded-checkpoint producer is required.');
  if (!closedControl || resolve(closedControl) === resolve(candidate))
    throw Error('Provide separate eligible candidate and closed control packages.');
  if (password !== undefined && (typeof password !== 'string' || !password.length))
    throw Error('Invalid disposable fixture password.');
  if (!assetsByPair.has(pair)) throw Error('Unsupported funded recovery pair.');
  return run({
    baseline,
    candidate,
    closedControl,
    prepareOriginal,
    positive: true,
    pair,
    checkCounts,
    password,
  });
}

async function run({
  baseline,
  candidate,
  closedControl,
  prepareOriginal,
  positive,
  pair = 'ltc-wow',
  checkCounts = false,
  password = randomBytes(32).toString('base64url'),
}) {
  assertPrivateCapture();
  const { privacy, utxo } = assetsByPair.get(pair);
  const evidencePath = '/api/v1/wallet/lws/' + privacy.toLowerCase() + '_evidence';
  const otherEvidencePath = '/api/v1/wallet/lws/' + (privacy === 'XMR' ? 'wow' : 'xmr') + '_evidence';
  const dir = await mkdtemp(join(tmpdir(), 'smirk-funded-upgrade-'));
  const extension = join(dir, 'extension'),
    profile = join(dir, 'profile');
  const snapshot = join(dir, 'baseline-snapshot');
  let stage = 'start private recorder',
    proxy,
    context,
    fixture,
    id,
    broadcasts = 0,
    startupKeys;
  try {
    stage = 'verify pinned baseline package artifacts';
    const version = JSON.parse(await readFile(join(baseline, 'manifest.json'), 'utf8')).version;
    // The original signed-history fixture remains tied to 0.3.2. Only the
    // untrusted-file test can use the later review UI and native product.
    const reviewBaseline = !positive && version === '0.3.5';
    assert.ok(reviewBaseline || version === '0.3.2');
    const pins = reviewBaseline
      ? [
          ['popup.js', '9cb8e2f4f44cec46ec889c02a881dea0daac761344676fe48c31b6f65f8d71af'],
          ['native-swap/swap_core_bg.wasm', 'bcb197b779a8360c0cdb7a343c5a2f7e95436c3b84fe9f53c0c4f52a2f2b1575'],
        ]
      : [
          ['popup.js', 'b9968dd548fac164c72978f4c2fb794053d9983f74b1d35b4b945b6a42ed7eb0'],
          ['native-swap/swap_core_bg.wasm', 'e046b6418de8d6b8547bc3d0e81ff9eaa6e8827d594a1b5a4a32c6ee21af7d1b'],
        ];
    for (const [file, digest] of pins) {
      assert.equal(createHash('sha256').update(await readFile(join(baseline, file))).digest('hex'), digest);
    }
    stage = 'start private recorder';
    proxy = await startPrivacyProxy();
    const packages = closedControl ? [baseline, candidate, closedControl] : [baseline, candidate];
    for (const [i, source] of packages.entries()) {
      const closedMode = i === 2;
      const build = ['baseline', 'eligible candidate', 'closed control'][i];
      if (closedMode) {
        stage = 'restore untouched baseline profile';
        await rm(profile, { recursive: true });
        await rename(snapshot, profile);
      }
      stage = build + ' package install';
      if (i) await rm(extension, { recursive: true });
      await cp(source, extension, { recursive: true });
      context = await chromium.launchPersistentContext(profile, {
        headless: true,
        channel: 'chromium',
        ignoreDefaultArgs: ['--disable-extensions'],
        args: privacyBrowserArgs(proxy, extension),
      });
      context.setDefaultTimeout(15000);
      const token = randomBytes(32).toString('hex');
      const abortedProvisioning = { xmr: 0, wow: 0 },
        duringVerification = { xmr: 0, wow: 0 };
      let completedIdentityReads = 0;
      let observing = false,
        exactReads = 0,
        wrongChainReads = 0,
        confirmationsFixture = false,
        unexpectedRequests = 0;
      await context.route(/^https?:/, async (route) => {
        const request = route.request(),
          url = new URL(request.url());
        if (
          /(?:broadcast|submit[_-]?(?:raw)?(?:tx|transaction)|send[_-]?raw[_-]?transaction)/i.test(
            url.pathname,
          )
        )
          broadcasts++;
        const method = request.method();
        // Unlock independently provisions recipient encryption subkeys. Always block this write,
        // including outside the deposit observation. It never produces a successful response.
        if (
          url.origin === endpoint &&
          url.pathname === '/api/v1/keys' &&
          !url.search &&
          method === 'POST' &&
          startupKeys
        ) {
          const body = jsonBody(request);
          if (
            body &&
            Object.keys(body).sort().join(',') === 'asset,key_type,public_key' &&
            (body.asset === 'xmr' || body.asset === 'wow') &&
            body.key_type === 'enc' &&
            body.public_key === startupKeys[body.asset] &&
            request.headers().authorization === 'Bearer ' + token
          ) {
            abortedProvisioning[body.asset]++;
            if (observing) duringVerification[body.asset]++;
            return route.abort();
          }
          if (observing) unexpectedRequests++;
          return route.abort();
        }
        if (observing) {
          if (url.origin === endpoint && url.pathname === otherEvidencePath) wrongChainReads++;
          const isDepositRead =
            url.origin === endpoint &&
            url.pathname === evidencePath &&
            !url.search &&
            request.headers().authorization === 'Bearer ' + token &&
            request.method() === 'POST';
          if (isDepositRead) {
            const body = jsonBody(request);
            if (
              body &&
              Object.keys(body).sort().join(',') === 'ring_indices,transaction' &&
              body.transaction === fixture.transactionId &&
              Array.isArray(body.ring_indices) &&
              !body.ring_indices.length
            ) {
              exactReads++;
              if (confirmationsFixture) {
                // Simulated daemon-reported heights only. Native verification never runs below ten.
                return route.fulfill({
                  json: {
                    asset: 'xmr',
                    schema_version: 1,
                    transaction: fixture.transactionId,
                    transaction_blob: fixture.signedWireHex,
                    inclusion_height: 100,
                    tip_height: 108,
                    output_indices: [1],
                    tip_hash: 'ab'.repeat(32),
                    blocks: [],
                    outputs: [],
                    ring: [],
                  },
                  headers: { 'access-control-allow-origin': '*' },
                });
              }
              return route.fulfill({
                status: 503,
                json: {
                  error: 'The synthetic transaction has no confirmation evidence.',
                  code: 'NODE_UNAVAILABLE',
                },
                headers: { 'access-control-allow-origin': '*' },
              });
            }
          }
          unexpectedRequests++;
          return route.abort();
        }
        if (url.origin !== endpoint || request.method() !== 'GET') return route.abort();
        if (url.pathname === '/api/v1/auth/me') {
          if (url.search || request.headers().authorization !== 'Bearer ' + token) return route.abort();
          await route.fulfill({
            json: { id: 'offline-test', username: null, nostr_pubkey: null },
            headers: { 'access-control-allow-origin': '*' },
          });
          completedIdentityReads++;
          return;
        }
        return route.fulfill({
          json: url.pathname.endsWith('/capabilities')
            ? { contract_version: 1, features: {}, chains: {} }
            : { data: [] },
          headers: { 'access-control-allow-origin': '*' },
        });
      });
      await context.routeWebSocket(/.*/, (ws) => ws.close());
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      const currentId = new URL(worker.url()).host;
      if (i) assert.equal(currentId, id);
      id = currentId;
      const page = await context.newPage();
      await page.goto('chrome-extension://' + id + '/popup.html?ctx=tab');
      if (!i) {
        stage = 'baseline synthetic fixture generation';
        fixture = await prepareOriginal({ page, worker, password, backend });
        assert.ok(hex.test(fixture.fingerprint));
        assert.ok(
          fixture.archive instanceof Uint8Array &&
            fixture.archive.length >= 40 &&
            fixture.archive.length <= 32 * 1024 * 1024,
        );
        if (positive)
          assert.ok(
            fixture.sourceCommit === baselineCommit &&
              hex.test(fixture.transactionId) &&
              (fixture.pair ?? 'ltc-wow') === pair,
          );
        if (pair === 'btc-xmr')
          assert.ok(
            pair === 'btc-xmr' &&
              typeof fixture.signedWireHex === 'string' &&
              fixture.signedWireHex.length <= 2_000_000 &&
              /^(?:[a-f0-9]{2})+$/.test(fixture.signedWireHex),
          );
        stage = 'independently identify synthetic startup keys';
        startupKeys = await expectedStartupRegistrationKeys(worker, password);
        stage = 'baseline wallet identity';
        await worker.evaluate(
          async ({ fingerprint, backend, pair }) => {
            const { smirk_keystore_v1: key } = await chrome.storage.local.get('smirk_keystore_v1');
            if (key?.fingerprint !== fingerprint) throw Error('Fixture identity differs.');
            await chrome.storage.local.set({
              smirk_backend_v1: { url: backend, apiStyle: 'namespaced', chosenAt: 1 },
              'smirk.swap-resume.v1': {
                schema: 1,
                fingerprint,
                pair,
                fundsMayHaveLeft: true,
                savedAt: Date.now(),
              },
            });
          },
          { fingerprint: fixture.fingerprint, backend, pair },
        );
      }
      stage = build + ' profile unlock';
      await worker.evaluate(
        async ({ fingerprint, backend, token }) => {
          const { smirk_keystore_v1: key } = await chrome.storage.local.get('smirk_keystore_v1');
          if (key?.fingerprint !== fingerprint) throw Error('The persisted wallet changed.');
          await chrome.storage.session.set({
            smirk_bootstrap_cache_v1: {
              fingerprint,
              backendUrl: backend,
              accessToken: token,
              bootstrap: { userId: 'offline-test' },
              cachedAt: Date.now(),
              expiresAtMs: Date.now() + 600000,
            },
          });
        },
        { fingerprint: fixture.fingerprint, backend, token },
      );
      await page.reload();
      await page.getByTestId('lockscreen-password-input').fill(password);
      await page.getByTestId('lockscreen-unlock-btn').click();
      stage = build + ' saved swap navigation';
      if (i && pair === 'btc-xmr')
        await expect(
          page.getByTestId('legacy-swap-reminder').filter({ visible: true }).first(),
        ).toContainText('BTC/XMR');
      await page
        .getByTestId(i || reviewBaseline ? 'review-legacy-swap' : 'native-resume-swap')
        .filter({ visible: true })
        .first()
        .click();
      const section = page.getByTestId('native-recovery-file-section').filter({ visible: true }).first();
      await section.locator('summary').click();
      const input = section.getByTestId('native-saved-open');
      // The guided recovery view exposes its native phase. Earlier shipped builds
      // rendered the same phase as a sentence in the status row.
      const restoredStatus = section.locator('[role="status"][data-phase="restored"]')
        .or(section.getByText(/^Recovery: restored\./));
      stage = build + ' same-wallet recovery picker admission';
      await expect(input).toBeEnabled();
      const alerts = page
        .getByTestId('native-swap-route')
        .filter({ visible: true })
        .first()
        .getByRole('alert');
      if (!positive || closedMode) await expect(alerts).toHaveCount(0);
      if (positive && i === 1) {
        stage = build + ' refusal of tampered original archive';
        await expect(alerts).toHaveCount(0);
        const corrupt = Buffer.from(fixture.archive);
        corrupt[corrupt.length - 1] ^= 1;
        try {
          await input.setInputFiles({
            name: 'synthetic-tampered.encrypted',
            mimeType: 'application/octet-stream',
            buffer: corrupt,
          });
          await expect(alerts).toBeVisible();
          await expect(section.getByTestId('native-saved-observe-deposit')).toHaveCount(0);
          await expect(section.getByTestId('native-saved-dispatch-claim')).toHaveCount(0);
          await expect(input).toBeEnabled();
        } finally {
          corrupt.fill(0);
        }
      }
      stage = build + ' native recovery file import';
      await input.setInputFiles({
        name: 'synthetic-follower.encrypted',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(fixture.archive),
      });
      if (closedMode) {
        stage = build + ' incompatible native-generation refusal';
        await expect(alerts).toContainText('This build cannot resume this swap generation');
        await expect(restoredStatus).toHaveCount(0);
        await expect(section.getByTestId('native-saved-observe-deposit')).toHaveCount(0);
        await expect(section.getByTestId('native-saved-dispatch-claim')).toHaveCount(0);
        await expect(input).toBeEnabled();
        for (const control of [
          'native-taker-prepare-deposit',
          'native-taker-broadcast-deposit',
          'settlement-approve',
        ]) {
          await expect(page.getByTestId(control)).toHaveCount(0);
        }
      } else if (positive) {
        // The c598 wallet labels all follower archives WOW/LTC, even for an authenticated BTC/XMR owner.
        // Demand the actual pair in the new UI and the actual privacy-chain evidence endpoint in both.
        const displayedPrivacy = i === 0 ? 'WOW' : privacy,
          displayedUtxo = i === 0 ? 'LTC' : utxo;
        await expect(
          section.getByRole('heading', {
            name: displayedPrivacy + ' for ' + displayedUtxo + ' recovery',
            exact: true,
          }),
        ).toBeVisible();
        await expect(section.getByTestId('native-saved-observe-deposit')).toHaveText(
          'Verify original ' + displayedPrivacy + ' deposit',
        );
        await expect(restoredStatus).toBeVisible();
        await expect(
          section.getByText(displayedPrivacy + ' deposit: ' + fixture.transactionId + '.', {
            exact: true,
          }),
        ).toBeVisible();
        await expect(section.getByTestId('native-saved-observe-deposit')).toBeEnabled();
        await expect(section.getByTestId('native-saved-check-first')).toBeVisible();
        await expect(section.getByTestId('native-saved-dispatch-claim')).toBeDisabled();
        // Each installed wallet reads its header identity, Nostr link and claimed handle on unlock.
        // Finish those three authenticated startup reads before enforcing the deposit-only boundary.
        stage = build + ' complete wallet startup identity reads';
        await expect.poll(() => completedIdentityReads).toBeGreaterThanOrEqual(3);
        stage = build + ' verify original deposit against unavailable synthetic evidence';
        observing = true;
        await section.getByTestId('native-saved-observe-deposit').click();
        await expect(section.getByTestId('native-saved-deposit-wait')).toBeVisible();
        stage = build + ' verify authenticated transaction on ' + privacy + ' only';
        assert.equal(wrongChainReads, 0);
        assert.equal(exactReads, 1);
        const waiting = section.getByTestId('native-saved-deposit-wait');
        if (!i) await expect(waiting).toContainText('The WOW lock is not mined yet');
        else if (checkCounts)
          await expect(waiting).toContainText('Waiting for confirmation evidence for the XMR deposit.');
        else
          await expect(waiting).toContainText(
            new RegExp(
              'The ' +
                privacy +
                ' deposit is waiting for confirmation|Waiting for confirmation evidence for the ' +
                privacy +
                ' deposit',
            ),
          );
        if (pair === 'btc-xmr') {
          stage = build + ' bounded XMR confirmation count below the payment floor';
          confirmationsFixture = true;
          await section.getByTestId('native-saved-observe-deposit').click();
          await expect.poll(() => exactReads).toBe(2);
          await expect(section.getByTestId('native-saved-observe-deposit')).toBeEnabled();
          if (i === 1 && checkCounts)
            await expect(waiting).toContainText('XMR deposit: 9 of 10 confirmations.');
          else
            await expect(waiting).toContainText(
              i === 0 ? 'The WOW lock is not mined yet' : 'The XMR deposit is waiting for confirmation',
            );
          assert.equal(wrongChainReads, 0);
        }
        assert.equal(unexpectedRequests, 0);
        await expect(restoredStatus).toBeVisible();
        await expect(
          section.getByText(displayedPrivacy + ' deposit: ' + fixture.transactionId + '.', {
            exact: true,
          }),
        ).toBeVisible();
        await expect(section.getByTestId('native-saved-check-first')).toBeVisible();
        await expect(section.getByTestId('native-saved-observe-deposit')).toBeEnabled();
        for (const control of [
          'dispatch-claim',
          'dispatch-refund',
          'dispatch-swipe',
          'sign-sweep',
          'dispatch-wow-sweep',
        ]) {
          await expect(section.getByTestId('native-saved-' + control)).toBeDisabled();
        }
        assert.equal(unexpectedRequests, 0);
        observing = false;
      } else {
        await expect(alerts).toBeVisible();
        await expect(section.getByTestId('native-saved-observe-deposit')).toHaveCount(0);
        await expect(section.getByTestId('native-saved-dispatch-claim')).toHaveCount(0);
      }
      stage = build + ' network boundary';
      // Only aggregate counts leave the fixture. Never output a key or an authorization header.
      console.log(
        build +
          ' blocked startup encryption-key registrations: XMR ' +
          abortedProvisioning.xmr +
          ', WOW ' +
          abortedProvisioning.wow +
          '. Concurrent with verification: ' +
          (duringVerification.xmr + duringVerification.wow) +
          '.',
      );

      assert.equal(broadcasts, 0);
      proxy.assertBounded();
      await context.close();
      context = undefined;
      if (closedControl && !i) {
        stage = 'snapshot closed baseline profile';
        await cp(profile, snapshot, { recursive: true });
      }
    }
    console.log(
      positive
        ? 'The old and eligible packages restored the same synthetic signed ' +
            privacy +
            ' deposit and kept payment actions gated after unavailable ' +
            privacy +
            ' evidence. The eligible candidate rejected the tampered copy. The closed control refused that same archive as an incompatible generation.'
        : 'Both installed packages refused the untrusted recovery file for the same synthetic wallet after Chrome restart. No funded checkpoint was tested.',
    );
  } catch (error) {
    throw Error(
      'Offline packaged recovery failed at ' +
        stage +
        ' (' +
        (failureSite(error) ?? 'unknown source location') +
        '). Wallet data withheld.',
    );
  } finally {
    fixture?.archive?.fill(0);
    try {
      await context?.close();
    } finally {
      try {
        await proxy?.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, baseline, candidate, ...extra] = process.argv.slice(2);
  if (mode === '--check-refusal' && baseline && candidate && !extra.length) {
    await run({ baseline, candidate, prepareOriginal: seedForRefusal, positive: false });
  } else if (
    ['--check-original', '--check-original-btc-xmr', '--check-original-btc-xmr-counts'].includes(mode) &&
    baseline &&
    candidate &&
    extra.length === 3
  ) {
    const [closedControl, donorDirectory, disposablePasswordFile] = extra;
    const { originalFundedProfile } = await import('./v032-funded-profile.mjs');
    const passwordBytes = await readFile(disposablePasswordFile);
    try {
      if (!passwordBytes.length || passwordBytes.length > 4096)
        throw Error('Invalid disposable fixture password file.');
      await qualifyFundedUpgrade({
        baseline,
        candidate,
        closedControl,
        pair: mode.startsWith('--check-original-btc-xmr') ? 'btc-xmr' : 'ltc-wow',
        checkCounts: mode === '--check-original-btc-xmr-counts',
        prepareOriginal: originalFundedProfile(donorDirectory),
        password: passwordBytes.toString('hex'),
      });
    } finally {
      passwordBytes.fill(0);
    }
  } else {
    throw Error(
      'Use --check-refusal OLD NEW or --check-original[-btc-xmr[-counts]] OLD ELIGIBLE CLOSED_CONTROL SYNTHETIC_ROWS DISPOSABLE_PASSWORD_FILE.',
    );
  }
}
