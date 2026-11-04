/** Unpatched Firefox is required for physical focus; Juggler forces hasFocus. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {lstat,mkdir,readFile,realpath,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const run=promisify(execFile);
export const FIREFOX_FOCUS_ARTIFACT=Object.freeze({
 version:'159.0',platform:'linux',arch:'x64',
 url:'https://archive.mozilla.org/pub/firefox/releases/159.0/linux-x86_64/en-US/firefox-159.0.tar.xz',
 sha512:'d81bb0b4334cd3e1add28102c8cad149d80a5441f96389a469f48d6268d53a8b2cf8582f1de946a44c9c088c526adbd006e1a8be1ac188ca43dfd15ae2d684c0',
 maximumBytes:100*1024*1024,
});
export function assertFirefoxFocusPlatform(platform=process.platform,arch=process.arch){
 assert.equal(platform,FIREFOX_FOCUS_ARTIFACT.platform,'Physical Firefox qualification requires the pinned Linux artifact');assert.equal(arch,FIREFOX_FOCUS_ARTIFACT.arch);
}
export async function verifyFirefoxFocusArchive(path){
 const info=await lstat(path);assert.ok(info.isFile()&&!info.isSymbolicLink()&&info.uid===process.getuid()&&info.size>0&&info.size<=FIREFOX_FOCUS_ARTIFACT.maximumBytes,'Pinned Firefox archive ownership or bounds refused');
 const bytes=await readFile(path);assert.equal(bytes.length,info.size);assert.equal(createHash('sha512').update(bytes).digest('hex'),FIREFOX_FOCUS_ARTIFACT.sha512,'Pinned official Firefox archive digest refused');
 return info.size;
}
export async function prepareFirefoxNativeFocus(firefox,caseDirectory){
 assertFirefoxFocusPlatform();
 const parent=await lstat(caseDirectory);assert.ok(parent.isDirectory()&&!parent.isSymbolicLink()&&parent.uid===process.getuid()&&(parent.mode&0o777)===0o700&&await realpath(caseDirectory)===caseDirectory,'Owned private Firefox artifact directory required');
 const directory=join(caseDirectory,'official-firefox');await mkdir(directory,{mode:0o700});const archive=join(directory,'firefox.tar.xz');
 await run('curl',['--fail','--silent','--show-error','--location','--proto','=https','--tlsv1.2','--max-time','120','--max-filesize',String(FIREFOX_FOCUS_ARTIFACT.maximumBytes),'--output',archive,FIREFOX_FOCUS_ARTIFACT.url],{timeout:125000,maxBuffer:8192});
 const bytes=await verifyFirefoxFocusArchive(archive);
 await run('tar',['-xJf',archive,'-C',directory],{timeout:30000,maxBuffer:8192});
 const executablePath=join(directory,'firefox','firefox'),info=await lstat(executablePath);assert.ok(info.isFile()&&!info.isSymbolicLink()&&info.uid===process.getuid());
 const executableSha256=createHash('sha256').update(await readFile(executablePath)).digest('hex');
 await writeFile(join(directory,'provenance.json'),JSON.stringify({...FIREFOX_FOCUS_ARTIFACT,bytes,executableSha256,automation:'public-playwright-bidi',sandboxUnchanged:true})+'\n',{flag:'wx',mode:0o600});
 return Object.freeze({launchPersistentContext:async(profile,options)=>{
  assert.equal(createHash('sha256').update(await readFile(executablePath)).digest('hex'),executableSha256,'Pinned Firefox executable changed');
  return firefox.launchPersistentContext(profile,{...options,channel:'moz-firefox',executablePath});
 }});
}
