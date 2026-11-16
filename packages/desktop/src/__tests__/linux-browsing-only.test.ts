import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {IframeBrowserController} from '../../../dapp-browser/src/iframe-controller';

test('actual desktop Linux installer selects opaque browsing and leaves native hosts separate', async () => {
  const source = await readFile(new URL('../main.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true);
  const functions = ast.statements.filter(ts.isFunctionDeclaration);
  const required = ['isLinuxDesktop','installIframeController','installBrowserController'];
  const selected = required.map(name => {
    const node = functions.find(n => n.name?.text === name); assert(node); return node.getText(ast);
  }).join('\n');
  const js = ts.transpileModule(selected, {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  for (const [ua, linux] of [['Mozilla Linux x86_64',true],['Mozilla Macintosh',false],['Mozilla Windows NT',false]] as const) {
    const scope:{__smirk_browser__?:unknown} = {};
    let nativeCalls = 0;
    const native = {};
    await new Function('navigator','globalThis','IframeBrowserController','installTauriController', js+';return installBrowserController();')(
      {userAgent:ua}, scope, IframeBrowserController, async()=>{nativeCalls++; return native;});
    if (linux) {
      assert(scope.__smirk_browser__ instanceof IframeBrowserController);
      assert.equal(scope.__smirk_browser__.browsingOnly,true);
      assert.equal(nativeCalls,0);
    } else { assert.equal(scope.__smirk_browser__,native); assert.equal(nativeCalls,1); }
  }
});
