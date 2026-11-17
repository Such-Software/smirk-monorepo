//! Reverse locators are public data, not owner or initial-funding capabilities.
//! Each role has a fixed codec and key domain; forward descriptors stay unchanged.
use super::{owner_keys::{hex32,hkdf},reverse_admission::{ReverseMakerApproval,ReverseRequesterApproval},ImmutableSession};
use crate::basicswap::{Error,Result,negotiation::Direction,protocol_vault::SignerRole};
use serde::{Serialize,Deserialize};
use sha2::{Digest,Sha256};
use zeroize::Zeroizing;
#[derive(Clone,Serialize,Deserialize,PartialEq,Eq)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub(super) struct Descriptor {
    schema:u8,kdf_version:u8,codec:String,network:String,role:String,direction:String,
    wallet_scope32:String,#[serde(rename="approvalID32")] approval_id32:String,
    approval_commitment32:String,backend_identity32:String,store_namespace32:String,
}
impl Descriptor {
    pub(super) fn maker(approval:&ReverseMakerApproval,backend:[u8;32])->Result<Self> {
        approval.validate()?;
        Self::new(approval.wallet(),approval.approval_id(),approval.commitment(),backend,
            approval.namespace(backend)?,false,approval.direction()?)
    }
    pub(super) fn requester(approval:&ReverseRequesterApproval,backend:[u8;32])->Result<Self> {
        approval.validate()?;
        Self::new(approval.wallet(),approval.approval_id(),approval.commitment(),backend,
            approval.namespace(backend)?,true,approval.direction()?)
    }
    fn new(wallet:[u8;32],id:[u8;32],approval:[u8;32],backend:[u8;32],namespace:[u8;32],leader:bool,direction:Direction)->Result<Self> {
        let value=Self {schema:1,kdf_version:1,codec:if leader{"owned-reverse-request-v1"}else{"owned-reverse-offer-v1"}.into(),
            network:"mainnet".into(),role:if leader{"leader"}else{"follower"}.into(),direction:direction.name().into(),
            wallet_scope32:hex::encode(wallet),approval_id32:hex::encode(id),approval_commitment32:hex::encode(approval),
            backend_identity32:hex::encode(backend),store_namespace32:hex::encode(namespace)};
        value.validate(wallet,leader)?;Ok(value)
    }
    fn validate(&self,wallet:[u8;32],leader:bool)->Result<()> {
        let id=hex32(&self.approval_id32)?;let approval=hex32(&self.approval_commitment32)?;
        let backend=hex32(&self.backend_identity32)?;
        let direction=Direction::from_name(&self.direction).filter(|d|!d.utxo_first()).ok_or(Error("reverse descriptor pair refused"))?;
        if self.schema!=1 || self.kdf_version!=1 || self.network!="mainnet"
            || self.codec!=if leader{"owned-reverse-request-v1"}else{"owned-reverse-offer-v1"}
            || self.role!=if leader{"leader"}else{"follower"} || hex32(&self.wallet_scope32)?!=wallet
            || [wallet,id,approval,backend].contains(&[0;32]) {
            return Err(Error("reverse descriptor role or identity differs"));
        }
        let mut h=Sha256::new();h.update(if leader {b"Smirk/reverse-requester-leader/namespace/v1\0".as_slice()}
            else {b"Smirk/reverse-maker-follower/namespace/v1\0".as_slice()});
        h.update(wallet);h.update(approval);h.update(backend);
        if direction!=Direction::WowForLtc {h.update(b"Smirk/native-pair/v1\0");h.update([direction.tag()]);}
        if <[u8;32]>::from(h.finalize())!=hex32(&self.store_namespace32)? {return Err(Error("reverse descriptor namespace differs"));}
        Ok(())
    }
    pub(super) fn parse_requester(text:&str,wallet:[u8;32])->Result<Self> {Self::parse(text,wallet,true)}
    pub(super) fn parse_maker(text:&str,wallet:[u8;32])->Result<Self> {Self::parse(text,wallet,false)}
    fn parse(text:&str,wallet:[u8;32],leader:bool)->Result<Self> {
        if text.is_empty() || text.len()>2048 {return Err(Error("reverse descriptor bounds refused"));}
        let value:Self=serde_json::from_str(text).map_err(|_|Error("reverse descriptor schema refused"))?;
        value.validate(wallet,leader)?;
        if value.json()?!=text {return Err(Error("reverse descriptor canonical encoding differs"));}Ok(value)
    }
    pub(super) fn json(&self)->Result<String> {serde_json::to_string(self).map_err(|_|Error("reverse descriptor encoding refused"))}
    pub(super) fn direction(&self)->Result<Direction> {Direction::from_name(&self.direction).filter(|d| !d.utxo_first()).ok_or(Error("reverse descriptor pair refused"))}
    pub(super) fn wallet(&self)->[u8;32] {hex32(&self.wallet_scope32).expect("validated reverse wallet")}
    pub(super) fn approval_id(&self)->[u8;32] {hex32(&self.approval_id32).expect("validated reverse approval ID")}
    pub(super) fn namespace(&self)->[u8;32] {hex32(&self.store_namespace32).expect("validated reverse namespace")}
    pub(super) fn approval(&self)->[u8;32] {hex32(&self.approval_commitment32).expect("validated reverse approval")}
    pub(super) fn backend_identity(&self)->[u8;32] {hex32(&self.backend_identity32).expect("validated reverse backend")}
    pub(super) fn protector(&self,root:&[u8;32])->Zeroizing<[u8;32]> {
        hkdf(root,&self.namespace(),if self.role=="leader" {b"Smirk/reverse-requester-leader/outbox-protector/v1\0"}
            else {b"Smirk/reverse-maker-follower/outbox-protector/v1\0"})
    }
    pub(super) fn protocol_protector(&self,root:&[u8;32],session:&ImmutableSession)->Result<Zeroizing<[u8;32]>> {
        let leader=self.role=="leader";let wallet=hex32(&self.wallet_scope32)?;
        self.validate(wallet,leader)?;
        if Some(session.direction)!=Direction::from_name(&self.direction) || session.role!=if leader{SignerRole::Leader}else{SignerRole::Follower} {
            return Err(Error("reverse protocol protector role differs"));
        }
        let mut info=if leader {b"Smirk/reverse-requester-leader/protocol-protector/v1\0".to_vec()}
            else {b"Smirk/reverse-maker-follower/protocol-protector/v1\0".to_vec()};
        info.extend_from_slice(&self.namespace());info.extend_from_slice(&session.digest());
        Ok(hkdf(root,&wallet,&info))
    }
}

/// Consumed only by the original reverse import. It is not deserializable and
/// cannot be recovered from a descriptor or a previously completed trade.
pub(super) struct InitialPolicy {
    descriptor:Descriptor,session:[u8;32],generation:u64,cutoff:u64,fees:(u64,u64),commitment:[u8;32],
}
impl InitialPolicy {
    pub(super) fn maker(approval:&ReverseMakerApproval,backend:[u8;32],session:[u8;32],generation:u64)->Result<Self> {
        Self::new(Descriptor::maker(approval,backend)?,session,generation,approval.deadline(),
            (approval.economics().ltc_fee_rate,approval.economics().wow_fee_rate))
    }
    pub(super) fn requester(approval:&ReverseRequesterApproval,backend:[u8;32],session:[u8;32],generation:u64)->Result<Self> {
        Self::new(Descriptor::requester(approval,backend)?,session,generation,approval.deadline(),
            (approval.economics().ltc_fee_rate,approval.economics().wow_fee_rate))
    }
    fn new(descriptor:Descriptor,session:[u8;32],generation:u64,cutoff:u64,fees:(u64,u64))->Result<Self> {
        if session==[0;32] || generation==0 || cutoff==0 {return Err(Error("reverse initial policy identity refused"));}
        let mut h=Sha256::new();h.update(b"Smirk/reverse-original-initial-policy/v1\0");
        h.update(descriptor.json()?.as_bytes());h.update(session);h.update(generation.to_be_bytes());h.update(cutoff.to_be_bytes());
        h.update(fees.0.to_be_bytes());h.update(fees.1.to_be_bytes());
        Ok(Self {descriptor,session,generation,cutoff,fees,commitment:h.finalize().into()})
    }
    pub(super) fn check(&self,scope:[u8;32],approval:[u8;32],leader:bool)->Result<()> {
        if self.descriptor.namespace()!=scope || self.descriptor.approval()!=approval
            || (self.descriptor.role=="leader")!=leader {return Err(Error("reverse initial policy owner differs"));}Ok(())
    }
    pub(super) fn commitment(&self)->[u8;32] {self.commitment}
    pub(super) fn session(&self)->[u8;32] {self.session}
    pub(super) fn generation(&self)->u64 {self.generation}
    pub(super) fn cutoff(&self)->u64 {self.cutoff}
    pub(super) fn fees(&self)->(u64,u64) {self.fees}
}

#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn follower_recovery_from_protocol(original:&[u8;32],wallet:[u8;32],session:[u8;32])->Zeroizing<[u8;32]> {
    let mut info=b"Smirk/reverse-maker-follower/recovery-protector/v1\0".to_vec();
    info.extend_from_slice(&session);hkdf(original,&wallet,&info)
}

/// Fixed reverse historical locator route. Authentication of the capsule and original records follows.
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn follower_recovery_protector(root:&[u8;32],wallet:[u8;32],scope:[u8;32],session:[u8;32])->Zeroizing<[u8;32]> {
    let mut info=b"Smirk/reverse-maker-follower/protocol-protector/v1\0".to_vec();info.extend(scope);info.extend(session);
    let protocol=hkdf(root,&wallet,&info);follower_recovery_from_protocol(&protocol,wallet,session)
}
