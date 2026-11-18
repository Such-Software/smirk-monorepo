//! Fixed owner domains. Public descriptors locate observations, never authors.
use super::own_offer_admission::MakerApproval;
use crate::basicswap::{negotiation::Direction, protocol_vault::SignerRole, Error, Offer, Result};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub(super) fn digest(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}
pub(super) fn hkdf(ikm: &[u8], salt: &[u8], info: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut extract = Hmac::<Sha256>::new_from_slice(salt).expect("HMAC accepts any key size");
    extract.update(ikm);
    let prk = Zeroizing::new(<[u8; 32]>::from(extract.finalize().into_bytes()));
    let mut expand = Hmac::<Sha256>::new_from_slice(prk.as_ref()).expect("fixed HMAC key");
    expand.update(info);
    expand.update(&[1]);
    Zeroizing::new(expand.finalize().into_bytes().into())
}
pub(super) fn hex32(value: &str) -> Result<[u8; 32]> {
    if value.len() != 64
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(Error("owner identity encoding refused"));
    }
    hex::decode(value)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or(Error("owner identity encoding refused"))
}
pub(super) fn number(value: &str) -> Result<u64> {
    if value.is_empty()
        || value.len() > 20
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(Error("owner integer encoding refused"));
    }
    value.parse().map_err(|_| Error("owner integer overflow"))
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Proposal {
    pub(super) protocol_version: String,
    pub(super) coin_from: String,
    pub(super) coin_to: String,
    pub(super) amount_from: String,
    pub(super) amount_to: String,
    pub(super) min_bid_amount: String,
    pub(super) time_valid: String,
    pub(super) lock_type: String,
    pub(super) lock_value: String,
    pub(super) swap_type: String,
    pub(super) message_nets: String,
    pub(super) fee_from: String,
    pub(super) fee_to: String,
    pub(super) deadline: String,
}
impl Proposal {
    pub(super) fn approval(&self, scope: [u8; 32], id: [u8; 32]) -> Result<MakerApproval> {
        MakerApproval::new(
            scope,
            id,
            &Offer {
                protocol_version: number(&self.protocol_version)?,
                coin_from: number(&self.coin_from)?,
                coin_to: number(&self.coin_to)?,
                amount_from: number(&self.amount_from)?,
                amount_to: number(&self.amount_to)?,
                min_bid_amount: number(&self.min_bid_amount)?,
                time_valid: number(&self.time_valid)?,
                lock_type: number(&self.lock_type)?,
                lock_value: number(&self.lock_value)?,
                swap_type: number(&self.swap_type)?,
                message_nets: self.message_nets.clone(),
            },
            number(&self.fee_from)?,
            number(&self.fee_to)?,
            number(&self.deadline)?,
            SignerRole::Leader,
            Direction::from_offer_ids(number(&self.coin_from)?, number(&self.coin_to)?)?,
        )
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Descriptor {
    schema: u8,
    kdf_version: u8,
    codec: String,
    network: String,
    role: String,
    direction: String,
    wallet_scope32: String,
    #[serde(rename = "approvalID32")]
    approval_id32: String,
    approval_commitment32: String,
    backend_identity32: String,
    store_namespace32: String,
}
fn namespace(wallet: [u8; 32], id: [u8; 32], approval: [u8; 32], backend: [u8; 32], direction: Direction) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/native-outbox-namespace/v1\0");
    h.update(wallet);
    h.update([1, 1, 1, 2]);
    if direction != Direction::LtcForWow { h.update(b"Smirk/native-pair/v1\0"); h.update([direction.tag()]); }
    h.update(id);
    h.update(approval);
    h.update(backend);
    h.finalize().into()
}
impl Descriptor {
    fn new(wallet: [u8; 32], id: [u8; 32], approval: [u8; 32], backend: [u8; 32], direction: Direction) -> Self {
        Self {
            schema: 1,
            kdf_version: 1,
            codec: "owned-offer-v2".into(),
            network: "mainnet".into(),
            role: "leader".into(),
            direction: direction.name().into(),
            wallet_scope32: hex::encode(wallet),
            approval_id32: hex::encode(id),
            approval_commitment32: hex::encode(approval),
            backend_identity32: hex::encode(backend),
            store_namespace32: hex::encode(namespace(wallet, id, approval, backend, direction)),
        }
    }
    pub(super) fn parse(json: &str, wallet: [u8; 32]) -> Result<Self> {
        if json.len() > 1024 {
            return Err(Error("owner descriptor bounds refused"));
        }
        let v: Self =
            serde_json::from_str(json).map_err(|_| Error("owner descriptor schema refused"))?;
        let direction = Direction::from_name(&v.direction).filter(|d| d.utxo_first()).ok_or(Error("owner descriptor pair refused"))?;
        if v.schema != 1
            || v.kdf_version != 1
            || v.codec != "owned-offer-v2"
            || v.network != "mainnet"
            || v.role != "leader"
            || hex32(&v.wallet_scope32)? != wallet
        {
            return Err(Error("owner descriptor scope refused"));
        }
        let id = hex32(&v.approval_id32)?;
        let a = hex32(&v.approval_commitment32)?;
        let b = hex32(&v.backend_identity32)?;
        if wallet == [0; 32]
            || id == [0; 32]
            || a == [0; 32]
            || b == [0; 32]
            || namespace(wallet, id, a, b, direction) != hex32(&v.store_namespace32)?
        {
            return Err(Error("owner descriptor binding refused"));
        }
        Ok(v)
    }
    pub(super) fn json(&self) -> Result<String> {
        serde_json::to_string(self).map_err(|_| Error("owner descriptor encoding refused"))
    }
    #[cfg(feature="basicswap-funded-leader")]
    pub(super) fn backend_identity(&self)->[u8;32] {hex32(&self.backend_identity32).expect("validated backend identity")}
    pub(super) fn namespace(&self) -> [u8; 32] {
        hex32(&self.store_namespace32).expect("validated descriptor")
    }
    pub(super) fn approval(&self) -> [u8; 32] {
        hex32(&self.approval_commitment32).expect("validated descriptor")
    }
}
#[cfg(feature = "basicswap-owned-leader-preparation")]
impl Descriptor {
    pub(super) fn protocol_sibling(&self, root: &[u8; 32]) -> Zeroizing<[u8; 32]> {
        let mut info = b"Smirk/native-leader-protocol-sibling/v1\0".to_vec();
        info.extend_from_slice(&self.namespace());
        hkdf(root, &hex32(&self.wallet_scope32).expect("validated scope"), &info)
    }
    pub(super) fn protocol_protector(&self, sibling: Zeroizing<[u8; 32]>, session: &super::ImmutableSession) -> Zeroizing<[u8; 32]> {
        let mut info = b"Smirk/native-leader-protocol-protector/v1\0".to_vec();
        info.extend_from_slice(&self.namespace());
        info.extend_from_slice(&session.digest());
        info.extend_from_slice(&super::state_leader::namespace(session).0);
        let protector = hkdf(sibling.as_ref(), &hex32(&self.wallet_scope32).expect("validated scope"), &info);
        drop(sibling);
        protector
    }
}
/// This is input from the fixed private controller registry, not an authoring capability.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ClaimedInput {
    mode: String,
    wallet_scope32: String,
    approval_id32: String,
    backend_identity32: String,
    session32: String,
    generation: String,
    deadline: String,
    proposal: Option<Proposal>,
    descriptor: Option<String>,
}
/// Consumed only when the fixed controller initializes a new original owner.
/// No deserializer, clone, or caller-selected lifetime constructor.
pub(in crate::basicswap) struct InitialTradePolicy {
    scope: [u8; 32],
    approval: [u8; 32],
    session: [u8; 32],
    generation: u64,
    deadline: u64,
}
impl InitialTradePolicy {
    pub(in crate::basicswap) fn matches(&self, scope: [u8; 32], approval: [u8; 32], generation: u64, deadline: u64) -> bool {
        self.scope == scope && self.approval == approval && self.generation == generation && self.deadline == deadline
    }
    pub(in crate::basicswap) fn session(&self) -> [u8; 32] { self.session }
    pub(in crate::basicswap) fn deadline(&self) -> u64 { self.deadline }
}
/// Private fields and construction. No Deserialize or raw namespace constructor.
pub(super) struct OwnedStoreBinding {
    descriptor: Descriptor,
    session: [u8; 32],
    generation: u64,
    deadline: u64,
    approval: Option<MakerApproval>,
    initial_trade: std::cell::RefCell<Option<InitialTradePolicy>>,
    trade: bool,
}
impl OwnedStoreBinding {
    #[cfg(all(target_arch = "wasm32", feature = "browser-protocol-owner"))]
    pub(super) fn from_import(claim: super::browser_owner::ImportedOwnerClaim) -> Result<Self> {
        Self::parse_public_claim(&claim.into_text())
    }
    #[cfg(any(test, all(target_arch = "wasm32", feature = "browser-protocol-owner")))]
    pub(super) fn parse_public_claim(json: &str) -> Result<Self> {
        let binding = Self::parse_claim(json)?;
        if let Some(approval) = &binding.approval {
            crate::basicswap::require_new_adaptor_protocol(approval.terms().protocol_version)?;
        }
        Ok(binding)
    }
    #[cfg(test)]
    pub(super) fn from_test_claim(json: &str) -> Result<Self> {
        Self::parse_claim(json)
    }
    // Raw label parsing is not a product constructor. Only the consumed fixed
    // import type above can reach it in a browser build.
    fn parse_claim(json: &str) -> Result<Self> {
        if json.len() > 4096 {
            return Err(Error("owner claim bounds refused"));
        }
        let c: ClaimedInput =
            serde_json::from_str(json).map_err(|_| Error("owner claim schema refused"))?;
        let w = hex32(&c.wallet_scope32)?;
        let session = hex32(&c.session32)?;
        let generation = number(&c.generation)?;
        let deadline = number(&c.deadline)?;
        if w == [0; 32] || session == [0; 32] || generation == 0 || deadline == 0 {
            return Err(Error("owner claim identity refused"));
        }
        let (descriptor, approval) = match c.mode.as_str() {
            "create" | "create-trade" if c.descriptor.is_none() => {
                let p = c.proposal.ok_or(Error("owner proposal missing"))?;
                let a = p.approval(w, hex32(&c.approval_id32)?)?;
                if deadline > a.deadline || (c.mode == "create-trade" && deadline != a.deadline) {
                    return Err(Error("owner deadline differs"));
                }
                let d =
                    Descriptor::new(w, a.approval, a.commitment(), hex32(&c.backend_identity32)?, a.direction()?);
                (Descriptor::parse(&d.json()?, w)?, Some(a))
            }
            "observe" if c.proposal.is_none() => {
                let d =
                    Descriptor::parse(&c.descriptor.ok_or(Error("owner descriptor missing"))?, w)?;
                if d.approval_id32 != c.approval_id32
                    || d.backend_identity32 != c.backend_identity32
                {
                    return Err(Error("owner observation identity differs"));
                }
                (d, None)
            }
            _ => return Err(Error("owner operation refused")),
        };
        let initial_trade = if c.mode == "create-trade" {
            Some(InitialTradePolicy { scope: descriptor.namespace(), approval: descriptor.approval(), session, generation, deadline })
        } else { None };
        Ok(Self {
            descriptor, session, generation, deadline, approval,
            trade: initial_trade.is_some(), initial_trade: std::cell::RefCell::new(initial_trade),
        })
    }
    pub(super) fn is_initial_trade(&self) -> bool { self.trade }
    pub(super) fn take_initial_trade_policy(&self) -> Option<InitialTradePolicy> {
        self.initial_trade.borrow_mut().take()
    }
    pub(super) fn namespace(&self) -> [u8; 32] {
        self.descriptor.namespace()
    }
    pub(super) fn session(&self) -> [u8; 32] {
        self.session
    }
    pub(super) fn generation(&self) -> u64 {
        self.generation
    }
    pub(super) fn deadline(&self) -> u64 {
        self.deadline
    }
    pub(super) fn descriptor(&self) -> &Descriptor {
        &self.descriptor
    }
    pub(super) fn approval(&self) -> Option<&MakerApproval> {
        self.approval.as_ref()
    }
    #[cfg(feature = "basicswap-owned-leader-preparation")]
    pub(super) fn protocol_sibling(&self, root: &[u8; 32]) -> Zeroizing<[u8; 32]> {
        self.descriptor.protocol_sibling(root)
    }
    #[cfg(feature = "basicswap-owned-leader-preparation")]
    pub(super) fn protocol_protector(&self, sibling: Zeroizing<[u8; 32]>, session: &super::ImmutableSession) -> Zeroizing<[u8; 32]> {
        self.descriptor.protocol_protector(sibling, session)
    }
    pub(super) fn protector(&self, root: &[u8; 32]) -> Zeroizing<[u8; 32]> {
        let mut info = b"Smirk/native-outbox-protector/v1\0".to_vec();
        info.extend_from_slice(&self.namespace());
        hkdf(
            root,
            &hex32(&self.descriptor.wallet_scope32).expect("validated scope"),
            &info,
        )
    }
}
