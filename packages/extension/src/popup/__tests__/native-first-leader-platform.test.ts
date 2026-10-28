import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { closedPrivateNativeModule } from '../../../../e2e/fixtures/closed-private-native-module';

test('closed private builds bind the real browser fallback and reject every native action',async()=>{
  const root=fileURLToPath(new URL('../../../../../',import.meta.url));
  const result=await build({stdin:{contents:"export * from '@smirk/internal/native-first-leader-platform';",resolveDir:root,loader:'ts'},bundle:true,write:false,platform:'node',format:'esm',logLevel:'silent',plugins:[closedPrivateNativeModule(root)]});
  const api=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0]!.contents).toString('base64'));
  assert.equal(api.FIRST_ORIGINAL_LEADER_SURFACE,'browser');
  assert.throws(()=>api.assertNativeFirstLeaderStorage({}));
  await assert.rejects(api.beginNativeFirstLeaderEnrollment({},new AbortController().signal));
  await assert.rejects(api.checkNativeFirstLeaderEnrollment({}));await assert.rejects(api.closeNativeFirstLeaderEnrollment({}));
});
