//! Volatile v7 negotiation codec and authenticated, unverified Nostr proof assembly.
//!
//! Private view shares must never enter a public transcript, effect journal, log
//! or fixture. Only encrypted envelopes and public commitments are candidates
//! for later persistence; private recovery custody needs a separate review.
use super::{
    envelope::{self, EnvelopeMetadata},
    Error, Result, MAX_PAYLOAD_BYTES,
};
use k256::SecretKey;
use std::collections::BTreeMap;
use zeroize::Zeroizing;

pub const PROOF_BYTES: usize = 48_893;
pub const PREFIX_BYTES: usize = 9_000;
pub const CHUNK_LENGTHS: [usize; 4] = [11_000, 11_000, 11_000, 6_893];
pub const MAX_DEST_BYTES: usize = 64;
pub const MAX_NETWORK_BYTES: usize = 256;
pub const MAX_TRANSACTION_BYTES: usize = 32_768;
pub const MAX_SCRIPT_BYTES: usize = 10_000;
pub const MAX_SIGNATURE_BYTES: usize = 80;

/// Canonical byte shape only. This does not validate a scalar or its ownership.
/// Deliberately implements neither Debug nor serialization traits.
/// ```compile_fail
/// use swap_core::basicswap::negotiation::ViewShare;
/// fn exposes<T: std::fmt::Debug>() {}
/// exposes::<ViewShare>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::negotiation::ViewShare;
/// fn exposes<T: serde::Serialize>() {}
/// exposes::<ViewShare>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::negotiation::ViewShare;
/// fn exposes<T: for<'de> serde::Deserialize<'de>>() {}
/// exposes::<ViewShare>();
/// ```
pub struct ViewShare(Zeroizing<[u8; 32]>);
impl ViewShare {
    pub fn from_bytes(bytes: Zeroizing<[u8; 32]>) -> Self {
        Self(bytes)
    }
    /// Explicit borrowed access to private material. Never log or journal it.
    pub fn expose_view_share(&self) -> &[u8; 32] {
        &self.0
    }
}

pub struct Bid {
    pub protocol_version: u64,
    pub offer_id: [u8; 28],
    pub time_valid: u64,
    pub amount: u64,
    pub amount_to: u64,
    pub pkaf: [u8; 33],
    pub kbvf: ViewShare,
    pub kbsf_dleag: Zeroizing<Vec<u8>>,
    pub dest_af: Zeroizing<Vec<u8>>,
    pub message_nets: String,
}
pub struct Split {
    pub bid_id: [u8; 28],
    pub subtype: u64,
    pub sequence: u64,
    pub dleag: Zeroizing<Vec<u8>>,
    pub parent_id: [u8; 28],
}
pub struct Accept {
    pub bid_id: [u8; 28],
    pub pkal: [u8; 33],
    pub kbvl: ViewShare,
    pub kbsl_dleag: Zeroizing<Vec<u8>>,
    pub lock_tx: Zeroizing<Vec<u8>>,
    pub lock_script: Zeroizing<Vec<u8>>,
    pub refund_tx: Zeroizing<Vec<u8>>,
    pub refund_script: Zeroizing<Vec<u8>>,
    pub refund_spend_tx: Zeroizing<Vec<u8>>,
    pub leader_refund_signature: Zeroizing<Vec<u8>>,
}
pub struct ReverseIntent {
    pub protocol_version: u64,
    pub offer_id: [u8; 28],
    pub time_valid: u64,
    pub amount_from: u64,
    pub amount_to: u64,
    pub message_nets: String,
}
pub struct ReverseIntentAccept {
    pub bid_id: [u8; 28],
    pub pkaf: [u8; 33],
    pub kbvf: ViewShare,
    pub kbsf_dleag: Zeroizing<Vec<u8>>,
    pub dest_af: Zeroizing<Vec<u8>>,
}

/// Typed wire data only, never proof of protocol admission or a safe transaction.
/// Encoded plaintext may contain private shares and must remain volatile.
/// ```compile_fail
/// use swap_core::basicswap::negotiation::NegotiationPayload;
/// fn exposes<T: std::fmt::Debug>() {}
/// exposes::<NegotiationPayload>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::negotiation::NegotiationPayload;
/// fn exposes<T: serde::Serialize>() {}
/// exposes::<NegotiationPayload>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::negotiation::NegotiationPayload;
/// fn exposes<T: for<'de> serde::Deserialize<'de>>() {}
/// exposes::<NegotiationPayload>();
/// ```
pub enum NegotiationPayload {
    Bid(Bid),
    Split(Split),
    Accept(Accept),
    ReverseIntent(ReverseIntent),
    ReverseIntentAccept(ReverseIntentAccept),
}

// Borrowed raw fields avoid intermediate copies of private view shares.
enum Field<'a> {
    Integer(u64),
    Bytes(&'a [u8]),
}
struct Fields<'a>(BTreeMap<u64, Field<'a>>);
fn wire_type(kind: u8, field: u64) -> Result<u8> {
    match (kind, field) {
        (5 | 12, 1 | 3..=5) | (6, 2 | 3) => Ok(0),
        (5, 2 | 6..=10) | (6, 1 | 4 | 5) | (7, 1..=10) | (12, 2 | 6) | (13, 1..=5) => Ok(2),
        _ => Err(Error("unsupported negotiation kind or field")),
    }
}
fn varint(input: &[u8], offset: &mut usize) -> Result<u64> {
    let mut value = 0;
    for index in 0..10 {
        let byte = *input
            .get(*offset)
            .ok_or(Error("truncated negotiation varint"))?;
        *offset += 1;
        if index == 9 && byte > 1 {
            return Err(Error("negotiation varint overflow"));
        }
        value |= u64::from(byte & 127) << (7 * index);
        if byte & 128 == 0 {
            if index > 0 && byte == 0 {
                return Err(Error("nonminimal negotiation varint"));
            }
            return Ok(value);
        }
    }
    Err(Error("negotiation varint overflow"))
}
impl<'a> Fields<'a> {
    fn parse(input: &'a [u8]) -> Result<(u8, Self)> {
        if input.len() > MAX_PAYLOAD_BYTES {
            return Err(Error("negotiation payload exceeds limit"));
        }
        let kind = *input.first().ok_or(Error("missing negotiation kind"))?;
        if !matches!(kind, 5 | 6 | 7 | 12 | 13) {
            return Err(Error("unsupported negotiation kind"));
        }
        let mut fields = BTreeMap::new();
        let mut offset = 1;
        while offset < input.len() {
            let tag = varint(input, &mut offset)?;
            let field = tag >> 3;
            let expected = wire_type(kind, field)?;
            if tag & 7 != u64::from(expected) {
                return Err(Error("wrong negotiation field wire type"));
            }
            let value = if expected == 0 {
                Field::Integer(varint(input, &mut offset)?)
            } else {
                let len = usize::try_from(varint(input, &mut offset)?)
                    .map_err(|_| Error("negotiation field length overflow"))?;
                let end = offset
                    .checked_add(len)
                    .ok_or(Error("negotiation field length overflow"))?;
                let bytes = input
                    .get(offset..end)
                    .ok_or(Error("truncated negotiation field"))?;
                offset = end;
                Field::Bytes(bytes)
            };
            if fields.insert(field, value).is_some() {
                return Err(Error("duplicate negotiation field"));
            }
        }
        Ok((kind, Self(fields)))
    }
    fn integer(&self, field: u64) -> u64 {
        match self.0.get(&field) {
            Some(Field::Integer(n)) => *n,
            _ => 0,
        }
    }
    fn bytes(&self, field: u64) -> &[u8] {
        match self.0.get(&field) {
            Some(Field::Bytes(bytes)) => bytes,
            _ => &[],
        }
    }
    fn array<const N: usize>(&self, field: u64) -> Result<[u8; N]> {
        self.bytes(field)
            .try_into()
            .map_err(|_| Error("negotiation fixed field has wrong length"))
    }
    fn share(&self, field: u64) -> Result<ViewShare> {
        let bytes = self.bytes(field);
        if bytes.len() != 32 {
            return Err(Error("negotiation view share has wrong length"));
        }
        let mut share = Zeroizing::new([0; 32]);
        share.copy_from_slice(bytes);
        Ok(ViewShare(share))
    }
    fn owned(&self, field: u64) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(self.bytes(field).to_vec())
    }
    fn string(&self, field: u64) -> Result<String> {
        Ok(std::str::from_utf8(self.bytes(field))
            .map_err(|_| Error("negotiation network is not UTF-8"))?
            .to_owned())
    }
}
fn bounded(bytes: &[u8], max: usize) -> Result<()> {
    if bytes.is_empty() || bytes.len() > max {
        return Err(Error("negotiation byte field is empty or exceeds limit"));
    }
    Ok(())
}
fn prefix(bytes: &[u8]) -> Result<()> {
    if bytes.len() != PREFIX_BYTES {
        return Err(Error("negotiation proof prefix has wrong length"));
    }
    Ok(())
}
fn initial(version: u64, ttl: u64, amount: u64, amount_to: u64, nets: &str) -> Result<()> {
    if !matches!(version, 7 | 8)
        || !(600..=86_400).contains(&ttl)
        || amount == 0
        || amount_to == 0
        || nets.len() > MAX_NETWORK_BYTES
    {
        return Err(Error(
            "unsupported negotiation version, terms or network length",
        ));
    }
    Ok(())
}
fn chunk_index(sequence: u64) -> Result<usize> {
    usize::try_from(sequence)
        .ok()
        .and_then(|n| n.checked_sub(1))
        .filter(|n| *n < CHUNK_LENGTHS.len())
        .ok_or(Error("negotiation split sequence is outside profile"))
}
fn put_varint(mut n: u64, out: &mut Vec<u8>) {
    while n >= 128 {
        out.push(u8::try_from(n & 127).expect("seven bits") | 128);
        n >>= 7;
    }
    out.push(u8::try_from(n).expect("seven bits"));
}
struct Encoder(Zeroizing<Vec<u8>>);
impl Encoder {
    fn append(&mut self, header: &[u8], bytes: &[u8]) -> Result<()> {
        if self
            .0
            .len()
            .checked_add(header.len())
            .and_then(|n| n.checked_add(bytes.len()))
            .is_none_or(|n| n > MAX_PAYLOAD_BYTES)
        {
            return Err(Error("negotiation payload exceeds limit"));
        }
        self.0.extend_from_slice(header);
        self.0.extend_from_slice(bytes);
        Ok(())
    }
    fn integer(&mut self, field: u64, n: u64) -> Result<()> {
        if n != 0 {
            let mut header = Vec::new();
            put_varint(field << 3, &mut header);
            put_varint(n, &mut header);
            self.append(&header, &[])?;
        }
        Ok(())
    }
    fn bytes(&mut self, field: u64, bytes: &[u8]) -> Result<()> {
        if !bytes.is_empty() {
            let mut header = Vec::new();
            put_varint((field << 3) | 2, &mut header);
            put_varint(
                u64::try_from(bytes.len()).expect("bounded field"),
                &mut header,
            );
            self.append(&header, bytes)?;
        }
        Ok(())
    }
}

impl NegotiationPayload {
    pub fn kind(&self) -> u8 {
        match self {
            Self::Bid(_) => 5,
            Self::Split(_) => 6,
            Self::Accept(_) => 7,
            Self::ReverseIntent(_) => 12,
            Self::ReverseIntentAccept(_) => 13,
        }
    }
    pub fn decode(input: &[u8]) -> Result<Self> {
        let (kind, f) = Fields::parse(input)?;
        let payload = match kind {
            5 => Self::Bid(Bid {
                protocol_version: f.integer(1),
                offer_id: f.array(2)?,
                time_valid: f.integer(3),
                amount: f.integer(4),
                amount_to: f.integer(5),
                pkaf: f.array(6)?,
                kbvf: f.share(7)?,
                kbsf_dleag: f.owned(8),
                dest_af: f.owned(9),
                message_nets: f.string(10)?,
            }),
            6 => Self::Split(Split {
                bid_id: f.array(1)?,
                subtype: f.integer(2),
                sequence: f.integer(3),
                dleag: f.owned(4),
                parent_id: f.array(5)?,
            }),
            7 => Self::Accept(Accept {
                bid_id: f.array(1)?,
                pkal: f.array(2)?,
                kbvl: f.share(3)?,
                kbsl_dleag: f.owned(4),
                lock_tx: f.owned(5),
                lock_script: f.owned(6),
                refund_tx: f.owned(7),
                refund_script: f.owned(8),
                refund_spend_tx: f.owned(9),
                leader_refund_signature: f.owned(10),
            }),
            12 => Self::ReverseIntent(ReverseIntent {
                protocol_version: f.integer(1),
                offer_id: f.array(2)?,
                time_valid: f.integer(3),
                amount_from: f.integer(4),
                amount_to: f.integer(5),
                message_nets: f.string(6)?,
            }),
            13 => Self::ReverseIntentAccept(ReverseIntentAccept {
                bid_id: f.array(1)?,
                pkaf: f.array(2)?,
                kbvf: f.share(3)?,
                kbsf_dleag: f.owned(4),
                dest_af: f.owned(5),
            }),
            _ => unreachable!("parser restricts kind"),
        };
        payload.validate()?;
        Ok(payload)
    }
    fn validate(&self) -> Result<()> {
        match self {
            Self::Bid(b) => {
                initial(
                    b.protocol_version,
                    b.time_valid,
                    b.amount,
                    b.amount_to,
                    &b.message_nets,
                )?;
                prefix(&b.kbsf_dleag)?;
                bounded(&b.dest_af, MAX_DEST_BYTES)?;
            }
            Self::Split(s) => {
                if !matches!(s.subtype, 1 | 2)
                    || s.dleag.len() != CHUNK_LENGTHS[chunk_index(s.sequence)?]
                {
                    return Err(Error("negotiation split subtype or chunk length differs"));
                }
            }
            Self::Accept(a) => {
                prefix(&a.kbsl_dleag)?;
                for bytes in [&a.lock_tx, &a.refund_tx, &a.refund_spend_tx] {
                    bounded(bytes, MAX_TRANSACTION_BYTES)?;
                }
                for bytes in [&a.lock_script, &a.refund_script] {
                    bounded(bytes, MAX_SCRIPT_BYTES)?;
                }
                bounded(&a.leader_refund_signature, MAX_SIGNATURE_BYTES)?;
            }
            Self::ReverseIntent(i) => initial(
                i.protocol_version,
                i.time_valid,
                i.amount_from,
                i.amount_to,
                &i.message_nets,
            )?,
            Self::ReverseIntentAccept(a) => {
                prefix(&a.kbsf_dleag)?;
                bounded(&a.dest_af, MAX_DEST_BYTES)?;
            }
        }
        Ok(())
    }
    /// Secret-bearing plaintext, never a public journal record or fixture output.
    pub fn encode(&self) -> Result<Zeroizing<Vec<u8>>> {
        self.validate()?;
        // Reserve the full bound once, so private bytes are never abandoned in
        // a reallocated plaintext buffer.
        let mut e = Encoder(Zeroizing::new(Vec::with_capacity(MAX_PAYLOAD_BYTES)));
        e.0.push(self.kind());
        match self {
            Self::Bid(b) => {
                e.integer(1, b.protocol_version)?;
                e.bytes(2, &b.offer_id)?;
                e.integer(3, b.time_valid)?;
                e.integer(4, b.amount)?;
                e.integer(5, b.amount_to)?;
                e.bytes(6, &b.pkaf)?;
                e.bytes(7, b.kbvf.expose_view_share())?;
                e.bytes(8, &b.kbsf_dleag)?;
                e.bytes(9, &b.dest_af)?;
                e.bytes(10, b.message_nets.as_bytes())?;
            }
            Self::Split(s) => {
                e.bytes(1, &s.bid_id)?;
                e.integer(2, s.subtype)?;
                e.integer(3, s.sequence)?;
                e.bytes(4, &s.dleag)?;
                e.bytes(5, &s.parent_id)?;
            }
            Self::Accept(a) => {
                e.bytes(1, &a.bid_id)?;
                e.bytes(2, &a.pkal)?;
                e.bytes(3, a.kbvl.expose_view_share())?;
                for (field, bytes) in [
                    (4, &a.kbsl_dleag),
                    (5, &a.lock_tx),
                    (6, &a.lock_script),
                    (7, &a.refund_tx),
                    (8, &a.refund_script),
                    (9, &a.refund_spend_tx),
                    (10, &a.leader_refund_signature),
                ] {
                    e.bytes(field, bytes)?;
                }
            }
            Self::ReverseIntent(i) => {
                e.integer(1, i.protocol_version)?;
                e.bytes(2, &i.offer_id)?;
                e.integer(3, i.time_valid)?;
                e.integer(4, i.amount_from)?;
                e.integer(5, i.amount_to)?;
                e.bytes(6, i.message_nets.as_bytes())?;
            }
            Self::ReverseIntentAccept(a) => {
                e.bytes(1, &a.bid_id)?;
                e.bytes(2, &a.pkaf)?;
                e.bytes(3, a.kbvf.expose_view_share())?;
                e.bytes(4, &a.kbsf_dleag)?;
                e.bytes(5, &a.dest_af)?;
            }
        }
        if e.0.len() > MAX_PAYLOAD_BYTES {
            return Err(Error("negotiation payload exceeds limit"));
        }
        Ok(e.0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    LtcForWow,
    WowForLtc,
    BtcForXmr,
    XmrForBtc,
    BtcForWow,
    WowForBtc,
    LtcForXmr,
    XmrForLtc,
}
impl Direction {
    pub const fn pair(self) -> super::chain_pair::ChainPair {
        use super::chain_pair::{ChainPair, PrivacyAsset, UtxoAsset};
        match self {
            Self::LtcForWow | Self::WowForLtc => ChainPair::LTC_WOW,
            Self::BtcForXmr | Self::XmrForBtc => ChainPair::new(UtxoAsset::Bitcoin, PrivacyAsset::Monero),
            Self::BtcForWow | Self::WowForBtc => ChainPair::new(UtxoAsset::Bitcoin, PrivacyAsset::Wownero),
            Self::LtcForXmr | Self::XmrForLtc => ChainPair::new(UtxoAsset::Litecoin, PrivacyAsset::Monero),
        }
    }
    pub const fn utxo_first(self) -> bool { matches!(self, Self::LtcForWow | Self::BtcForXmr | Self::BtcForWow | Self::LtcForXmr) }
    pub const fn tag(self) -> u8 {
        match self { Self::LtcForWow=>1,Self::WowForLtc=>2,Self::BtcForXmr=>3,Self::XmrForBtc=>4,Self::BtcForWow=>5,Self::WowForBtc=>6,Self::LtcForXmr=>7,Self::XmrForLtc=>8 }
    }
    pub const fn from_tag(tag:u8) -> Option<Self> {
        match tag {1=>Some(Self::LtcForWow),2=>Some(Self::WowForLtc),3=>Some(Self::BtcForXmr),4=>Some(Self::XmrForBtc),5=>Some(Self::BtcForWow),6=>Some(Self::WowForBtc),7=>Some(Self::LtcForXmr),8=>Some(Self::XmrForLtc),_=>None}
    }
    pub const fn name(self) -> &'static str {
        match self {Self::LtcForWow=>"ltc-for-wow",Self::WowForLtc=>"wow-for-ltc",Self::BtcForXmr=>"btc-for-xmr",Self::XmrForBtc=>"xmr-for-btc",Self::BtcForWow=>"btc-for-wow",Self::WowForBtc=>"wow-for-btc",Self::LtcForXmr=>"ltc-for-xmr",Self::XmrForLtc=>"xmr-for-ltc"}
    }
    pub fn from_name(name:&str) -> Option<Self> { (1..=8).filter_map(Self::from_tag).find(|v|v.name()==name) }
    pub fn from_offer_ids(from:u64,to:u64) -> Result<Self> {
        let (pair,first)=super::chain_pair::ChainPair::from_offer_ids(from,to)?;
        (1..=8).filter_map(Self::from_tag).find(|v|v.pair()==pair&&v.utxo_first()==first).ok_or(Error("swap direction is unsupported"))
    }
}
/// Caller-retained association, not offer admission or wallet/network proof.
/// Later kinds have no wire offer ID; their offer association comes from here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExpectedContext {
    pub scope: [u8; 32],
    pub direction: Direction,
    pub offer_id: [u8; 28],
    pub bid_id: [u8; 28],
    pub expected_sender: [u8; 33],
    pub expected_recipient: [u8; 33],
    pub expected_route_signer: [u8; 32],
    pub deadline: u64,
}
/// Only the real envelope verification/decryption path can construct this type.
/// ```compile_fail
/// use swap_core::basicswap::negotiation::AuthenticatedNegotiation;
/// fn exposes<T: std::fmt::Debug>() {}
/// exposes::<AuthenticatedNegotiation>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::negotiation::AuthenticatedNegotiation;
/// fn exposes<T: serde::Serialize>() {}
/// exposes::<AuthenticatedNegotiation>();
/// ```
/// ```compile_fail
/// use swap_core::basicswap::negotiation::AuthenticatedNegotiation;
/// fn exposes<T: for<'de> serde::Deserialize<'de>>() {}
/// exposes::<AuthenticatedNegotiation>();
/// ```
pub struct AuthenticatedNegotiation {
    metadata: EnvelopeMetadata,
    payload: NegotiationPayload,
}
pub fn receive_negotiation(
    json: &[u8],
    recipient: &SecretKey,
    now: u64,
) -> Result<AuthenticatedNegotiation> {
    let authenticated = envelope::receive_with(json, recipient, now, NegotiationPayload::decode)?;
    Ok(AuthenticatedNegotiation {
        metadata: authenticated.metadata,
        payload: authenticated.payload,
    })
}
impl AuthenticatedNegotiation {
    pub fn payload(&self) -> &NegotiationPayload {
        &self.payload
    }
    pub fn id(&self) -> &[u8; 28] {
        &self.metadata.id
    }
    pub fn sent(&self) -> u64 {
        self.metadata.sent
    }
    pub fn expires(&self) -> u64 {
        self.metadata.expires
    }
    pub fn check_binding(&self, context: &ExpectedContext, now: u64) -> Result<()> {
        let m = &self.metadata;
        if m.sender != context.expected_sender
            || m.recipient != context.expected_recipient
            || m.route_signer != context.expected_route_signer
            || now >= m.expires
            || now >= context.deadline
            || m.sent
                > now
                    .checked_add(600)
                    .ok_or(Error("negotiation clock overflow"))?
        {
            return Err(Error(
                "negotiation identities or lifetime differ from retained context",
            ));
        }
        let initial_validity = match &self.payload {
            NegotiationPayload::Bid(b) => Some(b.time_valid),
            NegotiationPayload::ReverseIntent(i) => Some(i.time_valid),
            _ => None,
        };
        if let Some(validity) = initial_validity {
            let deadline = m
                .sent
                .checked_add(validity)
                .ok_or(Error("negotiation initial deadline overflow"))?;
            if now >= deadline {
                return Err(Error("negotiation initial terms expired"));
            }
        }
        let linked = match &self.payload {
            NegotiationPayload::Bid(b) => {
                context.direction.utxo_first()
                    && b.offer_id == context.offer_id
                    && m.id == context.bid_id
            }
            NegotiationPayload::ReverseIntent(i) => {
                !context.direction.utxo_first()
                    && i.offer_id == context.offer_id
                    && m.id == context.bid_id
            }
            NegotiationPayload::Accept(a) => a.bid_id == context.bid_id,
            NegotiationPayload::ReverseIntentAccept(a) => {
                !context.direction.utxo_first() && a.bid_id == context.bid_id
            }
            NegotiationPayload::Split(s) => s.bid_id == context.bid_id,
        };
        if !linked {
            return Err(Error("negotiation direction or message link differs"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProofBinding {
    pub context: ExpectedContext,
    pub parent_id: [u8; 28],
    pub subtype: u64,
}
/// Readonly assembled public bytes. Neither encoding nor binding proves DLEAG
/// validity, fresh authority, a safe graph, chain acceptance or available funds.
pub struct UnverifiedDleag {
    valid_until: u64,
    bytes: Zeroizing<Vec<u8>>,
    binding: ProofBinding,
}
impl UnverifiedDleag {
    pub fn valid_until(&self) -> u64 {
        self.valid_until
    }
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }
    pub fn binding(&self) -> ProofBinding {
        self.binding
    }
}
/// One fixed Nostr proof parent, without orphan storage or replacement policy.
pub struct ProofAssembly {
    binding: ProofBinding,
    parent_sent: u64,
    prefix: Zeroizing<Vec<u8>>,
    chunks: [Option<Zeroizing<Vec<u8>>>; 4],
    deadline: u64,
    last_now: u64,
    poisoned: bool,
}
impl ProofAssembly {
    pub fn new(
        context: ExpectedContext,
        parent: &AuthenticatedNegotiation,
        now: u64,
    ) -> Result<Self> {
        parent.check_binding(&context, now)?;
        let (subtype, prefix, bid_deadline) = match parent.payload() {
            NegotiationPayload::Bid(b) => (
                1,
                &b.kbsf_dleag,
                parent
                    .sent()
                    .checked_add(b.time_valid)
                    .ok_or(Error("negotiation bid deadline overflow"))?,
            ),
            NegotiationPayload::ReverseIntentAccept(a) => (1, &a.kbsf_dleag, context.deadline),
            NegotiationPayload::Accept(a) => (2, &a.kbsl_dleag, context.deadline),
            _ => return Err(Error("negotiation kind cannot be a proof parent")),
        };
        let deadline = context.deadline.min(parent.expires()).min(bid_deadline);
        if now >= deadline {
            return Err(Error("negotiation proof parent expired"));
        }
        Ok(Self {
            binding: ProofBinding {
                context,
                parent_id: *parent.id(),
                subtype,
            },
            parent_sent: parent.sent(),
            prefix: prefix.clone(),
            chunks: std::array::from_fn(|_| None),
            deadline,
            last_now: now,
            poisoned: false,
        })
    }
    fn check_time(&mut self, now: u64) -> Result<()> {
        if self.poisoned {
            return Err(Error(
                "negotiation proof assembly is poisoned by equivocation",
            ));
        }
        if now < self.last_now {
            return Err(Error("negotiation proof assembly clock regressed"));
        }
        // Observe time even if a later binding or completeness check refuses.
        // Once expiry is observed, no earlier supplied clock can revive it.
        self.last_now = now;
        if now >= self.deadline {
            return Err(Error("negotiation proof assembly expired"));
        }
        Ok(())
    }
    pub fn push(&mut self, message: &AuthenticatedNegotiation, now: u64) -> Result<()> {
        self.check_time(now)?;
        message.check_binding(&self.binding.context, now)?;
        let NegotiationPayload::Split(split) = message.payload() else {
            return Err(Error("negotiation proof expects a split"));
        };
        if split.parent_id != self.binding.parent_id
            || split.subtype != self.binding.subtype
            || message.sent() < self.parent_sent
        {
            return Err(Error(
                "negotiation split parent, subtype or send order differs",
            ));
        }
        let index = chunk_index(split.sequence)?;
        if let Some(previous) = &self.chunks[index] {
            if previous.as_slice() != split.dleag.as_slice() {
                self.poisoned = true;
                return Err(Error("negotiation split equivocation"));
            }
        } else {
            self.chunks[index] = Some(split.dleag.clone());
        }
        self.deadline = self.deadline.min(message.expires());
        self.last_now = now;
        Ok(())
    }
    pub fn complete(&mut self, now: u64) -> Result<UnverifiedDleag> {
        self.check_time(now)?;
        if self.chunks.iter().any(Option::is_none) {
            return Err(Error("negotiation proof assembly is incomplete"));
        }
        let mut bytes = self.prefix.clone();
        for chunk in self.chunks.iter().flatten() {
            bytes.extend_from_slice(chunk);
        }
        if bytes.len() != PROOF_BYTES {
            return Err(Error("negotiation assembled proof length differs"));
        }
        self.last_now = now;
        Ok(UnverifiedDleag {
            valid_until: self.deadline,
            bytes,
            binding: self.binding,
        })
    }
}

#[cfg(test)]
mod tests;
