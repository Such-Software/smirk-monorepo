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
type ObservationHook = (usize, Box<dyn FnOnce()>);
struct Lifetime {
    binding: OwnedStoreBinding,
    store: OutboxStore,
    now: Cell<u64>,
    last: Cell<u64>,
    plan: Cell<[u8; 32]>,
    live: Cell<bool>,
    initialized: Cell<bool>,
    observations: Cell<usize>,
    messaging_deadline: Cell<u64>,
    observe_hook: RefCell<Option<ObservationHook>>,
}
impl OwnerContext for Lifetime {
    fn observe(&self) -> b::Result<OwnerObservation> {
        let observed = self.observations.get() + 1;
        self.observations.set(observed);
        let callback = {
            let mut hook = self.observe_hook.borrow_mut();
            if hook.as_ref().is_some_and(|(at, _)| *at == observed) { hook.take().map(|(_, callback)| callback) } else { None }
        };
        if let Some(callback) = callback { callback(); }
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
        self.messaging_deadline.get()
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
            address_prefix: b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,
            sent: now,
            ttl_seconds: 3600,
        },
        &mut rng,
    )?;
    finish(draft, &signer, now, &mut rng)
}
fn bid_frames(offer: &[u8], ack: &[u8], now: u64) -> b::Result<Vec<Vec<u8>>> {
    bid_frames_with(offer, ack, now, &route(), |_| {})
}
fn bid_frames_with(offer: &[u8], ack: &[u8], now: u64, signer: &SecretKey, change: impl FnOnce(&mut Bid)) -> b::Result<Vec<Vec<u8>>> {
    let sender = taker();
    bid_frames_changed(offer, ack, now, PeerFrameSource { sender: &sender, signer, sent: now }, change, |_| {})
}
#[derive(Clone, Copy)]
struct PeerFrameSource<'a> { sender: &'a SecretKey, signer: &'a SecretKey, sent: u64 }
fn bid_frames_changed(offer: &[u8], ack: &[u8], now: u64, source: PeerFrameSource<'_>, change: impl FnOnce(&mut Bid), mut change_split: impl FnMut(&mut Split)) -> b::Result<Vec<Vec<u8>>> {
    let received = b::receive(offer, &discovery(), now)?;
    let checked = CheckedOffer::from_received(&received, now)?;
    let received_ack = b::receive(ack, &taker(), now)?;
    let checked_ack = CheckedConnect::from_received(&received_ack, b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX, now)?;
    if checked_ack.connection.offer_id != checked.advertisement.id
        || checked_ack.connection.sender != checked.advertisement.sender
    {
        return Err(b::Error("fixed leader peer ACK differs"));
    }
    let recipient = PublicKey::from_sec1_bytes(&checked.advertisement.sender)
        .map_err(|_| b::Error("fixed leader peer recipient"))?;
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    let mut view = curve25519_dalek::scalar::Scalar::from_bytes_mod_order(hash(
        b"Smirk/fixed-leader-preparation/view/v1",
    ))
    .to_bytes();
    view.reverse();
    let mut bid = Bid {
        protocol_version: checked.advertisement.terms.protocol_version,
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
    };
    change(&mut bid);
    let bid = NegotiationPayload::Bid(bid);
    let context = b::MessageContext {
        sender: source.sender,
        recipient: &recipient,
        event_signer: source.signer,
        address_prefix: b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,
        sent: source.sent,
        ttl_seconds: 3600,
    };
    let draft =
        b::outbound::encrypt_leader_preparation_fixture(&bid.encode()?, &context, &mut rng)?;
    let parent = finish(draft, source.signer, now, &mut rng)?;
    let parent_id = *parent.id();
    let mut frames = vec![parent.as_bytes().to_vec()];
    let mut offset = PREFIX_BYTES;
    for (index, length) in CHUNK_LENGTHS.into_iter().enumerate() {
        let mut split = Split {
            bid_id: parent_id,
            parent_id,
            subtype: 1,
            sequence: index as u64 + 1,
            dleag: Zeroizing::new(PUBLIC[offset..offset + length].to_vec()),
        };
        change_split(&mut split);
        let split = NegotiationPayload::Split(split);
        let draft =
            b::outbound::encrypt_leader_preparation_fixture(&split.encode()?, &context, &mut rng)?;
        frames.push(finish(draft, source.signer, now, &mut rng)?.as_bytes().to_vec());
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
fn setup_policy(trade: bool) -> Setup { setup_counted(trade).0 }
fn setup_counted(trade: bool) -> (Setup, Rc<Cell<usize>>) { setup_counted_lock(trade, None) }
fn setup_counted_lock(trade: bool, lock_value: Option<&str>) -> (Setup, Rc<Cell<usize>>) { setup_counted_lock_variant(trade, lock_value, 0) }
fn setup_counted_lock_variant(trade: bool, lock_value: Option<&str>, variant: u8) -> (Setup, Rc<Cell<usize>>) {
    setup_counted_lock_variant_pair(trade, lock_value, variant, None)
}
fn setup_counted_lock_variant_pair(trade: bool, lock_value: Option<&str>, variant: u8, pair: Option<crate::basicswap::chain_pair::ChainPair>) -> (Setup, Rc<Cell<usize>>) {
    let binding = if trade {
        #[cfg(test)] { let mut claim: serde_json::Value = serde_json::from_str(&super::owned_messaging::fixed_claim()).unwrap();
            claim["mode"] = "create-trade".into();
            if variant != 0 {
                claim["session32"] = hex::encode(hash(&[b"synthetic-session-".as_slice(), &[variant]].concat())).into();
                claim["approvalId32"] = hex::encode(hash(&[b"synthetic-approval-".as_slice(), &[variant]].concat())).into();
            }
            if let Some(lock_value) = lock_value { claim["proposal"]["lock_value"] = lock_value.into(); }
            if let Some(pair) = pair {
                claim["proposal"]["protocol_version"] = "8".into();
                claim["proposal"]["coin_from"] = pair.utxo.coin_id().to_string().into();
                claim["proposal"]["coin_to"] = pair.privacy.coin_id().to_string().into();
            }
            OwnedStoreBinding::from_test_claim(&claim.to_string()).unwrap() }
        #[cfg(not(test))] { let _ = (lock_value,variant,pair); panic!("initial trade scheduler is native test only") }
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
        observations: Cell::new(0),
        messaging_deadline: Cell::new(130),
        observe_hook: RefCell::new(None),
    });
    let maker: MakerApproval = life.binding.approval().unwrap().clone();
    let calls = Rc::new(Cell::new(0));
    let mut rng = Rng::new(calls.clone());
    let mut root = Zeroizing::new([0; 32]);
    rng.fill_bytes(root.as_mut());
    #[cfg(test)]
    if variant != 0 {
        let mut expected = Zeroizing::new([0u8; 32]);
        Rng::new(Rc::new(Cell::new(0))).fill_bytes(expected.as_mut());
        assert!(hash(&root[..]) == hash(&expected[..]), "synthetic wallet root must remain the same");
    }
    rng.counter += u64::from(variant) * 100_000;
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
    ((
        Bridge::new(journal, maker, life.clone(), rng),
        life,
        backend,
        sibling,
    ), calls)
}
fn template() -> TemplateClaim { template_deadline(130) }
fn template_deadline(deadline: u64) -> TemplateClaim { template_deadline_variant(deadline, 0) }
fn template_deadline_variant(deadline: u64, variant: u8) -> TemplateClaim {
    let txid = hex::encode(std::array::from_fn::<_, 32, _>(|i| {
        u8::try_from(i).expect("bounded public vector").wrapping_add(variant)
    }));
    serde_json::from_value(serde_json::json!({"approvalId32":hex::encode(hash(b"fixed-leader-template")),"destination20":hex::encode(&hash(b"fixed-leader-destination")[..20]),
        "inputs":[{"txid":txid,"vout":300,"sequence":4294967293u32,"value":"151500"}],
        "change":{"value":"50000","script":hex::encode([&[0u8,20][..],&hash(b"fixed-leader-change")[..20]].concat())},"maxFee":"500","deadline":deadline.to_string()})).expect("fixed typed template")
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
fn actor_with_peer(trade: bool, live_peer: bool) -> ActorSetup { actor_with_peer_lock(trade, live_peer, None) }
fn actor_with_peer_lock(trade: bool, live_peer: bool, lock_value: Option<&str>) -> ActorSetup { actor_with_peer_lock_variant(trade, live_peer, lock_value, 0) }
fn actor_with_peer_lock_variant(trade: bool, live_peer: bool, lock_value: Option<&str>, variant: u8) -> ActorSetup {
    actor_with_peer_lock_variant_pair(trade, live_peer, lock_value, variant, None)
}
fn actor_with_peer_lock_variant_pair(trade: bool, live_peer: bool, lock_value: Option<&str>, variant: u8, pair: Option<crate::basicswap::chain_pair::ChainPair>) -> ActorSetup {
    #[cfg(all(test, feature = "basicswap-owned-leader-continuation"))]
    if live_peer { continuation::reset_independent_test(); }
    let (bridge, life, outbox, sibling) = if trade { setup_counted_lock_variant_pair(true, lock_value, variant, pair).0 } else { setup() };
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
    let template = template_deadline_variant(130, variant).approval(&maker).expect("typed template");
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
    #[cfg(feature = "basicswap-funded-leader")]
    fn expired_candidate(bytes: &[u8], signer: &SecretKey) -> Vec<u8> {
        let mut event: b::envelope::Event = serde_json::from_slice(bytes).unwrap();
        event.tags.iter_mut().find(|tag| tag.first().is_some_and(|v| v == "expiration")).unwrap()[1] = "99".into();
        let digest = b::envelope::event_digest(&event).unwrap();
        let key = k256::schnorr::SigningKey::from_bytes(&signer.to_bytes()).unwrap();
        let mut auxiliary = Zeroizing::new([0u8; 32]); Rng::new(Rc::new(Cell::new(0))).fill_bytes(auxiliary.as_mut());
        event.id = hex::encode(digest); event.sig = hex::encode(key.sign_raw(&digest, &auxiliary).unwrap().to_bytes());
        serde_json::to_vec(&event).unwrap()
    }
    #[cfg(feature = "basicswap-funded-leader")]
    #[test]
    fn native_candidate_connect_and_bid_rejections_preserve_original_one_use_and_entropy() {
        let ((bridge, life, outbox, _), draws) = setup_counted(true);
        life.messaging_deadline.set(5000);
        let offer = run(&outbox, bridge.prepare(discovery().public_key())).unwrap();
        let incoming = request(&offer.wire, 100).unwrap();
        assert!(bridge.inspect_follower_candidate(&[], &[]).is_err());
        assert!(life.observe().is_ok());
        let mut altered: serde_json::Value = serde_json::from_slice(&incoming).unwrap();
        altered["kind"] = 1.into();
        let before_draws = draws.get();
        let before_writes = outbox.borrow().writes.len();
        let before_record = outbox.borrow().record.clone();
        for malformed in [Vec::new(), vec![0], serde_json::to_vec(&altered).unwrap(), expired_candidate(&incoming, &route())] {
            assert!(bridge.inspect_connect(&malformed).is_err());
            assert!(life.observe().is_ok());
        }
        let nested_busy = Rc::new(Cell::new(false));
        let seen = nested_busy.clone(); let weak = Rc::downgrade(&bridge); let nested = incoming.clone();
        life.observe_hook.replace(Some((life.observations.get() + 2, Box::new(move || {
            seen.set(matches!(weak.upgrade().unwrap().inspect_connect(&nested), Err(crate::basicswap::protocol_vault_async::owned_messaging::Failure::Busy)));
        }))));
        let digest = bridge.inspect_connect(&incoming).unwrap();
        assert!(nested_busy.get());
        assert_eq!(bridge.inspect_connect(&incoming).unwrap(), digest);
        let event: b::envelope::Event = serde_json::from_slice(&incoming).unwrap();
        let expiry: u64 = event.tags.iter().find(|tag| tag.first().is_some_and(|v| v == "expiration")).unwrap()[1].parse().unwrap();
        assert!(digest.valid_until <= expiry && digest.valid_until < life.deadline());
        assert_eq!(draws.get(), before_draws);
        assert_eq!(outbox.borrow().writes.len(), before_writes);
        assert_eq!(outbox.borrow().record, before_record);
        let ack = run(&outbox, bridge.answer(incoming.clone())).unwrap();
        assert!(bridge.retained());
        assert!(bridge.inspect_connect(&incoming).is_err());
        assert!(life.observe().is_ok());
        let valid = bid_frames(&offer.wire, &ack.wire, 100).unwrap();
        let wrong_route = bid_frames_with(&offer.wire, &ack.wire, 100, &peer(b"fixed-candidate-wrong-route"), |_| {}).unwrap();
        let wrong_bid = bid_frames_with(&offer.wire, &ack.wire, 100, &route(), |bid| bid.offer_id[0] ^= 1).unwrap();
        let wrong_proof = bid_frames_with(&offer.wire, &ack.wire, 100, &route(), |bid| bid.kbsf_dleag[100] ^= 1).unwrap();
        let mut expired = valid.clone(); expired[0] = expired_candidate(&expired[0], &route());
        let mut reordered = valid.clone(); reordered.swap(1, 2);
        let mut duplicate_missing = valid.clone(); duplicate_missing[2] = duplicate_missing[1].clone();
        let mut incomplete = valid.clone(); incomplete.pop();
        let before_draws = draws.get();
        let before_writes = outbox.borrow().writes.len();
        let before_record = outbox.borrow().record.clone();
        for (label, malformed) in [("route", wrong_route), ("offer binding", wrong_bid), ("proof", wrong_proof), ("duplicate and missing split", duplicate_missing), ("incomplete", incomplete), ("expired transport", expired), ("malformed", vec![vec![0]])] {
            assert!(bridge.inspect_follower_candidate(&malformed[0], &malformed[1..]).is_err(), "{label}");
            assert!(bridge.retained());
            assert!(life.observe().is_ok());
        }
        let nested_busy = Rc::new(Cell::new(false));
        let seen = nested_busy.clone(); let weak = Rc::downgrade(&bridge); let nested = valid.clone();
        life.observe_hook.replace(Some((life.observations.get() + 2, Box::new(move || {
            seen.set(matches!(weak.upgrade().unwrap().inspect_follower_candidate(&nested[0], &nested[1..]), Err(crate::basicswap::protocol_vault_async::owned_messaging::Failure::Busy)));
        }))));
        let digest = bridge.inspect_follower_candidate(&valid[0], &valid[1..]).unwrap();
        assert!(nested_busy.get());
        assert_eq!(bridge.inspect_follower_candidate(&valid[0], &valid[1..]).unwrap(), digest);
        let expiry = valid.iter().map(|bytes| { let event: b::envelope::Event = serde_json::from_slice(bytes).unwrap(); event.tags.iter().find(|tag| tag.first().is_some_and(|v| v == "expiration")).unwrap()[1].parse::<u64>().unwrap() }).min().unwrap();
        assert!(digest.valid_until <= expiry && digest.valid_until < life.deadline());
        // Stock assembly accepts authenticated chunks in transport delivery order.
        let reordered_digest = bridge.inspect_follower_candidate(&reordered[0], &reordered[1..]).unwrap();
        assert_ne!(reordered_digest, digest);
        assert_eq!(bridge.inspect_follower_candidate(&reordered[0], &reordered[1..]).unwrap(), reordered_digest);
        assert_eq!(draws.get(), before_draws);
        assert_eq!(outbox.borrow().writes.len(), before_writes);
        assert_eq!(outbox.borrow().record, before_record);
        let (owner, maker, _) = bridge.take_retained_for_leader().unwrap();
        let template = template().approval(&maker).unwrap(); life.plan.set(template.commitment());
        assert!(preparation::admit(owner, maker, template, &valid[0], &valid[1..], life.as_ref()).is_ok());
        assert!(bridge.take_retained_for_leader().is_err());
        life.revoke(); run(&outbox, life.store.close()).unwrap();
    }

    #[cfg(feature = "basicswap-funded-leader")]
    #[test]
    fn native_candidate_lost_original_authority_is_not_treated_as_a_recoverable_peer_rejection() {
        for retained in [false, true] {
            let ((bridge, life, outbox, _), draws) = setup_counted(true);
            let offer = run(&outbox, bridge.prepare(discovery().public_key())).unwrap();
            let incoming = request(&offer.wire, 100).unwrap();
            let frames = if retained {
                let ack = run(&outbox, bridge.answer(incoming.clone())).unwrap();
                Some(bid_frames(&offer.wire, &ack.wire, 100).unwrap())
            } else { None };
            let before_draws = draws.get(); let before_writes = outbox.borrow().writes.len();
            outbox.borrow_mut().fence = Some(hash(b"fixed-candidate-foreign-fence"));
            if let Some(frames) = frames { assert!(bridge.inspect_follower_candidate(&frames[0], &frames[1..]).is_err()); }
            else { assert!(bridge.inspect_connect(&incoming).is_err()); }
            assert!(life.observe().is_err());
            assert!(bridge.take_retained_for_leader().is_err());
            assert_eq!(draws.get(), before_draws); assert_eq!(outbox.borrow().writes.len(), before_writes);
            run(&outbox, life.store.close()).unwrap();
        }
    }

    #[cfg(feature = "basicswap-funded-leader")]
    #[test]
    fn native_candidate_msg3_rejections_and_repeated_preview_preserve_original_created_actor() {
        let (actor, life, backend, outbox) = actor_with_peer(true, true);
        run(&backend, actor.begin(Request::CreateV3).unwrap()).unwrap();
        let PublicResult::LeaderCommitted(messages) = run(&backend, actor.begin(Request::MaterializeLeader).unwrap()).unwrap() else { panic!("committed"); };
        let destination = hash(b"fixed-leader-destination")[..20].try_into().unwrap();
        let valid = continuation::msg3(messages.envelopes.iter().map(|v| v.bytes.clone()).collect(), messages.graph_digest, destination, 100).unwrap();
        let mut altered: serde_json::Value = serde_json::from_slice(&valid).unwrap(); altered["kind"] = 1.into();
        let rng_calls = actor.0.engine.borrow().as_ref().unwrap().rng.calls.clone();
        let before_draws = rng_calls.get(); let before_writes = backend.borrow().writes.len(); let before_record = backend.borrow().record.clone();
        for malformed in [Vec::new(), vec![0], serde_json::to_vec(&altered).unwrap()] {
            assert!(actor.inspect_leader_recovery(&malformed).is_err());
            assert!(life.observe().is_ok());
        }
        let digest = actor.inspect_leader_recovery(&valid).unwrap();
        assert_eq!(actor.inspect_leader_recovery(&valid).unwrap(), digest);
        assert_eq!(rng_calls.get(), before_draws); assert_eq!(backend.borrow().writes.len(), before_writes); assert_eq!(backend.borrow().record, before_record);
        run(&backend, actor.begin(Request::AdmitLeaderRecovery { frame: valid }).unwrap()).unwrap();
        assert!(matches!(run(&backend, actor.begin(Request::MaterializeLeaderRecovery).unwrap()).unwrap(), PublicResult::LeaderRecoveryPrepared(_)));
        life.revoke(); run(&backend, actor.quiesce_and_release()).unwrap(); run(&outbox, life.store.close()).unwrap();
    }
    #[cfg(feature = "basicswap-funded-leader")]
    #[test]
    fn native_candidate_bridge_observer_close_before_and_after_parse_never_traps_or_restores_owner() {
        for follower in [false, true] {
            for after_parse in [false, true] {
                let ((bridge, life, outbox, _), draws) = setup_counted(true);
                let offer = run(&outbox, bridge.prepare(discovery().public_key())).unwrap();
                let incoming = request(&offer.wire, 100).unwrap();
                let frames = if follower {
                    let ack = run(&outbox, bridge.answer(incoming.clone())).unwrap();
                    Some(bid_frames(&offer.wire, &ack.wire, 100).unwrap())
                } else { None };
                let inspect = || match &frames {
                    Some(frames) => bridge.inspect_follower_candidate(&frames[0], &frames[1..]),
                    None => bridge.inspect_connect(&incoming),
                };
                let observed = life.observations.get(); inspect().unwrap();
                let samples = life.observations.get() - observed;
                assert!(samples > 2, "candidate must guard the imported parsing interval");
                let close_at = life.observations.get() + if after_parse { samples } else { 2 };
                let weak = Rc::downgrade(&bridge);
                life.observe_hook.replace(Some((close_at, Box::new(move || weak.upgrade().unwrap().close()))));
                let before_draws = draws.get(); let before_writes = outbox.borrow().writes.len(); let before_record = outbox.borrow().record.clone();
                assert!(inspect().is_err());
                assert!(life.observe_hook.borrow().is_none(), "actual imported observer invoked close");
                assert!(life.observe().is_err()); assert!(!bridge.retained());
                assert!(bridge.take_retained_for_leader().is_err()); assert!(inspect().is_err());
                assert_eq!(draws.get(), before_draws); assert_eq!(outbox.borrow().writes.len(), before_writes); assert_eq!(outbox.borrow().record, before_record);
                run(&outbox, life.store.close()).unwrap();
            }
        }
    }

    #[cfg(feature = "basicswap-funded-leader")]
    #[test]
    fn native_candidate_msg3_expired_or_lost_original_authority_revokes_without_entropy_or_checkpoint() {
        for expired in [false, true] {
            let (actor, life, backend, outbox) = actor_with_peer(true, true);
            run(&backend, actor.begin(Request::CreateV3).unwrap()).unwrap();
            let PublicResult::LeaderCommitted(messages) = run(&backend, actor.begin(Request::MaterializeLeader).unwrap()).unwrap() else { panic!("committed"); };
            let destination = hash(b"fixed-leader-destination")[..20].try_into().unwrap();
            let valid = continuation::msg3(messages.envelopes.iter().map(|v| v.bytes.clone()).collect(), messages.graph_digest, destination, 100).unwrap();
            let draws = actor.0.engine.borrow().as_ref().unwrap().rng.calls.clone();
            let before_draws = draws.get(); let before_writes = backend.borrow().writes.len(); let before_record = backend.borrow().record.clone();
            if expired { life.now.set(130); } else { outbox.borrow_mut().fence = Some(hash(b"fixed-msg3-candidate-foreign-fence")); }
            assert!(actor.inspect_leader_recovery(&valid).is_err());
            assert!(actor.inspect_leader_recovery(&valid).is_err());
            assert!(actor.begin(Request::LeaderPreview).is_err());
            assert_eq!(draws.get(), before_draws); assert_eq!(backend.borrow().writes.len(), before_writes); assert_eq!(backend.borrow().record, before_record);
            run(&backend, actor.quiesce_and_release()).unwrap(); run(&outbox, life.store.close()).unwrap();
        }
    }
    #[cfg(feature = "basicswap-funded-leader")]
    #[test]
    fn native_candidate_shorter_offer_bounds_later_longer_connect_without_consuming_original() {
        let ((bridge, life, outbox, _), draws) = setup_counted(true);
        life.messaging_deadline.set(5000);
        let offer = run(&outbox, bridge.prepare(discovery().public_key())).unwrap();
        let incoming = request(&offer.wire, 110).unwrap();
        life.now.set(110);
        let event: b::envelope::Event = serde_json::from_slice(&incoming).unwrap();
        let request_expiry: u64 = event.tags.iter().find(|tag| tag.first().is_some_and(|v| v == "expiration")).unwrap()[1].parse().unwrap();
        assert!(offer.semantic_deadline < request_expiry && request_expiry < life.deadline(), "actual later CONNECT outlives its original offer and both precede owner cutoff");
        let before_draws = draws.get(); let before_writes = outbox.borrow().writes.len(); let before_record = outbox.borrow().record.clone();
        let inspected = bridge.inspect_connect(&incoming).unwrap();
        assert_eq!(inspected.valid_until, offer.semantic_deadline);
        assert_eq!(bridge.inspect_connect(&incoming).unwrap(), inspected);
        assert_eq!(draws.get(), before_draws); assert_eq!(outbox.borrow().writes.len(), before_writes); assert_eq!(outbox.borrow().record, before_record);
        run(&outbox, bridge.answer(incoming)).unwrap(); assert!(bridge.retained());
        life.revoke(); run(&outbox, life.store.close()).unwrap();
    }
    #[cfg(feature = "basicswap-funded-leader")]
    #[test]
    fn native_candidate_semantic_bid_rejections_preserve_same_original_for_actual_admission() {
        let ((bridge, life, outbox, _), draws) = setup_counted(true);
        life.messaging_deadline.set(5000);
        let offer = run(&outbox, bridge.prepare(discovery().public_key())).unwrap();
        let ack = run(&outbox, bridge.answer(request(&offer.wire, 100).unwrap())).unwrap();
        let valid = bid_frames(&offer.wire, &ack.wire, 100).unwrap();
        let changes: [(&str, fn(&mut Bid)); 5] = [
            ("amount", |bid| bid.amount -= 1),
            ("amount_to", |bid| bid.amount_to += 1),
            ("noncanonical private view", |bid| bid.kbvf = ViewShare::from_bytes(Zeroizing::new([0xff; 32]))),
            ("zero destination", |bid| bid.dest_af = Zeroizing::new(vec![0; 20])),
            ("message network", |bid| bid.message_nets = "invalid".into()),
        ];
        let before_draws = draws.get(); let before_writes = outbox.borrow().writes.len(); let before_record = outbox.borrow().record.clone();
        for (label, change) in changes {
            let candidate = bid_frames_with(&offer.wire, &ack.wire, 100, &route(), change).unwrap();
            assert!(bridge.inspect_follower_candidate(&candidate[0], &candidate[1..]).is_err(), "{label}");
            assert!(bridge.retained()); assert!(life.observe().is_ok());
            assert_eq!(draws.get(), before_draws); assert_eq!(outbox.borrow().writes.len(), before_writes); assert_eq!(outbox.borrow().record, before_record);
        }
        let shorter = bid_frames_with(&offer.wire, &ack.wire, 100, &route(), |bid| bid.time_valid = 600).unwrap();
        let shorter_inspected = bridge.inspect_follower_candidate(&shorter[0], &shorter[1..]).unwrap();
        assert_eq!(shorter_inspected.valid_until, 700);
        life.now.set(701);
        assert!(bridge.inspect_follower_candidate(&shorter[0], &shorter[1..]).is_err());
        assert!(bridge.retained()); assert!(life.observe().is_ok());
        let inspected = bridge.inspect_follower_candidate(&valid[0], &valid[1..]).unwrap();
        assert_eq!(bridge.inspect_follower_candidate(&valid[0], &valid[1..]).unwrap(), inspected);
        assert_eq!(draws.get(), before_draws); assert_eq!(outbox.borrow().writes.len(), before_writes); assert_eq!(outbox.borrow().record, before_record);
        let (owner, maker, _) = bridge.take_retained_for_leader().unwrap();
        let template = template_deadline(1000).approval(&maker).unwrap(); life.plan.set(template.commitment());
        assert!(preparation::admit(owner, maker, template, &valid[0], &valid[1..], life.as_ref()).is_ok());
        assert!(bridge.take_retained_for_leader().is_err());
        life.revoke(); run(&outbox, life.store.close()).unwrap();
    }
    #[cfg(feature = "basicswap-funded-leader")]
    #[test]
    fn native_follower_message_orphans_conflicts_and_invalids_do_not_admit_or_consume() {
        use crate::basicswap::outbox::owned_offer::FollowerMessageKind;
        let ((bridge, life, outbox, _), draws) = setup_counted(true);
        life.messaging_deadline.set(5000);
        let offer = run(&outbox, bridge.prepare(discovery().public_key())).unwrap();
        assert!(bridge.inspect_follower_message(&[0]).is_err()); assert!(life.observe().is_ok());
        let ack = run(&outbox, bridge.answer(request(&offer.wire, 100).unwrap())).unwrap();
        let valid = bid_frames(&offer.wire, &ack.wire, 100).unwrap();
        let sender = taker(); let signer = route(); let foreign = peer(b"fixed-follower-message-foreign-peer");
        let conflict = bid_frames_changed(&offer.wire, &ack.wire, 100, PeerFrameSource { sender: &sender, signer: &signer, sent: 100 }, |_| {}, |split| { if split.sequence == 1 { split.dleag[0] ^= 1; } }).unwrap();
        let bad_subtype = bid_frames_changed(&offer.wire, &ack.wire, 100, PeerFrameSource { sender: &sender, signer: &signer, sent: 100 }, |_| {}, |split| split.subtype = 2).unwrap();
        let bad_parent = bid_frames_changed(&offer.wire, &ack.wire, 100, PeerFrameSource { sender: &sender, signer: &signer, sent: 100 }, |_| {}, |split| split.parent_id[0] ^= 1).unwrap();
        let foreign_peer = bid_frames_changed(&offer.wire, &ack.wire, 100, PeerFrameSource { sender: &foreign, signer: &signer, sent: 100 }, |_| {}, |_| {}).unwrap();
        let older = bid_frames_changed(&offer.wire, &ack.wire, 100, PeerFrameSource { sender: &sender, signer: &signer, sent: 0 }, |_| {}, |_| {}).unwrap();
        let before_draws = draws.get(); let before_writes = outbox.borrow().writes.len(); let before_record = outbox.borrow().record.clone();
        let mut orphans = Vec::new();
        for n in [4usize, 2, 3, 1] {
            let inspected = bridge.inspect_follower_message(&valid[n]).unwrap();
            assert_eq!(inspected.frame_digest, hash(&valid[n]));
            assert_eq!(inspected.metadata.kind, FollowerMessageKind::Split);
            assert_eq!(inspected.metadata.sequence, Some(u8::try_from(n).unwrap()));
            assert_eq!(inspected.metadata.bid_id, inspected.metadata.parent_id);
            assert!(inspected.metadata.valid_until <= offer.semantic_deadline);
            orphans.push(inspected);
        }
        let parent = bridge.inspect_follower_message(&valid[0]).unwrap();
        assert_eq!(parent.metadata.kind, FollowerMessageKind::Bid); assert_eq!(parent.metadata.sequence, None);
        assert_eq!(parent.metadata.message_id, parent.metadata.bid_id); assert_eq!(parent.metadata.bid_id, parent.metadata.parent_id);
        for orphan in orphans { assert_eq!(orphan.metadata.parent_id, parent.metadata.message_id); }
        let first = bridge.inspect_follower_message(&valid[1]).unwrap();
        assert_eq!(bridge.inspect_follower_message(&valid[1]).unwrap(), first);
        assert_eq!(valid[0], conflict[0]);
        let conflicting = bridge.inspect_follower_message(&conflict[1]).unwrap();
        assert_eq!(conflicting.metadata.parent_id, first.metadata.parent_id); assert_eq!(conflicting.metadata.sequence, first.metadata.sequence);
        assert_ne!(conflicting.frame_digest, first.frame_digest); assert_ne!(conflicting.metadata.message_id, first.metadata.message_id);
        // Conflicting proof bytes are routing metadata, never a proof verdict or retained assembly.
        assert_eq!(bridge.inspect_follower_message(&valid[1]).unwrap(), first);
        for invalid in [&bad_subtype[1], &bad_parent[1], &foreign_peer[0], &foreign_peer[1], &vec![0]] {
            assert!(bridge.inspect_follower_message(invalid).is_err()); assert!(bridge.retained()); assert!(life.observe().is_ok());
        }
        assert_eq!(bridge.inspect_follower_message(&older[1]).unwrap().metadata.valid_until, 3600);
        life.now.set(3601);
        assert!(bridge.inspect_follower_message(&older[0]).is_err()); assert!(bridge.inspect_follower_message(&older[1]).is_err());
        assert!(bridge.retained()); assert!(life.observe().is_ok());
        assert_eq!(bridge.inspect_follower_message(&valid[0]).unwrap(), parent);
        assert_eq!(draws.get(), before_draws); assert_eq!(outbox.borrow().writes.len(), before_writes); assert_eq!(outbox.borrow().record, before_record);
        // Only the separate complete candidate operation verifies the full proof and terms.
        bridge.inspect_follower_candidate(&valid[0], &valid[1..]).unwrap();
        let (owner, maker, _) = bridge.take_retained_for_leader().unwrap();
        assert!(bridge.inspect_follower_message(&valid[0]).is_err());
        let template = template_deadline(3690).approval(&maker).unwrap(); life.plan.set(template.commitment());
        assert!(preparation::admit(owner, maker, template, &valid[0], &valid[1..], life.as_ref()).is_ok());
        life.revoke(); run(&outbox, life.store.close()).unwrap();
    }

    #[cfg(feature = "basicswap-funded-leader")]
    #[test]
    fn native_follower_message_nested_busy_and_observer_close_do_not_restore_owner() {
        for after_decode in [false, true] {
            let ((bridge, life, outbox, _), draws) = setup_counted(true);
            let offer = run(&outbox, bridge.prepare(discovery().public_key())).unwrap();
            let ack = run(&outbox, bridge.answer(request(&offer.wire, 100).unwrap())).unwrap();
            let frames = bid_frames(&offer.wire, &ack.wire, 100).unwrap();
            let before = life.observations.get(); let original = bridge.inspect_follower_message(&frames[4]).unwrap();
            let samples = life.observations.get() - before; assert!(samples > 2);
            let nested = frames[4].clone(); let weak = Rc::downgrade(&bridge); let busy = Rc::new(Cell::new(false)); let seen = busy.clone();
            life.observe_hook.replace(Some((life.observations.get() + 2, Box::new(move || {
                seen.set(matches!(weak.upgrade().unwrap().inspect_follower_message(&nested), Err(crate::basicswap::protocol_vault_async::owned_messaging::Failure::Busy)));
            }))));
            let before_draws = draws.get(); let before_writes = outbox.borrow().writes.len(); let before_record = outbox.borrow().record.clone();
            assert_eq!(bridge.inspect_follower_message(&frames[4]).unwrap(), original); assert!(busy.get()); assert!(bridge.retained());
            let weak = Rc::downgrade(&bridge);
            life.observe_hook.replace(Some((life.observations.get() + if after_decode { samples } else { 2 }, Box::new(move || weak.upgrade().unwrap().close()))));
            assert!(bridge.inspect_follower_message(&frames[4]).is_err());
            assert!(life.observe_hook.borrow().is_none()); assert!(life.observe().is_err()); assert!(!bridge.retained());
            assert!(bridge.take_retained_for_leader().is_err()); assert!(bridge.inspect_follower_message(&frames[4]).is_err());
            assert_eq!(draws.get(), before_draws); assert_eq!(outbox.borrow().writes.len(), before_writes); assert_eq!(outbox.borrow().record, before_record);
            run(&outbox, life.store.close()).unwrap();
        }
    }

    #[cfg(feature = "basicswap-funded-leader")]
    #[test]
    fn native_follower_message_real_authority_loss_closes_without_entropy_or_write() {
        for expired in [false, true] {
            let ((bridge, life, outbox, _), draws) = setup_counted(true);
            let offer = run(&outbox, bridge.prepare(discovery().public_key())).unwrap();
            let ack = run(&outbox, bridge.answer(request(&offer.wire, 100).unwrap())).unwrap();
            let frames = bid_frames(&offer.wire, &ack.wire, 100).unwrap();
            let before_draws = draws.get(); let before_writes = outbox.borrow().writes.len();
            if expired { life.now.set(10000); } else { outbox.borrow_mut().fence = Some(hash(b"fixed-frame-classifier-foreign-fence")); }
            assert!(bridge.inspect_follower_message(&frames[0]).is_err()); assert!(!bridge.retained());
            assert!(bridge.take_retained_for_leader().is_err()); assert!(life.observe().is_err());
            assert_eq!(draws.get(), before_draws); assert_eq!(outbox.borrow().writes.len(), before_writes);
            run(&outbox, life.store.close()).unwrap();
        }
    }
    #[cfg(feature = "basicswap-owned-leader-continuation")]
    #[test]
    fn continuation_stage_budget_is_closed_by_actual_dispatch_and_action() {
        use leader_materializer::ContinuationDispatch::{Cached, InitialMaterialization};
        assert!(InitialMaterialization.permits_deadline("materialize-leader", 100, 220, 1000));
        assert!(!InitialMaterialization.permits_deadline("materialize-leader", 100, 221, 1000));
        assert!(!InitialMaterialization.permits_deadline("materialize-leader", 100, 220, 219));
        assert!(!InitialMaterialization.permits_deadline("materialize-leader", u64::MAX - 1, u64::MAX, u64::MAX));
        for action in ["prepare-v5", "fund-lock", "initialize", "publish-msg4"] {
            assert!(!InitialMaterialization.permits_deadline(action, 100, 131, 1000));
            assert!(InitialMaterialization.permits_deadline(action, 100, 130, 1000));
        }
        assert!(Cached.permits_deadline("materialize-leader", 100, 130, 1000));
        assert!(!Cached.permits_deadline("materialize-leader", 100, 131, 1000));
        assert!(!Cached.permits_deadline("materialize-leader", 100, 100, 1000));
    }
    #[cfg(feature = "basicswap-owned-leader-continuation")]
    #[test]
    fn owned_continuation_same_original_owner_and_peer_reach_prepared_without_reconstruction() {
        let started = std::time::Instant::now();
        let (actor, life, backend, outbox) = actor_with_peer(true, true);
        run(&backend, actor.begin(Request::CreateV3).unwrap()).unwrap();
        let PublicResult::LeaderPreview(before) = run(&backend, actor.begin(Request::LeaderPreview).unwrap()).unwrap() else { panic!("preview"); };
        let draws = actor.0.engine.borrow().as_ref().unwrap().rng.calls.clone();
        {
            let mut borrowed = actor.0.engine.borrow_mut(); let engine = borrowed.as_mut().unwrap();
            assert_eq!(leader_materializer::continuation_dispatch(engine).unwrap(), leader_materializer::ContinuationDispatch::InitialMaterialization);
        }
        for stage in [state_leader::Stage::ProofStarted, state_leader::Stage::ProofCommitted, state_leader::Stage::RefundStarted, state_leader::Stage::RefundCommitted] {
            { let mut borrowed = actor.0.engine.borrow_mut(); let engine = borrowed.as_mut().unwrap(); let StateEngine::LeaderV3(v) = &mut engine.flavor else { panic!("V3"); }; v.state.as_mut().unwrap().stage = stage; }
            assert!(leader_materializer::continuation_dispatch(actor.0.engine.borrow().as_ref().unwrap()).is_err());
        }
        let workspace = { let mut borrowed = actor.0.engine.borrow_mut(); let engine = borrowed.as_mut().unwrap(); let StateEngine::LeaderV3(v) = &mut engine.flavor else { panic!("V3"); }; v.state.as_mut().unwrap().stage = state_leader::Stage::Created; v.workspace.take() };
        assert!(leader_materializer::continuation_dispatch(actor.0.engine.borrow().as_ref().unwrap()).is_err());
        { let mut borrowed = actor.0.engine.borrow_mut(); let engine = borrowed.as_mut().unwrap(); let StateEngine::LeaderV3(v) = &mut engine.flavor else { panic!("V3"); }; v.workspace = workspace; }
        #[cfg(feature = "basicswap-owned-leader-recovery")]
        let created = { let engine = actor.0.engine.borrow(); let engine = engine.as_ref().unwrap();
            let StateEngine::LeaderV3(v) = &engine.flavor else { panic!("original V3"); };
            (engine.revision.unwrap(), v.state.as_ref().unwrap().revision) };
        let activity_before = leader_materializer::activity();
        let PublicResult::LeaderCommitted(messages) = run(&backend, actor.begin(Request::MaterializeLeader).unwrap()).unwrap() else { panic!("committed"); };
        let writes = backend.borrow().writes.len();
        let ciphertext = backend.borrow().record.clone();
        let revision = actor.0.engine.borrow().as_ref().unwrap().revision;
        let rng_draws = draws.get();
        let production = leader_materializer::activity();
        assert!(production.proof > activity_before.proof && production.refund_signature > activity_before.refund_signature
            && production.message_prepare > activity_before.message_prepare && production.message_finish > activity_before.message_finish);
        assert_eq!(leader_materializer::continuation_dispatch(actor.0.engine.borrow().as_ref().unwrap()).unwrap(), leader_materializer::ContinuationDispatch::Cached);
        let PublicResult::LeaderCommitted(cached) = run(&backend, actor.begin(Request::ObserveLeaderCommitted).unwrap()).unwrap() else { panic!("cached"); };
        assert!(cached.envelopes.iter().map(|v| (&v.bytes, v.id, v.event_id, v.sent, v.expires, v.valid_until)).collect::<Vec<_>>() == messages.envelopes.iter().map(|v| (&v.bytes, v.id, v.event_id, v.sent, v.expires, v.valid_until)).collect::<Vec<_>>(), "cached envelopes and exact bounds differ");
        assert_eq!(cached.proof_digest, messages.proof_digest); assert_eq!(cached.graph_digest, messages.graph_digest);
        assert_eq!(backend.borrow().writes.len(), writes); assert!(backend.borrow().record == ciphertext);
        assert_eq!(actor.0.engine.borrow().as_ref().unwrap().revision, revision);
        assert_eq!(draws.get(), rng_draws); assert_eq!(leader_materializer::activity(), production);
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
        assert_eq!(leader_materializer::continuation_dispatch(engine).unwrap(), leader_materializer::ContinuationDispatch::Cached);
        assert_eq!(before.kal, v.state.own.public); assert_eq!(before.graph_digest32, hex::encode(v.state.own.graph.digest));
        assert_eq!(before.session32, hex::encode(engine.session.digest())); assert_eq!(before.store_namespace32, hex::encode(engine.namespace().0));
        #[cfg(feature = "basicswap-owned-leader-recovery")]
        {
            let raw = backend.borrow().record.clone().unwrap();
            let acknowledgement = owned_leader_recovery::PreparedAcknowledgement::issue(&descriptor, &v.state, hash(&raw)).unwrap();
            let mut root = Zeroizing::new([0u8;32]); Rng::new(Rc::new(Cell::new(0))).fill_bytes(root.as_mut());
            let wallet = v.original.admission.public.maker.wallet();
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
        drop(borrowed);
        let before_tamper_draws = draws.get(); let before_tamper_activity = leader_materializer::activity(); let before_tamper_writes = backend.borrow().writes.len();
        backend.borrow_mut().record.as_mut().unwrap()[0] ^= 1;
        assert!(run(&backend, actor.begin(Request::ObserveLeaderCommitted).unwrap()).is_err());
        assert_eq!(draws.get(), before_tamper_draws); assert_eq!(leader_materializer::activity(), before_tamper_activity);
        assert_eq!(backend.borrow().writes.len(), before_tamper_writes);
        life.revoke(); run(&backend, actor.quiesce_and_release()).unwrap(); run(&outbox, life.store.close()).unwrap();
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
        let ack = CheckedConnect::from_received(&received, b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX, now).map_err(Failure::Protocol)?;
        let mut rng = Rng::new(Rc::new(Cell::new(0))); rng.counter = 900;
        let mut outbox = run(&Rc::new(RefCell::new(Backend::new())), Outbox::create(
            MemoryCheckpoint(None), Zeroizing::new(hash(b"fixed-continuation-peer-outbox-key")),
            hash(b"fixed-continuation-peer-outbox-scope"), now, &mut rng)).map_err(Failure::Protocol)?;
        let connection = run(&Rc::new(RefCell::new(Backend::new())), outbox.enqueue_checked_connection(
            &hand.request, SessionKeys { messaging: taker(), route: route() }, &checked, now, &mut rng)).map_err(Failure::Protocol)?;
        run(&Rc::new(RefCell::new(Backend::new())), outbox.next_delivery(now, &mut rng)).map_err(Failure::Protocol)?;
        run(&Rc::new(RefCell::new(Backend::new())), outbox.accept_ack(&connection.event_id, &ack.connection, now, &mut rng)).map_err(Failure::Protocol)?;
        let direction = Direction::from_offer_ids(checked.advertisement.terms.coin_from, checked.advertisement.terms.coin_to).map_err(Failure::Protocol)?;
        let intent = LocalTradeIntent::new(hash(b"fixed-continuation-peer-wallet"), hash(b"fixed-continuation-peer-intent"),
            checked.advertisement.terms.clone(), hash(b"fixed-continuation-peer-destination")[..20].try_into().map_err(|_| Failure::Identity)?,
            now.checked_add(3600).ok_or(Failure::Clock)?, SignerRole::Follower, direction).map_err(Failure::Protocol)?;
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
            let claim=v.state.own.fixed_funded_claim(v.original.admission.terms.protocol_version,&v.state.bound,&lock,&terms,&graph,&spend.payload,&release.payload)?;
            drop(borrowed);peer.claim=Some((hash(msg4),hash(msg5),Zeroizing::new(claim.clone())));Ok(claim)
        })
    }
    #[cfg(all(test, feature="basicswap-funded-leader"))]
    pub(super) fn resign_observed_peer(raw: &[u8], parent: &[u8], member: usize, flag: u8) -> Vec<u8> {
        use bitcoin::consensus::{deserialize, serialize};
        let mut tx: bitcoin::Transaction = deserialize(raw).unwrap();
        let parent: bitcoin::Transaction = deserialize(parent).unwrap();
        let id = tx.compute_txid(); let witness_id = tx.compute_wtxid();
        let mut witness = tx.input[0].witness.to_vec();
        let script = bitcoin::ScriptBuf::from_bytes(witness.last().unwrap().clone());
        let prevout = &parent.output[tx.input[0].previous_output.vout as usize];
        witness[member] = PEER.with(|slot| {
            let peer = slot.borrow(); let peer = peer.as_ref().unwrap();
            let engine = peer.vault.0.engine.borrow();
            let StateEngine::FollowerRefundV4(v) = &engine.as_ref().unwrap().flavor else { panic!("V4") };
            v.state.own.test_observed_signature(&tx, &script, prevout, flag)
        });
        tx.input[0].witness = bitcoin::Witness::from_slice(&witness);
        assert_eq!(tx.compute_txid(), id); assert_ne!(tx.compute_wtxid(), witness_id);
        serialize(&tx)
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
    type FundedFlow = (ActorSetup, settlement::Association, Zeroizing<[u8; 32]>, String);
    fn flow() -> FundedFlow { flow_lock("172800") }
    fn flow_lock(lock_value: &str) -> FundedFlow { flow_lock_recipient(lock_value, None) }
    fn flow_lock_recipient(lock_value: &str, view: Option<[u8; 32]>) -> FundedFlow { flow_lock_recipient_variant(lock_value, view, 0) }
    fn flow_lock_recipient_variant(lock_value: &str, view: Option<[u8; 32]>, variant: u8) -> FundedFlow {
        flow_lock_recipient_variant_pair(lock_value, view, variant, None)
    }
    fn flow_lock_recipient_variant_pair(lock_value: &str, view: Option<[u8; 32]>, variant: u8, pair: Option<crate::basicswap::chain_pair::ChainPair>) -> FundedFlow {
        let varied = |label: &[u8]| if variant == 0 { hash(label) } else { hash(&[label, &[variant]].concat()) };
        let setup = actor_with_peer_lock_variant_pair(true, true, Some(lock_value), variant, pair);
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
                    operation_id: hex::encode(varied(b"owned-settlement-operation")),
                    plan_digest: hex::encode(varied(b"owned-settlement-plan")),
                    authority_history: hex::encode(varied(b"owned-settlement-history")),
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
                wallet: v.original.admission.public.maker.wallet(),
                protocol_namespace: e.namespace().0,
                session: e.session.digest(),
                graph: v.state.own.graph.digest,
                reservation: varied(b"owned-settlement-operation"),
                plan: varied(b"owned-settlement-plan"),
                history: varied(b"owned-settlement-history"),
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
        if let Some(view) = view { entropy[32..].copy_from_slice(&view); }
        let mut address = match pair.map(|p| p.privacy) {
            Some(crate::basicswap::chain_pair::PrivacyAsset::Monero) => vec![18],
            _ => vec![0xb2, 0x20],
        };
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
    fn funded_completion_reserve_refuses_old_hour_cache_equality_and_overflow() {
        use bitcoin::Sequence;
        use crate::basicswap::ltc_graph::CsvDelay;
        let sequence = Sequence::from_consensus(CsvDelay::seconds(172800).unwrap().sequence());
        let now = 100;
        let boundary = now + settlement::COMPLETION_BUDGET_SECONDS;
        assert!(settlement::check_completion_budget(now, boundary + 1, boundary + 1, sequence).is_ok());
        for (msg4, msg5) in [(boundary, boundary + 1), (boundary + 1, boundary),
            (now + 3600, now + 3600), (boundary - 1, boundary + 1)] {
            assert!(matches!(settlement::check_completion_budget(now, msg4, msg5, sequence), Err(Failure::Clock)));
        }
        let last_safe_now = u64::MAX - settlement::COMPLETION_BUDGET_SECONDS - 1;
        assert!(settlement::check_completion_budget(last_safe_now, u64::MAX, u64::MAX, sequence).is_ok());
        for now in [last_safe_now + 1, last_safe_now + 2, u64::MAX] {
            assert!(matches!(settlement::check_completion_budget(now, u64::MAX, u64::MAX, sequence), Err(Failure::Clock)));
        }
        let short = Sequence::from_consensus(CsvDelay::seconds(7680).unwrap().sequence());
        assert!(matches!(settlement::check_completion_budget(100, 172900, 172900, short), Err(Failure::Clock)));
        assert!(matches!(settlement::check_completion_budget(100, 172900, 172900, Sequence::from_consensus(1 << 31)), Err(Failure::Identity)));
    }

    #[test]
    fn funded_short_csv_refuses_before_lock_spend_checkpoint() {
        let ((actor, life, backend, outbox), _, _, _) = flow_lock("7680");
        let protocol_before = backend.borrow().record.clone();
        let outbox_before = outbox.borrow().record.clone();
        assert!(matches!(run(&backend, actor.begin(Request::AdmitLockSpend).unwrap()), Err(Failure::Clock)));
        assert!(backend.borrow().record == protocol_before, "protocol checkpoint changed before V6 refusal");
        assert!(outbox.borrow().record == outbox_before, "original outbox checkpoint changed");
        life.revoke();
        let _ = run(&backend, actor.quiesce_and_release());
        run(&outbox, life.store.close()).unwrap();
    }

    #[test]
    fn funded_csv_budget_uses_decoded_bip68_time_and_refuses_disabled_or_block_delays() {
        use bitcoin::Sequence;
        use crate::basicswap::ltc_graph::CsvDelay;
        let stock = Sequence::from_consensus(CsvDelay::seconds(172800).unwrap().sequence());
        assert_eq!(sealed::csv_seconds(stock).unwrap(), 173056);
        let old_fixture = Sequence::from_consensus(CsvDelay::seconds(7680).unwrap().sequence());
        assert!(sealed::csv_seconds(old_fixture).unwrap() <= settlement::MINIMUM_FUNDING_CSV_SECONDS);
        let below = Sequence::from_consensus((1 << 22) | 29);
        let above = Sequence::from_consensus((1 << 22) | 30);
        assert!(sealed::csv_seconds(below).unwrap() <= settlement::MINIMUM_FUNDING_CSV_SECONDS);
        assert!(sealed::csv_seconds(above).unwrap() > settlement::MINIMUM_FUNDING_CSV_SECONDS);
        assert!(matches!(sealed::csv_seconds(Sequence::from_consensus(1)), Err(Failure::Identity)));
        for bit in (16..32).filter(|bit| *bit != 22) {
            let raw = (1 << 22) | (1 << bit) | 338;
            assert!(matches!(sealed::csv_seconds(Sequence::from_consensus(raw)), Err(Failure::Identity)));
        }
        assert!(CsvDelay::seconds(u32::MAX).is_err());
    }

    struct CompletedNativeOwner { store: Store, record: sealed::Record, checkpoint: [u8; 32], ltc: Vec<u8>, wow: Vec<u8> }
    fn completed_native_owner(variant: u8) -> CompletedNativeOwner {
        let mut recipient_view = [0u8; 32]; recipient_view[0] = 7 + variant;
        let ((actor, life, backend, outbox), association, key, policy) = flow_lock_recipient_variant("172800", Some(recipient_view), variant);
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
        let original_share = capsule.claim(&claim).unwrap();
        let mut changed_claims = Vec::new();
        for flag in [1, 2, 3, 0x81, 0x82, 0x83, 0, 0x40, 0xff] {
            let changed = continuation::resign_observed_peer(&claim, capsule.unsigned_lock(), 2, flag);
            let verified = capsule.claim(&changed).expect("valid peer witness must not obstruct adaptor extraction");
            assert_eq!(verified.claim_txid, original_share.claim_txid);
            assert_eq!(verified.peer_spend.as_slice(), original_share.peer_spend.as_slice());
            changed_claims.push(changed);
        }
        // A valid replacement ECDSA signature on the adaptor side is NOT a
        // valid extraction witness: it must retain the committed nonce/share.
        let mut replaced: bitcoin::Transaction = bitcoin::consensus::deserialize(&claim).unwrap();
        let lock: bitcoin::Transaction = bitcoin::consensus::deserialize(capsule.unsigned_lock()).unwrap();
        let mut witness = replaced.input[0].witness.to_vec();
        let script = bitcoin::ScriptBuf::from_bytes(witness[3].clone());
        {
            let engine = actor.0.engine.borrow();
            let StateEngine::LeaderLockSpendV6(v) = &engine.as_ref().unwrap().flavor else { panic!("V6") };
            witness[1] = v.state.previous.own.test_observed_signature(&replaced, &script,
                &lock.output[replaced.input[0].previous_output.vout as usize], 1);
        }
        replaced.input[0].witness = bitcoin::Witness::from_slice(&witness);
        assert!(capsule.claim(&bitcoin::consensus::serialize(&replaced)).is_err(),
            "unrelated valid ALL signature must not substitute for the adaptor witness");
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
        reopened.capsule.check_funding_window(100).expect("fresh initial funding window with watch and viable lock");
        assert!(matches!(reopened.capsule.check_funding_window(1500), Err(Failure::Clock)));
        let retained_frames = [
            hash(reopened.capsule.frame(false, 100).unwrap()),
            hash(reopened.capsule.frame(true, 100).unwrap()),
        ];
        let retained_ciphertext = store.bytes.borrow().clone();
        let retained_revision = store.revision.get();
        let retained_request = reopened.ltc_request().unwrap();
        // A separate durable submitted-MSG5 checkpoint models the cold continuation boundary.
        // Reading the retained request cannot emit or retry its already-cached message.
        let submitted_store = Store::new();
        submitted_store.revision.set(store.revision.get());
        submitted_store.bytes.replace(store.bytes.borrow().clone());
        let (mut submitted, submitted_before) = run(&backend, sealed::open_ready(&submitted_store,&key,&association)).unwrap();
        submitted.begin_exact(sealed::EffectKind::Msg5).unwrap();
        submitted.mark_submitted(sealed::EffectKind::Msg5).unwrap();
        let prior_revision=submitted.revision;submitted.next_revision().unwrap();
        run(&backend,sealed::persist(&submitted_store,&submitted,&key,prior_revision,Some(submitted_before),&mut Rng::new(Rc::new(Cell::new(0))))).unwrap();
        let submitted_bytes=submitted_store.bytes.borrow().clone();
        let submitted_revision=submitted_store.revision.get();
        let (cold_submitted,cold_checkpoint)=run(&backend,sealed::open_ready(&submitted_store,&key,&association)).unwrap();
        let before_read=cold_submitted.metadata(cold_checkpoint).unwrap();
        let public:serde_json::Value=serde_json::from_str(&before_read).unwrap();
        assert!(public["effects"].as_array().unwrap().iter().any(|e|e["kind"]=="msg5"&&e["state"]=="submitted"&&e["attempts"]==1));
        assert_eq!(cold_submitted.ltc_request().unwrap(),retained_request);
        assert_eq!(cold_submitted.metadata(cold_checkpoint).unwrap(),before_read);
        assert_eq!(*submitted_store.bytes.borrow(),submitted_bytes);
        assert_eq!(submitted_store.revision.get(),submitted_revision);
        let retained_metadata = reopened.metadata(next).unwrap();
        let request: serde_json::Value = serde_json::from_str(&retained_request).unwrap();
        let claim_tx: bitcoin::Transaction = bitcoin::consensus::deserialize(&claim).unwrap();
        assert_eq!(request["claim_txid"],claim_tx.compute_txid().to_string());
        assert_eq!(reopened.metadata(next).unwrap(),retained_metadata);
        // Synthetic elapsed clocks exercise fixed cached reads, not a proof-of-work forecast.
        // Each read uses a fresh historical record after the original authoring owner was drained.
        for elapsed_minutes in [65, 95, 111] {
            let current = 100 + elapsed_minutes * 60;
            let (fresh_context, _) = run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
            assert_eq!(fresh_context.ltc_request().unwrap(),retained_request);
            for (index, msg5) in [false, true].into_iter().enumerate() {
                assert_eq!(hash(fresh_context.capsule.frame(msg5, current).unwrap()), retained_frames[index]);
            }
            assert!(fresh_context.capsule.check_funding_window(current).is_err());
            assert!(store.bytes.borrow().as_ref() == retained_ciphertext.as_ref(), "retained encrypted checkpoint changed");
            assert_eq!(store.revision.get(), retained_revision);
            assert!(backend.borrow().record == protocol_before, "historical read changed protocol checkpoint");
        }
        let pending_store = Store::new();
        assert!(run(
            &backend,
            sealed::open_ready(&pending_store, &key, &association)
        )
        .is_err());
        let (mut source_case, _) =
            run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();

        assert!(source_case.funding_acknowledgement(next,100,1000).is_err());
        let mut unknown:serde_json::Value=serde_json::from_slice(&source_case.fixture_ltc_source(105,false,None).unwrap()).unwrap();
        unknown["lock"]=serde_json::Value::Null;unknown["unspent"]["lock"]["rows"]=serde_json::json!([]);
        source_case.preflight_funding_source(&serde_json::to_vec(&unknown).unwrap(),100,1000).expect("positive source/tip with unknown unpublished lock");
        let info:serde_json::Value=serde_json::from_str(&source_case.metadata(next).unwrap()).unwrap();assert_eq!(info["fundingObserved"],false);
        source_case.funding_acknowledgement(next,101,1001).unwrap();
        assert!(source_case.funding_acknowledgement(next,130,1001).is_err());assert!(source_case.funding_acknowledgement(next,101,31000).is_err());
        // The same acknowledgement gate protects initial funding and exact saved-intent retry.
        // General watch/source refresh remains available after the initial funding deadline.
        for (height, admitted) in [(1152, true), (1153, false)] {
            let (mut retry_context, checkpoint) = run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
            let raw = retry_context.fixture_ltc_source(height, false, None).unwrap();
            retry_context.preflight_funding_source(&raw, 100, 1000).expect("fresh verified source observation");
            assert_eq!(retry_context.funding_acknowledgement(checkpoint, 100, 1000).is_ok(), admitted);
        }
        let (mut expired_context, checkpoint) = run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        let raw = expired_context.fixture_ltc_source(105, false, None).unwrap();
        expired_context.preflight_funding_source(&raw, 1500, 1000).expect("historical watch refresh after original funding cutoff");
        assert!(matches!(expired_context.funding_acknowledgement(checkpoint, 1500, 1000), Err(Failure::Clock)));
        assert!(store.bytes.borrow().as_ref() == retained_ciphertext.as_ref(), "retained encrypted checkpoint changed");
        assert_eq!(store.revision.get(), retained_revision);
        let positive = source_case.fixture_ltc_source(105, false, None).unwrap();
        source_case
            .authorize_frame(false, &positive, None, 1500)
            .expect("raw exact lock publication");
        let mut corrupted: serde_json::Value =
            serde_json::from_slice(&source_case.fixture_ltc_source(105, false, None).unwrap()).unwrap();
        corrupted["lock"]["inclusion"]["position"] = "1".into();
        assert!(source_case
            .authorize_frame(false, &serde_json::to_vec(&corrupted).unwrap(), None, 1500)
            .is_err());
        let near = source_case.fixture_ltc_source(1230, false, None).unwrap();
        assert!(matches!(
            source_case.authorize_frame(true, &near, None, 1500),
            Err(Failure::Clock)
        ));
        let (mut claim_case, _) = run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        let first_claim = claim_case.fixture_ltc_source(155, false, Some(&claim)).unwrap();
        claim_case.retain_claim(&first_claim).unwrap();
        let retained_claim = serde_json::to_value(&claim_case).unwrap()["observed_claim"].clone();
        for changed in &changed_claims {
            let fresh = claim_case.fixture_ltc_source(155, false, Some(changed)).unwrap();
            claim_case.retain_claim(&fresh).unwrap();
            assert_eq!(serde_json::to_value(&claim_case).unwrap()["observed_claim"], retained_claim,
                "semantic re-observation must preserve original checkpoint bytes");
        }
        let (mut refund_case, _) =
            run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        let early = refund_case.fixture_ltc_source(1252, false, None).unwrap();
        assert!(matches!(
            refund_case.authorize_refund(false, &early),
            Err(Failure::Clock)
        ));
        let mature = refund_case.fixture_ltc_source(1253, false, None).unwrap();
        refund_case
            .authorize_refund(false, &mature)
            .expect("actual lock CSV MTP maturity");
        {
            // Keep this refund history separate from the claim branch below.
            let history_store = Store::new();
            history_store.revision.set(store.revision.get());
            history_store.bytes.replace(store.bytes.borrow().clone());
            let original = run(&backend, history_store.readback()).unwrap();
            refund_case.next_revision().unwrap();
            let checkpoint = run(&backend, sealed::persist(
                &history_store, &refund_case, &key, original.revision, original.digest,
                &mut Rng::new(Rc::new(Cell::new(0))),
            )).unwrap();
            let (history, readback) = run(&backend, sealed::open_ready(&history_store, &key, &association)).unwrap();
            assert_eq!(readback, checkpoint);
            let bytes = history_store.bytes.borrow().clone();
            let source = history.fixture_ltc_outcome(1260, true, None, true).unwrap();
            let proof = history.observe_confirmed_refund_spend(checkpoint, &source).unwrap();
            let facts: serde_json::Value = serde_json::from_str(&proof.inspect(&history, checkpoint).unwrap()).unwrap();
            let frame: serde_json::Value = serde_json::from_slice(&source).unwrap();
            let mut request: serde_json::Value = serde_json::from_str(&history.refund_history_request().unwrap()).unwrap();
            let original_request: serde_json::Value = serde_json::from_str(&history.ltc_request().unwrap()).unwrap();
            let roles = request.as_object_mut().unwrap();
            let spend = roles.remove("refund_spend_txid").unwrap();
            let swipe = roles.remove("swipe_txid").unwrap();
            assert_eq!(spend, frame["refund_spend"]["transaction"]);
            assert_ne!(spend, swipe);
            assert_eq!(request, original_request);
            assert_eq!(facts["kind"], "native-confirmed-ltc-refund-spend");
            assert_eq!(facts["financialAuthority"], false);
            assert_eq!(facts["fundingTxid32"], frame["lock"]["transaction"]);
            assert_eq!(facts["refundTxid32"], frame["refund"]["transaction"]);
            assert_eq!(facts["refundSpendTxid32"], frame["refund_spend"]["transaction"]);
            assert!(proof.inspect(&history, [0; 32]).is_err());
            let old_tip = history.fixture_ltc_outcome(1259, true, None, true).unwrap();
            assert!(matches!(history.observe_confirmed_refund_spend(checkpoint, &old_tip), Err(Failure::Clock)));
            let parent_only = history.fixture_ltc_source(1260, true, None).unwrap();
            assert!(history.observe_confirmed_refund_spend(checkpoint, &parent_only).is_err());
            let mut conflicting = frame.clone();
            conflicting["swipe"] = frame["refund_spend"].clone();
            assert!(history.observe_confirmed_refund_spend(checkpoint, &serde_json::to_vec(&conflicting).unwrap()).is_err());
            let mut tampered = frame;
            let mut wire = hex::decode(tampered["refund_spend"]["raw"].as_str().unwrap()).unwrap();
            let mut exit: bitcoin::Transaction = bitcoin::consensus::deserialize(&wire).unwrap();
            let mut witness = exit.input[0].witness.to_vec();
            witness[1][5] ^= 1;
            exit.input[0].witness = bitcoin::Witness::from_slice(&witness);
            wire = bitcoin::consensus::serialize(&exit);
            tampered["refund_spend"]["raw"] = hex::encode(wire).into();
            assert!(history.observe_confirmed_refund_spend(checkpoint, &serde_json::to_vec(&tampered).unwrap()).is_err());
            assert_eq!(history_store.bytes.borrow().as_ref(), bytes.as_ref());
        }
        let (mut spend_case, _) =
            run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        assert_eq!(spend_case.fixture_refund_inclusion_height().unwrap(), 1254);
        assert!(spend_case.fixture_ltc_source(1253, true, None).is_err(), "refund cannot appear before its candidate predecessor MTP matures");
        assert!(spend_case.fixture_ltc_source(2001, false, None).is_err(), "fixture height remains bounded");
        let inclusion: serde_json::Value = serde_json::from_slice(
            &refund_case.fixture_ltc_source(1254, true, None).unwrap()
        ).unwrap();
        assert_eq!(inclusion["refund"]["inclusion"]["height"], "1254");
        let eligible: serde_json::Value = serde_json::from_slice(&mature).unwrap();
        assert_eq!(inclusion["prior_anchor"]["hash"], eligible["tip"]["hash"]);
        assert_eq!(inclusion["prior_anchor"]["height"], "1253");
        // Independently evaluate BIP68 against actual generated predecessor headers.
        let median = |rows: &serde_json::Value| {
            let mut times = rows.as_array().unwrap().iter().map(|row| {
                let raw = hex::decode(row["hex"].as_str().unwrap()).unwrap();
                bitcoin::consensus::deserialize::<bitcoin::block::Header>(&raw).unwrap().time
            }).collect::<Vec<_>>();
            assert_eq!(times.len(), 11);
            times.sort_unstable();
            u64::from(times[times.len() / 2])
        };
        let parent_mtp = median(&inclusion["lock"]["birth_previous_headers"]);
        let refund_tx: bitcoin::Transaction = bitcoin::consensus::deserialize(spend_case.capsule.refund(false)).unwrap();
        let required_mtp = parent_mtp + u64::from(refund_tx.input[0].sequence.to_consensus_u32() & 0xffff) * 512;
        for (candidate, valid) in [(1253, false), (1254, true)] {
            let source: serde_json::Value = serde_json::from_slice(
                &spend_case.fixture_ltc_source(candidate - 1, false, None).unwrap()
            ).unwrap();
            assert_eq!(median(&source["tip"]["headers"]) >= required_mtp, valid);
        }
        let retained: serde_json::Value = serde_json::from_slice(
            &spend_case.fixture_ltc_source(1253, false, None).unwrap()
        ).unwrap();
        assert_eq!(retained["tip"]["headers"].as_array().unwrap().last().unwrap(),
            inclusion["refund"]["birth_previous_headers"].as_array().unwrap().last().unwrap());
        let early = spend_case.fixture_ltc_source(1258, true, None).unwrap();
        assert!(matches!(
            spend_case.authorize_refund(true, &early),
            Err(Failure::Clock)
        ));
        let mature = spend_case.fixture_ltc_source(1259, true, None).unwrap();
        spend_case
            .authorize_refund(true, &mature)
            .expect("confirmed refund plus one-block CSV");
        let sealed_before = store.bytes.borrow().clone();
        let checkpoint_before = serde_json::to_value(&spend_case).unwrap();
        let fresh_refund = spend_case.fixture_ltc_source(1260, true, None).unwrap();
        assert!(matches!(
            spend_case.observe_settled_sources(next, &fresh_refund, &[]),
            Err(Failure::Reserved)
        ), "a mature refund cannot stand in for positive settlement sources");
        assert_eq!(serde_json::to_value(&spend_case).unwrap(), checkpoint_before);
        assert_eq!(store.bytes.borrow().as_ref(), sealed_before.as_ref());

        for flag in [1, 2, 3, 0x81, 0x82, 0x83, 0, 0x40, 0xff] {
            let (mut observed, _) = run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
            let original = observed.capsule.refund(false).to_vec();
            let changed = continuation::resign_observed_peer(&original, observed.capsule.unsigned_lock(), 2, flag);
            let mut evidence: serde_json::Value = serde_json::from_slice(&observed.fixture_ltc_source(1259, true, None).unwrap()).unwrap();
            evidence["refund"]["raw"] = hex::encode(&changed).into();
            observed.authorize_refund(true, &serde_json::to_vec(&evidence).unwrap())
                .expect("valid same-txid refund re-sign must preserve the leader exit");
            assert_eq!(observed.capsule.refund(false), original);
            let mut invalid: bitcoin::Transaction = bitcoin::consensus::deserialize(&changed).unwrap();
            let mut witness = invalid.input[0].witness.to_vec(); witness[2][5] ^= 1;
            invalid.input[0].witness = bitcoin::Witness::from_slice(&witness);
            assert!(observed.capsule.verify_observed_refund(&invalid).is_err());
        }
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

        let first=fresh.capsule.synthetic_evidence(false);
        let first_source: serde_json::Value = serde_json::from_slice(&first).unwrap();
        let public_transaction = hex::decode(first_source["transaction_blob"].as_str().unwrap()).unwrap();
        let exact = fresh.capsule.synthetic_public_transaction_evidence(&public_transaction, false).unwrap();
        assert_eq!(exact, first, "exact public deposit retains its wire and chain association");
        let ring = fresh.capsule.synthetic_public_transaction_evidence(&public_transaction, true).unwrap();
        let ring_source: serde_json::Value = serde_json::from_slice(&ring).unwrap();
        assert_eq!(ring_source["transaction"], first_source["transaction"]);
        assert_eq!(ring_source["transaction_blob"], first_source["transaction_blob"]);
        assert!(ring_source["ring"].as_array().unwrap().iter().any(|row| row["transaction"] == first_source["transaction"]));
        let mut foreign = monero_wallet::transaction::Transaction::<monero_wallet::transaction::NotPruned>::read(&mut public_transaction.as_slice()).unwrap();
        if let monero_wallet::transaction::Transaction::V2 { prefix, .. } = &mut foreign {
            for output in &mut prefix.outputs {
                output.key = monero_wallet::ed25519::Point::from(curve25519_dalek::constants::ED25519_BASEPOINT_POINT).compress();
                output.view_tag = None;
            }
        }
        assert!(fresh.capsule.synthetic_public_transaction_evidence(&foreign.serialize(), false).is_err(), "foreign output keys cannot become a deposit source");
        let mut wrong_amount = monero_wallet::transaction::Transaction::<monero_wallet::transaction::NotPruned>::read(&mut public_transaction.as_slice()).unwrap();
        if let monero_wallet::transaction::Transaction::V2 { proofs: Some(proofs), .. } = &mut wrong_amount {
            for encrypted in &mut proofs.base.encrypted_amounts {
                if let monero_wallet::ringct::EncryptedAmount::Compact { amount } = encrypted { amount[0] ^= 1; }
            }
        }
        assert!(fresh.capsule.synthetic_public_transaction_evidence(&wrong_amount.serialize(), false).is_err(), "changed compact amounts cannot become a deposit source");
        assert!(fresh.capsule.synthetic_public_transaction_evidence(&[], false).is_err());
        assert!(fresh.capsule.synthetic_public_transaction_evidence(&public_transaction[..public_transaction.len()-1], false).is_err());
        fresh.retain_deposit(&first).unwrap();
        let old_anchor=fresh.wow_prior_height().unwrap();
        let changed=fresh.capsule.changed_prior_evidence();assert!(fresh.retain_deposit(&changed).is_err());
        let advanced=fresh.capsule.synthetic_evidence(false);fresh.retain_deposit(&advanced).expect("actual advancing WOW tip retains prior anchor");
        assert!(fresh.wow_prior_height().unwrap()>old_anchor);
        let confirmed_claim = fresh.fixture_ltc_source(155, false, Some(&claim)).unwrap();
        fresh.retain_claim(&confirmed_claim).expect("positive LTC claim and source anchor");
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
        assert!(cached.retained_sweep_identity(cached_digest).is_err());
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
        assert!(cached.retained_sweep_identity(intent).is_err());
        assert!(cached.fixture_sweep_inclusion(intent).is_err());
        let retained = hash(
            cached
                .exact_wire(sealed::EffectKind::WowSweep, wire)
                .unwrap(),
        );
        assert_eq!(wire, retained);
        let child_identity: serde_json::Value = serde_json::from_str(&cached.original_child_identity(intent).unwrap()).unwrap();
        assert_eq!(child_identity["originalChildDigest32"], hex::encode(cached.capsule.original_child_digest()));
        assert_eq!(child_identity["checkpointDigest32"], hex::encode(intent));
        assert_eq!(child_identity["financialAuthority"], false);
        assert!(cached.original_child_identity([0; 32]).is_err());
        let view = super::super::wow_settlement::Capsule::LeaderClaim(&cached.capsule).view();
        let source = super::super::wow_settlement::wow_deposit_evidence::synthetic_sweep_inclusion(
            &view, cached.exact_wire(sealed::EffectKind::WowSweep, wire).unwrap());
        let request = cached.sweep_inclusion_request().unwrap();
        let supplied: serde_json::Value = serde_json::from_slice(&source).unwrap();
        assert_eq!(request["transaction"], supplied["transaction"]);
        assert!(request["prior_tip_height"].as_u64().unwrap() > 0);
        assert!(cached.observe_sweep_inclusion(&source).is_ok());
        let mut altered: serde_json::Value = serde_json::from_slice(&source).unwrap();
        altered["transaction_blob"] = serde_json::json!("00");
        assert!(cached.observe_sweep_inclusion(altered.to_string().as_bytes()).is_err());
        let ltc = cached.fixture_ltc_source(155, false, Some(&claim)).unwrap();
        let settled = cached.observe_settled_sources(intent, &ltc, &source)
            .unwrap_or_else(|failure| panic!("synthetic join refused: {failure:?}"));
        let facts: serde_json::Value = serde_json::from_str(&settled.inspect(&cached, intent).unwrap()).unwrap();
        assert_eq!(facts["fundingTxid32"], serde_json::from_slice::<serde_json::Value>(&ltc).unwrap()["lock"]["transaction"]);
        assert!(settled.inspect(&cached, [9; 32]).is_err());
        assert!(cached.observe_settled_sources(intent, &[], &source).is_err());
        assert!(cached.observe_settled_sources(intent, &ltc, altered.to_string().as_bytes()).is_err());
        let mut wrong_ltc: serde_json::Value = serde_json::from_slice(&ltc).unwrap();
        wrong_ltc["claim"] = serde_json::Value::Null;
        assert!(cached.observe_settled_sources(intent, wrong_ltc.to_string().as_bytes(), &source).is_err());
        // Scan the actual signed native writer output, not a synthetic commitment vector.
        {
            use monero_wallet::{block::{Block, BlockHeader}, ed25519::{CompressedPoint, Scalar},
                interface::ScannableBlock, transaction::{Input, Timelock, Transaction, TransactionPrefix}, Scanner, ViewPair};
            let signed = Transaction::read(&mut cached.exact_wire(sealed::EffectKind::WowSweep, wire).unwrap()).unwrap();
            assert_eq!(signed.hash(), local);
            let fee = match &signed { Transaction::V2 {proofs:Some(p),..} => p.base.fee, _ => panic!("signed RingCT") };
            let policy_value:serde_json::Value = serde_json::from_str(&policy).unwrap();
            let destination = monero_base58::decode_check(policy_value["wowDestination"].as_str().unwrap()).unwrap();
            let spend = CompressedPoint::from(<[u8;32]>::try_from(&destination[2..34]).unwrap()).decompress().unwrap();
            let view = Scalar::read(&mut recipient_view.as_slice()).unwrap();
            let pair = ViewPair::new(spend, Zeroizing::new(view)).unwrap();
            let miner = Transaction::V1 {prefix:TransactionPrefix {additional_timelock:Timelock::None,
                inputs:vec![Input::Gen(10)],outputs:vec![],extra:vec![]},signatures:vec![]};
            let block = Block::new(BlockHeader {hardfork_version:16,hardfork_signal:16,timestamp:1,previous:[0u8;32],nonce:0},miner,vec![local]).unwrap();
            let (pruned, _) = signed.pruned_with_prunable();
            let outputs = Scanner::new(pair).scan(ScannableBlock {block,transactions:vec![pruned],
                output_index_for_first_ringct_output:Some(0)}).unwrap().not_additionally_locked();
            assert!(!outputs.is_empty(), "native writer output must be owned by the recipient");
            assert_eq!(outputs.iter().map(|o|o.commitment().amount).sum::<u64>() + fee, cached.capsule.wow_amount);
        }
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
        let (mut retry, unknown_digest) = run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        assert!(retry.retained_sweep_identity(unknown_digest).is_err());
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
        assert!(retry.retained_sweep_identity(unknown_digest).is_err());
        retry.mark_submitted(sealed::EffectKind::WowSweep).unwrap();
        retry.next_revision().unwrap();
        let submitted_digest = run(&backend, sealed::persist(&store, &retry, &key, 8,
            Some(unknown_digest), &mut Rng::new(Rc::new(Cell::new(0))))).unwrap();
        let (cold, cold_digest) = run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        assert_eq!(cold_digest, submitted_digest);
        let before = cold.metadata(cold_digest).unwrap();
        let fixture_source = cold.fixture_sweep_inclusion(cold_digest).unwrap();
        assert!(cold.observe_sweep_inclusion(&fixture_source).is_ok());
        assert!(cold.fixture_sweep_inclusion([0; 32]).is_err());
        let public = cold.retained_sweep_identity(cold_digest).unwrap();
        let parsed:serde_json::Value = serde_json::from_str(&public).unwrap();
        assert_eq!(parsed["transaction32"], hex::encode(local));
        assert_eq!(parsed["wireDigest32"], hex::encode(wire));
        assert_eq!(parsed["checkpointDigest32"], hex::encode(cold_digest));
        assert_eq!(parsed["state"], "submitted");
        assert_eq!(parsed["attempts"], 2);
        assert!(parsed.get("bytes").is_none());
        assert_eq!(cold.retained_sweep_identity(cold_digest).unwrap(), public);
        assert_eq!(cold.metadata(cold_digest).unwrap(), before);
        let (again, again_digest) = run(&backend, sealed::open_ready(&store, &key, &association)).unwrap();
        assert_eq!(again_digest, cold_digest);
        assert_eq!(again.retained_sweep_identity(again_digest).unwrap(), public);
        let ltc = cold.fixture_ltc_source(155, false, Some(&claim)).unwrap();
        let wow = cold.fixture_sweep_inclusion(cold_digest).unwrap();
        CompletedNativeOwner { store, record: cold, checkpoint: cold_digest, ltc, wow }
    }
    #[test]
    fn funded_original_owner_caches_capsule_before_funding_and_reopens_without_authoring() {
        let _owner = completed_native_owner(0);
    }
    #[test]
    fn authenticated_pair_owners_admit_matching_privacy_sources() {
        use crate::basicswap::chain_pair::{ChainPair, PrivacyAsset, UtxoAsset};
        for pair in [
            ChainPair::new(UtxoAsset::Bitcoin, PrivacyAsset::Monero),
            ChainPair::new(UtxoAsset::Litecoin, PrivacyAsset::Monero),
            ChainPair::new(UtxoAsset::Bitcoin, PrivacyAsset::Wownero),
            ChainPair::new(UtxoAsset::Litecoin, PrivacyAsset::Wownero),
        ] {
            let ((actor, life, backend, outbox), association, _key, policy) =
                flow_lock_recipient_variant_pair("172800", None, 0, Some(pair));
            let store = Store::new();
            let pending = run(&backend, sealed::acknowledge_pending(&store, association.copy().unwrap(), hash(b"pair-fixture-pending"))).unwrap();
            run(&backend, actor.begin(Request::AdmitLockSpend).unwrap()).unwrap();
            run(&backend, actor.begin(Request::MaterializeLockSpend).unwrap()).unwrap();
            run(&backend, actor.begin(Request::PrepareSettlementMessages { pending: Box::new(pending) }).unwrap()).unwrap();
            let capsule = {
                let engine = actor.0.engine.borrow(); let e = engine.as_ref().unwrap();
                let StateEngine::LeaderLockSpendV6(v) = &e.flavor else { panic!("V6") };
                settlement::SettlementCapsule::from_retained(v, association.copy().unwrap(), e.revision.unwrap(),
                    settlement::FundingPolicy::parse(&policy).unwrap(), settlement::cached_release(v).unwrap(), 100).unwrap()
            };
            assert_eq!(capsule.chain_pair(), pair);
            // Restore the actual authenticated descriptor and capsule, then test
            // pair substitutions without emitting any retained custody bytes.
            let descriptor_text = &association.recovery_descriptor;
            let descriptor = owned_leader_recovery::Descriptor::parse(descriptor_text, association.wallet).unwrap();
            let (session, _) = descriptor.settlement_public(association.wallet).unwrap();
            assert_eq!(session.direction.pair(), pair);
            assert_eq!(descriptor.json().unwrap(), *descriptor_text);
            let mut descriptor_json: serde_json::Value = serde_json::from_str(descriptor_text).unwrap();
            let original_direction = descriptor_json["session"]["direction"].clone();
            if pair.is_legacy() {
                assert!(original_direction.is_null());
            } else {
                assert!(!original_direction.is_null());
                descriptor_json["session"].as_object_mut().unwrap().remove("direction");
                assert!(owned_leader_recovery::Descriptor::parse(&descriptor_json.to_string(), association.wallet).is_err());
            }
            for bad in [serde_json::json!(0), serde_json::json!(255), serde_json::json!(1)] {
                descriptor_json["session"]["direction"] = bad;
                assert!(owned_leader_recovery::Descriptor::parse(&descriptor_json.to_string(), association.wallet).is_err());
            }
            let capsule_bytes = serde_json::to_vec(&capsule).unwrap();
            let restored: settlement::SettlementCapsule = serde_json::from_slice(&capsule_bytes).unwrap();
            restored.validate().unwrap();
            assert_eq!(restored.chain_pair(), pair);
            assert_eq!(serde_json::to_vec(&restored).unwrap(), capsule_bytes);
            let mut capsule_json: serde_json::Value = serde_json::from_slice(&capsule_bytes).unwrap();
            if pair.is_legacy() {
                assert!(capsule_json.get("pair").is_none());
            } else {
                capsule_json.as_object_mut().unwrap().remove("pair");
                let missing: settlement::SettlementCapsule = serde_json::from_value(capsule_json.clone()).unwrap();
                assert!(missing.validate().is_err());
            }
            capsule_json["pair"] = serde_json::json!({"utxo":"litecoin","privacy":"wownero"});
            let explicit_legacy: settlement::SettlementCapsule = serde_json::from_value(capsule_json.clone()).unwrap();
            assert!(explicit_legacy.validate().is_err());
            capsule_json["pair"] = serde_json::json!({"utxo":"bitcoin","privacy":"wownero"});
            if pair != ChainPair::new(UtxoAsset::Bitcoin, PrivacyAsset::Wownero) {
                let changed: settlement::SettlementCapsule = serde_json::from_value(capsule_json).unwrap();
                assert!(changed.validate().is_err());
            }
            let raw = capsule.synthetic_evidence(true);
            let view = super::super::wow_settlement::Capsule::LeaderClaim(&capsule).view();
            let deposit = super::super::wow_settlement::wow_deposit_evidence::admit(&view, &raw).unwrap();
            assert_eq!(super::super::wow_settlement::wow_deposit_evidence::ring_for_sweep(&deposit, &raw).unwrap().len(), pair.privacy.ring_len());
            life.revoke(); run(&backend, actor.quiesce_and_release()).unwrap(); run(&outbox, life.store.close()).unwrap();
        }
    }
    #[test]
    fn pair_fixture_uses_actual_maker_offer_admission() {
        use crate::basicswap::chain_pair::{ChainPair, PrivacyAsset, UtxoAsset};
        for pair in [ChainPair::new(UtxoAsset::Bitcoin, PrivacyAsset::Monero),
            ChainPair::new(UtxoAsset::Litecoin, PrivacyAsset::Monero),
            ChainPair::new(UtxoAsset::Bitcoin, PrivacyAsset::Wownero),
            ChainPair::new(UtxoAsset::Litecoin, PrivacyAsset::Wownero)] {
            let ((bridge, life, outbox, _), _) = setup_counted_lock_variant_pair(true, Some("172800"), 0, Some(pair));
            let offer = run(&outbox, bridge.prepare(discovery().public_key())).unwrap();
            let received = b::receive(&offer.wire, &discovery(), 100).unwrap();
            let checked = CheckedOffer::from_received(&received, 100).unwrap();
            assert_eq!((checked.advertisement.terms.coin_from, checked.advertisement.terms.coin_to), pair.offer_ids(true));
            life.revoke(); run(&outbox, life.store.close()).unwrap();
        }
    }
    #[test]
    fn two_completed_native_records_keep_proofs_and_store_guards_distinct() {
        let first = completed_native_owner(0);
        let second = completed_native_owner(1);
        first.store.check_live().unwrap(); second.store.check_live().unwrap();
        let first_proof = first.record.observe_settled_sources(first.checkpoint, &first.ltc, &first.wow).unwrap();
        let second_proof = second.record.observe_settled_sources(second.checkpoint, &second.ltc, &second.wow).unwrap();
        let first_facts:serde_json::Value=serde_json::from_str(&first_proof.inspect(&first.record,first.checkpoint).unwrap()).unwrap();
        let second_facts:serde_json::Value=serde_json::from_str(&second_proof.inspect(&second.record,second.checkpoint).unwrap()).unwrap();
        assert_eq!(first_facts["wallet32"],second_facts["wallet32"]);
        assert_eq!(first_facts["ltcSource32"],second_facts["ltcSource32"]);
        for field in ["session32","protocolNamespace32","graphDigest32","fundingTxid32","fundingWireDigest32"] {
            assert_ne!(first_facts[field],second_facts[field],"synthetic owners must differ in {field}");
        }
        let first_funding:bitcoin::Transaction=bitcoin::consensus::deserialize(first.record.capsule.unsigned_lock()).unwrap();
        let second_funding:bitcoin::Transaction=bitcoin::consensus::deserialize(second.record.capsule.unsigned_lock()).unwrap();
        assert_ne!(first_funding.input[0].previous_output,second_funding.input[0].previous_output);
        let original_first=first.record.capsule.unsigned_lock().to_vec();let original_second=second.record.capsule.unsigned_lock().to_vec();
        let first_ciphertext=first.store.bytes.borrow().clone();let second_ciphertext=second.store.bytes.borrow().clone();
        let first_sweep=first.record.retained_sweep_identity(first.checkpoint).unwrap();
        let second_sweep=second.record.retained_sweep_identity(second.checkpoint).unwrap();
        assert!(first_proof.inspect(&second.record,second.checkpoint).is_err());
        assert!(second_proof.inspect(&first.record,first.checkpoint).is_err());
        assert!(first_proof.inspect(&first.record,second.checkpoint).is_err());
        assert!(first.record.observe_settled_sources(first.checkpoint,&second.ltc,&first.wow).is_err());
        assert!(first.record.observe_settled_sources(first.checkpoint,&first.ltc,&second.wow).is_err());
        let guarded=|owner:&CompletedNativeOwner,proof:&sealed::SettledSources| {
            owner.store.check_live()?;let result=proof.inspect(&owner.record,owner.checkpoint)?;owner.store.check_live()?;Ok::<_,Failure>(result)
        };
        first.store.revoke();assert!(guarded(&first,&first_proof).is_err());assert!(guarded(&second,&second_proof).is_ok());
        assert_eq!(first.record.capsule.unsigned_lock(),original_first);assert_eq!(second.record.capsule.unsigned_lock(),original_second);
        assert_eq!(*first.store.bytes.borrow(),first_ciphertext);assert_eq!(*second.store.bytes.borrow(),second_ciphertext);
        assert_eq!(first.record.retained_sweep_identity(first.checkpoint).unwrap(),first_sweep);
        assert_eq!(second.record.retained_sweep_identity(second.checkpoint).unwrap(),second_sweep);
    }
}

// Synthetic MSG5 source uses the actual retained original V6 adaptor and messaging owner.
#[cfg(all(test,feature="basicswap-funded-leader"))]
pub(in crate::basicswap) struct ReleaseFixture {pub(in crate::basicswap) other_recipient:bool,session:[u8;32],sent:u64,deadline:u64,message:b::release_messages::LockReleaseMessage}
#[cfg(all(test,feature="basicswap-funded-leader"))]
impl ReleaseFixture {
    pub(super) fn original(binding:&super::super::leader_lock_spend::Binding,prepared:&super::super::leader_lock_spend::Prepared,variant:u8)->Self{
        let mut message=b::release_messages::LockReleaseMessage{bid:binding.bid,adaptor:Zeroizing::new(prepared.adaptor.to_vec())};
        if variant==1{message.bid[0]^=1;}if variant==2{message.adaptor[0]^=1;}
        Self{other_recipient:variant==3,session:binding.session,sent:binding.sent,deadline:binding.deadline,message}
    }
    pub(in crate::basicswap) fn session(&self)->[u8;32]{self.session}
    pub(in crate::basicswap) fn sent(&self)->u64{self.sent}
    pub(in crate::basicswap) fn deadline(&self)->u64{self.deadline}
    pub(in crate::basicswap) fn encode(&self)->b::Result<Zeroizing<Vec<u8>>>{self.message.encode()}
}
