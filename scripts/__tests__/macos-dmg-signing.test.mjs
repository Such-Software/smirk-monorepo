/** The separately notarized disk image must precede artifact provenance. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync,mkdtempSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import yaml from 'js-yaml';
const root=fileURLToPath(new URL('../../',import.meta.url));
const steps=yaml.load(readFileSync(join(root,'.gitea/workflows/desktop-build.yml'),'utf8')).jobs.build.steps;
test('the disk image is signed before artifact provenance and notarization key retirement',()=>{
 const image=steps.find(step=>step.name==='Build, sign and notarize macOS disk image');
 const staging=steps.find(step=>step.name==='Archive bundles (space-free) + stage to runner');
 const keyRemoval=steps.find(step=>step.name==='Remove temporary notarization key');
 assert.ok(image);assert.ok(staging);assert.ok(keyRemoval);assert.ok(steps.indexOf(image)<steps.indexOf(staging));assert.ok(steps.indexOf(image)<steps.indexOf(keyRemoval));
 assert.equal(image['continue-on-error']??false,false);
});
test('notarization submission uses only the logical profile and exact owned keychain',()=>{
 const folder=mkdtempSync(join(tmpdir(),'smirk-notary-arguments-'));
 try{
  // Bash permits a fixed test function to observe this absolute executable call.
  const script=`set -euo pipefail\nsource "$1/scripts/ci/macos-signing-common.sh"\nwork="$2"\nkeychain="$2/owned.keychain-db"\nfunction /usr/bin/xcrun() { builtin printf '%s\\n' "$@" > "$2/call"; }\nfunction /usr/bin/plutil() { builtin printf '%s' Accepted; }\nsmirk_macos_notary_submit "$2/Owned.dmg" "$2/result.json"`;
  // The observer uses a separate variable because submit's positional args are scoped.
  const corrected=script.replace('> "$2/call"','> "$SMIRK_ARGUMENT_CAPTURE"');
  const value=spawnSync('/bin/bash',['-c',corrected,'test',root,folder],{env:{...process.env,SMIRK_ARGUMENT_CAPTURE:join(folder,'call')},encoding:'utf8'});assert.equal(value.status,0,'Profile submission fixture failed');
  const args=readFileSync(join(folder,'call'),'utf8').trimEnd().split('\n');
  const option=name=>{const index=args.indexOf(name);return index<0?undefined:args[index+1]};
  assert.equal(args[0],'notarytool');assert.equal(args[1],'submit');assert.equal(option('--keychain-profile'),'smirk-owned-notary');assert.equal(option('--keychain'),join(folder,'owned.keychain-db'));
  for(const forbidden of ['--key','--key-id','--issuer','--password','--apple-id'])assert.equal(args.includes(forbidden),false);
 }finally{rmSync(folder,{recursive:true,force:true})}
});


test('unknown profile retirement retains private work and fails before deleting its keychain',()=>{
 const folder=mkdtempSync(join(tmpdir(),'smirk-notary-unknown-'));
 try{
  writeFileSync(join(folder,'owned.keychain-db'),'PUBLIC_DUMMY_PRIVATE_STATE',{mode:0o600});
  const script=`set -euo pipefail
source "$1/scripts/ci/macos-signing-common.sh"
work="$2"
keychain="$2/owned.keychain-db"
notary_retirement_unknown=1
function /usr/bin/security() { builtin printf called > "$work/delete-attempted"; return 99; }
trap smirk_macos_signing_cleanup EXIT
exit 0`;
  const value=spawnSync('/bin/bash',['-c',script,'test',root,folder],{encoding:'utf8'});assert.notEqual(value.status,0);
  // Retained directory is the operational property, independent of diagnostic text.
  assert.equal(spawnSync('/bin/test',['-d',folder]).status,0);assert.equal(readFileSync(join(folder,'owned.keychain-db'),'utf8'),'PUBLIC_DUMMY_PRIVATE_STATE');assert.equal(existsSync(join(folder,'delete-attempted')),false);
 }finally{rmSync(folder,{recursive:true,force:true})}
});
