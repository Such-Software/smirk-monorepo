//! Field names and units from pinned js_server.py and ui/page_offers.py.
//! Unknown response fields are skipped by typed deserialization, never retained
//! in a generic JSON value or copied into UI/receipt/error output.
use crate::{
    encode, refuse, Direction, EngineAdmission, LocalSide, Mandate, MessageId, PublicProgress,
    Result,
};
use serde::{Deserialize, Deserializer};
use serde_json::json;

#[derive(Deserialize)]
pub(crate) struct Network {
    pub network: String,
}
#[derive(Deserialize)]
pub(crate) struct Version {
    pub current_version: String,
}
#[derive(Deserialize)]
pub(crate) struct OfferCreated {
    pub offer_id: String,
}
#[derive(Deserialize)]
pub(crate) struct BidCreated {
    pub bid_id: String,
}

fn flag<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<bool, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Value {
        Bool(bool),
        Integer(u8),
    }
    match Value::deserialize(d)? {
        Value::Bool(v) => Ok(v),
        Value::Integer(0) => Ok(false),
        Value::Integer(1) => Ok(true),
        _ => Err(serde::de::Error::custom("invalid boolean representation")),
    }
}

// The pinned stock constructors leave the opposite bid role unset. JSON null
// represents that inactive role. Fields must still be present, and Bid::check
// requires the expected active role to be true. Other protocol flags stay strict.
fn bid_role_flag<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<bool, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Value {
        Bool(bool),
        Integer(u8),
    }
    match Option::<Value>::deserialize(d)? {
        None | Some(Value::Integer(0)) => Ok(false),
        Some(Value::Bool(v)) => Ok(v),
        Some(Value::Integer(1)) => Ok(true),
        _ => Err(serde::de::Error::custom("invalid bid role representation")),
    }
}

// A received stock offer may omit the optional protobuf automation extension,
// persisting SQL NULL. Require the API field itself; own offers still need zero.
fn offer_automation<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<Option<u32>, D::Error> {
    Option::<u32>::deserialize(d)
}

#[derive(Deserialize)]
pub(crate) struct Offer {
    offer_id: String,
    swap_type: u32,
    coin_from: String,
    coin_to: String,
    amount_from: String,
    amount_to: String,
    min_bid_amount: String,
    addr_from: String,
    addr_to: String,
    created_at: u64,
    expire_at: u64,
    #[serde(deserialize_with = "flag")]
    is_expired: bool,
    #[serde(deserialize_with = "flag")]
    is_revoked: bool,
    #[serde(deserialize_with = "flag")]
    is_own_offer: bool,
    #[serde(deserialize_with = "flag")]
    rate_negotiable: bool,
    #[serde(deserialize_with = "flag")]
    amount_negotiable: bool,
    message_nets: String,
    #[serde(deserialize_with = "offer_automation")]
    auto_accept_type: Option<u32>,
    lock_time_1: u64,
    lock_time_2: u64,
    feerate_from: u64,
    feerate_to: u64,
    local_automation_strat_id: Option<u64>,
    tracking_mode: Option<u32>,
    tracking_max_fills: Option<u64>,
    tracking_total_budget: Option<String>,
}
impl Offer {
    pub(crate) fn expires(&self) -> u64 {
        self.expire_at
    }
    pub(crate) fn check(
        &self,
        id: MessageId,
        m: &Mandate,
        a: &EngineAdmission,
        own: bool,
        now: u64,
        live: bool,
    ) -> Result<()> {
        let (from, to) = m.coins();
        let sender = if own {
            &a.local_messaging_address
        } else {
            &m.peer_messaging_address
        };
        let recipient = if own {
            &m.peer_messaging_address
        } else {
            &a.local_messaging_address
        };
        if MessageId::from_hex(&self.offer_id)? != id
            || self.swap_type != 5
            || self.coin_from != from
            || self.coin_to != to
            || self.is_own_offer != own
            || self.addr_from != *sender
            || self.addr_to != *recipient
            || atoms(&self.amount_from, m.offered_decimals())? != m.offered_atoms()
            || atoms(&self.amount_to, m.to_decimals())? != m.to_atoms()
            || atoms(&self.min_bid_amount, m.offered_decimals())? != m.offered_atoms()
            || self.rate_negotiable
            || self.message_nets != "nostr"
            || self.lock_time_1 != m.sequence()
            || self.lock_time_2 != m.sequence()
            || self.feerate_from == 0
            || self.feerate_to == 0
            || self.feerate_from > m.max_fee_from()
            || self.feerate_to > m.max_fee_to()
            || self.expire_at <= self.created_at
            || self.expire_at - self.created_at > u64::from(m.offer_ttl_secs)
        {
            return Err(refuse(
                "engine offer differs from exact case peer, pair, amounts, fees or recovery terms",
            ));
        }
        // Pinned page_offers honors the from override but ignores fee_rate_to
        // because it compares an interface object with coin IDs. Preserve both
        // ceilings; require the honored selection for newly reviewed own offers.
        // Legacy own offers remain observable without adding terms to their case.
        if own && m.selected_fee_rates.is_some() && self.feerate_from != m.publication_rates()?.0 {
            return Err(refuse(
                "own offer differs from the selected from-asset fee rate",
            ));
        }
        // Pinned UI API sets amount_negotiable=true when debug_ui is off.
        // Full-amount minimum plus exact admission makes a smaller bid ineligible.
        let _ = self.amount_negotiable;
        if own
            && (self.auto_accept_type != Some(0)
                || self.local_automation_strat_id != Some(0)
                || self.tracking_mode != Some(1)
                || self.tracking_max_fills != Some(1)
                || self
                    .tracking_total_budget
                    .as_deref()
                    .map(|s| atoms(s, m.offered_decimals()))
                    .transpose()?
                    != Some(m.offered_atoms()))
        {
            return Err(refuse(
                "own offer is not a non-automated, one-time exact budget",
            ));
        }
        if live
            && (self.is_expired
                || self.is_revoked
                || now >= self.expire_at
                || self.created_at
                    > now
                        .checked_add(600)
                        .ok_or_else(|| refuse("controller time overflow"))?)
        {
            return Err(refuse("engine offer is expired, revoked or future dated"));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
pub(crate) struct Bid {
    offer_id: String,
    coin_from: String,
    coin_to: String,
    amt_from: String,
    amt_to: String,
    addr_from: String,
    bid_state_ind: u32,
    created_at: u64,
    expired_at: u64,
    #[serde(deserialize_with = "bid_role_flag")]
    was_sent: bool,
    #[serde(deserialize_with = "bid_role_flag")]
    was_received: bool,
    #[serde(deserialize_with = "flag")]
    reverse_bid: bool,
    message_nets: String,
}
impl Bid {
    pub(crate) fn check(
        &self,
        id: MessageId,
        offer: MessageId,
        m: &Mandate,
        a: &EngineAdmission,
        now: u64,
        live: bool,
    ) -> Result<PublicProgress> {
        let (from, to) = m.coins();
        let sent = m.side == LocalSide::Taker;
        let sender = if sent {
            &a.local_messaging_address
        } else {
            &m.peer_messaging_address
        };
        if MessageId::from_hex(&self.offer_id)? != offer
            || self.coin_from != from
            || self.coin_to != to
            || atoms(&self.amt_from, m.offered_decimals())? != m.offered_atoms()
            || atoms(&self.amt_to, m.to_decimals())? != m.to_atoms()
            || self.addr_from != *sender
            || self.was_sent != sent
            || self.was_received == sent
            || self.reverse_bid != (m.direction == Direction::WowForLtc)
            || self.message_nets != "nostr"
            || !matches!(self.bid_state_ind, 1..=34 | 36..=39)
            || self.expired_at <= self.created_at
        {
            return Err(refuse(
                "engine bid differs from exact case peer, offer, amounts or known state",
            ));
        }
        if live
            && (now >= self.expired_at
                || self.created_at
                    > now
                        .checked_add(600)
                        .ok_or_else(|| refuse("controller time overflow"))?)
        {
            return Err(refuse("engine bid expired or future dated"));
        }
        Ok(PublicProgress {
            bid_id: id,
            offer_id: offer,
            state: self.bid_state_ind,
            created_at: self.created_at,
            expires_at: self.expired_at,
            observed_at: now,
        })
    }
}

/// Exact decimal conversion, with no floats, exponent, rounding or omitted data.
pub(crate) fn atoms(value: &str, decimals: u32) -> Result<u64> {
    if value.is_empty() || value.len() > 32 {
        return Err(refuse("invalid engine amount encoding"));
    }
    let mut parts = value.split('.');
    let whole = parts
        .next()
        .ok_or_else(|| refuse("missing engine amount"))?;
    let fraction = parts.next().unwrap_or("");
    if parts.next().is_some()
        || whole.is_empty()
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || !fraction.bytes().all(|b| b.is_ascii_digit())
        || fraction.len() > decimals as usize
    {
        return Err(refuse("invalid engine decimal amount"));
    }
    let scale = 10u64
        .checked_pow(decimals)
        .ok_or_else(|| refuse("invalid engine amount scale"))?;
    let whole: u64 = whole
        .parse()
        .map_err(|_| refuse("engine amount overflow"))?;
    let remainder = if fraction.is_empty() {
        0
    } else {
        fraction
            .parse::<u64>()
            .map_err(|_| refuse("engine amount overflow"))?
    };
    let padding = decimals
        - u32::try_from(fraction.len()).map_err(|_| refuse("engine decimal size overflow"))?;
    whole
        .checked_mul(scale)
        .and_then(|n| {
            remainder
                .checked_mul(10u64.pow(padding))
                .and_then(|r| n.checked_add(r))
        })
        .ok_or_else(|| refuse("engine amount overflow"))
}
fn decimal(amount: u64, places: u32) -> String {
    let scale = 10u64.pow(places);
    format!(
        "{}.{:0width$}",
        amount / scale,
        amount % scale,
        width = places as usize
    )
}
fn ttl(m: &Mandate, now: u64) -> Result<u64> {
    let remaining = m
        .valid_until
        .checked_sub(now)
        .ok_or_else(|| refuse("case mandate expired"))?;
    let ttl = u64::from(m.offer_ttl_secs).min(remaining);
    if ttl < 600 {
        return Err(refuse("less than the pinned minimum validity remains"));
    }
    Ok(ttl)
}
pub(crate) fn offer_command(m: &Mandate, a: &EngineAdmission, now: u64) -> Result<Vec<u8>> {
    let (fee_from, fee_to) = m.publication_rates()?;
    let (from, to) = match m.direction {
        Direction::LtcForWow => (3, 9),
        Direction::WowForLtc => (9, 3),
    };
    encode(&json!({
        "coin_from": from, "coin_to": to, "swap_type": "adaptor_sig",
        "amt_from": decimal(m.offered_atoms(), m.offered_decimals()),
        "amt_to": decimal(m.to_atoms(), m.to_decimals()),
        "amt_bid_min": decimal(m.offered_atoms(), m.offered_decimals()),
        "addr_from": a.local_messaging_address, "addr_to": m.peer_messaging_address,
        "automation_strat_id": -1, "offer_mode": "one_time",
        "lockseconds": m.lock_secs, "valid_for_seconds": ttl(m, now)?,
        "fee_rate_from": decimal(fee_from, m.offered_decimals()),
        "fee_rate_to": decimal(fee_to, m.to_decimals())
    }))
}
pub(crate) fn bid_command(
    m: &Mandate,
    a: &EngineAdmission,
    offer: MessageId,
    now: u64,
) -> Result<Vec<u8>> {
    encode(&json!({
        "offer_id": offer.to_hex(), "addr_from": a.local_messaging_address,
        "amount_from": decimal(m.offered_atoms(), m.offered_decimals()),
        "amount_to": decimal(m.to_atoms(), m.to_decimals()),
        "valid_for_seconds": ttl(m, now)?
    }))
}
