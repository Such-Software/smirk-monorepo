import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,symlink,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FIREFOX_FOCUS_ARTIFACT,verifyFirefoxFocusArchive,assertFirefoxFocusPlatform} from './basicswap-native-firefox-focus.mjs';
test('unsupported browser platforms refuse without touching artifacts or a browser',()=>{
 assertFirefoxFocusPlatform('linux','x64');for(const [platform,arch]of[['darwin','x64'],['linux','arm64'],['win32','x64']])assert.throws(()=>assertFirefoxFocusPlatform(platform,arch));
});
test('physical-focus browser pin is an immutable official HTTPS artifact with a bounded archive',()=>{
 assert.ok(Object.isFrozen(FIREFOX_FOCUS_ARTIFACT));const url=new URL(FIREFOX_FOCUS_ARTIFACT.url);assert.equal(url.protocol,'https:');assert.equal(url.hostname,'archive.mozilla.org');assert.match(FIREFOX_FOCUS_ARTIFACT.sha512,/^[0-9a-f]{128}$/);assert.ok(FIREFOX_FOCUS_ARTIFACT.maximumBytes<128*1024*1024);
});
test('archive qualification rejects substituted bytes and links before extraction or launch',async()=>{
 const root=await mkdtemp(join(tmpdir(),'firefox-pin-'));
 try{const file=join(root,'archive');await writeFile(file,'inert test bytes');await assert.rejects(verifyFirefoxFocusArchive(file));const link=join(root,'link');await symlink(file,link);await assert.rejects(verifyFirefoxFocusArchive(link));const directory=join(root,'directory');await mkdir(directory);await assert.rejects(verifyFirefoxFocusArchive(directory));}finally{await rm(root,{recursive:true,force:true});}
});
