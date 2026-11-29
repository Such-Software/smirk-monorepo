//! Private ordinary-maker approval and responder provenance, never received labels.
use super::super::{
    messages::CheckedConnect, negotiation::Direction, protocol_vault::SignerRole, Error, Offer,
    Result,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(in crate::basicswap) struct MakerApproval {
    pub(in crate::basicswap) wallet: [u8; 32],
    pub(in crate::basicswap) approval: [u8; 32],
    numbers: [u64; 10],
    networks: String,
    pub(in crate::basicswap) fee_from: u64,
    pub(in crate::basicswap) fee_to: u64,
    pub(in crate::basicswap) deadline: u64,
}
impl MakerApproval {
    #[allow(clippy::too_many_arguments)]
    pub(in crate::basicswap) fn new(
        wallet: [u8; 32],
        approval: [u8; 32],
        terms: &Offer,
        fee_from: u64,
        fee_to: u64,
        deadline: u64,
        role: SignerRole,
        direction: Direction,
    ) -> Result<Self> {
        let value = Self {
            wallet,
            approval,
            numbers: [
                terms.protocol_version,
                terms.coin_from,
                terms.coin_to,
                terms.amount_from,
                terms.amount_to,
                terms.min_bid_amount,
                terms.time_valid,
                terms.lock_type,
                terms.lock_value,
                terms.swap_type,
            ],
            networks: terms.message_nets.clone(),
            fee_from,
            fee_to,
            deadline,
        };
        if role != SignerRole::Leader || !direction.utxo_first() || direction != Direction::from_offer_ids(terms.coin_from, terms.coin_to)? {
            return Err(Error("ordinary maker approval required"));
        }
        // A new offer must clear the stock per-coin floor or every stock peer drops it. `validate` keeps the
        // older decode bound because it also re-reads saved approvals, which must stay recoverable.
        let pair = direction.pair();
        if terms.amount_from <= pair.utxo.min_offer_atoms() || terms.amount_to <= pair.privacy.min_offer_atoms() {
            return Err(Error("owned offer below the chain minimum"));
        }
        value.validate()?;
        Ok(value)
    }
    pub(in crate::basicswap) fn validate(&self) -> Result<()> {
        let t = self.terms();
        let direction = Direction::from_offer_ids(t.coin_from, t.coin_to)?;
        if !direction.utxo_first() || (!direction.pair().is_legacy() && t.protocol_version != 8)
            || self.wallet == [0; 32]
            || self.approval == [0; 32]
            || self.deadline == 0
            || !matches!(t.protocol_version, 7 | 8)
            || t.amount_from <= 100000
            || t.amount_from >= 1_000_000_000_000_000
            || t.amount_to <= 100_000_000
            || t.amount_to >= 1_000_000_000_000_000_000
            || t.min_bid_amount != t.amount_from
            || !(600..=172800).contains(&t.time_valid)
            || t.swap_type != 5
            || t.lock_type != 2
            || !(7200..=345600).contains(&t.lock_value)
            || t.message_nets != "nostr"
            || self.fee_from == 0
            || self.fee_to == 0
        {
            return Err(Error("owned offer approval bounds refused"));
        }
        Ok(())
    }
    pub(in crate::basicswap) fn direction(&self) -> Result<Direction> {
        let t = self.terms();
        let value = Direction::from_offer_ids(t.coin_from, t.coin_to)?;
        if !value.utxo_first() { return Err(Error("ordinary maker offer order refused")); }
        Ok(value)
    }
    pub(in crate::basicswap) fn terms(&self) -> Offer {
        let n = self.numbers;
        Offer {
            protocol_version: n[0],
            coin_from: n[1],
            coin_to: n[2],
            amount_from: n[3],
            amount_to: n[4],
            min_bid_amount: n[5],
            time_valid: n[6],
            lock_type: n[7],
            lock_value: n[8],
            swap_type: n[9],
            message_nets: self.networks.clone(),
        }
    }
    pub(in crate::basicswap) fn commitment(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/owned-offer/approval/v2\0");
        h.update(self.wallet);
        h.update(self.approval);
        for n in self.numbers {
            h.update(n.to_be_bytes());
        }
        h.update(self.fee_from.to_be_bytes());
        h.update(self.fee_to.to_be_bytes());
        h.update(self.deadline.to_be_bytes());
        h.update(self.networks.as_bytes());
        h.finalize().into()
    }
}
// Only the own-offer owner can construct these checked products.
pub(in crate::basicswap) use super::super::outbox::owned_offer::{
    CheckedOwnOffer, CommittedResponderConnection,
};
pub(in crate::basicswap) struct FrozenResponderRoute {
    pub(in crate::basicswap) scope: [u8; 32],
    pub(in crate::basicswap) offer_id: [u8; 28],
    pub(in crate::basicswap) offer_event: [u8; 32],
    pub(in crate::basicswap) request_event: [u8; 32],
    pub(in crate::basicswap) ack_event: [u8; 32],
    pub(in crate::basicswap) maker: [u8; 33],
    pub(in crate::basicswap) taker: [u8; 33],
    pub(in crate::basicswap) maker_route: [u8; 32],
    pub(in crate::basicswap) taker_route: [u8; 32],
    pub(in crate::basicswap) deadline: u64,
    pub(in crate::basicswap) checked_at: u64,
    pub(in crate::basicswap) approval: [u8; 32],
    pub(in crate::basicswap) transcript: [u8; 32],
}
impl FrozenResponderRoute {
    pub(in crate::basicswap) fn from_responder(
        offer: &CheckedOwnOffer,
        request: &CheckedConnect,
        ack: CommittedResponderConnection,
        approval: &MakerApproval,
        now: u64,
    ) -> Result<Self> {
        let o = offer.view();
        let a = ack.view();
        let r = &request.connection;
        if approval != offer.approval()?
            || o.scope != a.scope
            || o.approval != approval.commitment()
            || a.approval != o.approval
            || a.offer_event != o.event_id
            || a.request_event != request.event_id
            || a.request_id != request.id
            || r.offer_id != o.id
            || a.offer_id != o.id
            || r.recipient != o.sender
            || r.requested_key.is_some()
            || request.amounts != Some((approval.terms().amount_from, approval.terms().amount_to))
            || a.maker != o.sender
            || a.taker != r.sender
            || a.requested_key != r.route_key
            || a.maker_route == r.route_key
            || a.sent < r.sent
            || now < a.checked_at
            || now < offer.checked_at()
            || now < r.sent
            || now >= a.deadline
            || a.deadline > r.expires
            || a.deadline > o.deadline
        {
            return Err(Error("checked responder transcript differs"));
        }
        let mut h = Sha256::new();
        h.update(b"Smirk/owned-offer/responder/v2\0");
        h.update(o.event_id);
        h.update(request.event_id);
        h.update(a.event_id);
        h.update(a.id);
        h.update(o.approval);
        h.update(o.scope);
        let frozen = Self {
            scope: o.scope,
            offer_id: o.id,
            offer_event: o.event_id,
            request_event: request.event_id,
            ack_event: a.event_id,
            maker: a.maker,
            taker: a.taker,
            maker_route: a.maker_route,
            taker_route: r.route_key,
            deadline: a.deadline,
            checked_at: now,
            approval: o.approval,
            transcript: h.finalize().into(),
        };
        // Consume the exact committed ACK product; no reusable authoring token escapes.
        drop(ack);
        Ok(frozen)
    }
}

#[cfg(test)]
mod chain_floor_tests {
    use super::*;
    fn approval(from: u64, to: u64, amount_from: u64, amount_to: u64, min_bid_amount: u64) -> Result<MakerApproval> {
        let terms = Offer { protocol_version: 8, coin_from: from, coin_to: to, amount_from, amount_to, min_bid_amount, time_valid: 3600,
            lock_type: 2, lock_value: 172800, swap_type: 5, message_nets: "nostr".into() };
        MakerApproval::new([1; 32], [2; 32], &terms, 1000, 260_000_000, 5000, SignerRole::Leader, Direction::from_offer_ids(from, to)?)
    }
    #[test]
    fn a_new_offer_must_clear_each_coins_stock_floor() {
        assert!(approval(3, 9, 100_001, 100_000_001, 100_001).is_ok());
        assert!(approval(3, 9, 100_000, 100_000_001, 100_000).is_err());
        assert!(approval(3, 9, 100_001, 100_000_000, 100_001).is_err());
        // The XMR floor is 0.001 XMR, ten times the WOW floor in atoms.
        assert!(approval(2, 6, 100_001, 500_000_000, 100_001).is_err());
        assert!(approval(2, 6, 100_001, 1_000_000_000, 100_001).is_err());
        assert!(approval(2, 6, 100_001, 1_000_000_001, 100_001).is_ok());
        assert!(approval(2, 6, 100_000, 1_000_000_001, 100_000).is_err());
    }
    #[test]
    fn our_own_offer_stays_full_fill_only_and_a_saved_one_stays_readable() {
        assert!(approval(3, 9, 500_000, 25_000_000_000_000, 100_000).is_err());
        let mut saved = approval(2, 6, 100_001, 1_000_000_001, 100_001).unwrap();
        saved.numbers[4] = 500_000_000;
        assert!(saved.validate().is_ok());
    }
}
