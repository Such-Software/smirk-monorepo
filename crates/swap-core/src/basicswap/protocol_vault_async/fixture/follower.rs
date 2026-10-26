//! Disposable real encrypted peers over the existing scheduled fenced store.
use super::*;
use crate::basicswap::{
    self as b,
    messages::{CheckedConnect, CheckedOffer},
    negotiation::{ExpectedContext, NegotiationPayload, ProofAssembly},
    outbound::public,
    outbox::{CheckpointStore, Outbox, SessionKeys},
    protocol_vault_async::admission::{AdmittedPreBid, FrozenProtocolRoute, LocalTradeIntent},
};
use k256::SecretKey;
// Independent stock-mainnet fixture oracle, available without own-offer actor features.
const STOCK_MAINNET_MESSAGING_ADDRESS_PREFIX: u8 = 56;
struct HandshakeStore(Option<Vec<u8>>);
impl CheckpointStore for HandshakeStore {
    async fn load(&mut self) -> b::Result<Option<Vec<u8>>> {
        Ok(self.0.clone())
    }
    async fn replace(&mut self, expected: Option<[u8; 32]>, next: &[u8]) -> b::Result<()> {
        if self.0.as_deref().map(hash) != expected {
            return Err(b::Error("fixture handshake CAS"));
        }
        self.0 = Some(next.to_vec());
        Ok(())
    }
}
fn ready<F: Future>(f: F) -> F::Output {
    let mut f = Box::pin(f);
    match poll(f.as_mut()) {
        Poll::Ready(v) => v,
        Poll::Pending => panic!("immediate fixture store"),
    }
}
fn finish(mut d: b::MessageDraft, k: &SecretKey, rng: &mut Rng) -> b::PreparedEnvelope {
    for _ in 0..245 {
        if d.advance_work(4096).unwrap() == b::WorkProgress::Ready {
            return d.finish(k, 100, &mut *rng).unwrap();
        }
    }
    panic!("bounded envelope fixture work")
}
struct Peer {
    maker: SecretKey,
    session: ImmutableSession,
    offer_event: [u8; 32],
    connection: [u8; 32],
}
fn setup() -> (Harness, Peer) {
    setup_checked(false)
}
fn setup_checked(check_transplants: bool) -> (Harness, Peer) {
    let mut rng = Rng::new(Rc::new(Cell::new(0)));
    let key = |n| SecretKey::from_slice(&[n; 32]).unwrap();
    let maker = key(11);
    let discovery = key(12);
    let offer_route = key(13);
    let maker_route = key(14);
    let keys = SessionKeys {
        messaging: key(15),
        route: key(16),
    };
    let terms = b::Offer {
        protocol_version: 7,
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
    };
    let offer = finish(
        b::prepare_offer(
            &b::OfferPublication {
                terms: &terms,
                fee_rate_from: 1000,
                fee_rate_to: 260000000,
            },
            &b::MessageContext {
                sender: &maker,
                recipient: &discovery.public_key(),
                event_signer: &offer_route,
                address_prefix: STOCK_MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: 100,
                ttl_seconds: 3600,
            },
            &mut rng,
        )
        .unwrap(),
        &offer_route,
        &mut rng,
    );
    let received = b::receive(offer.as_bytes(), &discovery, 100).unwrap();
    let checked = CheckedOffer::from_received(&received, 100).unwrap();
    assert_eq!(checked.event_id, *offer.event_id());
    let request = finish(
        b::prepare_request(
            &checked.advertisement,
            &b::MessageContext {
                sender: &keys.messaging,
                recipient: &maker.public_key(),
                event_signer: &keys.route,
                address_prefix: STOCK_MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: 100,
                ttl_seconds: 3600,
            },
            &mut rng,
        )
        .unwrap(),
        &keys.route,
        &mut rng,
    );
    let request_received = b::receive(request.as_bytes(), &maker, 100).unwrap();
    let request_checked = CheckedConnect::from_received(&request_received, STOCK_MAINNET_MESSAGING_ADDRESS_PREFIX, 100).unwrap();
    assert_eq!(request_checked.amounts, Some((101000, 50_000_000_000)));
    let ack = finish(
        b::prepare_ack(
            &request_checked.connection,
            &b::MessageContext {
                sender: &maker,
                recipient: &keys.messaging.public_key(),
                event_signer: &maker_route,
                address_prefix: STOCK_MAINNET_MESSAGING_ADDRESS_PREFIX,
                sent: 100,
                ttl_seconds: 3600,
            },
            &mut rng,
        )
        .unwrap(),
        &maker_route,
        &mut rng,
    );
    let ack_received = b::receive(ack.as_bytes(), &keys.messaging, 100).unwrap();
    let ack_checked = CheckedConnect::from_received(&ack_received, STOCK_MAINNET_MESSAGING_ADDRESS_PREFIX, 100).unwrap();
    let mut outbox = ready(Outbox::create(
        HandshakeStore(None),
        Zeroizing::new([20; 32]),
        [21; 32],
        100,
        &mut rng,
    ))
    .unwrap();
    let receipt =
        ready(outbox.enqueue_checked_connection(&request, keys, &checked, 100, &mut rng)).unwrap();
    ready(outbox.next_delivery(100, &mut rng)).unwrap().unwrap();
    ready(outbox.accept_ack(&receipt.event_id, &ack_checked.connection, 100, &mut rng)).unwrap();
    if check_transplants {
        let intent = || {
            LocalTradeIntent::new(
                [22; 32],
                [23; 32],
                terms.clone(),
                [24; 20],
                3600,
                SignerRole::Follower,
                Direction::LtcForWow,
            )
            .unwrap()
        };
        let route = || {
            FrozenProtocolRoute::from_requester(&checked, &receipt, &ack_checked, &intent(), 100)
                .unwrap()
        };
        let alternate = finish(
            b::prepare_offer(
                &b::OfferPublication {
                    terms: &terms,
                    fee_rate_from: 1000,
                    fee_rate_to: 260000000,
                },
                &b::MessageContext {
                    sender: &maker,
                    recipient: &discovery.public_key(),
                    event_signer: &offer_route,
                    address_prefix: STOCK_MAINNET_MESSAGING_ADDRESS_PREFIX,
                    sent: 100,
                    ttl_seconds: 3600,
                },
                &mut rng,
            )
            .unwrap(),
            &offer_route,
            &mut rng,
        );
        let alternate_received = b::receive(alternate.as_bytes(), &discovery, 100).unwrap();
        assert_ne!(alternate.id(), offer.id());
        assert!(AdmittedPreBid::new(
            CheckedOffer::from_received(&alternate_received, 100).unwrap(),
            route(),
            intent(),
            100
        )
        .is_err());
        for change in 0..4 {
            let changed = LocalTradeIntent::new(
                if change == 0 { [30; 32] } else { [22; 32] },
                if change == 1 { [31; 32] } else { [23; 32] },
                terms.clone(),
                if change == 2 { [32; 20] } else { [24; 20] },
                if change == 3 { 3500 } else { 3600 },
                SignerRole::Follower,
                Direction::LtcForWow,
            )
            .unwrap();
            assert!(AdmittedPreBid::new(
                CheckedOffer::from_received(&received, 100).unwrap(),
                route(),
                changed,
                100
            )
            .is_err());
        }
        assert!(AdmittedPreBid::new(
            CheckedOffer::from_received(&received, 100).unwrap(),
            route(),
            intent(),
            99
        )
        .is_err());
        for (role, direction) in [
            (SignerRole::Leader, Direction::LtcForWow),
            (SignerRole::Follower, Direction::WowForLtc),
            (SignerRole::Leader, Direction::WowForLtc),
        ] {
            assert!(LocalTradeIntent::new(
                [22; 32],
                [23; 32],
                terms.clone(),
                [24; 20],
                3600,
                role,
                direction
            )
            .is_err());
        }
    }
    let intent = LocalTradeIntent::new(
        [22; 32],
        [23; 32],
        terms,
        [24; 20],
        3600,
        SignerRole::Follower,
        Direction::LtcForWow,
    )
    .unwrap();
    let route = FrozenProtocolRoute::from_requester(&checked, &receipt, &ack_checked, &intent, 100)
        .unwrap();
    let admission = AdmittedPreBid::new(checked, route, intent, 100).unwrap();
    let session = admission.session.clone();
    let offer_event = admission.offer_event;
    let messaging = ready(outbox.pin_protocol_connection(&receipt, &admission, 100)).unwrap();
    let backend = Rc::new(RefCell::new(Backend::new()));
    let entropy = Rc::new(Cell::new(0));
    let live = Rc::new(Live {
        tick: Cell::new(0),
        value: Cell::new(LiveObservation {
            session: session.digest(),
            generation: 1,
            now: 100,
        }),
        reads: Cell::new(0),
        callback: RefCell::new(None),
        callback_after: Cell::new(0),
    });
    let vault = Vault::new_follower(
        FakeStore(Rc::clone(&backend)),
        Rc::clone(&live),
        admission,
        Box::new(messaging),
        1,
        Zeroizing::new([25; 32]),
        Rng::new(Rc::clone(&entropy)),
    );
    (
        Harness {
            vault,
            backend,
            live,
            entropy,
            session: session.clone(),
        },
        Peer {
            maker,
            session,
            offer_event,
            connection: receipt.event_id,
        },
    )
}
fn run<F: Future>(h: &Harness, f: F) -> F::Output {
    let mut f = Box::pin(f);
    for _ in 0..4096 {
        if let Poll::Ready(v) = poll(f.as_mut()) {
            return v;
        }
        h.backend.borrow_mut().advance();
    }
    panic!("follower schedule bound")
}
pub fn end_to_end() -> [u8; 32] {
    complete_flow(false)
}
fn complete_flow(advancing_clock: bool) -> [u8; 32] {
    let (h, peer) = setup();
    h.live.tick.set(u64::from(advancing_clock));
    assert_eq!(h.entropy.get(), 0);
    let pending = h.vault.begin(Request::CreateV2).unwrap();
    drop(pending);
    assert_eq!(h.entropy.get(), 0);
    let created = run(&h, h.vault.begin(Request::CreateV2).unwrap()).unwrap();
    let PublicResult::FollowerCreated { signing_public_key } = created else {
        panic!("creation")
    };
    assert!(h.entropy.get() > 0);
    run(&h, h.vault.begin(Request::ReserveDleag).unwrap()).unwrap();
    let committed = run(&h, h.vault.begin(Request::MaterializeFollower).unwrap()).unwrap();
    let PublicResult::FollowerCommitted(bundle) = committed else {
        panic!("bundle")
    };
    assert_eq!(bundle.session, peer.session.digest());
    assert_eq!(bundle.sender, peer.session.follower_messaging);
    assert_eq!(bundle.recipient, peer.session.leader_messaging);
    assert_eq!(bundle.route, peer.session.follower_route);
    assert_eq!(bundle.connection, peer.connection);
    assert_eq!(bundle.outbox_scope, [21; 32]);
    assert_ne!(bundle.operation, [0; 32]);
    assert_eq!(bundle.signing_public, signing_public_key);
    let peer_now = h.live.value.get().now;
    let parent =
        b::negotiation::receive_negotiation(&bundle.envelopes[0].bytes, &peer.maker, peer_now)
            .unwrap();
    let context = ExpectedContext {
        scope: peer.session.scope,
        direction: Direction::LtcForWow,
        offer_id: peer.session.offer_id,
        bid_id: *parent.id(),
        expected_sender: peer.session.follower_messaging,
        expected_recipient: public(&peer.maker),
        expected_route_signer: peer.session.follower_route,
        deadline: peer.session.deadline,
    };
    let NegotiationPayload::Bid(bid) = parent.payload() else {
        panic!("actual bid")
    };
    assert!(parent.sent() + bid.time_valid <= peer.session.deadline);
    assert_eq!(parent.sent(), bundle.envelopes[0].sent);
    assert!(bundle.envelopes[0].kind == materializer::EnvelopeKind::Bid);
    assert!(bid.time_valid >= 600);
    assert_eq!(bid.pkaf.as_slice(), signing_public_key);
    assert_eq!(bid.amount, 101000);
    assert_eq!(bid.amount_to, 50_000_000_000);
    let mut assembly = ProofAssembly::new(context, &parent, peer_now).unwrap();
    for e in &bundle.envelopes[1..] {
        let split = b::negotiation::receive_negotiation(&e.bytes, &peer.maker, peer_now).unwrap();
        assembly.push(&split, peer_now).unwrap();
    }
    b::verification::verify_negotiated_dleag(&mut assembly, &parent, peer_now).unwrap();
    assert_eq!(
        hash(assembly.complete(peer_now).unwrap().as_bytes()),
        bundle.proof_digest
    );
    let observed = run(
        &h,
        state_v2::open_observation_v2(
            &FakeStore(Rc::clone(&h.backend)),
            &[25; 32],
            &peer.session,
            peer.offer_event,
            100,
            [21; 32],
            peer.connection,
        ),
    )
    .unwrap();
    assert!(observed.stage == state_v2::Stage::Committed);
    assert_eq!(observed.signing_public, signing_public_key);
    assert!(observed.revision >= 5);
    assert!(run(
        &h,
        state_v2::open_observation_v2(
            &FakeStore(Rc::clone(&h.backend)),
            &[26; 32],
            &peer.session,
            peer.offer_event,
            100,
            [21; 32],
            peer.connection
        )
    )
    .is_err());

    assert!(run(&h, h.vault.begin(Request::MaterializeFollower).unwrap()).is_err());
    h.poisoned();
    bundle.proof_digest
}
#[test]
fn native_follower_real_bid_four_splits_and_peer_verified_proof() {
    end_to_end();
}
#[test]
fn native_follower_create_faults_use_existing_supervised_store() {
    for fault in [
        Fault::WrongDigestAck,
        Fault::UnknownAfterCommit,
        Fault::TamperReadback,
        Fault::StaleFence,
    ] {
        let (h, _) = setup();
        h.backend.borrow_mut().fault = fault;
        assert!(run(&h, h.vault.begin(Request::CreateV2).unwrap()).is_err());
        h.poisoned();
    }
}
#[test]
fn native_follower_polled_create_cancellation_never_reopens() {
    let (h, _) = setup();
    let mut op = Box::pin(h.vault.begin(Request::CreateV2).unwrap());
    assert!(poll(op.as_mut()).is_pending());
    drop(op);
    h.poisoned();
}

#[test]
fn native_follower_workspace_is_allocated_before_entropy_and_retained_once() {
    use crate::basicswap::dleag252_primitives::producer::{
        fail_next_workspace, workspace_attempts,
    };
    let (h, _) = setup();
    let before = workspace_attempts();
    fail_next_workspace();
    assert!(run(&h, h.vault.begin(Request::CreateV2).unwrap()).is_err());
    assert_eq!(h.entropy.get(), 0);
    assert_eq!(workspace_attempts(), before + 1);
    h.poisoned();
    let (h, _) = setup();
    let before = workspace_attempts();
    run(&h, h.vault.begin(Request::CreateV2).unwrap()).unwrap();
    {
        let engine = h.vault.0.engine.borrow();
        let e = engine.as_ref().unwrap();
        assert_eq!(e.rng.workspace_at_first_draw, Some(before + 1));
        let StateEngine::ProtocolV2(v) = &e.flavor else {
            panic!("v2")
        };
        assert!(v.workspace.is_some());
    }
    run(&h, h.vault.begin(Request::ReserveDleag).unwrap()).unwrap();
    run(&h, h.vault.begin(Request::MaterializeFollower).unwrap()).unwrap();
    assert_eq!(workspace_attempts(), before + 1);
    let engine = h.vault.0.engine.borrow();
    let StateEngine::ProtocolV2(v) = &engine.as_ref().unwrap().flavor else {
        panic!("v2")
    };
    assert!(v.workspace.is_none());
}

#[test]
fn native_follower_checked_route_rejects_authentic_offer_and_approval_transplants() {
    setup_checked(true);
}

fn boundary(target: usize, kind: Kind, cancel: bool) {
    let (h, peer) = setup();
    let mut reached = false;
    for request in [
        Request::CreateV2,
        Request::ReserveDleag,
        Request::MaterializeFollower,
    ] {
        let mut operation = Box::pin(h.vault.begin(request).unwrap());
        for _ in 0..4096 {
            if let Poll::Ready(result) = poll(operation.as_mut()) {
                if reached {
                    assert!(result.is_err());
                    h.poisoned();
                    return;
                }
                assert!(
                    !matches!(result, Ok(PublicResult::FollowerCommitted(_))),
                    "no early bundle"
                );
                result.unwrap();
                break;
            }
            let is_boundary = {
                let b = h.backend.borrow();
                b.jobs
                    .iter()
                    .any(|j| j.phase == Phase::Queued && j.command.kind == kind)
                    && if kind == Kind::Commit {
                        b.writes.len() + 1 == target
                    } else {
                        b.writes.len() == target
                    }
            };
            if is_boundary && !reached {
                reached = true;
                if cancel {
                    drop(operation);
                    h.poisoned();
                    for _ in 0..16 {
                        if !h.backend.borrow_mut().advance() {
                            break;
                        }
                    }
                    assert!(
                        h.backend.borrow().fence.is_some(),
                        "supervisor retains queued ownership"
                    );
                    // Any durable record remains an observation, never an authoring handle.
                    if let Some(raw) = &h.backend.borrow().record {
                        let _ = state_v2::decode_observed(
                            raw,
                            &[25; 32],
                            &peer.session,
                            peer.offer_event,
                            100,
                            [21; 32],
                            peer.connection,
                        )
                        .unwrap();
                    }
                    return;
                }
                h.backend.borrow_mut().fault = if kind == Kind::Commit {
                    Fault::UnknownAfterCommit
                } else {
                    Fault::TamperReadback
                };
            }
            h.backend.borrow_mut().advance();
        }
    }
    panic!("boundary was not reached")
}
#[test]
fn native_follower_every_custody_commit_and_readback_refuses_ambiguity_or_cancellation() {
    for target in 1..=5 {
        for kind in [Kind::Commit, Kind::Readback] {
            for cancel in [false, true] {
                boundary(target, kind, cancel);
            }
        }
    }
}
#[test]
fn native_follower_final_readback_context_revocation_suppresses_all_ciphertexts() {
    let (h, _) = setup();
    run(&h, h.vault.begin(Request::CreateV2).unwrap()).unwrap();
    run(&h, h.vault.begin(Request::ReserveDleag).unwrap()).unwrap();
    let mut operation = Box::pin(h.vault.begin(Request::MaterializeFollower).unwrap());
    let mut reached = false;
    for _ in 0..4096 {
        if let Poll::Ready(result) = poll(operation.as_mut()) {
            assert!(reached);
            assert!(matches!(result, Err(Failure::Revoked)));
            h.poisoned();
            return;
        }
        let final_readback = {
            let b = h.backend.borrow();
            b.writes.len() == 5
                && b.jobs
                    .iter()
                    .any(|j| j.command.kind == Kind::Readback && j.phase == Phase::Terminal)
        };
        if final_readback {
            reached = true;
            h.vault.revoke();
        }
        h.backend.borrow_mut().advance();
    }
    panic!("final readback boundary missing")
}

#[test]
fn native_follower_advancing_clock_cannot_extend_bid_deadline() {
    complete_flow(true);
}
#[test]
fn native_follower_short_remaining_lifetime_refuses_before_proof_started() {
    let (h, _) = setup();
    run(&h, h.vault.begin(Request::CreateV2).unwrap()).unwrap();
    run(&h, h.vault.begin(Request::ReserveDleag).unwrap()).unwrap();
    let mut observed = h.live.value.get();
    observed.now = h.session.deadline - 599;
    h.live.value.set(observed);
    assert!(matches!(
        run(&h, h.vault.begin(Request::MaterializeFollower).unwrap()),
        Err(Failure::Clock)
    ));
    assert_eq!(h.backend.borrow().writes.len(), 2);
    h.poisoned();
}
#[test]
fn native_follower_alias_creation_does_not_commit_or_use_second_candidate() {
    struct Script {
        values: VecDeque<[u8; 32]>,
        calls: usize,
    }
    impl CryptoRng for Script {}
    impl RngCore for Script {
        fn next_u32(&mut self) -> u32 {
            panic!("scripted bytes")
        }
        fn next_u64(&mut self) -> u64 {
            panic!("scripted bytes")
        }
        fn fill_bytes(&mut self, b: &mut [u8]) {
            self.try_fill_bytes(b).unwrap()
        }
        fn try_fill_bytes(&mut self, b: &mut [u8]) -> std::result::Result<(), RngError> {
            self.calls += 1;
            b.copy_from_slice(&self.values.pop_front().expect("no extra draws"));
            Ok(())
        }
    }
    let number = |n: u32| {
        let mut b = [0; 32];
        b[28..].copy_from_slice(&n.to_be_bytes());
        b
    };
    let (h, _) = setup();
    let engine = h.vault.0.engine.borrow_mut().take().unwrap();
    let StateEngine::ProtocolV2(mut v) = engine.flavor else {
        panic!("v2")
    };
    let mut rng = Script {
        values: [
            number(80000),
            number(80000),
            number(81000),
            number(90000),
            number(91000),
            [0xab; 32],
        ]
        .into(),
        calls: 0,
    };
    assert!(matches!(
        state_v2::create(&mut v, 100, &mut rng),
        Err(Failure::RoleAlias)
    ));
    assert_eq!(rng.calls, 6);
    assert!(v.state.is_none());
    assert!(h.backend.borrow().writes.is_empty());
}
