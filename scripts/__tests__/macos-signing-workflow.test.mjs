/** macOS signing follows the v0.3.1 shape: tauri-action signs and notarizes, the DMG step finishes the image. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import yaml from 'js-yaml';
const workflow=yaml.load(readFileSync(fileURLToPath(new URL('../../.gitea/workflows/desktop-build.yml',import.meta.url)),'utf8'));
const steps=workflow.jobs.build.steps;
const APPLE=['APPLE_CERTIFICATE','APPLE_CERTIFICATE_PASSWORD','APPLE_SIGNING_IDENTITY','APPLE_TEAM_ID','APPLE_API_ISSUER','APPLE_API_KEY','APPLE_API_KEY_PATH'];
test('macOS signs and notarizes through tauri-action with the Apple inputs and the updater key',()=>{
 const action=steps.find(step=>step.uses?.startsWith('tauri-apps/tauri-action@'));
 assert.ok(action);
 assert.equal(action.if,undefined,'One action step serves every platform');
 for(const name of APPLE)assert.ok(action.env[name],`tauri-action lacks ${name}`);
 assert.ok(action.env.TAURI_SIGNING_PRIVATE_KEY);
 const enforce=steps.find(step=>step.name==='Enforce build success (macOS/Linux)');
 assert.ok(enforce);assert.match(enforce.if,/matrix\.os_label != 'windows'/);
});
test('macOS uses a plain persistent runner label with no per-run enrollment or synthetic self-test',()=>{
 assert.equal(workflow.jobs.build['runs-on'],'${{ matrix.runner }}');
 const mac=workflow.jobs.build.strategy.matrix.include.find(row=>row.os_label==='macos');
 assert.equal(mac.runner,'macos-latest');
 const text=readFileSync(fileURLToPath(new URL('../../.gitea/workflows/desktop-build.yml',import.meta.url)),'utf8');
 assert.equal(text.includes('smirk-owned-macos'),false);
 assert.equal(steps.some(step=>/macos-signing-keychain\.native/.test(step.run??'')),false);
 assert.equal(steps.some(step=>step.run==='bash scripts/ci/build-sign-macos.sh'),false);
});
test('the hand-build fallback refuses without its inputs and never traces or prints them',async()=>{
 const {spawnSync}=await import('node:child_process');
 const path=fileURLToPath(new URL('../ci/build-sign-macos-local.sh',import.meta.url));
 const source=readFileSync(path,'utf8');
 assert.equal(/^\s*set -[a-z]*x/m.test(source),false);
 const run=spawnSync('/bin/bash',[path],{env:{PATH:process.env.PATH},cwd:fileURLToPath(new URL('../../',import.meta.url)),encoding:'utf8'});
 assert.notEqual(run.status,0);assert.match(run.stderr,/APPLE_CERTIFICATE is not set/);
});
