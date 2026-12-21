import {createHash} from 'node:crypto';

export const deposit = 49_500n;
export const maxFee = 500n;
export const primary = 'https://gateway.liquify.com/chain/thorchain_api/thorchain/';
export const secondary = 'https://api-thorchain.rorcual.xyz/thorchain/';

export function requireFact(condition, reason) {
  if (!condition) throw new Error(reason);
}
function units(s) {
  requireFact(typeof s === 'string' && /^[1-9]\d{0,19}$/.test(s), 'Missing or malformed positive atomic amount');
  return BigInt(s);
}
export function readFee(message, vault) {
  const fields = /^Send (\d+\.\d{1,8}) BTC to (\S+)\nMaximum network fee: (\d+\.\d{1,8}) BTC\nTotal debit: (\d+\.\d{1,8}) BTC$/.exec(message);
  requireFact(fields && fields[2]===vault, 'Fee confirmation missing or wrong vault');
  const sats = decimal => {
    const [whole,fraction] = decimal.split('.');
    return BigInt(whole + fraction.padEnd(8,'0'));
  };
  const fee=sats(fields[3]);
  requireFact(sats(fields[1])===deposit && fee>0n && fee<=maxFee && sats(fields[4])===deposit+fee, 'Amount, fee or total outside mandate');
  return fee;
}
export function checkQuote(url, quote, own) {
  const u=new URL(url), q=u.searchParams;
  const request={from_asset:'BTC.BTC',to_asset:'LTC.LTC',amount:String(deposit),tolerance_bps:'300',affiliate:'suchsoftware',affiliate_bps:'25',...(own?{destination:own}:{})};
  requireFact(u.origin+u.pathname===primary+'quote/swap' && q.size===Object.keys(request).length &&
    Object.entries(request).every(([k,v])=>q.get(k)===v), 'Quote changed or missing affiliate');
  const out=units(quote.expected_amount_out);
  requireFact(quote.fees?.asset==='LTC.LTC' && units(quote.fees.affiliate)>0n &&
    units(quote.fees.total)*100n<=out*4n, 'Quoted fees too high or missing');
  requireFact(Number.isSafeInteger(quote.expiry) && quote.expiry>Date.now()/1000+30, 'Quote too close to expiry');
  if (!own) return;
  const parts=quote.memo?.split(':');
  requireFact(parts?.length===6 && ['=','SWAP','s'].includes(parts[0]) && ['L','l','LTC.LTC'].includes(parts[1]) &&
    parts[2]===own && parts[4]==='suchsoftware' && parts[5]==='25' && Buffer.byteLength(quote.memo)<=80,'Unexpected memo');
  const price=/^([1-9]\d{0,19})(?:e(\d{1,2}))?(?:\/\d+\/\d+)?$/.exec(parts[3]);
  requireFact(price && BigInt(price[1])*10n**BigInt(price[2]??0)>=out*97n/100n,'Missing minimum output');
}
export function checkPrice(quote, btc, ltc) {
  // Both pools denominate their balances in 1e-8. Include the whole miner fee allowance.
  requireFact(btc.status==='Available' && ltc.status==='Available' &&
    units(quote.expected_amount_out)*units(btc.balance_asset)*units(ltc.balance_rune)*100n >=
    (deposit+maxFee)*units(btc.balance_rune)*units(ltc.balance_asset)*95n,'All-in quoted loss exceeds 5% or pools unavailable');
}
export async function verifyNetwork(base,quote) {
  async function get(path) {
    const r=await fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(25000)});
    requireFact(r.ok,'THORChain read unavailable');
    return r.json();
  }
  const [inbound,asgard,name,tip,btc,ltc]=await Promise.all(['inbound_addresses','vaults/asgard','thorname/suchsoftware','lastblock','pool/BTC.BTC','pool/LTC.LTC'].map(get));
  for(const chain of ['BTC','LTC']){
    const entry=inbound.find(x=>x.chain===chain);
    requireFact(entry?.halted===false && entry.global_trading_paused===false && entry.chain_trading_paused===false &&
      entry.address && asgard.some(v=>v.status==='ActiveVault' && v.addresses.some(a=>a.chain===chain && a.address===entry.address)),
      'Chain halted or vault unconfirmed');
    if(chain==='BTC')requireFact(entry.address===quote.inbound_address,'Quote does not match active vault');
  }
  const alias=name.aliases.find(a=>a.chain==='BTC')?.address;
  requireFact(name.name==='suchsoftware' && name.preferred_asset==='BTC.BTC' && Number(name.expire_block_height)>Number(tip[0].thorchain) &&
    createHash('sha256').update(name.owner+'|'+alias).digest('hex')==='59f90549bf27a46f4abb2c53509c59bc1093b163d32873790791762184f2c3b5','Affiliate changed or inactive');
  checkPrice(quote,btc,ltc);
  return {height:Number(tip[0].thorchain),credit:String(name.affiliate_collector_rune)};
}
