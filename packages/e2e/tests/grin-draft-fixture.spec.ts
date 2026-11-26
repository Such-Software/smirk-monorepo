/** Real Grin slatepack screens, closed and reopened, over a loopback page. No backend, no chain, no keys. */
import { test } from '../fixtures/private-test';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { grinDraftBuildOptions } from '../fixtures/grin-browser-builders';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
let server: Server, base = '';
test.beforeAll(async () => {
  const out = await build(grinDraftBuildOptions(root));
  const js = out.outputFiles[0]!.text;
  server = createServer((req, res) => {
    if (req.url === '/fixture.js') { res.setHeader('content-type', 'text/javascript'); res.end(js); }
    else if (req.url === '/') { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>Grin draft fixture</title><div id="root"></div>'); }
    else { res.statusCode = 404; res.end(); }
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => { if (server) await new Promise<void>(r => server.close(() => r())); });

async function open(page: Page, screen: 'paste' | 'send-exchange') {
  await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.goto(base);
  await page.addScriptTag({ type: 'module', url: `${base}/fixture.js` });
  await page.waitForFunction(() => Object.hasOwn(globalThis, 'grinDraftFixture'));
  await page.evaluate((s) => (globalThis as any).grinDraftFixture.mount(s), screen);
}

test('a half-pasted incoming slatepack survives closing the popup, even immediately after typing', async ({ context }) => {
  const DRAFT = 'BEGINSLATEPACK. e2e draft not a real slate ENDSLATEPACK.';
  const a = await context.newPage();
  await open(a, 'paste');
  await a.getByTestId('grin-incoming').fill(DRAFT);
  await a.waitForTimeout(700);
  await a.close();
  const b = await context.newPage();
  await open(b, 'paste');
  await expect(b.getByTestId('grin-incoming')).toHaveValue(DRAFT);
  await b.getByTestId('grin-incoming').fill(`${DRAFT} more`);
  await b.close(); // immediately: the pagehide/unmount flush must keep it
  const c = await context.newPage();
  await open(c, 'paste');
  await expect(c.getByTestId('grin-incoming')).toHaveValue(`${DRAFT} more`);
});

test('a pasted reply on the sender\'s exchange step survives closing the popup', async ({ context }) => {
  const REPLY = 'BEGINSLATEPACK. e2e reply not a real slate ENDSLATEPACK.';
  const a = await context.newPage();
  await open(a, 'send-exchange');
  await a.getByTestId('grin-response').fill(REPLY);
  await a.waitForTimeout(700);
  await a.close();
  const b = await context.newPage();
  await open(b, 'send-exchange');
  await expect(b.getByTestId('grin-response')).toHaveValue(REPLY);
});
