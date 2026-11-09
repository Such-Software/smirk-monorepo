import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RC,RC_FOOTAGE_ROOT} from '../fixtures/release-candidate.mjs';
import {desktopCandidateField,desktopImageProvenance,verifyDesktopCandidateImage,main} from './desktop-smoke-candidate.mjs';
const bytes=Buffer.from('public synthetic disk image'),sha256=createHash('sha256').update(bytes).digest('hex');
const candidate={...RC,version:'0.3.2',sourceCommit:'12'.repeat(20),buildsWrapper:'34'.repeat(20)};
const receipt={schema:'smirk-release-artifacts-v2',platform:'macos',version:candidate.version,source_commit:candidate.buildsWrapper,source_tree:'56'.repeat(20),approved_source_commit:candidate.sourceCommit,ingress_base_commit:'78'.repeat(20),artifacts:[{name:'Smirk-Wallet-0.3.2.dmg',sha256}]};
test('desktop smoke reads its version and locations from the shared candidate',()=>{
  assert.equal(desktopCandidateField('version'),RC.version);assert.equal(desktopCandidateField('stagedDir'),RC.stagedDir);assert.equal(desktopCandidateField('footageRoot'),RC_FOOTAGE_ROOT);
  assert.throws(()=>desktopCandidateField('constructor'));assert.throws(()=>main(['field','version','extra']));
});
test('desktop provenance binds exact source, wrapper and release with one image',()=>{
  assert.deepEqual(desktopImageProvenance(receipt,candidate),receipt.artifacts[0]);
  for(const patch of [{version:'0.3.1'},{platform:'linux'},{source_commit:candidate.sourceCommit},{approved_source_commit:candidate.buildsWrapper},{source_tree:'unknown'},{ingress_base_commit:candidate.sourceCommit},{artifacts:[]},{artifacts:[...receipt.artifacts,...receipt.artifacts]},{artifacts:[{name:'../image.dmg',sha256}]},{artifacts:[{name:'image.dmg',sha256:'invalid'}]}])assert.throws(()=>desktopImageProvenance({...receipt,...patch},candidate));
});
test('an override image must match candidate staging, never its own adjacent receipt',()=>{
  const root=mkdtempSync(join(tmpdir(),'smirk-desktop-candidate-'));
  try{
    const stagedDir=join(root,'staged'),macos=join(stagedDir,'macos');mkdirSync(macos,{recursive:true});const selected={...candidate,stagedDir};
    writeFileSync(join(macos,'RELEASE-PROVENANCE-macos-v0.3.2.json'),JSON.stringify(receipt));
    const image=join(root,'override.dmg');writeFileSync(image,bytes);assert.equal(verifyDesktopCandidateImage(image,selected).sha256,sha256);
    writeFileSync(image,'changed');writeFileSync(join(root,'RELEASE-PROVENANCE-macos-v0.3.2.json'),JSON.stringify({...receipt,artifacts:[{name:'override.dmg',sha256:createHash('sha256').update('changed').digest('hex')}]}));
    assert.throws(()=>verifyDesktopCandidateImage(image,selected));
    writeFileSync(image,bytes);const link=join(root,'linked.dmg');symlinkSync(image,link);assert.throws(()=>verifyDesktopCandidateImage(link,selected));
  }finally{rmSync(root,{recursive:true,force:true});}
});
