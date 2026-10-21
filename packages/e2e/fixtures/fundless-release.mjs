import { FundlessRefusal } from './fundless-error.mjs';
/** Explicit run 11979 admission. Does not import the generated live candidate. */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { proveBuild, readZip } from './E-swaps-build.mjs';
import { assertPrivateCapture } from '../capture-policy.mjs';

export const RELEASE = Object.freeze({
  run: 11979,
  version: '0.3.1',
  zipSha256: '9d75a7c3ca62bf6c1634ea1f7771c438231128dbce7f3aa0751675a8a2b7907a',
  declaredApprovedSource: 'eac706b9ff2f4fbdaefe8ba9274f859e8c3ba571',
  backendSource: 'd40bc7039ad9abfa951a80c13ed1a8274272775d',
});

/** Public compiler output only. No runtime environment, profile or DB enters it. */
export function backendBuildTarget(home) {
  let path = home;
  for (const [index, part] of ['Build', 'smirk-fundless', `backend-${RELEASE.backendSource.slice(0, 12)}`, 'target'].entries()) {
    path = join(path, part);
    if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
    const info = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || (index > 0 && (info.mode & 0o077) !== 0)) {
      throw new FundlessRefusal('The fixed compiler cache must be owned, private and free of directory symlinks.');
    }
  }
  return path;
}

export function backendBinaryProof(target) {
  const path = join(target, 'debug', 'smirk-backend-core');
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid?.()) throw new FundlessRefusal('The compiled backend must be an owned regular file.');
  return { source: RELEASE.backendSource, sha256: createHash('sha256').update(readFileSync(path)).digest('hex'), verification: 'cargo-locked-offline' };
}

export function localEndpoint(value, path) {
  // Match before URL normalization: aliases, credentials and path rewrites refuse.
  const match = String(value ?? '').match(/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})(\/api\/v1|\/)?$/);
  const port = Number(match?.[1]);
  if (!match || port < 1024 || port > 65535 || (match[2] ?? '') !== path) {
    throw new FundlessRefusal('Fundless endpoint must be a canonical literal-loopback URL with the required path and an unprivileged port.');
  }
  return { url: value, port };
}

export function assertFundlessEnvironment(env = process.env) {
  assertPrivateCapture({}, env);
  for (const name of Object.keys(env)) {
    if (/MNEMONIC|PRIVATE_KEY|SEED_PHRASE|^E2E_WALLET|^E2E_LIVE(?:_|$)|^ALLOW_PROD_WRITES$|^EXTENSION_DIST$|^NODE_OPTIONS$|^NODE_EXTRA_CA_CERTS$|^SSLKEYLOGFILE$/.test(name)) {
      throw new FundlessRefusal('Fundless lane refuses custody, existing build/profile, runtime injection and production-write inputs.');
    }
  }
}

export function proveRelease(zipPath, distDir) {
  let buffer;
  try { buffer = readFileSync(zipPath); }
  catch { throw new FundlessRefusal('The selected release zip is not readable.'); }
  if (createHash('sha256').update(buffer).digest('hex') !== RELEASE.zipSha256) {
    throw new FundlessRefusal('The selected zip is not the reviewed run 11979 Chrome artifact.');
  }
  const files = readZip(buffer);
  mkdirSync(distDir, { mode: 0o700 });
  for (const [name, data] of files) {
    const target = join(distDir, name);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, data, { flag: 'wx', mode: 0o600 });
  }
  const proof = proveBuild({ distDir, zipPath, expectZipSha256: RELEASE.zipSha256 });
  if (proof.manifestVersion !== RELEASE.version) throw new FundlessRefusal('The release manifest version differs.');
  // A caller can rename public bytes; its filename is not qualification evidence.
  delete proof.zip.file;
  return proof;
}
