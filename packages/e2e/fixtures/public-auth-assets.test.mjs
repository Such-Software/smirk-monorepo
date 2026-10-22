import assert from 'node:assert/strict';
import test from 'node:test';
import { publicAssetInventory } from './public-auth-assets.mjs';

const blob = 'ab'.repeat(20);
const row = (path, hash = blob, mode = '100644') => `${mode} blob ${hash}\thtml/${path}\0`;
const auth = row('js/network/smirkAuth.js');

test('static route manifest is deterministic, source-bound and excludes HTML or documentation', () => {
  const first = publicAssetInventory(Buffer.from(auth + row('styles/a.css') + row('assets/a.m4a') + row('index.html') + row('README.md')));
  const reordered = publicAssetInventory(Buffer.from(row('README.md') + row('styles/a.css') + auth + row('index.html') + row('assets/a.m4a')));
  assert.equal(first.manifestSha256, reordered.manifestSha256);
  assert.deepEqual(first.assets, ['/assets/a.m4a', '/js/network/smirkAuth.js', '/styles/a.css']);
  const changed = publicAssetInventory(Buffer.from(row('js/network/smirkAuth.js', 'cd'.repeat(20)) + row('styles/a.css') + row('assets/a.m4a')));
  assert.notEqual(first.manifestSha256, changed.manifestSha256);
});

test('links, nonpublic paths, aliases, duplicate routes and malformed tree records refuse', () => {
  for (const bad of [row('link.js', blob, '120000'), row('../escape.js'), row('a//b.js'), row('percent%20.js'),
    row('js/network/smirkAuth.js'), '100644 blob ' + blob + '\tsrc/private.js\0', row('script.js').slice(0, -1)]) {
    assert.throws(() => publicAssetInventory(Buffer.from(auth + bad)));
  }
  assert.throws(() => publicAssetInventory(Buffer.from(row('index.html'))));
  assert.throws(() => publicAssetInventory('caller-list'));
});
