//! Fixed-import reverse owners. Raw JSON parsing is private and test-only entry
//! points do not exist in product builds. Historical locators cannot author.
use super::{owner_keys::{Proposal,hex32,number,digest},reverse_admission::{ReverseMakerApproval,ReverseRequesterApproval},reverse_owner_keys::{Descriptor,InitialPolicy}};
use crate::basicswap::{Error,Result,Offer};
use serde::Deserialize;
use std::cell::RefCell;

#[derive(Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct Claim {
    schema:u8,mode:String,wallet_scope32:String,#[serde(rename="approvalID32")] approval_id32:String,
    backend_identity32:String,session32:String,generation:String,deadline:String,proposal:Proposal,
    destination20:Option<String>,offer_wire_hex:Option<String>,offer_digest32:Option<String>,
}
/// Public identity facts remain separate from the consumed original policy.
/// This type has no deserializer or arbitrary role constructor.
pub(super) struct ContextBinding {
    descriptor:Descriptor,session:[u8;32],generation:u64,deadline:u64,
}
impl ContextBinding {
    pub(super) fn descriptor(&self)->&Descriptor {&self.descriptor}
    pub(super) fn namespace(&self)->[u8;32] {self.descriptor.namespace()}
    pub(super) fn session(&self)->[u8;32] {self.session}
    pub(super) fn generation(&self)->u64 {self.generation}
    pub(super) fn deadline(&self)->u64 {self.deadline}
}
pub(super) struct MakerBinding {context:ContextBinding,approval:ReverseMakerApproval,initial_commitment:[u8;32],initial:RefCell<Option<InitialPolicy>>}
pub(super) struct RequesterBinding {
    context:ContextBinding,approval:ReverseRequesterApproval,initial:RefCell<Option<InitialPolicy>>,
    offer:Vec<u8>,offer_digest:[u8;32],
}
fn claim(text:&str,mode:&str)->Result<Claim> {
    if text.is_empty() || text.len()>160*1024 {return Err(Error("reverse original claim bounds refused"));}
    let c:Claim=serde_json::from_str(text).map_err(|_|Error("reverse original claim schema refused"))?;
    if c.schema!=1 || c.mode!=mode || hex32(&c.wallet_scope32)?==[0;32] || hex32(&c.approval_id32)?==[0;32]
        || hex32(&c.backend_identity32)?==[0;32] || hex32(&c.session32)?==[0;32] || number(&c.generation)?==0
        || number(&c.deadline)?==0 || c.deadline!=c.proposal.deadline {
        return Err(Error("reverse original claim identity differs"));
    }
    Ok(c)
}
fn terms(p:&Proposal)->Result<(Offer,(u64,u64))> {
    Ok((Offer {protocol_version:number(&p.protocol_version)?,coin_from:number(&p.coin_from)?,coin_to:number(&p.coin_to)?,
        amount_from:number(&p.amount_from)?,amount_to:number(&p.amount_to)?,min_bid_amount:number(&p.min_bid_amount)?,
        time_valid:number(&p.time_valid)?,lock_type:number(&p.lock_type)?,lock_value:number(&p.lock_value)?,
        swap_type:number(&p.swap_type)?,message_nets:p.message_nets.clone()},(number(&p.fee_from)?,number(&p.fee_to)?)))
}
impl MakerBinding {
    #[cfg(all(target_arch="wasm32",feature="browser-owned-reverse"))]
    pub(super) fn from_import(claim:super::browser_follower::reverse::ImportedMakerClaim)->Result<Self> {Self::parse_public_claim(&claim.into_text())}
    #[cfg(any(test,all(target_arch="wasm32",feature="browser-owned-reverse")))]
    fn parse_public_claim(text:&str)->Result<Self> {
        let binding=Self::parse(text)?;
        crate::basicswap::require_new_adaptor_protocol(binding.approval.terms().protocol_version)?;
        Ok(binding)
    }
    fn parse(text:&str)->Result<Self> {
        let c=claim(text,"create-reverse-maker")?;
        if c.offer_wire_hex.is_some() || c.offer_digest32.is_some() {return Err(Error("reverse maker cannot adopt a peer offer"));}
        let dest=c.destination20.as_ref().ok_or(Error("reverse maker destination missing"))?;
        if dest.len()!=40 || !dest.bytes().all(|b|b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {return Err(Error("reverse maker destination encoding"));}
        let destination=hex::decode(dest).ok().and_then(|v|v.try_into().ok()).ok_or(Error("reverse maker destination encoding"))?;
        let (terms,fees)=terms(&c.proposal)?;
        let approval=ReverseMakerApproval::new(hex32(&c.wallet_scope32)?,hex32(&c.approval_id32)?,&terms,fees,destination,number(&c.deadline)?)?;
        let backend=hex32(&c.backend_identity32)?;let session=hex32(&c.session32)?;let generation=number(&c.generation)?;
        let descriptor=Descriptor::maker(&approval,backend)?;
        let initial=InitialPolicy::maker(&approval,backend,session,generation)?;
        Ok(Self {context:ContextBinding {descriptor,session,generation,deadline:approval.deadline()},approval,initial_commitment:initial.commitment(),initial:RefCell::new(Some(initial))})
    }
    pub(super) fn context(&self)->&ContextBinding {&self.context}
    pub(super) fn approval(&self)->&ReverseMakerApproval {&self.approval}
    pub(super) fn initial_commitment(&self)->[u8;32] {self.initial_commitment}
    pub(super) fn take_initial(&self)->Result<InitialPolicy> {self.initial.borrow_mut().take().ok_or(Error("reverse maker original policy consumed"))}
}
impl RequesterBinding {
    #[cfg(all(target_arch="wasm32",feature="browser-owned-reverse"))]
    pub(super) fn from_import(claim:super::browser_owner::reverse::ImportedRequesterClaim)->Result<Self> {Self::parse_public_claim(&claim.into_text())}
    #[cfg(any(test,all(target_arch="wasm32",feature="browser-owned-reverse")))]
    fn parse_public_claim(text:&str)->Result<Self> {
        let binding=Self::parse(text)?;
        crate::basicswap::require_new_adaptor_protocol(binding.approval.terms().protocol_version)?;
        Ok(binding)
    }
    fn parse(text:&str)->Result<Self> {
        let c=claim(text,"create-reverse-requester")?;
        if c.destination20.is_some() {return Err(Error("reverse requester cannot adopt follower destination"));}
        let encoded=c.offer_wire_hex.as_ref().ok_or(Error("reverse original offer missing"))?;
        if encoded.is_empty() || encoded.len()>crate::basicswap::MAX_EVENT_BYTES*2
            || !encoded.bytes().all(|b|b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {return Err(Error("reverse original offer bounds or encoding"));}
        let offer=hex::decode(encoded).map_err(|_|Error("reverse original offer encoding"))?;
        let offer_digest=hex32(c.offer_digest32.as_ref().ok_or(Error("reverse original offer digest missing"))?)?;
        if digest(&offer)!=offer_digest {return Err(Error("reverse original offer bytes differ"));}
        let (terms,fees)=terms(&c.proposal)?;
        let approval=ReverseRequesterApproval::new(hex32(&c.wallet_scope32)?,hex32(&c.approval_id32)?,&terms,fees,number(&c.deadline)?)?;
        let backend=hex32(&c.backend_identity32)?;let session=hex32(&c.session32)?;let generation=number(&c.generation)?;
        let descriptor=Descriptor::requester(&approval,backend)?;
        let initial=InitialPolicy::requester(&approval,backend,session,generation)?;
        Ok(Self {context:ContextBinding {descriptor,session,generation,deadline:approval.deadline()},approval,
            initial:RefCell::new(Some(initial)),offer,offer_digest})
    }
    pub(super) fn context(&self)->&ContextBinding {&self.context}
    pub(super) fn approval(&self)->&ReverseRequesterApproval {&self.approval}
    pub(super) fn offer_digest(&self)->[u8;32] {self.offer_digest}
    pub(super) fn inspect_original_offer(&self,now:u64)->Result<crate::basicswap::messages::CheckedOffer> {
        if now>=self.context.deadline {return Err(Error("reverse requester original admission expired"));}
        let received=crate::basicswap::receive(&self.offer,&super::owned_follower::public_discovery()?,now)?;
        let offer=crate::basicswap::messages::CheckedOffer::from_received(&received,now)?;
        let e=self.approval.economics();
        if offer.advertisement.terms!=self.approval.terms() || received.message().integer(15)?!=e.wow_fee_rate
            || received.message().integer(16)?!=e.ltc_fee_rate {return Err(Error("reverse original offer economics differ"));}
        Ok(offer)
    }
    pub(super) fn take_initial(&self)->Result<InitialPolicy> {self.initial.borrow_mut().take().ok_or(Error("reverse requester original policy consumed"))}
}


#[cfg(test)]
mod tests {
    use super::*;
    fn maker_claim()->serde_json::Value {serde_json::json!({
        "schema":1,"mode":"create-reverse-maker","walletScope32":hex::encode([1;32]),"approvalID32":hex::encode([2;32]),
        "backendIdentity32":hex::encode([20;32]),"session32":hex::encode([78;32]),"generation":"1","deadline":"5000",
        "proposal":{"protocol_version":"7","coin_from":"9","coin_to":"3","amount_from":"50000000000","amount_to":"101000",
            "min_bid_amount":"50000000000","time_valid":"3600","lock_type":"2","lock_value":"7680","swap_type":"5",
            "message_nets":"nostr","fee_from":"260000000","fee_to":"1000","deadline":"5000"},
        "destination20":hex::encode([5;20]),"offerWireHex":null,"offerDigest32":null
    })}
    #[test]
    fn reverse_v8_descriptor_vectors_bind_version() {
        let mut value=maker_claim();
        assert!(MakerBinding::parse_public_claim(&value.to_string()).is_err());
        value["proposal"]["protocol_version"]="8".into();
        let maker=MakerBinding::parse_public_claim(&value.to_string()).unwrap();
        assert_eq!(hex::encode(maker.context().descriptor().approval()),"5f8031daff3a1cd276ca1c1c4e21d81f5c8ee9366471b2b9c79efc7fa07c96da");
        assert_eq!(hex::encode(maker.context().namespace()),"c82fc34b226f08b28cc78d87c888b328b0e24a7739bedfc2e47da5a49b640151");
        let wire=crate::basicswap::outbox::owned_offer::tests::reverse_tests::actual_reverse_offer_for_import();
        value["mode"]="create-reverse-requester".into();value["walletScope32"]=hex::encode([7;32]).into();
        value["approvalID32"]=hex::encode([8;32]).into();value["session32"]=hex::encode([79;32]).into();value["destination20"]=serde_json::Value::Null;
        value["offerWireHex"]=hex::encode(&wire).into();value["offerDigest32"]=hex::encode(digest(&wire)).into();
        let requester=RequesterBinding::parse_public_claim(&value.to_string()).unwrap();
        assert_eq!(hex::encode(requester.context().descriptor().approval()),"58505086f671266fd6a889b6e8346089da030bc9fe9270dbbfba1999026e35aa");
        assert_eq!(hex::encode(requester.context().namespace()),"222ac5faee2043e437884f934500ddc545ae61ff234a033ace5ab8164da5d2a0");
        // A real v7 offer cannot satisfy a v8 retained approval.
        assert!(requester.inspect_original_offer(100).is_err());
        value["proposal"]["protocol_version"]="7".into();
        assert!(RequesterBinding::parse_public_claim(&value.to_string()).is_err());
    }
    #[test]
    fn reverse_fixed_import_keeps_distinct_roles_and_original_policy_one_use() {
        let value=maker_claim();let maker=MakerBinding::parse(&value.to_string()).unwrap();
        // Public cross-language descriptor vectors bind the same typed Rust approvals.
        assert_eq!(hex::encode(maker.context().descriptor().approval()),"f19f5fec03b6624d2efe606a93e288fe6e0b9cb9b5d501bc836ce36b9ce7ee5d");
        assert_eq!(hex::encode(maker.context().namespace()),"c74ead2840443001509347c08d9c41fbccb150435c729fda863aeb27cca12888");
        let policy=maker.take_initial().unwrap();assert!(maker.take_initial().is_err());
        assert_eq!(policy.cutoff(),5000);assert_eq!(maker.approval().economics().ltc_amount,101000);
        assert_eq!(maker.approval().terms().amount_from,50_000_000_000);
        assert!(RequesterBinding::parse(&value.to_string()).is_err());
        for field in ["walletScope32","approvalID32","backendIdentity32","session32"] {
            let mut changed=value.clone();changed[field]=hex::encode([0;32]).into();
            assert!(MakerBinding::parse(&changed.to_string()).is_err());
        }
        let mut changed=value.clone();changed["mode"]="observe".into();assert!(MakerBinding::parse(&changed.to_string()).is_err());
        let mut changed=value.clone();changed["proposal"]["coin_from"]="3".into();changed["proposal"]["coin_to"]="9".into();
        assert!(MakerBinding::parse(&changed.to_string()).is_err());
        let mut changed=value.clone();changed["deadline"]="5001".into();assert!(MakerBinding::parse(&changed.to_string()).is_err());
        let mut changed=value;changed["role"]="follower".into();assert!(MakerBinding::parse(&changed.to_string()).is_err());
    }
    #[test]
    fn reverse_requester_authenticates_actual_offer_order_and_both_chain_fees_before_handoff() {
        let wire=crate::basicswap::outbox::owned_offer::tests::reverse_tests::actual_reverse_offer_for_import();
        let public=super::super::owned_follower::inspect_reverse_offer(&wire,||Ok(100)).unwrap();
        let projected:serde_json::Value=serde_json::from_str(&public).unwrap();
        assert_eq!(projected["proposal"]["coin_from"],"9");assert_eq!(projected["proposal"]["coin_to"],"3");
        assert_eq!(projected["digest32"],hex::encode(digest(&wire)));
        assert!(super::super::owned_follower::inspect_offer(&wire,||Ok(100)).is_err());
        let mut corrupt=wire.clone();corrupt[10]^=1;assert!(super::super::owned_follower::inspect_reverse_offer(&corrupt,||Ok(100)).is_err());
        assert!(super::super::owned_follower::inspect_reverse_offer(&wire,||Ok(5000)).is_err());
        let mut value=maker_claim();value["mode"]="create-reverse-requester".into();value["walletScope32"]=hex::encode([7;32]).into();
        value["approvalID32"]=hex::encode([8;32]).into();value["session32"]=hex::encode([79;32]).into();value["destination20"]=serde_json::Value::Null;
        value["offerWireHex"]=hex::encode(&wire).into();value["offerDigest32"]=hex::encode(digest(&wire)).into();
        let requester=RequesterBinding::parse(&value.to_string()).unwrap();
        assert_eq!(hex::encode(requester.context().descriptor().approval()),"1ae844d3b32356ebfee2eb359570f1509325e90c94585e9a9ecd304cd581937c");
        assert_eq!(hex::encode(requester.context().namespace()),"3c5852c612f188702d8ab59ca1b790fd2eaa807ab488e0eeacce51bbbfc8df13");
        let checked=requester.inspect_original_offer(100).unwrap();assert_eq!(checked.advertisement.terms,requester.approval().terms());
        assert_eq!(requester.context().deadline(),5000);requester.take_initial().unwrap();assert!(requester.take_initial().is_err());
        assert!(MakerBinding::parse(&value.to_string()).is_err());
        for fee in ["fee_from","fee_to"] {
            let mut changed=value.clone();changed["proposal"][fee]="2000".into();
            let wrong=RequesterBinding::parse(&changed.to_string()).unwrap();assert!(wrong.inspect_original_offer(100).is_err());
        }
        let mut changed=value.clone();changed["offerDigest32"]=hex::encode([99;32]).into();assert!(RequesterBinding::parse(&changed.to_string()).is_err());
        let mut changed=value;changed["destination20"]=hex::encode([5;20]).into();assert!(RequesterBinding::parse(&changed.to_string()).is_err());
        assert!(requester.inspect_original_offer(5000).is_err());
    }
}
