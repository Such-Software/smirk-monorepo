import type { EigenCheckpointReader } from './eigenswap-checkpoint';
import type { EigenQuote } from './eigenswap-quote-panel';

export interface EigenFinalReview { action:'approve';txid:string;principal:string;xmr:string;deposit:string;fee:string;redeemFee:string;refundFee:string;punishFee:string;earlyRefundFee:string }
interface Fund {action:'fund';id:string;makerKey:string;takerKey:string;principal:string;ratePerKvb:string}
interface Recovery {archive:string;context:string}
type Reply=(value:unknown)=>Promise<void>;
type SetupInvoke=(order:Record<string,unknown>,handle:(request:Fund|EigenFinalReview|{action:'sign';txid:string},reply:Reply)=>Promise<void>)=>Promise<Recovery>;
let invokeSetup:SetupInvoke|undefined;
type WalletNetwork = 'Mainnet' | 'Regtest';
let walletNetwork:WalletNetwork='Mainnet';
export function installEigenSetup(invoke:SetupInvoke,network:WalletNetwork='Mainnet'){invokeSetup=invoke;walletNetwork=network;}
export function eigenSetupNetwork(){return invokeSetup ? walletNetwork : undefined;}
export function canSetup(){return Boolean(invokeSetup);}
function deferred<T>() {
  let resolve!:(value:T)=>void,reject!:(error:unknown)=>void;
  const promise=new Promise<T>((ok,no)=>{resolve=ok;reject=no;});
  // A native cancellation can precede the renderer's next await.
  void promise.catch(()=>{});
  return {promise,resolve,reject};
}
function decode(value:string,limit:number) {
  if(typeof value!=='string' || value.length>limit) throw Error('Invalid encrypted recovery reply.');
  return Uint8Array.from(atob(value),c=>c.charCodeAt(0));
}
export async function submitEigenSetup(reader:EigenCheckpointReader,address:string,peer:string,quote:EigenQuote,
  principal:number,fee:number,signal:AbortSignal,review:(terms:EigenFinalReview)=>Promise<boolean>,
  onIntent?:(order:{id:string;txid:string})=>void){
  const invoke=invokeSetup;
  const network=walletNetwork;
  if(!invoke || peer!==quote.makerPeer || !Number.isSafeInteger(principal) || !Number.isSafeInteger(fee) || fee<1 ||
     BigInt(principal)<BigInt(quote.minSat) || BigInt(principal)>BigInt(quote.maxSat)) throw Error('Check the trade amount and Bitcoin fee.');
  const id=crypto.randomUUID().replaceAll('-','');
  const lifetime=new AbortController();
  const scope=AbortSignal.any([signal,lifetime.signal]);
  const terms=await reader.walletSetupTerms(id,scope,network);
  const minimum=BigInt(principal)*1_000_000_000_000n/BigInt(quote.priceSatPerXmr);
  if(minimum<=0n || minimum>BigInt(Number.MAX_SAFE_INTEGER)) {terms.checkpointKey.fill(0);throw Error('The quoted amount is outside this wallet’s range.');}
  const sealed=deferred<Recovery>(),finished=deferred<void>(),interrupted=deferred<never>();
  type Funding=Parameters<Parameters<EigenCheckpointReader['withReservedBitcoinFunding']>[3]>[0];
  let active:Funding|undefined;
  let work:Promise<unknown>|undefined;
  let approve:Promise<void>|undefined;
  let signedTxid:string|undefined;
  let approvalSent=false;
  const confirmed=deferred<Reply>();
  const key=Array.from(terms.checkpointKey);terms.checkpointKey.fill(0);
  const cancel=()=>{
    const error=Error('The order was closed.');
    interrupted.reject(error);sealed.reject(error);finished.reject(error);
  };
  scope.addEventListener('abort',cancel,{once:true});
  try {
    terms.assertCurrent();
    const native=invoke({address,peer,id,checkpointKey:key,fingerprint:terms.fingerprint,refund:terms.refund,payout:terms.payout,
      amount:principal,feeCap:fee,ratePerKvb:terms.ratePerKvb,minXmr:Number(minimum),restoreHeight:terms.restoreHeight,
      quotePrice:quote.priceSatPerXmr,quoteMin:quote.minSat,quoteMax:quote.maxSat,quoteDeposit:quote.depositRatio},async(request,reply)=>{
      terms.assertCurrent();
      if(request.action==='fund' && !work && request.id===id && request.principal===String(principal)) {
        work=reader.withReservedBitcoinFunding({swapId:id,makerKey:request.makerKey,takerKey:request.takerKey,principal,fee,maximumFee:fee,
          tipHeight:terms.tipHeight,returnPath:terms.returnPath},terms.payout,scope,async(funding)=>{
            active=funding;
            terms.assertCurrent();
            await Promise.race([reply({unsignedTx:funding.unsignedTx,prevouts:funding.prevouts,proofs:funding.ownershipProofs()}),interrupted.promise]);
            await finished.promise;
          },network==='Mainnet'?0:2);
        try {await work;} catch(error){interrupted.reject(error);throw error;}
      } else if(request.action==='approve' && active && !approve && request.txid===active.txid &&
          request.principal===String(principal) && request.fee===String(fee) && BigInt(request.xmr)>=minimum){
        const funding=active;
        const reviewed=Object.freeze({...request});
        approve=(async()=>{
          if(!await Promise.race([review(reviewed),interrupted.promise])) throw Error('Order canceled.');
          terms.assertCurrent();
          await Promise.race([terms.authorizeLock(principal,fee),interrupted.promise]);
          terms.assertCurrent();
          if (scope.aborted || funding.txid!==reviewed.txid || network!==walletNetwork || invoke!==invokeSetup)
            throw Error('The wallet or Bitcoin lock changed. Review again.');
          approvalSent=true;
          await Promise.race([reply(true), interrupted.promise]);
          const signReply=await Promise.race([confirmed.promise, interrupted.promise]);
          terms.assertCurrent();
          if(scope.aborted || network!==walletNetwork || invoke!==invokeSetup)
            throw Error('Wallet changed before signing.');
          const result=await funding.commit(reviewed.txid,async(wire)=>{
            // The exact signed transaction is durable now. The native archive
            // may still be missing, so preserve the independently useful IDs.
            onIntent?.({id,txid:reviewed.txid});
            await Promise.race([signReply(wire),interrupted.promise]);
            const recovery=await sealed.promise;
            return {archive:decode(recovery.archive,6_000_000),context:decode(recovery.context,512)};
          });
          if(!result.ok) throw Error('The Bitcoin relay outcome is uncertain. Check this lock in Saved EigenSwaps.');
          signedTxid=result.txid;
        })();
        try {await approve;finished.resolve();}catch(error){interrupted.reject(error);finished.reject(error);throw error;}
      } else if(request.action==='sign' && approvalSent && active && request.txid===active.txid){
        approvalSent=false;
        confirmed.resolve(reply);
        await finished.promise;
      } else {throw Error('The native setup does not match the wallet review.');}
    });
    const blobs=await Promise.race([native,interrupted.promise]);
    sealed.resolve(blobs);
    if(!approve) throw Error('The maker did not confirm the reviewed setup.');
    await approve;await work;
    if(!signedTxid) throw Error('The wallet did not verify the Bitcoin relay.');
    return {id,txid:signedTxid};
  } finally {
    // A normal decline can still release through its live lease. External
    // cancellation instead leaves retirement to the next exclusive owner.
    key.fill(0);cancel();scope.removeEventListener('abort',cancel);
    await Promise.allSettled([work,approve]);
    lifetime.abort();
  }
}
