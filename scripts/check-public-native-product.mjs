/** Verify the staged public frontend, before it is archived or embedded. */
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync} from 'node:fs';
import {resolve, join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const need=(ok,cause)=>{if(!ok)throw new Error('Public native product refused: '+cause);};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export function assertPublicNativeProvenance(value) {
 need(value&&value.publicRelease===true,'public build provenance missing');
 need(!['candidateEnabled','candidateEvidenceSha256','selectedRoles'].some(key=>Object.hasOwn(value,key)),'private cohort provenance present');
 const roles=value.publicRoles;
 need(roles&&Array.isArray(roles.initial)&&roles.initial.length===0,'initial authoring is open');
 need(Array.isArray(roles.historical)&&roles.historical.every(name=>typeof name==='string'&&/^reviewedHistorical[A-Za-z]+$/.test(name))&&new Set(roles.historical).size===roles.historical.length,'historical role inventory invalid');
 need(Array.isArray(value.bundledJavaScript)&&value.bundledJavaScript.length>0&&value.bundledJavaScript.length<=256,'bundled JavaScript inventory missing');
 need(hex(value.wasmSha256)&&hex(value.bundledModuleSha256),'native digest missing');
 return value;
}
export function checkPublicNativeProduct(directory) {
 const root=realpathSync(directory);
 const read=(name,maximum)=>{
  need(typeof name==='string'&&name.length<=512&&!name.includes('\\')&&!name.split('/').some(part=>!part||part==='.'||part==='..'),'noncanonical staged path');
  const path=join(root,name);
  for(let at=path;at!==root;at=dirname(at))need(!lstatSync(at).isSymbolicLink(),'staged symlink');
  const before=lstatSync(path);need(before.isFile()&&before.size<=maximum,'staged file exceeds bound');
  const bytes=readFileSync(path),after=lstatSync(path);
  need(bytes.length===before.size&&['dev','ino','size','mtimeMs','ctimeMs'].every(key=>before[key]===after[key]),'staged file changed');
  return bytes;
 };
 const value=assertPublicNativeProvenance(JSON.parse(read('native-swap/provenance.json',256*1024)));
 const names=new Set();let total=0;
 for(const row of value.bundledJavaScript){
  need(row&&typeof row.fileName==='string'&&row.fileName.endsWith('.js')&&!names.has(row.fileName)&&hex(row.sha256),'JavaScript inventory invalid');names.add(row.fileName);
  const bytes=read(row.fileName,32*1024*1024);total+=bytes.length;need(total<=128*1024*1024&&digest(bytes)===row.sha256,'staged JavaScript differs');
 }
 need(names.has('native-swap/swap_core.js')&&digest(read('native-swap/swap_core.js',32*1024*1024))===value.bundledModuleSha256,'native module differs');
 need(digest(read('native-swap/swap_core_bg.wasm',16*1024*1024))===value.wasmSha256,'native WASM differs');
 return {publicRelease:true,publicRoles:value.publicRoles};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{need(process.argv.length===3,'one staged frontend directory required');checkPublicNativeProduct(process.argv[2]);console.log('Verified staged public native product; initial authoring is closed.');}
 catch(error){console.error(error.message);process.exitCode=1;}
}
