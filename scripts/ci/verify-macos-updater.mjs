/** Verify the final archive with the same pinned minisign key used by the client. */
import {createHash,createPublicKey,verify} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const need=(value,cause)=>{if(!value)throw Error(cause)};
function base64(value){need(typeof value==='string'&&value.length>0&&/^[A-Za-z0-9+/]+={0,2}$/.test(value),'base64 shape differs');const bytes=Buffer.from(value,'base64');need(bytes.toString('base64')===value,'base64 encoding differs');return bytes;}
function lines(value,limit){need(typeof value==='string'&&value.length<=limit,'public encoding exceeds bounds');return new TextDecoder('utf-8',{fatal:true}).decode(base64(value)).trimEnd().split('\n');}
export async function verifyMacosUpdater(archive,signature,publicKey){
 const keyLines=lines(publicKey,4096),sigLines=lines(signature.trim(),8192);
 need(keyLines.length===2&&keyLines[0].startsWith('untrusted comment: '),'public key format differs');
 need(sigLines.length===4&&sigLines[0].startsWith('untrusted comment: ')&&sigLines[2].startsWith('trusted comment: '),'signature format differs');
 const key=base64(keyLines[1]),sig=base64(sigLines[1]),global=base64(sigLines[3]);
 need(key.length===42&&key.subarray(0,2).equals(Buffer.from('Ed'))&&sig.length===74&&sig.subarray(0,2).equals(Buffer.from('ED'))&&global.length===64,'signature algorithm differs');
 need(key.subarray(2,10).equals(sig.subarray(2,10)),'signature uses another pinned key');
 const publicObject=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),key.subarray(10)]),format:'der',type:'spki'});
 const file=await open(archive,constants.O_RDONLY|constants.O_NOFOLLOW);
 let digest;
 try{const before=await file.stat();need(before.isFile()&&before.size>0&&before.size<=4*1024**3,'archive shape differs');const hash=createHash('blake2b512');let bytes=0;for await(const chunk of file.createReadStream({autoClose:false})){bytes+=chunk.length;need(bytes<=before.size,'archive grew');hash.update(chunk);}const after=await file.stat();need(bytes===before.size&&before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs,'archive changed');digest=hash.digest();}finally{await file.close();}
 need(verify(null,digest,publicObject,sig.subarray(10)),'archive signature rejected');
 need(verify(null,Buffer.concat([sig.subarray(10),Buffer.from(sigLines[2].slice('trusted comment: '.length).trim())]),publicObject,global),'trusted comment signature rejected');
 return true;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{need(process.argv.length===3,'one final archive required');const config=JSON.parse(await readFile(new URL('../../packages/desktop/src-tauri/tauri.conf.json',import.meta.url),'utf8'));await verifyMacosUpdater(process.argv[2],await readFile(process.argv[2]+'.sig','utf8'),config.plugins.updater.pubkey);console.log('Verified final macOS updater archive and pinned-key signature.');}
 catch{console.error('macOS signing: final updater signature verification refused.');process.exitCode=1;}
}
