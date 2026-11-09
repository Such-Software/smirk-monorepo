import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,lstat,symlink,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createQualificationFiles,packQualification,transportArguments,transportFailureCause} from './ordinary-forward-artifact-transport.mjs';

test('transport accepts only exact pack/import arguments and refuses overlap or runtime authority selectors',()=>{
 const valid=['import','--bundle','/public/bundle','--out','/public/new'];assert.equal(transportArguments(valid).mode,'import');
 for(const args of [[],[...valid,'--allow-release'],['import','--bundle','/public/new/native','--out','/public/new'],['import','--out','/public/new','--bundle','/public/bundle'],['import','--bundle','relative','--out','/public/new']])assert.throws(()=>transportArguments(args));
});
test('copy output is create-only, private and byte-identical while preserving its source buffers',async()=>{
 const parent=await realpath(await mkdtemp(join(tmpdir(),'smirk-qualification-copy-')));try{
  const out=join(parent,'new'),value=Buffer.from('PUBLIC_DUMMY_ARTIFACT'),files=new Map([['native/product/swap_core.js',value],['fixture/swap_core.js',Buffer.from('PUBLIC_DUMMY_FIXTURE')],['wallet/smirk_wasm.js',Buffer.from('PUBLIC_DUMMY_WALLET')]]);
  await createQualificationFiles(out,files);assert.deepEqual(await readFile(join(out,'native/product/swap_core.js')),value);assert.equal((await lstat(out)).mode&0o077,0);assert.equal((await lstat(join(out,'native/product/swap_core.js'))).mode&0o077,0);
  await assert.rejects(createQualificationFiles(out,files));assert.equal(value.toString(),'PUBLIC_DUMMY_ARTIFACT');
 }finally{await rm(parent,{recursive:true,force:true})}
});
test('unknown relative paths and symlink parents refuse before output creation',async()=>{
 const parent=await realpath(await mkdtemp(join(tmpdir(),'smirk-qualification-boundary-')));try{
  const out=join(parent,'new');await assert.rejects(createQualificationFiles(out,new Map([['../escape',Buffer.from('PUBLIC_DUMMY')]])));await assert.rejects(lstat(out));
  await mkdir(join(parent,'real'),{mode:0o700});await symlink(join(parent,'real'),join(parent,'linked'));await assert.rejects(createQualificationFiles(join(parent,'linked','new'),new Map([['native/product/swap_core.js',Buffer.from('PUBLIC_DUMMY')]])));
 }finally{await rm(parent,{recursive:true,force:true})}
});
test('foreign original admission refuses before selecting product files or creating output',async()=>{
 const parent=await realpath(await mkdtemp(join(tmpdir(),'smirk-qualification-admission-')));try{
  const admission=join(parent,'admission.json'),out=join(parent,'new');await writeFile(admission,'PUBLIC_DUMMY_UNADMITTED',{mode:0o600});
  await assert.rejects(packQualification({admission,fixture:parent,wallet:parent,out}));await assert.rejects(lstat(out));
 }finally{await rm(parent,{recursive:true,force:true})}
});
test('failure projection never reads raw error fields or credential-shaped getters',()=>{
 let read=false;const error={get message(){read=true;throw Error('PRIVATE_CANARY')},get code(){read=true;throw Error('PRIVATE_CANARY')}};
 assert.equal(transportFailureCause(error),'unrecognized validation failure');assert.equal(read,false);assert.equal(transportFailureCause({code:'EACCES'}),'EACCES');
});
