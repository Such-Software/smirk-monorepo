//! Fixed publicly named peers; no platform store, network or production credentials.
use super::*;
use crate::basicswap::{
    self as b,
    negotiation::Direction,
    protocol_vault::SignerRole,
    protocol_vault_async::own_offer_admission::{FrozenResponderRoute, MakerApproval},
};
use rand_core::{CryptoRng, Error as RngError, RngCore};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    task::Waker,
};
struct Rng {
    counter: u64,
    draws: Rc<Cell<usize>>,
}
impl CryptoRng for Rng {}
impl RngCore for Rng {
    fn next_u32(&mut self) -> u32 {
        let mut b = [0; 4];
        self.fill_bytes(&mut b);
        u32::from_le_bytes(b)
    }
    fn next_u64(&mut self) -> u64 {
        let mut b = [0; 8];
        self.fill_bytes(&mut b);
        u64::from_le_bytes(b)
    }
    fn fill_bytes(&mut self, b: &mut [u8]) {
        self.try_fill_bytes(b).unwrap()
    }
    fn try_fill_bytes(&mut self, b: &mut [u8]) -> std::result::Result<(), RngError> {
        self.draws.set(self.draws.get() + 1);
        for chunk in b.chunks_mut(32) {
            let mut h = Sha256::new();
            h.update(b"public own offer fixed fixture");
            h.update(self.counter.to_be_bytes());
            self.counter += 1;
            chunk.copy_from_slice(&h.finalize()[..chunk.len()]);
        }
        Ok(())
    }
}
fn rng() -> Rng {
    Rng {
        counter: 1,
        draws: Rc::new(Cell::new(0)),
    }
}
fn poll<F: Future + ?Sized>(f: Pin<&mut F>) -> Poll<F::Output> {
    f.poll(&mut Context::from_waker(Waker::noop()))
}
fn run<F: Future>(f: F) -> F::Output {
    let mut f = Box::pin(f);
    for _ in 0..4096 {
        if let Poll::Ready(v) = poll(f.as_mut()) {
            return v;
        }
    }
    panic!("bounded fixture schedule")
}
#[derive(Clone)]
pub(in crate::basicswap) struct Store(Rc<RefCell<Memory>>);
struct Memory {
    bytes: Option<Vec<u8>>,
    loads: usize,
    writes: usize,
    stage: Option<(bool, usize, u8)>,
    fault: Option<(bool, usize, u8)>,
    revoke: Option<(bool, usize, u8)>,
    advance: Option<((bool, usize, u8), u64)>,
    live: Rc<Live>,
}
pub(in crate::basicswap) struct Live {
    value: Cell<OwnerObservation>,
    tick: Cell<u64>,
}
impl OwnerContext for Rc<Live> {
    fn observe(&self) -> Result<OwnerObservation> {
        let v = self.value.get();
        let mut next = v;
        next.now += self.tick.get();
        self.value.set(next);
        Ok(v)
    }
}
impl Store {
    fn phase(&self, write: bool, n: usize, phase: u8) -> Result<()> {
        let mut m = self.0.borrow_mut();
        m.stage = Some((write, n, phase));
        if m.revoke == m.stage {
            let mut v = m.live.value.get();
            v.active = false;
            m.live.value.set(v);
        }
        if let Some((stage, now)) = m.advance {
            if m.stage == Some(stage) {
                let mut v = m.live.value.get();
                v.now = now;
                m.live.value.set(v);
            }
        }
        if m.fault == m.stage {
            return Err(Error("fixture storage uncertainty"));
        }
        Ok(())
    }
}
impl CheckpointStore for Store {
    async fn load(&mut self) -> Result<Option<Vec<u8>>> {
        let n = {
            let mut m = self.0.borrow_mut();
            m.loads += 1;
            m.loads
        };
        self.phase(false, n, 0)?;
        YieldOnce(false).await;
        let bytes = self.0.borrow().bytes.clone();
        self.phase(false, n, 1)?;
        Ok(bytes)
    }
    async fn replace(&mut self, expected: Option<[u8; 32]>, bytes: &[u8]) -> Result<()> {
        let n = {
            let mut m = self.0.borrow_mut();
            m.writes += 1;
            m.writes
        };
        self.phase(true, n, 0)?;
        YieldOnce(false).await;
        {
            let mut m = self.0.borrow_mut();
            if m.bytes.as_deref().map(digest) != expected {
                return Err(Error("fixture CAS refused"));
            }
            m.bytes = Some(bytes.to_vec());
        }
        self.phase(true, n, 1)?;
        YieldOnce(false).await;
        self.phase(true, n, 2)?;
        Ok(())
    }
}
fn terms() -> b::Offer {
    b::Offer {
        protocol_version: 7,
        coin_from: 3,
        coin_to: 9,
        amount_from: 101000,
        amount_to: 50000000000,
        min_bid_amount: 101000,
        time_valid: 3600,
        lock_type: 2,
        lock_value: 7680,
        swap_type: 5,
        message_nets: "nostr".into(),
    }
}
fn approval() -> MakerApproval {
    MakerApproval::new(
        [1; 32],
        [2; 32],
        &terms(),
        1000,
        260000000,
        5000,
        SignerRole::Leader,
        Direction::LtcForWow,
    )
    .unwrap()
}
fn setup() -> (Store, Rc<Live>, MakerApproval, Rng) {
    let a = approval();
    let live = Rc::new(Live {
        value: Cell::new(OwnerObservation {
            scope: [3; 32],
            approval: a.commitment(),
            generation: 1,
            now: 100,
            active: true,
        }),
        tick: Cell::new(0),
    });
    let store = Store(Rc::new(RefCell::new(Memory {
        bytes: None,
        loads: 0,
        writes: 0,
        stage: None,
        fault: None,
        revoke: None,
        advance: None,
        live: Rc::clone(&live),
    })));
    (store, live, a, rng())
}
fn create(store: &Store, live: &Rc<Live>, a: &MakerApproval, rng: &mut Rng) -> Outbox<Store> {
    run(Outbox::create_owned(
        store.clone(),
        Zeroizing::new([4; 32]),
        [3; 32],
        a.clone(),
        live,
        rng,
    ))
    .unwrap()
}
fn finish(mut d: MessageDraft, route: &SecretKey, rng: &mut Rng) -> PreparedEnvelope {
    for _ in 0..245 {
        if d.advance_work(4096).unwrap() == WorkProgress::Ready {
            return d.finish(route, 100, rng).unwrap();
        }
    }
    panic!("peer work bound")
}
fn request(
    owner: &mut Outbox<Store>,
    offer: &CheckedOwnOffer,
    live: &Rc<Live>,
    rng: &mut Rng,
) -> (CheckedConnect, SecretKey, b::Advertisement) {
    let discovery = SecretKey::from_slice(&[11; 32]).unwrap();
    let taker = SecretKey::from_slice(&[12; 32]).unwrap();
    let route = SecretKey::from_slice(&[13; 32]).unwrap();
    let received = b::receive(offer.bytes(), &discovery, live.value.get().now).unwrap();
    let ad = b::Advertisement::from_received(&received, live.value.get().now).unwrap();
    assert_eq!(received.message.integer(15).unwrap(), 1000);
    assert_eq!(received.message.integer(16).unwrap(), 260000000);
    let envelope = finish(
        b::prepare_request(
            &ad,
            &MessageContext {
                sender: &taker,
                recipient: &PublicKey::from_sec1_bytes(&ad.sender).unwrap(),
                event_signer: &route,
                address_prefix: b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: 100,
                ttl_seconds: 3600,
            },
            rng,
        )
        .unwrap(),
        &route,
        rng,
    );
    (
        owner
            .receive_owned_request(envelope.as_bytes(), live)
            .unwrap(),
        taker,
        ad,
    )
}
pub fn handshake_digest() -> [u8; 32] {
    let (store, live, a, mut rng) = setup();
    let mut owner = create(&store, &live, &a, &mut rng);
    let discovery = SecretKey::from_slice(&[11; 32]).unwrap();
    let offer =
        run(owner.enqueue_owned_offer(&a, &discovery.public_key(), &live, &mut rng)).unwrap();
    let (req, taker, ad) = request(&mut owner, &offer, &live, &mut rng);
    let pending = b::PendingRoute::from_request(&req.connection, &ad, 100).unwrap();
    let ack = run(owner.enqueue_owned_ack(&offer, &req, &a, &live, &mut rng)).unwrap();
    let received = b::receive(ack.bytes(), &taker, 100).unwrap();
    let checked = CheckedConnect::from_received(&received, b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX, 100).unwrap();
    let peer = pending.accept(&checked.connection, 100).unwrap();
    assert_eq!(checked.event_id, ack.view().event_id);
    assert_eq!(
        checked.connection.requested_key,
        Some(req.connection.route_key)
    );
    let frozen = FrozenResponderRoute::from_responder(&offer, &req, ack, &a, 100).unwrap();
    assert_eq!(peer.local_key(), &frozen.taker_route);
    assert_eq!(peer.remote_key(), &frozen.maker_route);
    assert_eq!(frozen.offer_event, offer.view().event_id);
    assert_eq!(frozen.request_event, req.event_id);
    assert_ne!(frozen.maker_route, frozen.taker_route);
    let observed = run(Outbox::observe_owned(store.clone(), &[4; 32], &[3; 32])).unwrap();
    assert_eq!(observed.offer, Some(frozen.offer_event));
    assert_eq!(observed.ack, Some(frozen.ack_event));
    assert!(run(Outbox::open(
        store.clone(),
        Zeroizing::new([4; 32]),
        [3; 32]
    ))
    .is_err());
    assert!(run(Outbox::create_owned(
        store.clone(),
        Zeroizing::new([4; 32]),
        [3; 32],
        a.clone(),
        &live,
        &mut rng
    ))
    .is_err());
    assert!(owner.session_ids().is_err());
    assert!(owner.session_keys(&frozen.offer_event).is_err());
    let before = (store.0.borrow().writes, rng.draws.get());
    assert!(run(owner.next_delivery(100, &mut rng)).is_err());
    assert!(run(owner.prune_expired(100, &mut rng)).is_err());
    assert_eq!(before, (store.0.borrow().writes, rng.draws.get()));
    assert!(run(owner.enqueue_owned_ack(&offer, &req, &a, &live, &mut rng)).is_err());
    assert!(owner.poisoned);
    let mut h = Sha256::new();
    h.update(frozen.transcript);
    h.update(frozen.offer_event);
    h.update(frozen.ack_event);
    h.finalize().into()
}
#[test]
fn own_offer_real_encrypted_responder_handshake() {
    handshake_digest();
}
#[test]
fn own_offer_wrong_role_and_bounds_refuse_before_entropy() {
    let (_, _, _, rng) = setup();
    for (role, direction) in [
        (SignerRole::Follower, Direction::LtcForWow),
        (SignerRole::Leader, Direction::WowForLtc),
        (SignerRole::Follower, Direction::WowForLtc),
    ] {
        assert!(MakerApproval::new(
            [1; 32],
            [2; 32],
            &terms(),
            1000,
            260000000,
            5000,
            role,
            direction
        )
        .is_err());
    }
    assert_eq!(rng.draws.get(), 0);
}
#[test]
fn own_offer_unpolled_creation_and_operation_have_no_effect() {
    let (s, c, a, mut rng) = setup();
    drop(Outbox::create_owned(
        s.clone(),
        Zeroizing::new([4; 32]),
        [3; 32],
        a.clone(),
        &c,
        &mut rng,
    ));
    assert_eq!(rng.draws.get(), 0);
    assert_eq!(s.0.borrow().loads, 0);
    let mut o = create(&s, &c, &a, &mut rng);
    let before = rng.draws.get();
    let discovery = SecretKey::from_slice(&[11; 32]).unwrap().public_key();
    drop(o.enqueue_owned_offer(&a, &discovery, &c, &mut rng));
    assert_eq!(rng.draws.get(), before);
    assert!(!o.poisoned);
}
#[test]
fn own_offer_approval_and_scope_changes_refuse_before_key_draw() {
    for change in 0..4 {
        let (s, c, a, mut rng) = setup();
        let mut o = create(&s, &c, &a, &mut rng);
        let before = rng.draws.get();
        let mut altered = a.clone();
        if change == 0 {
            altered.fee_from += 1;
        }
        if change == 1 {
            altered.approval = [9; 32];
        }
        if change == 2 {
            let mut v = c.value.get();
            v.scope = [8; 32];
            c.value.set(v);
        }
        if change == 3 {
            let mut v = c.value.get();
            v.generation += 1;
            c.value.set(v);
        }
        let d = SecretKey::from_slice(&[11; 32]).unwrap();
        assert!(run(o.enqueue_owned_offer(&altered, &d.public_key(), &c, &mut rng)).is_err());
        assert_eq!(rng.draws.get(), before);
        assert!(o.poisoned);
    }
}
#[test]
fn own_offer_orphan_create_never_recreates_authority() {
    let (s, c, a, mut rng) = setup();
    s.0.borrow_mut().fault = Some((true, 1, 1));
    assert!(run(Outbox::create_owned(
        s.clone(),
        Zeroizing::new([4; 32]),
        [3; 32],
        a.clone(),
        &c,
        &mut rng
    ))
    .is_err());
    assert!(s.0.borrow().bytes.is_some());
    s.0.borrow_mut().fault = None;
    assert!(run(Outbox::create_owned(
        s.clone(),
        Zeroizing::new([4; 32]),
        [3; 32],
        a,
        &c,
        &mut rng
    ))
    .is_err());
    assert!(run(Outbox::observe_owned(s, &[4; 32], &[3; 32]))
        .unwrap()
        .offer
        .is_none());
}
#[test]
fn own_offer_each_store_boundary_cancellation_or_unknown_never_returns_token() {
    for is_ack in [false, true] {
        for cancel in [false, true] {
            for write in [false, true] {
                for phase in 0..=u8::from(write) {
                    for offset in 1..=if write { 1 } else { 2 } {
                        let (s, c, a, mut rng) = setup();
                        let mut owner = create(&s, &c, &a, &mut rng);
                        let discovery = SecretKey::from_slice(&[11; 32]).unwrap();
                        let prepared = if is_ack {
                            let offer = run(owner.enqueue_owned_offer(
                                &a,
                                &discovery.public_key(),
                                &c,
                                &mut rng,
                            ))
                            .unwrap();
                            let (req, _, _) = request(&mut owner, &offer, &c, &mut rng);
                            Some((offer, req))
                        } else {
                            None
                        };
                        let initial = if write {
                            s.0.borrow().writes
                        } else {
                            s.0.borrow().loads
                        };
                        let target = (write, initial + offset, phase);
                        if !cancel {
                            s.0.borrow_mut().fault = Some(target);
                        }
                        let discovery_public = discovery.public_key();
                        let mut op: Pin<Box<dyn Future<Output = Result<()>> + '_>> =
                            if let Some((offer, req)) = &prepared {
                                Box::pin(async {
                                    owner
                                        .enqueue_owned_ack(offer, req, &a, &c, &mut rng)
                                        .await
                                        .map(|_| ())
                                })
                            } else {
                                Box::pin(async {
                                    owner
                                        .enqueue_owned_offer(&a, &discovery_public, &c, &mut rng)
                                        .await
                                        .map(|_| ())
                                })
                            };
                        let mut done = false;
                        for _ in 0..4096 {
                            if let Poll::Ready(v) = poll(op.as_mut()) {
                                assert!(!cancel);
                                assert!(v.is_err());
                                done = true;
                                break;
                            }
                            if cancel && s.0.borrow().stage == Some(target) {
                                done = true;
                                break;
                            }
                        }
                        assert!(done);
                        drop(op);
                        assert!(owner.poisoned);
                        assert!(owner.begin_owned(&c).is_err());
                    }
                }
            }
        }
    }
}
#[test]
fn own_offer_final_readback_failure_and_revocation_suppress_token() {
    for is_ack in [false, true] {
        for revoke in [false, true] {
            let (s, c, a, mut rng) = setup();
            let mut owner = create(&s, &c, &a, &mut rng);
            let discovery = SecretKey::from_slice(&[11; 32]).unwrap();
            let prepared = if is_ack {
                let offer =
                    run(owner.enqueue_owned_offer(&a, &discovery.public_key(), &c, &mut rng))
                        .unwrap();
                let (req, _, _) = request(&mut owner, &offer, &c, &mut rng);
                Some((offer, req))
            } else {
                None
            };
            let target = (false, s.0.borrow().loads + 2, 1);
            if revoke {
                s.0.borrow_mut().revoke = Some(target);
            } else {
                s.0.borrow_mut().fault = Some(target);
            }
            let result = if let Some((offer, req)) = prepared {
                run(owner.enqueue_owned_ack(&offer, &req, &a, &c, &mut rng)).map(|_| ())
            } else {
                run(owner.enqueue_owned_offer(&a, &discovery.public_key(), &c, &mut rng))
                    .map(|_| ())
            };
            assert!(result.is_err());
            assert!(owner.poisoned);
            assert!(s.0.borrow().bytes.is_some());
            assert!(run(Outbox::observe_owned(s, &[4; 32], &[3; 32])).is_ok());
        }
    }
}
#[test]
fn own_offer_rejects_same_maker_distinct_offer_fee_and_approval_transplant() {
    let (s, c, a, mut rng) = setup();
    let mut first = create(&s, &c, &a, &mut rng);
    let d = SecretKey::from_slice(&[11; 32]).unwrap();
    let first_offer = run(first.enqueue_owned_offer(&a, &d.public_key(), &c, &mut rng)).unwrap();
    let (req, _, _) = request(&mut first, &first_offer, &c, &mut rng);
    let (s2, c2, mut a2, mut rng2) = setup();
    a2.fee_from += 1;
    let mut live = c2.value.get();
    live.approval = a2.commitment();
    c2.value.set(live);
    let mut second = create(&s2, &c2, &a2, &mut rng2);
    let second_offer =
        run(second.enqueue_owned_offer(&a2, &d.public_key(), &c2, &mut rng2)).unwrap();
    assert_eq!(first_offer.view().sender, second_offer.view().sender);
    assert_ne!(first_offer.view().event_id, second_offer.view().event_id);
    let before = rng2.draws.get();
    assert!(run(second.enqueue_owned_ack(&first_offer, &req, &a2, &c2, &mut rng2)).is_err());
    assert_eq!(before, rng2.draws.get());
    assert!(second.poisoned);
}
#[test]
fn own_offer_received_wrong_amount_is_authenticated_but_refused() {
    let (s, c, a, mut rng) = setup();
    let mut owner = create(&s, &c, &a, &mut rng);
    let d = SecretKey::from_slice(&[11; 32]).unwrap();
    let offer = run(owner.enqueue_owned_offer(&a, &d.public_key(), &c, &mut rng)).unwrap();
    let received = b::receive(offer.bytes(), &d, 100).unwrap();
    let mut ad = b::Advertisement::from_received(&received, 100).unwrap();
    ad.terms.amount_from += 1;
    let taker = SecretKey::from_slice(&[12; 32]).unwrap();
    let route = SecretKey::from_slice(&[13; 32]).unwrap();
    let req = finish(
        b::prepare_request(
            &ad,
            &MessageContext {
                sender: &taker,
                recipient: &PublicKey::from_sec1_bytes(&ad.sender).unwrap(),
                event_signer: &route,
                address_prefix: b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: 100,
                ttl_seconds: 3600,
            },
            &mut rng,
        )
        .unwrap(),
        &route,
        &mut rng,
    );
    assert!(owner.receive_owned_request(req.as_bytes(), &c).is_err());
    assert!(owner.owned().unwrap().ack.is_none());
}
#[test]
fn own_offer_clock_watermark_survives_readback_restoration() {
    let (s, c, a, mut rng) = setup();
    c.tick.set(1);
    let mut owner = create(&s, &c, &a, &mut rng);
    let d = SecretKey::from_slice(&[11; 32]).unwrap();
    let offer = run(owner.enqueue_owned_offer(&a, &d.public_key(), &c, &mut rng)).unwrap();
    assert!(offer.checked_at() > 100);
    let mut back = c.value.get();
    back.now = offer.checked_at() - 1;
    c.tick.set(0);
    c.value.set(back);
    assert!(owner.receive_owned_request(offer.bytes(), &c).is_err());
}
#[test]
fn own_offer_record_event_id_ignores_valid_signature_randomness_but_binds_tuple() {
    let (s, c, a, mut rng) = setup();
    let mut owner = create(&s, &c, &a, &mut rng);
    let d = SecretKey::from_slice(&[11; 32]).unwrap();
    let offer = run(owner.enqueue_owned_offer(&a, &d.public_key(), &c, &mut rng)).unwrap();
    let o = owner.owned().unwrap().offer.as_ref().unwrap();
    let mut record = o.record.clone();
    let mut event: Event = serde_json::from_slice(&record.event).unwrap();
    let original = event_digest(&event).unwrap();
    let route = schnorr::SigningKey::from_bytes((&*o.route).into()).unwrap();
    event.sig = hex::encode(
        route
            .sign_raw(&original, &[99; 32])
            .unwrap()
            .to_bytes(),
    );
    record.event = serde_json::to_vec(&event).unwrap();
    assert_eq!(event_digest(&event).unwrap(), offer.view().event_id);
    verify_record(&record, offer.view().route, a.deadline).unwrap();
    event.created_at += 1;
    record.event = serde_json::to_vec(&event).unwrap();
    assert!(verify_record(&record, offer.view().route, a.deadline).is_err());
}

#[test]
fn own_offer_receive_authority_failure_cannot_be_revived() {
    for change in 0..4 {
        let (s, c, a, mut rng) = setup();
        let mut owner = create(&s, &c, &a, &mut rng);
        let d = SecretKey::from_slice(&[11; 32]).unwrap();
        let offer = run(owner.enqueue_owned_offer(&a, &d.public_key(), &c, &mut rng)).unwrap();
        let (req, _, _) = request(&mut owner, &offer, &c, &mut rng);
        let original = c.value.get();
        let mut changed = original;
        match change {
            0 => changed.now = offer.view().deadline,
            1 => changed.generation += 1,
            2 => changed.now -= 1,
            _ => changed.active = false,
        }
        c.value.set(changed);
        assert!(owner
            .receive_owned_request(b"malformed remote input", &c)
            .is_err());
        assert!(owner.poisoned);
        c.value.set(original);
        let draws = rng.draws.get();
        assert!(run(owner.enqueue_owned_ack(&offer, &req, &a, &c, &mut rng)).is_err());
        assert_eq!(draws, rng.draws.get());
    }
}
#[test]
fn own_offer_bad_peer_payload_does_not_revoke_live_offer() {
    let (s, c, a, mut rng) = setup();
    let mut owner = create(&s, &c, &a, &mut rng);
    let d = SecretKey::from_slice(&[11; 32]).unwrap();
    let offer = run(owner.enqueue_owned_offer(&a, &d.public_key(), &c, &mut rng)).unwrap();
    assert!(owner
        .receive_owned_request(b"malformed remote input", &c)
        .is_err());
    assert!(!owner.poisoned);
    let (req, _, _) = request(&mut owner, &offer, &c, &mut rng);
    assert!(run(owner.enqueue_owned_ack(&offer, &req, &a, &c, &mut rng)).is_ok());
}
#[test]
fn own_offer_ack_expiry_at_readback_suppresses_committed_token() {
    let (s, c, _, mut rng) = setup();
    let mut t = terms();
    t.time_valid = 7200;
    let a = MakerApproval::new(
        [1; 32],
        [2; 32],
        &t,
        1000,
        260000000,
        10000,
        SignerRole::Leader,
        Direction::LtcForWow,
    )
    .unwrap();
    let mut live = c.value.get();
    live.approval = a.commitment();
    c.value.set(live);
    let mut owner = create(&s, &c, &a, &mut rng);
    let d = SecretKey::from_slice(&[11; 32]).unwrap();
    let offer = run(owner.enqueue_owned_offer(&a, &d.public_key(), &c, &mut rng)).unwrap();
    let taker = SecretKey::from_slice(&[12; 32]).unwrap();
    let route = SecretKey::from_slice(&[13; 32]).unwrap();
    let received = b::receive(offer.bytes(), &d, 100).unwrap();
    let ad = b::Advertisement::from_received(&received, 100).unwrap();
    let envelope = finish(
        b::prepare_request(
            &ad,
            &MessageContext {
                sender: &taker,
                recipient: &PublicKey::from_sec1_bytes(&ad.sender).unwrap(),
                event_signer: &route,
                address_prefix: b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: 100,
                ttl_seconds: 3600,
            },
            &mut rng,
        )
        .unwrap(),
        &route,
        &mut rng,
    );
    let req = owner
        .receive_owned_request(envelope.as_bytes(), &c)
        .unwrap();
    assert!(req.connection.expires < offer.view().deadline);
    let target = (false, s.0.borrow().loads + 2, 1);
    s.0.borrow_mut().advance = Some((target, req.connection.expires));
    assert!(run(owner.enqueue_owned_ack(&offer, &req, &a, &c, &mut rng)).is_err());
    assert!(owner.poisoned);
    assert!(run(Outbox::observe_owned(s, &[4; 32], &[3; 32]))
        .unwrap()
        .ack
        .is_some());
}

#[test]
fn own_offer_creation_cancellation_never_returns_authority() {
    for target in [
        (false, 1, 0),
        (false, 2, 0),
        (true, 1, 0),
        (true, 1, 1),
        (false, 3, 0),
    ] {
        let (s, c, a, mut rng) = setup();
        let mut create = Box::pin(Outbox::create_owned(
            s.clone(),
            Zeroizing::new([4; 32]),
            [3; 32],
            a.clone(),
            &c,
            &mut rng,
        ));
        let mut reached = false;
        for _ in 0..32 {
            assert!(poll(create.as_mut()).is_pending());
            if s.0.borrow().stage == Some(target) {
                reached = true;
                break;
            }
        }
        assert!(reached);
        drop(create);
        if s.0.borrow().bytes.is_some() {
            assert!(run(Outbox::create_owned(
                s.clone(),
                Zeroizing::new([4; 32]),
                [3; 32],
                a.clone(),
                &c,
                &mut rng
            ))
            .is_err());
            assert!(run(Outbox::observe_owned(s.clone(), &[4; 32], &[3; 32])).is_ok());
        }
    }
}
#[test]
fn own_offer_creation_final_readback_revocation_suppresses_owner() {
    let (s, c, a, mut rng) = setup();
    s.0.borrow_mut().revoke = Some((false, 3, 1));
    assert!(run(Outbox::create_owned(
        s.clone(),
        Zeroizing::new([4; 32]),
        [3; 32],
        a,
        &c,
        &mut rng
    ))
    .is_err());
    assert!(s.0.borrow().bytes.is_some());
    assert!(run(Outbox::observe_owned(s, &[4; 32], &[3; 32])).is_ok());
}

#[test]
fn original_owned_checkpoint_omits_initial_trade_policy_and_rejects_malformed_policy() {
    let (store, context, approval, mut rng) = setup();
    let owner = create(&store, &context, &approval, &mut rng);
    let value = serde_json::to_value(owner.owned().unwrap()).unwrap();
    assert!(value.get("initial_trade").is_none());
    let mut changed = value;
    let zero_session = [0u8; 32];
    changed["initial_trade"] = serde_json::json!({"session":zero_session,"deadline":approval.deadline});
    let invalid: OwnedState = serde_json::from_value(changed).unwrap();
    let raw = super::super::super::checkpoint::encode(&invalid, &owner.key, &aad(&owner.scope), &mut rng).unwrap();
    assert!(decode(&raw, &owner.key, &owner.scope).is_err());
}

#[cfg(feature = "basicswap-native-leader")]
mod direct_nostr {
    use super::*;
    use b::negotiation::{Accept, NegotiationPayload, Split, ViewShare, CHUNK_LENGTHS, PREFIX_BYTES};

    // Invalid public markers exercise framing, not protocol-proof validity.
    fn frame(sequence: Option<usize>) -> NegotiationPayload {
        match sequence {
            Some(i) => NegotiationPayload::Split(Split {
                bid_id: [1; 28], subtype: 2, sequence: (i + 1) as u64,
                dleag: Zeroizing::new(vec![8; CHUNK_LENGTHS[i]]), parent_id: [5; 28],
            }),
            None => NegotiationPayload::Accept(Accept {
                bid_id: [1; 28], pkal: [3; 33], kbvl: ViewShare::from_bytes(Zeroizing::new([255; 32])),
                kbsl_dleag: Zeroizing::new(vec![7; PREFIX_BYTES]),
                lock_tx: Zeroizing::new(vec![1]), lock_script: Zeroizing::new(vec![2]),
                refund_tx: Zeroizing::new(vec![3]), refund_script: Zeroizing::new(vec![4]),
                refund_spend_tx: Zeroizing::new(vec![5]), leader_refund_signature: Zeroizing::new(vec![6]),
            }),
        }
    }
    fn token(plaintext: &[u8], context: &MessageContext<'_>) -> DirectNostrLeaderAdmission {
        DirectNostrLeaderAdmission {
            session: [7; 32], transcript: [8; 32], payload: direct_nostr_leader_payload(plaintext, [1; 28]).unwrap(),
            sender: public(context.sender), recipient: context.recipient.to_sec1_point(true).as_bytes().try_into().unwrap(),
            signer: xonly(context.event_signer), sent: context.sent, deadline: 1000,
        }
    }
    #[test]
    fn only_accept_and_four_leader_splits_admit_exact_payloads() {
        for sequence in [None, Some(0), Some(1), Some(2), Some(3)] {
            let frame = frame(sequence);
            let bytes = frame.encode().unwrap();
            assert_eq!(direct_nostr_leader_payload(&bytes, [1; 28]).unwrap(), digest(&bytes));
            assert!(direct_nostr_leader_payload(&bytes, [2; 28]).is_err());
            if let NegotiationPayload::Split(mut split) = frame {
                split.subtype = 1;
                assert!(direct_nostr_leader_payload(&NegotiationPayload::Split(split).encode().unwrap(), [1; 28]).is_err());
            }
        }
        let other = NegotiationPayload::ReverseIntent(b::negotiation::ReverseIntent {
            protocol_version: 7, offer_id: [1; 28], time_valid: 600,
            amount_from: 1, amount_to: 2, message_nets: "nostr".into(),
        });
        assert!(direct_nostr_leader_payload(&other.encode().unwrap(), [1; 28]).is_err());
        for route in ["", "smsg", "simplex", "nostr,smsg", "b.nostr", "b.smsg", "unknown"] {
            let mut t = terms(); t.message_nets = route.into();
            assert!(MakerApproval::new([1; 32], [2; 32], &t, 1000, 260000000, 1000, SignerRole::Leader, Direction::LtcForWow).is_err());
        }
    }
    #[test]
    fn direct_nonce_checksum_owner_and_signed_payload_are_immutable() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use hmac::{Hmac, Mac};
        let mut rng = rng();
        let sender = SecretKey::from_slice(&[21; 32]).unwrap();
        let recipient = SecretKey::from_slice(&[22; 32]).unwrap();
        let signer = SecretKey::from_slice(&[23; 32]).unwrap();
        let public_recipient = recipient.public_key();
        let context = MessageContext { sender: &sender, recipient: &public_recipient, event_signer: &signer, address_prefix: b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX, sent: 100, ttl_seconds: 3600 };
        for sequence in [None, Some(0), Some(1), Some(2), Some(3)] {
            let payload = frame(sequence).encode().unwrap();
            let admission = token(&payload, &context);
            let mut draft = b::outbound::encrypt_direct_nostr_leader_protocol(&payload, &context, admission, &mut rng).unwrap();
            assert!(draft.check_direct_nostr_owner([9; 32], [8; 32], 1000).is_err());
            assert!(draft.check_direct_nostr_owner([7; 32], [9; 32], 1000).is_err());
            assert!(draft.check_direct_nostr_owner([7; 32], [8; 32], 1001).is_err());
            draft.check_direct_nostr_owner([7; 32], [8; 32], 1000).unwrap();
            assert_eq!(draft.advance_work(4096).unwrap(), WorkProgress::Ready);
            let envelope = draft.finish(&signer, 100, &mut rng).unwrap();
            let stored = envelope.as_bytes().to_vec();
            let mut event: Event = serde_json::from_slice(&stored).unwrap();
            let raw = STANDARD.decode(&event.content).unwrap();
            assert_eq!(&raw[4..8], &[0; 4]);
            let mut checksum = Hmac::<Sha256>::new_from_slice(&[0; 32]).unwrap(); checksum.update(&raw[4..]);
            assert_eq!(&raw[..4], &checksum.finalize().into_bytes()[..4]);
            assert_eq!(envelope.valid_until(), 1000);
            let received = b::envelope::receive_with(&stored, &recipient, 100, NegotiationPayload::decode).unwrap();
            assert_eq!(&received.payload.encode().unwrap()[..], &payload[..]);
            assert_eq!(received.metadata.id, *envelope.id());
            let mut changed = raw; changed[4] ^= 1; event.content = STANDARD.encode(&changed);
            assert!(b::envelope::receive_with(&serde_json::to_vec(&event).unwrap(), &recipient, 100, NegotiationPayload::decode).is_err());
            assert_eq!(envelope.as_bytes(), stored);
        }
    }
    #[test]
    fn direct_admission_substitutions_refuse_before_entropy_and_expiry_still_refuses() {
        let mut rng = rng();
        let sender = SecretKey::from_slice(&[21; 32]).unwrap();
        let recipient = SecretKey::from_slice(&[22; 32]).unwrap().public_key();
        let signer = SecretKey::from_slice(&[23; 32]).unwrap();
        let foreign = SecretKey::from_slice(&[24; 32]).unwrap();
        let context = MessageContext { sender: &sender, recipient: &recipient, event_signer: &signer, address_prefix: b::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX, sent: 100, ttl_seconds: 3600 };
        let payload = frame(Some(0)).encode().unwrap();
        for change in 0..5 {
            let mut admission = token(&payload, &context);
            match change { 0 => admission.payload[0] ^= 1, 1 => admission.sender = public(&foreign), 2 => admission.recipient = public(&foreign), 3 => admission.signer = xonly(&foreign), _ => admission.sent += 1 }
            let before = rng.draws.get();
            assert!(b::outbound::encrypt_direct_nostr_leader_protocol(&payload, &context, admission, &mut rng).is_err());
            assert_eq!(before, rng.draws.get());
        }
        for now in [1000, 4600] {
            let draft = b::outbound::encrypt_direct_nostr_leader_protocol(&payload, &context, token(&payload, &context), &mut rng).unwrap();
            let before = rng.draws.get();
            assert!(draft.finish(&signer, now, &mut rng).is_err());
            assert_eq!(before, rng.draws.get());
        }
        let draft = b::outbound::encrypt_direct_nostr_leader_protocol(&payload, &context, token(&payload, &context), &mut rng).unwrap();
        assert!(draft.finish(&foreign, 100, &mut rng).is_err());
        let pending = b::outbound::encrypt(&payload[..16], &context, &mut rng).unwrap();
        assert!(pending.finish(&signer, 100, &mut rng).is_err());
    }
}

#[test]
fn owned_mainnet_connect_refuses_authentic_wrong_namespace_without_poisoning_offer() {
    let (store, live, approval, mut rng) = setup();
    let mut owner = create(&store, &live, &approval, &mut rng);
    let discovery = SecretKey::from_slice(&[11; 32]).unwrap();
    let offer = run(owner.enqueue_owned_offer(&approval, &discovery.public_key(), &live, &mut rng)).unwrap();
    let received = b::receive(offer.bytes(), &discovery, 100).unwrap();
    let advertisement = b::Advertisement::from_received(&received, 100).unwrap();
    let taker = SecretKey::from_slice(&[12; 32]).unwrap();
    let route = SecretKey::from_slice(&[13; 32]).unwrap();
    let recipient = PublicKey::from_sec1_bytes(&advertisement.sender).unwrap();
    // Independent expected mainnet value follows pinned stock PART chain parameters.
    for prefix in [118, 56] {
        let context = MessageContext { sender: &taker, recipient: &recipient, event_signer: &route,
            address_prefix: prefix, sent: 100, ttl_seconds: 3600 };
        let envelope = finish(b::prepare_request(&advertisement, &context, &mut rng).unwrap(), &route, &mut rng);
        let decrypted = b::receive(envelope.as_bytes(), &key(&owner.owned().unwrap().offer.as_ref().unwrap().messaging).unwrap(), 100).unwrap();
        assert!(CheckedConnect::from_received(&decrypted, prefix, 100).is_ok());
        let checked = owner.receive_owned_request(envelope.as_bytes(), &live);
        if prefix == 56 { assert!(checked.is_ok()); } else { assert!(checked.is_err()); }
        assert!(!owner.poisoned);
    }
}

#[cfg(feature = "basicswap-owned-reverse")]
#[path = "reverse_tests.rs"]
pub(in crate::basicswap) mod reverse_tests;
