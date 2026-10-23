// Actual full encrypted exchange with the same retained follower and leader owners.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
const [path, native] = process.argv.slice(2);
assert(path && native, 'Pass the native_leader_recovery WASM and native fixture paths');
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
  synthetic_native_leader_recovery_digest_word: [[0x7f], [0x7f]],
  rustsecp256k1_v0_10_0_default_error_callback_fn: [[0x7f, 0x7f], []],
  rustsecp256k1_v0_10_0_default_illegal_callback_fn: [[0x7f, 0x7f], []],
  rustsecp256k1_v0_10_0_context_destroy: [[0x7f], []],
  rustsecp256k1_v0_10_0_context_create: [[0x7f], [0x7f]],
};
assert.deepEqual(Object.fromEntries(exports.filter(x => x.kind === 0).map(x => [x.name, types[functions[x.index]]])), expected);
assert.deepEqual(exports.filter(x => x.kind !== 0).map(x => [x.name, x.kind]), [['memory', 2]]);
const start=performance.now();
const nativeRun=spawnSync(native,[],{encoding:'utf8',timeout:120000,maxBuffer:4096});
assert.equal(nativeRun.status,0,'Native fixed native_leader_recovery fixture failed');
assert.match(nativeRun.stdout,/^[0-9a-f]{64}\n$/,'Public digest only');
const nativeMs=performance.now()-start;
const instance=await WebAssembly.instantiate(module,{});
assert.equal(instance.exports.synthetic_native_leader_recovery_digest_word(8),0);
const begin=performance.now();
const digest=Array.from({length:8},(_,i)=>(instance.exports.synthetic_native_leader_recovery_digest_word(i)>>>0).toString(16).padStart(8,'0')).join('');
assert.equal(digest,nativeRun.stdout.trim(),'Native/WASM complete native_leader_recovery flow differs');
console.log(JSON.stringify({ok:true,flow:'same_leader_msg3_recovery_encrypted_metadata_only',public_digest:digest,native_ms:nativeMs,wasm_ms:performance.now()-begin,network:false,funding_ready:false}));
