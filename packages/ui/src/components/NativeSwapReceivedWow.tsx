import {Button} from './Button';
import {formatAmountWithTicker} from '../format';

export type NativeSwapReceivedWowResult =
 | Readonly<{state:'checking'}>
 | Readonly<{state:'waiting';reason:'confirmations';observedConfirmations:number;minimumConfirmations:number}>
 | Readonly<{state:'unknown';reason:'evidence-unavailable'|'verification-refused'}>
 | Readonly<{state:'verified';receipt:Readonly<{
   transaction32:string;receivedAtoms:string;feeAtoms:string;confirmations:number;
   asset?:'wow'|'xmr';
   chainTrust:'selected-backend-daemon';chainworkVerified:false;financialAuthority:false;
 }>} >;
export interface NativeSwapReceivedWowProps {
 readonly result:NativeSwapReceivedWowResult;
 readonly backendLabel:string;
 readonly busy:boolean;
 readonly onCheck:()=>void;
 readonly onClose:()=>void;
 readonly privacyAsset?:'wow'|'xmr';
}
/** Finite public projection only. Unknown fields and private wallet material never enter the DOM. */
export function nativeReceivedWowPublicReceipt(value:unknown):string|null {
 if(!value||typeof value!=='object')return null;
 const descriptors=Object.getOwnPropertyDescriptors(value),get=(key:string)=>descriptors[key]&&Object.hasOwn(descriptors[key]!,'value')?descriptors[key]!.value:undefined;
 const hashes=['session32','transaction32','wireDigest32','recipientAddressSha256','tipHash32','settlementCaseId32','descriptorDigest32','openedCheckpointDigest32','checkpointDigest32','graphDigest32','sourceV5Digest32','backendIdentity32','operation32','planDigest32','authorityHistory32','fundingTxid32','fundingWireDigest32','capsuleDigest32'];
 if(get('schema')!==1||get('kind')!=='historical-native-wow-recipient-credit'||!((get('asset')==='wow'&&get('fundingAsset')==='ltc'&&get('pairId')==='ltc-wow')||(get('asset')==='xmr'&&get('fundingAsset')==='btc'&&get('pairId')==='btc-xmr'))||get('canFund')!==false||get('financialAuthority')!==false
  ||get('chainworkVerified')!==false||get('chainTrust')!=='selected-backend-daemon'
  ||!hashes.every(key=>typeof get(key)==='string'&&/^(?!0{64}$)[0-9a-f]{64}$/.test(get(key))))return null;
 if(!['receivedAtoms','principalAtoms'].every(key=>typeof get(key)==='string'&&/^[1-9][0-9]{0,19}$/.test(get(key)))
  ||typeof get('feeAtoms')!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(get('feeAtoms')))return null;
 if(typeof get('fundingPrincipalAtoms')!=='string'||!/^[1-9][0-9]{0,19}$/.test(get('fundingPrincipalAtoms'))
  ||typeof get('fundingFeeAtoms')!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(get('fundingFeeAtoms')))return null;
 if(['receivedAtoms','principalAtoms','feeAtoms','fundingPrincipalAtoms','fundingFeeAtoms'].some(key=>BigInt(get(key))>0xffff_ffff_ffff_ffffn))return null;
 if(!['confirmations','inclusionHeight','tipHeight'].every(key=>Number.isSafeInteger(get(key))&&get(key)>0)||get('confirmations')<10
  ||get('tipHeight')-get('inclusionHeight')+1!==get('confirmations')
  ||BigInt(get('receivedAtoms'))+BigInt(get('feeAtoms'))!==BigInt(get('principalAtoms'))
  ||!['recipientOwnershipVerified','amountCommitmentsVerified','canonicalTransactionHashVerified','nativeSignedWireMatched'].every(key=>get(key)===true))return null;
 const keys=['schema','kind','asset','pairId',...hashes,'receivedAtoms','feeAtoms','principalAtoms','fundingAsset','fundingPrincipalAtoms','fundingFeeAtoms','confirmations','inclusionHeight','tipHeight',
  'recipientOwnershipVerified','amountCommitmentsVerified','canonicalTransactionHashVerified','nativeSignedWireMatched','chainTrust','chainworkVerified','canFund','financialAuthority'];
 return JSON.stringify(Object.fromEntries(keys.map(key=>[key,get(key)])),null,2);
}
/** Presentation only. The wallet owner supplies a locally verified recipient receipt. */
export function NativeSwapReceivedWow({result,backendLabel,busy,onCheck,onClose,privacyAsset='wow'}:NativeSwapReceivedWowProps){
 const receipt=result.state==='verified'?nativeReceivedWowPublicReceipt(result.receipt):null;
 const asset=result.state==='verified'?(result.receipt.asset==='xmr'?'xmr':'wow'):privacyAsset,symbol=asset.toUpperCase();
 return <section class="native-swap-card native-swap-panel" data-testid="native-received-wow">
  <h2>Received {symbol}</h2>
  <p>This checks a saved payment without signing or sending transactions.</p>
  {result.state==='checking'&&<p role="status">Checking the authenticated saved transaction…</p>}
  {result.state==='waiting'&&<p role="status">The payment matches your wallet. {result.observedConfirmations} of {result.minimumConfirmations} required confirmations observed.</p>}
  {result.state==='unknown'&&<p role="alert">{result.reason==='evidence-unavailable'?'Chain evidence is unavailable. Receipt of this payment is unknown.':'A submitted payment could not be verified. A saved recovery record alone does not prove receipt.'}</p>}
  {result.state==='verified'&&<dl data-testid="native-received-wow-verified">
   <dt>Verified received amount</dt><dd>{formatAmountWithTicker(BigInt(result.receipt.receivedAtoms),asset)}</dd>
   <dt>Transaction fee</dt><dd>{formatAmountWithTicker(BigInt(result.receipt.feeAtoms),asset)}</dd>
   <dt>Confirmations observed</dt><dd>{result.receipt.confirmations}</dd>
   <dt>Transaction</dt><dd>{result.receipt.transaction32}</dd>
  </dl>}
  {receipt&&<details><summary>Verified public payment receipt</summary><textarea data-testid="native-received-wow-public-json" aria-label="Verified public payment receipt" readOnly value={receipt} rows={12}/></details>}
  <p>The selected backend, {backendLabel}, reports confirmations. Your wallet verifies that the matching payment belongs to you. The chain is not independently verified.</p>
  <Button testid="native-received-wow-check" disabled={busy} onClick={()=>{if(!busy)onCheck();}}>Check again</Button>
  <Button testid="native-received-wow-close" variant="secondary" disabled={busy} onClick={()=>{if(!busy)onClose();}}>Close payment check</Button>
 </section>;
}
