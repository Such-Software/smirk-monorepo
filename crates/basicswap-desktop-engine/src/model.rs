use crate::{refuse, Result};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;

pub const REFERENCE_COMMIT: &str = swap_core::basicswap::REFERENCE_COMMIT;
pub const REFERENCE_VERSION: &str = "0.19.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MessageId([u8; 28]);
impl Serialize for MessageId {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_hex())
    }
}
impl<'de> Deserialize<'de> for MessageId {
    fn deserialize<D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        Self::from_hex(&value)
            .map_err(|_| serde::de::Error::custom("invalid canonical message identifier"))
    }
}
impl MessageId {
    pub fn from_hex(value: &str) -> Result<Self> {
        if value.len() != 56
            || !value
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(refuse("message identifier must be 28 canonical hex bytes"));
        }
        let mut bytes = [0; 28];
        hex::decode_to_slice(value, &mut bytes)
            .map_err(|_| refuse("invalid message identifier"))?;
        if bytes == [0; 28] {
            return Err(refuse("zero message identifier"));
        }
        Ok(Self(bytes))
    }
    pub fn to_hex(self) -> String {
        hex::encode(self.0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Direction {
    LtcForWow,
    WowForLtc,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LocalSide {
    Maker,
    Taker,
}

/// Requested publication rates in atomic units per kB, separately bounded by
/// the mandate ceilings. Pinned BasicSwap may ignore the to-asset override.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SelectedFeeRates {
    pub ltc: u64,
    pub wow: u64,
}

/// Exact public user mandate, retained verbatim in the encrypted case journal.
/// Backend binding identifies the intended Smirk funding/return route; this
/// bridge does not use that provider and cannot qualify it by storing its name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mandate {
    pub case_id: [u8; 32],
    pub backend_base_url: String,
    pub backend_identity_digest: [u8; 32],
    pub direction: Direction,
    pub side: LocalSide,
    pub ltc_atoms: u64,
    pub wow_atoms: u64,
    pub peer_messaging_address: String,
    /// Latest time the bridge may submit a new command. This is not remote
    /// cancellation: issued offers/bids keep their bounded engine TTL and an
    /// accepted swap, monitoring and recovery continue afterward.
    pub valid_until: u64,
    pub offer_ttl_secs: u32,
    pub lock_secs: u32,
    /// Atomic units per kB as reported by pinned js_offers. These are advertised
    /// rate ceilings, not total network fees or a bound on future wallet fees.
    pub max_ltc_fee_rate: u64,
    pub max_wow_fee_rate: u64,
    /// Absent in legacy cases. Omission preserves their serialized review and
    /// journal bindings; a new publication requires an explicit reviewed pair.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_fee_rates: Option<SelectedFeeRates>,
}
impl Mandate {
    /// Pinned stock mainnet offer limits, exclusive on both assets regardless
    /// of direction or role. Fresh enrollment and every new command require
    /// these bounds; legacy journal decoding and recovery remain unchanged.
    /// This checks stock amount policy, not wallet funding or fee coverage.
    pub fn validate_stock_amounts(&self) -> Result<()> {
        if self.ltc_atoms <= 100_000 || self.ltc_atoms >= 1_000_000_000_000_000 {
            return Err(refuse(
                "LTC amount must be strictly within stock mainnet bounds",
            ));
        }
        if self.wow_atoms <= 100_000_000 || self.wow_atoms >= 1_000_000_000_000_000_000 {
            return Err(refuse(
                "WOW amount must be strictly within stock mainnet bounds",
            ));
        }
        Ok(())
    }

    pub(crate) fn validate(&self) -> Result<()> {
        if self.case_id == [0; 32]
            || self.backend_identity_digest == [0; 32]
            || self.ltc_atoms == 0
            || self.wow_atoms == 0
            || self.ltc_atoms > 8_400_000_000_000_000
            || self.wow_atoms > i64::MAX as u64
            || self.max_ltc_fee_rate == 0
            || self.max_wow_fee_rate == 0
            || self.max_ltc_fee_rate > i64::MAX as u64
            || self.max_wow_fee_rate > i64::MAX as u64
            || !(600..=86_400).contains(&self.offer_ttl_secs)
            || !(7200..=345_600).contains(&self.lock_secs)
        {
            return Err(refuse(
                "case mandate has unknown or out-of-range amounts, fees, identity or duration",
            ));
        }
        if let Some(rates) = self.selected_fee_rates {
            self.check_selected_rates(rates)?;
        }
        public_address(&self.peer_messaging_address)?;
        let url = url::Url::parse(&self.backend_base_url)
            .map_err(|_| refuse("invalid backend binding URL"))?;
        if self.backend_base_url.len() > 512
            || url.scheme() != "https"
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(refuse(
                "backend binding must be a public HTTPS base URL without credentials or query",
            ));
        }
        Ok(())
    }
    pub(crate) fn offered_atoms(&self) -> u64 {
        match self.direction {
            Direction::LtcForWow => self.ltc_atoms,
            Direction::WowForLtc => self.wow_atoms,
        }
    }
    pub(crate) fn to_atoms(&self) -> u64 {
        match self.direction {
            Direction::LtcForWow => self.wow_atoms,
            Direction::WowForLtc => self.ltc_atoms,
        }
    }
    pub(crate) fn offered_decimals(&self) -> u32 {
        match self.direction {
            Direction::LtcForWow => 8,
            Direction::WowForLtc => 11,
        }
    }
    pub(crate) fn to_decimals(&self) -> u32 {
        match self.direction {
            Direction::LtcForWow => 11,
            Direction::WowForLtc => 8,
        }
    }
    pub(crate) fn max_fee_from(&self) -> u64 {
        match self.direction {
            Direction::LtcForWow => self.max_ltc_fee_rate,
            Direction::WowForLtc => self.max_wow_fee_rate,
        }
    }
    pub(crate) fn max_fee_to(&self) -> u64 {
        match self.direction {
            Direction::LtcForWow => self.max_wow_fee_rate,
            Direction::WowForLtc => self.max_ltc_fee_rate,
        }
    }
    fn check_selected_rates(&self, rates: SelectedFeeRates) -> Result<()> {
        if rates.ltc == 0
            || rates.wow == 0
            || rates.ltc > self.max_ltc_fee_rate
            || rates.wow > self.max_wow_fee_rate
        {
            return Err(refuse(
                "selected publication rates must be positive and within case ceilings",
            ));
        }
        Ok(())
    }
    pub(crate) fn publication_rates(&self) -> Result<(u64, u64)> {
        let rates = self
            .selected_fee_rates
            .ok_or_else(|| refuse("new offer publication requires reviewed selected fee rates"))?;
        self.check_selected_rates(rates)?;
        Ok(match self.direction {
            Direction::LtcForWow => (rates.ltc, rates.wow),
            Direction::WowForLtc => (rates.wow, rates.ltc),
        })
    }
    pub(crate) fn coins(&self) -> (&'static str, &'static str) {
        match self.direction {
            Direction::LtcForWow => ("Litecoin", "Wownero"),
            Direction::WowForLtc => ("Wownero", "Litecoin"),
        }
    }
    pub(crate) fn sequence(&self) -> u64 {
        (u64::from(self.lock_secs).div_ceil(512)) | (1 << 22)
    }
}

/// Assertions supplied by the trusted native admission procedure, not by the
/// webview or an HTTP response. The evidence digest names retained review of the
/// exact process, source, dedicated wallets, bounded wallet funding, custody,
/// backups, supervision and exclusive use for this case. This type does not
/// itself prove those facts. Missing/expired/mismatching facts refuse commands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EngineAdmission {
    pub instance_id: [u8; 32],
    pub evidence_digest: [u8; 32],
    pub case_id: [u8; 32],
    pub endpoint: SocketAddr,
    pub source_commit: String,
    pub version: String,
    pub network: String,
    pub protocol_version: u32,
    pub local_messaging_address: String,
    pub dedicated_wallets: bool,
    pub exclusive_case: bool,
    pub valid_until: u64,
}
impl EngineAdmission {
    pub(crate) fn validate(&self, mandate: &Mandate, endpoint: SocketAddr) -> Result<()> {
        public_address(&self.local_messaging_address)?;
        if self.instance_id == [0; 32]
            || self.evidence_digest == [0; 32]
            || self.case_id != mandate.case_id
            || self.source_commit != REFERENCE_COMMIT
            || self.version != REFERENCE_VERSION
            || self.network != "mainnet"
            || self.protocol_version != 7
            || !self.dedicated_wallets
            || !self.exclusive_case
            || self.endpoint != endpoint
            || !endpoint.ip().is_loopback()
            || endpoint.port() == 0
            || self.local_messaging_address == mandate.peer_messaging_address
        {
            return Err(refuse("local engine admission is missing or differs from this case, version, network or custody"));
        }
        Ok(())
    }
}

pub(crate) fn public_address(value: &str) -> Result<()> {
    if !(26..=128).contains(&value.len()) || !value.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(refuse(
            "messaging address is missing or has an invalid public encoding",
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Operation {
    CreateOffer,
    CreateBid,
    AcceptBid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CommandReceipt {
    pub operation: Operation,
    pub offer_id: MessageId,
    pub bid_id: Option<MessageId>,
    pub effect_id: [u8; 32],
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ControlStatus {
    pub recovery_only: bool,
    pub quarantined: bool,
    pub pending: Vec<Operation>,
    pub receipts: Vec<CommandReceipt>,
}

/// Allowlisted public fields only. `state` is the pinned upstream BidStates
/// number, including its reported terminal states. It is not proof of deposits,
/// confirmations, refunds, net amounts, fees or return to the Smirk wallet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PublicProgress {
    pub bid_id: MessageId,
    pub offer_id: MessageId,
    pub state: u32,
    pub created_at: u64,
    pub expires_at: u64,
    pub observed_at: u64,
}
