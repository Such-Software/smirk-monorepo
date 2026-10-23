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
    Ok(finish(draft, &signer, now, &mut rng)?.as_bytes().to_vec())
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
fn actor_policy(trade: bool) -> ActorSetup {
    let (bridge, life, outbox, sibling) = if trade { setup_policy(true) } else { setup() };
    let offer = run(&outbox, bridge.prepare(discovery().public_key())).expect("original OFFER");
    let request = request(&offer.wire, 100).expect("authenticated CONNECT");
    let ack = run(&outbox, bridge.answer(request)).expect("original ACK");
    assert!(bridge.retained());
    let (owner, maker, rng) = bridge
        .take_retained_for_leader()
        .expect("same retained owner");
    assert!(!bridge.retained());
    assert!(bridge.take_retained_for_leader().is_err());
    let template = template().approval(&maker).expect("typed template");
    life.plan.set(template.commitment());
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
