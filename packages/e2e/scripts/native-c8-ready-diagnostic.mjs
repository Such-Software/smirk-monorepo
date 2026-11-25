/** The standalone C8 diagnostic has one page and no application network. */
const freeze=value=>{
 if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}
 return value;
};
export const C8_READY_PURPOSE='private-alice-c8-ready-observation';
export const C8_READY_PAGE='recovery.html';
export const C8_READY_WORKER='background.js';
export const C8_READY_MANIFEST=freeze({
 manifest_version:3,name:'Smirk C8 Ready observation',version:'0.3.2',permissions:['storage'],
 background:{service_worker:C8_READY_WORKER,type:'module'},
 content_security_policy:{extension_pages:"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; connect-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'"},
});

export function c8OwnerMayRelease({browserStarted,browserRetired,inputRequested,pageVerified}){
 return !browserStarted||browserRetired&&(!inputRequested||pageVerified);
}

export async function driveC8DiagnosticPage({context,origin,assertCurrent,readInput}){
 if(!/^chrome-extension:\/\/[a-p]{32}$/.test(origin))throw new Error('c8-diagnostic-extension-origin');
 assertCurrent();
 await context.route('**/*',route=>route.request().url().startsWith(origin+'/') ? route.continue() : route.abort());
 await context.routeWebSocket(()=>true,route=>route.close());
 const page=await context.newPage();
 const href=origin+'/'+C8_READY_PAGE;
 let carrier;
 const currentPage=()=>{
  assertCurrent();
  if(page.url()!==href)throw new Error('c8-diagnostic-page-changed');
 };
 try{
  await page.goto(href,{waitUntil:'load',timeout:10000});
  await page.bringToFront();
  currentPage();
  carrier=await page.evaluateHandle(expected=>{
   const originalDocument=document;
   const originalEntry=Object.getOwnPropertyDescriptor(window,'runC8ReadyObservation');
   if(!originalEntry||typeof originalEntry.value!=='function'||originalEntry.writable||originalEntry.configurable)
    throw new Error('c8-diagnostic-page-entry');
   return (deliver,value)=>{
    const currentEntry=Object.getOwnPropertyDescriptor(window,'runC8ReadyObservation');
    if(location.href!==expected||document!==originalDocument||document.visibilityState!=='visible'||
       !document.hasFocus()||currentEntry?.value!==originalEntry.value)
     throw new Error('c8-diagnostic-page-changed');
    return deliver?originalEntry.value(value):true;
   };
  },href);
  if(await carrier.evaluate(invoke=>invoke(false))!==true)throw new Error('c8-diagnostic-page-entry');
  currentPage();
  let input=await readInput();
  let result;
  try{
   currentPage();
   if(await carrier.evaluate(invoke=>invoke(false))!==true)throw new Error('c8-diagnostic-page-entry');
   currentPage();
   // JSHandle evaluation stays tied to the verified document's execution context.
   result=await carrier.evaluate((invoke,value)=>invoke(true,value),input);
  }finally{input=undefined;}
  currentPage();
  if(result?.schema!==1||result.financialAuthority!==false||
    !['private-c8-native-ready-unfunded','private-c8-ready-observation-refused'].includes(result.kind))
   throw new Error('c8-diagnostic-terminal');
  return result;
 }finally{
  try{await carrier?.dispose();}finally{await page.close();}
 }
}
