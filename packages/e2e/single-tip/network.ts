import type { BrowserContext, Page, Request, Route } from '@playwright/test';
import { api } from './guards.js';

// Chromium offscreen documents can bypass context.route(). Deny direct
// Chromium connections, including loopback, then forward only reviewed traffic
// from Playwright. Offscreen auth fallback is deliberately unavailable here.
export const tipBrowserArgs = [
  '--proxy-server=http://blocked.invalid:80',
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--proxy-bypass-list=<-loopback>',
];

const operations = new Set([
  'auth/check-restore','auth/extension','auth/nostr','auth/refresh','auth/pow-challenge',
  'wallet/restore/plan','wallet/heights','wallet/balance','wallet/history','wallet/fees','wallet/utxos',
  ...['balance','balance_multi','activity_multi','history','history_multi','utxos','utxos_multi','fee'].map(p=>'wallet/utxo/'+p),
  ...['height','balance','history','register','provision_subaddrs','random_outs','unspent_outs',
    'xmr_evidence','wow_evidence','xmr_watch','wow_watch'].map(p=>'wallet/lws/'+p),
  'wallet/grin/scan','wallet/grin/kernel','wallet/grin/restore-origin-v2',
  'wallet/eth/account','wallet/eth/receipt',
]);

export function routine(method:string,url:string) {
  if(!url.startsWith(api+'/')) return false;
  return method==='GET' || method==='OPTIONS' || (method==='POST' && operations.has(url.slice(api.length+1)));
}

export function fromPopup(req:Request,page:Page) {
  try { return !req.serviceWorker() && req.frame()===page.mainFrame(); }
  catch { return false; }
}

export async function forward(route:Route) {
  try {
    const response=await route.fetch({maxRedirects:0,maxRetries:0,timeout:180_000});
    try {
      if(response.status()>=300 && response.status()<400) return await route.abort('blockedbyclient');
      await route.fulfill({response});
    } finally {await response.dispose();}
  } catch {
    // Never emit Playwright call logs or repeat a request with uncertain effects.
    await route.abort('failed').catch(()=>{});
  }
}

// The stock extension uses native Nostr sign-in. Only allow a matching
// previously registered wallet, with no new account or invitation fields.
export async function existingImport(body:any,lookup:(identity:unknown)=>Promise<any>) {
  if (!body?.seed_fingerprint || !Array.isArray(body.keys) || body.keys.length!==5 ||
      (body.onboarding_intent!==undefined && body.onboarding_intent!=='import') ||
      body.invite_code || body.payment_invoice_id || body.username) return false;
  const state=await lookup({fingerprint:body.seed_fingerprint,keys:body.keys});
  return state?.exists===true && state.keys_valid===true && !state.error;
}

export async function installTipNetwork(context:BrowserContext) {
  await context.route(/^https?:/,async route=>{
    const req=route.request();
    if(req.method()==='POST' && req.url()===api+'/auth/nostr/register'){
      const allowed=await existingImport(req.postDataJSON(),async identity=>{
        const r=await fetch(api+'/auth/check-restore',{method:'POST',headers:{'content-type':'application/json'},
          redirect:'error',body:JSON.stringify(identity),signal:AbortSignal.timeout(25000)});
        return r.ok?r.json():null;
      }).catch(()=>false);
      if(allowed) return forward(route);
      return route.abort('blockedbyclient');
    }
    if(!routine(req.method(),req.url())) {
      const path=new URL(req.url()).pathname;
      if(/^\/api\/v1\/(auth|wallet)\/[a-z_/-]+$/.test(path)) console.warn('Blocked test operation '+path);
      return route.abort('blockedbyclient');
    }
    await forward(route);
  });
}
