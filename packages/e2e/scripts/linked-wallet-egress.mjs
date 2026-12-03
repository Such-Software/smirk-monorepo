// Run with a Chromium distribution that supports unpacked extensions.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const root = await mkdtemp(join(tmpdir(), 'smirk-linked-egress-'));
const fixture = join(root, 'extension');
const profile = join(root, 'profile');
const hits = new Set();
const server = createServer((request, response) => {
  hits.add(request.url);
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.end('OK');
});
server.on('upgrade', (request, socket) => {
  hits.add(request.url);
  socket.destroy();
});
const probe = url => {
  void fetch(url + '/http').catch(() => {});
  try { new WebSocket(url.replace('http:', 'ws:') + '/ws'); }
  catch { /* Linked mode refuses before construction. */ }
};
const pageEntry = `
  import {blockLinkedEgress,allowLocalWalletEgress} from './linked-egress';
  import {syncLinkedSockets} from './linked-sockets';
  import {DESKTOP_LINK_KEY} from './desktop-link-state';
  globalThis.link = async () => {
    await blockLinkedEgress();
    await chrome.storage.local.set({[DESKTOP_LINK_KEY]: {stage:'pending'}});
  };
  globalThis.unlink = async () => {
    await chrome.storage.local.remove(DESKTOP_LINK_KEY);
    await allowLocalWalletEgress();
    await syncLinkedSockets();
  };
`;
const workerEntry = `
  import {installLinkedSocketWorker} from './linked-sockets';
  installLinkedSocketWorker();
  chrome.runtime.onInstalled.addListener(() => {});
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (!message.probe) return false;
    (${probe.toString()})(message.probe);
    reply(true);
    return false;
  });
`;
let context;
let page;
let id;
async function launch() {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    executablePath: process.env.SMIRK_TEST_CHROMIUM,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--disable-extensions-except=' + fixture, '--load-extension=' + fixture, '--disable-background-networking'],
  });
  if (!id) {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', {timeout: 10000});
    id = new URL(worker.url()).hostname;
  }
  page = await context.newPage();
  await page.goto('chrome-extension://' + id + '/page.html');
  // Wake the worker through its installed listener on a browser restart.
  await page.evaluate(() => chrome.runtime.sendMessage({type:'SYNC_LINKED_SOCKETS'}));
}
try {
  await mkdir(fixture);
  await writeFile(join(fixture, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Linked wallet network check', version: '1',
    permissions: ['storage', 'declarativeNetRequestWithHostAccess'], host_permissions: ['<all_urls>'],
    background: { service_worker: 'worker.js' },
  }));
  await writeFile(join(fixture, 'page.html'), '<script src="page.js"></script>');
  for (const [file, contents] of Object.entries({page: pageEntry, worker: workerEntry})) {
    await build({stdin: {contents, resolveDir: fileURLToPath(new URL('../../extension/src/', import.meta.url))},
      bundle: true, outfile: join(fixture, file + '.js')});
  }
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function check(stage, allowed) {
    const prefix = '/' + stage + '/';
    await page.evaluate(probe, origin + prefix + 'page');
    await page.evaluate(url => chrome.runtime.sendMessage({probe:url}), origin + prefix + 'worker');
    if (allowed) {
      for (let i = 0; i < 50 && [...hits].filter(s => s.startsWith(prefix)).length < 4; i++) await delay(50);
    } else await delay(250);
    for (const contextName of ['page','worker']) {
      for (const channel of ['http','ws']) {
        const path = prefix + contextName + '/' + channel;
        assert.equal(hits.has(path), allowed, path);
      }
    }
  }
  await launch();
  await check('direct', true);
  await page.evaluate(() => link());
  await check('paired', false);
  await context.close();
  await launch();
  await check('restart', false);
  await (await context.newPage()).goto(origin + '/site');
  assert.ok(hits.has('/site'));
  await page.evaluate(() => unlink());
  await check('unlinked', true);
  console.log('Linked wallet HTTP and sockets isolated before and after browser restart.');
} finally {
  await context?.close();
  server.closeAllConnections();
  server.close();
  await rm(root, {recursive: true, force: true});
}
