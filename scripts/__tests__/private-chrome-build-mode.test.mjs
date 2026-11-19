import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import ts from 'typescript';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const scripts=JSON.parse(readFileSync(join(root,'packages/extension/package.json'),'utf8')).scripts;
const config=readFileSync(join(root,'packages/extension/vite.config.ts'),'utf8');
const ast=ts.createSourceFile('vite.config.ts',config,ts.ScriptTarget.Latest,true);
const hook=ast.statements.find(row=>ts.isFunctionDeclaration(row)&&row.name?.text==='copyMonorepoAssets');
assert.ok(hook);
const hookCode=ts.transpileModule(hook.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;

for(const privateMode of [false,true])test(`the normal Chrome npm entry delivers ${privateMode?'private mode':'ordinary arguments'} to Vite and retains its owning manifest copy`,()=>{
 const base=mkdtempSync(join(tmpdir(),'smirk-chrome-mode-'));
 try{
  const extension=join(base,'packages/extension'),bin=join(base,'bin'),wallet=join(base,'crates/smirk-wasm/pkg');
  for(const path of [extension,bin,wallet])mkdirSync(path,{recursive:true});
  const manifest=Buffer.from(JSON.stringify({manifest_version:3,name:'fundless build fixture',version:'0.0.1'}));
  writeFileSync(join(extension,'manifest.json'),manifest);
  writeFileSync(join(wallet,'smirk_wasm.js'),'inert public fixture glue\n');
  writeFileSync(join(wallet,'smirk_wasm_bg.wasm'),'inert public fixture bytes\n');
  writeFileSync(join(extension,'package.json'),JSON.stringify({private:true,scripts:{'build:chrome':scripts['build:chrome']}}));
  // Replace only the expensive Vite executable. Exercise the actual npm script
  // and actual owning writeBundle hook, including its relative wallet paths.
  const vite=join(bin,'vite');
  writeFileSync(vite,'#!/usr/bin/env node\n'+
   "const {mkdirSync,copyFileSync,existsSync,writeFileSync}=require('node:fs');\n"+
   "const copyDirRecursive=()=>{throw Error('unexpected fixture directory copy');};\n"+hookCode+
   "writeFileSync('vite-argv.json',JSON.stringify(process.argv.slice(2)));copyMonorepoAssets().writeBundle();\n");
  chmodSync(vite,0o700);
  const args=['run','build:chrome',...(privateMode?['--','--mode','private-chrome-p8']:[])];
  const result=spawnSync('npm',args,{cwd:extension,encoding:'utf8',timeout:15000,
   env:{PATH:bin+':'+process.env.PATH,HOME:base,LANG:'C',LC_ALL:'C',npm_config_cache:join(base,'npm-cache')}});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(extension,'vite-argv.json'),'utf8')),['build',...(privateMode?['--mode','private-chrome-p8']:[])]);
  assert.deepEqual(readFileSync(join(extension,'dist/manifest.json')),manifest);
  assert.deepEqual(readFileSync(join(extension,'dist/wasm/smirk_wasm_bg.wasm')),readFileSync(join(wallet,'smirk_wasm_bg.wasm')));
 }finally{rmSync(base,{recursive:true,force:true});}
});
