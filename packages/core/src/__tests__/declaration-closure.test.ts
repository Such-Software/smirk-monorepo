/** Verify built package types without loading a host's private runtime declarations. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

test('a standalone consumer resolves every public wallet declaration with library checks enabled', () => {
 const file = fileURLToPath(new URL('./standalone-type-consumer.ts', import.meta.url));
 const input = `import type { WalletKeystore } from '@smirk/core';
 export type WalletContext = typeof WalletKeystore;
 export type OrdinaryDesktopContext = ReturnType<typeof WalletKeystore.assertOrdinaryDesktopContext>;
 export type FollowerDesktopContext = ReturnType<typeof WalletKeystore.assertOrdinaryFollowerDesktopContext>;
 export type ReverseMakerContext = ReturnType<typeof WalletKeystore.assertOrdinaryReverseMakerDesktopContext>;
 export type ReverseRequesterContext = ReturnType<typeof WalletKeystore.assertOrdinaryReverseRequesterDesktopContext>;`;
 const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: false,
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: ['node'] };
 const host = ts.createCompilerHost(options), original = host.getSourceFile.bind(host);
 host.getSourceFile = (name, version, onError, fresh) => name === file
  ? ts.createSourceFile(name, input, version, true) : original(name, version, onError, fresh);
 const program = ts.createProgram([file], options, host);
 const diagnostics = ts.getPreEmitDiagnostics(program).map(row => ({ code: row.code, file: row.file ? basename(row.file.fileName) : null }));
 assert.deepEqual(diagnostics, [], 'The built Core package must supply its complete public type closure.');
});
