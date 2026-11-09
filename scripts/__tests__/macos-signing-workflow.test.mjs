/** Signing inputs belong only to the native Mac lane, never Tauri's importer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import yaml from 'js-yaml';
const workflow=yaml.load(readFileSync(fileURLToPath(new URL('../../.gitea/workflows/desktop-build.yml',import.meta.url)),'utf8'));
const steps=workflow.jobs.build.steps;
// Evaluate only the two simple matrix predicates owned by these signing steps.
function selected(step,platform){
 const predicate=step.if?.match(/^matrix\.os_label (==|!=) '([^']+)'$/);
 assert.ok(predicate,'Signing lane needs an explicit platform comparison');
 return predicate[1]==='=='?platform===predicate[2]:platform!==predicate[2];
}
test('macOS uses the native signing wrapper while other platforms keep the existing action',()=>{
 const native=steps.find(step=>step.run==='bash scripts/ci/build-sign-macos.sh');
 const action=steps.find(step=>step.uses?.startsWith('tauri-apps/tauri-action@'));
 assert.ok(native);assert.ok(action);
 assert.equal(native['continue-on-error']??false,false,'Native signing failure must fail the job');
 for(const platform of ['macos','linux','windows']){
  assert.equal(selected(native,platform),platform==='macos');
  assert.equal(selected(action,platform),platform!=='macos');
 }
 for(const name of ['APPLE_CERTIFICATE','APPLE_CERTIFICATE_PASSWORD','APPLE_SIGNING_IDENTITY'])assert.ok(native.env[name],`Native signer lacks ${name}`);
 for(const name of ['APPLE_CERTIFICATE','APPLE_CERTIFICATE_PASSWORD'])assert.equal(action.env?.[name],undefined,'Tauri action may import a certificate through password argv');
});
test('synthetic native custody checks run before real Mac credentials are exposed to the signer',()=>{
 const synthetic=steps.find(step=>step.run==='node --test scripts/__tests__/macos-signing-keychain.native.test.mjs');
 const native=steps.find(step=>step.run==='bash scripts/ci/build-sign-macos.sh');
 assert.ok(synthetic);assert.ok(native);assert.equal(selected(synthetic,'macos'),true);assert.equal(selected(synthetic,'linux'),false);
 assert.ok(steps.indexOf(synthetic)<steps.indexOf(native));
 assert.equal(synthetic['continue-on-error']??false,false);
 assert.equal(synthetic.env,undefined,'Synthetic custody checks must not receive real signing inputs');
});
