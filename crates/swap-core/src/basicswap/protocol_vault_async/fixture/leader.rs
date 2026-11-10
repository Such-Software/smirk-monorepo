//! Fixed disposable peers. Actual owned maker and accepted follower-v2 wire path.
use super::*;
use crate::basicswap::{
    self as b,
    messages::{CheckedConnect, CheckedOffer},
    negotiation::{ExpectedContext, NegotiationPayload, ProofAssembly},
    outbox::owned_offer::{OwnerContext, OwnerObservation},
    outbox::{CheckpointStore, Outbox, SessionKeys},
    protocol_vault_async::{
        admission::{AdmittedPreBid, FrozenProtocolRoute, LocalTradeIntent},
        leader_admission::{
            AdmittedLeaderBid, ApprovedInput, ApprovedOutput, LeaderHostContext,
            LeaderHostSnapshot, LeaderLiveContext, LeaderPublicContext, LeaderTemplateApproval,
            PlanObservation,
        },
        own_offer_admission::{FrozenResponderRoute, MakerApproval},
    },
};
use k256::SecretKey;
struct HandshakeStore(Option<Vec<u8>>);
impl CheckpointStore for HandshakeStore {
    async fn load(&mut self) -> b::Result<Option<Vec<u8>>> {
        Ok(self.0.clone())
    }
    async fn replace(&mut self, old: Option<[u8; 32]>, b: &[u8]) -> b::Result<()> {
        if self.0.as_deref().map(hash) != old {
            return Err(b::Error("fixture handshake CAS"));
        }
        self.0 = Some(b.to_vec());
        Ok(())
    }
}
pub(super) struct Host {
    pub(super) owner: Cell<OwnerObservation>,
    plan: Cell<PlanObservation>,
    pub(super) tick: Cell<u64>,
    revoke_plan_on_owner: Cell<bool>,
    snapshot_callback: RefCell<Option<Box<dyn FnOnce()>>>,
}
impl OwnerContext for Host {
    fn observe(&self) -> b::Result<OwnerObservation> {
        if self.revoke_plan_on_owner.replace(false) {
            let mut p = self.plan.get();
            p.active = false;
            self.plan.set(p);
        }
        let mut o = self.owner.get();
        o.now += self.tick.get();
        self.owner.set(o);
        Ok(o)
    }
}
impl LeaderHostContext for Host {
    fn observe_leader(&self) -> b::Result<LeaderHostSnapshot> {
        let callback = self.snapshot_callback.borrow_mut().take();
        if let Some(f) = callback {
            f();
        }
        let o = self.owner.get();
        let mut p = self.plan.get();
        p.now = p.now.max(o.now);
        self.plan.set(p);
        Ok(LeaderHostSnapshot { owner: o, plan: p })
    }
}
fn immediate<F: Future>(f: F) -> F::Output {
    let mut f = Box::pin(f);
    for _ in 0..4096 {
        if let Poll::Ready(v) = poll(f.as_mut()) {
            return v;
        }
    }
    panic!("bounded handshake schedule")
}
pub(super) fn run<F: Future>(backend: &Rc<RefCell<Backend>>, f: F) -> F::Output {
    let mut f = Box::pin(f);
    for _ in 0..8192 {
        if let Poll::Ready(v) = poll(f.as_mut()) {
            return v;
        }
        backend.borrow_mut().advance();
    }
    panic!("bounded leader schedule")
}
fn finish(mut d: b::MessageDraft, k: &SecretKey, rng: &mut Rng) -> b::PreparedEnvelope {
    for _ in 0..245 {
        if d.advance_work(4096).unwrap() == b::WorkProgress::Ready {
            return d.finish(k, 100, rng).unwrap();
        }
    }
    panic!("bounded peer work")
}
fn terms() -> b::Offer {
    terms_for(7)
}
fn terms_for(version: u64) -> b::Offer {
    b::Offer {
        protocol_version: version,
        coin_from: 3,
        coin_to: 9,
        amount_from: 101000,
        amount_to: 50_000_000_000,
        min_bid_amount: 101000,
        time_valid: 3600,
        lock_type: 2,
        lock_value: 7680,
        swap_type: 5,
        message_nets: "nostr".into(),
    }
}
fn template(m: &MakerApproval) -> LeaderTemplateApproval {
    LeaderTemplateApproval::new(
        m,
        [30; 32],
        [31; 20],
        vec![ApprovedInput::new([32; 32], 1, 0xfffffffd, 151500)],
        vec![
            ApprovedOutput::Swap,
            ApprovedOutput::Change {
                value: 50000,
                script: b::ltc_graph::Destination::p2wpkh([33; 20])
                    .script()
                    .into_bytes(),
            },
        ],
        500,
        3600,
    )
    .unwrap()
}
pub(super) struct LeaderStore {
    inner: FakeStore,
    pub(super) host: Rc<Host>,
    revoke_plan: Rc<Cell<bool>>,
}
impl AsyncFencedStore for LeaderStore {
    async fn acquire_create(&self, n: Namespace, o: OperationId) -> StoreResult<LeaseGrant> {
        self.inner.acquire_create(n, o).await
    }
    async fn open_observation(&self, n: Namespace, o: OperationId) -> StoreResult<Vec<u8>> {
        self.inner.open_observation(n, o).await
    }
    async fn load_under_grant(
        &self,
        g: &LeaseGrant,
        o: OperationId,
    ) -> StoreResult<Option<Vec<u8>>> {
        self.inner.load_under_grant(g, o).await
    }
    async fn compare_replace(
        &self,
        g: &LeaseGrant,
        o: OperationId,
        e: Option<[u8; 32]>,
        n: NextRecord,
    ) -> StoreResult<CommitAck> {
        self.inner.compare_replace(g, o, e, n).await
    }
    async fn readback_under_grant(&self, g: &LeaseGrant, o: OperationId) -> StoreResult<Vec<u8>> {
        self.inner.readback_under_grant(g, o).await
    }
    fn check_live(&self, g: &LeaseGrant) -> StoreResult<()> {
        self.inner.check_live(g)?;
        if self.revoke_plan.replace(false) {
            let mut p = self.host.plan.get();
            p.active = false;
            self.host.plan.set(p);
        }
        Ok(())
    }
    fn revoke(&self) {
        self.inner.revoke()
    }
    async fn quiesce_and_release(&self) -> StoreResult<()> {
        self.inner.quiesce_and_release().await
    }
}
pub(super) struct FollowerRng {
    inner: Rng,
    alter_view: bool,
}
impl CryptoRng for FollowerRng {}
impl RngCore for FollowerRng {
    fn next_u32(&mut self) -> u32 {
        self.inner.next_u32()
    }
    fn next_u64(&mut self) -> u64 {
        self.inner.next_u64()
    }
    fn fill_bytes(&mut self, b: &mut [u8]) {
        self.try_fill_bytes(b).unwrap();
    }
    fn try_fill_bytes(&mut self, b: &mut [u8]) -> std::result::Result<(), RngError> {
        self.inner.try_fill_bytes(b)?;
        if self.alter_view && self.inner.counter == 4 {
            b[31] ^= 1;
        }
        Ok(())
    }
}
pub(super) type LeaderVault = AsyncVault<LeaderStore, LeaderLiveContext<Host>, Rng>;
pub(super) struct LeaderHarness {
    pub(super) vault: LeaderVault,
    pub(super) backend: Rc<RefCell<Backend>>,
    pub(super) host: Rc<Host>,
    pub(super) entropy: Rc<Cell<usize>>,
    pub(super) session: ImmutableSession,
    pub(super) public: LeaderPublicContext,
    pub(super) store_revoke_plan: Rc<Cell<bool>>,
}
type MakerOwner = b::outbox::owned_offer::OwnedResponderMessaging<HandshakeStore, Host>;
type FollowerVault = AsyncVault<FakeStore, Rc<Live>, FollowerRng>;
pub(super) struct FollowerHarness {
    pub(super) vault: FollowerVault,
    pub(super) backend: Rc<RefCell<Backend>>,
    pub(super) live: Rc<Live>,
    pub(super) original_offer: b::ReceivedMessage,
    pub(super) bid: materializer::CommittedOutboundNegotiation,
}
fn admission_setup(follower_offset: u64) -> (MakerOwner, AdmittedLeaderBid, Rc<Host>) {
    let (maker, admitted, host, _) = admission_setup_full(follower_offset, 7);
    (maker, admitted, host)
}
fn admission_setup_full(
    follower_offset: u64,
    version: u64,
) -> (MakerOwner, AdmittedLeaderBid, Rc<Host>, FollowerHarness) {
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    let key = |n| SecretKey::from_slice(&[n; 32]).unwrap();
    let discovery = key(12);
    let taker = key(15);
    let taker_route = key(16);
    let approval = MakerApproval::new(
        [1; 32],
        [2; 32],
        &terms_for(version),
        1000,
        260000000,
        5000,
        SignerRole::Leader,
        Direction::LtcForWow,
    )
    .unwrap();
    let plan = template(&approval);
    let host = Rc::new(Host {
        owner: Cell::new(OwnerObservation {
            scope: [3; 32],
            approval: approval.commitment(),
            generation: 1,
            now: 100,
            active: true,
        }),
        plan: Cell::new(PlanObservation {
            commitment: plan.commitment(),
            generation: 1,
            now: 100,
            active: true,
        }),
        tick: Cell::new(0),
        revoke_plan_on_owner: Cell::new(false),
        snapshot_callback: RefCell::new(None),
    });
    let mut owner = immediate(Outbox::create_owned(
        HandshakeStore(None),
        Zeroizing::new([4; 32]),
        [3; 32],
        approval.clone(),
        host.as_ref(),
        &mut rng,
    ))
    .unwrap();
    let own = immediate(owner.enqueue_owned_offer(
        &approval,
        &discovery.public_key(),
        host.as_ref(),
        &mut rng,
    ))
    .unwrap();
    let received = b::receive(own.bytes(), &discovery, 100).unwrap();
    let checked = CheckedOffer::from_received(&received, 100).unwrap();
    let request = finish(
        b::prepare_request(
            &checked.advertisement,
            &b::MessageContext {
                sender: &taker,
                recipient: &k256::PublicKey::from_sec1_bytes(&checked.advertisement.sender)
                    .unwrap(),
                event_signer: &taker_route,
                address_prefix: b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: 100,
                ttl_seconds: 3600,
            },
            &mut rng,
        )
        .unwrap(),
        &taker_route,
        &mut rng,
    );
    let req = owner
        .receive_owned_request(request.as_bytes(), host.as_ref())
        .unwrap();
    let ack =
        immediate(owner.enqueue_owned_ack(&own, &req, &approval, host.as_ref(), &mut rng)).unwrap();
    let ack_received = b::receive(ack.bytes(), &taker, 100).unwrap();
    let ack_checked = CheckedConnect::from_received(&ack_received, b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX, 100).unwrap();
    let route = FrozenResponderRoute::from_responder(&own, &req, ack, &approval, 100).unwrap();
    let mut maker = immediate(owner.pin_owned_responder(route, Rc::clone(&host))).unwrap();
    let mut follower = immediate(Outbox::create(
        HandshakeStore(None),
        Zeroizing::new([20; 32]),
        [21; 32],
        100,
        &mut rng,
    ))
    .unwrap();
    let connection = immediate(follower.enqueue_checked_connection(
        &request,
        SessionKeys {
            messaging: taker,
            route: taker_route,
        },
        &checked,
        100,
        &mut rng,
    ))
    .unwrap();
    immediate(follower.next_delivery(100, &mut rng))
        .unwrap()
        .unwrap();
    immediate(follower.accept_ack(&connection.event_id, &ack_checked.connection, 100, &mut rng))
        .unwrap();
    let intent = LocalTradeIntent::new(
        [22; 32],
        [23; 32],
        terms_for(version),
        [24; 20],
        3600,
        SignerRole::Follower,
        Direction::LtcForWow,
    )
    .unwrap();
    let route =
        FrozenProtocolRoute::from_requester(&checked, &connection, &ack_checked, &intent, 100)
            .unwrap();
    let admitted = AdmittedPreBid::new(checked, route, intent, 100).unwrap();
    let messaging =
        immediate(follower.pin_protocol_connection(&connection, &admitted, 100)).unwrap();
    let follower_backend = Rc::new(RefCell::new(Backend::new()));
    let live = Rc::new(Live {
        tick: Cell::new(0),
        value: Cell::new(LiveObservation {
            session: admitted.session.digest(),
            generation: 1,
            now: 100,
        }),
        reads: Cell::new(0),
        callback: RefCell::new(None),
        callback_after: Cell::new(0),
    });
    let mut follower_rng = Rng::new(Rc::new(Cell::new(0)));
    follower_rng.counter = if follower_offset == u64::MAX {
        0
    } else {
        follower_offset
    };
    let follower_rng = FollowerRng {
        inner: follower_rng,
        alter_view: follower_offset == u64::MAX,
    };
    let follower_vault = AsyncVault::new_follower(
        FakeStore(Rc::clone(&follower_backend)),
        Rc::clone(&live),
        admitted,
        Box::new(messaging),
        1,
        Zeroizing::new([25; 32]),
        follower_rng,
    );
    run(
        &follower_backend,
        follower_vault.begin(Request::CreateV2).unwrap(),
    )
    .unwrap();
    run(
        &follower_backend,
        follower_vault.begin(Request::ReserveDleag).unwrap(),
    )
    .unwrap();
    let PublicResult::FollowerCommitted(bid) = run(
        &follower_backend,
        follower_vault.begin(Request::MaterializeFollower).unwrap(),
    )
    .unwrap() else {
        panic!("follower bundle")
    };
    maker.receive_follower_bid(&bid.envelopes[0].bytes).unwrap();
    for e in &bid.envelopes[1..] {
        maker.accept_follower_split(&e.bytes).unwrap();
    }
    let (parent, proof) = maker.verified_follower().unwrap();
    assert_eq!(proof.proof_sha256(), &bid.proof_digest);
    let admission =
        AdmittedLeaderBid::new(maker.route(), approval, plan, parent, proof, 100).unwrap();
    (
        maker,
        admission,
        host,
        FollowerHarness {
            vault: follower_vault,
            backend: follower_backend,
            live,
            original_offer: received,
            bid,
        },
    )
}
fn setup() -> LeaderHarness {
    setup_exchange().0
}
pub(super) fn setup_exchange() -> (LeaderHarness, FollowerHarness) {
    setup_exchange_with_offset(0, 7)
}
#[cfg(feature = "basicswap-native-refund")]
pub(super) fn setup_refund_exchange() -> (LeaderHarness, FollowerHarness) {
    // A fixed publicly known fixture stream, never a retry or low-R search.
    setup_exchange_with_offset(100, 7)
}
#[cfg(all(test, feature = "basicswap-native-refund"))]
pub(super) fn setup_refund_exchange_v8() -> (LeaderHarness, FollowerHarness) {
    setup_exchange_with_offset(100, 8)
}
fn setup_exchange_with_offset(offset: u64, version: u64) -> (LeaderHarness, FollowerHarness) {
    let (maker, admission, host, follower) = admission_setup_full(offset, version);
    let messaging = maker.bind(&admission).unwrap();
    let session = admission.session.clone();
    let public = admission.public.clone();
    let backend = Rc::new(RefCell::new(Backend::new()));
    let entropy = Rc::new(Cell::new(0));
    let mut leader_rng = Rng::new(Rc::clone(&entropy));
    leader_rng.counter = 10_000;
    let store_revoke_plan = Rc::new(Cell::new(false));
    let vault = LeaderVault::new_leader(
        LeaderStore {
            inner: FakeStore(Rc::clone(&backend)),
            host: Rc::clone(&host),
            revoke_plan: Rc::clone(&store_revoke_plan),
        },
        Rc::clone(&host),
        admission,
        Box::new(messaging),
        1,
        Zeroizing::new([40; 32]),
        leader_rng,
    );
    (
        LeaderHarness {
            vault,
            backend,
            host,
            entropy,
            session,
            public,
            store_revoke_plan,
        },
        follower,
    )
}
fn complete(advance: bool) -> ([u8; 32], String) {
    let h = setup();
    h.host.tick.set(u64::from(advance));
    assert_eq!(h.entropy.get(), 0);
    drop(h.vault.begin(Request::CreateV3).unwrap());
    assert_eq!(h.entropy.get(), 0);
    let PublicResult::LeaderCreated { signing_public_key } =
        run(&h.backend, h.vault.begin(Request::CreateV3).unwrap()).unwrap()
    else {
        panic!("created")
    };
    let PublicResult::LeaderCommitted(bundle) = run(
        &h.backend,
        h.vault.begin(Request::MaterializeLeader).unwrap(),
    )
    .unwrap() else {
        panic!("committed")
    };
    assert_eq!(bundle.session, h.session.digest());
    assert_eq!(bundle.public, signing_public_key);
    assert_ne!(bundle.operation, [0; 32]);
    let now = h.host.owner.get().now;
    let taker = SecretKey::from_slice(&[15; 32]).unwrap();
    let parent =
        b::negotiation::receive_negotiation(&bundle.envelopes[0].bytes, &taker, now).unwrap();
    let context = ExpectedContext {
        scope: h.session.scope,
        direction: Direction::LtcForWow,
        offer_id: h.session.offer_id,
        bid_id: h.public.bid_id,
        expected_sender: h.session.leader_messaging,
        expected_recipient: h.session.follower_messaging,
        expected_route_signer: h.session.leader_route,
        deadline: h.session.deadline,
    };
    parent.check_binding(&context, now).unwrap();
    let NegotiationPayload::Accept(accept) = parent.payload() else {
        panic!("real Accept")
    };
    assert_eq!(accept.bid_id, h.public.bid_id);
    assert_ne!(parent.id(), &h.public.bid_id);
    let mut assembly = ProofAssembly::new(context, &parent, now).unwrap();
    for e in &bundle.envelopes[1..] {
        let split = b::negotiation::receive_negotiation(&e.bytes, &taker, now).unwrap();
        let NegotiationPayload::Split(s) = split.payload() else {
            panic!("split")
        };
        assert_eq!(s.subtype, 2);
        assert_eq!(s.bid_id, h.public.bid_id);
        assert_eq!(s.parent_id, *parent.id());
        assembly.push(&split, now).unwrap();
    }
    let verified = b::verification::verify_negotiated_dleag(&mut assembly, &parent, now).unwrap();
    assert_eq!(verified.proof_sha256(), &bundle.proof_digest);
    let graph = h
        .public
        .template
        .resolve(
            &h.public.maker,
            accept.pkal,
            h.public.kaf.as_slice().try_into().unwrap(),
            h.public.destination,
        )
        .unwrap();
    assert_eq!(graph.lock, *accept.lock_tx);
    assert_eq!(graph.refund, *accept.refund_tx);
    assert_eq!(graph.refund_spend, *accept.refund_spend_tx);
    assert_eq!(graph.lock_script, *accept.lock_script);
    assert_eq!(graph.refund_script, *accept.refund_script);
    assert_eq!(graph.digest, bundle.graph_digest);
    plain_refund::verify(
        &accept.pkal,
        &graph.sighash,
        &accept.leader_refund_signature,
    )
    .unwrap();
    assert!(accept.leader_refund_signature.len() <= 72);
    let observed = run(
        &h.backend,
        state_leader::open_observation_v3(
            &FakeStore(Rc::clone(&h.backend)),
            &[40; 32],
            &h.session,
            &h.public,
        ),
    )
    .unwrap();
    assert!(observed.stage == state_leader::Stage::Committed);
    assert_eq!(observed.signing_public, signing_public_key);
    assert!(observed.revision >= 6);
    {
        let engine = h.vault.0.engine.borrow();
        let StateEngine::LeaderV3(v) = &engine.as_ref().unwrap().flavor else {
            panic!("v3")
        };
        let stages: Vec<_> = h
            .backend
            .borrow()
            .writes
            .iter()
            .map(|raw| state_leader::decode(raw, &[40; 32], v).unwrap().stage)
            .collect();
        assert!(
            stages
                == vec![
                    state_leader::Stage::Created,
                    state_leader::Stage::ProofStarted,
                    state_leader::Stage::ProofCommitted,
                    state_leader::Stage::RefundStarted,
                    state_leader::Stage::RefundCommitted,
                    state_leader::Stage::Committed
                ]
        );
    }
    let proof = {
        let e = h.vault.0.engine.borrow();
        let StateEngine::LeaderV3(v) = &e.as_ref().unwrap().flavor else {
            panic!("v3")
        };
        hex::encode(&v.state.as_ref().unwrap().proof)
    };
    let packet=serde_json::json!({"proof":proof,"leader":hex::encode(accept.pkal),"follower":hex::encode(&h.public.kaf),"lock":hex::encode(&graph.lock),"refund":hex::encode(&graph.refund),"refund_spend":hex::encode(&graph.refund_spend),"lock_script":hex::encode(&graph.lock_script),"refund_script":hex::encode(&graph.refund_script),"signature":hex::encode(&accept.leader_refund_signature),"amount":h.public.maker.script_amount(),"fee_rate":h.public.maker.script_fee(),"delay":(1u32<<22)|15,"leader_destination":hex::encode([31;20]),"sighash":hex::encode(graph.sighash)}).to_string();
    assert!(run(
        &h.backend,
        h.vault.begin(Request::MaterializeLeader).unwrap()
    )
    .is_err());
    let mut digest = Sha256::new();
    digest.update(bundle.proof_digest);
    digest.update(bundle.graph_digest);
    for e in bundle.envelopes {
        digest.update(e.event_id);
    }
    (digest.finalize().into(), packet)
}
pub fn end_to_end() -> [u8; 32] {
    complete(false).0
}
pub fn stock_public() -> String {
    complete(false).1
}
#[test]
fn native_leader_actual_owned_offer_bid_accept_peer_verified() {
    complete(false);
}
#[test]
fn native_leader_advancing_clock_keeps_all_outputs_inside_deadline() {
    complete(true);
}

#[test]
fn native_leader_cross_bid_same_route_refuses_before_entropy() {
    let (owner, a, _) = admission_setup(0);
    let (_, other, _) = admission_setup(1000);
    assert_eq!(a.public.ack_event, other.public.ack_event);
    assert_ne!(a.public.bid_id, other.public.bid_id);
    assert!(owner.bind(&other).is_err());
}
#[test]
fn native_leader_owner_callback_cannot_revoke_plan_then_revive() {
    let h = setup();
    h.host.revoke_plan_on_owner.set(true);
    assert!(run(&h.backend, h.vault.begin(Request::CreateV3).unwrap()).is_err());
    assert_eq!(h.entropy.get(), 0);
    let mut p = h.host.plan.get();
    p.active = true;
    h.host.plan.set(p);
    assert!(h.vault.begin(Request::CreateV3).is_err());
}
#[test]
fn native_leader_snapshot_callback_revokes_actor() {
    let h = setup();
    let a = Rc::clone(&h.vault.0);
    *h.host.snapshot_callback.borrow_mut() = Some(Box::new(move || {
        a.status.set(Status::Revoked);
        a.store.revoke();
    }));
    assert!(run(&h.backend, h.vault.begin(Request::CreateV3).unwrap()).is_err());
    assert_eq!(h.entropy.get(), 0);
    assert!(h.vault.begin(Request::CreateV3).is_err());
}
#[test]
fn native_leader_plan_and_owner_context_changes_refuse_without_entropy() {
    for variant in 0..6 {
        let h = setup();
        let mut p = h.host.plan.get();
        let mut o = h.host.owner.get();
        match variant {
            0 => p.commitment[0] ^= 1,
            1 => p.generation += 1,
            2 => p.active = false,
            3 => o.scope[0] ^= 1,
            4 => o.approval[0] ^= 1,
            _ => o.now = 99,
        }
        h.host.plan.set(p);
        h.host.owner.set(o);
        assert!(run(&h.backend, h.vault.begin(Request::CreateV3).unwrap()).is_err());
        assert_eq!(h.entropy.get(), 0);
    }
}
#[test]
fn native_leader_polled_cancellation_poisoned_and_lease_quiesces() {
    let h = setup();
    let mut op = Box::pin(h.vault.begin(Request::CreateV3).unwrap());
    assert!(poll(op.as_mut()).is_pending());
    drop(op);
    assert!(h.vault.begin(Request::CreateV3).is_err());
    run(&h.backend, h.vault.quiesce_and_release()).unwrap();
    assert!(h.backend.borrow().fence.is_none());
}
#[test]
fn native_leader_each_commit_and_readback_cancellation_has_no_bundle() {
    for kind in [Kind::Commit, Kind::Readback] {
        for target in 1..=5 {
            let h = setup();
            run(&h.backend, h.vault.begin(Request::CreateV3).unwrap()).unwrap();
            let mut op = Box::pin(h.vault.begin(Request::MaterializeLeader).unwrap());
            let mut count = 0;
            let mut serial = 0;
            for _ in 0..8192 {
                assert!(poll(op.as_mut()).is_pending());
                let hit = {
                    let b = h.backend.borrow();
                    b.jobs
                        .back()
                        .filter(|j| {
                            j.serial != serial && j.command.kind == kind && j.phase == Phase::Queued
                        })
                        .map(|j| j.serial)
                };
                if let Some(n) = hit {
                    serial = n;
                    count += 1;
                    if count == target {
                        break;
                    }
                }
                h.backend.borrow_mut().advance();
            }
            assert_eq!(count, target);
            drop(op);
            assert!(h.vault.begin(Request::MaterializeLeader).is_err());
            run(&h.backend, h.vault.quiesce_and_release()).unwrap();
            assert!(h.backend.borrow().fence.is_none());
        }
    }
}
#[test]
fn native_leader_final_readback_revocation_never_exposes_bundle() {
    let h = setup();
    run(&h.backend, h.vault.begin(Request::CreateV3).unwrap()).unwrap();
    let mut op = Box::pin(h.vault.begin(Request::MaterializeLeader).unwrap());
    let mut triggered = false;
    for _ in 0..8192 {
        match poll(op.as_mut()) {
            Poll::Ready(v) => {
                assert!(triggered && v.is_err());
                break;
            }
            Poll::Pending => {}
        }
        let final_read = {
            let b = h.backend.borrow();
            b.writes.len() == 6
                && b.jobs
                    .back()
                    .is_some_and(|j| j.command.kind == Kind::Readback)
        };
        if final_read && !triggered {
            let mut p = h.host.plan.get();
            p.active = false;
            h.host.plan.set(p);
            triggered = true;
        }
        h.backend.borrow_mut().advance();
    }
    assert!(triggered);
    assert!(h.vault.begin(Request::MaterializeLeader).is_err());
}
#[test]
fn native_leader_unknown_commit_and_changed_readback_poison() {
    for fault in [
        Fault::UnknownAfterCommit,
        Fault::WrongFenceAck,
        Fault::OldOperationAck,
        Fault::TamperReadback,
        Fault::StaleFence,
    ] {
        let h = setup();
        run(&h.backend, h.vault.begin(Request::CreateV3).unwrap()).unwrap();
        h.backend.borrow_mut().fault = fault;
        assert!(run(
            &h.backend,
            h.vault.begin(Request::MaterializeLeader).unwrap()
        )
        .is_err());
        assert!(h.vault.begin(Request::MaterializeLeader).is_err());
    }
}

#[test]
fn native_leader_workspace_precedes_entropy_and_is_retained() {
    use crate::basicswap::dleag252_primitives::producer::{
        fail_next_workspace, workspace_attempts,
    };
    let h = setup();
    let before = workspace_attempts();
    fail_next_workspace();
    assert!(run(&h.backend, h.vault.begin(Request::CreateV3).unwrap()).is_err());
    assert_eq!(h.entropy.get(), 0);
    assert_eq!(workspace_attempts(), before + 1);
    let h = setup();
    let before = workspace_attempts();
    run(&h.backend, h.vault.begin(Request::CreateV3).unwrap()).unwrap();
    {
        let e = h.vault.0.engine.borrow();
        let e = e.as_ref().unwrap();
        assert_eq!(e.rng.workspace_at_first_draw, Some(before + 1));
        let StateEngine::LeaderV3(v) = &e.flavor else {
            panic!("v3")
        };
        assert!(v.workspace.is_some());
    }
    run(
        &h.backend,
        h.vault.begin(Request::MaterializeLeader).unwrap(),
    )
    .unwrap();
    assert_eq!(workspace_attempts(), before + 1);
}
#[test]
fn native_leader_joint_key_stock_checks_and_local_identity_policy() {
    use curve25519_dalek::{constants::ED25519_BASEPOINT_POINT, scalar::Scalar};
    let (_, a, _) = admission_setup(0);
    let mut c = a.public;
    let value = |n: u64| {
        let mut b = Scalar::from(n).to_bytes();
        b.reverse();
        b
    };
    let q = (ED25519_BASEPOINT_POINT * Scalar::from(100u64))
        .compress()
        .to_bytes();
    c.peer_q = (ED25519_BASEPOINT_POINT * Scalar::from(101u64))
        .compress()
        .to_bytes();
    let kal = SecretKey::from_slice(&[56; 32])
        .unwrap()
        .public_key()
        .to_sec1_bytes();
    assert!(state_leader::check_joint(&c, &kal, &q, &value(10), &value(11)).is_ok());
    assert!(state_leader::check_joint(&c, &kal, &q, &value(10), &value(10)).is_err());
    assert!(state_leader::check_joint(&c, &c.kaf, &q, &value(10), &value(11)).is_err());
    let mut opposite = (-Scalar::from(10u64)).to_bytes();
    opposite.reverse();
    assert!(state_leader::check_joint(&c, &kal, &q, &value(10), &opposite).is_err());
    c.peer_q = q;
    assert!(state_leader::check_joint(&c, &kal, &q, &value(10), &value(11)).is_err());
    c.peer_q = (-ED25519_BASEPOINT_POINT * Scalar::from(100u64))
        .compress()
        .to_bytes();
    assert!(state_leader::check_joint(&c, &kal, &q, &value(10), &value(11)).is_err());
}

#[test]
fn native_leader_same_proof_changed_private_view_parent_refuses() {
    let (owner, a, _) = admission_setup(0);
    let (_, other, _) = admission_setup(u64::MAX);
    assert_eq!(a.public.ack_event, other.public.ack_event);
    assert_eq!(a.public.peer_proof, other.public.peer_proof);
    assert_eq!(a.public.kaf, other.public.kaf);
    assert_eq!(a.public.peer_p, other.public.peer_p);
    assert_eq!(a.public.peer_q, other.public.peer_q);
    assert_ne!(a.public.bid_id, other.public.bid_id);
    assert_ne!(a.peer_view.as_slice(), other.peer_view.as_slice());
    assert!(owner.bind(&other).is_err());
}
#[test]
fn native_leader_store_callback_cannot_revoke_plan_then_revive() {
    let h = setup();
    run(&h.backend, h.vault.begin(Request::CreateV3).unwrap()).unwrap();
    h.store_revoke_plan.set(true);
    assert!(run(
        &h.backend,
        h.vault.begin(Request::MaterializeLeader).unwrap()
    )
    .is_err());
    let mut p = h.host.plan.get();
    p.active = true;
    h.host.plan.set(p);
    assert!(h.vault.begin(Request::MaterializeLeader).is_err());
}

#[test]
fn native_leader_unsupported_fee_is_rejected_before_vault_entropy() {
    let maker = MakerApproval::new(
        [1; 32],
        [2; 32],
        &terms(),
        10_000_001,
        260000000,
        5000,
        SignerRole::Leader,
        Direction::LtcForWow,
    )
    .unwrap();
    assert!(LeaderTemplateApproval::new(
        &maker,
        [30; 32],
        [31; 20],
        vec![ApprovedInput::new([32; 32], 1, 0xfffffffd, 151500)],
        vec![
            ApprovedOutput::Swap,
            ApprovedOutput::Change {
                value: 50000,
                script: b::ltc_graph::Destination::p2wpkh([33; 20])
                    .script()
                    .into_bytes()
            }
        ],
        500,
        3600
    )
    .is_err());
}
