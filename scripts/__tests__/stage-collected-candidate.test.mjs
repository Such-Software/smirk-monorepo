import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomInt} from 'node:crypto';
import {chmodSync,closeSync,existsSync,linkSync,mkdirSync,mkdtempSync,openSync,readFileSync,readSync,readdirSync,truncateSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {crc32,gzipSync,gunzipSync} from 'node:zlib';
import {collectionPolicy,strictStageJson,readDeclaredBytes,zipMembers,tarMembers,stageOptions,stageCollectedCandidate,StageRefusal,STAGE_LIMITS} from '../stage-collected-candidate.mjs';
import {spawnSync} from 'node:child_process';
import {recordArtifacts,verifyArtifacts} from '../release-artifacts.mjs';
import {publicNativeTuple} from '../check-public-native-product.mjs';
import {publicProvenance,writePublicNativeArchive} from './public-native-fixture.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),source='a'.repeat(40),wrapper='b'.repeat(40),tree='c'.repeat(40),ingressBase='d'.repeat(40),version='0.3.2';
const sourceArchiveSidecar='SOURCE-ARCHIVE-PROVENANCE-v'+version+'.json';
function sourceArchiveProvenance(archive){
 return {schema:1,kind:'verified-public-source-archive',canonicalCommit:wrapper,canonicalTree:tree,archiveSha256:hash(archive),retainedFileCount:1,
  excludedPaths:['scripts/private-source-tool.py'],sourceOwnedCrlfProjections:[],retainedInventorySha256:hash('public synthetic retained inventory'),retainedGitBlobInventorySha256:hash('public synthetic Git inventory'),
  gitAncestryIncluded:false,knownPrivateBindingsAbsent:true,rawCanonicalArchiveMatched:true,compiledBuildVerified:false,projectPatternScanReplaced:false};
}
const workflow=hash(readFileSync(new URL('../../.gitea/workflows/desktop-build.yml',import.meta.url)));
const jobs=['Admit exact candidate source','native_product','macos build','linux build','windows build','extension build'];
const roles=['native','macos','linux','windows','extension'];
function zip(entries){
 const locals=[],central=[];let offset=0;
 for(const {name,data=Buffer.alloc(0),mode=0o100600,descriptor=false}of entries){const raw=Buffer.from(name),local=Buffer.alloc(30),header=Buffer.alloc(46);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt32LE(crc32(data),14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(raw.length,26);if(descriptor){local.writeUInt16LE(8,6);local.writeUInt32LE(0,14);local.writeUInt32LE(0,18);local.writeUInt32LE(0,22);}locals.push(local,raw,data);const tail=descriptor?Buffer.alloc(16):Buffer.alloc(0);if(descriptor){tail.writeUInt32LE(0x08074b50);tail.writeUInt32LE(crc32(data),4);tail.writeUInt32LE(data.length,8);tail.writeUInt32LE(data.length,12);locals.push(tail);}
  header.writeUInt32LE(0x02014b50);header.writeUInt16LE(0x0314,4);header.writeUInt16LE(20,6);if(descriptor)header.writeUInt16LE(8,8);header.writeUInt32LE(crc32(data),16);header.writeUInt32LE(data.length,20);header.writeUInt32LE(data.length,24);header.writeUInt16LE(raw.length,28);header.writeUInt32LE((mode<<16)>>>0,38);header.writeUInt32LE(offset,42);central.push(header,raw);offset+=local.length+raw.length+data.length+tail.length;}
 const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...locals,directory,end]);
}
function tar(entries){
 const out=[];for(const {name,data=Buffer.alloc(0),type='0',link=''}of entries){const header=Buffer.alloc(512);header.write(name,0,100);header.write('0000600\0',100);header.write('0000000\0',108);header.write('0000000\0',116);header.write(data.length.toString(8).padStart(11,'0')+'\0',124);header.fill(32,148,156);header.write(type,156);header.write(link,157,100);header.write('ustar\0',257);const sum=header.reduce((n,b)=>n+b,0);header.write(sum.toString(8).padStart(6,'0')+'\0 ',148);out.push(header,data,Buffer.alloc((512-data.length%512)%512));}out.push(Buffer.alloc(1024));return gzipSync(Buffer.concat(out));
}
const memberRows=map=>[...map].map(([name,data])=>({name,data}));
function native(){
 const selector='browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',directory='/public/producer/product',members=new Map(),product=['swap_core.js','swap_core_bg.wasm','swap_core.d.ts','swap_core_bg.wasm.d.ts'].map(name=>({name,data:Buffer.from('public inert '+name)}));
 const wallet=['smirk_wasm.js','smirk_wasm_bg.wasm','smirk_wasm.d.ts','smirk_wasm_bg.wasm.d.ts'].map(name=>({name,data:Buffer.from('public inert '+name)}));
 const sourceManifest=Buffer.from('[]\n'),qualification=Buffer.from(JSON.stringify({walletFeature:'wallet-wow-spend-preparation',releaseSourceClean:true,schema:1,status:'passed-build-and-export-closure',sourceCommit:wrapper,nativeInputsMatchGitCommit:true,sourceBeforeAfterIdentical:true,financialActivation:false,artifacts:[{mode:'product',files:product.map(row=>({path:directory+'/'+row.name,bytes:row.data.length,sha256:hash(row.data)}))},{mode:'wallet',files:wallet.map(row=>({path:'/public/producer/wallet/'+row.name,bytes:row.data.length,sha256:hash(row.data)}))}]}));
 const admission=Buffer.from(JSON.stringify({schema:1,selector,bindingsVersion:'0.2.121',buildSourceCommit:wrapper,directory,moduleSha256:hash(product[0].data),wasmSha256:hash(product[1].data),sourceManifest:{path:'/public/source.json',sha256:hash(sourceManifest)},qualification:{path:'/public/qualification.json',sha256:hash(qualification)}}));
 members.set('original/admission.json',admission);members.set('original/source-manifest.json',sourceManifest);members.set('original/qualification.json',qualification);for(const row of product)members.set('product/'+row.name,row.data);for(const row of wallet)members.set('wallet/'+row.name,row.data);
 const rows=[...members].map(([path,data])=>({path,bytes:data.length,sha256:hash(data)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);members.set('manifest.json',Buffer.from(JSON.stringify({schema:1,kind:'native-release-product-bundle',buildCommit40:wrapper,selector,originalAdmissionSha256:hash(admission),files:rows})));return members;
}
function fixture(t,version='0.3.2'){
 const sourceArchiveSidecar='SOURCE-ARCHIVE-PROVENANCE-v'+version+'.json';
 const build=join(homedir(),'Build');mkdirSync(build,{recursive:true,mode:0o700});const root=mkdtempSync(join(build,'smirk-stage-test-'));chmodSync(root,0o700);const collection=join(root,'collection');mkdirSync(collection,{mode:0o700});
 const run=randomInt(1000000000,9999999999),parent=join(build,'smirk-release','v'+version+'-run-'+run);mkdirSync(parent,{recursive:true,mode:0o700});chmodSync(parent,0o700);
 t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(parent,{recursive:true,force:true});});
 const raw=join(root,'raw');mkdirSync(raw);const names={extension:['chrome','firefox','source'].map(name=>'smirk-wallet-'+name+'-v'+version+'.zip'),macos:['Smirk-Wallet-'+version+'.dmg','Smirk-Wallet.app.tar.gz'],linux:['Smirk.AppImage','Smirk.deb'],windows:['Smirk-setup.exe','Smirk-portable.exe','Smirk-setup-unsigned.exe','Smirk-portable-unsigned.exe']};
 const members={native:native()};
 const original=JSON.parse(members.native.get('original/admission.json'));
 const nativeTuple=publicNativeTuple(original,hash(members.native.get('wallet/smirk_wasm_bg.wasm')),hash(members.native.get('wallet/smirk_wasm.js')));
 for(const role of roles.filter(role=>role!=='native')){
  const folder=join(raw,role);mkdirSync(folder);
  for(const name of names[role])writeFileSync(join(folder,name),'public inert '+name);
  if(role==='extension'){
   const sourceZip=zip([{name:'public-source.txt',data:Buffer.from('public synthetic source archive')}]);
   writeFileSync(join(folder,'smirk-wallet-source-v'+version+'.zip'),sourceZip);
   writeFileSync(join(folder,sourceArchiveSidecar),JSON.stringify(sourceArchiveProvenance(sourceZip)));
   writeFileSync(join(folder,'TOOLCHAIN-v'+version+'.txt'),'# commit: '+wrapper+'\n');
   for(const name of ['TOOLCHAIN-v0.3.0.txt','SHA256SUMS-v0.3.0.txt','SHA256SUMS-v'+version+'.txt'])writeFileSync(join(folder,name),'public source-owned metadata');
   for(const variant of ['chrome','firefox'])writePublicNativeArchive(folder,variant,version,wrapper,{...nativeTuple,fixtureWasm:members.native.get('product/swap_core_bg.wasm'),fixtureWalletWasm:members.native.get('wallet/smirk_wasm_bg.wasm'),fixtureWalletJavascript:members.native.get('wallet/smirk_wasm.js')});
  }else writeFileSync(join(folder,'PUBLIC-NATIVE-PROVENANCE.json'),JSON.stringify(publicProvenance(wrapper,nativeTuple)));
  recordArtifacts(folder,role,version,wrapper,tree,{approvedSourceCommit:source,ingressBaseCommit:ingressBase},nativeTuple);
  members[role]=new Map(readdirSync(folder).map(name=>[name,readFileSync(join(folder,name))]));
 }
 const receipt={schema_version:2,state:'complete-candidate-archives-collected',run_id:run,source_commit:source,build_commit:wrapper,source_tree:tree,whole_run_success:true,macos_available:true,signatures_verified:false,release_qualified:false,published:false,credential_values_included:false,review_sha256:'e'.repeat(64),workflow_sha256:workflow,completed_outcome:'success',job_outcomes:Object.fromEntries(jobs.map(name=>[name,'success'])),collected_roles:roles,observed_job_ids:Object.fromEntries(jobs.map((name,i)=>[name,i+1])),platform_verification_required:{macos:['artifact-provenance','code-signature','notarization','update-payload-signature'],windows:['artifact-provenance','authenticode','update-payload-signature'],linux:['artifact-provenance','update-payload-signature'],extension:['artifact-provenance','deterministic-packaging']},dispatch_selection:{result_sha256:'f'.repeat(64),plan_sha256:'e'.repeat(64)},receipt_origin_authenticated:false,files:{}};
 const options={version,collection:join(collection,'collection.json'),run,source,wrapper,ingressBase,dest:join(parent,'staged')};
 function save(){for(const role of roles){const contents=role==='native'||role==='extension'?zip(memberRows(members[role])):zip([{name:'smirk-desktop-'+role+'-v'+version+'-'+wrapper+'.tar.gz',data:tar(memberRows(members[role]))}]);writeFileSync(join(collection,role+'.zip'),contents,{mode:0o600});receipt.files[role]={archive:role+'.zip',artifact_id:100+roles.indexOf(role),archive_sha256:hash(contents),archive_bytes:contents.length};}const bytes=Buffer.from(JSON.stringify(receipt));writeFileSync(options.collection,bytes,{mode:0o600});options.collectionSha256=hash(bytes);}
 save();return {root,collection,receipt,options,members,save};
}

test('reviewed JSON rejects recursive and escaped duplicate keys before typed admission',()=>{
 assert.deepEqual(strictStageJson(Buffer.from('{"nested":{"value":1},"array":[null,true,"text"]}')),{nested:{value:1},array:[null,true,'text']});
 for(const raw of ['{"a":1,"a":2}','{"nested":{"a":1,"a":1}}','{"array":[{"a":1,"\\u0061":2}]}','{"a":1} trailing','{"number":1e999}'])assert.throws(()=>strictStageJson(Buffer.from(raw)),StageRefusal);
 assert.throws(()=>strictStageJson(Buffer.from([0xff])),StageRefusal);
 assert.throws(()=>strictStageJson(Buffer.from('{invalid')),StageRefusal);
});
test('declared reads handle partial reads and refuse real growth or truncation within a small bound',t=>{
 const f=fixture(t),file=join(f.root,'bounded-public');
 for(const mode of ['partial','growth','short']){writeFileSync(file,'abc',{mode:0o600});const fd=openSync(file,'r');try{
  if(mode==='growth')writeFileSync(file,'abcdef');if(mode==='short')truncateSync(file,2);
  if(mode==='partial')assert.equal(readDeclaredBytes(fd,3,{read:(handle,bytes,offset,length,position)=>readSync(handle,bytes,offset,Math.min(1,length),position)}).toString(),'abc');
  else assert.throws(()=>readDeclaredBytes(fd,3),StageRefusal);
 }finally{closeSync(fd);}}
});
test('schema 2 requires all exact successful roles, jobs and dispatch/source identities',t=>{
 const f=fixture(t);assert.equal(collectionPolicy(f.receipt,f.options),f.receipt);
 const retained=structuredClone(f.receipt);retained.workflow_sha256='918887b06029df25249141e57429b754d94a3cfc378598647bbbb92af86fe45e';
 assert.equal(collectionPolicy(retained,f.options),retained,'original immutable workflow collection remains admitted');
 for(const mutate of [r=>{r.schema_version=1;},r=>{r.whole_run_success=false;},r=>{r.source_commit=wrapper;},r=>{r.workflow_sha256='f'.repeat(64);},r=>{r.job_outcomes['macos build']='failure';},r=>{r.observed_job_ids['macos build']=r.observed_job_ids['linux build'];},r=>{r.files.macos.archive='../macos.zip';},r=>{r.files.native.archive_bytes=STAGE_LIMITS.archive+1;},r=>{r.extra=true;},r=>{delete r.dispatch_selection;}]){const clone=structuredClone(f.receipt);mutate(clone);assert.throws(()=>collectionPolicy(clone,f.options),StageRefusal);}
});
test('ZIP admission rejects traversal, absolute names, aliases, links, corruption and inflation bounds',()=>{
 const data=Buffer.from('public');assert.equal(zipMembers(zip([{name:'safe.zip',data}])).get('safe.zip').toString(),'public');
 assert.equal(zipMembers(zip([{name:'streamed.zip',data,descriptor:true}])).get('streamed.zip').toString(),'public');
 const badDescriptor=zip([{name:'streamed.zip',data,descriptor:true}]);badDescriptor[30+Buffer.byteLength('streamed.zip')+data.length+4]^=1;assert.throws(()=>zipMembers(badDescriptor));
 for(const name of ['../escape','/escape','C:/escape','safe/../escape','safe\\escape','././escape'])assert.throws(()=>zipMembers(zip([{name,data}])));
 for(const mode of [0o120777,0o010600,0o060600])assert.throws(()=>zipMembers(zip([{name:'unsafe',data,mode}])));
 assert.throws(()=>zipMembers(zip([{name:'same',data},{name:'./same',data}])));
 assert.throws(()=>zipMembers(zip([{name:'Case',data},{name:'case',data}])));
 const corrupted=zip([{name:'safe',data}]);corrupted[30+4]^=1;assert.throws(()=>zipMembers(corrupted));
 assert.throws(()=>zipMembers(zip([{name:'large',data}]),{maxBytes:1}));
});
test('TAR admission rejects links, traversal, duplicate targets, devices and truncated/checksum data',()=>{
 const data=Buffer.from('public');assert.equal(tarMembers(tar([{name:'./',type:'5'},{name:'./safe',data}])).get('safe').toString(),'public');
 for(const name of ['../escape','/escape','C:/escape','folder/file','././escape'])assert.throws(()=>tarMembers(tar([{name,data}])));
 for(const type of ['1','2','3','4','6','L'])assert.throws(()=>tarMembers(tar([{name:'unsafe',data,type,link:'outside'}])));
 assert.throws(()=>tarMembers(tar([{name:'same',data},{name:'./same',data}])));
 assert.throws(()=>tarMembers(tar([{name:'Case',data},{name:'case',data}])));
 assert.throws(()=>tarMembers(tar([{name:'safe',data,link:'unexpected'}])));
 assert.throws(()=>tarMembers(gzipSync(Buffer.alloc(512))));
 const corrupt=gunzipSync(tar([{name:'safe',data}]));corrupt[100]^=1;assert.throws(()=>tarMembers(gzipSync(corrupt)));
});
test('safe PAX paths and attached AppleDouble metadata do not create metadata files',()=>{
 const data=Buffer.from('public'),record='path=./safe\n';let length=record.length+2;while(String(length).length+1+record.length!==length)length=String(length).length+1+record.length;
 const sidecar=Buffer.alloc(8);sidecar.writeUInt32BE(0x00051607);
 const members=tarMembers(tar([{name:'PaxHeader',type:'x',data:Buffer.from(length+' '+record)},{name:'ignored',data},{name:'./._safe',data:sidecar}]));assert.equal(members.get('safe').toString(),'public');assert.equal(members.has('._safe'),false);
 assert.throws(()=>tarMembers(tar([{name:'./._orphan',data:sidecar}])));
 assert.equal(tarMembers(tar([{name:'./',type:'5'},{name:'./._.',data:sidecar},{name:'./safe',data}])).get('safe').toString(),'public');
});
test('the real platform tar format remains accepted for flat regular public files',t=>{
 const f=fixture(t),folder=join(f.root,'system-tar');mkdirSync(folder);writeFileSync(join(folder,'Public Artifact.dmg'),'public synthetic');const archive=join(f.root,'system.tar.gz');
 assert.equal(spawnSync('/usr/bin/tar',['-czf',archive,'-C',folder,'.'],{stdio:'ignore'}).status,0);assert.equal(tarMembers(readFileSync(archive)).get('Public Artifact.dmg').toString(),'public synthetic');
});
test('actual staging safely writes and verifies one complete synthetic candidate without qualification',t=>{
 const f=fixture(t),result=stageCollectedCandidate(f.options);assert.equal(result.state,'staged-and-provenance-verified');assert.equal(result.signaturesVerified,false);assert.equal(result.releaseQualified,false);assert.equal(result.published,false);
 assert.equal(verifyArtifacts(f.options.dest,version,wrapper).approvedSourceCommit,source);assert.ok(existsSync(join(f.options.dest,'native-bundle','manifest.json')));assert.ok(existsSync(join(f.collection,'native.zip')));
 assert.throws(()=>stageCollectedCandidate(f.options),StageRefusal);
});
test('v0.3.4 staging requires the version-specific selector and refuses an unqualified Chrome tuple before writing',t=>{
 const f=fixture(t,'0.3.4');
 const options=['--version','0.3.4','--collection',f.options.collection,'--collection-sha256',f.options.collectionSha256,
  '--run',String(f.options.run),'--source',source,'--wrapper',wrapper,'--ingress-base',ingressBase,'--dest',f.options.dest];
 assert.throws(()=>stageOptions(['--activate','stage-collected-v033-v1',...options]),/explicit staging activation/);
 const parsed=stageOptions(['--activate','stage-collected-v034-v1',...options]);
 assert.deepEqual(parsed,f.options);
 assert.throws(()=>stageCollectedCandidate(parsed),/lacks a qualified follower or receipt-only recovery tuple/);
 assert.equal(existsSync(parsed.dest),false);
});

test('changed archive bytes, unknown collection members and linked input refuse before destination creation',t=>{
 for(const mode of ['changed','extra','symlink','hardlink']){const f=fixture(t),file=join(f.collection,'linux.zip');if(mode==='changed')writeFileSync(file,'changed public');if(mode==='extra')writeFileSync(join(f.collection,'extra'),'public');if(mode==='symlink'){rmSync(file);symlinkSync(join(f.collection,'macos.zip'),file);}if(mode==='hardlink'){rmSync(file);linkSync(join(f.collection,'macos.zip'),file);}assert.throws(()=>stageCollectedCandidate(f.options));assert.equal(existsSync(f.options.dest),false);}
});
test('native producer drift and unrecorded platform content refuse before destination creation',t=>{
 for(const mode of ['native','wallet','unknown','provenance']){const f=fixture(t);if(mode==='wallet')f.members.native.delete('wallet/smirk_wasm_bg.wasm');if(mode==='native')f.members.native.set('product/swap_core.js',Buffer.from('different public bytes'));if(mode==='unknown')f.members.linux.set('unknown-private-file.txt',Buffer.from('public sentinel'));if(mode==='provenance'){const key='RELEASE-PROVENANCE-linux-v'+version+'.json',receipt=JSON.parse(f.members.linux.get(key));receipt.approved_source_commit='f'.repeat(40);f.members.linux.set(key,Buffer.from(JSON.stringify(receipt)));}f.save();assert.throws(()=>stageCollectedCandidate(f.options));assert.equal(existsSync(f.options.dest),false);}
});
test('actual duplicate-key collection, platform and native metadata refuse before destination creation',t=>{
 for(const mode of ['collection','platform','native']){const f=fixture(t);
  if(mode==='collection'){const text=readFileSync(f.options.collection,'utf8').replace('"run_id":','"run_id":'+f.options.run+',"run_id":');writeFileSync(f.options.collection,text);f.options.collectionSha256=hash(text);}
  if(mode==='platform'){const name='RELEASE-PROVENANCE-linux-v'+version+'.json';f.members.linux.set(name,Buffer.from(f.members.linux.get(name).toString().replace('"sha256":','"sha256":"'+'e'.repeat(64)+'","sha256":')));f.save();}
  if(mode==='native'){f.members.native.set('manifest.json',Buffer.from(f.members.native.get('manifest.json').toString().replace('"path":','"path":"duplicate-public-path","path":')));f.save();}
  assert.throws(()=>stageCollectedCandidate(f.options),StageRefusal);assert.equal(existsSync(f.options.dest),false);
 }
});
test('recorded cross-platform artifacts cannot cross a role boundary',t=>{
 for(const [role,name]of [['linux','foreign-portable.exe'],['macos','foreign.deb'],['windows','foreign.AppImage'],['extension','foreign.dmg']]){const f=fixture(t),data=Buffer.from('public cross-role sentinel');f.members[role].set(name,data);const key='RELEASE-PROVENANCE-'+role+'-v'+version+'.json',provenance=JSON.parse(f.members[role].get(key));provenance.artifacts.push({name,sha256:hash(data)});f.members[role].set(key,Buffer.from(JSON.stringify(provenance)));f.save();assert.throws(()=>stageCollectedCandidate(f.options));assert.equal(existsSync(f.options.dest),false);}
});
test('staging refuses unsupported versions, repeated arguments and network or upload switches',()=>{
 const args=['--activate','stage-collected-v032-v1','--collection','/public/collection.json','--collection-sha256','a'.repeat(64),'--run','42','--source',source,'--wrapper',wrapper,'--ingress-base',ingressBase,'--dest','/public/staged'];assert.equal(stageOptions(args).run,42);
 for(const extra of [['--version','0.3.1'],['--upload','true'],['--token','public dummy'],['--run','43']])assert.throws(()=>stageOptions(args.concat(extra)),StageRefusal);
});

test('every required CLI selector, including collection, refuses while still in pure argument admission',()=>{
 const complete=['--activate','stage-collected-v032-v1','--collection','/public/collection.json','--collection-sha256','a'.repeat(64),'--run','42','--source',source,'--wrapper',wrapper,'--ingress-base',ingressBase,'--dest','/public/staged'];
 assert.equal(stageOptions(complete).collection,'/public/collection.json');
 for(let at=0;at<complete.length;at+=2)assert.throws(()=>stageOptions(complete.slice(0,at).concat(complete.slice(at+2))),StageRefusal);
});

test('collector rejects foreign public provenance even when outer archive digests are refreshed',t=>{
 for(const field of ['clientSourceCommit40','buildSourceCommit','moduleSha256','walletWasmSha256','walletJavascriptSha256']){
  const f=fixture(t),sidecar='PUBLIC-NATIVE-PROVENANCE.json',value=JSON.parse(f.members.linux.get(sidecar));
  value[field]=field.endsWith('Commit40')||field==='buildSourceCommit'?'f'.repeat(40):'f'.repeat(64);
  const raw=Buffer.from(JSON.stringify(value));f.members.linux.set(sidecar,raw);
  const key='RELEASE-PROVENANCE-linux-v'+version+'.json',receipt=JSON.parse(f.members.linux.get(key));
  receipt.artifacts.find(row=>row.name===sidecar).sha256=hash(raw);f.members.linux.set(key,Buffer.from(JSON.stringify(receipt)));f.save();
  assert.throws(()=>stageCollectedCandidate(f.options),/source\/transport\/variant differs/);assert.equal(existsSync(f.options.dest),false);
 }
});
test('collector checks Chrome internal provenance independently from the Firefox sibling',t=>{
 const f=fixture(t),key='PUBLIC-NATIVE-PROVENANCE-chrome.json',raw=f.members.extension.get('PUBLIC-NATIVE-PROVENANCE-firefox.json');
 f.members.extension.set(key,raw);const receiptName='RELEASE-PROVENANCE-extension-v'+version+'.json',receipt=JSON.parse(f.members.extension.get(receiptName));
 receipt.artifacts.find(row=>row.name===key).sha256=hash(raw);f.members.extension.set(receiptName,Buffer.from(JSON.stringify(receipt)));f.save();
 assert.throws(()=>stageCollectedCandidate(f.options),/source\/transport\/variant differs/);assert.equal(existsSync(f.options.dest),false);
});

test('collector rejects copied wallet mutation with refreshed ZIP and outer receipt hashes',t=>{
 for(const variant of ['chrome','firefox'])for(const name of ['smirk_wasm_bg.wasm','smirk_wasm.js']){
  const f=fixture(t),archive='smirk-wallet-'+variant+'-v'+version+'.zip';
  const inner=zipMembers(f.members.extension.get(archive));inner.set('wasm/'+name,Buffer.from('changed copied wallet bytes'));
  const changed=zip(memberRows(inner));f.members.extension.set(archive,changed);
  const key='RELEASE-PROVENANCE-extension-v'+version+'.json',receipt=JSON.parse(f.members.extension.get(key));receipt.artifacts.find(row=>row.name===archive).sha256=hash(changed);f.members.extension.set(key,Buffer.from(JSON.stringify(receipt)));f.save();
  assert.throws(()=>stageCollectedCandidate(f.options),/source\/transport\/variant differs/);assert.equal(existsSync(f.options.dest),false);
 }
});


test('actual archived source provenance is retained with observed archive size and staging digest',t=>{
 const f=fixture(t),raw=f.members.extension.get(sourceArchiveSidecar),archive='smirk-wallet-source-v'+version+'.zip',sourceZip=f.members.extension.get(archive);
 const result=stageCollectedCandidate(f.options);
 assert.deepEqual(readFileSync(join(f.options.dest,sourceArchiveSidecar)),raw);
 assert.deepEqual(readFileSync(join(f.options.dest,archive)),sourceZip);
 assert.deepEqual(result.sourceArchiveProvenance,{name:sourceArchiveSidecar,sha256:hash(raw),archiveName:archive,archiveSha256:hash(sourceZip),archiveBytes:sourceZip.length});
 assert.deepEqual(JSON.parse(readFileSync(join(f.options.dest,'STAGING-RECEIPT.json'))).sourceArchiveProvenance,result.sourceArchiveProvenance);
 assert.equal(Object.hasOwn(JSON.parse(raw),'archiveBytes'),false);
 assert.equal(result.signaturesVerified,false);assert.equal(result.releaseQualified,false);assert.equal(result.published,false);assert.equal(result.receiptOriginAuthenticated,false);
});

test('source archive sidecar source, tree, hash, missing and extra members refuse before any output',t=>{
 for(const mode of ['source','tree','digest','missing','missing-archive','archive-bytes','extra-version','extra-recorded']){
  const f=fixture(t),value=JSON.parse(f.members.extension.get(sourceArchiveSidecar)),archive='smirk-wallet-source-v'+version+'.zip';
  if(mode==='source')value.canonicalCommit=source;
  if(mode==='tree')value.canonicalTree='f'.repeat(40);
  if(mode==='digest')value.archiveSha256='f'.repeat(64);
  f.members.extension.set(sourceArchiveSidecar,Buffer.from(JSON.stringify(value)));
  if(mode==='missing')f.members.extension.delete(sourceArchiveSidecar);
  if(mode==='missing-archive')f.members.extension.delete(archive);
  if(mode==='archive-bytes'){
   const changed=Buffer.concat([f.members.extension.get(archive),Buffer.from('changed public source')]);f.members.extension.set(archive,changed);
   const key='RELEASE-PROVENANCE-extension-v'+version+'.json',record=JSON.parse(f.members.extension.get(key));record.artifacts.find(row=>row.name===archive).sha256=hash(changed);f.members.extension.set(key,Buffer.from(JSON.stringify(record)));
  }
  if(mode.startsWith('extra-')){
   const name='SOURCE-ARCHIVE-PROVENANCE-v0.3.3.json',data=Buffer.from(JSON.stringify(value));f.members.extension.set(name,data);
   if(mode==='extra-recorded'){const key='RELEASE-PROVENANCE-extension-v'+version+'.json',record=JSON.parse(f.members.extension.get(key));record.artifacts.push({name,sha256:hash(data)});f.members.extension.set(key,Buffer.from(JSON.stringify(record)));}
  }
  f.save();const before=readFileSync(join(f.collection,'extension.zip')),collection=readFileSync(f.options.collection);
  assert.throws(()=>stageCollectedCandidate(f.options),StageRefusal);assert.equal(existsSync(f.options.dest),false);
  assert.deepEqual(readFileSync(join(f.collection,'extension.zip')),before);assert.deepEqual(readFileSync(f.options.collection),collection);
 }
});

test('source archive owning schema, flags and bounded path/projection records stay closed',t=>{
 const mutations=[
  value=>{value.archiveBytes=42;},value=>{delete value.retainedGitBlobInventorySha256;},value=>{value.retainedFileCount=0;},value=>{value.retainedFileCount=10001;},
  value=>{value.retainedInventorySha256='not a digest';},value=>{value.gitAncestryIncluded=true;},value=>{value.knownPrivateBindingsAbsent=false;},value=>{value.rawCanonicalArchiveMatched=false;},value=>{value.compiledBuildVerified=true;},value=>{value.projectPatternScanReplaced=true;},
  value=>{value.excludedPaths=[];},value=>{value.excludedPaths=['../private'];},value=>{value.excludedPaths=['scripts/same.py','scripts/same.py'];},value=>{value.excludedPaths=['scripts/z.py','scripts/a.py'];},
  value=>{value.sourceOwnedCrlfProjections=[{path:'script.txt',gitBlobOid:'e'.repeat(40),archiveSha256:'f'.repeat(64)}];},
  value=>{value.sourceOwnedCrlfProjections=[{path:'scripts/source.ps1',gitBlobOid:'not a Git blob',archiveSha256:'f'.repeat(64)}];},
  value=>{value.excludedPaths=['scripts/source.ps1'];value.sourceOwnedCrlfProjections=[{path:'scripts/source.ps1',gitBlobOid:'e'.repeat(40),archiveSha256:'f'.repeat(64)}];},
  value=>{const row={path:'scripts/source.ps1',gitBlobOid:'e'.repeat(40),archiveSha256:'f'.repeat(64)};value.retainedFileCount=2;value.sourceOwnedCrlfProjections=[row,row];},
 ];
 for(const mutate of mutations){const f=fixture(t),value=JSON.parse(f.members.extension.get(sourceArchiveSidecar));mutate(value);f.members.extension.set(sourceArchiveSidecar,Buffer.from(JSON.stringify(value)));f.save();assert.throws(()=>stageCollectedCandidate(f.options),StageRefusal);assert.equal(existsSync(f.options.dest),false);}
 const f=fixture(t),raw=f.members.extension.get(sourceArchiveSidecar).toString();f.members.extension.set(sourceArchiveSidecar,Buffer.from('{"schema":1,'+raw.slice(1)));f.save();assert.throws(()=>stageCollectedCandidate(f.options),StageRefusal);assert.equal(existsSync(f.options.dest),false);
});

test('both extension manifests and recording inputs must match the selected v0.3.3 release',t=>{
 const f=fixture(t,'0.3.3');
 const args=['--activate','stage-collected-v033-v1','--version','0.3.3','--collection',f.options.collection,'--collection-sha256',f.options.collectionSha256,'--run',String(f.options.run),'--source',source,'--wrapper',wrapper,'--ingress-base',ingressBase,'--dest',f.options.dest];
 const valid=stageOptions(args);
 assert.equal(valid.version,'0.3.3');
 assert.throws(()=>stageOptions(args.map(arg=>arg==='0.3.3'?'0.3.2':arg)),StageRefusal);
 assert.throws(()=>stageCollectedCandidate({...valid,version:'0.3.2'}),StageRefusal);
 const archive='smirk-wallet-firefox-v0.3.3.zip',original=f.members.extension.get(archive);
 const inner=zipMembers(original);inner.set('manifest.json',Buffer.from(JSON.stringify({version:'0.3.2'})));
 f.members.extension.set(archive,zip(memberRows(inner)));f.save();
 assert.throws(()=>stageCollectedCandidate(f.options),/source\/transport\/variant differs/);
 f.members.extension.set(archive,original);f.save();
 const result=stageCollectedCandidate(f.options);
 assert.equal(result.version,'0.3.3');
 assert.equal(JSON.parse(readFileSync(join(f.options.dest,'STAGING-RECEIPT.json'))).version,'0.3.3');
});
