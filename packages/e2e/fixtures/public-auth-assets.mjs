/** Static request authority comes from the exact reviewed game's committed public tree. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { assertGameSource } from './fundless-game.mjs';
import { PUBLIC_AUTH } from './public-auth-policy.mjs';
import { FundlessRefusal } from './fundless-error.mjs';

const tree = '403a7de5c222143ae6643c6ab1bfa175fbc9cc5f';
const extensions = new Set(['js', 'css', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'ttf', 'woff', 'woff2', 'json', 'm4a']);
const refuse = () => { throw new FundlessRefusal('Public auth static source inventory refused; private details withheld.'); };

export function publicAssetInventory(raw) {
  if (!Buffer.isBuffer(raw) || raw.length > 2 * 1024 * 1024 || raw.at(-1) !== 0) refuse();
  const entries = [], seen = new Set();
  for (const line of raw.toString('utf8').slice(0, -1).split('\0')) {
    const match = /^(100644|100755) blob ([0-9a-f]{40})\thtml\/([A-Za-z0-9_./-]+)$/.exec(line);
    if (!match || /(?:^|\/)\.{1,2}(?:\/|$)/.test(match[3]) || match[3].includes('//')) refuse();
    const path = '/' + match[3];
    if (seen.has(path)) refuse(); seen.add(path);
    const extension = /\.([a-z0-9]+)$/.exec(path)?.[1];
    if (!extensions.has(extension)) continue;
    entries.push({ path, blob: match[2] });
  }
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (!entries.length || !entries.some(entry => entry.path === '/js/network/smirkAuth.js')) refuse();
  const manifest = { schema: 'smirk-public-auth-static-source-v1', candidate: PUBLIC_AUTH.candidate, tree, entries };
  return { assets: entries.map(entry => entry.path), manifestSha256: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'), candidate: PUBLIC_AUTH.candidate, tree };
}

export function derivePublicAuthAssets(source) {
  try {
    const info = lstatSync(source);
    if (realpathSync(source) !== source || !info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022)) refuse();
    assertGameSource(source);
    const git = args => execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-C', source, ...args], {
      env: { PATH: '/usr/bin:/bin' }, timeout: 10000, maxBuffer: 2 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (git(['remote', 'get-url', 'origin']).toString('ascii').trim() !== 'git@github.com:Such-Software/wownerogue.git' ||
        git(['rev-parse', 'HEAD^{tree}']).toString('ascii').trim() !== tree) refuse();
    const result = publicAssetInventory(git(['ls-tree', '-rz', '--full-tree', PUBLIC_AUTH.candidate, '--', 'html']));
    assertGameSource(source);
    return result;
  } catch { refuse(); }
}
