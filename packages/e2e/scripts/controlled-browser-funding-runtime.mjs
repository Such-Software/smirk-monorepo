/** Existing funding runtime custody policy, observed before dependency imports. */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, readlink, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
const need=(value,cause)=>{if(!value)throw Error(cause);};
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const identity=row=>['dev','ino','nlink','size','mode','uid','mtimeNs','ctimeNs'].map(key=>String(row[key])).join(':');
const workspaces=Object.freeze({'@such-software/smirk-dapp-api':'packages/dapp-api','@smirk/ui':'packages/ui','@smirk/core':'packages/core','@smirk/extension':'packages/extension','@smirk/swap':'packages/swap','@smirk/wasm':'packages/wasm','@smirk/desktop':'packages/desktop','@smirk/keymap':'packages/keymap','@smirk/e2e':'packages/e2e','@smirk/assets':'packages/assets','@smirk/dapp-browser':'packages/dapp-browser'});
async function fileDigest(path,maximum){
 const before=await lstat(path,{bigint:true});need(before.isFile()&&!before.isSymbolicLink()&&[0n,BigInt(process.getuid())].includes(before.uid)&&!(before.mode&0o022n)&&before.size>=0n&&before.size<=BigInt(maximum),'funding_runtime_file_custody');
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{need(identity(before)===identity(await file.stat({bigint:true})),'funding_runtime_file_changed');const digest=createHash('sha256'),buffer=Buffer.alloc(1024*1024);let remaining=Number(before.size);
  while(remaining){const row=await file.read(buffer,0,Math.min(buffer.length,remaining),null);need(row.bytesRead>0,'funding_runtime_short_read');digest.update(buffer.subarray(0,row.bytesRead));remaining-=row.bytesRead;}
  const extra=await file.read(buffer,0,1,null);need(extra.bytesRead===0&&identity(before)===identity(await file.stat({bigint:true}))&&identity(before)===identity(await lstat(path,{bigint:true})),'funding_runtime_file_changed');return{sha256:digest.digest('hex'),info:before};
 }finally{await file.close();}
}
/** This authenticates a reviewed installed tree, not an installer or a registry. */
export async function fundingInstalledDependencySnapshot(root){
 const base=join(root,'node_modules'),rows=[],aliases=new Map();let nodes=0,total=0;
 need(await realpath(root)===root,'funding_runtime_physical_source');
 let sourceNodes=0;
 async function noShadow(path,depth=0){
  need(depth<=32&&++sourceNodes<=50000,'funding_runtime_source_directory_bound');
  let entries;try{entries=await readdir(path,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return;throw error;}
  for(const entry of entries){need(++sourceNodes<=50000,'funding_runtime_source_directory_bound');if(entry.name==='node_modules')throw Error('funding_runtime_shadow_modules');if(entry.isDirectory())await noShadow(join(path,entry.name),depth+1);}
 }
 await noShadow(join(root,'scripts'));await noShadow(join(root,'packages'));

 async function walk(path){const before=await lstat(path,{bigint:true});need(++nodes<=50000&&before.isDirectory()&&!before.isSymbolicLink()&&[0n,BigInt(process.getuid())].includes(before.uid)&&!(before.mode&0o022n),'funding_runtime_tree_custody');
  for(const name of (await readdir(path)).sort()){
   need(++nodes<=50000,'funding_runtime_node_bound');const child=join(path,name),info=await lstat(child,{bigint:true}),key=relative(base,child);
   if(info.isSymbolicLink()){
    const target=await realpath(child),targetName=relative(root,target),literal=await readlink(child);
    need(target.startsWith(base+'/')||workspaces[key]===targetName,'funding_runtime_unhashed_link');
    need(identity(info)===identity(await lstat(child,{bigint:true}))&&await readlink(child)===literal,'funding_runtime_link_changed');rows.push([key,hash('link\0'+literal+'\0'+targetName)]);
   }else if(info.isDirectory())await walk(child);
   else{const file=await fileDigest(child,64*1024*1024);total+=Number(file.info.size);need(total<=1024*1024*1024,'funding_runtime_byte_bound');const id=String(file.info.dev)+':'+String(file.info.ino),group=aliases.get(id)??{links:file.info.nlink,identity:identity(file.info),sha256:file.sha256,paths:new Set()};
    need(group.identity===identity(file.info)&&group.sha256===file.sha256,'funding_runtime_hardlinks_changed');group.paths.add(child);aliases.set(id,group);rows.push([key,file.sha256]);}
  }
  const after=await lstat(path,{bigint:true});need(identity(before)===identity(after),'funding_runtime_directory_changed');
 }
 await walk(base);
 for(const group of aliases.values()){need(BigInt(group.paths.size)===group.links,'funding_runtime_external_hardlink');for(const path of group.paths)need(identity(await lstat(path,{bigint:true}))===group.identity,'funding_runtime_hardlinks_changed');}
 rows.sort((a,b)=>a[0].localeCompare(b[0]));return Object.freeze({sha256:hash(JSON.stringify(rows)),files:rows.length,bytes:total});
}
export function assertFundingRuntimeArguments(){
 need(process.execArgv.length===0,'funding_runtime_node_arguments');
 for(const [key,value]of Object.entries(process.env))if(value&&['NODE_OPTIONS','NODE_PATH','DEBUG','PWDEBUG'].includes(key))throw Error('funding_runtime_environment_override');
}
export async function fundingRuntimeSnapshot(root){
 assertFundingRuntimeArguments();
 const path=await realpath(process.execPath),node=await fileDigest(path,512*1024*1024);need(node.info.nlink===1n,'funding_runtime_node_hardlink');
 const entries={};for(const name of ['@playwright/test','esbuild','tsx/esm/api']){const path=await realpath(new URL(import.meta.resolve(name)));need(path.startsWith(join(root,'node_modules')+'/'),'funding_runtime_external_tool_entry');entries[name]=relative(root,path);}
 return Object.freeze({schema:1,entries:Object.freeze(entries),node:Object.freeze({path,version:process.version,sha256:node.sha256}),dependencies:await fundingInstalledDependencySnapshot(resolve(root))});
}
