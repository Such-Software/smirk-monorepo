// Synthetic-only native/WASM comparison. No entropy or artifact pairs printed.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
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
// Only the synthetic fixture entrypoint. The fixed C verifier exports no API.
const expected = {
  synthetic_proof_digest: [[0x7e, 0x7e, 0x7e, 0x7e, 0x7f, 0x7f], [0x7f]],
};
const actual = Object.fromEntries(exports.filter(x => x.kind === 0).map(x => [x.name, types[functions[x.index]]]));
assert.deepEqual(actual, expected);
assert.deepEqual(exports.filter(x => x.kind !== 0).map(x => [x.name, x.kind]).sort(),
  [['memory', 2]]);
const instance = await WebAssembly.instantiate(module, {});
const samples=[];
for (let scenario=0;scenario<5;scenario++) {
  for (let repetition=0;repetition<3;repetition++) {
    const entropy=randomBytes(32),context=(scenario+repetition)%4;
    const startNative=performance.now();
    const child=spawnSync(native,[],{input:Buffer.concat([Buffer.from([scenario,context]),entropy]),timeout:120000,maxBuffer:65536});
    const native_ms=performance.now()-startNative;
    assert.equal(child.status,0,'Complete native synthetic proof must succeed');assert.equal(child.stdout.length,48893);
    const expectedDigest=createHash('sha256').update(child.stdout).digest();
    const words=[0,8,16,24].map(offset=>entropy.readBigUInt64BE(offset));
    const cpu=process.cpuUsage(),start=performance.now();
    const pointer=instance.exports.synthetic_proof_digest(...words,scenario,context)>>>0;
    const wasm_ms=performance.now()-start,cpu_us=process.cpuUsage(cpu);
    assert(pointer>0 && pointer+44<=instance.exports.memory.buffer.byteLength);
    const result=Buffer.from(instance.exports.memory.buffer,pointer,44);
    assert(result.subarray(0,32).equals(expectedDigest),'Full public proof digest must match');
    assert(result.readUInt32LE(32)<=256*1024);assert.equal(result.readUInt32LE(36),756);assert.equal(result.readUInt32LE(40),3024);
    samples.push({scenario,context,repetition,native_ms,wasm_ms,cpu_us,workspace_capacity_bytes:result.readUInt32LE(32),wasm_memory_bytes:instance.exports.memory.buffer.byteLength});
    entropy.fill(0);child.stdout.fill(0);
  }
}
assert.equal(instance.exports.synthetic_proof_digest(0n,0n,0n,0n,255,0),0);
console.log(JSON.stringify({ok:true,complete_proof_bytes:48893,mapping_pairs:756,rounds_per_lane:1000,samples,
  limits:'Transient synthetic entropy and publicly known witness families only. Digest equality of complete public proof bytes, not production authority. Capacity metric excludes allocator overhead, C verifier and stack; timing distributions are diagnostics, not constant-time assurance. Host-readable fixture memory, no signer or secret import API.'}));
