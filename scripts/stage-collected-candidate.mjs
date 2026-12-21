#!/usr/bin/env node
import {assertPublicNativeProvenance,checkChromeReleaseRecovery,checkPublicNativeReader,publicNativeTuple} from './check-public-native-product.mjs';
/** Stage one reviewed schema 2 collection. No network, signing or publication. */
import {createHash} from 'node:crypto';
import {constants,closeSync,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,readSync,readdirSync,realpathSync,statfsSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32,gunzipSync,inflateRawSync} from 'node:zlib';
import {verifyArtifacts} from './release-artifacts.mjs';
import {validatePortableNativeBundle,nativeReleaseRefusalCause} from './native-release-product.mjs';

const STAGING_ACTIVATION=new Map([
 ['0.3.2','stage-collected-v032-v1'],
 ['0.3.3','stage-collected-v033-v1'],
 ['0.3.4','stage-collected-v034-v1'],
]);
const ROLES=['native','macos','linux','windows','extension'];
const JOBS=['Admit exact candidate source','native_product','macos build','linux build','windows build','extension build'];
const WORKFLOWS=new Set([
 '4624ba48e70c58b622b61de8a48da954cc07c4c25437d71a803c7e33ec1baa77',
 'b72b8b4cd387747478e20a364a68b77af4381422f58338e9695aa23705d7538c',
 'a8ff5ca2281640f3cd81c3dba2ce00133d1bd2f45778f05e91ea5c9dcadc1b47',
 '918887b06029df25249141e57429b754d94a3cfc378598647bbbb92af86fe45e',
 '19297687956f77ff4b419bc315621d82adede29c49a7de0bc50bf9784c51f835',
 '2d77a5a6d86d88e1d583ae7c15afa3281b5397544d4a65972de83c08ad604798',
 '321e0006b0ff1122a229a00cfa5ae37abe7e1b00660181d7501184bb605848ad',
 'c2da2a03c3997494657037144fb6d7d992f7f31df546a8729c53d304d17f0848']);
export const STAGE_LIMITS=Object.freeze({archive:512*1024**2,role:1024**3,total:2*1024**3,entries:256,pax:65536});
export class StageRefusal extends Error{}
const need=(value,cause)=>{if(!value)throw new StageRefusal('Candidate staging refused: '+cause+'.');};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=(value,n)=>typeof value==='string'&&new RegExp('^[0-9a-f]{'+n+'}$').test(value)&&/[1-9a-f]/.test(value);
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const sameNames=(actual,wanted)=>actual.length===wanted.length&&wanted.every(name=>actual.includes(name));
const positive=value=>Number.isSafeInteger(value)&&value>0;

/** Reject duplicate decoded object keys before the normal JSON decoder runs. */
function scanStageJson(bytes){
 need(bytes.length<=1024*1024,'JSON byte bound');const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);let at=0,nodes=0;
 const white=()=>{while(at<text.length&&/\s/.test(text[at]))at++;};
 const string=()=>{need(text[at]==='"','JSON string expected');const start=at++;while(at<text.length){const char=text[at++];if(char==='\\'){at++;continue;}if(char==='"')return JSON.parse(text.slice(start,at));}need(false,'unterminated JSON string');};
 function value(depth=0){
  need(depth<=32&&++nodes<=32768,'JSON nesting/member bound');white();
  if(text[at]==='{'){
   at++;white();const keys=new Set();if(text[at]==='}'){at++;return;}
   while(true){white();const key=string();need(!keys.has(key),'duplicate JSON object key');keys.add(key);white();need(text[at++]===':','JSON member separator');value(depth+1);white();const next=text[at++];if(next==='}')return;need(next===',','JSON object separator');}
  }
  if(text[at]==='['){at++;white();if(text[at]===']'){at++;return;}while(true){value(depth+1);white();const next=text[at++];if(next===']')return;need(next===',','JSON array separator');}}
  if(text[at]==='"'){string();return;}
  const start=at;while(at<text.length&&!/[\s,\]}]/.test(text[at]))at++;need(at>start,'JSON value expected');const primitive=JSON.parse(text.slice(start,at));need(primitive===null||typeof primitive==='boolean'||typeof primitive==='number'&&Number.isFinite(primitive),'JSON primitive differs');
 }
 value();white();need(at===text.length,'trailing JSON bytes');return JSON.parse(text);
}

export function strictStageJson(bytes){
 try{return scanStageJson(bytes);}catch(error){if(error instanceof StageRefusal)throw error;throw new StageRefusal('Candidate staging refused: malformed JSON or UTF-8.');}
}

export function collectionPolicy(receipt,selection){
 need(exact(receipt,['schema_version','state','run_id','source_commit','build_commit','source_tree','whole_run_success','macos_available','signatures_verified','release_qualified','published','credential_values_included','review_sha256','workflow_sha256','completed_outcome','job_outcomes','collected_roles','observed_job_ids','platform_verification_required','dispatch_selection','receipt_origin_authenticated','files']),'collection schema fields');
 need(receipt.schema_version===2&&receipt.state==='complete-candidate-archives-collected'&&receipt.whole_run_success===true&&receipt.macos_available===true&&receipt.completed_outcome==='success','complete successful schema 2 collection required');
 need(receipt.signatures_verified===false&&receipt.release_qualified===false&&receipt.published===false&&receipt.credential_values_included===false&&receipt.receipt_origin_authenticated===false,'collection must retain its verification and origin limits');
 need(positive(receipt.run_id)&&receipt.run_id===selection.run&&hex(receipt.source_commit,40)&&receipt.source_commit===selection.source&&hex(receipt.build_commit,40)&&receipt.build_commit===selection.wrapper&&receipt.source_commit!==receipt.build_commit&&hex(receipt.source_tree,40),'selected run/source/wrapper/tree differs');
 need(hex(receipt.review_sha256,64)&&WORKFLOWS.has(receipt.workflow_sha256)&&Array.isArray(receipt.collected_roles)&&sameNames(receipt.collected_roles,ROLES),'reviewed workflow or archive roles differ');
 need(exact(receipt.job_outcomes,JOBS)&&JOBS.every(name=>receipt.job_outcomes[name]==='success')&&exact(receipt.observed_job_ids,JOBS)&&JOBS.every(name=>positive(receipt.observed_job_ids[name]))&&new Set(Object.values(receipt.observed_job_ids)).size===JOBS.length,'complete successful job identities required');
 need(exact(receipt.dispatch_selection,['result_sha256','plan_sha256'])&&Object.values(receipt.dispatch_selection).every(value=>hex(value,64)),'owning dispatch chain digest absent');
 const checks={macos:['artifact-provenance','code-signature','notarization','update-payload-signature'],windows:['artifact-provenance','authenticode','update-payload-signature'],linux:['artifact-provenance','update-payload-signature'],extension:['artifact-provenance','deterministic-packaging']};
 need(exact(receipt.platform_verification_required,Object.keys(checks))&&Object.entries(checks).every(([role,wanted])=>Array.isArray(receipt.platform_verification_required[role])&&sameNames(receipt.platform_verification_required[role],wanted)),'platform verification requirements differ');
 need(exact(receipt.files,ROLES),'exact archive set required');const ids=new Set();
 for(const role of ROLES){const row=receipt.files[role];need(exact(row,['archive','artifact_id','archive_sha256','archive_bytes'])&&row.archive===role+'.zip'&&positive(row.artifact_id)&&!ids.has(row.artifact_id)&&hex(row.archive_sha256,64)&&positive(row.archive_bytes)&&row.archive_bytes<=STAGE_LIMITS.archive,'archive identity or bound differs');ids.add(row.artifact_id);}
 return receipt;
}

function publicPath(path){
 need(path===resolve(path)&&path.startsWith(join(homedir(),'Build')+'/')&&!/[\x00-\x1f\x7f]/.test(path),'physical Build path required');
 for(let at=path;;at=dirname(at)){const stat=lstatSync(at);need(!stat.isSymbolicLink()&&realpathSync(at)===at&&[0,process.getuid()].includes(stat.uid)&&!(stat.mode&0o022),'path custody differs');if(at==='/')break;}
}
export function readDeclaredBytes(fd,size,{read=readSync}={}){
 need(positive(size)&&size<=STAGE_LIMITS.role,'declared read bound');const bytes=Buffer.alloc(size);let offset=0;
 while(offset<size){const count=read(fd,bytes,offset,size-offset,null);need(count>0&&count<=size-offset,'input ended before declared size');offset+=count;}
 need(read(fd,Buffer.alloc(1),0,1,null)===0,'input grew beyond declared size');return bytes;
}
function readOwned(path,max){
 publicPath(path);const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{
  const before=fstatSync(fd);need(before.isFile()&&before.uid===process.getuid()&&before.nlink===1&&(before.mode&0o077)===0&&before.size>0&&before.size<=max,'bounded private regular input required');
  const bytes=readDeclaredBytes(fd,before.size),after=fstatSync(fd),named=lstatSync(path);need(bytes.length===before.size&&[after,named].every(row=>['dev','ino','size','mtimeMs','ctimeMs'].every(key=>row[key]===before[key])),'input changed while reading');return bytes;
 }finally{closeSync(fd);}
}
function memberName(value,{directory=false,flat=false}={}){
 need(typeof value==='string'&&value.length<=200&&!/[\x00-\x1f\x7f\\:]/.test(value)&&!value.startsWith('/'),'unsafe archive path');
 let name=value.startsWith('./')?value.slice(2):value;if(directory&&name.endsWith('/'))name=name.slice(0,-1);
 if(directory&&name==='')return '';
 const parts=name.split('/');need(parts.length<=4&&parts.every(part=>part!=='.'&&part!=='..'&&/^[A-Za-z0-9_. ()+-]+$/.test(part))&&(!flat||parts.length===1),'unsafe or unexpected archive path');return name;
}
function zipExtras(bytes){
 for(let at=0;at<bytes.length;){need(at+4<=bytes.length,'truncated ZIP extra');const kind=bytes.readUInt16LE(at),length=bytes.readUInt16LE(at+2);at+=4;need(at+length<=bytes.length&&[0x5455,0x7875,0x000a].includes(kind),'unsupported ZIP metadata or link extension');at+=length;}
}
/** Parse fixed-size ZIPs without trusting local headers, modes or inflation sizes. */
export function zipMembers(bytes,{maxBytes=STAGE_LIMITS.role,maxEntries=STAGE_LIMITS.entries}={}){
 need(bytes.length>=22&&bytes.length<=STAGE_LIMITS.archive,'ZIP archive bounds');let end=-1;
 for(let at=bytes.length-22;at>=Math.max(0,bytes.length-65557);at--)if(bytes.readUInt32LE(at)===0x06054b50&&at+22+bytes.readUInt16LE(at+20)===bytes.length){end=at;break;}
 need(end>=0&&bytes.readUInt16LE(end+4)===0&&bytes.readUInt16LE(end+6)===0,'ZIP end or multipart archive');
 const count=bytes.readUInt16LE(end+10),size=bytes.readUInt32LE(end+12),start=bytes.readUInt32LE(end+16);
 need(count>0&&count<=maxEntries&&bytes.readUInt16LE(end+8)===count&&start+size===end,'ZIP directory bounds');
 const result=new Map(),seen=new Set(),folded=new Set(),ranges=[];let at=start,total=0;
 for(let i=0;i<count;i++){
  need(at+46<=end&&bytes.readUInt32LE(at)===0x02014b50,'ZIP central header');
  const flags=bytes.readUInt16LE(at+8),method=bytes.readUInt16LE(at+10),crc=bytes.readUInt32LE(at+16),compressed=bytes.readUInt32LE(at+20),length=bytes.readUInt32LE(at+24),names=bytes.readUInt16LE(at+28),extra=bytes.readUInt16LE(at+30),comment=bytes.readUInt16LE(at+32),offset=bytes.readUInt32LE(at+42),mode=bytes.readUInt32LE(at+38)>>>16;
  need((flags&~0x0808)===0&&[0,8].includes(method)&&at+46+names+extra+comment<=end,'ZIP flags/method/header bounds');
  const rawName=bytes.subarray(at+46,at+46+names),text=new TextDecoder('utf-8',{fatal:true}).decode(rawName),directory=text.endsWith('/'),name=memberName(text,{directory});
  need(name!==''&&!seen.has(name)&&!folded.has(name.toLowerCase())&&[0,directory?0o040000:0o100000].includes(mode&0o170000),'duplicate, linked or unexpected ZIP member');seen.add(name);folded.add(name.toLowerCase());zipExtras(bytes.subarray(at+46+names,at+46+names+extra));
  need(offset+30<=start&&bytes.readUInt32LE(offset)===0x04034b50&&bytes.readUInt16LE(offset+6)===flags&&bytes.readUInt16LE(offset+8)===method,'ZIP local header differs');
  const localNames=bytes.readUInt16LE(offset+26),localExtra=bytes.readUInt16LE(offset+28),dataStart=offset+30+localNames+localExtra,dataEnd=dataStart+compressed;
  need(offset+30+localNames+localExtra<=start&&bytes.subarray(offset+30,offset+30+localNames).equals(rawName)&&dataEnd<=start,'ZIP local name/data bounds');zipExtras(bytes.subarray(offset+30+localNames,dataStart));
  if(!(flags&8))need(bytes.readUInt32LE(offset+14)===crc&&bytes.readUInt32LE(offset+18)===compressed&&bytes.readUInt32LE(offset+22)===length,'ZIP local sizes/CRC differ');
  let memberEnd=dataEnd;if(flags&8){let descriptor=dataEnd;if(descriptor+4<=start&&bytes.readUInt32LE(descriptor)===0x08074b50)descriptor+=4;need(descriptor+12<=start&&bytes.readUInt32LE(descriptor)===crc&&bytes.readUInt32LE(descriptor+4)===compressed&&bytes.readUInt32LE(descriptor+8)===length,'ZIP data descriptor differs');memberEnd=descriptor+12;}
  need(!ranges.some(([left,right])=>offset<right&&memberEnd>left),'overlapping ZIP members');ranges.push([offset,memberEnd]);
  total+=length;need(total<=maxBytes&&length<=maxBytes&&(!directory||length===0),'ZIP inflated bound');
  const packed=bytes.subarray(dataStart,dataEnd),data=method===0?packed:inflateRawSync(packed,{maxOutputLength:Math.max(1,length)});
  need(data.length===length&&crc32(data)===crc,'ZIP inflated length or CRC differs');if(!directory)result.set(name,data);
  at+=46+names+extra+comment;
 }
 need(at===end,'ZIP directory has unparsed bytes');return result;
}
function octal(bytes){const value=bytes.toString('ascii').replace(/\0.*$/,'').trim();need(/^[0-7]*$/.test(value),'non-octal TAR number');const result=parseInt(value||'0',8);need(Number.isSafeInteger(result),'TAR number bound');return result;}
function paxFields(bytes){
 need(bytes.length<=STAGE_LIMITS.pax,'PAX metadata bound');const fields={};let at=0;
 while(at<bytes.length){const space=bytes.indexOf(32,at);need(space>at&&space-at<=7,'PAX record length');const raw=bytes.toString('ascii',at,space);need(/^[1-9][0-9]*$/.test(raw),'PAX record length');const length=Number(raw),end=at+length;need(end<=bytes.length&&end>space+2&&bytes[end-1]===10,'PAX record bounds');const record=bytes.subarray(space+1,end-1),equal=record.indexOf(61);need(equal>0,'PAX assignment');const key=new TextDecoder('utf-8',{fatal:true}).decode(record.subarray(0,equal));need(!Object.hasOwn(fields,key)&&(['path','size','mtime','atime','ctime','uid','gid','uname','gname','SCHILY.fflags','LIBARCHIVE.creationtime'].includes(key)||/^(SCHILY|LIBARCHIVE)\.xattr\.[A-Za-z0-9_.-]+$/.test(key)),'unsupported PAX metadata');fields[key]=['path','size'].includes(key)?new TextDecoder('utf-8',{fatal:true}).decode(record.subarray(equal+1)):null;at=end;}
 return fields;
}
/** Desktop exporters produce only a root directory and flat regular artifacts. */
export function tarMembers(compressed){
 const bytes=gunzipSync(compressed,{maxOutputLength:STAGE_LIMITS.role}),result=new Map(),seen=new Set(),folded=new Set();let at=0,pending={},global={},headers=0;const sidecars=[];
 while(at+512<=bytes.length){const header=bytes.subarray(at,at+512);if(header.every(value=>value===0)){need(sidecars.every(name=>result.has(name)||name==='.'&&seen.has('')),'orphan AppleDouble metadata');need(Object.keys(pending).length===0&&bytes.length-at>=1024&&bytes.subarray(at).every(value=>value===0),'TAR termination or pending metadata');return result;}
  need(++headers<=STAGE_LIMITS.entries,'TAR member bound');const expected=octal(header.subarray(148,156));let checksum=0;for(let i=0;i<512;i++)checksum+=i>=148&&i<156?32:header[i];need(checksum===expected,'TAR checksum');
  const string=(start,size)=>new TextDecoder('utf-8',{fatal:true}).decode(header.subarray(start,start+size)).replace(/\0.*$/,'');const type=String.fromCharCode(header[156]||48);let size=octal(header.subarray(124,136));
  if(type==='x'||type==='g'){need(size<=STAGE_LIMITS.pax&&at+512+size<=bytes.length,'PAX header bound');const fields=paxFields(bytes.subarray(at+512,at+512+size));if(type==='g')global={...global,...fields};else{need(Object.keys(pending).length===0,'stacked PAX entry');pending=fields;}at+=512+Math.ceil(size/512)*512;continue;}
  need((type==='0'||type==='5')&&string(157,100)===''&&['ustar','ustar '].includes(string(257,6)),'linked or unexpected TAR member type');const fields={...global,...pending};pending={};if(fields.size!==undefined){need(/^(0|[1-9][0-9]{0,9})$/.test(fields.size),'PAX size');size=Number(fields.size);}
  const prefix=string(345,155),raw=fields.path??(prefix?prefix+'/':'')+string(0,100),name=memberName(raw,{directory:type==='5',flat:true});
  need(at+512+size<=bytes.length&&size<=STAGE_LIMITS.role&&!seen.has(name)&&!folded.has(name.toLowerCase()),'TAR data bounds or duplicate');seen.add(name);folded.add(name.toLowerCase());
  if(type==='5')need(name===''&&size===0,'unexpected desktop directory');
  else{const data=bytes.subarray(at+512,at+512+size);if(name.startsWith('._')){need(size<=4*1024**2&&size>=8&&data.readUInt32BE(0)===0x00051607,'invalid AppleDouble sidecar');sidecars.push(name.slice(2));}else result.set(name,data);}
  at+=512+Math.ceil(size/512)*512;
 }
 need(false,'TAR end blocks absent');
}

function nativeInventory(members,wrapper){
 const rows=[...members].map(([path,bytes])=>({path,bytes:bytes.length,sha256:hash(bytes)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 need(rows.every(row=>row.path==='manifest.json'||/^original\/(admission|source-manifest|qualification)\.json$/.test(row.path)||/^product\/swap_core(\.d\.ts|_bg\.wasm(\.d\.ts)?|\.js)$/.test(row.path)||/^wallet\/smirk_wasm(\.d\.ts|_bg\.wasm(\.d\.ts)?|\.js)$/.test(row.path))&&rows.reduce((n,row)=>n+row.bytes,0)<=48*1024**2,'native archive inventory differs');
 try{for(const name of ['original/admission.json','original/source-manifest.json','original/qualification.json'])strictStageJson(members.get(name));const manifest=strictStageJson(members.get('manifest.json'));need(manifest.selector==='browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse','combined native product required');return validatePortableNativeBundle(manifest,{rows,bytes:members},wrapper);}catch(error){if(error instanceof StageRefusal)throw error;throw new StageRefusal('Candidate staging refused: native bundle '+nativeReleaseRefusalCause(error)+'.');}
}
function unpackRole(role,archive,receipt,version){
 const outer=zipMembers(archive,role==='native'?{maxBytes:48*1024**2,maxEntries:24}:{});
 if(role==='native'){nativeInventory(outer,receipt.build_commit);return outer;}
 if(role==='extension'){need([...outer.keys()].every(name=>!name.includes('/')),'unexpected extension archive directory');return outer;}
 const wanted='smirk-desktop-'+role+'-v'+version+'-'+receipt.build_commit+'.tar.gz';need(outer.size===1&&outer.has(wanted),'desktop wrapper archive differs');return tarMembers(outer.get(wanted));
}
// Validate the owning source-archive verifier receipt against retained artifact bytes.
function sourceArchiveEvidence(members,receipt,version){
 const name='SOURCE-ARCHIVE-PROVENANCE-v'+version+'.json',archiveName='smirk-wallet-source-v'+version+'.zip';
 const raw=members.get(name),archive=members.get(archiveName);
 need(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=1024*1024,'bounded source archive provenance required');
 const value=strictStageJson(raw);
 need(exact(value,['schema','kind','canonicalCommit','canonicalTree','archiveSha256','retainedFileCount','excludedPaths','sourceOwnedCrlfProjections','retainedInventorySha256','retainedGitBlobInventorySha256','gitAncestryIncluded','knownPrivateBindingsAbsent','rawCanonicalArchiveMatched','compiledBuildVerified','projectPatternScanReplaced'])&&value.schema===1&&value.kind==='verified-public-source-archive','source archive provenance schema');
 need(value.canonicalCommit===receipt.build_commit&&value.canonicalTree===receipt.source_tree,'source archive provenance identity');
 need(value.gitAncestryIncluded===false&&value.knownPrivateBindingsAbsent===true&&value.rawCanonicalArchiveMatched===true&&value.compiledBuildVerified===false&&value.projectPatternScanReplaced===false,'source archive verifier assertions');
 need(positive(value.retainedFileCount)&&value.retainedFileCount<=10000&&hex(value.retainedInventorySha256,64)&&hex(value.retainedGitBlobInventorySha256,64),'source archive inventory evidence');
 const safePath=path=>typeof path==='string'&&Buffer.byteLength(path)<=4096&&!/[\x00-\x1f\x7f\\]/.test(path)&&!path.startsWith('/')&&!/^[A-Za-z]:/.test(path)&&path.split('/').every(part=>part!==''&&part!=='.'&&part!=='..'&&part.toLowerCase()!=='.git');
 need(Array.isArray(value.excludedPaths)&&value.excludedPaths.length>0&&value.excludedPaths.length<=10000&&value.excludedPaths.every(safePath)&&value.excludedPaths.every((path,at)=>at===0||value.excludedPaths[at-1]<path),'source archive excluded-path records');
 const excluded=new Set(value.excludedPaths),projections=value.sourceOwnedCrlfProjections;
 need(Array.isArray(projections)&&projections.length<=value.retainedFileCount&&projections.every(row=>exact(row,['path','gitBlobOid','archiveSha256'])&&safePath(row.path)&&row.path.endsWith('.ps1')&&!excluded.has(row.path)&&hex(row.gitBlobOid,40)&&hex(row.archiveSha256,64))&&projections.every((row,at)=>at===0||projections[at-1].path<row.path),'source archive line-ending projections');
 // Match verify-source-archive.py's raw archive bound; it emits no byte-count field.
 need(Buffer.isBuffer(archive)&&archive.length>=22&&archive.length<=128*1024**2,'source archive byte bound');
 need(hex(value.archiveSha256,64)&&value.archiveSha256===hash(archive),'source archive digest differs');
 return {name,sha256:hash(raw),archiveName,archiveSha256:hash(archive),archiveBytes:archive.length};
}
function platformMembers(role,members,receipt,ingressBase,nativeTuple,version){
 const name='RELEASE-PROVENANCE-'+role+'-v'+version+'.json';need(members.has(name),'platform provenance absent');
 const evidence=strictStageJson(members.get(name));
 need(exact(evidence,['schema','version','platform','source_commit','source_tree','approved_source_commit','ingress_base_commit','artifacts'])&&evidence.schema==='smirk-release-artifacts-v2'&&evidence.version===version&&evidence.platform===role&&evidence.source_commit===receipt.build_commit&&evidence.source_tree===receipt.source_tree&&evidence.approved_source_commit===receipt.source_commit&&evidence.ingress_base_commit===ingressBase&&Array.isArray(evidence.artifacts),'platform provenance differs from selected ingress');
 const sourceArchive=role==='extension'?sourceArchiveEvidence(members,receipt,version):null;
 const variants=role==='extension'?['chrome','firefox']:[null];
 for(const variant of variants){
  const sidecar='PUBLIC-NATIVE-PROVENANCE'+(variant?'-'+variant:'')+'.json';need(members.has(sidecar),'public product provenance absent');
  const expected={buildCommit:receipt.build_commit,nativeTuple};
  let chromeRecovery;
  try{
   assertPublicNativeProvenance(strictStageJson(members.get(sidecar)),expected);
   if(variant){
    const archiveName='smirk-wallet-'+variant+'-v'+version+'.zip';need(members.has(archiveName),'extension variant absent');
    const inner=zipMembers(members.get(archiveName),{maxBytes:128*1024**2,maxEntries:2048});
    const manifest=inner.get('manifest.json');
    need(manifest && manifest.length<=1024*1024 && strictStageJson(manifest).version===version,'extension manifest version differs');
    need(inner.has('native-swap/provenance.json')&&inner.get('native-swap/provenance.json').equals(members.get(sidecar)),'variant provenance differs');
    strictStageJson(inner.get('native-swap/provenance.json'));
    const checked=checkPublicNativeReader((file,maximum)=>{const raw=inner.get(file);need(raw&&raw.length<=maximum,'inner public product file absent or oversized');return raw;},expected);
    if(variant==='chrome'&&version==='0.3.4')chromeRecovery=checked;
   }
  }catch{throw new StageRefusal('Candidate staging refused: public product source/transport/variant differs.');}
  if(chromeRecovery){
   try{checkChromeReleaseRecovery(chromeRecovery);}
   catch{need(false,'v0.3.4 Chrome product lacks a qualified follower or receipt-only recovery tuple');}
  }
 }
 const allowed=new Set([name]);
 for(const row of evidence.artifacts){
  need(exact(row,['name','sha256'])&&typeof row.name==='string'&&row.name===memberName(row.name,{flat:true})&&!allowed.has(row.name)&&hex(row.sha256,64)&&members.has(row.name)&&hash(members.get(row.name))===row.sha256,'platform artifact identity/hash differs');
  const allowedExtensionNames=[...['chrome','firefox','source'].map(target=>'smirk-wallet-'+target+'-v'+version+'.zip'),'TOOLCHAIN-v'+version+'.txt','TOOLCHAIN-v0.3.0.txt'];
  const desktopTypes={macos:/(?:\.dmg|\.app\.tar\.gz)(?:\.sig)?$/,linux:/(?:\.AppImage|\.deb|\.rpm)(?:\.sig)?$/,windows:/(?:-(?:setup|portable)(?:-unsigned)?\.exe|\.msi)(?:\.sig)?$/};
  const artifactAllowed=role==='extension'?allowedExtensionNames.includes(row.name):desktopTypes[role].test(row.name);
  need(/^PUBLIC-NATIVE-PROVENANCE(?:-(?:chrome|firefox))?\.json$/.test(row.name)||artifactAllowed,'unexpected artifact type for this platform');allowed.add(row.name);
 }
 if(role==='extension'){allowed.add(sourceArchive.name);for(const metadata of ['SHA256SUMS-v0.3.0.txt','SHA256SUMS-v'+version+'.txt'])if(members.has(metadata))allowed.add(metadata);}
 need(sameNames([...members.keys()],[...allowed]),'unrecorded platform archive member');return sourceArchive;
}
function loadCollection(options){
 const raw=readOwned(options.collection,1024*1024);need(hash(raw)===options.collectionSha256,'reviewed collection digest differs');const receipt=collectionPolicy(strictStageJson(raw),options);
 need(sameNames(readdirSync(dirname(options.collection)),['collection.json',...ROLES.map(role=>role+'.zip')])&&basename(options.collection)==='collection.json','collection directory has unknown entries');return {raw,receipt};
}
export function stageCollectedCandidate(options){
 const version=options.version??'0.3.2';
 need(STAGING_ACTIVATION.has(version),'unsupported release version');
 need(['darwin','linux'].includes(process.platform),'staging requires macOS or Linux');
 need(hex(options.collectionSha256,64)&&positive(options.run)&&hex(options.source,40)&&hex(options.wrapper,40)&&hex(options.ingressBase,40)&&![options.source,options.wrapper].includes(options.ingressBase),'explicit reviewed collection/run/source/wrapper required');
 const expected=join(homedir(),'Build','smirk-release','v'+version+'-run-'+options.run,'staged');need(options.dest===expected,'fixed create-only candidate layout required');
 publicPath(dirname(options.dest));const parent=lstatSync(dirname(options.dest));need((parent.mode&0o777)===0o700&&parent.uid===process.getuid(),'private staging parent required');
 try{lstatSync(options.dest);need(false,'staged destination already exists');}catch(error){if(error.code!=='ENOENT')throw error;}
 const initialSpace=statfsSync(dirname(options.dest));need(Number(initialSpace.bavail)*Number(initialSpace.bsize)>=STAGE_LIMITS.total+512*1024**2,'staging free-space floor');
 const {raw,receipt}=loadCollection(options);let total=0;const admitted={};let nativeTuple,sourceArchiveProvenance;
 for(const role of ROLES){const row=receipt.files[role],archive=readOwned(join(dirname(options.collection),row.archive),STAGE_LIMITS.archive);need(archive.length===row.archive_bytes&&hash(archive)===row.archive_sha256,'archive bytes differ from collection');const members=unpackRole(role,archive,receipt,version);if(role==='native'){const validated=nativeInventory(members,receipt.build_commit);nativeTuple=publicNativeTuple(validated.original,hash(members.get('wallet/smirk_wasm_bg.wasm')),hash(members.get('wallet/smirk_wasm.js')));}else{const evidence=platformMembers(role,members,receipt,options.ingressBase,nativeTuple,version);if(role==='extension')sourceArchiveProvenance=evidence;}total+=[...members.values()].reduce((n,data)=>n+data.length,0);need(total<=STAGE_LIMITS.total,'total staged byte bound');admitted[role]=[...members].map(([name,data])=>[name,data.length,hash(data)]);}
 const free=statfsSync(dirname(options.dest));need(Number(free.bavail)*Number(free.bsize)>=total+512*1024**2,'staging free-space floor');mkdirSync(options.dest,{mode:0o700});
 for(const role of ROLES){const row=receipt.files[role],archive=readOwned(join(dirname(options.collection),row.archive),STAGE_LIMITS.archive);need(hash(archive)===row.archive_sha256,'archive changed before staging');const members=unpackRole(role,archive,receipt,version);need(JSON.stringify([...members].map(([name,data])=>[name,data.length,hash(data)]))===JSON.stringify(admitted[role]),'archive inventory changed');const directory=role==='extension'?options.dest:join(options.dest,role==='native'?'native-bundle':role);if(role!=='extension')mkdirSync(directory,{mode:0o700});
  for(const [name,data]of members){const target=join(directory,name),parent=dirname(target);if(parent!==directory){try{mkdirSync(parent,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}}writeFileSync(target,data,{mode:role==='linux'&&name.endsWith('.AppImage')?0o700:0o600,flag:'wx'});need(hash(readOwned(target,STAGE_LIMITS.role))===hash(data),'staged copy readback differs');}
 }
 const binding=verifyArtifacts(options.dest,version,options.wrapper,{approvedSourceCommit:options.source,sourceTree:receipt.source_tree,ingressBaseCommit:options.ingressBase},nativeTuple);
 need(hash(readOwned(options.collection,1024*1024))===hash(raw),'collection changed before completion');
 const result={schema:1,kind:'staged-smirk-schema2-candidate',version,run:options.run,collectionSha256:hash(raw),source:options.source,wrapper:options.wrapper,sourceTree:binding.sourceTree,ingressBaseCommit:binding.ingressBaseCommit,archiveSha256:Object.fromEntries(ROLES.map(role=>[role,receipt.files[role].archive_sha256])),sourceArchiveProvenance,state:'staged-and-provenance-verified',signaturesVerified:false,releaseQualified:false,published:false,receiptOriginAuthenticated:false};
 writeFileSync(join(options.dest,'STAGING-RECEIPT.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600,flag:'wx'});return result;
}
export function stageOptions(args){
 const required=['--activate','--collection','--collection-sha256','--run','--source','--wrapper','--ingress-base','--dest'];
 const parsed={};for(let i=0;i<args.length;i+=2){need([...required,'--version'].includes(args[i])&&!Object.hasOwn(parsed,args[i])&&args[i+1]&&!args[i+1].startsWith('--'),'unknown, repeated or missing staging argument');parsed[args[i]]=args[i+1];}
 need(required.every(key=>Object.hasOwn(parsed,key)),'missing required staging argument');
 const version=parsed['--version']??'0.3.2';
 need(STAGING_ACTIVATION.has(version),'unsupported release version');
 need(parsed['--activate']===STAGING_ACTIVATION.get(version)&&/^[1-9][0-9]{0,9}$/.test(parsed['--run']??''),'explicit staging activation/run required');return {version,collection:parsed['--collection'],collectionSha256:parsed['--collection-sha256'],run:Number(parsed['--run']),source:parsed['--source'],wrapper:parsed['--wrapper'],ingressBase:parsed['--ingress-base'],dest:parsed['--dest']};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{stageCollectedCandidate(stageOptions(process.argv.slice(2)));console.log('Fresh candidate staged and provenance verified; signatures and release qualification remain separate.');}
 catch(error){console.error(error instanceof StageRefusal?error.message:'Candidate staging failed; retain its partial destination.');process.exitCode=1;}
}
