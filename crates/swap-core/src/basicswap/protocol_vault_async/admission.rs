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
pub(in crate::basicswap) struct AdmittedPreBid {
    pub(in crate::basicswap) session: ImmutableSession,
    pub(in crate::basicswap) route: FrozenProtocolRoute,
    pub(in crate::basicswap) offer_event: [u8; 32],
    pub(in crate::basicswap) terms: Offer,
    pub(in crate::basicswap) destination: [u8; 20],
    pub(in crate::basicswap) checked_at: u64,
    active: Option<ActiveFollowerPolicy>,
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
            Direction::LtcForWow,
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
        })
    }
    pub(super) fn negotiation_deadline(&self)->u64 {self.route.deadline}
    pub(in crate::basicswap) fn active_policy(&self)->Option<&ActiveFollowerPolicy> {self.active.as_ref()}
}


/// Authenticated capsule data only. It cannot create a fresh LocalTradeIntent.
#[cfg(feature="basicswap-owned-follower-recovery")]
#[derive(serde::Serialize,serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RecoveryAdmission {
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
        let out=Self{wallet,scope:r.scope,connection:r.connection,local:r.local.to_vec(),remote:r.remote.to_vec(),
            local_route:r.local_route,remote_route:r.remote_route,short_until:r.deadline,transcript:r.transcript,
            offer:r.offer_id,offer_event:r.offer_event,intent:r.intent,route_checked:r.checked_at,checked:a.checked_at,
            destination:a.destination,terms:[t.protocol_version,t.coin_from,t.coin_to,t.amount_from,t.amount_to,
                t.min_bid_amount,t.time_valid,t.lock_type,t.lock_value,t.swap_type,0],nets:t.message_nets.clone(),
            policy:p.policy,approval:p.approval,source_session:p.source_session,generation:p.generation,
            source_cutoff:p.source_cutoff,until:p.until,fees:p.fees,refund:p.refund_binding.get().ok_or(Error("original refund is not bound"))?,backend,offer_digest};
        if out.restore()?.session!=a.session{return Err(Error("original recovery session differs"));}Ok(out)
    }
    pub(super) fn restore(&self)->Result<AdmittedPreBid>{
        let x=self.terms;
        let terms=Offer{protocol_version:x[0],coin_from:x[1],coin_to:x[2],amount_from:x[3],amount_to:x[4],
            min_bid_amount:x[5],time_valid:x[6],lock_type:x[7],lock_value:x[8],swap_type:x[9],message_nets:self.nets.clone()};
        if x[10]!=0 || x[0]!=7 || x[1]!=3 || x[2]!=9 || x[9]!=5 || x[7]!=2 || self.nets!="nostr"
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
        let session=ImmutableSession::new(self.wallet,self.transcript,Network::Mainnet,Direction::LtcForWow,SignerRole::Follower,
            self.offer,route.remote,route.local,self.remote_route,self.local_route,self.until)?;
        Ok(AdmittedPreBid{session,route,offer_event:self.offer_event,terms,destination:self.destination,checked_at:self.checked,
            active:Some(ActiveFollowerPolicy{policy:self.policy,intent:self.intent,approval:self.approval,source_session:self.source_session,
                generation:self.generation,source_cutoff:self.source_cutoff,until:self.until,fees:self.fees,refund_binding:std::cell::Cell::new(Some(self.refund))})})
    }
}
