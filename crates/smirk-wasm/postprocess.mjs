#!/usr/bin/env node
// Source-owned postprocessing for the pinned wasm-bindgen no-modules grammar.
// The observer exposes compiled-code identity only, never an instance or memory.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const envStub = `\
const __smirk_env_stub = {
    malloc: () => { throw new Error('smirk-wasm: env.malloc invoked unexpectedly'); },
    free: () => {},
    calloc: () => { throw new Error('smirk-wasm: env.calloc invoked unexpectedly'); },
    realloc: () => { throw new Error('smirk-wasm: env.realloc invoked unexpectedly'); },
    abort: () => { throw new Error('smirk-wasm: env.abort invoked'); },
    fprintf: () => 0,
    printf: () => 0,
    sprintf: () => 0,
    snprintf: () => 0,
    vfprintf: () => 0,
    fputs: () => 0,
    fflush: () => 0,
    exit: () => { throw new Error('smirk-wasm: env.exit invoked'); },
    stderr: 0,
    stdout: 0,
    stdin: 0,
};
const import1 = __smirk_env_stub;
const import2 = __smirk_env_stub;
const import3 = __smirk_env_stub;
const import4 = __smirk_env_stub;
const import5 = __smirk_env_stub;
`;


const declaration = '    let wasmModule, wasmInstance, wasm;';
const finalize = '    function __wbg_finalize_init(instance, module) {\n';
const start = '        wasm.__wbindgen_start();\n';
const returns = '    return Object.assign(__wbg_init, { initSync }, exports);';
const state = `    // Smirk readonly initialized module observer v1.
    let __smirk_wasm_init_generation = 0n;
    let __smirk_wasm_init_ready = false;
`;
const attempt = `        __smirk_wasm_init_ready = false;
        __smirk_wasm_init_generation += 1n;
`;
const ready = '        __smirk_wasm_init_ready = true;\n';
const observer = `    Object.defineProperty(__wbg_init, '__smirkReadInitializedModule', {
        configurable: false,
        enumerable: false,
        writable: false,
        value: function () {
            return Object.freeze({ module: wasmModule,
                generation: __smirk_wasm_init_generation, ready: __smirk_wasm_init_ready });
        }
    });
`;
function count(source, needle) { return source.split(needle).length - 1; }
function unique(source, needle, label) {
  if (count(source, needle) !== 1) throw new Error(`postprocess: unsupported ${label} grammar`);
}

/** Pure transform for generated public glue; no module initialization or I/O. */
export function postprocessNoModules(source) {
  if (typeof source !== 'string' || source.includes('\r')) throw new Error('postprocess: unsupported source encoding');
  let src = source;
  if (src.includes('require("env")')) {
    const before = src;
    src = src.replace(/(?:\s+const import\d+ = require\("env"\);)+/, '\n' + envStub.replace(/\n/g, '\n    '));
    if (src === before || src.includes('require("env")')) throw new Error('postprocess: unsupported env import grammar');
  }
  unique(src, declaration, 'module declaration');
  unique(src, finalize, 'finalize'); unique(src, start, 'start'); unique(src, returns, 'export return');
  const instrumented = src.includes('__smirkReadInitializedModule') || src.includes('__smirk_wasm_init_');
  if (instrumented) {
    unique(src, state + declaration, 'observer state');
    unique(src, finalize + attempt, 'observer attempt');
    unique(src, start + ready, 'observer readiness');
    unique(src, observer + returns, 'readonly observer');
    unique(src, '__smirkReadInitializedModule', 'observer name');
  } else {
    src = src.replace(declaration, state + declaration)
      .replace(finalize, finalize + attempt)
      .replace(start, start + ready)
      .replace(returns, observer + returns);
  }
  const esm = 'export { wasm_bindgen };';
  if (!src.includes(esm)) src += '\n' + esm + '\n';
  unique(src, esm, 'ES module export');
  return src;
}

// Existing CLI target and build entry points remain unchanged.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = join(dirname(fileURLToPath(import.meta.url)), 'pkg', 'smirk_wasm.js');
  writeFileSync(target, postprocessNoModules(readFileSync(target, 'utf8')));
  console.log('postprocess: patched env imports, readonly module observer and ESM export.');
}
