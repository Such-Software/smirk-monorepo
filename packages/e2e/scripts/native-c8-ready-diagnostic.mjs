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

// Only a separately reviewed original-origin graph and owner may launch this page.
const reviewedC8Diagnostic=null;
export function requireC8DiagnosticReview(reviewSha256){
 if(reviewedC8Diagnostic===null)throw new Error('c8-diagnostic-launch-closed');
 if(reviewedC8Diagnostic.reviewSha256!==reviewSha256)throw new Error('c8-diagnostic-exact-review');
 return reviewedC8Diagnostic;
}

// The reviewed owner supplies the already isolated original-profile binding and native carrier.
export async function launchC8ReadyDiagnostic(reviewSha256,{acquireOwner,browserOptions,readInput,observeRetirement}){
 const review=requireC8DiagnosticReview(reviewSha256);
 if(browserOptions.profile!==review.profile||browserOptions.extension!==review.extension||
    browserOptions.expectedExtensionId!==review.extensionId||browserOptions.expectedExecutableSha256!==review.chromiumSha256||
    !Number.isSafeInteger(browserOptions.workTimeoutMs)||Date.now()+browserOptions.workTimeoutMs>=review.expiresAt)
  throw new Error('c8-diagnostic-browser-binding');
 const {withRetainedFundingBrowser}=await import('./controlled-browser-funding-browser.mjs');
 const {checkC8DiagnosticPackage}=await import('../../../scripts/lib/native-settlement-recovery-browser.mjs');
 await checkC8DiagnosticPackage(review.extension,review.artifactDigest32);
 const release=await acquireOwner();
 let browserStarted=false,browserRetired=false,inputRequested=false,pageVerified=false;
 try{
  await checkC8DiagnosticPackage(review.extension,review.artifactDigest32);
  browserStarted=true;
  const result=await withRetainedFundingBrowser(browserOptions,async ({context,origin,assertCurrent})=>{
   const current=()=>{assertCurrent();if(Date.now()>=review.expiresAt)throw new Error('c8-diagnostic-review-expired');};
   return driveC8DiagnosticPage({context,origin,assertCurrent:current,readInput:()=>{
    inputRequested=true;
    return readInput();
   }});
  },async terminal=>{
   await observeRetirement(terminal);
   browserRetired=terminal.terminal===true&&terminal.normalExit===true&&terminal.groupAbsent===true&&terminal.retirementErrors===0;
  });
  if(!browserRetired)throw new Error('c8-diagnostic-browser-retirement');
  pageVerified=result.value?.kind==='private-c8-native-ready-unfunded'&&result.value.resourcesRetired===true;
  return result;
 }finally{await release(c8OwnerMayRelease({browserStarted,browserRetired,inputRequested,pageVerified}));}
}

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
