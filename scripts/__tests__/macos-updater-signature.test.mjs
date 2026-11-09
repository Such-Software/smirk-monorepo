/** Actual pinned Tauri signer interoperability with disposable synthetic keys. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyMacosUpdater} from '../ci/verify-macos-updater.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
test('final archive signature accepts the real Tauri format and rejects changed bytes, key and comment',async t=>{
 const folder=await mkdtemp(join(tmpdir(),'smirk-owned-updater-'));await chmod(folder,0o700);t.after(()=>rm(folder,{recursive:true,force:true}));
 const secret=join(folder,'owned.key'),archive=join(folder,'Owned.app.tar.gz'),cli=resolve(root,'node_modules/.bin/tauri');
 const generated=spawnSync(cli,['signer','generate','--ci','--write-keys',secret],{encoding:'utf8',timeout:30000});assert.equal(generated.status,0,'Owned synthetic Tauri key generation failed');await chmod(secret,0o600);
 const key=await readFile(secret,'utf8'),publicKey=(await readFile(secret+'.pub','utf8')).trim();await writeFile(archive,'PUBLIC_DUMMY_FINAL_STAPLED_BYTES',{mode:0o600});
 const args=['signer','sign',archive];assert.ok(args.every(value=>!value.includes(key)));
 const signed=spawnSync(cli,args,{env:{...process.env,TAURI_SIGNING_PRIVATE_KEY:key,TAURI_SIGNING_PRIVATE_KEY_PASSWORD:''},encoding:'utf8',timeout:30000});assert.equal(signed.status,0,'Owned synthetic Tauri signing failed');for(const value of [key,key.trim()])assert.ok(!signed.stdout.includes(value)&&!signed.stderr.includes(value),'Signer disclosed the owned private key');
 const rejectedPassword=randomBytes(32).toString('hex');const refused=spawnSync(cli,args,{env:{...process.env,TAURI_SIGNING_PRIVATE_KEY:key,TAURI_SIGNING_PRIVATE_KEY_PASSWORD:rejectedPassword},encoding:'utf8',timeout:30000});assert.notEqual(refused.status,0,'Wrong encrypted-key password was admitted');for(const value of [key,key.trim(),rejectedPassword])assert.ok(!refused.stdout.includes(value)&&!refused.stderr.includes(value),'Signer disclosed protected input on refusal');
 const signature=await readFile(archive+'.sig','utf8');assert.equal(await verifyMacosUpdater(archive,signature,publicKey),true);
 await writeFile(archive,'PUBLIC_DUMMY_PRE_STAPLE_BYTES');await assert.rejects(verifyMacosUpdater(archive,signature,publicKey));await writeFile(archive,'PUBLIC_DUMMY_FINAL_STAPLED_BYTES');
 const decoded=Buffer.from(signature,'base64').toString('utf8').replace('timestamp:','timestamp:9');await assert.rejects(verifyMacosUpdater(archive,Buffer.from(decoded).toString('base64'),publicKey));
 const wrong=Buffer.from(publicKey,'base64').toString('utf8').trimEnd().split('\n');const bytes=Buffer.from(wrong[1],'base64');bytes[2]^=1;wrong[1]=bytes.toString('base64');await assert.rejects(verifyMacosUpdater(archive,signature,Buffer.from(wrong.join('\n')+'\n').toString('base64')));
});
