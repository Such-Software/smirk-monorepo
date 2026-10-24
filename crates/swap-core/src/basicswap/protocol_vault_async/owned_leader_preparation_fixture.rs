//! Fixed disposable peers and original scheduler. Public proof bytes are reused.
use super::super::{
    fenced_outbox::FencedOutboxStore,
    own_offer_admission::MakerApproval,
    owned_leader_preparation::{self as preparation, TemplateClaim},
    owned_messaging::{Bridge, MessagingContext},
    owner_keys::OwnedStoreBinding,
};
use super::*;
use crate::basicswap::{
    self as b,
    messages::{CheckedConnect, CheckedOffer},
    negotiation::{
        Bid, NegotiationPayload, Split, ViewShare, CHUNK_LENGTHS, PREFIX_BYTES, PROOF_BYTES,
    },
    outbox::{
        owned_offer::{OwnerContext, OwnerObservation},
        Outbox,
    },
};
use k256::{PublicKey, SecretKey};
const PUBLIC: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/basicswap-verification/public-fixture.bin"
));
type OutboxStore = FencedOutboxStore<FakeStore>;
struct Lifetime {
    binding: OwnedStoreBinding,
    store: OutboxStore,
    now: Cell<u64>,
    last: Cell<u64>,
    plan: Cell<[u8; 32]>,
    live: Cell<bool>,
    initialized: Cell<bool>,
}
impl OwnerContext for Lifetime {
    fn observe(&self) -> b::Result<OwnerObservation> {
        let now = self.now.get();
        if !self.live.get()
            || now < self.last.get()
            || now >= if self.binding.is_initial_trade() { self.binding.deadline() } else { 130 }
            || (self.initialized.get() && self.store.check_authority().is_err())
        {
            self.live.set(false);
            self.store.revoke();
            return Err(b::Error("fixed leader owner refused"));
        }
        self.last.set(now);
        Ok(OwnerObservation {
            scope: self.binding.namespace(),
            approval: self.binding.approval().unwrap().commitment(),
            generation: self.binding.generation(),
            now,
            active: true,
        })
    }
}
impl MessagingContext for Lifetime {
    fn revoke(&self) {
        self.live.set(false);
        self.store.revoke();
    }
    fn deadline(&self) -> u64 {
        130
    }
}
impl leader_admission::LeaderHostContext for Lifetime {
    fn observe_leader(&self) -> b::Result<leader_admission::LeaderHostSnapshot> {
        let owner = self.observe()?;
        Ok(leader_admission::LeaderHostSnapshot {
            owner,
            plan: leader_admission::PlanObservation {
                commitment: self.plan.get(),
                generation: owner.generation,
                now: owner.now,
                active: true,
            },
        })
    }
}
fn run<F: Future>(backend: &Rc<RefCell<Backend>>, work: F) -> F::Output {
    let mut work = Box::pin(work);
    for _ in 0..16384 {
        if let Poll::Ready(value) = poll(work.as_mut()) {
            return value;
        }
        backend.borrow_mut().advance();
    }
    panic!("fixed leader preparation scheduler exceeded bound")
}
fn peer(label: &[u8]) -> SecretKey {
    SecretKey::from_slice(&hash(label)).expect("fixed disposable peer scalar")
}
fn discovery() -> SecretKey {
    peer(b"Smirk/owned-messaging/synthetic-discovery/v1")
}
fn taker() -> SecretKey {
    peer(b"Smirk/owned-messaging/synthetic-taker/v1")
}
fn route() -> SecretKey {
    peer(b"Smirk/owned-messaging/synthetic-route/v1")
}
fn finish(
    mut draft: b::MessageDraft,
    signer: &SecretKey,
    now: u64,
    rng: &mut Rng,
) -> b::Result<b::PreparedEnvelope> {
    for _ in 0..4096 {
        if draft.advance_work(4096)? == b::WorkProgress::Ready {
            return draft.finish(signer, now, rng);
        }
    }
    Err(b::Error("fixed leader peer work bound"))
}
fn request(offer: &[u8], now: u64) -> b::Result<Vec<u8>> {
    Ok(request_frame(offer, now)?.as_bytes().to_vec())
}
fn request_frame(offer: &[u8], now: u64) -> b::Result<b::PreparedEnvelope> {
    let received = b::receive(offer, &discovery(), now)?;
    let checked = CheckedOffer::from_received(&received, now)?;
    let recipient = PublicKey::from_sec1_bytes(&checked.advertisement.sender)
        .map_err(|_| b::Error("fixed leader peer recipient"))?;
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    let sender = taker();
    let signer = route();
    let draft = b::prepare_request(
        &checked.advertisement,
        &b::MessageContext {
            sender: &sender,
            recipient: &recipient,
            event_signer: &signer,
            address_prefix: 118,
            sent: now,
            ttl_seconds: 3600,
        },
        &mut rng,
    )?;
    finish(draft, &signer, now, &mut rng)
}
fn bid_frames(offer: &[u8], ack: &[u8], now: u64) -> b::Result<Vec<Vec<u8>>> {
    let received = b::receive(offer, &discovery(), now)?;
    let checked = CheckedOffer::from_received(&received, now)?;
    let received_ack = b::receive(ack, &taker(), now)?;
    let checked_ack = CheckedConnect::from_received(&received_ack, 118, now)?;
    if checked_ack.connection.offer_id != checked.advertisement.id
        || checked_ack.connection.sender != checked.advertisement.sender
    {
        return Err(b::Error("fixed leader peer ACK differs"));
    }
    let sender = taker();
    let signer = route();
    let recipient = PublicKey::from_sec1_bytes(&checked.advertisement.sender)
        .map_err(|_| b::Error("fixed leader peer recipient"))?;
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    let mut view = curve25519_dalek::scalar::Scalar::from_bytes_mod_order(hash(
        b"Smirk/fixed-leader-preparation/view/v1",
    ))
    .to_bytes();
    view.reverse();
    let bid = NegotiationPayload::Bid(Bid {
        protocol_version: 7,
        offer_id: checked.advertisement.id,
        time_valid: 3600,
        amount: checked.advertisement.terms.amount_from,
        amount_to: checked.advertisement.terms.amount_to,
        pkaf: PUBLIC[49089..49122]
            .try_into()
            .expect("retained public signing key"),
        kbvf: ViewShare::from_bytes(Zeroizing::new(view)),
        kbsf_dleag: Zeroizing::new(PUBLIC[..PREFIX_BYTES].to_vec()),
        dest_af: Zeroizing::new(
            hash(b"Smirk/fixed-leader-preparation/destination/v1")[..20].to_vec(),
        ),
        message_nets: "nostr".into(),
    });
    let context = b::MessageContext {
        sender: &sender,
        recipient: &recipient,
        event_signer: &signer,
        address_prefix: 118,
        sent: now,
        ttl_seconds: 3600,
    };
    let draft =
        b::outbound::encrypt_leader_preparation_fixture(&bid.encode()?, &context, &mut rng)?;
    let parent = finish(draft, &signer, now, &mut rng)?;
    let parent_id = *parent.id();
    let mut frames = vec![parent.as_bytes().to_vec()];
    let mut offset = PREFIX_BYTES;
    for (index, length) in CHUNK_LENGTHS.into_iter().enumerate() {
        let split = NegotiationPayload::Split(Split {
            bid_id: parent_id,
            parent_id,
            subtype: 1,
            sequence: index as u64 + 1,
            dleag: Zeroizing::new(PUBLIC[offset..offset + length].to_vec()),
        });
        let draft =
            b::outbound::encrypt_leader_preparation_fixture(&split.encode()?, &context, &mut rng)?;
        frames.push(finish(draft, &signer, now, &mut rng)?.as_bytes().to_vec());
        offset += length;
    }
    if offset != PROOF_BYTES {
        return Err(b::Error("fixed retained proof length differs"));
    }
    Ok(frames)
}
fn binding() -> OwnedStoreBinding {
    #[cfg(test)]
    {
        OwnedStoreBinding::from_test_claim(&super::owned_messaging::fixed_claim())
            .expect("fixed owned binding")
    }
    #[cfg(all(
        not(test),
        target_arch = "wasm32",
        feature = "browser-owned-leader-preparation-fixtures"
    ))]
    {
        super::super::browser_owner::fixed_fixture_binding()
    }
}
type Setup = (
    Rc<Bridge<OutboxStore, Lifetime, Rng>>,
    Rc<Lifetime>,
    Rc<RefCell<Backend>>,
    Zeroizing<[u8; 32]>,
);
fn setup() -> Setup { setup_policy(false) }
fn setup_policy(trade: bool) -> Setup {
    let binding = if trade {
        #[cfg(test)] { let mut claim: serde_json::Value = serde_json::from_str(&super::owned_messaging::fixed_claim()).unwrap();
            claim["mode"] = "create-trade".into(); OwnedStoreBinding::from_test_claim(&claim.to_string()).unwrap() }
        #[cfg(not(test))] { panic!("initial trade scheduler is native test only") }
    } else { binding() };
    let backend = Rc::new(RefCell::new(Backend::new()));
    let store = OutboxStore::new(FakeStore(backend.clone()), &binding);
    let life = Rc::new(Lifetime {
        binding,
        store: store.clone(),
        now: Cell::new(100),
        last: Cell::new(100),
        plan: Cell::new([0; 32]),
        live: Cell::new(true),
        initialized: Cell::new(false),
    });
    let maker: MakerApproval = life.binding.approval().unwrap().clone();
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    let mut root = Zeroizing::new([0; 32]);
    rng.fill_bytes(root.as_mut());
    let sibling = life.binding.protocol_sibling(&root);
    let protector = life.binding.protector(&root);
    assert!(*sibling != *protector);
    let journal = run(
        &backend,
        async {
            if let Some(policy) = life.binding.take_initial_trade_policy() {
                assert!(life.binding.take_initial_trade_policy().is_none());
                Outbox::create_owned_trade(store, protector, life.binding.namespace(), maker.clone(), life.as_ref(), &mut rng, policy).await
            } else { Outbox::create_owned(store, protector, life.binding.namespace(), maker.clone(), life.as_ref(), &mut rng).await }
        },
    )
    .expect("fixed original create");
    life.initialized.set(true);
    (
        Bridge::new(journal, maker, life.clone(), rng),
        life,
        backend,
        sibling,
    )
}
fn template() -> TemplateClaim {
    let txid = hex::encode(std::array::from_fn::<_, 32, _>(|i| {
        u8::try_from(i).expect("bounded public vector")
    }));
    serde_json::from_value(serde_json::json!({"approvalId32":hex::encode(hash(b"fixed-leader-template")),"destination20":hex::encode(&hash(b"fixed-leader-destination")[..20]),
        "inputs":[{"txid":txid,"vout":300,"sequence":4294967293u32,"value":"151500"}],
        "change":{"value":"50000","script":hex::encode([&[0u8,20][..],&hash(b"fixed-leader-change")[..20]].concat())},"maxFee":"500","deadline":"130"})).expect("fixed typed template")
}
type LeaderActor = AsyncVault<FakeStore, leader_admission::LeaderLiveContext<Lifetime>, Rng>;
type ActorSetup = (
    Rc<LeaderActor>,
    Rc<Lifetime>,
    Rc<RefCell<Backend>>,
    Rc<RefCell<Backend>>,
);
fn actor() -> ActorSetup { actor_policy(false) }
fn actor_policy(trade: bool) -> ActorSetup { actor_with_peer(trade, false) }
fn actor_with_peer(trade: bool, live_peer: bool) -> ActorSetup {
    #[cfg(all(test, feature = "basicswap-owned-leader-continuation"))]
    if live_peer { continuation::reset_independent_test(); }
    let (bridge, life, outbox, sibling) = if trade { setup_policy(true) } else { setup() };
    let offer = run(&outbox, bridge.prepare(discovery().public_key())).expect("original OFFER");
    #[cfg(feature = "basicswap-owned-leader-continuation")]
    let request = if live_peer { continuation::connect(&offer.wire, 100).unwrap() } else { request(&offer.wire, 100).unwrap() };
    #[cfg(not(feature = "basicswap-owned-leader-continuation"))]
    let request = { let _ = live_peer; request(&offer.wire, 100).unwrap() };
    let ack = run(&outbox, bridge.answer(request)).expect("original ACK");
    assert!(bridge.retained());
    let (owner, maker, rng) = bridge
        .take_retained_for_leader()
        .expect("same retained owner");
    assert!(!bridge.retained());
    assert!(bridge.take_retained_for_leader().is_err());
    let template = template().approval(&maker).expect("typed template");
    life.plan.set(template.commitment());
    #[cfg(feature = "basicswap-owned-leader-continuation")]
    let frames = if live_peer { continuation::bid(&ack.wire, 100).unwrap() } else { bid_frames(&offer.wire, &ack.wire, 100).unwrap() };
    #[cfg(not(feature = "basicswap-owned-leader-continuation"))]
    let frames = bid_frames(&offer.wire, &ack.wire, 100).expect("authenticated Bid and splits");
    let admitted = preparation::admit(
        owner,
        maker,
        template,
        &frames[0],
        &frames[1..],
        life.as_ref(),
    )
    .expect("actual verified leader admission");
    let protector = life
        .binding
        .protocol_protector(sibling, &admitted.admitted.session);
    let backend = Rc::new(RefCell::new(Backend::new()));
    let actor = Rc::new(AsyncVault::new_leader(
        FakeStore(backend.clone()),
        life.clone(),
        admitted.admitted,
        admitted.messaging,
        life.binding.generation(),
        protector,
        rng,
    ));
    (actor, life, backend, outbox)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "basicswap-owned-leader-continuation")]
    #[test]
    fn owned_continuation_same_original_owner_and_peer_reach_prepared_without_reconstruction() {
        let started = std::time::Instant::now();
        let (actor, life, backend, outbox) = actor_with_peer(true, true);
        run(&backend, actor.begin(Request::CreateV3).unwrap()).unwrap();
        let PublicResult::LeaderPreview(before) = run(&backend, actor.begin(Request::LeaderPreview).unwrap()).unwrap() else { panic!("preview"); };
        #[cfg(feature = "basicswap-owned-leader-recovery")]
        let created = { let engine = actor.0.engine.borrow(); let engine = engine.as_ref().unwrap();
            let StateEngine::LeaderV3(v) = &engine.flavor else { panic!("original V3"); };
            (engine.revision.unwrap(), v.state.as_ref().unwrap().revision) };
        let PublicResult::LeaderCommitted(messages) = run(&backend, actor.begin(Request::MaterializeLeader).unwrap()).unwrap() else { panic!("committed"); };
        let writes = backend.borrow().writes.len();
        let PublicResult::LeaderCommitted(cached) = run(&backend, actor.begin(Request::ObserveLeaderCommitted).unwrap()).unwrap() else { panic!("cached"); };
        assert_eq!(cached.envelopes.iter().map(|v| &v.bytes).collect::<Vec<_>>(), messages.envelopes.iter().map(|v| &v.bytes).collect::<Vec<_>>());
        assert_eq!(backend.borrow().writes.len(), writes);
        let destination = hash(b"fixed-leader-destination")[..20].try_into().unwrap();
        let frame = continuation::msg3(messages.envelopes.iter().map(|v| v.bytes.clone()).collect(), messages.graph_digest, destination, 100).unwrap();
        #[cfg(feature = "basicswap-owned-leader-recovery")]
        let descriptor = {
            let engine = actor.0.engine.borrow(); let engine = engine.as_ref().unwrap();
            let StateEngine::LeaderV3(v) = &engine.flavor else { panic!("original V3"); };
            owned_leader_recovery::Descriptor::issue(life.binding.descriptor(), v, engine.revision.unwrap(), created.0, created.1,
                owned_leader_recovery::Reservation { operation_id: hex::encode(hash(b"owned-recovery-operation")),
                    plan_digest: hex::encode(hash(b"owned-recovery-plan")), authority_history: hex::encode(hash(b"owned-recovery-history")) }, &frame).unwrap()
        };
        run(&backend, actor.begin(Request::AdmitLeaderRecovery { frame }).unwrap()).unwrap();
        #[cfg(feature = "basicswap-owned-leader-recovery")]
        let reserved = backend.borrow().record.clone().unwrap();
        let PublicResult::LeaderRecoveryPrepared(prepared) = run(&backend, actor.begin(Request::MaterializeLeaderRecovery).unwrap()).unwrap() else { panic!("prepared"); };
        let writes = backend.borrow().writes.len();
        let PublicResult::LeaderRecoveryPrepared(cached) = run(&backend, actor.begin(Request::ObserveLeaderPrepared).unwrap()).unwrap() else { panic!("cached prepared"); };
        assert_eq!(cached.prepared, prepared.prepared); assert_eq!(backend.borrow().writes.len(), writes);
        let borrowed = actor.0.engine.borrow(); let engine = borrowed.as_ref().unwrap();
        let StateEngine::LeaderRecoveryV5(v) = &engine.flavor else { panic!("retained V5"); };
        assert_eq!(before.kal, v.state.own.public); assert_eq!(before.graph_digest32, hex::encode(v.state.own.graph.digest));
        assert_eq!(before.session32, hex::encode(engine.session.digest())); assert_eq!(before.store_namespace32, hex::encode(engine.namespace().0));
        #[cfg(feature = "basicswap-owned-leader-recovery")]
        {
            let raw = backend.borrow().record.clone().unwrap();
            let acknowledgement = owned_leader_recovery::PreparedAcknowledgement::issue(&descriptor, &v.state, hash(&raw)).unwrap();
            let mut root = Zeroizing::new([0u8;32]); Rng::new(Rc::new(Cell::new(0))).fill_bytes(root.as_mut());
            let wallet = v.original.admission.public.maker.wallet;
            let text = descriptor.json().unwrap();
            let descriptor = owned_leader_recovery::Descriptor::parse(&text, wallet).unwrap();
            let historical = owned_leader_recovery::HistoricalPrepared::open(&descriptor, &acknowledgement, &raw, &root, wallet).unwrap();
            let metadata: serde_json::Value = serde_json::from_str(&historical.metadata().unwrap()).unwrap();
            assert_eq!(metadata["preparedDigest32"], hex::encode(prepared.prepared));
            assert_eq!(metadata["fundingReady"], false);
            let mut reserved_ack: serde_json::Value = serde_json::from_str(&acknowledgement.json().unwrap()).unwrap();
            reserved_ack["checkpointDigest32"] = hex::encode(hash(&reserved)).into();
            let reserved_ack = owned_leader_recovery::PreparedAcknowledgement::parse(&reserved_ack.to_string()).unwrap();
            assert!(owned_leader_recovery::HistoricalPrepared::open(&descriptor, &reserved_ack, &reserved, &root, wallet).is_err());
            let mut saw_started = false;
            for retained in &backend.borrow().writes {
                if let Ok(observed) = state_leader_recovery::decode_historical(retained, &engine.protector, &engine.session, &v.original.admission.public) {
                    if observed.stage == state_leader_recovery::Stage::Started {
                        saw_started = true;
                        let mut started_ack: serde_json::Value = serde_json::from_str(&acknowledgement.json().unwrap()).unwrap();
                        started_ack["checkpointDigest32"] = hex::encode(hash(retained)).into();
                        let started_ack = owned_leader_recovery::PreparedAcknowledgement::parse(&started_ack.to_string()).unwrap();
                        assert!(owned_leader_recovery::HistoricalPrepared::open(&descriptor, &started_ack, retained, &root, wallet).is_err());
                    }
                }
            }
            assert!(saw_started, "actual producer Started checkpoint retained");
            let wrong_root = Zeroizing::new(hash(b"different-disposable-recovery-root"));
            assert!(owned_leader_recovery::HistoricalPrepared::open(&descriptor, &acknowledgement, &raw, &wrong_root, wallet).is_err());
            assert!(owned_leader_recovery::Descriptor::parse(&text, hash(b"other-wallet-scope")).is_err());
            for key in ["peerViewCommitment32", "createdCheckpointDigest32", "sourceV3Digest32", "msg3Digest32", "graphDigest32"] {
                let mut changed: serde_json::Value = serde_json::from_str(&text).unwrap(); changed[key] = hex::encode(hash(key.as_bytes())).into();
                let altered: owned_leader_recovery::Descriptor = serde_json::from_value(changed).unwrap();
                let altered = owned_leader_recovery::Descriptor::parse(&altered.json().unwrap(), wallet).unwrap();
                assert!(owned_leader_recovery::HistoricalPrepared::open(&altered, &acknowledgement, &raw, &root, wallet).is_err());
            }
            for key in ["checkpointDigest32", "preparedDigest32", "operation32", "intent32"] {
                let mut changed: serde_json::Value = serde_json::from_str(&acknowledgement.json().unwrap()).unwrap(); changed[key] = hex::encode(hash(key.as_bytes())).into();
                let altered = owned_leader_recovery::PreparedAcknowledgement::parse(&changed.to_string()).unwrap();
                assert!(owned_leader_recovery::HistoricalPrepared::open(&descriptor, &altered, &raw, &root, wallet).is_err());
            }
        }

        assert!(started.elapsed() < std::time::Duration::from_secs(30), "actual native producer elapsed budget");
        drop(borrowed); life.revoke(); run(&backend, actor.quiesce_and_release()).unwrap(); run(&outbox, life.store.close()).unwrap();
    }
    #[cfg(feature = "basicswap-owned-leader-continuation")]
    fn recovery_ready() -> (ActorSetup, Vec<u8>) {
        let setup = actor_with_peer(true, true);
        let (actor, _, backend, _) = &setup;
        run(backend, actor.begin(Request::CreateV3).unwrap()).unwrap();
        let PublicResult::LeaderCommitted(messages) = run(backend, actor.begin(Request::MaterializeLeader).unwrap()).unwrap() else { panic!("messages"); };
        let destination = hash(b"fixed-leader-destination")[..20].try_into().unwrap();
        let frame = continuation::msg3(messages.envelopes.iter().map(|v| v.bytes.clone()).collect(), messages.graph_digest, destination, 100).unwrap();
        run(backend, actor.begin(Request::AdmitLeaderRecovery { frame: frame.clone() }).unwrap()).unwrap();
        (setup, frame)
    }
    #[cfg(feature = "basicswap-owned-leader-continuation")]
    #[test]
    fn owned_continuation_started_drop_and_prepared_readback_failure_never_restart() {
        for fail_readback in [false, true] {
            let ((actor, life, backend, outbox), _) = recovery_ready();
            let prior_writes = backend.borrow().writes.len();
            let mut work = Box::pin(actor.begin(Request::MaterializeLeaderRecovery).unwrap());
            let target_writes = prior_writes + if fail_readback { 2 } else { 1 };
            let mut seam = false;
            for _ in 0..16384 {
                assert!(poll(work.as_mut()).is_pending());
                if backend.borrow().writes.len() == target_writes && backend.borrow().jobs.iter().any(|job| job.command.kind == Kind::Commit && job.phase == Phase::Applied) {
                    seam = true; break;
                }
                backend.borrow_mut().advance();
            }
            assert!(seam, "genuine applied Started or Prepared commit reached");
            let retained = backend.borrow().record.clone();
            if fail_readback {
                backend.borrow_mut().fault = Fault::TamperReadback;
                assert!(run(&backend, work).is_err());
            } else { drop(work); }
            assert!(actor.begin(Request::MaterializeLeaderRecovery).is_err());
            assert!(actor.begin(Request::ObserveLeaderPrepared).is_err());
            assert_eq!(backend.borrow().record, retained);
            let mut cleanup = Box::pin(actor.quiesce_and_release());
            if backend.borrow().unterminal() { assert!(poll(cleanup.as_mut()).is_pending()); }
            while backend.borrow().unterminal() { assert!(backend.borrow_mut().advance()); }
            assert!(matches!(poll(cleanup.as_mut()), Poll::Ready(Ok(()))));
            life.revoke(); run(&outbox, life.store.close()).unwrap();
        }
    }
    #[test]
    fn initial_trade_constructs_once_with_separate_authenticated_admission_cutoff() {
        let (actor, life, backend, outbox) = actor_policy(true);
        assert_eq!(match &actor.0.engine.borrow().as_ref().unwrap().flavor { StateEngine::LeaderV3(v) => v.admission.session.deadline, _ => panic!("leader") }, 10000);
        assert!(matches!(run(&backend, actor.begin(Request::CreateV3).unwrap()), Ok(PublicResult::LeaderCreated { .. })));
        let PublicResult::LeaderPreview(preview) = run(&backend, actor.begin(Request::LeaderPreview).unwrap()).unwrap() else { panic!("preview") };
        assert_eq!(preview.valid_until, 130);
        life.now.set(130);
        assert!(run(&backend, actor.begin(Request::LeaderPreview).unwrap()).is_err());
        run(&backend, actor.quiesce_and_release()).unwrap();
        life.revoke(); run(&outbox, life.store.close()).unwrap();
    }
    #[test]
    fn initial_trade_admission_expiry_after_applied_create_suppresses_terminal_success() {
        let (actor, life, backend, outbox) = actor_policy(true);
        let mut work = Box::pin(actor.begin(Request::CreateV3).unwrap());
        let mut applied = false;
        for _ in 0..16384 {
            assert!(poll(work.as_mut()).is_pending());
            if backend.borrow().jobs.iter().any(|job| job.command.kind == Kind::Commit && job.phase == Phase::Applied) { applied = true; break; }
            backend.borrow_mut().advance();
        }
        assert!(applied);life.now.set(130);
        assert!(run(&backend, work).is_err());
        assert!(actor.begin(Request::LeaderPreview).is_err());
        run(&backend, actor.quiesce_and_release()).unwrap();
        life.revoke(); run(&outbox, life.store.close()).unwrap();
    }
    #[test]
    fn owned_leader_preparation_same_owner_public_preview_matches_committed_graph() {
        let (actor, life, backend, outbox) = actor();
        assert!(matches!(
            run(&backend, actor.begin(Request::CreateV3).unwrap()),
            Ok(PublicResult::LeaderCreated { .. })
        ));
        let PublicResult::LeaderPreview(preview) =
            run(&backend, actor.begin(Request::LeaderPreview).unwrap())
                .expect("committed projection")
        else {
            panic!("public projection required")
        };
        let engine_guard = actor.0.engine.borrow();
        let engine = engine_guard.as_ref().unwrap();
        let StateEngine::LeaderV3(v) = &engine.flavor else {
            panic!("same V3 actor retained")
        };
        let state = v.state.as_ref().unwrap();
        assert_eq!(preview.unsigned_lock, state.graph.lock);
        assert_eq!(preview.kal, state.public);
        assert_eq!(preview.graph_digest32, hex::encode(state.graph.digest));
        assert!(!preview.funding_ready);
        let committed = backend.borrow().record.clone().expect("committed checkpoint");
        let verified = state_leader::decode(&committed, &engine.protector, v)
            .expect("authenticated committed state");
        assert!(verified.revision > 0);
        assert_eq!(preview.checkpoint_revision, verified.revision.to_string());
        assert_eq!(preview.checkpoint_digest32, hex::encode(hash(&committed)));
        let tx: bitcoin::Transaction =
            bitcoin::consensus::deserialize(&preview.unsigned_lock).unwrap();
        assert_eq!(
            tx.input[0].previous_output.txid.to_string(),
            hex::encode(std::array::from_fn::<_, 32, _>(
                |i| u8::try_from(i).expect("bounded public vector")
            ))
        );
        assert_eq!(tx.input[0].previous_output.vout, 300);
        drop(engine_guard);
        life.revoke();
        run(&backend, actor.quiesce_and_release()).unwrap();
        run(&outbox, life.store.close()).unwrap();
    }
    #[test]
    fn owned_leader_preparation_lost_original_grant_refuses_before_create() {
        let (actor, life, backend, outbox) = actor();
        let original_fence = outbox.borrow().fence;
        assert!(life.live.get());
        outbox.borrow_mut().fence = None;
        assert!(run(&backend, actor.begin(Request::CreateV3).unwrap()).is_err());
        assert!(backend.borrow().writes.is_empty());
        outbox.borrow_mut().fence = original_fence;
        assert!(actor.begin(Request::LeaderPreview).is_err());
        life.revoke();
        run(&backend, actor.quiesce_and_release()).unwrap();
        run(&outbox, life.store.close()).unwrap();
    }
    #[test]
    fn owned_leader_preparation_applied_create_drop_retains_fence_until_terminal() {
        let (actor, life, backend, outbox) = actor();
        let mut work = Box::pin(actor.begin(Request::CreateV3).unwrap());
        let mut applied = false;
        for _ in 0..16384 {
            assert!(poll(work.as_mut()).is_pending());
            if backend
                .borrow()
                .jobs
                .iter()
                .any(|job| job.command.kind == Kind::Commit && job.phase == Phase::Applied)
            {
                applied = true;
                break;
            }
            backend.borrow_mut().advance();
        }
        assert!(applied, "actual CreateV3 commit reached applied phase");
        let fence = backend.borrow().fence;
        let committed = backend.borrow().record.clone();
        drop(work);
        assert!(actor.begin(Request::LeaderPreview).is_err());
        let mut cleanup = Box::pin(actor.quiesce_and_release());
        assert!(poll(cleanup.as_mut()).is_pending());
        assert_eq!(backend.borrow().fence, fence);
        while backend.borrow().unterminal() {
            assert!(backend.borrow_mut().advance());
        }
        assert!(matches!(poll(cleanup.as_mut()), Poll::Ready(Ok(()))));
        assert!(backend.borrow().fence.is_none());
        assert_eq!(backend.borrow().record, committed);
        life.revoke();
        run(&outbox, life.store.close()).unwrap();
    }
    #[test]
    fn owned_leader_preparation_expired_original_owner_cannot_create_or_refresh() {
        let (actor, life, backend, outbox) = actor();
        life.now.set(130);
        assert!(run(&backend, actor.begin(Request::CreateV3).unwrap()).is_err());
        life.now.set(100);
        assert!(actor.begin(Request::CreateV3).is_err());
        assert!(backend.borrow().writes.is_empty());
        life.revoke();
        run(&backend, actor.quiesce_and_release()).unwrap();
        run(&outbox, life.store.close()).unwrap();
    }
}
#[cfg(all(
    target_arch = "wasm32",
    feature = "browser-owned-leader-preparation-fixtures"
))]
mod browser {
    use super::*;
    use wasm_bindgen::prelude::*;
    #[wasm_bindgen]
    pub fn owned_leader_peer_bid(
        offer: &[u8],
        ack: &[u8],
        now: u64,
    ) -> std::result::Result<js_sys::Array, JsValue> {
        if offer.len() > b::MAX_EVENT_BYTES || ack.len() > b::MAX_EVENT_BYTES {
            return Err("fixed peer bounds".into());
        }
        let frames =
            bid_frames(offer, ack, now).map_err(|_| JsValue::from_str("fixed peer Bid refused"))?;
        Ok(frames
            .iter()
            .map(|v| JsValue::from(js_sys::Uint8Array::from(v.as_slice())))
            .collect())
    }
}

#[cfg(feature = "basicswap-owned-leader-continuation")]
mod continuation {
    use super::*;
    use crate::basicswap::{outbox::{CheckpointStore, SessionKeys}, protocol_vault::SignerRole,
        negotiation::Direction};
    use super::super::super::admission::{AdmittedPreBid, FrozenProtocolRoute, LocalTradeIntent};
    use super::super::super::refund_admission::{CheckedOfferFeePolicy, FollowerRefundApproval,
        RefundHostContext, RefundHostSnapshot};

    struct MemoryCheckpoint(Option<Vec<u8>>);
    impl CheckpointStore for MemoryCheckpoint {
        async fn load(&mut self) -> b::Result<Option<Vec<u8>>> { Ok(self.0.clone()) }
        async fn replace(&mut self, expected: Option<[u8; 32]>, bytes: &[u8]) -> b::Result<()> {
            if self.0.as_deref().map(hash) != expected { return Err(b::Error("fixed peer checkpoint differs")); }
            self.0 = Some(bytes.to_vec()); Ok(())
        }
    }
    struct Handshake { offer: b::ReceivedMessage, request: b::PreparedEnvelope }
    struct Peer {
        vault: AsyncVault<FakeStore, Rc<Live>, Rng>, backend: Rc<RefCell<Backend>>,
        live: Rc<Live>, offer: b::ReceivedMessage,
        #[cfg(feature="basicswap-funded-leader")]
        claim:Option<([u8;32],[u8;32],Zeroizing<Vec<u8>>)>,
    }
    struct RefundHost(RefundHostSnapshot);
    impl RefundHostContext for RefundHost {
        fn observe_refund(&self) -> Result<RefundHostSnapshot> { Ok(self.0) }
    }
    thread_local! {
        static HANDSHAKE: RefCell<Option<Handshake>> = const { RefCell::new(None) };
        static PEER: RefCell<Option<Peer>> = const { RefCell::new(None) };
        static PUBLIC_VERIFICATION: RefCell<Option<String>> = const { RefCell::new(None) };
    }
    #[cfg(test)]
    pub(super) fn reset_independent_test() {
        HANDSHAKE.with(|slot| { slot.borrow_mut().take(); });
        PEER.with(|slot| { slot.borrow_mut().take(); });
        PUBLIC_VERIFICATION.with(|slot| { slot.borrow_mut().take(); });
    }
    pub(super) fn connect(offer: &[u8], now: u64) -> b::Result<Vec<u8>> {
        if offer.is_empty() || offer.len() > b::MAX_EVENT_BYTES { return Err(b::Error("fixed peer offer bounds")); }
        HANDSHAKE.with(|slot| {
            if slot.borrow().is_some() || PEER.with(|peer| peer.borrow().is_some()) {
                return Err(b::Error("fixed peer already retained"));
            }
            PUBLIC_VERIFICATION.with(|slot| { slot.borrow_mut().take(); });
            let received = b::receive(offer, &discovery(), now)?;
            let request = request_frame(offer, now)?;
            let wire = request.as_bytes().to_vec();
            slot.replace(Some(Handshake { offer: received, request })); Ok(wire)
        })
    }
    pub(super) fn bid(ack: &[u8], now: u64) -> Result<Vec<Vec<u8>>> {
        if ack.is_empty() || ack.len() > b::MAX_EVENT_BYTES { return Err(Failure::Identity); }
        let hand = HANDSHAKE.with(|slot| slot.borrow_mut().take()).ok_or(Failure::Identity)?;
        let checked = CheckedOffer::from_received(&hand.offer, now).map_err(Failure::Protocol)?;
        let received = b::receive(ack, &taker(), now).map_err(Failure::Protocol)?;
        let ack = CheckedConnect::from_received(&received, 118, now).map_err(Failure::Protocol)?;
        let mut rng = Rng::new(Rc::new(Cell::new(0))); rng.counter = 900;
        let mut outbox = run(&Rc::new(RefCell::new(Backend::new())), Outbox::create(
            MemoryCheckpoint(None), Zeroizing::new(hash(b"fixed-continuation-peer-outbox-key")),
            hash(b"fixed-continuation-peer-outbox-scope"), now, &mut rng)).map_err(Failure::Protocol)?;
        let connection = run(&Rc::new(RefCell::new(Backend::new())), outbox.enqueue_checked_connection(
            &hand.request, SessionKeys { messaging: taker(), route: route() }, &checked, now, &mut rng)).map_err(Failure::Protocol)?;
        run(&Rc::new(RefCell::new(Backend::new())), outbox.next_delivery(now, &mut rng)).map_err(Failure::Protocol)?;
        run(&Rc::new(RefCell::new(Backend::new())), outbox.accept_ack(&connection.event_id, &ack.connection, now, &mut rng)).map_err(Failure::Protocol)?;
        let intent = LocalTradeIntent::new(hash(b"fixed-continuation-peer-wallet"), hash(b"fixed-continuation-peer-intent"),
            checked.advertisement.terms.clone(), hash(b"fixed-continuation-peer-destination")[..20].try_into().map_err(|_| Failure::Identity)?,
            now.checked_add(3600).ok_or(Failure::Clock)?, SignerRole::Follower, Direction::LtcForWow).map_err(Failure::Protocol)?;
        let route = FrozenProtocolRoute::from_requester(&checked, &connection, &ack, &intent, now).map_err(Failure::Protocol)?;
        let admitted = AdmittedPreBid::new(checked, route, intent, now).map_err(Failure::Protocol)?;
        let messaging = run(&Rc::new(RefCell::new(Backend::new())), outbox.pin_protocol_connection(&connection, &admitted, now)).map_err(Failure::Protocol)?;
        let backend = Rc::new(RefCell::new(Backend::new()));
        let live = Rc::new(Live { tick: Cell::new(0), value: Cell::new(LiveObservation {
            session: admitted.session.digest(), generation: 1, now }), reads: Cell::new(0),
            callback: RefCell::new(None), callback_after: Cell::new(0) });
        let mut rng = Rng::new(Rc::new(Cell::new(0))); rng.counter = 1900;
        let vault = AsyncVault::new_follower(FakeStore(backend.clone()), live.clone(), admitted, Box::new(messaging),
            1, Zeroizing::new(hash(b"fixed-continuation-peer-protector")), rng);
        vault.begin(Request::CreateV2).and_then(|work| run(&backend, work)).map_err(|error| match error {
            Failure::Clock => Failure::Protocol(b::Error("synthetic follower CreateV2 clock")), other => other,
        })?;
        vault.begin(Request::ReserveDleag).and_then(|work| run(&backend, work)).map_err(|error| match error {
            Failure::Clock => Failure::Protocol(b::Error("synthetic follower ReserveDleag clock")), other => other,
        })?;
        let PublicResult::FollowerCommitted(bid) = vault.begin(Request::MaterializeFollower).and_then(|work| run(&backend, work)).map_err(|error| match error {
            Failure::Clock => Failure::Protocol(b::Error("synthetic follower Materialize clock")), other => other,
        })? else { return Err(Failure::Identity); };
        let frames = bid.envelopes.iter().map(|frame| frame.bytes.clone()).collect();
        PEER.with(|slot| slot.replace(Some(Peer { vault, backend, live, offer: hand.offer,#[cfg(feature="basicswap-funded-leader")] claim:None })));
        Ok(frames)
    }
    pub(super) fn msg3(frames: Vec<Vec<u8>>, graph: [u8; 32], destination: [u8; 20], now: u64) -> Result<Vec<u8>> {
        if frames.len() != 5 || frames.iter().any(|v| v.is_empty() || v.len() > b::MAX_EVENT_BYTES) { return Err(Failure::Identity); }
        PEER.with(|slot| {
            let mut peer = slot.borrow_mut(); let peer = peer.as_mut().ok_or(Failure::Identity)?;
            let mut value = peer.live.value.get(); value.now = now; peer.live.value.set(value);
            let (session, scope, connection) = {
                let borrowed = peer.vault.0.engine.borrow(); let engine = borrowed.as_ref().ok_or(Failure::Identity)?;
                let StateEngine::ProtocolV2(v) = &engine.flavor else { return Err(Failure::Identity); };
                (engine.session.digest(), v.admission.route.scope, v.admission.route.connection)
            };
            let fees = CheckedOfferFeePolicy::from_received(&peer.offer, now)?;
            let approval = FollowerRefundApproval::new(fees, session, hash(b"fixed-continuation-peer-refund"), destination,
                graph, now.checked_add(1800).ok_or(Failure::Clock)?)?;
            let host = Rc::new(RefundHost(RefundHostSnapshot { session, outbox_scope: scope, connection,
                approval: approval.commitment(), generation: 1, now, active: true }));
            run(&peer.backend, peer.vault.begin(Request::AdmitFollowerRefund { approval: Box::new(approval), host, frames })?)?;
            let PublicResult::RefundCommitted(msg) = run(&peer.backend, peer.vault.begin(Request::MaterializeFollowerRefund)?)? else { return Err(Failure::Identity); };
            // The external reference receives no cosigner signatures or adaptor.
            // Unsigned graph validation happens before any public serialization.
            use bitcoin::hashes::Hash;
            let borrowed = peer.vault.0.engine.borrow(); let engine = borrowed.as_ref().ok_or(Failure::Identity)?;
            let StateEngine::FollowerRefundV4(v) = &engine.flavor else { return Err(Failure::Identity); };
            let mut packet = serde_json::Map::new(); let mut proof = Vec::new(); let mut accept_expires = u64::MAX;
            let mut transactions = Vec::new(); let mut scripts = Vec::new();
            for encrypted in &v.state.bound.encrypted_accept {
                let received = b::negotiation::receive_negotiation(encrypted, &taker(), now).map_err(Failure::Protocol)?;
                accept_expires = accept_expires.min(received.expires());
                match received.payload() {
                    NegotiationPayload::Accept(a) => {
                        proof.extend_from_slice(&a.kbsl_dleag);
                        packet.insert("leader".into(),hex::encode(a.pkal).into());
                        for (index, (name, bytes)) in [("lock",a.lock_tx.as_slice()),("refund",a.refund_tx.as_slice()),
                            ("refund_spend",a.refund_spend_tx.as_slice())].into_iter().enumerate() {
                            let tx: bitcoin::Transaction = bitcoin::consensus::deserialize(bytes).map_err(|_|Failure::Identity)?;
                            if tx.version != bitcoin::transaction::Version::TWO || tx.lock_time != bitcoin::absolute::LockTime::ZERO
                                || tx.input.is_empty() || tx.input.len()>256
                                || tx.input.iter().any(|input|!input.script_sig.is_empty()||!input.witness.is_empty())
                                || (index==0 && !(1..=2).contains(&tx.output.len()))
                                || (index>0 && (tx.input.len()!=1||tx.output.len()!=1)) {
                                return Err(Failure::Identity);
                            }
                            transactions.push(tx); packet.insert(name.into(),hex::encode(bytes).into());
                        }
                        for (name,bytes) in [("lock_script",a.lock_script.as_slice()),("refund_script",a.refund_script.as_slice())] {
                            scripts.push(bitcoin::ScriptBuf::from(bytes.to_vec()));packet.insert(name.into(),hex::encode(bytes).into());
                        }
                    },
                    NegotiationPayload::Split(part) => proof.extend_from_slice(&part.dleag),
                    _ => return Err(Failure::Identity),
                }
            }
            if proof.len()!=PROOF_BYTES || transactions.len()!=3 || scripts.len()!=2
                || proof[..33]!=v.state.bound.y || v.state.bound.graph!=graph { return Err(Failure::Identity); }
            let amount = v.original.admission.terms.amount_from;
            let refund_hash = bitcoin::sighash::SighashCache::new(&transactions[1]).p2wsh_signature_hash(0,&scripts[0],
                bitcoin::Amount::from_sat(amount),bitcoin::sighash::EcdsaSighashType::All).map_err(|_|Failure::Identity)?.to_byte_array();
            let spend_hash = bitcoin::sighash::SighashCache::new(&transactions[2]).p2wsh_signature_hash(0,&scripts[1],
                transactions[1].output[0].value,bitcoin::sighash::EcdsaSighashType::All).map_err(|_|Failure::Identity)?.to_byte_array();
            if refund_hash!=v.state.bound.sighash || spend_hash!=v.state.bound.adaptor_sighash { return Err(Failure::Identity); }
            let delay=b::ltc_graph::CsvDelay::seconds(u32::try_from(v.original.admission.terms.lock_value).map_err(|_|Failure::Identity)?)
                .map_err(Failure::Protocol)?.sequence();
            let fields = serde_json::json!({"schema":1,"kind":"owned_leader_continuation_public_graph",
                "proof":hex::encode(proof),"follower":hex::encode(&v.state.own.public),"encryption":hex::encode(&v.state.bound.y),
                "refund_sighash":hex::encode(refund_hash),"spend_sighash":hex::encode(spend_hash),
                "graph_digest":hex::encode(v.state.bound.graph),"amount":amount,"fee_rate":v.state.bound.fee_from,"delay":delay,"now":now,"accept_expires":accept_expires,
                "msg3_sent":msg.envelope.sent,"msg3_expires":msg.envelope.expires,"funding_ready":false});
            for (key,value) in fields.as_object().ok_or(Failure::Identity)? { packet.insert(key.clone(),value.clone()); }
            PUBLIC_VERIFICATION.with(|slot|slot.replace(Some(serde_json::Value::Object(packet).to_string())));
            Ok(msg.envelope.bytes)
        })
    }
    #[cfg(any(all(test,feature="basicswap-funded-leader"),feature="browser-funded-leader-fixtures"))]
    pub(super) fn funded_claim(msg4:&[u8],msg5:&[u8],now:u64)->Result<Vec<u8>>{
        use b::ltc_graph::{SuppliedLockTransaction,Terms,Graph,CsvDelay,FeeRate,Destination};
        PEER.with(|slot|{
            let mut slot=slot.borrow_mut();let peer=slot.as_mut().ok_or(Failure::Identity)?;
            let mut clock=peer.live.value.get();clock.now=now;peer.live.value.set(clock);
            if let Some((first,second,claim))=&peer.claim{
                if *first!=hash(msg4)||*second!=hash(msg5){return Err(Failure::Identity);}return Ok(claim.to_vec());
            }
            let borrowed=peer.vault.0.engine.borrow();let engine=borrowed.as_ref().ok_or(Failure::Identity)?;
            let StateEngine::FollowerRefundV4(v)=&engine.flavor else{return Err(Failure::Identity);};
            let release=b::envelope::receive_with(msg5,&taker(),now,b::release_messages::LockReleaseMessage::decode).map_err(Failure::Protocol)?;
            let spend=b::envelope::receive_with(msg4,&taker(),now,b::lock_spend_messages::LockSpendMessage::decode).map_err(Failure::Protocol)?;
            let session=&v.original.admission.session;
            for metadata in [release.metadata,spend.metadata]{
                if metadata.sender!=session.leader_messaging||metadata.recipient!=session.follower_messaging||metadata.route_signer!=session.leader_route
                    ||metadata.sent>now||now>=metadata.expires{return Err(Failure::Identity);}
            }
            let accept=b::negotiation::receive_negotiation(&v.state.bound.encrypted_accept[0],&taker(),now).map_err(Failure::Protocol)?;
            let NegotiationPayload::Accept(a)=accept.payload() else{return Err(Failure::Identity);};
            let lock=SuppliedLockTransaction::decode(&a.lock_tx).map_err(Failure::Protocol)?;
            let refund_spend:bitcoin::Transaction=bitcoin::consensus::deserialize(&a.refund_spend_tx).map_err(|_|Failure::Identity)?;
            let destination=refund_spend.output.first().ok_or(Failure::Identity)?.script_pubkey.as_bytes();
            if destination.len()!=22||destination[..2]!=[0,20]{return Err(Failure::Identity);}
            let delay=CsvDelay::seconds(u32::try_from(v.original.admission.terms.lock_value).map_err(|_|Failure::Identity)?).map_err(Failure::Protocol)?;
            let terms=Terms::new(v.state.bound.kal.as_slice().try_into().map_err(|_|Failure::Identity)?,v.state.own.public.as_slice().try_into().map_err(|_|Failure::Identity)?,v.original.admission.terms.amount_from,
                delay,delay,FeeRate::sat_per_kvb(v.state.bound.fee_from).map_err(Failure::Protocol)?,Destination::p2wpkh(destination[2..].try_into().map_err(|_|Failure::Identity)?),Destination::p2wpkh(v.original.admission.destination)).map_err(Failure::Protocol)?;
            let graph=Graph::build(&lock,&terms).map_err(Failure::Protocol)?;
            let claim=v.state.own.fixed_funded_claim(&v.state.bound,&lock,&terms,&graph,&spend.payload,&release.payload)?;
            drop(borrowed);peer.claim=Some((hash(msg4),hash(msg5),Zeroizing::new(claim.clone())));Ok(claim)
        })
    }
    #[cfg(all(target_arch = "wasm32", feature = "browser-owned-leader-continuation-fixtures"))]
    mod browser {
        use super::*;
        use wasm_bindgen::prelude::*;
        /// Public synthetic claim transaction only; retained peer secrets stay inside this harness.
        #[cfg(feature="browser-funded-leader-fixtures")]
        #[wasm_bindgen]
        pub fn owned_leader_funded_peer_claim(msg4:&[u8],msg5:&[u8],now:u64)->std::result::Result<Vec<u8>,JsValue>{
            funded_claim(msg4,msg5,now).map_err(|_|JsValue::from_str("fixed funded peer claim refused"))
        }
        /// Public proof and verified witness-free graph only; no signatures or adaptor.
        #[wasm_bindgen]
        pub fn owned_leader_continuation_public() -> std::result::Result<String, JsValue> {
            PUBLIC_VERIFICATION.with(|slot|slot.borrow_mut().take()).ok_or_else(||JsValue::from_str("fixed public verification unavailable"))
        }
        #[wasm_bindgen]
        pub fn owned_leader_continuation_connect(offer: &[u8], now: u64) -> std::result::Result<Vec<u8>, JsValue> {
            connect(offer, now).map_err(|_| JsValue::from_str("fixed continuation CONNECT refused"))
        }
        #[wasm_bindgen]
        pub fn owned_leader_continuation_bid(ack: &[u8], now: u64) -> std::result::Result<js_sys::Array, JsValue> {
            bid(ack, now).map(|frames| frames.iter().map(|v| JsValue::from(js_sys::Uint8Array::from(v.as_slice()))).collect())
                .map_err(|error| {
                    let cause = match error {
                        Failure::Protocol(cause) => cause.0,
                        Failure::Clock => "leader preparation expired",
                        Failure::Identity => "leader admission differs",
                        Failure::Entropy => "leader entropy unavailable",
                        _ => "leader preparation refused",
                    };
                    let receipt = js_sys::JSON::parse(&serde_json::json!({"schema":1,"kind":"Refused","cause":cause,"notWritten":null}).to_string()).expect("fixed fixture refusal");
                    js_sys::Reflect::set(&receipt, &"operation".into(), &js_sys::BigInt::from(0u64).into()).expect("fixed fixture operation");
                    receipt
                })
        }
        #[wasm_bindgen]
        pub fn owned_leader_continuation_msg3(frames: &js_sys::Array, graph: &[u8], destination: &[u8], now: u64) -> std::result::Result<Vec<u8>, JsValue> {
            if frames.length() != 5 { return Err("fixed continuation frames refused".into()); }
            let mut owned = Vec::new();
            for frame in frames.iter() {
                let frame = frame.dyn_into::<js_sys::Uint8Array>().map_err(|_| JsValue::from_str("fixed continuation frame refused"))?;
                if frame.length() == 0 || frame.length() as usize > b::MAX_EVENT_BYTES { return Err("fixed continuation frame bounds".into()); }
                owned.push(frame.to_vec());
            }
            msg3(owned, graph.try_into().map_err(|_| JsValue::from_str("fixed graph refused"))?,
                destination.try_into().map_err(|_| JsValue::from_str("fixed destination refused"))?, now)
                .map_err(|_| JsValue::from_str("fixed continuation MSG3 refused"))
        }
    }
}

#[cfg(all(test, feature = "basicswap-funded-leader"))]
mod funded_tests {
    use super::super::{leader_settlement as settlement, state_leader_settlement as sealed};
    use super::*;
    use sealed::SettlementStore;
    struct Store {
        revision: Cell<u64>,
        bytes: RefCell<Option<Vec<u8>>>,
        active: Cell<bool>,
        unknown: Cell<bool>,
        bad_read: Cell<bool>,
    }
    impl Store {
        fn new() -> Self {
            Self {
                revision: Cell::new(1),
                bytes: RefCell::new(None),
                active: Cell::new(true),
                unknown: Cell::new(false),
                bad_read: Cell::new(false),
            }
        }
    }
    impl sealed::sealed::Sealed for Store {}
    impl SettlementStore for Store {
        fn check_live(&self) -> Result<()> {
            if self.active.get() {
                Ok(())
            } else {
                Err(Failure::Revoked)
            }
        }
        fn revoke(&self) {
            self.active.set(false);
        }
        async fn load(&self) -> Result<sealed::Snapshot> {
            self.readback().await
        }
        async fn compare_replace(
            &self,
            revision: u64,
            digest: Option<[u8; 32]>,
            next: u64,
            bytes: &[u8],
        ) -> Result<()> {
            self.check_live()?;
            if self.revision.get() != revision || self.bytes.borrow().as_deref().map(hash) != digest
            {
                return Err(Failure::Storage(StoreError::Conflict));
            }
            self.bytes.replace(Some(bytes.to_vec()));
            self.revision.set(next);
            if self.unknown.replace(false) {
                return Err(Failure::Storage(StoreError::OutcomeUnknown(OperationId(1))));
            }
            Ok(())
        }
        async fn readback(&self) -> Result<sealed::Snapshot> {
            self.check_live()?;
            if self.bad_read.replace(false) {
                return Err(Failure::Readback);
            }
            let bytes = self.bytes.borrow().clone();
            Ok(sealed::Snapshot {
                phase: if bytes.is_some() {
                    sealed::Phase::Ready
                } else {
                    sealed::Phase::Pending
                },
                revision: self.revision.get(),
                digest: bytes.as_deref().map(hash),
                ciphertext: bytes,
            })
        }
        async fn close(&self) -> Result<()> {
            self.revoke();
            Ok(())
        }
    }
    fn flow() -> (
        ActorSetup,
        settlement::Association,
        Zeroizing<[u8; 32]>,
        String,
    ) {
        let setup = actor_with_peer(true, true);
        let (actor, life, backend, _) = &setup;
        run(backend, actor.begin(Request::CreateV3).unwrap()).unwrap();
        let created = {
            let engine = actor.0.engine.borrow();
            let e = engine.as_ref().unwrap();
            let StateEngine::LeaderV3(v) = &e.flavor else {
                panic!("V3")
            };
            (e.revision.unwrap(), v.state.as_ref().unwrap().revision)
        };
        let PublicResult::LeaderCommitted(messages) =
            run(backend, actor.begin(Request::MaterializeLeader).unwrap()).unwrap()
        else {
            panic!("messages")
        };
        let frame = continuation::msg3(
            messages.envelopes.iter().map(|v| v.bytes.clone()).collect(),
            messages.graph_digest,
            hash(b"fixed-leader-destination")[..20].try_into().unwrap(),
            100,
        )
        .unwrap();
        let descriptor = {
            let engine = actor.0.engine.borrow();
            let e = engine.as_ref().unwrap();
            let StateEngine::LeaderV3(v) = &e.flavor else {
                panic!("V3")
            };
            owned_leader_recovery::Descriptor::issue(
                life.binding.descriptor(),
                v,
                e.revision.unwrap(),
                created.0,
                created.1,
                owned_leader_recovery::Reservation {
                    operation_id: hex::encode(hash(b"owned-settlement-operation")),
                    plan_digest: hex::encode(hash(b"owned-settlement-plan")),
                    authority_history: hex::encode(hash(b"owned-settlement-history")),
                },
                &frame,
            )
            .unwrap()
        };
        run(
            backend,
            actor.begin(Request::AdmitLeaderRecovery { frame }).unwrap(),
        )
        .unwrap();
        run(
            backend,
            actor.begin(Request::MaterializeLeaderRecovery).unwrap(),
        )
        .unwrap();
        let (association, key) = {
            let engine = actor.0.engine.borrow();
            let e = engine.as_ref().unwrap();
            let StateEngine::LeaderRecoveryV5(v) = &e.flavor else {
                panic!("V5")
            };
            let ack = owned_leader_recovery::PreparedAcknowledgement::issue(
                &descriptor,
                &v.state,
                e.revision.unwrap(),
            )
            .unwrap();
            let text = ack.json().unwrap();
            let (source_v5, ready_prepared) = ack.settlement_source(&descriptor, &v.state).unwrap();
            let a = settlement::Association {
                wallet: v.original.admission.public.maker.wallet,
                protocol_namespace: e.namespace().0,
                session: e.session.digest(),
                graph: v.state.own.graph.digest,
                reservation: hash(b"owned-settlement-operation"),
                plan: hash(b"owned-settlement-plan"),
                history: hash(b"owned-settlement-history"),
                source_v5,
                ready_prepared,
                ready_ack: hash(text.as_bytes()),
                recovery_descriptor: descriptor.json().unwrap(),
                recovery_acknowledgement: text,
            };
            let key = a.protector(&e.protector);
            (a, key)
        };
        // A public fixed destination is derived from independently sampled disposable fixture entropy.
        let mut entropy = Zeroizing::new([0u8; 64]);
        rand_core::OsRng.fill_bytes(entropy.as_mut());
        let mut address = vec![0xb2, 0x20];
        for half in entropy.chunks_exact(32) {
            let s =
                curve25519_dalek::scalar::Scalar::from_bytes_mod_order(half.try_into().unwrap());
            address.extend(
                (curve25519_dalek::constants::ED25519_BASEPOINT_POINT * s)
                    .compress()
                    .to_bytes(),
            );
        }
        let policy=format!("{{\"schema\":1,\"wowDestination\":\"{}\",\"wowMaxFee\":\"100000000\",\"wowFeePerWeight\":\"1\",\"wowFeeMask\":\"1\",\"wowRestoreOrigin\":\"10\",\"fundingValidUntil\":\"1000\",\"wowMinConfirmations\":10,\"ltcLockMinConfirmations\":6,\"ltcReleaseMarginSeconds\":3600,\"refundSpendMinConfirmations\":6}}",monero_base58::encode_check(address));
        (setup, association, key, policy)
    }
    #[test]
    fn funded_original_owner_caches_capsule_before_funding_and_reopens_without_authoring() {
        let ((actor, life, backend, outbox), association, key, policy) = flow();
        let store = Store::new();
        let pending = run(
            &backend,
            sealed::acknowledge_pending(
                &store,
                association.copy().unwrap(),
                hash(b"actual-terminal-pending-descriptor"),
            ),
        )
        .unwrap();
        run(&backend, actor.begin(Request::AdmitLockSpend).unwrap()).unwrap();
        run(
            &backend,
            actor.begin(Request::MaterializeLockSpend).unwrap(),
        )
        .unwrap();
        run(
            &backend,
            actor
                .begin(Request::PrepareSettlementMessages { pending:Box::new(pending) })
                .unwrap(),
        )
        .unwrap();
        let capsule = {
            let engine = actor.0.engine.borrow();
            let e = engine.as_ref().unwrap();
            let StateEngine::LeaderLockSpendV6(v) = &e.flavor else {
                panic!("V6")
            };
            settlement::SettlementCapsule::from_retained(
                v,
                association.copy().unwrap(),
                e.revision.unwrap(),
                settlement::FundingPolicy::parse(&policy).unwrap(),
                settlement::cached_release(v).unwrap(),
                100,
            )
            .unwrap()
        };
        let claim = continuation::funded_claim(
            capsule.frame(false, 100).unwrap(),
            capsule.frame(true, 100).unwrap(),
            100,
        )
        .unwrap();
        capsule.claim(&claim).unwrap();
        let mut bad = claim.clone();
        let last = bad.len() - 1;
        bad[last] ^= 1;
        assert!(capsule.claim(&bad).is_err());
        let record = sealed::Record::new(capsule).unwrap();
        let digest = run(
            &backend,
            sealed::persist(
                &store,
                &record,
                &key,
                1,
                None,
                &mut Rng::new(Rc::new(Cell::new(0))),
            ),
        )
        .unwrap();
        let protocol_before = backend.borrow().record.clone();
        life.revoke();
        run(&backend, actor.quiesce_and_release()).unwrap();
        run(&outbox, life.store.close()).unwrap();
        drop(actor);
        let (mut reopened, actual) =
            run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        assert_eq!(digest, actual);
        assert_eq!(backend.borrow().record, protocol_before);
        assert!(reopened.capsule.frame(false, 1500).is_ok());
        assert!(reopened.capsule.frame(true, 1500).is_ok());
        assert!(reopened.capsule.check_funding_window(1500).is_err());
        let (address, _, origin) = reopened.capsule.watch_request().unwrap();
        let receipt=serde_json::json!({"schema":1,"preparationDigest32":hex::encode(reopened.capsule.preparation_digest()),"address":address,"restoreOrigin":origin.to_string(),"startHeight":origin.to_string(),"scannedHeight":origin.to_string(),"tipHash":hex::encode(hash(b"synthetic-watch-tip"))}).to_string();
        let mut receipt: serde_json::Value = serde_json::from_str(&receipt).unwrap();
        receipt["startHeight"] = (origin + 1).to_string().into();
        assert!(reopened
            .capsule
            .retain_watch(receipt.to_string().into_bytes())
            .is_err());
        receipt["startHeight"] = (origin - 1).to_string().into();
        reopened
            .capsule
            .retain_watch(receipt.to_string().into_bytes())
            .expect("actual earlier covering watch");
        let origin_digest = reopened.capsule.digest();
        reopened.capsule.claim(&claim).unwrap();
        reopened.next_revision().unwrap();
        let next = run(
            &backend,
            sealed::persist(
                &store,
                &reopened,
                &key,
                2,
                Some(digest),
                &mut Rng::new(Rc::new(Cell::new(0))),
            ),
        )
        .unwrap();
        assert_ne!(next, digest);
        assert_eq!(origin_digest, reopened.capsule.digest());
        let pending_store = Store::new();
        assert!(run(
            &backend,
            sealed::open_ready(&pending_store, &key, &association)
        )
        .is_err());
        let (mut source_case, _) =
            run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();

        assert!(source_case.funding_acknowledgement(next,100,1000).is_err());
        let mut unknown:serde_json::Value=serde_json::from_slice(&source_case.fixture_ltc_source(105,false,None)).unwrap();
        unknown["lock"]=serde_json::Value::Null;unknown["unspent"]["lock"]["rows"]=serde_json::json!([]);
        source_case.preflight_funding_source(&serde_json::to_vec(&unknown).unwrap(),100,1000).expect("positive source/tip with unknown unpublished lock");
        let info:serde_json::Value=serde_json::from_str(&source_case.metadata(next).unwrap()).unwrap();assert_eq!(info["fundingObserved"],false);
        source_case.funding_acknowledgement(next,101,1001).unwrap();
        assert!(source_case.funding_acknowledgement(next,130,1001).is_err());assert!(source_case.funding_acknowledgement(next,101,31000).is_err());
        let positive = source_case.fixture_ltc_source(105, false, None);
        source_case
            .authorize_frame(false, &positive, None, 1500)
            .expect("raw exact lock publication");
        let mut corrupted: serde_json::Value =
            serde_json::from_slice(&source_case.fixture_ltc_source(105, false, None)).unwrap();
        corrupted["lock"]["inclusion"]["position"] = "1".into();
        assert!(source_case
            .authorize_frame(false, &serde_json::to_vec(&corrupted).unwrap(), None, 1500)
            .is_err());
        let near = source_case.fixture_ltc_source(150, false, None);
        assert!(matches!(
            source_case.authorize_frame(true, &near, None, 1500),
            Err(Failure::Clock)
        ));
        let (mut refund_case, _) =
            run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        let early = refund_case.fixture_ltc_source(105, false, None);
        assert!(matches!(
            refund_case.authorize_refund(false, &early),
            Err(Failure::Clock)
        ));
        let mature = refund_case.fixture_ltc_source(160, false, None);
        refund_case
            .authorize_refund(false, &mature)
            .expect("actual lock CSV MTP maturity");
        let (mut spend_case, _) =
            run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        let early = spend_case.fixture_ltc_source(164, true, None);
        assert!(matches!(
            spend_case.authorize_refund(true, &early),
            Err(Failure::Clock)
        ));
        let mature = spend_case.fixture_ltc_source(165, true, None);
        spend_case
            .authorize_refund(true, &mature)
            .expect("confirmed refund plus one-block CSV");

        store.unknown.set(true);
        reopened.next_revision().unwrap();
        assert!(matches!(
            run(
                &backend,
                sealed::persist(
                    &store,
                    &reopened,
                    &key,
                    3,
                    Some(next),
                    &mut Rng::new(Rc::new(Cell::new(0)))
                )
            ),
            Err(Failure::Storage(StoreError::OutcomeUnknown(_)))
        ));
        let fresh = run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        assert_eq!(fresh.0.revision, 4);
        let (mut fresh, previous) = fresh;
        let mut entropy = Zeroizing::new([0u8; 64]);
        rand_core::OsRng.fill_bytes(entropy.as_mut());

        let first=fresh.capsule.synthetic_evidence(false);fresh.retain_deposit(&first).unwrap();
        let old_anchor=fresh.wow_prior_height().unwrap();
        let changed=fresh.capsule.changed_prior_evidence();assert!(fresh.retain_deposit(&changed).is_err());
        let advanced=fresh.capsule.synthetic_evidence(false);fresh.retain_deposit(&advanced).expect("actual advancing WOW tip retains prior anchor");
        assert!(fresh.wow_prior_height().unwrap()>old_anchor);
        fresh
            .fixture_claim_and_prepare(&claim, entropy)
            .expect("real raw capsule sweep preparation");
        fresh.next_revision().unwrap();
        let prepared_digest = run(
            &backend,
            sealed::persist(
                &store,
                &fresh,
                &key,
                4,
                Some(previous),
                &mut Rng::new(Rc::new(Cell::new(0))),
            ),
        )
        .unwrap();
        let (mut replay, _) =
            run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        fresh.sign_retained_sweep(5).unwrap();
        // Simulate interruption after the signer but before its result checkpoint.
        replay.sign_retained_sweep(5).unwrap();
        assert!(fresh.same_sweep(&replay));
        assert!(replay.sign_retained_sweep(5).is_err());
        fresh.next_revision().unwrap();
        store.unknown.set(true);
        assert!(matches!(
            run(
                &backend,
                sealed::persist(
                    &store,
                    &fresh,
                    &key,
                    5,
                    Some(prepared_digest),
                    &mut Rng::new(Rc::new(Cell::new(0)))
                )
            ),
            Err(Failure::Storage(StoreError::OutcomeUnknown(_)))
        ));
        let (mut cached, cached_digest) =
            run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        assert!(cached.same_sweep(&replay));
        cached.refuse_authenticated_inconsistent_cache(&key).expect("authenticated cross-effect and sweep cache mutations refuse");
        assert!(cached.sign_retained_sweep(6).is_err());
        let (wire, local) = cached.begin_exact(sealed::EffectKind::WowSweep).unwrap();
        cached.next_revision().unwrap();
        let intent = run(
            &backend,
            sealed::persist(
                &store,
                &cached,
                &key,
                6,
                Some(cached_digest),
                &mut Rng::new(Rc::new(Cell::new(0))),
            ),
        )
        .unwrap();
        let retained = hash(
            cached
                .exact_wire(sealed::EffectKind::WowSweep, wire)
                .unwrap(),
        );
        assert_eq!(wire, retained);
        cached
            .mark_transport_unknown(sealed::EffectKind::WowSweep)
            .unwrap();
        cached.next_revision().unwrap();
        let _ = run(
            &backend,
            sealed::persist(
                &store,
                &cached,
                &key,
                7,
                Some(intent),
                &mut Rng::new(Rc::new(Cell::new(0))),
            ),
        )
        .unwrap();
        let (mut retry, _) = run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        let exact = retry.retry_exact(sealed::EffectKind::WowSweep).unwrap();
        assert_eq!(exact, (wire, local));
        assert_eq!(
            hash(
                retry
                    .exact_wire(sealed::EffectKind::WowSweep, wire)
                    .unwrap()
            ),
            retained
        );
    }
}
