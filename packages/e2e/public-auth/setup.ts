/** Independent public setup. It does not widen or replace fundless-setup.ts. */
import type { FullConfig } from '@playwright/test';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lstatSync, realpathSync } from 'node:fs';
import { assertPrivateCapture } from '../capture-policy.mjs';
import { proveBuild } from '../fixtures/E-swaps-build.mjs';
import { RELEASE, localEndpoint } from '../fixtures/fundless-release.mjs';
import { assertNativeDenials } from '../fixtures/fundless-sandbox.mjs';
import { assertLocalCapabilities } from '../fundless-setup.js';
import { assertPublicAuthSetupChannel, claimPublicAuthSetup } from '../fixtures/public-auth-admission.mjs';
import { derivePublicAuthAssets } from '../fixtures/public-auth-assets.mjs';

export default async function setup(config: FullConfig): Promise<void> {
  assertPublicAuthSetupChannel();
  const here = dirname(dirname(fileURLToPath(import.meta.url)));
  const reporters = ['private-reporter.ts', 'skip-guard-reporter.ts'].map(file => join(here, file));
  if (process.platform !== 'darwin' || config.workers !== 1 || config.preserveOutput !== 'never' || !config.quiet ||
      config.reporter.length !== reporters.length || config.reporter.some(([file]) => !reporters.includes(file))) throw new Error('Public auth requires the contained Mac private reporter lane.');
  for (const project of config.projects) {
    assertPrivateCapture(project.use);
    if (project.retries !== 0) throw new Error('Public auth never retries wallet actions automatically.');
  }
  const root = process.env.PUBLIC_AUTH_ROOT ?? '';
  if (!/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+$/.test(root) || realpathSync(root) !== root ||
      !lstatSync(root).isDirectory() || (lstatSync(root).mode & 0o077) !== 0 || lstatSync(root).uid !== process.getuid?.()) throw new Error('Public auth requires a new private fixture.');
  const backend = localEndpoint(process.env.PUBLIC_AUTH_BACKEND, '/api/v1');
  await assertNativeDenials(Number(process.env.PUBLIC_AUTH_DENIED_PORT));
  proveBuild({ distDir: join(root, 'extension'), zipPath: join(root, 'release.zip'), expectZipSha256: RELEASE.zipSha256 });
  await assertLocalCapabilities(backend.url);
  const assets = derivePublicAuthAssets(process.env.PUBLIC_AUTH_GAME_SOURCE);
  if (!assets || assets.manifestSha256 !== process.env.PUBLIC_AUTH_ASSETS_SHA256) throw new Error('Public auth source asset binding differs.');
  await claimPublicAuthSetup();
}
