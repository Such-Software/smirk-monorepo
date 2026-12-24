import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {test} from 'node:test';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {compareInstalled} from './extension-tree';
test('parallel tip verifies all loaded bytes and rejects substitutions without replacing anything',()=>{
  const root=mkdtempSync(join(tmpdir(),'verify-extension-'));
  try{
    const a=join(root,'reference'),b=join(root,'live');
    for(const d of [a,b]){
      mkdirSync(join(d,'dist'),{recursive:true,mode:0o700});
      writeFileSync(join(d,'dist','wallet.js'),'original',{mode:0o600});
    }
    const f=join(b,'dist','wallet.js');
    compareInstalled(a,b);
    writeFileSync(f,'modified');
    assert.throws(()=>compareInstalled(a,b));
    rmSync(f);
    assert.throws(()=>compareInstalled(a,b));
    symlinkSync(join(a,'dist','wallet.js'),f);
    assert.throws(()=>compareInstalled(a,b));
  }finally{rmSync(root,{recursive:true,force:true});}
});
