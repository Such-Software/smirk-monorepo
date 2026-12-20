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
    active: Option<InitialActiveFollowerPolicy>,
}
impl LocalTradeIntent {
    fn prototype_commitment(&self) -> [u8; 32] {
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

    pub(in crate::basicswap) fn commitment(&self) -> [u8; 32] {
        let original = self.prototype_commitment();
        match &self.active {
            None => original,
            Some(policy) => {
                let mut h = Sha256::new();
                h.update(b"Smirk/native-follower/initial-active-intent/v1\0");
                h.update(original);
                h.update(policy.commitment);
                h.finalize().into()
            }
        }
    }
    pub(super) fn initial_active(self, backend: [u8;32], session: [u8;32], generation: u64,
        offer: [u8;32], fees: (u64,u64)) -> Result<Self> {
        let policy = InitialActiveFollowerPolicy::new(&self, backend, session, generation, offer, fees)?;
        Ok(Self {active: Some(policy), ..self})
    }
    pub(super) fn active_policy_commitment(&self) -> Option<[u8;32]> {
        self.active.as_ref().map(|p|p.commitment)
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
            || !direction.utxo_first()
            || direction != Direction::from_offer_ids(terms.coin_from, terms.coin_to)?
            || (!direction.pair().is_legacy() && terms.protocol_version != 8)
            || wallet == [0; 32]
            || approval == [0; 32]
            || destination == [0; 20]
            || !matches!(terms.protocol_version, 7 | 8)
            || terms.swap_type != 5
            || terms.amount_from <= direction.pair().utxo.min_offer_atoms()
            || terms.amount_to <= direction.pair().privacy.min_offer_atoms()
            // Full-fill only: the bid is the whole offer, which any minimum at or below it admits.
            || terms.min_bid_amount == 0
            || terms.min_bid_amount > terms.amount_from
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
            active: None,
        })
    }
}

/// Consumed with the original intent; no serialized row or copied deadline creates it.
struct InitialActiveFollowerPolicy {
    commitment: [u8;32],
    original_intent: [u8;32],
    approval: [u8;32],
    source_session: [u8;32],
    generation: u64,
    cutoff: u64,
    fees: (u64, u64),
}
impl InitialActiveFollowerPolicy {
    fn new(intent:&LocalTradeIntent,backend:[u8;32],session:[u8;32],generation:u64,
        offer:[u8;32],fees:(u64,u64))->Result<Self> {
        if intent.active.is_some() || backend==[0;32] || session==[0;32] || generation==0
            || offer==[0;32] || fees.0==0 || fees.1==0 {return Err(Error("initial active follower identity differs"));}
        crate::basicswap::ltc_graph::FeeRate::for_new_swap(fees.0, intent.terms.amount_from)?;
        let original_intent=intent.prototype_commitment();
        let mut h=Sha256::new();h.update(b"Smirk/native-follower/initial-active-policy/v1\0");
        for bytes in [original_intent,backend,session,offer] {h.update(bytes);}
        for value in [generation,intent.deadline,fees.0,fees.1] {h.update(value.to_be_bytes());}
        Ok(Self {commitment:h.finalize().into(),original_intent,approval:intent.approval,
            source_session:session,generation,cutoff:intent.deadline,fees})
    }
}
/// Frozen private policy provenance; it is never reconstructed from a checkpoint.
pub(in crate::basicswap) struct ActiveFollowerPolicy {
    policy: [u8;32],
    intent: [u8;32],
    approval: [u8;32],
    source_session: [u8;32],
    generation: u64,
    source_cutoff: u64,
    until: u64,
    fees: (u64, u64),
    refund_binding: std::cell::Cell<Option<[u8;32]>>,
}
impl ActiveFollowerPolicy {
    pub(super) fn bind_first_refund(&self,binding:[u8;32])->Result<()> {
        if binding==[0;32] || self.refund_binding.get().is_some() {return Err(Error("original active refund already bound"));}
        self.refund_binding.set(Some(binding));Ok(())
    }
    pub(super) fn matches_refund(&self,binding:[u8;32])->bool {self.refund_binding.get()==Some(binding)}
    pub(super) fn commitment(&self)->[u8;32] {self.policy}
    pub(super) fn approval(&self)->[u8;32] {self.approval}
    pub(super) fn fees(&self)->(u64,u64) {self.fees}
    pub(super) fn source_cutoff(&self)->u64 {self.source_cutoff}
    pub(in crate::basicswap) fn until(&self)->u64 {self.until}
    pub(super) fn binding(&self)->[u8;32] {
        let mut h=Sha256::new();h.update(b"Smirk/native-follower/admitted-active-policy/v1\0");
        for bytes in [self.policy,self.intent,self.approval,self.source_session] {h.update(bytes);}
        for n in [self.generation,self.source_cutoff,self.until] {h.update(n.to_be_bytes());}
        h.finalize().into()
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
#[cfg(feature="basicswap-owned-reverse")]
enum ReverseOrigin {
    Original(Box<super::reverse_admission::AdmittedReverseFollower>),
    // Constructed only from the authenticated recovery admission below. It has
    // no received-message capability and cannot authorize original production.
    Retained {bid:[u8;28],economics:super::reverse_admission::ReverseEconomics},
}
#[cfg(feature="basicswap-owned-reverse")]
impl ReverseOrigin {
    fn bid_id(&self)->[u8;28] {match self {Self::Original(o)=>o.bid_id(),Self::Retained{bid,..}=>*bid}}
    fn economics(&self)->super::reverse_admission::ReverseEconomics {match self {Self::Original(o)=>o.economics(),Self::Retained{economics,..}=>*economics}}
}
pub(in crate::basicswap) struct AdmittedPreBid {
    pub(in crate::basicswap) session: ImmutableSession,
    pub(in crate::basicswap) route: FrozenProtocolRoute,
    pub(in crate::basicswap) offer_event: [u8; 32],
    pub(in crate::basicswap) terms: Offer,
    pub(in crate::basicswap) destination: [u8; 20],
    pub(in crate::basicswap) checked_at: u64,
    active: Option<ActiveFollowerPolicy>,
    #[cfg(feature = "basicswap-owned-reverse")]
    reverse_origin: Option<ReverseOrigin>,
}
impl AdmittedPreBid {
    pub(in crate::basicswap) fn chain_pair(&self) -> crate::basicswap::chain_pair::ChainPair { self.session.direction.pair() }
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

        let active = match intent.active.as_ref() {
            None => None,
            Some(policy) => {
                if policy.original_intent!=intent.prototype_commitment() || policy.cutoff!=intent.deadline {
                    return Err(Error("initial active follower policy differs"));
                }
                let until=policy.cutoff.min(now.checked_add(u64::from(super::ACTIVE_BID_MESSAGE_TTL_SECONDS))
                    .ok_or(Error("initial active follower clock overflow"))?);
                if until<=route.deadline {return Err(Error("initial active follower cutoff is not later"));}
                Some(ActiveFollowerPolicy {policy:policy.commitment,intent:intent.commitment(),approval:policy.approval,
                    source_session:policy.source_session,generation:policy.generation,source_cutoff:policy.cutoff,until,fees:policy.fees,refund_binding:std::cell::Cell::new(None)})
            }
        };
        let session = ImmutableSession::new(
            intent.wallet,
            route.transcript,
            Network::Mainnet,
            Direction::from_offer_ids(intent.terms.coin_from, intent.terms.coin_to)?,
            SignerRole::Follower,
            offer.advertisement.id,
            route.remote,
            route.local,
            route.remote_route,
            route.local_route,
            active.as_ref().map_or(route.deadline, ActiveFollowerPolicy::until),
        )?;
        Ok(Self {
            session,
            route,
            offer_event: offer.event_id,
            terms: intent.terms,
            destination: intent.destination,
            checked_at: now,
            active,
            #[cfg(feature = "basicswap-owned-reverse")]
            reverse_origin: None,
        })
    }
    #[cfg(feature = "basicswap-owned-reverse")]
    pub(in crate::basicswap) fn from_reverse(origin:super::reverse_admission::AdmittedReverseFollower)->Self {
        let route=FrozenProtocolRoute {connection:origin.connection(),scope:origin.scope(),
            local:origin.session.follower_messaging,remote:origin.session.leader_messaging,
            local_route:origin.session.follower_route,remote_route:origin.session.leader_route,
            deadline:origin.negotiation_deadline(),transcript:origin.session.scope,
            offer_id:origin.session.offer_id,offer_event:origin.offer_event(),
            intent:origin.approval_commitment(),checked_at:origin.route_checked_at()};
        let active=origin.initial().map(|p|ActiveFollowerPolicy {policy:p.commitment(),intent:origin.approval_commitment(),
            approval:origin.approval_id(),source_session:p.session(),generation:p.generation(),source_cutoff:p.cutoff(),
            until:origin.session.deadline,fees:p.fees(),refund_binding:std::cell::Cell::new(None)});
        Self {session:origin.session.clone(),route,offer_event:origin.offer_event(),terms:origin.terms(),
            destination:origin.destination(),checked_at:origin.checked_at(),active,reverse_origin:Some(ReverseOrigin::Original(Box::new(origin)))}
    }
    pub(in crate::basicswap) fn reverse_bid(&self)->Option<[u8;28]> {
        #[cfg(feature = "basicswap-owned-reverse")]
        if let Some(origin)=&self.reverse_origin {return Some(origin.bid_id());}
        let _=self;
        None
    }
    pub(super) fn script_amount(&self)->u64 {
        #[cfg(feature = "basicswap-owned-reverse")]
        if let Some(origin)=&self.reverse_origin {return origin.economics().ltc_amount;}
        self.terms.amount_from
    }
    pub(super) fn scriptless_amount(&self)->u64 {
        #[cfg(feature = "basicswap-owned-reverse")]
        if let Some(origin)=&self.reverse_origin {return origin.economics().wow_amount;}
        self.terms.amount_to
    }
    pub(super) fn negotiation_deadline(&self)->u64 {self.route.deadline}
    pub(in crate::basicswap) fn active_policy(&self)->Option<&ActiveFollowerPolicy> {self.active.as_ref()}
    #[cfg(feature="basicswap-owned-reverse")]
    pub(in crate::basicswap) fn reverse_owner_approval(&self)->Option<[u8;32]> {self.reverse_origin.as_ref().map(|_|self.route.intent)}
    #[cfg(feature="basicswap-owned-reverse")]
    pub(super) fn original_reverse(&self)->Result<&super::reverse_admission::AdmittedReverseFollower> {
        match &self.reverse_origin {Some(ReverseOrigin::Original(origin))=>Ok(origin),
            _=>Err(Error("original reverse follower handoff required"))}
    }
}


/// Authenticated capsule data only. It cannot create a fresh LocalTradeIntent.
#[cfg(feature="basicswap-owned-follower-recovery")]
#[derive(serde::Serialize,serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RecoveryAdmission {
    #[cfg(feature="basicswap-owned-reverse")]
    #[serde(default,skip_serializing_if="Option::is_none")]
    reverse:Option<ReverseHistory>,
    wallet:[u8;32], scope:[u8;32], connection:[u8;32],
    local:Vec<u8>, remote:Vec<u8>, local_route:[u8;32], remote_route:[u8;32],
    short_until:u64, transcript:[u8;32], offer:[u8;28], offer_event:[u8;32],
    intent:[u8;32], route_checked:u64, checked:u64, destination:[u8;20],
    terms:[u64;11], nets:String,
    policy:[u8;32], approval:[u8;32], source_session:[u8;32], generation:u64,
    source_cutoff:u64, until:u64, fees:(u64,u64), refund:[u8;32], backend:[u8;32], offer_digest:[u8;32],
}
#[cfg(feature="basicswap-owned-follower-recovery")]
impl RecoveryAdmission {
    pub(super) fn wallet(&self)->[u8;32]{self.wallet}
    pub(super) fn capture(a:&AdmittedPreBid,wallet:[u8;32],backend:[u8;32],offer_digest:[u8;32])->Result<Self>{
        let p=a.active_policy().ok_or(Error("recovery requires original active follower"))?;
        let r=&a.route;let t=&a.terms;
        let out=Self{
            #[cfg(feature="basicswap-owned-reverse")] reverse:match &a.reverse_origin {
                None=>None,Some(ReverseOrigin::Original(o))=>Some(ReverseHistory {codec:"reverse-maker-follower-history-v1".into(),
                    approval:o.retained_approval(),bid:o.bid_id(),admission_transcript:o.admission_transcript()}),
                Some(ReverseOrigin::Retained{..})=>return Err(Error("historical reverse admission cannot reissue original recovery")),
            },
            wallet,scope:r.scope,connection:r.connection,local:r.local.to_vec(),remote:r.remote.to_vec(),
            local_route:r.local_route,remote_route:r.remote_route,short_until:r.deadline,transcript:r.transcript,
            offer:r.offer_id,offer_event:r.offer_event,intent:r.intent,route_checked:r.checked_at,checked:a.checked_at,
            destination:a.destination,terms:[t.protocol_version,t.coin_from,t.coin_to,t.amount_from,t.amount_to,
                t.min_bid_amount,t.time_valid,t.lock_type,t.lock_value,t.swap_type,0],nets:t.message_nets.clone(),
            policy:p.policy,approval:p.approval,source_session:p.source_session,generation:p.generation,
            source_cutoff:p.source_cutoff,until:p.until,fees:p.fees,refund:p.refund_binding.get().ok_or(Error("original refund is not bound"))?,backend,offer_digest};
        if out.restore()?.session!=a.session{return Err(Error("original recovery session differs"));}Ok(out)
    }
    pub(super) fn restore(&self)->Result<AdmittedPreBid>{
        #[cfg(feature="basicswap-owned-reverse")]
        if self.reverse.is_some() {return self.restore_reverse();}
        let x=self.terms;
        let terms=Offer{protocol_version:x[0],coin_from:x[1],coin_to:x[2],amount_from:x[3],amount_to:x[4],
            min_bid_amount:x[5],time_valid:x[6],lock_type:x[7],lock_value:x[8],swap_type:x[9],message_nets:self.nets.clone()};
        let direction=Direction::from_offer_ids(x[1],x[2])?;
        if x[10]!=0 || !matches!(x[0],7|8) || !direction.utxo_first() || (!direction.pair().is_legacy() && x[0]!=8) || x[9]!=5 || x[7]!=2 || self.nets!="nostr"
            || self.wallet==[0;32] || self.approval==[0;32] || self.backend==[0;32] || self.source_session==[0;32]
            || self.generation==0 || self.fees.0==0 || self.fees.1==0 || self.destination==[0;20]
            || self.checked>=self.short_until || self.route_checked>self.checked || self.short_until>=self.until
            || self.until!=self.source_cutoff.min(self.checked.checked_add(u64::from(super::ACTIVE_BID_MESSAGE_TTL_SECONDS)).ok_or(Error("recovery cutoff overflow"))?)
            || self.refund==[0;32] || self.offer_event==[0;32] || self.connection==[0;32] {return Err(Error("recovery original admission differs"));}
        let mut h=Sha256::new();h.update(b"Smirk/native-follower/local-approval/v1\0");
        for v in [self.wallet,self.approval]{h.update(v);}h.update(self.destination);h.update(self.source_cutoff.to_be_bytes());
        for n in x[..10].iter().copied().chain([self.nets.len() as u64]){h.update(n.to_be_bytes());}h.update(self.nets.as_bytes());
        let prototype:[u8;32]=h.finalize().into();let mut h=Sha256::new();h.update(b"Smirk/native-follower/initial-active-policy/v1\0");
        for v in [prototype,self.backend,self.source_session,self.offer_digest]{h.update(v);}
        for n in [self.generation,self.source_cutoff,self.fees.0,self.fees.1]{h.update(n.to_be_bytes());}
        if <[u8;32]>::from(h.finalize())!=self.policy{return Err(Error("recovery active policy differs"));}
        let mut h=Sha256::new();h.update(b"Smirk/native-follower/initial-active-intent/v1\0");h.update(prototype);h.update(self.policy);
        if <[u8;32]>::from(h.finalize())!=self.intent{return Err(Error("recovery original intent differs"));}
        let route=FrozenProtocolRoute{connection:self.connection,scope:self.scope,local:self.local.as_slice().try_into().map_err(|_|Error("recovery local key shape"))?,
            remote:self.remote.as_slice().try_into().map_err(|_|Error("recovery remote key shape"))?,local_route:self.local_route,remote_route:self.remote_route,
            deadline:self.short_until,transcript:self.transcript,offer_id:self.offer,offer_event:self.offer_event,intent:self.intent,checked_at:self.route_checked};
        let session=ImmutableSession::new(self.wallet,self.transcript,Network::Mainnet,direction,SignerRole::Follower,
            self.offer,route.remote,route.local,self.remote_route,self.local_route,self.until)?;
        Ok(AdmittedPreBid{session,route,offer_event:self.offer_event,terms,destination:self.destination,checked_at:self.checked,
            #[cfg(feature = "basicswap-owned-reverse")] reverse_origin:None,
            active:Some(ActiveFollowerPolicy{policy:self.policy,intent:self.intent,approval:self.approval,source_session:self.source_session,
                generation:self.generation,source_cutoff:self.source_cutoff,until:self.until,fees:self.fees,refund_binding:std::cell::Cell::new(Some(self.refund))})})
    }
}

#[cfg(all(feature="basicswap-owned-follower-recovery",feature="basicswap-owned-reverse"))]
#[derive(serde::Serialize,serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ReverseHistory {
    codec:String,approval:super::reverse_admission::ReverseMakerApproval,bid:[u8;28],admission_transcript:[u8;32],
}
#[cfg(all(feature="basicswap-owned-follower-recovery",feature="basicswap-owned-reverse"))]
impl RecoveryAdmission {
    fn restore_reverse(&self)->Result<AdmittedPreBid> {
        let r=self.reverse.as_ref().ok_or(Error("reverse history missing"))?;r.approval.validate()?;
        let t=r.approval.terms();let x=self.terms;
        let policy=super::reverse_owner_keys::InitialPolicy::maker(&r.approval,self.backend,self.source_session,self.generation)?;
        let mut transcript=Sha256::new();transcript.update(b"Smirk/reverse-maker-follower/session/v1\0");
        transcript.update(r.admission_transcript);transcript.update(r.bid);
        if r.codec!="reverse-maker-follower-history-v1" || r.bid==[0;28] || r.admission_transcript==[0;32]
            || self.wallet!=r.approval.wallet() || self.approval!=r.approval.approval_id()
            || self.scope!=r.approval.namespace(self.backend)? || self.destination!=r.approval.destination()
            || self.source_cutoff!=r.approval.deadline() || self.intent!=r.approval.commitment()
            || self.policy!=policy.commitment() || self.fees!=policy.fees() || self.refund==[0;32]
            || self.offer_event==[0;32] || self.connection==[0;32] || self.checked>=self.short_until || self.route_checked>self.checked
            || self.short_until>=self.until || self.until!=self.source_cutoff.min(self.checked.checked_add(u64::from(super::ACTIVE_BID_MESSAGE_TTL_SECONDS)).ok_or(Error("reverse recovery cutoff overflow"))?)
            || self.transcript!=<[u8;32]>::from(transcript.finalize())
            || self.nets!=t.message_nets || x!=[t.protocol_version,t.coin_from,t.coin_to,t.amount_from,t.amount_to,t.min_bid_amount,t.time_valid,t.lock_type,t.lock_value,t.swap_type,0] {
            return Err(Error("reverse original recovery admission differs"));
        }
        let route=FrozenProtocolRoute {connection:self.connection,scope:self.scope,
            local:self.local.as_slice().try_into().map_err(|_|Error("reverse recovery local key shape"))?,
            remote:self.remote.as_slice().try_into().map_err(|_|Error("reverse recovery remote key shape"))?,local_route:self.local_route,remote_route:self.remote_route,
            deadline:self.short_until,transcript:self.transcript,offer_id:self.offer,offer_event:self.offer_event,intent:self.intent,checked_at:self.route_checked};
        let session=ImmutableSession::new(self.wallet,self.transcript,Network::Mainnet,Direction::from_offer_ids(self.terms[1],self.terms[2])?,SignerRole::Follower,
            self.offer,route.remote,route.local,self.remote_route,self.local_route,self.until)?;
        Ok(AdmittedPreBid {session,route,offer_event:self.offer_event,terms:t,destination:self.destination,checked_at:self.checked,
            reverse_origin:Some(ReverseOrigin::Retained {bid:r.bid,economics:r.approval.economics()}),
            active:Some(ActiveFollowerPolicy {policy:self.policy,intent:self.intent,approval:self.approval,source_session:self.source_session,
                generation:self.generation,source_cutoff:self.source_cutoff,until:self.until,fees:self.fees,refund_binding:std::cell::Cell::new(Some(self.refund))})})
    }
    pub(super) fn reverse_descriptor(&self)->Result<Option<super::reverse_owner_keys::Descriptor>> {
        self.restore()?;
        self.reverse.as_ref().map(|r|super::reverse_owner_keys::Descriptor::maker(&r.approval,self.backend)).transpose()
    }
}


#[cfg(all(test,feature="basicswap-owned-reverse",feature="basicswap-owned-follower-recovery"))]
#[test]
fn delayed_reverse_admission_restores_actual_receive_time_without_moving_original_cutoff() {
    let (original,_)=crate::basicswap::outbox::owned_offer::tests::reverse_tests::actual_reverse_owner_handoff(150,300000);
    assert_eq!(original.checked_at,150);
    assert_eq!(original.session.deadline,150+u64::from(super::ACTIVE_BID_MESSAGE_TTL_SECONDS));
    assert!(original.route.deadline<original.session.deadline);
    // This lower-level serialization property uses a fixed refund commitment.
    // The full encrypted graph test separately proves actual MSG3 readback.
    original.active_policy().unwrap().refund_binding.set(Some([80;32]));
    let saved=RecoveryAdmission::capture(&original,[1;32],[20;32],[88;32]).unwrap();
    assert_eq!(saved.source_cutoff,300000);assert_eq!(saved.route_checked,100);
    let restored=saved.restore().unwrap();assert_eq!(restored.session,original.session);
    let mut value=serde_json::to_value(&saved).unwrap();value["checked"]=100.into();
    let changed:RecoveryAdmission=serde_json::from_value(value).unwrap();assert!(changed.restore().is_err());
}

#[cfg(test)]
mod follower_minimum_bid_tests {
    use super::*;
    fn intent(from: u64, to: u64, amount_from: u64, amount_to: u64, min_bid_amount: u64) -> Result<LocalTradeIntent> {
        let terms = Offer { protocol_version: 8, coin_from: from, coin_to: to, amount_from, amount_to, min_bid_amount, time_valid: 3600,
            lock_type: 2, lock_value: 172800, swap_type: 5, message_nets: "nostr".into() };
        LocalTradeIntent::new([1; 32], [2; 32], terms, [5; 20], 5000, SignerRole::Follower, Direction::from_offer_ids(from, to)?)
    }
    #[test]
    fn a_stock_offer_with_minimum_bid_0_001_and_amount_0_005_is_taken_whole() {
        let taken = intent(3, 9, 500_000, 25_000_000_000_000, 100_000).unwrap();
        // The approval binds the offer's own terms: the bid is the full 0.005 LTC, never the minimum.
        assert_eq!(taken.terms.amount_from, 500_000);
        assert_eq!(taken.terms.min_bid_amount, 100_000);
        assert_ne!(taken.commitment(), intent(3, 9, 500_000, 25_000_000_000_000, 500_000).unwrap().commitment());
        assert!(intent(3, 9, 500_000, 25_000_000_000_000, 500_000).is_ok());
    }
    #[test]
    fn a_minimum_bid_of_zero_or_above_the_amount_is_refused() {
        assert!(intent(3, 9, 500_000, 25_000_000_000_000, 500_001).is_err());
        assert!(intent(3, 9, 500_000, 25_000_000_000_000, 0).is_err());
    }
    #[test]
    fn each_coin_uses_its_own_stock_floor() {
        assert!(intent(3, 9, 100_000, 25_000_000_000_000, 100_000).is_err());
        assert!(intent(3, 9, 500_000, 100_000_000, 100_000).is_err());
        assert!(intent(2, 6, 500_000, 500_000_000, 100_000).is_err());
        assert!(intent(2, 6, 500_000, 1_000_000_000, 100_000).is_err());
        assert!(intent(2, 6, 500_000, 1_000_000_001, 100_000).is_ok());
    }
}
