#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const path = process.argv[2];
if (!path) throw new Error('Pass the compiled fixed-fixture WASM smoke module');
const module = await WebAssembly.compile(await readFile(path));
assert.deepEqual(WebAssembly.Module.imports(module), [], 'safe Rust verifier smoke must need no host imports');
const exportedFunctions = WebAssembly.Module.exports(module).filter(item => item.kind === 'function').map(item => item.name).sort();
assert.deepEqual(exportedFunctions, ['refuse_wrong_public_inputs', 'verify_retained_public_fixture'], 'only fixed public-fixture harness functions may be exported');
const instance = await WebAssembly.instantiate(module, {});
assert.equal(instance.exports.verify_retained_public_fixture(), 1, 'retained proof and encrypted signature must verify through Rust');
assert.equal(instance.exports.refuse_wrong_public_inputs(), 1, 'safe Rust verifier must refuse wrong public inputs');
console.log('BasicSwap safe Rust API: retained public fixture and binding refusals passed in WASM without imports.');
