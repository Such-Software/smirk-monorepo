//! Private original actor bindings. A reverse binding is derived only from the
//! genuine admitted maker-responder, never from a descriptor or a role argument.
use super::{requester_owner_keys::RequesterBinding,ImmutableSession};
use crate::basicswap::Result;
#[cfg(feature="basicswap-owned-reverse")]
use crate::basicswap::Error;
use std::rc::Rc;
use zeroize::Zeroizing;
#[cfg(feature="basicswap-owned-reverse")]
type ReverseKeys=(Zeroizing<[u8;32]>,Zeroizing<[u8;32]>);

pub(super) enum Binding {
    Forward(Rc<RequesterBinding>),
    #[cfg(feature="basicswap-owned-reverse")]
    Reverse(Box<ReverseBinding>),
}
#[cfg(feature="basicswap-owned-reverse")]
pub(super) struct ReverseBinding {
    descriptor:super::reverse_owner_keys::Descriptor,generation:u64,deadline:u64,
    offer_digest:[u8;32],offer_event:[u8;32],session:ImmutableSession,economics:super::reverse_admission::ReverseEconomics,
}
impl Binding {
    pub(super) fn project_origin(&self,value:&mut serde_json::Value) {
        #[cfg(feature="basicswap-owned-reverse")]
        if let Self::Reverse(v)=self {
            value["origin"]="reverse-maker-follower-v1".into();
            value["offerEventId32"]=hex::encode(v.offer_event).into();
            value["peerAuthor32"]=hex::encode(v.session.leader_route).into();
            value["direction"]=v.session.direction.name().into();value["protocolRole"]="follower".into();
            value["economicAmounts"]=serde_json::json!({"ltcAtoms":v.economics.ltc_amount.to_string(),"wowAtoms":v.economics.wow_amount.to_string()});
            value["offerAmounts"]=serde_json::json!({"coinFrom":v.session.direction.pair().privacy.coin_id().to_string(),"coinTo":v.session.direction.pair().utxo.coin_id().to_string(),"amountFrom":v.economics.wow_amount.to_string(),"amountTo":v.economics.ltc_amount.to_string()});
        }
        let _=(self,value);
    }
    // The reverse feature adds a genuinely fallible origin branch to this shared contract.
    #[cfg_attr(not(feature="basicswap-owned-reverse"),allow(clippy::unnecessary_wraps))]
    pub(super) fn forward(&self)->Result<&Rc<RequesterBinding>> {
        match self {Self::Forward(v)=>Ok(v),#[cfg(feature="basicswap-owned-reverse")]
            Self::Reverse(_)=>Err(Error("reverse responder cannot create requester connection"))}
    }
    #[cfg(feature="basicswap-owned-reverse")]
    pub(super) fn reverse(a:&super::admission::AdmittedPreBid,backend:[u8;32],offer_digest:[u8;32])->Result<Self> {
        let original=a.original_reverse()?;
        let approval=original.retained_approval();
        let policy=original.initial().ok_or(Error("reverse original initial policy required"))?;
        let descriptor=super::reverse_owner_keys::Descriptor::maker(&approval,backend)?;
        policy.check(descriptor.namespace(),descriptor.approval(),false)?;
        if descriptor.namespace()!=a.route.scope || offer_digest==[0;32] || a.session!=original.session {
            return Err(Error("reverse original owner binding differs"));
        }
        Ok(Self::Reverse(Box::new(ReverseBinding {descriptor,generation:policy.generation(),deadline:policy.cutoff(),
            offer_digest,offer_event:original.offer_event(),session:a.session.clone(),economics:approval.economics()})))
    }
    pub(super) fn namespace(&self)->[u8;32] {match self {Self::Forward(v)=>v.namespace(),#[cfg(feature="basicswap-owned-reverse")] Self::Reverse(v)=>v.descriptor.namespace()}}
    pub(super) fn approval(&self)->[u8;32] {match self {Self::Forward(v)=>v.descriptor().approval(),#[cfg(feature="basicswap-owned-reverse")] Self::Reverse(v)=>v.descriptor.approval()}}
    pub(super) fn approval_id(&self)->[u8;32] {match self {Self::Forward(v)=>v.descriptor().approval_id(),#[cfg(feature="basicswap-owned-reverse")] Self::Reverse(v)=>v.descriptor.approval_id()}}
    pub(super) fn wallet(&self)->[u8;32] {match self {Self::Forward(v)=>v.descriptor().wallet(),#[cfg(feature="basicswap-owned-reverse")] Self::Reverse(v)=>v.descriptor.wallet()}}
    pub(super) fn generation(&self)->u64 {match self {Self::Forward(v)=>v.generation(),#[cfg(feature="basicswap-owned-reverse")] Self::Reverse(v)=>v.generation}}
    pub(super) fn deadline(&self)->u64 {match self {Self::Forward(v)=>v.deadline(),#[cfg(feature="basicswap-owned-reverse")] Self::Reverse(v)=>v.deadline}}
    pub(super) fn offer_digest(&self)->[u8;32] {match self {Self::Forward(v)=>v.offer_digest(),#[cfg(feature="basicswap-owned-reverse")] Self::Reverse(v)=>v.offer_digest}}
    pub(super) fn descriptor_json(&self)->Result<String> {match self {Self::Forward(v)=>v.descriptor().json(),#[cfg(feature="basicswap-owned-reverse")] Self::Reverse(v)=>v.descriptor.json()}}
    pub(super) fn backend(&self)->Result<[u8;32]> {match self {Self::Forward(v)=>v.backend(),#[cfg(feature="basicswap-owned-reverse")] Self::Reverse(v)=>Ok(v.descriptor.backend_identity())}}
    // The reverse feature adds a genuinely fallible origin branch to this shared contract.
    #[cfg_attr(not(feature="basicswap-owned-reverse"),allow(clippy::unnecessary_wraps))]
    pub(super) fn protocol_protector(&self,sibling:Zeroizing<[u8;32]>,session:&ImmutableSession)->Result<Zeroizing<[u8;32]>> {
        match self {Self::Forward(v)=>Ok(v.protocol_protector(sibling,session)),#[cfg(feature="basicswap-owned-reverse")]
            Self::Reverse(v)=>{if &v.session!=session {return Err(Error("reverse protocol handoff session differs"));}Ok(sibling)}}
    }
    #[cfg(feature="basicswap-owned-reverse")]
    pub(super) fn reverse_keys(&self,root:&[u8;32])->Result<ReverseKeys> {
        let Self::Reverse(v)=self else{return Err(Error("reverse original binding required"));};
        Ok((v.descriptor.protector(root),v.descriptor.protocol_protector(root,&v.session)?))
    }
}
