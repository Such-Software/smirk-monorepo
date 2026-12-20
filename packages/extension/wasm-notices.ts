import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Include source notices with both packaged copies of the WASM library. */
export function writeWasmNotices(wasmDest: string, vendor: string): void {
  const read = (name: string) => readFileSync(join(vendor, name), 'utf8');
  const owners = new Set<string>();
  for (const folder of ['include', 'src']) {
    for (const file of readdirSync(join(vendor, folder), { recursive: true })) {
      if (!/\.[ch]$/.test(file)) continue;
      for (const line of read(join(folder, file)).split('\n')) {
        const notice = line.match(/^\s*\*\s+(Copyright \(c\) .+?)\s*\*?$/i);
        if (notice?.[1]) owners.add(notice[1]);
      }
    }
  }
  const bsd = read('src/modules/ed25519/sha512/hash_sha512_cp.h').match(/\/\*-[\s\S]*?\*\//)?.[0];
  if (!bsd?.includes('Colin Percival') || !owners.size) throw new Error('Incomplete WASM copyright notices');
  writeFileSync(join(wasmDest, 'THIRD-PARTY-NOTICES.txt'), [
    'BasicSwap secp256k1', ...Array.from(owners).sort(), read('COPYING'),
    'SHA-512', bsd,
    'Ed25519 ref10 attribution and provenance', read('LICENSE_INVENTORY.md'),
    read('notices/libsodium-candidate-LICENSE'),
  ].join('\n'));
}
