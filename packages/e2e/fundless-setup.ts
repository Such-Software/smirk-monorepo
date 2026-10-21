/** Explicit runtime-selection admission; ordinary global-setup.ts stays intact. */
import type { FullConfig } from '@playwright/test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lstatSync, realpathSync } from 'node:fs';
import { assertPrivateCapture } from './capture-policy.mjs';
import { proveBuild } from './fixtures/E-swaps-build.mjs';
import { localEndpoint, RELEASE } from './fixtures/fundless-release.mjs';
import { assertNativeDenials } from './fixtures/fundless-sandbox.mjs';

export async function assertLocalCapabilities(base: string): Promise<void> {
  const response = await fetch(`${base}/capabilities`, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (!response.ok) throw new Error('The disposable capability endpoint refused.');
  const caps = await response.json();
  if (typeof caps.contract_version !== 'number' || caps.features?.nostr_native_auth !== true ||
      caps.registration?.payment_required !== false || caps.registration?.invite_required !== false ||
      ['btc', 'ltc', 'xmr', 'wow', 'grin'].some(asset => caps.chains?.[asset]?.enabled !== false)) {
    throw new Error('The disposable backend must advertise Nostr registration, no registration gates and every chain disabled.');
  }
}

export default async function setup(config: FullConfig): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('This lane admits only the reviewed macOS sandbox.');
  for (const project of config.projects) {
    assertPrivateCapture(project.use);
    if (project.retries !== 0) throw new Error('Fundless qualification does not retry wallet actions.');
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const reporters = ['private-reporter.ts', 'skip-guard-reporter.ts'].map(file => join(here, file));
  if (config.workers !== 1 || config.preserveOutput !== 'never' || !config.quiet ||
      config.reporter.length !== reporters.length || config.reporter.some(([file]) => !reporters.includes(file))) {
    throw new Error('Fundless qualification requires the private reporters, one worker and no retained browser output.');
  }
  const root = process.env.FUNDLESS_ROOT ?? '';
  if (!/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+$/.test(root) || realpathSync(root) !== root ||
      !lstatSync(root).isDirectory() || (lstatSync(root).mode & 0o077) !== 0 || lstatSync(root).uid !== process.getuid?.()) {
    throw new Error('A new owner-only private fixture directory is required.');
  }
  const backend = localEndpoint(process.env.FUNDLESS_BACKEND_URL, '/api/v1');
  const origin = localEndpoint(process.env.FUNDLESS_ORIGIN_URL, '');
  if (backend.port === origin.port) throw new Error('The origin and backend must use separate fixture ports.');
  await assertNativeDenials(Number(process.env.FUNDLESS_DENIED_PORT));
  proveBuild({ distDir: join(root, 'extension'), zipPath: join(root, 'release.zip'), expectZipSha256: RELEASE.zipSha256 });
  await assertLocalCapabilities(backend.url);
}
