// Fixed public inputs only. No proof, witness, seed, wallet or network access.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
const [wasm, native] = process.argv.slice(2);
assert(wasm && native, 'Pass the release mapping wasm and native fixture');
const module = await WebAssembly.compile(await readFile(wasm));
assert.deepEqual(WebAssembly.Module.imports(module), []);
assert.deepEqual(WebAssembly.Module.exports(module).map(x=>[x.name,x.kind]).sort(),
  [['memory','memory'],['run_mapping_workload','function']].sort());
const instance = await WebAssembly.instantiate(module, {});
assert.equal(instance.exports.run_mapping_workload.length, 0);
const memory=instance.exports.memory;
assert(memory.buffer.byteLength <= 16*1024*1024);
const exceed = 257-memory.buffer.byteLength/65536;
assert.throws(()=>memory.grow(exceed), RangeError, 'Fixture memory cannot exceed16MiB');
const samples=[];
for (let i=0;i<3;i++) {
  const child=spawnSync(native,[],{timeout:120000,maxBuffer:4096});
  assert.equal(child.status,0,'Native public mapping workload must succeed');
  const result=JSON.parse(child.stdout.toString());
  assert.equal(result.mapping_pairs,756);assert.equal(result.rounds_per_lane,1000);assert.equal(result.producer,false);
  const cpu=process.cpuUsage(),start=performance.now();
  const pointer=instance.exports.run_mapping_workload()>>>0;
  const elapsed_ms=performance.now()-start,cpu_us=process.cpuUsage(cpu);
  assert(pointer+32<=memory.buffer.byteLength);
  const digest=Buffer.from(memory.buffer,pointer,32).toString('hex');
  assert.equal(digest,result.digest);
  samples.push({native_elapsed_ns:result.elapsed_ns,wasm_elapsed_ms:elapsed_ms,wasm_cpu_us:cpu_us,wasm_memory_bytes:memory.buffer.byteLength});
}
// Independent public integer check for the C generator-format residue prefix.
const generator=await readFile(new URL('../crates/swap-core/vendor/basicswap-secp256k1/src/modules/generator/main_impl.h',import.meta.url),'utf8');
const prime=(1n<<256n)-(1n<<32n)-977n;
function pow(base,exponent) {let out=1n;for(;exponent;exponent>>=1n){if(exponent&1n)out=out*base%prime;base=base*base%prime;}return out;}
for(const [name,prefix] of [['g',10],['h',11]]) {
  const body=generator.split(`secp256k1_generator_const_${name} =`)[1].split('};')[0];
  const hex=[...body.matchAll(/0x([0-9a-f]{2})/g)].map(x=>x[1]).join('');assert.equal(hex.length,128);
  const y=BigInt('0x'+hex.slice(64));assert.equal(11 ^ Number(pow(y,(prime-1n)/2n)===1n),prefix);
}
console.log(JSON.stringify({ok:true,mapping_pairs:756,sha256_chain_rounds:1512000,samples,
  limits:'Public mapping-only release workload. No complete proof, runtime admission budget, heap allocation instrumentation, stack high-water or compiled constant-time claim.'}));
