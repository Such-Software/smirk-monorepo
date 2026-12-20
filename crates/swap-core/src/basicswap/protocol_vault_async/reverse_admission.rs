//! Private reverse offer-order approval. Existing forward approvals cannot create it.
use crate::basicswap::{Error, Offer, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Chain units are named independently of the offer's from/to order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::basicswap) struct ReverseEconomics {
    pub ltc_amount: u64,
    pub wow_amount: u64,
    pub ltc_fee_rate: u64,
    pub wow_fee_rate: u64,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct ReverseTerms {
    numbers: [u64; 10],
    networks: String,
    fee_from: u64,
    fee_to: u64,
}
impl ReverseTerms {
    /// `own` is true for an offer this wallet authors. A new approval must clear the stock per-coin floor;
    /// `validate` keeps the older decode bound because it also re-reads saved approvals.
    fn new(t: &Offer, fee_from: u64, fee_to: u64, own: bool) -> Result<Self> {
        let pair=crate::basicswap::negotiation::Direction::from_offer_ids(t.coin_from,t.coin_to)?.pair();
        if t.amount_to <= pair.utxo.min_offer_atoms() || t.amount_from <= pair.privacy.min_offer_atoms()
            || (own && t.min_bid_amount != t.amount_from) {
            return Err(Error("reverse offer approval bounds refused"));
        }
        crate::basicswap::ltc_graph::FeeRate::for_new_swap(fee_to, t.amount_to)?;
        let value = Self {
            numbers: [t.protocol_version, t.coin_from, t.coin_to, t.amount_from,
                t.amount_to, t.min_bid_amount, t.time_valid, t.lock_type,
                t.lock_value, t.swap_type],
            networks: t.message_nets.clone(), fee_from, fee_to,
        };
        value.validate()?;
        Ok(value)
    }
    fn validate(&self) -> Result<()> {
        let t = self.offer();
        let direction=crate::basicswap::negotiation::Direction::from_offer_ids(t.coin_from,t.coin_to)?;
        if !matches!(t.protocol_version, 7 | 8) || direction.utxo_first() || (!direction.pair().is_legacy() && t.protocol_version!=8)
            || t.amount_to <= 100_000 || t.amount_to >= 1_000_000_000_000_000
            || t.amount_from <= 100_000_000 || t.amount_from >= 1_000_000_000_000_000_000
            // A peer's offer may set a lower minimum bid; we always take the full amount.
            || t.min_bid_amount == 0 || t.min_bid_amount > t.amount_from || !(600..=172800).contains(&t.time_valid)
            || t.swap_type != 5 || t.lock_type != 2 || !(7200..=345600).contains(&t.lock_value)
            || t.message_nets != "nostr" || self.fee_from == 0 || self.fee_to == 0 {
            return Err(Error("reverse offer approval bounds refused"));
        }
        Ok(())
    }
    fn offer(&self) -> Offer {
        let n = self.numbers;
        Offer { protocol_version:n[0], coin_from:n[1], coin_to:n[2], amount_from:n[3],
            amount_to:n[4], min_bid_amount:n[5], time_valid:n[6], lock_type:n[7],
            lock_value:n[8], swap_type:n[9], message_nets:self.networks.clone() }
    }
    fn economics(&self) -> ReverseEconomics {
        ReverseEconomics { ltc_amount:self.numbers[4], wow_amount:self.numbers[3],
            ltc_fee_rate:self.fee_to, wow_fee_rate:self.fee_from }
    }
    fn commit(&self, h: &mut Sha256) {
        for n in self.numbers { h.update(n.to_be_bytes()); }
        h.update(self.fee_from.to_be_bytes()); h.update(self.fee_to.to_be_bytes());
        h.update((self.networks.len() as u64).to_be_bytes()); h.update(self.networks.as_bytes());
    }
}

/// This type is only imported by the reverse maker/follower owner. The codec marker
/// is mandatory, so a forward record cannot be decoded as a reverse approval.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(in crate::basicswap) struct ReverseMakerApproval {
    reverse_maker_codec: String,
    wallet: [u8; 32],
    approval: [u8; 32],
    terms: ReverseTerms,
    destination: [u8; 20],
    deadline: u64,
}
impl ReverseMakerApproval {
    pub(in crate::basicswap) fn new(wallet: [u8; 32], approval: [u8; 32], terms: &Offer,
        fees: (u64, u64), destination: [u8; 20], deadline: u64) -> Result<Self> {
        let value = Self { reverse_maker_codec:"reverse-maker-follower-v1".into(), wallet,
            approval, terms:ReverseTerms::new(terms, fees.0, fees.1, true)?, destination, deadline };
        value.validate()?; Ok(value)
    }
    pub(in crate::basicswap) fn validate(&self) -> Result<()> {
        self.terms.validate()?;
        // Offers this wallet authors stay full-fill only.
        if self.terms.numbers[5] != self.terms.numbers[3] { return Err(Error("reverse offer approval bounds refused")); }
        if self.reverse_maker_codec != "reverse-maker-follower-v1" || self.wallet == [0;32]
            || self.approval == [0;32] || self.destination == [0;20] || self.deadline == 0 {
            return Err(Error("reverse maker follower approval required"));
        }
        Ok(())
    }
    pub(in crate::basicswap) fn commitment(&self) -> [u8;32] {
        let mut h=Sha256::new(); h.update(b"Smirk/reverse-maker-follower/approval/v1\0");
        h.update(self.wallet); h.update(self.approval); self.terms.commit(&mut h);
        h.update(self.destination); h.update(self.deadline.to_be_bytes()); h.finalize().into()
    }
    pub(in crate::basicswap) fn direction(&self) -> Result<Direction> { let t=self.terms(); Direction::from_offer_ids(t.coin_from,t.coin_to) }
    pub(in crate::basicswap) fn terms(&self) -> Offer { self.terms.offer() }
    pub(in crate::basicswap) fn economics(&self) -> ReverseEconomics { self.terms.economics() }
    pub(in crate::basicswap) fn fees(&self) -> (u64,u64) { (self.terms.fee_from,self.terms.fee_to) }
    pub(in crate::basicswap) fn deadline(&self) -> u64 { self.deadline }
    pub(in crate::basicswap) fn wallet(&self) -> [u8;32] { self.wallet }
    pub(super) fn approval_id(&self)->[u8;32] {self.approval}
    pub(in crate::basicswap) fn destination(&self) -> [u8;20] { self.destination }
}

/// A separate local requester/leader intent, never derived from a peer's offer
/// or from the reverse maker's approval. Its amount commitment stays in offer order.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(in crate::basicswap) struct ReverseRequesterApproval {
    reverse_requester_codec:String,
    wallet: [u8;32], approval: [u8;32], terms: ReverseTerms, deadline:u64,
}
impl ReverseRequesterApproval {
    pub(in crate::basicswap) fn validate(&self)->Result<()> {
        self.terms.validate()?;
        if self.reverse_requester_codec!="reverse-requester-leader-v1" || self.wallet==[0;32]
            || self.approval==[0;32] || self.deadline==0 {return Err(Error("reverse requester approval codec differs"));}
        Ok(())
    }
    pub(in crate::basicswap) fn new(wallet:[u8;32], approval:[u8;32], terms:&Offer,
        fees:(u64,u64), deadline:u64) -> Result<Self> {
        if wallet==[0;32] || approval==[0;32] || deadline==0 {
            return Err(Error("reverse requester leader approval required"));
        }
        Ok(Self {reverse_requester_codec:"reverse-requester-leader-v1".into(),wallet,approval,terms:ReverseTerms::new(terms,fees.0,fees.1,false)?,deadline})
    }
    pub(in crate::basicswap) fn commitment(&self)->[u8;32] {
        let mut h=Sha256::new(); h.update(b"Smirk/reverse-requester-leader/approval/v1\0");
        h.update(self.wallet);h.update(self.approval);self.terms.commit(&mut h);
        h.update(self.deadline.to_be_bytes());h.finalize().into()
    }
    pub(in crate::basicswap) fn direction(&self)->Result<Direction> {let t=self.terms();Direction::from_offer_ids(t.coin_from,t.coin_to)}
    pub(in crate::basicswap) fn terms(&self)->Offer {self.terms.offer()}
    pub(in crate::basicswap) fn economics(&self)->ReverseEconomics {self.terms.economics()}
    pub(in crate::basicswap) fn deadline(&self)->u64 {self.deadline}
    pub(in crate::basicswap) fn wallet(&self)->[u8;32] {self.wallet}
    pub(super) fn approval_id(&self)->[u8;32] {self.approval}
}

use crate::basicswap::{
    messages::{CheckedConnect, CheckedOffer},
    outbox::{CommittedConnection, owned_offer::{CheckedOwnOffer, CommittedResponderConnection}},
    negotiation::{Direction, ExpectedContext},
    protocol_vault::{ImmutableSession, Network, SignerRole},
};

/// Endpoints retain maker/requester transport identity. Economic roles are assigned
/// explicitly only at the reverse handoff, where the maker is the follower.
struct ReverseRoute {
    scope:[u8;32], offer_id:[u8;28], offer_event:[u8;32], request_event:[u8;32], ack_event:[u8;32],
    maker:[u8;33], requester:[u8;33], maker_route:[u8;32], requester_route:[u8;32],
    transcript:[u8;32], deadline:u64, checked_at:u64,
}
fn route_commitment(offer:[u8;32], request:[u8;32], ack:[u8;32], ack_id:[u8;28],
    approval:[u8;32], scope:[u8;32], owner_domain:&[u8])->[u8;32] {
    let mut h=Sha256::new();h.update(owner_domain);
    for b in [offer,request,ack,approval,scope] {h.update(b);}h.update(ack_id);h.finalize().into()
}
pub(in crate::basicswap) struct ReverseResponderRoute { route:ReverseRoute, approval:ReverseMakerApproval, initial:Option<super::reverse_owner_keys::InitialPolicy> }
impl ReverseResponderRoute {
    pub(in crate::basicswap) fn commitment(&self)->[u8;32] {self.route.transcript}
    #[cfg(test)]
    pub(in crate::basicswap) fn test_original_active(self,backend:[u8;32],session:[u8;32],generation:u64)->Result<Self> {
        let policy=super::reverse_owner_keys::InitialPolicy::maker(&self.approval,backend,session,generation)?;
        self.initial_active(policy)
    }

    pub(super) fn initial_active(mut self,policy:super::reverse_owner_keys::InitialPolicy)->Result<Self> {
        policy.check(self.route.scope,self.approval.commitment(),false)?;
        if self.initial.is_some() || policy.cutoff()!=self.approval.deadline() || policy.cutoff()<=self.route.deadline {
            return Err(Error("reverse initial policy lifetime differs"));
        }
        let mut h=Sha256::new();h.update(b"Smirk/reverse-original-active-route/v1\0");
        h.update(self.route.transcript);h.update(policy.commitment());self.route.transcript=h.finalize().into();
        self.initial=Some(policy);Ok(self)
    }

    #[allow(clippy::needless_pass_by_value)] // Consume the original ACK token at the handoff.
    pub(in crate::basicswap) fn from_responder(offer:&CheckedOwnOffer, request:&CheckedConnect,
        ack:CommittedResponderConnection, approval:ReverseMakerApproval, now:u64)->Result<Self> {
        approval.validate()?;
        let o=offer.view();let a=ack.view();let r=&request.connection;
        let terms=approval.terms();
        if &approval!=offer.reverse_approval()? || o.scope!=a.scope || o.approval!=approval.commitment()
            || a.approval!=o.approval || a.offer_event!=o.event_id || a.request_event!=request.event_id
            || a.request_id!=request.id || r.offer_id!=o.id || a.offer_id!=o.id
            || r.recipient!=o.sender || r.requested_key.is_some()
            || request.amounts!=Some((terms.amount_from,terms.amount_to))
            || a.maker!=o.sender || a.taker!=r.sender || a.requested_key!=r.route_key
            || a.maker_route==r.route_key || a.sent<r.sent || now<a.checked_at || now<offer.checked_at()
            || now<r.sent || now>=a.deadline || a.deadline>r.expires || a.deadline>o.deadline {
            return Err(Error("checked reverse responder transcript differs"));
        }
        Ok(Self {route:ReverseRoute {scope:o.scope,offer_id:o.id,offer_event:o.event_id,
            request_event:request.event_id,ack_event:a.event_id,maker:a.maker,requester:a.taker,
            maker_route:a.maker_route,requester_route:r.route_key,deadline:a.deadline,checked_at:now,
            transcript:route_commitment(o.event_id,request.event_id,a.event_id,a.id,o.approval,o.scope,
                b"Smirk/reverse-maker-follower/responder/v1\0")},approval,initial:None})
    }
    pub(in crate::basicswap) fn check_intent(&self,intent:&crate::basicswap::negotiation::AuthenticatedNegotiation,now:u64)->Result<u64> {
        intent.check_binding(&self.expected_intent(*intent.id())?,now)?;
        let crate::basicswap::negotiation::NegotiationPayload::ReverseIntent(i)=intent.payload()
            else {return Err(Error("reverse follower requires authenticated intent"));};
        let terms=self.approval.terms();let r=&self.route;
        if now<r.checked_at || now<intent.sent() || i.protocol_version!=terms.protocol_version || i.offer_id!=r.offer_id
            || i.amount_from!=terms.amount_from || i.amount_to!=terms.amount_to || i.message_nets!="nostr"
            || i.time_valid>terms.time_valid {return Err(Error("reverse follower intent terms differ"));}
        let deadline=r.deadline.min(intent.expires()).min(intent.sent().checked_add(i.time_valid)
            .ok_or(Error("reverse intent clock overflow"))?);
        if now>=deadline {return Err(Error("reverse follower intent expired"));}
        Ok(deadline)
    }
    pub(in crate::basicswap) fn expected_intent(&self,bid:[u8;28])->Result<ExpectedContext> {
        let r=&self.route;Ok(ExpectedContext {scope:r.transcript,direction:self.approval.direction()?,
            offer_id:r.offer_id,bid_id:bid,expected_sender:r.requester,expected_recipient:r.maker,
            expected_route_signer:r.requester_route,deadline:r.deadline})
    }
}

pub(in crate::basicswap) struct ReverseRequesterRoute { route:ReverseRoute, approval:ReverseRequesterApproval, initial:Option<super::reverse_owner_keys::InitialPolicy> }
impl ReverseRequesterRoute {
    #[cfg(test)]
    pub(in crate::basicswap) fn test_original_active(self,backend:[u8;32],session:[u8;32],generation:u64)->Result<Self> {
        let policy=super::reverse_owner_keys::InitialPolicy::requester(&self.approval,backend,session,generation)?;
        self.initial_active(policy)
    }

    pub(super) fn initial_active(mut self,policy:super::reverse_owner_keys::InitialPolicy)->Result<Self> {
        policy.check(self.route.scope,self.approval.commitment(),true)?;
        if self.initial.is_some() || policy.cutoff()!=self.approval.deadline() || policy.cutoff()<=self.route.deadline {
            return Err(Error("reverse initial policy lifetime differs"));
        }
        let mut h=Sha256::new();h.update(b"Smirk/reverse-original-active-route/v1\0");
        h.update(self.route.transcript);h.update(policy.commitment());self.route.transcript=h.finalize().into();
        self.initial=Some(policy);Ok(self)
    }

    pub(in crate::basicswap) fn from_requester(offer:&CheckedOffer, request:&CommittedConnection,
        ack:&CheckedConnect, approval:ReverseRequesterApproval, now:u64)->Result<Self> {
        let r=&request.binding;let a=&ack.connection;let terms=approval.terms();
        if request.offer_event!=offer.event_id || request.terms!=terms || offer.advertisement.terms!=terms
            || r.offer_id!=offer.advertisement.id || r.requested_key.is_some()
            || r.recipient.as_slice()!=offer.advertisement.sender || a.offer_id!=r.offer_id
            || a.sender.as_slice()!=r.recipient || a.recipient.as_slice()!=r.sender
            || a.requested_key!=Some(r.route_key) || ack.amounts.is_some()
            || a.sent>now || r.sent>now || offer.sent>now || a.route_key==r.route_key {
            return Err(Error("checked reverse requester transcript differs"));
        }
        let deadline=approval.deadline().min(offer.advertisement.expires).min(r.deadline).min(a.expires);
        if now>=deadline {return Err(Error("checked reverse requester route expired"));}
        Ok(Self {route:ReverseRoute {scope:request.scope,offer_id:r.offer_id,offer_event:offer.event_id,
            request_event:request.event_id,ack_event:ack.event_id,maker:offer.advertisement.sender,
            requester:r.sender.as_slice().try_into().map_err(|_|Error("reverse requester key length"))?,
            maker_route:a.route_key,requester_route:r.route_key,deadline,checked_at:now,
            transcript:route_commitment(offer.event_id,request.event_id,ack.event_id,ack.id,approval.commitment(),request.scope,
                b"Smirk/reverse-requester-leader/requester/v1\0")},approval,initial:None})
    }
    pub(in crate::basicswap) fn scope(&self)->[u8;32] {self.route.scope}
    pub(in crate::basicswap) fn connection(&self)->[u8;32] {self.route.request_event}
    pub(in crate::basicswap) fn local(&self)->[u8;33] {self.route.requester}
    pub(in crate::basicswap) fn remote(&self)->[u8;33] {self.route.maker}
    pub(in crate::basicswap) fn local_route(&self)->[u8;32] {self.route.requester_route}
    pub(in crate::basicswap) fn remote_route(&self)->[u8;32] {self.route.maker_route}
    pub(in crate::basicswap) fn deadline(&self)->u64 {self.route.deadline}
    pub(in crate::basicswap) fn initial_cutoff(&self)->Option<u64>{self.initial.as_ref().map(super::reverse_owner_keys::InitialPolicy::cutoff)}
    pub(in crate::basicswap) fn initial_generation(&self)->Option<u64>{self.initial.as_ref().map(super::reverse_owner_keys::InitialPolicy::generation)}
    pub(in crate::basicswap) fn checked_at(&self)->u64 {self.route.checked_at}
    pub(in crate::basicswap) fn commitment(&self)->[u8;32] {self.route.transcript}
    pub(in crate::basicswap) fn approval(&self)->[u8;32] {self.approval.commitment()}
    pub(in crate::basicswap) fn intent(&self,sent:u64)->Result<crate::basicswap::negotiation::ReverseIntent> {
        if sent<self.route.checked_at || sent>=self.route.deadline {return Err(Error("reverse intent clock differs"));}
        let t=self.approval.terms();
        let time_valid=(self.route.deadline-sent).min(t.time_valid);
        if time_valid<600 {return Err(Error("reverse intent validity is too short"));}
        Ok(crate::basicswap::negotiation::ReverseIntent {protocol_version:t.protocol_version,offer_id:self.route.offer_id,
            time_valid,amount_from:t.amount_from,amount_to:t.amount_to,message_nets:t.message_nets})
    }
    pub(in crate::basicswap) fn expected_accept(&self,bid:[u8;28])->Result<ExpectedContext> {
        let r=&self.route;Ok(ExpectedContext {scope:r.transcript,direction:self.approval.direction()?,
            offer_id:r.offer_id,bid_id:bid,expected_sender:r.maker,expected_recipient:r.requester,
            expected_route_signer:r.maker_route,deadline:r.deadline})
    }
}

/// Created from the actual authenticated kind-12 frame, not caller-provided IDs.
/// It is consumed by the reverse follower producer and cannot be cloned/replayed.
pub(in crate::basicswap) struct AdmittedReverseFollower {
    pub session:ImmutableSession,
    origin:ReverseResponderRoute,
    negotiation_until:u64,
    admitted_at:u64,
    intent:crate::basicswap::negotiation::AuthenticatedNegotiation,
}
impl AdmittedReverseFollower {
    pub(in crate::basicswap) fn new(origin:ReverseResponderRoute,
        intent:crate::basicswap::negotiation::AuthenticatedNegotiation,now:u64)->Result<Self> {
        let deadline=origin.check_intent(&intent,now)?;let r=&origin.route;
        let mut h=Sha256::new();h.update(b"Smirk/reverse-maker-follower/session/v1\0");
        h.update(r.transcript);h.update(intent.id());
        let session=ImmutableSession::new(origin.approval.wallet(),h.finalize().into(),Network::Mainnet,
            origin.approval.direction()?,SignerRole::Follower,r.offer_id,r.requester,r.maker,
            r.requester_route,r.maker_route,origin.initial.as_ref().map_or(deadline,|p|p.cutoff().min(now.saturating_add(u64::from(super::ACTIVE_BID_MESSAGE_TTL_SECONDS)))))?;
        Ok(Self {session,origin,negotiation_until:deadline,admitted_at:now,intent})
    }
    pub(in crate::basicswap) fn bid_id(&self)->[u8;28] {*self.intent.id()}
    pub(in crate::basicswap) fn economics(&self)->ReverseEconomics {self.origin.approval.economics()}
    pub(in crate::basicswap) fn destination(&self)->[u8;20] {self.origin.approval.destination()}
}

/// A verified kind-13 parent is insufficient alone: the requester must also
/// consume its own exact kind-12 readback token before a leader graph can exist.
pub(in crate::basicswap) struct AdmittedReverseLeader {
    pub session:ImmutableSession,
    pub(super) parent:crate::basicswap::negotiation::AuthenticatedNegotiation,
    pub(super) proof:crate::basicswap::verification::VerifiedNegotiatedDleag,
    own_intent:crate::basicswap::outbox::reverse_requester::CommittedReverseIntent,
    economics:ReverseEconomics,
    destination:[u8;20],
    pub(super) approval:ReverseRequesterApproval,
    pub(super) owner_scope:[u8;32],
    pub(super) offer_event:[u8;32],
    pub(super) request_event:[u8;32],
    pub(super) ack_event:[u8;32],
    pub(super) transcript:[u8;32],
    pub(super) checked_at:u64,
    pub(super) initial_cutoff:Option<u64>,
}
impl AdmittedReverseLeader {
    pub(in crate::basicswap) fn new(origin:&ReverseRequesterRoute,
        own_intent:crate::basicswap::outbox::reverse_requester::CommittedReverseIntent,
        parent:crate::basicswap::negotiation::AuthenticatedNegotiation,
        proof:crate::basicswap::verification::VerifiedNegotiatedDleag,now:u64)->Result<Self> {
        use crate::basicswap::{negotiation::NegotiationPayload,verification::NegotiatedProofRole};
        own_intent.check(origin)?;
        let expected=origin.expected_accept(own_intent.id())?;parent.check_binding(&expected,now)?;
        let NegotiationPayload::ReverseIntentAccept(a)=parent.payload()
            else {return Err(Error("reverse leader requires authenticated intent accept"));};
        let binding=proof.binding();
        let destination:[u8;20]=a.dest_af.as_slice().try_into().map_err(|_|Error("reverse follower destination shape"))?;
        let r=&origin.route;
        if now<r.checked_at || now<parent.sent() || now<proof.checked_at()
            || binding.context!=expected || binding.parent_id!=*parent.id() || binding.subtype!=1
            || proof.role()!=NegotiatedProofRole::Follower || proof.signing_public_key()!=&a.pkaf
            || a.bid_id!=own_intent.id() || destination==[0;20] {
            return Err(Error("reverse leader proof parent differs"));
        }
        super::leader_admission::peer_view_scalar(a.kbvf.expose_view_share())
            .map_err(|_|Error("reverse follower view share refused"))?;
        let deadline=r.deadline.min(own_intent.deadline()).min(parent.expires()).min(proof.valid_until());
        if now>=deadline {return Err(Error("reverse leader handoff expired"));}
        let mut h=Sha256::new();h.update(b"Smirk/reverse-requester-leader/session/v1\0");
        h.update(r.transcript);h.update(own_intent.id());h.update(parent.id());h.update(proof.proof_sha256());
        let session=ImmutableSession::new(origin.approval.wallet(),h.finalize().into(),Network::Mainnet,
            origin.approval.direction()?,SignerRole::Leader,r.offer_id,r.requester,r.maker,
            r.requester_route,r.maker_route,deadline)?;
        Ok(Self {session,parent,proof,own_intent,economics:origin.approval.economics(),destination,
            approval:origin.approval.clone(),owner_scope:r.scope,offer_event:r.offer_event,request_event:r.request_event,
            ack_event:r.ack_event,transcript:r.transcript,checked_at:now,initial_cutoff:origin.initial_cutoff()})
    }
    pub(in crate::basicswap) fn economics(&self)->ReverseEconomics {self.economics}
    pub(in crate::basicswap) fn destination(&self)->[u8;20] {self.destination}
    pub(in crate::basicswap) fn bid_id(&self)->[u8;28] {self.own_intent.id()}
}

fn namespace(wallet:[u8;32],approval:[u8;32],backend:[u8;32],domain:&[u8],direction:Direction)->Result<[u8;32]> {
    if backend==[0;32] {return Err(Error("reverse owner backend identity missing"));}
    let mut h=Sha256::new();h.update(domain);h.update(wallet);h.update(approval);h.update(backend);if direction!=Direction::WowForLtc {h.update(b"Smirk/native-pair/v1\0");h.update([direction.tag()]);}Ok(h.finalize().into())
}
impl ReverseMakerApproval {
    pub(in crate::basicswap) fn namespace(&self,backend:[u8;32])->Result<[u8;32]> {
        namespace(self.wallet,self.commitment(),backend,b"Smirk/reverse-maker-follower/namespace/v1\0",self.direction()?)
    }
    pub(in crate::basicswap) fn protector(&self,root:&[u8;32],backend:[u8;32])->Result<zeroize::Zeroizing<[u8;32]>> {
        Ok(super::owner_keys::hkdf(root,&self.namespace(backend)?,b"Smirk/reverse-maker-follower/outbox-protector/v1\0"))
    }
}
impl ReverseRequesterApproval {
    pub(in crate::basicswap) fn namespace(&self,backend:[u8;32])->Result<[u8;32]> {
        namespace(self.wallet,self.commitment(),backend,b"Smirk/reverse-requester-leader/namespace/v1\0",self.direction()?)
    }
    pub(in crate::basicswap) fn protector(&self,root:&[u8;32],backend:[u8;32])->Result<zeroize::Zeroizing<[u8;32]>> {
        Ok(super::owner_keys::hkdf(root,&self.namespace(backend)?,b"Smirk/reverse-requester-leader/outbox-protector/v1\0"))
    }
}

impl ReverseResponderRoute {
    pub(in crate::basicswap) fn check_generation(&self,generation:u64)->Result<()> {
        if self.initial.as_ref().is_some_and(|p|p.generation()!=generation) {return Err(Error("reverse initial owner generation differs"));}Ok(())
    }
    #[allow(clippy::too_many_arguments)] // Compare every fixed retained transcript field.
    pub(in crate::basicswap) fn check_owner(&self,scope:[u8;32],approval:[u8;32],offer:[u8;28],
        offer_event:[u8;32],request:[u8;32],ack:[u8;32],maker:[u8;33],requester:&[u8],
        maker_route:[u8;32],requester_route:[u8;32],deadline:u64,now:u64)->Result<()> {
        let r=&self.route;
        if scope!=r.scope || approval!=self.approval.commitment() || offer!=r.offer_id
            || offer_event!=r.offer_event || request!=r.request_event || ack!=r.ack_event
            || maker!=r.maker || requester!=r.requester || maker_route!=r.maker_route
            || requester_route!=r.requester_route || deadline!=r.deadline || now<r.checked_at || now>=r.deadline {
            return Err(Error("reverse responder pin associations differ"));
        }
        Ok(())
    }
}

impl AdmittedReverseFollower {
    pub(in crate::basicswap) fn is_initial_active(&self)->bool {self.origin.initial.is_some()}
    pub(super) fn initial(&self)->Option<&super::reverse_owner_keys::InitialPolicy> {self.origin.initial.as_ref()}
    pub(super) fn approval_id(&self)->[u8;32] {self.origin.approval.approval_id()}
    pub(super) fn retained_approval(&self)->ReverseMakerApproval {self.origin.approval.clone()}
    pub(super) fn admission_transcript(&self)->[u8;32] {self.origin.route.transcript}
    pub(in crate::basicswap) fn negotiation_deadline(&self)->u64 {self.negotiation_until}
    pub(super) fn scope(&self)->[u8;32] {self.origin.route.scope}
    pub(super) fn connection(&self)->[u8;32] {self.origin.route.ack_event}
    pub(super) fn offer_event(&self)->[u8;32] {self.origin.route.offer_event}
    pub(super) fn checked_at(&self)->u64 {self.admitted_at}
    pub(super) fn route_checked_at(&self)->u64 {self.origin.route.checked_at}
    pub(super) fn terms(&self)->Offer {self.origin.approval.terms()}
    pub(super) fn approval_commitment(&self)->[u8;32] {self.origin.approval.commitment()}
}

#[cfg(test)]
mod minimum_bid_tests {
    use super::*;
    fn offer(from: u64, to: u64, amount_from: u64, amount_to: u64, min_bid_amount: u64) -> Offer {
        Offer { protocol_version: 8, coin_from: from, coin_to: to, amount_from, amount_to, min_bid_amount, time_valid: 3600,
            lock_type: 2, lock_value: 172800, swap_type: 5, message_nets: "nostr".into() }
    }
    fn requester(t: &Offer) -> Result<ReverseRequesterApproval> { ReverseRequesterApproval::new([7; 32], [8; 32], t, (260_000_000, 1000), 5000) }
    fn maker(t: &Offer) -> Result<ReverseMakerApproval> { ReverseMakerApproval::new([1; 32], [2; 32], t, (260_000_000, 1000), [5; 20], 5000) }

    #[test]
    fn requester_takes_a_peer_offer_whose_minimum_bid_is_below_its_amount_as_a_full_fill() {
        // 0.5 WOW for 0.005 LTC with the stock form's 0.001 default minimum bid.
        let stock = offer(9, 3, 50_000_000_000, 500_000, 100_000_000);
        let approval = requester(&stock).unwrap();
        approval.validate().unwrap();
        assert_eq!(approval.terms.offer().amount_from, 50_000_000_000);
        assert_eq!(approval.terms.economics().wow_amount, 50_000_000_000);
        assert_eq!(approval.terms.economics().ltc_amount, 500_000);
        for minimum in [1, 49_999_999_999, 50_000_000_000] { assert!(requester(&offer(9, 3, 50_000_000_000, 500_000, minimum)).is_ok()); }
        for minimum in [0, 50_000_000_001] { assert!(requester(&offer(9, 3, 50_000_000_000, 500_000, minimum)).is_err()); }
    }
    #[test]
    fn an_offer_this_wallet_authors_stays_full_fill_only() {
        assert!(maker(&offer(9, 3, 50_000_000_000, 500_000, 50_000_000_000)).is_ok());
        assert!(maker(&offer(9, 3, 50_000_000_000, 500_000, 100_000_000)).is_err());
        // A saved maker approval is re-validated on restore and must not pass with a lower minimum either.
        let mut saved = maker(&offer(9, 3, 50_000_000_000, 500_000, 50_000_000_000)).unwrap();
        saved.terms.numbers[5] = 100_000_000;
        assert!(saved.validate().is_err());
    }
    #[test]
    fn new_approvals_use_each_coins_floor_and_saved_ones_keep_the_decode_bound() {
        // 0.0005 XMR is under the 0.001 XMR stock floor; the same atoms are 0.005 WOW and pass.
        assert!(requester(&offer(6, 2, 500_000_000, 500_000, 500_000_000)).is_err());
        assert!(requester(&offer(6, 2, 1_000_000_000, 500_000, 1_000_000_000)).is_err());
        assert!(requester(&offer(6, 2, 1_000_000_001, 500_000, 1_000_000_001)).is_ok());
        assert!(requester(&offer(9, 3, 500_000_000, 500_000, 500_000_000)).is_ok());
        assert!(requester(&offer(9, 3, 100_000_000, 500_000, 100_000_000)).is_err());
        assert!(requester(&offer(9, 3, 50_000_000_000, 100_000, 50_000_000_000)).is_err());
        // An approval saved by an earlier build stays readable for recovery.
        let mut saved = requester(&offer(6, 2, 1_000_000_001, 500_000, 1_000_000_001)).unwrap();
        saved.terms.numbers[3] = 500_000_000; saved.terms.numbers[5] = 500_000_000;
        assert!(saved.validate().is_ok());
    }
}
