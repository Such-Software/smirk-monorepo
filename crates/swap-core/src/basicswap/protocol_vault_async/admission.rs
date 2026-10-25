//! Checked ordinary-follower transcript. No caller-supplied authenticated flag.
use super::super::{
    messages::{CheckedConnect, CheckedOffer},
    negotiation::Direction,
    outbox::CommittedConnection,
    protocol_vault::{ImmutableSession, Network, SignerRole},
    Error, Offer, Result,
};
use sha2::{Digest, Sha256};

pub(in crate::basicswap) struct LocalTradeIntent {
    wallet: [u8; 32],
    approval: [u8; 32],
    terms: Offer,
    destination: [u8; 20],
    deadline: u64,
}
impl LocalTradeIntent {
    pub(in crate::basicswap) fn commitment(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-follower/local-approval/v1\0");
        h.update(self.wallet);
        h.update(self.approval);
        h.update(self.destination);
        h.update(self.deadline.to_be_bytes());
        let t = &self.terms;
        for n in [
            t.protocol_version,
            t.coin_from,
            t.coin_to,
            t.amount_from,
            t.amount_to,
            t.min_bid_amount,
            t.time_valid,
            t.lock_type,
            t.lock_value,
            t.swap_type,
            t.message_nets.len() as u64,
        ] {
            h.update(n.to_be_bytes());
        }
        h.update(t.message_nets.as_bytes());
        h.finalize().into()
    }

    pub(in crate::basicswap) fn new(
        wallet: [u8; 32],
        approval: [u8; 32],
        terms: Offer,
        destination: [u8; 20],
        deadline: u64,
        role: SignerRole,
        direction: Direction,
    ) -> Result<Self> {
        if role != SignerRole::Follower
            || direction != Direction::LtcForWow
            || wallet == [0; 32]
            || approval == [0; 32]
            || destination == [0; 20]
            || terms.coin_from != 3
            || terms.coin_to != 9
            || terms.protocol_version != 7
            || terms.swap_type != 5
            || terms.amount_from <= 100_000
            || terms.amount_to <= 100_000_000
            || terms.amount_from >= 1_000_000_000_000_000
            || terms.amount_to >= 1_000_000_000_000_000_000
            || deadline == 0
        {
            return Err(Error("ordinary native follower approval required"));
        }
        Ok(Self {
            wallet,
            approval,
            terms,
            destination,
            deadline,
        })
    }
}
pub(in crate::basicswap) struct FrozenProtocolRoute {
    pub(in crate::basicswap) connection: [u8; 32],
    pub(in crate::basicswap) scope: [u8; 32],
    pub(in crate::basicswap) local: [u8; 33],
    pub(in crate::basicswap) remote: [u8; 33],
    pub(in crate::basicswap) local_route: [u8; 32],
    pub(in crate::basicswap) remote_route: [u8; 32],
    pub(in crate::basicswap) deadline: u64,
    transcript: [u8; 32],
    offer_id: [u8; 28],
    offer_event: [u8; 32],
    intent: [u8; 32],
    checked_at: u64,
}
impl FrozenProtocolRoute {
    pub(in crate::basicswap) fn from_requester(
        offer: &CheckedOffer,
        request: &CommittedConnection,
        ack: &CheckedConnect,
        intent: &LocalTradeIntent,
        now: u64,
    ) -> Result<Self> {
        let r = &request.binding;
        let a = &ack.connection;
        if request.offer_event != offer.event_id
            || request.terms != intent.terms
            || offer.advertisement.terms != intent.terms
            || r.offer_id != offer.advertisement.id
            || r.requested_key.is_some()
            || r.recipient.as_slice() != offer.advertisement.sender
            || a.offer_id != r.offer_id
            || a.sender.as_slice() != r.recipient
            || a.recipient.as_slice() != r.sender
            || a.requested_key != Some(r.route_key)
            || ack.amounts.is_some()
            || a.sent > now
            || r.sent > now
            || offer.sent > now
            || a.route_key == r.route_key
        {
            return Err(Error("checked follower route transcript differs"));
        }
        let deadline = intent
            .deadline
            .min(offer.advertisement.expires)
            .min(r.deadline)
            .min(a.expires);
        if now >= deadline {
            return Err(Error("checked follower route expired"));
        }
        let mut h = Sha256::new();
        h.update(b"Smirk/native-follower/transcript/v1\0");
        h.update(offer.event_id);
        h.update(offer.route);
        h.update(offer.recipient);
        h.update(request.event_id);
        h.update(ack.event_id);
        h.update(ack.id);
        h.update(intent.commitment());
        Ok(Self {
            connection: request.event_id,
            scope: request.scope,
            local: r
                .sender
                .as_slice()
                .try_into()
                .map_err(|_| Error("request sender length"))?,
            remote: offer.advertisement.sender,
            local_route: r.route_key,
            remote_route: a.route_key,
            deadline,
            transcript: h.finalize().into(),
            offer_id: offer.advertisement.id,
            offer_event: offer.event_id,
            intent: intent.commitment(),
            checked_at: now,
        })
    }
}
pub(in crate::basicswap) struct AdmittedPreBid {
    pub(in crate::basicswap) session: ImmutableSession,
    pub(in crate::basicswap) route: FrozenProtocolRoute,
    pub(in crate::basicswap) offer_event: [u8; 32],
    pub(in crate::basicswap) terms: Offer,
    pub(in crate::basicswap) destination: [u8; 20],
    pub(in crate::basicswap) checked_at: u64,
}
impl AdmittedPreBid {
    // Consume the authenticated token with its immutable route and local approval.
    #[allow(clippy::needless_pass_by_value)]
    pub(in crate::basicswap) fn new(
        offer: CheckedOffer,
        route: FrozenProtocolRoute,
        intent: LocalTradeIntent,
        now: u64,
    ) -> Result<Self> {
        if now >= route.deadline
            || now < offer.sent
            || now < route.checked_at
            || route.offer_id != offer.advertisement.id
            || route.offer_event != offer.event_id
            || route.intent != intent.commitment()
            || offer.advertisement.terms != intent.terms
            || route.remote != offer.advertisement.sender
        {
            return Err(Error("prebid admission differs"));
        }
        let session = ImmutableSession::new(
            intent.wallet,
            route.transcript,
            Network::Mainnet,
            Direction::LtcForWow,
            SignerRole::Follower,
            offer.advertisement.id,
            route.remote,
            route.local,
            route.remote_route,
            route.local_route,
            route.deadline,
        )?;
        Ok(Self {
            session,
            route,
            offer_event: offer.event_id,
            terms: intent.terms,
            destination: intent.destination,
            checked_at: now,
        })
    }
}
