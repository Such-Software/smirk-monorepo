//! Fixed ordinary follower binding. Labels enter only through the consumed private import.
use super::{
    admission::LocalTradeIntent,
    owner_keys::{digest, hex32, hkdf, Proposal},
};
use crate::basicswap::{
    negotiation::Direction,
    protocol_vault::{ImmutableSession, SignerRole},
    Error, Offer, Result,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use zeroize::Zeroizing;

fn number(value: &str) -> Result<u64> {
    if value.is_empty()
        || value.len() > 20
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(Error("follower integer encoding refused"));
    }
    value
        .parse()
        .map_err(|_| Error("follower integer overflow"))
}
fn destination(value: &str) -> Result<[u8; 20]> {
    if value.len() != 40
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(Error("follower destination encoding refused"));
    }
    hex::decode(value)
        .ok()
        .and_then(|v| v.try_into().ok())
        .filter(|v: &[u8; 20]| *v != [0; 20])
        .ok_or(Error("follower destination refused"))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Claim {
    schema: u8,
    mode: String,
    wallet_scope32: String,
    approval_id32: String,
    backend_identity32: String,
    session32: String,
    generation: String,
    deadline: String,
    offer_digest32: String,
    offer_wire_hex: String,
    destination20: String,
    proposal: Proposal,
}
#[derive(Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::basicswap) struct Descriptor {
    schema: u8,
    kdf_version: u8,
    codec: &'static str,
    network: &'static str,
    role: &'static str,
    direction: &'static str,
    wallet_scope32: String,
    #[serde(rename = "approvalID32")]
    approval_id32: String,
    approval_commitment32: String,
    backend_identity32: String,
    store_namespace32: String,
}
impl Descriptor {
    pub(in crate::basicswap) fn json(&self) -> Result<String> {
        serde_json::to_string(self).map_err(|_| Error("follower descriptor encoding refused"))
    }
    pub(in crate::basicswap) fn namespace(&self) -> [u8; 32] {
        hex32(&self.store_namespace32).expect("validated follower namespace")
    }
    pub(in crate::basicswap) fn approval_id(&self) -> [u8; 32] {
        hex32(&self.approval_id32).expect("validated follower approval ID")
    }
    pub(in crate::basicswap) fn approval(&self) -> [u8; 32] {
        hex32(&self.approval_commitment32).expect("validated follower approval")
    }
    pub(in crate::basicswap) fn wallet(&self) -> [u8; 32] {
        hex32(&self.wallet_scope32).expect("validated follower wallet")
    }
}
enum Construction { Prototype, InitialActive }

pub(in crate::basicswap) struct RequesterBinding {
    descriptor: Descriptor,
    session: [u8; 32],
    generation: u64,
    deadline: u64,
    terms: Offer,
    destination: [u8; 20],
    fee_from: u64,
    fee_to: u64,
    offer_digest: [u8; 32],
    offer: Vec<u8>,
    intent_commitment: [u8; 32],
    active_policy: Option<[u8;32]>,
    intent: RefCell<Option<LocalTradeIntent>>,
}
impl RequesterBinding {
    #[cfg(all(target_arch = "wasm32", feature = "browser-owned-follower"))]
    pub(super) fn from_import(
        claim: super::browser_follower::ImportedFollowerClaim,
    ) -> Result<Self> {
        Self::parse_public_claim(&claim.into_text(), &Construction::Prototype)
    }
    #[cfg(test)]
    pub(super) fn from_test_claim(claim: &str) -> Result<Self> {
        Self::parse(claim)
    }

    #[cfg(all(target_arch = "wasm32", feature = "browser-owned-follower"))]
    pub(super) fn from_initial_active_import(claim: super::browser_follower::ImportedFollowerClaim) -> Result<Self> {
        Self::parse_public_claim(&claim.into_text(), &Construction::InitialActive)
    }
    #[cfg(any(test, all(target_arch = "wasm32", feature = "browser-owned-follower")))]
    fn parse_public_claim(json: &str, construction: &Construction) -> Result<Self> {
        let binding = Self::parse_original(json, construction)?;
        crate::basicswap::require_new_adaptor_protocol(binding.terms.protocol_version)?;
        Ok(binding)
    }
    #[cfg(test)]
    pub(super) fn from_public_test_claim(json: &str, active: bool) -> Result<Self> {
        Self::parse_public_claim(json, if active { &Construction::InitialActive } else { &Construction::Prototype })
    }
    #[cfg(test)]
    pub(super) fn from_initial_active_test_claim(claim:&str)->Result<Self> {
        Self::parse_original(claim,&Construction::InitialActive)
    }
    fn parse(json: &str) -> Result<Self> {Self::parse_original(json, &Construction::Prototype)}
    fn parse_original(json: &str, construction:&Construction) -> Result<Self> {
        if json.len() > 160 * 1024 {
            return Err(Error("follower claim bounds refused"));
        }
        let c: Claim =
            serde_json::from_str(json).map_err(|_| Error("follower claim schema refused"))?;
        if c.schema != 1
            || c.mode != "create-request"
            || c.offer_wire_hex.is_empty()
            || c.offer_wire_hex.len() > 2 * crate::basicswap::MAX_EVENT_BYTES
            || !c
                .offer_wire_hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(Error("follower claim operation refused"));
        }
        let wallet = hex32(&c.wallet_scope32)?;
        let id = hex32(&c.approval_id32)?;
        let backend = hex32(&c.backend_identity32)?;
        let session = hex32(&c.session32)?;
        let generation = number(&c.generation)?;
        let deadline = number(&c.deadline)?;
        let p = c.proposal;
        if [wallet, id, backend, session].contains(&[0; 32])
            || deadline == 0
            || deadline != number(&p.deadline)?
        {
            return Err(Error("follower claim identity refused"));
        }
        let terms = Offer {
            protocol_version: number(&p.protocol_version)?,
            coin_from: number(&p.coin_from)?,
            coin_to: number(&p.coin_to)?,
            amount_from: number(&p.amount_from)?,
            amount_to: number(&p.amount_to)?,
            min_bid_amount: number(&p.min_bid_amount)?,
            time_valid: number(&p.time_valid)?,
            lock_type: number(&p.lock_type)?,
            lock_value: number(&p.lock_value)?,
            swap_type: number(&p.swap_type)?,
            message_nets: p.message_nets,
        };
        let destination = destination(&c.destination20)?;
        let intent = LocalTradeIntent::new(
            wallet,
            id,
            terms.clone(),
            destination,
            deadline,
            SignerRole::Follower,
            Direction::from_offer_ids(terms.coin_from, terms.coin_to)?,
        )?;
        let fee_from = number(&p.fee_from)?;
        let fee_to = number(&p.fee_to)?;
        if fee_from == 0 || fee_to == 0 || fee_to > 2_000_000_000 {
            return Err(Error("follower fee policy refused"));
        }
        let offer =
            hex::decode(&c.offer_wire_hex).map_err(|_| Error("follower offer encoding refused"))?;
        let offer_digest = hex32(&c.offer_digest32)?;
        if digest(&offer) != offer_digest {
            return Err(Error("follower original offer differs"));
        }

        let intent = match construction {
            Construction::Prototype => intent,
            Construction::InitialActive => intent.initial_active(backend, session, generation, offer_digest, (fee_from,fee_to))?,
        };
        let active_policy=intent.active_policy_commitment();
        let mut h = Sha256::new();
        h.update(if active_policy.is_some(){b"Smirk/native-active-follower/owner-approval/v1\0".as_slice()}
            else{b"Smirk/native-follower/owner-approval/v1\0".as_slice()});
        let intent_commitment = intent.commitment();
        h.update(intent_commitment);
        h.update(offer_digest);
        h.update(fee_from.to_be_bytes());
        h.update(fee_to.to_be_bytes());
        let approval: [u8; 32] = h.finalize().into();
        let mut h = Sha256::new();
        h.update(if active_policy.is_some(){b"Smirk/native-active-follower-outbox-namespace/v1\0".as_slice()}
            else{b"Smirk/native-follower-outbox-namespace/v1\0".as_slice()});
        h.update(wallet);
        h.update(id);
        h.update(approval);
        h.update(backend);
        let namespace: [u8; 32] = h.finalize().into();
        let descriptor = Descriptor {
            schema: 1,
            kdf_version: 1,
            codec: if active_policy.is_some(){"owned-request-active-v1"}else{"owned-request-v1"},
            network: "mainnet",
            role: "follower",
            direction: Direction::from_offer_ids(terms.coin_from, terms.coin_to)?.name(),
            wallet_scope32: hex::encode(wallet),
            approval_id32: hex::encode(id),
            approval_commitment32: hex::encode(approval),
            backend_identity32: hex::encode(backend),
            store_namespace32: hex::encode(namespace),
        };
        Ok(Self {
            descriptor,
            session,
            generation,
            deadline,
            terms,
            destination,
            fee_from,
            fee_to,
            offer_digest,
            offer,
            intent_commitment,
            active_policy,
            intent: RefCell::new(Some(intent)),
        })
    }
    pub(in crate::basicswap) fn descriptor(&self) -> &Descriptor {
        &self.descriptor
    }
    pub(in crate::basicswap) fn namespace(&self) -> [u8; 32] {
        self.descriptor.namespace()
    }
    pub(in crate::basicswap) fn session(&self) -> [u8; 32] {
        self.session
    }
    pub(in crate::basicswap) fn generation(&self) -> u64 {
        self.generation
    }
    pub(in crate::basicswap) fn deadline(&self) -> u64 {
        self.deadline
    }
    pub(in crate::basicswap) fn terms(&self) -> &Offer {
        &self.terms
    }
    pub(in crate::basicswap) fn destination(&self) -> [u8; 20] {
        self.destination
    }
    pub(in crate::basicswap) fn fees(&self) -> (u64, u64) {
        (self.fee_from, self.fee_to)
    }
    pub(in crate::basicswap) fn offer(&self) -> &[u8] {
        &self.offer
    }
    pub(in crate::basicswap) fn offer_digest(&self) -> [u8; 32] {
        self.offer_digest
    }
    pub(in crate::basicswap) fn intent_commitment(&self) -> [u8; 32] {
        self.intent_commitment
    }
    pub(super) fn active_policy_commitment(&self)->Option<[u8;32]> {self.active_policy}
    pub(in crate::basicswap) fn take_intent(&self) -> Result<LocalTradeIntent> {
        self.intent
            .borrow_mut()
            .take()
            .ok_or(Error("follower intent already consumed"))
    }
    pub(in crate::basicswap) fn protector(&self, root: &[u8; 32]) -> Zeroizing<[u8; 32]> {
        let mut info = b"Smirk/native-follower-outbox-protector/v1\0".to_vec();
        info.extend_from_slice(&self.namespace());
        hkdf(root, &self.descriptor.wallet(), &info)
    }
    pub(in crate::basicswap) fn protocol_sibling(&self, root: &[u8; 32]) -> Zeroizing<[u8; 32]> {
        let mut info = b"Smirk/native-follower-protocol-sibling/v1\0".to_vec();
        info.extend_from_slice(&self.namespace());
        hkdf(root, &self.descriptor.wallet(), &info)
    }
    pub(in crate::basicswap) fn protocol_protector(
        &self,
        sibling: Zeroizing<[u8; 32]>,
        session: &ImmutableSession,
    ) -> Zeroizing<[u8; 32]> {
        let mut info = b"Smirk/native-follower-protocol-protector/v1\0".to_vec();
        info.extend_from_slice(&self.namespace());
        info.extend_from_slice(&session.digest());
        info.extend_from_slice(&super::state_v2::namespace(session).0);
        let protector = hkdf(sibling.as_ref(), &self.descriptor.wallet(), &info);
        drop(sibling);
        protector
    }
}


#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recovery_protector(root:&[u8;32],wallet:[u8;32],scope:[u8;32],session:[u8;32])->Zeroizing<[u8;32]>{
    let mut info=b"Smirk/native-follower-protocol-sibling/v1\0".to_vec();info.extend(scope);
    let sibling=hkdf(root,&wallet,&info);
    let mut info=b"Smirk/native-follower-protocol-protector/v1\0".to_vec();info.extend(scope);info.extend(session);
    let mut n=Sha256::new();n.update(b"Smirk/protocol-vault/async-namespace/v2\0");n.update(session);info.extend(<[u8;32]>::from(n.finalize()));
    let original=hkdf(sibling.as_ref(),&wallet,&info);
    recovery_from_protocol(&original,wallet,session)
}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recovery_from_protocol(original:&[u8;32],wallet:[u8;32],session:[u8;32])->Zeroizing<[u8;32]>{
    let mut info=b"Smirk/native-follower-recovery-protector/v1\0".to_vec();info.extend(session);hkdf(original,&wallet,&info)
}

impl RequesterBinding {
    pub(super) fn backend(&self)->Result<[u8;32]>{hex32(&self.descriptor.backend_identity32)}
}

#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recovery_outbox_key(root:&[u8;32],wallet:[u8;32],scope:[u8;32])->Zeroizing<[u8;32]>{
    let mut info=b"Smirk/native-follower-outbox-protector/v1\0".to_vec();info.extend(scope);hkdf(root,&wallet,&info)
}
