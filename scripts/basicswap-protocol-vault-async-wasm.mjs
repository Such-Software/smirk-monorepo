// Fixed, fundless scheduler cases also exercised by native unit tests.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const [path] = process.argv.slice(2);
assert(path, 'Pass the synthetic async-vault fixture wasm');
const bytes = await readFile(path);
assert(bytes.length <= 8 * 1024 * 1024, 'Bounded fixture module');
const module = await WebAssembly.compile(bytes);
assert.deepEqual(WebAssembly.Module.imports(module), []);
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
  return Array.from({ length: count }, read);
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
    return { name, kind: bytes[cursor++], index: uint() };
  }));
  assert(cursor <= end); cursor = end;
}
assert(memory && memory[0] <= memory[1] && memory[1] === 512, '32 MiB memory ceiling');
// Inherited fixed secp helpers are inspected, never invoked by this runner.
const expected = {
  synthetic_async_case: [[0x7f], [0x7f]],
  rustsecp256k1_v0_10_0_default_error_callback_fn: [[0x7f, 0x7f], []],
  rustsecp256k1_v0_10_0_default_illegal_callback_fn: [[0x7f, 0x7f], []],
  rustsecp256k1_v0_10_0_context_destroy: [[0x7f], []],
  rustsecp256k1_v0_10_0_context_create: [[0x7f], [0x7f]],
};
assert.deepEqual(Object.fromEntries(exports.filter(x => x.kind === 0).map(x => [x.name, types[functions[x.index]]])), expected);
assert.deepEqual(exports.filter(x => x.kind !== 0).map(x => [x.name, x.kind]), [['memory', 2]]);
const instance = await WebAssembly.instantiate(module, {});
const cases = [
  [1, 'success, both roles and directions'],
  [2, 'unpolled reservation and revocation'],
  [3, 'cancellation at every scheduled phase'],
  [4, 'final-boundary revocation'],
  [5, 'malformed acknowledgements and readback'],
  [6, 'abort, uncertain commit and lost reply'],
  [7, 'atomic fences, revisions and orphan refusal'],
  [8, 'fresh clock and identity at every continuation'],
  [9, 'ciphertext and observation-only recovery'],
  [10, 'supervised cleanup survives caller cancellation'],
  [11, 'handle drop revokes its outstanding operation'],
];
for (const [id, name] of cases) {
  assert.equal(instance.exports.synthetic_async_case(id), 1, name);
  console.log(`PASS ${name}`);
}
assert.equal(instance.exports.synthetic_async_case(0), 0);
assert.equal(instance.exports.synthetic_async_case(0xffffffff), 0);
console.log('Synthetic native-equivalent async cases pass in bounded no-import WASM; no platform qualification.');
