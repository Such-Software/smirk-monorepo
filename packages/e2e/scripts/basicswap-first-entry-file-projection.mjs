/** Exact retained entry controls, bound only to the existing disposable maker test. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import ts from 'typescript';
export const FIRST_ENTRY_FILE_SOURCE='ce622c40ad9837c14988419850e73dccbe667489';
const digest=value=>createHash('sha256').update(value).digest('hex');
function declaration(source,name){
 const tree=ts.createSourceFile('entry.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),found=[];
 for(const node of tree.statements){
  if(ts.isFunctionDeclaration(node)&&node.name?.text===name)found.push(node.getText(tree).replace(/^export /,''));
  if(ts.isVariableStatement(node))for(const item of node.declarationList.declarations)if(ts.isIdentifier(item.name)&&item.name.text===name)found.push('const '+item.getText(tree)+';');
 }
 assert.equal(found.length,1,'Named entry declaration must be unique');return found[0];
}
export function projectFirstEntryFileFlow(fixtureSource,entrySource,waitingSource){
 const names=['readyActions','track','publishFileStatus','owned','onFileBlur','readyCurrent','performReady','renderControls','perform'];
 const retained=names.map(name=>declaration(entrySource,name)).join('\n')+'\n'+declaration(waitingSource,'firstNativeLeaderWaitingAction');
 const code=`async function readyBackupSavedFileFlow(actualSettlement,actualMaker,password,signal,outerPending,assertSyntheticCurrent){
  const controller={signal},pending=new Set();let maker=actualMaker,settlement=actualSettlement;
  let phase='file-save-ready',firstCause='none',firstCaught=false,firstError,closing=false;
  let filePending=false,reopenPending=false,blurSeen=false,pause,selectedBid,economic,attempted=false;
  const panel=document.createElement('section');document.body.append(panel);
  let fileStatus=document.createElement('output');fileStatus.dataset.testid='ready-backup-file-state';document.body.append(fileStatus);
  const fail=cause=>{const error=new Error('First entry file operation refused');error.cause=cause;throw error;};
  const current=()=>{assertSyntheticCurrent();if(signal.aborted||closing||firstCaught)return fail('closed');return {};};
  const remember=error=>{if(!firstCaught){firstCaught=true;firstError=error;firstCause=['busy','closed','phase','file','gesture'].includes(error?.cause)?error.cause:'unknown';}phase='failed';};
  ${retained}
  let removeMakerListener=maker.subscribe(()=>{if(!closing)renderControls();});
  window.addEventListener('blur',onFileBlur);renderControls();
  let caught=false,primary;const cleanup=[];
  try{
    await wait(()=>phase==='file-verifying'||firstCaught,signal,'saved-file-control');if(firstCaught)throw firstError;
    const terminal=(async()=>{await wait(()=>phase==='file-verified'||firstCaught,signal,'saved-file-verification');if(firstCaught)throw firstError;})();
    await approveSavedFileVerification(terminal,password);await Promise.all([...pending]);current();
    check(blurSeen&&settlement.readyBackupFileView().phase==='verified','saved-file-phase');
  }catch(error){caught=true;primary=error;}finally{
    closing=true;removeMakerListener();window.removeEventListener('blur',onFileBlur);panel.remove();fileStatus.remove();
    const outcomes=await Promise.allSettled([...pending]);for(const row of outcomes)if(row.status==='rejected')cleanup.push(row.reason);
  }
  if(caught||cleanup.length)throw savedFileFixtureFailure(caught,primary,cleanup);
 }`;
 const generated=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 const tree=ts.createSourceFile('fixture.ts',fixtureSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const matches=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='readyBackupSavedFileFlow');assert.equal(matches.length,1);
 const node=matches[0],source=fixtureSource.slice(0,node.getStart(tree))+generated+fixtureSource.slice(node.end);
 return {source,metadata:{sourceCommit40:FIRST_ENTRY_FILE_SOURCE,entrySha256:digest(entrySource),waitingSha256:digest(waitingSource),declarations:names,projectedFixtureSha256:digest(source),scope:'Actual retained file controls and coordinator operations; original enrollment/surface admission replaced only by the fresh synthetic owner check.'}};
}
