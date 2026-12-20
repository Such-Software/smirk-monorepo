//! Same original ordinary requester through V2 and V4. No funding or cold authoring.
use crate::basicswap::{messages::CheckedOffer, Error, ReceivedMessage, Result, MAX_EVENT_BYTES};
use k256::SecretKey;
use serde_json::{json, Value};

// Intentionally public stock protocol context, not a wallet or operator credential.
// BasicSwap277b46b0, basicswap/bin/prepare.py1953-1954 and basicswap.py673-675.
const STOCK_PUBLIC_DISCOVERY: [u8; 32] = [
    114, 55, 48, 24, 6, 35, 87, 214, 10, 6, 128, 45, 125, 251, 85, 53, 114, 244, 235, 135, 147,
    110, 103, 72, 142, 93, 46, 98, 206, 32, 242, 249,
];
fn stock_public_discovery() -> Result<SecretKey> {
    SecretKey::from_slice(&STOCK_PUBLIC_DISCOVERY)
        .map_err(|_| Error("stock discovery context refused"))
}
pub(in crate::basicswap) fn public_discovery() -> Result<SecretKey> {
    stock_public_discovery()
}
#[derive(Clone, Copy)]
enum DiscoveryRole {Follower,#[cfg(feature="basicswap-owned-reverse")] ReverseLeader}
pub(super) fn inspect_offer(bytes:&[u8],clock:impl FnMut()->Result<u64>)->Result<String> {inspect_offer_for(bytes,clock,DiscoveryRole::Follower)}
#[cfg(feature="basicswap-owned-reverse")]
pub(super) fn inspect_reverse_offer(bytes:&[u8],clock:impl FnMut()->Result<u64>)->Result<String> {inspect_offer_for(bytes,clock,DiscoveryRole::ReverseLeader)}
fn inspect_offer_for(bytes:&[u8],mut clock:impl FnMut()->Result<u64>,role:DiscoveryRole)->Result<String> {
    if bytes.is_empty() || bytes.len() > MAX_EVENT_BYTES {
        return Err(Error("follower offer bounds"));
    }
    let before = clock()?;
    let received = crate::basicswap::receive(bytes, &public_discovery()?, before)?;
    let value = offer_projection_for(&received, before, super::owner_keys::digest(bytes),role)?;
    let until = value["validUntil"]
        .as_str()
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or(Error("follower offer projection deadline"))?;
    let encoded =
        serde_json::to_string(&value).map_err(|_| Error("follower offer projection refused"))?;
    let after = clock()?;
    if after < before || after >= until {
        return Err(Error("follower offer projection expired"));
    }
    Ok(encoded)
}

fn offer_projection(received:&ReceivedMessage,now:u64,digest:[u8;32])->Result<Value> {offer_projection_for(received,now,digest,DiscoveryRole::Follower)}
fn offer_projection_for(received: &ReceivedMessage, now: u64, digest: [u8; 32],role:DiscoveryRole) -> Result<Value> {
    let checked = CheckedOffer::from_received(received, now)?;
    let t = &checked.advertisement.terms;
    let from = received.message().integer(15)?;
    let to = received.message().integer(16)?;
    let direction = crate::basicswap::negotiation::Direction::from_offer_ids(t.coin_from, t.coin_to)?;
    let (utxo_first,ltc_fee,wow_fee)=match role {DiscoveryRole::Follower=>(true,from,to),
        #[cfg(feature="basicswap-owned-reverse")] DiscoveryRole::ReverseLeader=>(false,to,from)};
    if direction.utxo_first() != utxo_first
        || !matches!(t.protocol_version, 7 | 8)
        || (!direction.pair().is_legacy() && t.protocol_version != 8)
        || t.swap_type != 5
        || t.lock_type != 2
        || t.message_nets != "nostr"
        || from == 0
        || to == 0
        || wow_fee > 2_000_000_000
    {
        return Err(Error("ordinary stock follower offer required"));
    }
    crate::basicswap::ltc_graph::FeeRate::for_new_swap(ltc_fee, if utxo_first { t.amount_from } else { t.amount_to })?;
    Ok(
        json!({"schema":1,"kind":"offer","digest32":hex::encode(digest),"eventId32":hex::encode(checked.event_id),
        "offerId28":hex::encode(checked.advertisement.id),"sender33":hex::encode(checked.advertisement.sender),
        "route32":hex::encode(checked.route),"validUntil":checked.advertisement.expires.to_string(),
        "proposal":{"protocol_version":t.protocol_version.to_string(),"coin_from":t.coin_from.to_string(),"coin_to":t.coin_to.to_string(),
            "amount_from":t.amount_from.to_string(),"amount_to":t.amount_to.to_string(),"min_bid_amount":t.min_bid_amount.to_string(),
            "time_valid":t.time_valid.to_string(),"lock_type":t.lock_type.to_string(),"lock_value":t.lock_value.to_string(),
            "swap_type":t.swap_type.to_string(),"message_nets":t.message_nets,"fee_from":from.to_string(),"fee_to":to.to_string()}}),
    )
}

use super::{requester_owner_keys::RequesterBinding, follower_origin::Binding, *};
use crate::basicswap::outbox::{
    owned_offer::{OwnerContext, OwnerObservation},
    owned_requester::{Frame, Requester},
    CheckpointStore, Outbox,
};

pub(super) trait Context: OwnerContext {
    fn revoke(&self);
}
struct FollowerLive<C: Context> {
    original: Rc<C>,
    binding: Rc<Binding>,
    session: [u8; 32],
    deadline: u64,
}
impl<C: Context> LiveContext for FollowerLive<C> {
    fn observe(&self) -> super::Result<LiveObservation> {
        let o = self.original.observe().map_err(Failure::Protocol)?;
        validate_owner(&self.binding, o).map_err(Failure::Protocol)?;
        if o.now >= self.deadline {
            return Err(Failure::Clock);
        }
        Ok(LiveObservation {
            session: self.session,
            generation: o.generation,
            now: o.now,
        })
    }
}
struct RefundLive<C: Context> {
    original: Rc<C>,
    binding: Rc<Binding>,
    session: [u8; 32],
    connection: [u8; 32],
    approval: [u8; 32],
}
impl<C: Context> refund_admission::RefundHostContext for RefundLive<C> {
    fn observe_refund(&self) -> super::Result<refund_admission::RefundHostSnapshot> {
        let o = self.original.observe().map_err(Failure::Protocol)?;
        validate_owner(&self.binding, o).map_err(Failure::Protocol)?;
        Ok(refund_admission::RefundHostSnapshot {
            session: self.session,
            outbox_scope: self.binding.namespace(),
            connection: self.connection,
            approval: self.approval,
            generation: o.generation,
            now: o.now,
            active: true,
        })
    }
}
fn validate_owner(binding: &Binding, o: OwnerObservation) -> Result<u64> {
    if !o.active
        || o.scope != binding.namespace()
        || o.approval != binding.approval()
        || o.generation != binding.generation()
        || o.now >= binding.deadline()
    {
        return Err(Error("original follower owner differs"));
    }
    Ok(o.now)
}
type Vault<P, C, R> = AsyncVault<P, FollowerLive<C>, R>;
struct Actor<P: AsyncFencedStore, C: Context, R> {
    vault: Vault<P, C, R>,
    original: ReceivedMessage,
    bid: Option<Vec<Frame>>,
    msg3: Option<Frame>,
    msg3_exposed: bool,
    ltc_snapshot_pending: bool,
    accept: Option<([u8; 32], [u8; 32], u64)>,
    #[cfg(feature="basicswap-owned-follower-recovery")]
    recovery_messaging: Option<super::super::outbox::RecoveryMessagingRecord>,
}
enum Phase<O: CheckpointStore, P: AsyncFencedStore, C: Context, R> {
    Initial(O),
    Requested(Box<Requester<O, C>>),
    Actor(Box<Actor<P, C, R>>),
    Busy,
    Closed,
}
pub(super) struct Owner<O: CheckpointStore, P: AsyncFencedStore, C: Context, R> {
    phase: RefCell<Phase<O, P, C, R>>,
    binding: Rc<Binding>,
    context: Rc<C>,
    protector: RefCell<Option<Zeroizing<[u8; 32]>>>,
    sibling: RefCell<Option<Zeroizing<[u8; 32]>>>,
    rng: RefCell<Option<R>>,
    protocol_store: RefCell<Option<P>>,
}
struct Reservation<O: CheckpointStore, P: AsyncFencedStore, C: Context, R> {
    owner: Rc<Owner<O, P, C, R>>,
    done: bool,
}
impl<O: CheckpointStore, P: AsyncFencedStore, C: Context, R> Drop for Reservation<O, P, C, R> {
    fn drop(&mut self) {
        if !self.done {
            self.owner.close();
        }
    }
}
pub(super) struct ProtocolHandoff<O: CheckpointStore, P: AsyncFencedStore, C: Context, R> {
    reservation: Reservation<O, P, C, R>,
    admission: admission::AdmittedPreBid,
    #[cfg(feature="basicswap-owned-follower-recovery")]
    recovery_messaging:super::super::outbox::RecoveryMessagingRecord,
    messaging: Box<dyn materializer::ProtocolMessaging>,
    original: ReceivedMessage,
    rng: R,
    sibling: Zeroizing<[u8; 32]>,
}
impl<O: CheckpointStore, P: AsyncFencedStore, C: Context, R> ProtocolHandoff<O, P, C, R> {
    pub(super) fn session(&self) -> &ImmutableSession {
        &self.admission.session
    }
    pub(super) fn namespace(&self) -> [u8; 32] {
        state_v2::namespace(&self.admission.session).0
    }
}
impl<O: CheckpointStore, P: AsyncFencedStore, C: Context, R> Owner<O, P, C, R> {
    pub(super) fn new(
        store: O,
        binding: Rc<RequesterBinding>,
        context: Rc<C>,
        protector: Zeroizing<[u8; 32]>,
        sibling: Zeroizing<[u8; 32]>,
        rng: R,
    ) -> Rc<Self> {
        Rc::new(Self {
            phase: RefCell::new(Phase::Initial(store)),
            binding:Rc::new(Binding::Forward(binding)),
            context,
            protector: RefCell::new(Some(protector)),
            sibling: RefCell::new(Some(sibling)),
            rng: RefCell::new(Some(rng)),
            protocol_store: RefCell::new(None),
        })
    }
    pub(super) fn close(&self) {
        self.context.revoke();
        if let Some(store) = self.protocol_store.borrow().as_ref() {
            store.revoke();
        }
        self.phase.replace(Phase::Closed);
        self.protector.borrow_mut().take();
        self.sibling.borrow_mut().take();
        self.rng.borrow_mut().take();
    }
    fn current(&self) -> super::Result<u64> {
        if matches!(*self.phase.borrow(), Phase::Closed) {
            return Err(Failure::Revoked);
        }
        let checked = self
            .context
            .observe()
            .map_err(Failure::Protocol)
            .and_then(|o| validate_owner(&self.binding, o).map_err(Failure::Protocol));
        let checked = if matches!(*self.phase.borrow(), Phase::Closed) {
            Err(Failure::Revoked)
        } else {
            checked
        };
        if checked.is_err() {
            self.close();
        }
        checked
    }
    fn take(&self) -> super::Result<Phase<O, P, C, R>> {
        let mut state = self.phase.try_borrow_mut().map_err(|_| Failure::Busy)?;
        match &*state {
            Phase::Closed => return Err(Failure::Revoked),
            Phase::Busy => return Err(Failure::Busy),
            Phase::Actor(actor) if actor.ltc_snapshot_pending => return Err(Failure::Busy),
            Phase::Actor(actor) if actor.msg3.is_some() && !actor.msg3_exposed => return Err(Failure::Busy),
            _ => {}
        }
        Ok(std::mem::replace(&mut *state, Phase::Busy))
    }
    fn restore(&self, state: Phase<O, P, C, R>) -> super::Result<()> {
        if !matches!(*self.phase.borrow(), Phase::Busy) {
            return Err(Failure::Revoked);
        }
        self.phase.replace(state);
        Ok(())
    }
    fn inspect<T>(
        &self,
        work: impl FnOnce(&mut Phase<O, P, C, R>, u64) -> super::Result<T>,
    ) -> super::Result<T> {
        let mut state = self.take()?;
        let mut authority_failed = false;
        let result = (|| {
            let now = self.current().inspect_err(|_| authority_failed = true)?;
            let checked = work(&mut state, now);
            self.current().inspect_err(|_| authority_failed = true)?;
            checked
        })();
        if matches!(&state,Phase::Actor(actor) if actor.vault.0.status.get()==Status::Revoked || actor.vault.0.status.get()==Status::Poisoned)
        {
            authority_failed = true;
        }
        if authority_failed {
            self.close();
        }
        if matches!(*self.phase.borrow(), Phase::Busy) {
            self.restore(state)?;
        }
        result
    }
    pub(super) fn inspect_ack(&self, wire: &[u8]) -> super::Result<([u8; 32], u64)> {
        self.inspect(|state, _| match state {
            Phase::Requested(r) => {
                let (_, until) = r.inspect_ack(wire).map_err(Failure::Protocol)?;
                Ok((hash(wire), until))
            }
            _ => Err(Failure::NotInitialized),
        })
    }
    pub(super) fn metadata(&self) -> super::Result<Value> {
        self.inspect(|state,_|{let (phase,session,checkpoint,until)=match state{
            Phase::Initial(_)=>("initialized",None,None,self.binding.deadline()),Phase::Requested(request)=>("connect",None,None,request.cached().map_err(Failure::Protocol)?.valid_until),
            Phase::Actor(actor)=>{let engine=actor.vault.0.engine.borrow();let engine=engine.as_ref().ok_or(Failure::NotInitialized)?;
                (if actor.msg3.is_some(){"msg3"}else if actor.bid.is_some(){"bid"}else{"created"},Some(hex::encode(engine.session.digest())),engine.revision.map(hex::encode),engine.session.deadline)},
            _=>return Err(Failure::Busy)};
            let mut value=json!({"schema":1,"phase":phase,"descriptor":self.binding.descriptor_json().map_err(Failure::Protocol)?,
                "offerDigest32":hex::encode(self.binding.offer_digest()),"session32":session,"checkpointDigest32":checkpoint,"validUntil":until.to_string(),"fundingReady":false});
            self.binding.project_origin(&mut value);Ok(value)})
    }
}
impl<
        O: CheckpointStore + 'static,
        P: AsyncFencedStore + Clone + 'static,
        C: Context + 'static,
        R: CryptoRngCore + 'static,
    > Owner<O, P, C, R>
{
    pub(super) async fn prepare_connect(self: &Rc<Self>) -> super::Result<Frame> {
        // Invalid original peer data cannot reserve a nonce or write a journal.
        self.current()?;
        Requester::<O, C>::inspect_offer(self.binding.forward().map_err(Failure::Protocol)?, self.current()?)
            .map_err(Failure::Protocol)?;
        let state = self.take()?;
        if let Phase::Requested(request) = state {
            let frame = request.cached().map_err(Failure::Protocol);
            self.restore(Phase::Requested(request))?;
            self.current()?;
            return frame;
        }
        let Phase::Initial(store) = state else {
            self.restore(state)?;
            return Err(Failure::Reserved);
        };
        let mut reserved = Reservation {
            owner: Rc::clone(self),
            done: false,
        };
        let mut rng = self.rng.borrow_mut().take().ok_or(Failure::Reserved)?;
        let protector = self
            .protector
            .borrow_mut()
            .take()
            .ok_or(Failure::Reserved)?;
        let now = self.current()?;
        let outbox = Outbox::create(store, protector, self.binding.namespace(), now, &mut rng)
            .await
            .map_err(Failure::Protocol)?;
        self.current()?;
        let mut request =
            Requester::new(outbox, Rc::clone(self.binding.forward().map_err(Failure::Protocol)?), Rc::clone(&self.context))
                .map_err(Failure::Protocol)?;
        let frame = request.prepare(&mut rng).await.map_err(Failure::Protocol)?;
        if self.current()? >= frame.valid_until {
            return Err(Failure::Clock);
        }
        self.rng.replace(Some(rng));
        self.restore(Phase::Requested(Box::new(request)))?;
        reserved.done = true;
        Ok(frame)
    }
    pub(super) async fn accept_ack(
        self: &Rc<Self>,
        wire: &[u8],
    ) -> super::Result<ProtocolHandoff<O, P, C, R>> {
        self.inspect_ack(wire)?;
        let state = self.take()?;
        let Phase::Requested(request) = state else {
            self.restore(state)?;
            return Err(Failure::Reserved);
        };
        let reserved = Reservation {
            owner: Rc::clone(self),
            done: false,
        };
        let mut rng = self.rng.borrow_mut().take().ok_or(Failure::Reserved)?;
        let sibling = self.sibling.borrow_mut().take().ok_or(Failure::Reserved)?;
        let (admission, messaging, original) = request
            .admit(wire, &mut rng)
            .await
            .map_err(Failure::Protocol)?;
        #[cfg(feature="basicswap-owned-follower-recovery")]
        let mut messaging=messaging;
        #[cfg(feature="basicswap-owned-follower-recovery")]
        let recovery_messaging=messaging.capture_recovery(&admission).await.map_err(Failure::Protocol)?;
        if self.current()? >= admission.negotiation_deadline() {
            return Err(Failure::Clock);
        }
        Ok(ProtocolHandoff {
            reservation: reserved,
            admission,
            #[cfg(feature="basicswap-owned-follower-recovery")]
            recovery_messaging,
            messaging:Box::new(messaging),
            original,
            rng,
            sibling,
        })
    }
    pub(super) async fn create_v2(
        self: &Rc<Self>,
        mut handoff: ProtocolHandoff<O, P, C, R>,
        store: P,
    ) -> super::Result<Value> {
        if !Rc::ptr_eq(self, &handoff.reservation.owner) {
            return Err(Failure::Identity);
        }
        self.current()?;
        // Retain actual acquisition before any native storage await; close can revoke it.
        self.protocol_store.replace(Some(store.clone()));
        let session = handoff.admission.session.clone();
        let protector = self.binding.protocol_protector(handoff.sibling, &session).map_err(Failure::Protocol)?;
        let live = FollowerLive {
            original: Rc::clone(&self.context),
            binding: Rc::clone(&self.binding),
            session: session.digest(),
            deadline: session.deadline,
        };
        #[cfg(feature="basicswap-owned-follower-recovery")]
        let recovery_messaging=handoff.recovery_messaging;
        let vault = AsyncVault::new_follower(
            store,
            live,
            handoff.admission,
            handoff.messaging,
            self.binding.generation(),
            protector,
            handoff.rng,
        );
        vault.begin(Request::CreateV2)?.await?;
        self.current()?;
        self.restore(Phase::Actor(Box::new(Actor {
            vault,
            original: handoff.original,
            bid: None,
            msg3: None,
            msg3_exposed: false,
            ltc_snapshot_pending: false,
            accept: None,
            #[cfg(feature="basicswap-owned-follower-recovery")]
            recovery_messaging: Some(recovery_messaging),
        })))?;
        handoff.reservation.done = true;
        self.metadata()
    }
    pub(super) async fn materialize_bid(self: &Rc<Self>) -> super::Result<Vec<Frame>> {
        let state = self.take()?;
        let Phase::Actor(mut actor) = state else {
            self.restore(state)?;
            return Err(Failure::Reserved);
        };
        if let Some(frames) = actor.bid.as_ref() {
            let checked = actor.vault.follower_inspection(|engine, _| {
                let frames = frames.clone();
                let until = frames.iter().fold(engine.session.deadline, |until, f| {
                    until.min(f.valid_until).min(f.expires)
                });
                Ok((frames, until))
            });
            if actor.vault.0.status.get() == Status::Revoked {
                self.close();
                return Err(Failure::Revoked);
            }
            self.restore(Phase::Actor(actor))?;
            let frames = checked?;
            let now = self.current()?;
            if frames
                .iter()
                .any(|f| now >= f.valid_until || now >= f.expires)
            {
                return Err(Failure::Clock);
            }
            return Ok(frames);
        }
        let mut reserved = Reservation {
            owner: Rc::clone(self),
            done: false,
        };
        actor.vault.begin(Request::ReserveDleag)?.await?;
        let PublicResult::FollowerCommitted(committed) =
            actor.vault.begin(Request::MaterializeFollower)?.await?
        else {
            return Err(Failure::Identity);
        };
        let frames: Vec<_> = committed
            .envelopes
            .into_iter()
            .map(|f| Frame {
                wire: f.bytes,
                id: f.id,
                event: f.event_id,
                sent: f.sent,
                expires: f.expires,
                valid_until: f.valid_until,
            })
            .collect();
        let now = self.current()?;
        if frames.len() != 5
            || frames
                .iter()
                .any(|f| now >= f.valid_until || now >= f.expires)
        {
            return Err(Failure::Clock);
        }
        actor.bid = Some(frames.clone());
        self.restore(Phase::Actor(actor))?;
        let now = self.current()?;
        if frames
            .iter()
            .any(|f| now >= f.valid_until || now >= f.expires)
        {
            return Err(Failure::Clock);
        }
        reserved.done = true;
        Ok(frames)
    }
}

#[cfg(test)]
mod public_context_tests {
    use super::*;
    use k256::elliptic_curve::sec1::ToSec1Point;
    #[test]
    fn fixed_requester_ack_parser_requires_stock_mainnet_namespace() {
        use rand_core::SeedableRng;
        use crate::basicswap::{self as b, MessageContext, WorkProgress};
        let mut rng = rand_chacha::ChaCha20Rng::from_seed([91; 32]);
        let maker = SecretKey::from_slice(&[21; 32]).unwrap();
        let taker = SecretKey::from_slice(&[22; 32]).unwrap();
        let route = SecretKey::from_slice(&[23; 32]).unwrap();
        let request = b::Connect { offer_id: [24; 28], sender: b::outbound::public(&taker),
            recipient: b::outbound::public(&maker), route_key: [25; 32], requested_key: None,
            sent: 100, expires: 3700 };
        let recipient = taker.public_key();
        for prefix in [118, 56] {
            let context = MessageContext { sender: &maker, recipient: &recipient, event_signer: &route,
                address_prefix: prefix, sent: 100, ttl_seconds: 3600 };
            let mut draft = b::prepare_ack(&request, &context, &mut rng).unwrap();
            for _ in 0..256 { if draft.advance_work(4096).unwrap() == WorkProgress::Ready { break; } }
            let envelope = draft.finish(&route, 100, &mut rng).unwrap();
            let received = b::receive(envelope.as_bytes(), &taker, 100).unwrap();
            assert!(b::Connect::from_received(&received, prefix, 100).is_ok());
            // This fixed parser is the actual owned requester inspect_ack dependency.
            assert_eq!(b::outbox::checked_mainnet_connection(&received, 100).is_ok(), prefix == 56);
        }
    }
    #[test]
    fn follower_fixed_public_context_matches_pinned_stock() {
        assert_eq!(
            hex::encode(super::super::owner_keys::digest(&STOCK_PUBLIC_DISCOVERY)),
            "b99a173b3106751f03f63f85485b256731d11a3ad8e68e8ae1aeb4f3bd26868f"
        );
        let point = stock_public_discovery()
            .unwrap()
            .public_key()
            .to_sec1_point(true);
        assert_eq!(
            hex::encode(super::super::owner_keys::digest(point.as_bytes())),
            "69ee2a567fe7a218171d54b1d90046b9dea0796adfefc172351584eabee1a6bc"
        );
    }
}

impl<P: AsyncFencedStore, C: LiveContext, R: CryptoRngCore> AsyncVault<P, C, R> {
    // Fixed peer inspectors alone use this module-private scope. No lease, operation or RNG is reserved.
    fn follower_inspection<T>(
        &self,
        work: impl FnOnce(&mut Engine<R>, u64) -> super::Result<(T, u64)>,
    ) -> super::Result<T> {
        match self.0.status.get() {
            Status::Idle => {}
            Status::Reserved => return Err(Failure::Busy),
            Status::Poisoned => return Err(Failure::Poisoned),
            Status::Revoked => return Err(Failure::Revoked),
        }
        let mut engine = self
            .0
            .engine
            .try_borrow_mut()
            .map_err(|_| Failure::Busy)?
            .take()
            .ok_or(Failure::Busy)?;
        self.0.status.set(Status::Reserved);
        let mut authority_failed = false;
        let result = (|| {
            let now = self
                .0
                .guard(&mut engine)
                .inspect_err(|_| authority_failed = true)?;
            if !matches!(
                engine.flavor,
                StateEngine::ProtocolV2(_) | StateEngine::FollowerRefundV4(_)
            ) {
                return Err(Failure::Reserved);
            }
            let checked = work(&mut engine, now);
            let current = self
                .0
                .guard(&mut engine)
                .inspect_err(|_| authority_failed = true)?;
            let (value, until) = checked?;
            if current >= until {
                return Err(Failure::Clock);
            }
            Ok(value)
        })();
        if authority_failed {
            self.0.status.set(Status::Revoked);
            self.0.store.revoke();
        }
        if self.0.status.get() == Status::Reserved {
            self.0.engine.replace(Some(engine));
            self.0.status.set(Status::Idle);
        }
        result
    }
}
fn expected_for_engine<R>(
    engine: &Engine<R>,
) -> super::Result<crate::basicswap::negotiation::ExpectedContext> {
    match &engine.flavor {
        StateEngine::ProtocolV2(v) => refund_admission::expected(v),
        StateEngine::FollowerRefundV4(v) => {
            let s = &engine.session;
            Ok(crate::basicswap::negotiation::ExpectedContext {
                scope: s.scope,
                direction: s.direction,
                offer_id: s.offer_id,
                bid_id: v.state.bound.bid,
                expected_sender: s.leader_messaging,
                expected_recipient: s.follower_messaging,
                expected_route_signer: s.leader_route,
                deadline: s.deadline,
            })
        }
        _ => Err(Failure::Reserved),
    }
}
impl<
        O: CheckpointStore + 'static,
        P: AsyncFencedStore + Clone + 'static,
        C: Context + 'static,
        R: CryptoRngCore + 'static,
    > Owner<O, P, C, R>
{
    pub(super) fn inspect_leader_message(&self, wire: &[u8]) -> super::Result<Value> {
        if wire.is_empty() || wire.len() > MAX_EVENT_BYTES {
            return Err(Failure::Identity);
        }
        self.inspect(|state,_|{let Phase::Actor(actor)=state else{return Err(Failure::NotInitialized);};
            actor.vault.follower_inspection(|engine,now|{
                let expected=expected_for_engine(engine)?;let session=engine.session.digest();
                let messaging=match &mut engine.flavor{StateEngine::ProtocolV2(v)=>&mut v.messaging,
                    StateEngine::FollowerRefundV4(v)=>&mut v.original.messaging,_=>return Err(Failure::Reserved)};
                let received=messaging.receive_refund_parent(session,wire,now).map_err(Failure::Protocol)?;
                received.check_binding(&expected,now).map_err(Failure::Protocol)?;
                let (kind,bid,parent,sequence)=match received.payload(){
                    crate::basicswap::negotiation::NegotiationPayload::Accept(a)=>("accept",a.bid_id,*received.id(),None),
                    crate::basicswap::negotiation::NegotiationPayload::Split(part) if part.subtype==2 && (1..=4).contains(&part.sequence)=>
                        ("split",part.bid_id,part.parent_id,Some(part.sequence)),_=>return Err(Failure::Identity)};
                let until=received.expires().min(expected.deadline);
                Ok((json!({"kind":kind,"frameDigest32":hex::encode(hash(wire)),"messageId28":hex::encode(received.id()),
                    "bidId28":hex::encode(bid),"parentId28":hex::encode(parent),"sequence":sequence,"validUntil":until.to_string()}),until))
            })})
    }
    pub(super) fn inspect_accept(&self, frames: &[Vec<u8>]) -> super::Result<Value> {
        self.inspect(|state,_|{let Phase::Actor(actor)=state else{return Err(Failure::NotInitialized);};
            actor.vault.follower_inspection(|engine,now|{
                let session=engine.session.digest();
                if let Some((digest,graph,until))=actor.accept {
                    if refund_materializer::candidate_digest(session,frames)?!=digest{return Err(Failure::Identity);}
                    return Ok((json!({"schema":1,"kind":"accept","digest32":hex::encode(digest),"graphDigest32":hex::encode(graph),"validUntil":until.to_string()}),until));
                }
                let StateEngine::ProtocolV2(v)=&mut engine.flavor else{return Err(Failure::Reserved);};
                let checked=refund_materializer::inspect_candidate(v,&actor.original,frames,self.binding.approval_id(),self.binding.deadline(),now)?;
                let until=checked.valid_until;
                Ok((json!({"schema":1,"kind":"accept","digest32":hex::encode(checked.digest),"graphDigest32":hex::encode(checked.graph),"validUntil":until.to_string()}),until))
            })})
    }
    pub(super) async fn prepare_refund(
        self: &Rc<Self>,
        frames: &[Vec<u8>],
    ) -> super::Result<Frame> {
        if matches!(&*self.phase.borrow(), Phase::Actor(actor) if actor.msg3.is_none()) {
            self.inspect_accept(frames)?;
        }
        let state = self.take()?;
        let Phase::Actor(mut actor) = state else {
            self.restore(state)?;
            return Err(Failure::Reserved);
        };
        if let Some(frame) = actor.msg3.as_ref() {
            let checked = actor.vault.follower_inspection(|engine, _| {
                let StateEngine::FollowerRefundV4(v) = &engine.flavor else { return Err(Failure::Identity); };
                if !actor.msg3_exposed || !v.authoring_completed || v.state.stage != state_refund_bundle::Stage::Committed
                    || actor.accept.as_ref().map(|a| a.0) != Some(refund_materializer::candidate_digest(engine.session.digest(), frames)?) {
                    return Err(Failure::Identity);
                }
                let frame = frame.clone();
                let until = engine
                    .session
                    .deadline
                    .min(frame.valid_until)
                    .min(frame.expires);
                Ok((frame, until))
            });
            if actor.vault.0.status.get() == Status::Revoked {
                self.close();
                return Err(Failure::Revoked);
            }
            self.restore(Phase::Actor(actor))?;
            let frame = checked?;
            let now = self.current()?;
            if now >= frame.valid_until || now >= frame.expires {
                return Err(Failure::Clock);
            }
            return Ok(frame);
        }
        let mut reserved = Reservation {
            owner: Rc::clone(self),
            done: false,
        };
        let (checked, session, connection) = actor.vault.follower_inspection(|engine, now| {
            let session = engine.session.digest();
            let StateEngine::ProtocolV2(v) = &mut engine.flavor else {
                return Err(Failure::Reserved);
            };
            let connection = v.admission.route.connection;
            let checked = refund_materializer::inspect_candidate(
                v,
                &actor.original,
                frames,
                self.binding.approval_id(),
                self.binding.deadline(),
                now,
            )?;
            let until = checked.valid_until;
            Ok(((checked, session, connection), until))
        })?;
        let digest = checked.digest;
        let graph = checked.graph;
        let until = checked.valid_until;
        let host = Rc::new(RefundLive {
            original: Rc::clone(&self.context),
            binding: Rc::clone(&self.binding),
            session,
            connection,
            approval: checked.approval.commitment(),
        });
        actor
            .vault
            .begin(Request::AdmitFollowerRefund {
                approval: Box::new(checked.approval),
                host,
                frames: frames.to_vec(),
            })?
            .await?;
        let PublicResult::RefundCommitted(committed) = actor
            .vault
            .begin(Request::MaterializeFollowerRefund)?
            .await?
        else {
            return Err(Failure::Identity);
        };
        let f = committed.envelope;
        let frame = Frame {
            wire: f.bytes,
            id: f.id,
            event: f.event_id,
            sent: f.sent,
            expires: f.expires,
            valid_until: f.valid_until,
        };
        actor.accept = Some((digest, graph, until));
        actor.msg3 = Some(frame.clone());
        self.restore(Phase::Actor(actor))?;
        let now = self.current()?;
        if now >= until || now >= frame.valid_until || now >= frame.expires {
            return Err(Failure::Clock);
        }
        let mut state = self.phase.try_borrow_mut().map_err(|_| Failure::Busy)?;
        let Phase::Actor(actor) = &mut *state else { return Err(Failure::Revoked); };
        actor.msg3_exposed = true;
        reserved.done = true;
        Ok(frame)
    }
}

pub(super) fn connect_binding(binding: &RequesterBinding) -> super::Result<[u8; 32]> {
    let mut h = Sha256::new();
    h.update(b"Smirk/native-follower/connect-action/v1\0");
    h.update(binding.descriptor().json().map_err(Failure::Protocol)?);
    h.update(binding.offer_digest());
    Ok(h.finalize().into())
}
impl<
        O: CheckpointStore + 'static,
        P: AsyncFencedStore + Clone + 'static,
        C: Context + 'static,
        R: CryptoRngCore + 'static,
    > Owner<O, P, C, R>
{
    pub(super) fn materialize_binding(&self) -> super::Result<[u8; 32]> {
        self.inspect(|state, _| {
            let Phase::Actor(actor) = state else {
                return Err(Failure::NotInitialized);
            };
            actor.vault.follower_inspection(|engine, _| {
                let mut h = Sha256::new();
                h.update(b"Smirk/native-follower/materialize-action/v1\0");
                h.update(
                    self.binding
                        .descriptor_json()
                        .map_err(Failure::Protocol)?,
                );
                h.update(engine.session.digest());
                h.update(engine.revision.ok_or(Failure::Revision)?);
                Ok((h.finalize().into(), engine.session.deadline))
            })
        })
    }
}

impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> Owner<O,P,C,R> {
    pub(super) async fn retain_lock_spend(self:&Rc<Self>,frame:&[u8])->super::Result<Value> {
        // Reject peer/candidate changes before reserving the existing actor.
        self.inspect(|state,_|{
            let Phase::Actor(actor)=state else{return Err(Failure::NotInitialized);};
            actor.vault.follower_inspection(|engine,now|{
                let until=refund_materializer::inspect_lock_spend(engine.v4_mut()?,frame,now)?;
                Ok(((),until))
            })
        })?;
        let state=self.take()?;
        let Phase::Actor(actor)=state else{self.restore(state)?;return Err(Failure::Reserved);};
        let mut reserved=Reservation{owner:Rc::clone(self),done:false};
        let PublicResult::FollowerLockSpendRetained(out)=actor.vault.begin(Request::RetainFollowerLockSpend{frame:frame.to_vec()})?.await? else{return Err(Failure::Identity);};
        self.restore(Phase::Actor(actor))?;
        if self.current()? >= out.valid_until {return Err(Failure::Clock);}
        let result=json!({"schema":1,"kind":"verified-msg4","session32":hex::encode(out.session),"graph32":hex::encode(out.graph),"bidId28":hex::encode(out.bid),"acceptId28":hex::encode(out.accept),"msg3Id28":hex::encode(out.msg3),"messageId28":hex::encode(out.id),"eventId32":hex::encode(out.event),"frameDigest32":hex::encode(out.frame_digest),"receiptDigest32":hex::encode(out.receipt_digest),"validUntil":out.valid_until.to_string(),"fundingReady":false});
        if self.current()? >= out.valid_until {return Err(Failure::Clock);}
        reserved.done=true;
        Ok(result)
    }
}

impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> Owner<O,P,C,R> {
    pub(super) async fn prepare_claim(self:&Rc<Self>,frame:&[u8])->super::Result<Value>{
        #[cfg(feature="basicswap-owned-follower-recovery")]
        if matches!(&*self.phase.borrow(),Phase::Actor(actor) if actor.recovery_messaging.is_none()){return Err(Failure::Reserved);}
        self.inspect(|state,_|{let Phase::Actor(actor)=state else{return Err(Failure::NotInitialized);};
            actor.vault.follower_inspection(|engine,now|Ok(((),follower_claim::inspect(engine.v4_mut()?,frame,now)?)))
        })?;
        let state=self.take()?;let Phase::Actor(actor)=state else{self.restore(state)?;return Err(Failure::Reserved);};
        let mut reserved=Reservation{owner:Rc::clone(self),done:false};
        let PublicResult::FollowerClaimSigned(out)=actor.vault.begin(Request::MaterializeFollowerClaim{frame:frame.to_vec()})?.await? else{return Err(Failure::Identity);};
        self.restore(Phase::Actor(actor))?;if self.current()?>=out.valid_until{return Err(Failure::Clock);}
        let result=json!({"schema":1,"kind":"signed-claim","messageId28":hex::encode(out.id),"eventId32":hex::encode(out.event),"receiptDigest32":hex::encode(out.intent),"txid32":hex::encode(out.txid),"signedDigest32":hex::encode(out.signed_digest),"validUntil":out.valid_until.to_string(),"fundingReady":false});
        if self.current()?>=out.valid_until{return Err(Failure::Clock);}reserved.done=true;Ok(result)
    }
}

#[cfg(test)]
impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> Owner<O,P,C,R> {
    pub(super) fn test_msg3_awaiting_first_exposure(&self)->bool {
        matches!(&*self.phase.borrow(),Phase::Actor(actor) if actor.msg3.is_some() && !actor.msg3_exposed)
    }
    pub(super) fn test_active_cold(&self,rng:&mut impl CryptoRngCore) {
        let phase=self.phase.borrow();let Phase::Actor(actor)=&*phase else{panic!("original actor")};
        let engine=actor.vault.0.engine.borrow();let e=engine.as_ref().unwrap();
        let StateEngine::FollowerRefundV4(v)=&e.flavor else{panic!("V4")};
        state_refund_bundle::test_active_mutations(v,&e.protector,rng);
    }
    pub(super) fn test_ltc_snapshot_returning(&self) -> bool {
        let phase = self.phase.borrow();
        let Phase::Actor(actor) = &*phase else {
            return false;
        };
        let engine = actor.vault.0.engine.borrow();
        matches!(engine.as_ref().map(|e|&e.flavor),Some(StateEngine::FollowerRefundV4(v)) if v.state.ltc_lock_evidence.is_some())
    }
    pub(super) fn test_ltc_graph(&self)->follower_funding::FixtureGraph {
        let phase=self.phase.borrow();let Phase::Actor(actor)=&*phase else{panic!("original actor")};
        let engine=actor.vault.0.engine.borrow();let e=engine.as_ref().unwrap();let StateEngine::FollowerRefundV4(v)=&e.flavor else{panic!("V4")};
        follower_funding::test_graph(&v.state,&v.original.admission)
    }
    pub(super) fn test_ltc_cold(&self,records:&[Vec<u8>],rng:&mut impl CryptoRngCore) {
        let phase=self.phase.borrow();let Phase::Actor(actor)=&*phase else{panic!("original actor")};
        let engine=actor.vault.0.engine.borrow();let e=engine.as_ref().unwrap();let StateEngine::FollowerRefundV4(v)=&e.flavor else{panic!("V4")};
        follower_funding::test_cold_snapshot(v,&e.protector,records,rng);
    }
    pub(super) fn test_claim_records(&self,records:&[Vec<u8>],rng:&mut impl CryptoRngCore){
        let phase=self.phase.borrow();let Phase::Actor(actor)=&*phase else{panic!("original actor")};
        let engine=actor.vault.0.engine.borrow();let e=engine.as_ref().unwrap();
        let StateEngine::FollowerRefundV4(v)=&e.flavor else{panic!("V4")};
        follower_claim::test_records(&v.state,&v.original.admission,&e.protector,v.original.messaging.as_ref(),records,rng);
    }
}

#[cfg(test)]
impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> Owner<O,P,C,R> {
    pub(super) fn test_frame_substitutions(&self,wrong4:&[u8],wrong5:&[u8],rng:&mut impl CryptoRngCore){
        let phase=self.phase.borrow();let Phase::Actor(actor)=&*phase else{panic!("original actor")};
        let mut engine=actor.vault.0.engine.borrow_mut();let e=engine.as_mut().unwrap();let StateEngine::FollowerRefundV4(v)=&mut e.flavor else{panic!("V4")};
        follower_claim::test_frame_substitutions(&v.state,&v.original.admission,&e.protector,v.original.messaging.as_mut(),wrong4,wrong5,rng);
    }
}

impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> Owner<O,P,C,R> {
    pub(super) fn ltc_lock_evidence_request(&self)->super::Result<Value> {
        self.inspect(|state,_|{let Phase::Actor(actor)=state else{return Err(Failure::NotInitialized);};
            actor.vault.follower_inspection(|engine,_|{let v=engine.v4_mut()?;
                let target=follower_funding::target(&v.state,&v.original.admission)?;
                Ok((target.request(),v.state.lock_spend.as_ref().ok_or(Failure::Reserved)?.valid_until))
            })})
    }
    pub(super) async fn retain_ltc_lock_evidence_once(self:&Rc<Self>,raw:&str)->super::Result<Value> {
        if raw.is_empty() || raw.len()>follower_funding::MAX_SOURCE_BYTES {return Err(Failure::Encoding);}
        self.inspect(|state,_|{let Phase::Actor(actor)=state else{return Err(Failure::NotInitialized);};
            actor.vault.follower_inspection(|engine,now|Ok(((),follower_funding::inspect(engine.v4_mut()?,raw,now)?)))
        })?;
        let state=self.take()?;let Phase::Actor(actor)=state else{self.restore(state)?;return Err(Failure::Reserved);};
        let mut reserved=Reservation{owner:Rc::clone(self),done:false};
        let PublicResult::FollowerLtcLockEvidenceRetained(out)=actor.vault.begin(Request::RetainFollowerLtcLockEvidence{raw:raw.to_owned()})?.await? else{return Err(Failure::Identity);};
        let mut actor = actor;
        actor.ltc_snapshot_pending = out.first_exposure;
        self.restore(Phase::Actor(actor))?;
        out.check_return(self.current()?)?;
        let mut state = self.phase.try_borrow_mut().map_err(|_| Failure::Busy)?;
        let Phase::Actor(actor) = &mut *state else { return Err(Failure::Revoked); };
        actor.ltc_snapshot_pending = false;
        reserved.done=true;Ok(out.data)
    }
}

#[cfg(feature="basicswap-owned-follower-recovery")]
impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> Owner<O,P,C,R>{
    pub(super) fn recovery_preparation(&self,policy:&follower_recovery::RecoveryPolicy)->super::Result<serde_json::Value>{
        self.inspect(|phase,now|{let Phase::Actor(actor)=phase else{return Err(Failure::Reserved);};
            if !actor.msg3_exposed || actor.ltc_snapshot_pending{return Err(Failure::Reserved);}
            let engine=actor.vault.0.engine.borrow();let e=engine.as_ref().ok_or(Failure::Busy)?;
            let StateEngine::FollowerRefundV4(v)=&e.flavor else{return Err(Failure::Reserved);};
            let until=v.state.lock_spend.as_ref().ok_or(Failure::Reserved)?.valid_until;
            if now.checked_add(ltc_evidence::completion_budget_seconds(e.session.direction.pair())).ok_or(Failure::Clock)?>=until || policy.wallet!=self.binding.wallet(){return Err(Failure::Clock);}
            let target=follower_funding::target(&v.state,&v.original.admission)?;policy.check(&target,v.original.admission.chain_pair().privacy)?;
            let preparation=policy.preparation(e.session.digest(),v.state.bound.graph,e.revision.ok_or(Failure::Readback)?)?;
            Ok(json!({"schema":1,"preparationDigest32":hex::encode(preparation),"address":target.address,"amountAtoms":target.amount.to_string(),"restoreOrigin":policy.restore_origin.to_string()}))
        })
    }
    pub(super) async fn issue_recovery(self:&Rc<Self>,policy:follower_recovery::RecoveryPolicy,watch:follower_recovery::WatchAcknowledgement,raw:&str)->super::Result<OriginalIssued<O,P,C,R>>{
        self.recovery_preparation(&policy)?;
        let phase=self.take()?;let Phase::Actor(mut actor)=phase else{self.restore(phase)?;return Err(Failure::Reserved);};
        let mut reservation=Reservation{owner:Rc::clone(self),done:false};
        let messaging=actor.recovery_messaging.take().ok_or(Failure::Reserved)?;
        let request=Request::CaptureFollowerRecovery(Box::new(follower_recovery::CaptureRequest{policy,watch,messaging,raw:raw.to_owned(),wallet:self.binding.wallet(),
            backend:self.binding.backend().map_err(Failure::Protocol)?,offer_digest:self.binding.offer_digest(),scope:self.binding.namespace()}));
        let PublicResult::RecoveryIssued(issued)=actor.vault.begin(request)?.await? else{return Err(Failure::Identity);};
        self.restore(Phase::Actor(actor))?;issued.capsule.check_initial_exposure(self.current()?)?;reservation.done=true;Ok(OriginalIssued{captured:*issued,parent:Rc::clone(self)})
    }
}

#[cfg(feature="basicswap-owned-follower-recovery")]
impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> Owner<O,P,C,R>{
    pub(super) fn recovery_ltc_request(&self)->super::Result<serde_json::Value>{self.inspect(|phase,_|{let Phase::Actor(actor)=phase else{return Err(Failure::Reserved);};let engine=actor.vault.0.engine.borrow();let StateEngine::FollowerRefundV4(v)=&engine.as_ref().ok_or(Failure::Busy)?.flavor else{return Err(Failure::Reserved);};follower_funding::recovery_request(&v.state,&v.original.admission)})}
}

#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) struct OriginalIssued<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static>{captured:owned_follower_recovery::Issued,parent:Rc<Owner<O,P,C,R>>}
#[cfg(feature="basicswap-owned-follower-recovery")]
#[derive(Debug)]
pub(super) struct IssueFailure{pub(super) primary:Failure,pub(super) cleanup:Option<owned_follower_recovery::CleanupFailure>}
#[cfg(feature="basicswap-owned-follower-recovery")]
impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> OriginalIssued<O,P,C,R>{
    pub(super) fn locator(&self)->super::Result<follower_recovery::RecoveryLocator>{self.check()?;Ok(self.captured.capsule.locator())}
    fn check(&self)->super::Result<()>{self.parent.inspect(|phase,_|{let Phase::Actor(actor)=phase else{return Err(Failure::Reserved);};actor.vault.follower_inspection(|_,now|{self.captured.capsule.check_initial_exposure(now)?;Ok(((),self.captured.capsule.first_exposure_cutoff()?))})})?;self.captured.capsule.check_initial_exposure(self.parent.current()?) }
    pub(super) async fn create<S:AsyncFencedStore,RC:owned_follower_recovery::Context,RR:CryptoRngCore>(self,store:S,context:RC,rng:RR)->core::result::Result<owned_follower_recovery::Owner<S,RC,RR>,IssueFailure>{
        if let Err(primary)=self.check(){store.revoke();let cleanup=store.quiesce_and_release().await.err().map(|e|{let f=Failure::Storage(e);owned_follower_recovery::CleanupFailure{primary:f,failures:[None,None,Some(f)]}});return Err(IssueFailure{primary,cleanup});}
        let parent=self.parent;let mut owner=owned_follower_recovery::Owner::create(store,context,self.captured.capsule,self.captured.key,rng).await.map_err(|failure|IssueFailure{primary:failure.primary,cleanup:failure.cleanup})?;
        if let Err(primary)=owner.attach_original(Rc::clone(&parent) as Rc<dyn owned_follower_recovery::OriginalParent>){let cleanup=owner.close().await.err();return Err(IssueFailure{primary,cleanup});}
        let checked=parent.inspect(|phase,_|{let Phase::Actor(actor)=phase else{return Err(Failure::Reserved);};actor.vault.follower_inspection(|_,now|{owner.check_initial_exposure(now)?;Ok(((),owner.first_exposure_cutoff()?))})});
        let checked=checked.and_then(|()|owner.check_initial_exposure(parent.current()?));
        if let Err(primary)=checked{let cleanup=owner.close().await.err();return Err(IssueFailure{primary,cleanup});}Ok(owner)
    }
}

#[cfg(feature="basicswap-owned-follower-recovery")]
impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> Owner<O,P,C,R>{
    pub(super) fn recovery_watch_request(&self,policy:&follower_recovery::RecoveryPolicy)->super::Result<follower_recovery::RecoveryWatchRequest>{
        let(out,cutoff)=self.inspect(|phase,_|{let Phase::Actor(actor)=phase else{return Err(Failure::Reserved);};
            actor.vault.follower_inspection(|e,now|{let parent=e.revision.ok_or(Failure::Readback)?;let session=e.session.digest();let v=e.v4_mut()?;
                let cutoff=v.state.lock_spend.as_ref().ok_or(Failure::Reserved)?.valid_until.checked_sub(ltc_evidence::completion_budget_seconds(v.original.admission.chain_pair())).ok_or(Failure::Clock)?;
                if now>=cutoff || policy.wallet!=self.binding.wallet(){return Err(Failure::Clock);}
                let target=follower_funding::target(&v.state,&v.original.admission)?;policy.check(&target,v.original.admission.chain_pair().privacy)?;let custody=v.state.own.recovery_joint(&v.state.bound)?;
                let request=follower_recovery::RecoveryWatchRequest{preparation:policy.preparation(session,v.state.bound.graph,parent)?,address:target.address,joint_view:custody.view,restore_origin:policy.restore_origin};
                Ok(((request,cutoff),cutoff))
            })
        })?;
        if self.current()?>=cutoff{return Err(Failure::Clock);}Ok(out)
    }
}

#[cfg(feature="basicswap-owned-follower-recovery")]
impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> owned_follower_recovery::original_sealed::Sealed for Owner<O,P,C,R>{}
#[cfg(feature="basicswap-owned-follower-recovery")]
impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> owned_follower_recovery::OriginalParent for Owner<O,P,C,R>{
    fn observe_original(&self)->super::Result<owned_follower_recovery::OriginalSnapshot>{
        let mut out=self.inspect(|phase,_|{let Phase::Actor(actor)=phase else{return Err(Failure::Reserved);};actor.vault.follower_inspection(|e,now|{
            let revision=e.revision.ok_or(Failure::Readback)?;let session=e.session.digest();let v=e.v4_mut()?;
            Ok((owned_follower_recovery::OriginalSnapshot{wallet:self.binding.wallet(),session,graph:v.state.bound.graph,v4:revision,msg4:v.state.lock_spend.as_ref().ok_or(Failure::Identity)?.binding,now},v.state.bound.continuation_until()))
        })})?;let last=self.current()?;if last<out.now{return Err(Failure::Clock);}out.now=last;Ok(out)
    }
    fn original_active(&self)->bool{matches!(&*self.phase.borrow(),Phase::Actor(actor) if actor.vault.0.status.get()==Status::Idle)}
}


#[cfg(all(feature="basicswap-owned-reverse",feature="basicswap-owned-follower-recovery"))]
impl<O:CheckpointStore+'static,P:AsyncFencedStore+Clone+'static,C:Context+'static,R:CryptoRngCore+'static> Owner<O,P,C,R> {
    /// Original maker-to-follower handoff. No recovery record or caller-selected
    /// role can construct this path; the actual owned responder verifies it.
    pub(super) async fn from_reverse_responder(
        mut responder:crate::basicswap::outbox::owned_offer::reverse::BoundReverseResponder<O,C>,
        admission:admission::AdmittedPreBid,root:Zeroizing<[u8;32]>,backend:[u8;32],rng:R,
    )->super::Result<(Rc<Self>,ProtocolHandoff<O,P,C,R>)> {
        struct Acquisition<C:Context> {context:Rc<C>,armed:bool}
        impl<C:Context> Drop for Acquisition<C> {fn drop(&mut self) {if self.armed {self.context.revoke();}}}
        let context=responder.context();
        let mut acquisition=Acquisition {context:Rc::clone(&context),armed:true};
        let (original,offer_digest)=responder.original_offer(&admission).map_err(Failure::Protocol)?;
        let binding=Rc::new(Binding::reverse(&admission,backend,offer_digest).map_err(Failure::Protocol)?);
        validate_owner(&binding,context.observe().map_err(Failure::Protocol)?).map_err(Failure::Protocol)?;
        let (outbox_key,protocol_key)=binding.reverse_keys(&root).map_err(Failure::Protocol)?;
        drop(root);
        let recovery_messaging=responder.capture_recovery(&admission).await.map_err(Failure::Protocol)?;
        recovery_messaging.authenticate_archived(&outbox_key,&admission).map_err(Failure::Protocol)?;
        drop(outbox_key);
        let owner=Rc::new(Self {phase:RefCell::new(Phase::Busy),binding,context,
            protector:RefCell::new(None),sibling:RefCell::new(None),rng:RefCell::new(None),protocol_store:RefCell::new(None)});
        let reservation=Reservation {owner:Rc::clone(&owner),done:false};owner.current()?;
        let handoff=ProtocolHandoff {reservation,admission,recovery_messaging,messaging:Box::new(responder),original,rng,sibling:protocol_key};
        acquisition.armed=false;
        Ok((owner,handoff))
    }
}
