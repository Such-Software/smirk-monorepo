// Synthetic-only native/WASM comparison. No entropy or artifact pairs printed.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const [wasm, native] = process.argv.slice(2);
assert(wasm && native, 'Pass fixture wasm and native fixture executable');
const bytes = await readFile(wasm);
const module = await WebAssembly.compile(bytes);
assert.deepEqual(WebAssembly.Module.imports(module), []);
// Inspect the generated module's types and bounded memory, without calling the
// inherited C exports. This fixture memory is host-readable synthetic material.
let cursor = 8;
const uint = () => {
  let value = 0;
  for (let shift = 0; shift < 35; shift += 7) {
    assert(cursor < bytes.length);
    const byte = bytes[cursor++]; value += (byte & 127) * 2 ** shift;
    if (!(byte & 128)) return value;
  }
  assert.fail('Invalid bounded wasm integer');
};
const vector = (read) => {
  const count = uint(); assert(count <= 100000);
  return Array.from({length: count}, read);
};
const types = [], functions = [], exports = [];
let memory;
while (cursor < bytes.length) {
  const section = bytes[cursor++], size = uint(), end = cursor + size;
  assert(end <= bytes.length);
  if (section === 1) types.push(...vector(() => {
    assert.equal(bytes[cursor++], 0x60);
    return [vector(() => bytes[cursor++]), vector(() => bytes[cursor++])];
  }));
  if (section === 3) functions.push(...vector(uint));
  if (section === 5) {
    assert.equal(uint(), 1); assert.equal(uint(), 1, 'Memory requires an explicit maximum');
    memory = [uint(), uint()];
  }
  if (section === 7) exports.push(...vector(() => {
    const length = uint(), name = bytes.subarray(cursor, cursor += length).toString();
    return {name, kind: bytes[cursor++], index: uint()};
  }));
  assert(cursor <= end); cursor = end;
}
assert(memory && memory[0] <= memory[1] && memory[1] === 512, '32 MiB fixture memory ceiling');
// Exact pinned secp256k1-sys helpers, not a prefix allowlist or signer API.
const expected = {
  synthetic_hash_word: [[0x7e, 0x7e, 0x7e, 0x7e, 0x7f], [0x7f]],
  rustsecp256k1_v0_10_0_default_error_callback_fn: [[0x7f, 0x7f], []],
  rustsecp256k1_v0_10_0_default_illegal_callback_fn: [[0x7f, 0x7f], []],
  rustsecp256k1_v0_10_0_context_destroy: [[0x7f], []],
  rustsecp256k1_v0_10_0_context_create: [[0x7f], [0x7f]],
};
const actual = Object.fromEntries(exports.filter(x => x.kind === 0).map(x => [x.name, types[functions[x.index]]]));
assert.deepEqual(actual, expected);
assert.deepEqual(exports.filter(x => x.kind !== 0).map(x => [x.name, x.kind]).sort(),
  [['memory', 2]]);
const instance = await WebAssembly.instantiate(module, {});
for (let sample=0; sample<4; sample++) {
  const entropy=randomBytes(32);
  const output=spawnSync(native, [], {input:entropy,timeout:30000,maxBuffer:4096});
  assert.equal(output.status,0,'Native synthetic fixture must succeed');
  assert(output.stdout.length>740 && output.stdout.length<820,'Bounded public fixture packet');
  const expected=createHash('sha256').update(output.stdout).digest();
  const words=[0,8,16,24].map(offset=>entropy.readBigUInt64BE(offset));
  for (let index=0;index<8;index++) assert.equal(instance.exports.synthetic_hash_word(...words,index)>>>0,expected.readUInt32BE(index*4));
  entropy.fill(0);output.stdout.fill(0);
}
console.log('Four transient synthetic native/WASM public commitments match; no imports or application signer.');
