import { openServerPicker } from '../fixtures/onboarding-server.js';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type BrowserContext } from '@playwright/test';
import { test } from '../fixtures/private-test.js';
import { qualifyGameLogin } from './game-login.js';
import { openInvoiceGame, createInvoice, denyInvoice } from './invoice-denial.js';

const expect = test.expect;

test('local independent app invoice display and explicit denial, without settlement', async () => {
  const root = process.env.FUNDLESS_ROOT!;
  const profile = join(root, 'profile');
  if (existsSync(profile)) throw new Error('The disposable profile must not already exist.');
  const executablePath = process.env.FUNDLESS_CHROMIUM;
  if (!executablePath) throw new Error('The pinned Chromium executable must be selected by fixture admission.');
  let context: BrowserContext | undefined;
  let password = randomBytes(32).toString('base64url');
  const words: string[] = [];
  let stage = 'launch contained release';
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: true, executablePath,
      proxy: { server: process.env.FUNDLESS_PROXY_URL! },
      args: [
        `--disable-extensions-except=${join(root, 'extension')}`, `--load-extension=${join(root, 'extension')}`,
        '--no-sandbox', '--disable-quic', '--proxy-bypass-list=<-loopback>',
        '--disable-breakpad', '--disable-crash-reporter', '--disable-logging', '--disable-background-networking',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ],
    });
    let [worker] = context.serviceWorkers();
    worker ??= await context.waitForEvent('serviceworker');
    stage = 'check release worker access before onboarding';
    const workerNetwork = await worker.evaluate(async origin => {
      const local = (await fetch(origin, { cache: 'no-store' })).ok;
      let externalDenied = false;
      try { externalDenied = !(await fetch('http://192.0.2.1:18080/fixture-canary')).ok; }
      catch { externalDenied = true; }
      return { local, externalDenied };
    }, process.env.FUNDLESS_ORIGIN_URL!);
    expect(workerNetwork).toEqual({ local: true, externalDenied: true });
    const extensionId = new URL(worker.url()).host;
    const wallet = await context.newPage();
    await wallet.goto(`chrome-extension://${extensionId}/popup.html?ctx=tab`);
    stage = 'select disposable backend before wallet creation';
    await openServerPicker(wallet);
    await wallet.getByTestId('backend-url-input').fill(process.env.FUNDLESS_BACKEND_URL!);
    await wallet.getByTestId('backend-connect-btn').click();
    await wallet.getByTestId('backend-use-btn').click();
    const local = await wallet.evaluate(async expected => {
      const data = await chrome.storage.local.get('smirk_backend_v1');
      return data.smirk_backend_v1?.url === expected && data.smirk_backend_v1?.apiStyle === 'namespaced';
    }, process.env.FUNDLESS_BACKEND_URL!);
    if (!local) throw new Error('Runtime backend selection was not applied.');
    const game = await openInvoiceGame(context);
    if (process.env.FUNDLESS_STAGE === 'invoice-browser-check') {
      stage = 'create one local app invoice before wallet generation';
      await createInvoice(context, game, false);
      return;
    }
    if (process.env.FUNDLESS_STAGE !== 'invoice-denial') throw new Error('An explicit invoice-only stage is required.');
    stage = 'create and verify a newly generated unfunded wallet';
    await wallet.getByTestId('onboarding-create-btn').click();
    await expect(wallet.getByTestId('onboarding-create-seed-word-0')).toBeVisible();
    for (let i = 0; i < 12; i++) words.push((await wallet.getByTestId(`onboarding-create-seed-word-${i}`).innerText()).trim().toLowerCase());
    if (words.some(word => !word)) throw new Error('Fresh generation is incomplete.');
    await wallet.locator('input[type="checkbox"]').first().check();
    await wallet.getByTestId('onboarding-create-backed-up-continue').click();
    await expect(wallet.getByTestId('onboarding-create-continue')).toBeVisible();
    for (let i = 0; i < words.length; i++) {
      const input = wallet.getByTestId(`onboarding-verify-word-${i}`);
      if (await input.count()) await input.fill(words[i]!);
    }
    await wallet.getByTestId('onboarding-create-continue').click(); words.fill('');
    await wallet.getByTestId('onboarding-password-input').fill(password);
    await wallet.getByTestId('onboarding-password-confirm-input').fill(password);
    await wallet.getByTestId('onboarding-set-password-submit').click();
    await wallet.getByTestId('onboarding-setup-finish-btn').click({ timeout: 40_000 });
    await expect(wallet.getByTestId('bottom-nav')).toBeVisible({ timeout: 40_000 });
    stage = 'link the new wallet through actual game authentication';
    await qualifyGameLogin(context, game, password);
    stage = 'create one local app invoice through checkout';
    await createInvoice(context, game, true);
    stage = 'deny the exact released payment prompt and return';
    await denyInvoice(context, game, password);
  } catch (cause) { throw new Error(`Local invoice qualification failed during: ${stage}`, { cause }); }
  finally {
    words.fill(''); password = '';
    await context?.close();
  }
});
