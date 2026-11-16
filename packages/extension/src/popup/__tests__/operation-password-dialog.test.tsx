import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {h,render} from 'preact';
import {operationCanceled,isOperationCanceled} from '../operation-cancellation';
import {useEffect,useRef,useState} from 'preact/hooks';
import {installMiniDom,miniDocument,MiniElement,byTestId,buttonsByText,click} from '../../../../ui/src/components/__tests__/mini-dom';

const flush=()=>new Promise<void>(done=>setImmediate(done));
function emit(element:MiniElement,type:string){
 const event={type,target:element,currentTarget:element,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){}};
 for(const listener of element.listeners.get(type)??[])listener.call(element,event);
}
test('one-use historical password verification preserves the actual refusal',async()=>{
 const restore=installMiniDom(),body=miniDocument.createElement('body');
 const oldHTMLElement=(globalThis as {HTMLElement?:unknown}).HTMLElement;
 (globalThis as {HTMLElement?:unknown}).HTMLElement=MiniElement;
 Object.defineProperty(document,'body',{configurable:true,value:body});
 const oldFocus=(MiniElement.prototype as {focus?:()=>void}).focus;
 (MiniElement.prototype as {focus?:()=>void}).focus=()=>{};
 try{
  const text=await readFile(new URL('../operation-password-dialog.tsx',import.meta.url),'utf8');
  const tree=ts.createSourceFile('dialog.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const source=tree.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(tree).replace(/^export /,'')).join('\n');
  const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React,jsxFactory:'h'}}).outputText;
  const promptOperationPassword=new Function('h','render','useEffect','useRef','useState','operationCanceled',code+';return promptOperationPassword;')(h,render,useEffect,useRef,useState,operationCanceled) as
   (description:string,verify:(password:string)=>Promise<void>,signal?:AbortSignal,retryOnFailure?:boolean)=>Promise<void>;
  const pending=promptOperationPassword('Historical recovery',async()=>{throw Error('Synthetic native association refused.');},undefined,false);
  const rejected=assert.rejects(pending,/Synthetic native association refused/);
  await flush();const input=byTestId(body,'operation-password');assert(input);
  (input as unknown as HTMLInputElement).value='synthetic-password';emit(input,'input');await flush();
  let form:MiniElement|null=input;while(form&&form.localName!=='form')form=form.parentNode as MiniElement|null;
  assert(form);emit(form,'submit');await rejected;
  assert.equal(body.textContent,'');
  const canceled=promptOperationPassword('Historical recovery',async()=>{throw Error('Verifier must not run.');},undefined,false);
  const cancellation=assert.rejects(canceled,isOperationCanceled);
  await flush();const cancel=buttonsByText(body,/^Cancel$/)[0];assert(cancel);click(cancel);await cancellation;
  let release!:()=>void,finished=false;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const late=promptOperationPassword('Historical recovery',async()=>{await gate;finished=true;},undefined,false);
  const lateCancellation=assert.rejects(late,isOperationCanceled);
  await flush();const lateInput=byTestId(body,'operation-password');assert(lateInput);
  (lateInput as unknown as HTMLInputElement).value='synthetic-password';emit(lateInput,'input');await flush();
  let lateForm:MiniElement|null=lateInput;while(lateForm&&lateForm.localName!=='form')lateForm=lateForm.parentNode as MiniElement|null;
  assert(lateForm);emit(lateForm,'submit');await flush();
  const lateCancel=buttonsByText(body,/^Cancel$/)[0];assert(lateCancel);click(lateCancel);await lateCancellation;
  assert.equal(finished,false);release();await flush();assert.equal(finished,true);assert.equal(body.textContent,'');

 }finally{
  (MiniElement.prototype as {focus?:()=>void}).focus=oldFocus;
  (globalThis as {HTMLElement?:unknown}).HTMLElement=oldHTMLElement;
  restore();
 }
});
