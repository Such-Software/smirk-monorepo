//! The client against the in-process maker stub of `tests/common`.
//!
//! SELF-CONSISTENCY ONLY. The stub is written from the same specification
//! as the client, by the same hands, with the same codecs. These tests show
//! that the two agree and that every refusal of the network layer fires;
//! they are not evidence about a real maker. See `tests/replay.rs` for the
//! tests that use captured maker bytes.

mod common;

use std::{sync::Arc, time::Duration};

use common::{
    adaptor_sign, maker_keys, quote_body, Behavior, Deciding, EncsigBehavior, MakerStub,
    QuoteBehavior, SetupBehavior, Step, TestTaker, TestWallet, TokioClock, BTC,
};
use eigenswap_core::{
    keys::{MakerSpendShare, SwapId},
    params::{QUOTE_PROTOCOL_ID, SETUP_PROTOCOL_ID},
    setup::{RefundSignatures, SetupRefusal},
    wire::{
        post_setup::{
            encode_cooperative_redeem_request, encode_encrypted_signature_request,
            CooperativeRedeemResponse, RejectReason, TransferProof, TransferProofRequest,
        },
        setup::{Decision, SetupError},
        WireError,
    },
};
use eigenswap_net::{
    address::AddressRefusal,
    client::MakerClient,
    identity::NetworkIdentity,
    limits::{
        MAX_INBOUND_STREAMS, MAX_STREAMS_PER_CONNECTION, PING_IDLE_TIMEOUT, PING_PROTOCOL_ID,
    },
    protocol::StreamError,
    provider::{DialError, DirectAllowance, DirectTcp, Requirement, StreamProvider},
    setup::{AbortReason, SetupFailure},
    socks5::Socks5Provider,
    target::{AddressSource, TargetRefusal},
    transport::{ConnectError, DialPlan},
};
use libp2p_identity::PeerId;
use rand_chacha::ChaCha20Rng;
use rand_core::SeedableRng;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

fn plan(provider: Arc<dyn StreamProvider>, peer: PeerId) -> DialPlan {
    DialPlan {
        provider,
        requirements: Vec::new(),
        address: "/ip4/1.2.3.4/tcp/9939".parse().expect("a multiaddr"),
        expected_peer: peer,
        source: AddressSource::Untrusted,
        upgrade_timeout: None,
    }
}

async fn connected(behavior: Behavior) -> (MakerStub, MakerClient, NetworkIdentity) {
    let (stub, provider) = MakerStub::with_memory(behavior, true);
    let identity = NetworkIdentity::generate();
    let client = MakerClient::connect(&plan(provider, stub.peer_id), &identity)
        .await
        .expect("connects to the stub")
        .with_clock(TokioClock::new());
    (stub, client, identity)
}

fn rng() -> ChaCha20Rng {
    ChaCha20Rng::from_seed([0x5e; 32])
}

fn elapsed_is(start: tokio::time::Instant, seconds: u64) {
    let elapsed = start.elapsed();
    assert!(
        elapsed >= Duration::from_secs(seconds) && elapsed < Duration::from_secs(seconds + 3),
        "expected about {seconds} s, took {elapsed:?}"
    );
}

// ---------------------------------------------------------------------------
// Quote
// ---------------------------------------------------------------------------

#[tokio::test]
async fn quote_from_the_stub() {
    let (stub, mut client, identity) = connected(Behavior::default()).await;
    let received = client.quote().await.expect("a quote");
    assert_eq!(received.quote.price, common::PRICE);
    let accepted = received.accept().expect("an offer");
    assert_eq!(accepted.price(), common::PRICE);
    // A second request reuses the connection on a new stream.
    client.quote().await.expect("a second quote");
    assert_eq!(client.connection().open_streams(), 0);

    let log = stub.log();
    // NET-51: exactly the four bytes `null`, each time.
    assert_eq!(log.quote_requests, vec![b"null".to_vec(), b"null".to_vec()]);
    // NET-12, NET-21: the maker saw the identity made for this connection.
    assert_eq!(log.taker_peers, vec![identity.peer_id()]);
    assert_eq!(client.peer(), &stub.peer_id);
    client.close().await;
}

#[tokio::test]
async fn quote_failures_are_typed() {
    // NET-58: `na`.
    let (_stub, mut client, _) = connected(Behavior {
        quote: QuoteBehavior::Unsupported,
        ..Behavior::default()
    })
    .await;
    let error = client.quote().await.unwrap_err();
    assert!(
        matches!(error, StreamError::Unsupported(QUOTE_PROTOCOL_ID)),
        "{error}"
    );
    assert!(!error.is_retryable());

    // NET-57: closed without data is a retryable failure.
    let (_stub, mut client, _) = connected(Behavior {
        quote: QuoteBehavior::Empty,
        ..Behavior::default()
    })
    .await;
    let error = client.quote().await.unwrap_err();
    assert!(matches!(error, StreamError::EmptyResponse), "{error}");
    assert!(error.is_retryable());

    // NET-52: a body that is not a quote.
    let (_stub, mut client, _) = connected(Behavior {
        quote: QuoteBehavior::Body(br#"{"price":1}"#.to_vec()),
        ..Behavior::default()
    })
    .await;
    assert!(matches!(
        client.quote().await.unwrap_err(),
        StreamError::Quote(_)
    ));

    // NET-55: the zero quote decodes and is "no offer".
    let zero =
        br#"{"price":0,"min_quantity":0,"max_quantity":0,"refund_policy":{"type":"FullRefund"}}"#;
    let (_stub, mut client, _) = connected(Behavior {
        quote: QuoteBehavior::Body(zero.to_vec()),
        ..Behavior::default()
    })
    .await;
    let received = client.quote().await.expect("decodes");
    assert_eq!(received.accept().unwrap_err(), SetupRefusal::NoOffer);
}

#[tokio::test]
async fn an_oversize_quote_is_refused() {
    // NET-79: the configured limit, which cannot exceed 10 MiB.
    let mut body = quote_body("0.0");
    body.truncate(body.len() - 1);
    body.extend_from_slice(format!(r#","padding":"{}"}}"#, "x".repeat(8000)).as_bytes());
    let (_stub, client, _) = connected(Behavior {
        quote: QuoteBehavior::Body(body),
        ..Behavior::default()
    })
    .await;
    let mut client = client.with_quote_limit(4096);
    let error = client.quote().await.unwrap_err();
    assert!(
        matches!(error, StreamError::TooLarge { limit: 4096, .. }),
        "{error}"
    );
    // The same body under the default limit is a quote: unknown members are ignored.
    let mut client = client.with_quote_limit(usize::MAX);
    client.quote().await.expect("fits the 10 MiB cap");
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

async fn run(
    behavior: Behavior,
    ratio: &str,
    wallet: &mut TestWallet,
) -> (
    MakerStub,
    MakerClient,
    TestTaker,
    Result<eigenswap_core::setup::CommittedSetup, SetupFailure>,
) {
    let (stub, mut client, _) = connected(behavior).await;
    let taker = TestTaker::new(0x31, &quote_body(ratio), 1_800_000_000);
    let outcome = client
        .setup(&taker.terms, &taker.secrets(), wallet, &mut rng())
        .await;
    (stub, client, taker, outcome)
}

#[tokio::test]
async fn setup_end_to_end_with_a_full_refund() {
    let mut wallet = TestWallet::new(Deciding::Commit);
    let (stub, client, taker, outcome) = run(Behavior::default(), "0.0", &mut wallet).await;
    let setup = outcome.expect("committed");
    assert!(matches!(
        setup.message3().refund(),
        RefundSignatures::Full { .. }
    ));
    assert_eq!(setup.message1().deposit(), 0);
    assert_eq!((wallet.funded, wallet.proved, wallet.decided), (1, 1, 1));

    let log = stub.log();
    assert_eq!(log.decisions, vec![Decision::Commit]);
    assert_eq!(log.committed_swaps, vec![*taker.terms.swap_id()]);
    // Spot price request, Message0, Message2, Message4, decision.
    assert_eq!(log.setup_frames.len(), 5);
    assert!(log.setup_errors_received.is_empty());
    // SET-70: the stream is closed and its slot is free again.
    tokio::task::yield_now().await;
    assert_eq!(client.connection().open_streams(), 0);
    assert!(client.connection().closed_reason().is_none());
}

#[tokio::test]
async fn setup_end_to_end_with_a_deposit() {
    let mut wallet = TestWallet::new(Deciding::Commit);
    let behavior = Behavior {
        deposit: BTC / 20,
        ..Behavior::default()
    };
    let (stub, _client, _taker, outcome) = run(behavior, "0.05", &mut wallet).await;
    let setup = outcome.expect("committed");
    assert!(matches!(
        setup.message3().refund(),
        RefundSignatures::Partial { .. }
    ));
    assert_eq!(setup.message1().deposit(), BTC / 20);
    assert_eq!(stub.log().decisions, vec![Decision::Commit]);
}

#[tokio::test]
async fn setup_refusals_and_stream_failures() {
    // SET-7, SET-23: an error in place of a message ends the attempt.
    let mut wallet = TestWallet::new(Deciding::Commit);
    let behavior = Behavior {
        setup: SetupBehavior::ErrorAt(Step::Message1, SetupError::InvalidDleqProof),
        ..Behavior::default()
    };
    let (_stub, _client, _taker, outcome) = run(behavior, "0.0", &mut wallet).await;
    let failure = outcome.unwrap_err();
    assert!(
        matches!(
            &failure,
            SetupFailure::Refused(SetupRefusal::MakerError(SetupError::InvalidDleqProof))
        ),
        "{failure}"
    );
    assert!(!failure.commit_was_sent());
    // SET-51: the wallet was never asked for inputs.
    assert_eq!(wallet.funded, 0);

    // SET-12: end of stream before the confirmation is a failed setup.
    let mut wallet = TestWallet::new(Deciding::Commit);
    let behavior = Behavior {
        setup: SetupBehavior::CloseAt(Step::Message3),
        ..Behavior::default()
    };
    let (_stub, _client, _taker, outcome) = run(behavior, "0.0", &mut wallet).await;
    let failure = outcome.unwrap_err();
    assert!(
        matches!(&failure, SetupFailure::Stream(StreamError::Ended)),
        "{failure}"
    );
    assert!(failure.is_transient() && !failure.commit_was_sent());
    assert_eq!(wallet.decided, 0);

    // SET-5: an announced frame above 307,200 bytes fails the stream.
    let mut wallet = TestWallet::new(Deciding::Commit);
    let behavior = Behavior {
        setup: SetupBehavior::OversizeAt(Step::Message1),
        ..Behavior::default()
    };
    let (_stub, _client, _taker, outcome) = run(behavior, "0.0", &mut wallet).await;
    let failure = outcome.unwrap_err();
    assert!(
        matches!(
            &failure,
            SetupFailure::Stream(StreamError::Decode {
                source: WireError::TooLarge { .. },
                ..
            })
        ),
        "{failure}"
    );

    // NET-75: another setup version answers `na`.
    let mut wallet = TestWallet::new(Deciding::Commit);
    let behavior = Behavior {
        setup: SetupBehavior::Unsupported,
        ..Behavior::default()
    };
    let (_stub, _client, _taker, outcome) = run(behavior, "0.0", &mut wallet).await;
    assert!(matches!(
        outcome.unwrap_err(),
        SetupFailure::Stream(StreamError::Unsupported(SETUP_PROTOCOL_ID))
    ));

    // The wallet cannot fund: nothing about it reaches the maker.
    let mut wallet = TestWallet::new(Deciding::Commit);
    wallet.fail_funding = true;
    let (stub, _client, _taker, outcome) = run(Behavior::default(), "0.0", &mut wallet).await;
    assert!(matches!(outcome.unwrap_err(), SetupFailure::Wallet(_)));
    // Spot price request and Message0 only.
    assert_eq!(stub.log().setup_frames.len(), 2);
}

#[tokio::test]
async fn a_local_refusal_sends_the_courtesy_error_where_one_is_named() {
    // SET-29, SET-85, XMR-44: a proof that does not verify is answered with
    // `InvalidDleqProof`, and nothing that depends on the share is built.
    let mut wallet = TestWallet::new(Deciding::Commit);
    let behavior = Behavior {
        wrong_proof: true,
        ..Behavior::default()
    };
    let (stub, _client, _taker, outcome) = run(behavior, "0.0", &mut wallet).await;
    let failure = outcome.unwrap_err();
    assert!(matches!(&failure, SetupFailure::Refused(_)), "{failure}");
    assert_eq!(wallet.funded, 0);
    // The stub read the error where it expected Message2.
    tokio::time::sleep(Duration::from_millis(50)).await;
    let log = stub.log();
    assert_eq!(
        log.setup_errors_received,
        vec![SetupError::InvalidDleqProof]
    );
    assert!(log.decisions.is_empty());

    // A refusal that would disclose the taker's own view sends nothing: a
    // deposit of 30 percent against a quote of 5 percent.
    let mut wallet = TestWallet::new(Deciding::Commit);
    let behavior = Behavior {
        deposit: BTC * 3 / 10,
        ..Behavior::default()
    };
    let (stub, _client, _taker, outcome) = run(behavior, "0.05", &mut wallet).await;
    let failure = outcome.unwrap_err();
    assert!(
        matches!(
            &failure,
            SetupFailure::Refused(SetupRefusal::DepositDiffersFromQuote { .. })
        ),
        "{failure}"
    );
    assert_eq!(wallet.funded, 0);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let log = stub.log();
    assert!(log.setup_errors_received.is_empty());
    // Spot price request and Message0 only.
    assert_eq!(log.setup_frames.len(), 2);
}

#[tokio::test]
async fn declining_sends_abort_and_a_lost_confirmation_burns_the_swap() {
    // SET-64, SET-66: the caller declines.
    let mut wallet = TestWallet::new(Deciding::Abort);
    let (stub, _client, _taker, outcome) = run(Behavior::default(), "0.0", &mut wallet).await;
    let failure = outcome.unwrap_err();
    assert!(matches!(
        failure,
        SetupFailure::Aborted(AbortReason::Declined)
    ));
    assert!(!failure.commit_was_sent());
    tokio::time::sleep(Duration::from_millis(50)).await;
    let log = stub.log();
    assert_eq!(log.decisions, vec![Decision::Abort]);
    assert!(log.committed_swaps.is_empty());

    // SET-69: commit sent, stream closed instead of the confirmation.
    let mut wallet = TestWallet::new(Deciding::Commit);
    let behavior = Behavior {
        setup: SetupBehavior::CloseAt(Step::Confirmation),
        ..Behavior::default()
    };
    let (stub, _client, taker, outcome) = run(behavior, "0.0", &mut wallet).await;
    let failure = outcome.unwrap_err();
    assert!(
        matches!(failure, SetupFailure::CommitUnconfirmed(_)),
        "{failure}"
    );
    assert!(failure.commit_was_sent());
    assert!(failure.to_string().contains("must not be published"));
    // The maker did store it: exactly the case SET-69 and SET-71 describe.
    assert_eq!(stub.log().committed_swaps, vec![*taker.terms.swap_id()]);

    // SET-69: an error envelope instead of the confirmation.
    let mut wallet = TestWallet::new(Deciding::Commit);
    let behavior = Behavior {
        setup: SetupBehavior::ErrorAt(Step::Confirmation, SetupError::LockInputVerificationFailed),
        ..Behavior::default()
    };
    let (_stub, _client, _taker, outcome) = run(behavior, "0.0", &mut wallet).await;
    assert!(outcome.unwrap_err().commit_was_sent());
}

// ---------------------------------------------------------------------------
// Post-setup protocols
// ---------------------------------------------------------------------------

fn encsig_request(swap_id: &SwapId) -> Vec<u8> {
    let keys = maker_keys();
    let signature = adaptor_sign(&keys.bitcoin, &keys.spend_share.public_secp(), &[0x42; 32]);
    encode_encrypted_signature_request(swap_id, &signature)
}

#[tokio::test]
async fn encrypted_signature_exchange() {
    let swap_id = SwapId::from_bytes([7; 16]);
    let request = encsig_request(&swap_id);
    let (stub, mut client, _) = connected(Behavior::default()).await;
    client
        .send_encrypted_signature(&request)
        .await
        .expect("acknowledged");
    // FSM-72: the same bytes on a retry.
    client
        .send_encrypted_signature(&request)
        .await
        .expect("acknowledged");
    assert_eq!(
        stub.log().encsig_requests,
        vec![request.clone(), request.clone()]
    );

    // FSM-69 rule 3: dropped without a response; retryable.
    let (_stub, mut client, _) = connected(Behavior {
        encsig: EncsigBehavior::Drop,
        ..Behavior::default()
    })
    .await;
    let error = client.send_encrypted_signature(&request).await.unwrap_err();
    assert!(matches!(error, StreamError::EmptyResponse) && error.is_retryable());

    // A malformed request never leaves this device.
    let (stub, mut client, _) = connected(Behavior::default()).await;
    let error = client
        .send_encrypted_signature(&request[..40])
        .await
        .unwrap_err();
    assert!(matches!(error, StreamError::Decode { .. }), "{error}");
    assert!(stub.log().encsig_requests.is_empty());
}

#[tokio::test]
async fn cooperative_redeem_exchange() {
    let swap_id = SwapId::from_bytes([9; 16]);
    let request = encode_cooperative_redeem_request(&swap_id);
    let (stub, mut client, _) = connected(Behavior::default()).await;
    let response = client
        .request_cooperative_redeem(&request)
        .await
        .expect("answered");
    let CooperativeRedeemResponse::Fullfilled {
        swap_id: answered,
        s_a,
        ..
    } = response
    else {
        panic!("expected the share");
    };
    assert_eq!(answered, swap_id);
    // FSM-77 is the state machine's check; shown here to be satisfiable.
    MakerSpendShare::from_revealed_ed25519(&s_a, &maker_keys().spend_share.public_ed25519())
        .expect("opens the maker's public share");
    assert_eq!(stub.log().redeem_requests, vec![request.clone()]);

    for reason in [
        RejectReason::UnknownSwap,
        RejectReason::MaliciousRequest,
        RejectReason::SwapInvalidState,
    ] {
        let (_stub, mut client, _) = connected(Behavior {
            cooperative_redeem: Some(reason),
            ..Behavior::default()
        })
        .await;
        assert_eq!(
            client
                .request_cooperative_redeem(&request)
                .await
                .expect("answered"),
            CooperativeRedeemResponse::Rejected { swap_id, reason }
        );
    }
}

#[tokio::test]
async fn a_transfer_proof_is_acknowledged_only_when_taken() {
    let (mut stub, mut client, _) = connected(Behavior::default()).await;
    let maker_side = stub.next_connection().await;
    let mut proofs = client.take_transfer_proofs().expect("one receiver");
    assert!(client.take_transfer_proofs().is_none());
    let request = TransferProofRequest {
        swap_id: SwapId::from_bytes([3; 16]),
        tx_lock_proof: TransferProof {
            tx_hash: [0x47; 32],
            tx_key: [0x0a; 32],
        },
    };

    // FSM-65 rule 2: acknowledged once the caller took it.
    let push = tokio::spawn({
        let maker_side = maker_side.clone();
        let request = request.clone();
        async move { maker_side.push_transfer_proof(&request).await }
    });
    let pending = proofs.next().await.expect("a proof");
    // FSM-63: the caller learns which peer sent it.
    assert_eq!(pending.peer(), &stub.peer_id);
    assert_eq!(pending.request(), &request);
    assert!(pending.acknowledge());
    assert_eq!(push.await.expect("joins").expect("stream"), vec![0x80]);

    // FSM-65 rules 3 and 4: dropped without acknowledging; the maker reads nothing.
    let push = tokio::spawn({
        let maker_side = maker_side.clone();
        let request = request.clone();
        async move { maker_side.push_transfer_proof(&request).await }
    });
    drop(proofs.next().await.expect("a proof"));
    assert_eq!(
        push.await.expect("joins").expect("stream"),
        Vec::<u8>::new()
    );

    // Nobody is listening: not taken, not acknowledged.
    drop(proofs);
    assert_eq!(
        maker_side
            .push_transfer_proof(&request)
            .await
            .expect("stream"),
        Vec::<u8>::new()
    );
    // NET-80: none of this disturbed the connection.
    client.quote().await.expect("the connection still works");
}

// ---------------------------------------------------------------------------
// Inbound streams and the stream cap
// ---------------------------------------------------------------------------

#[tokio::test]
async fn unserved_protocols_are_refused_with_na_and_pings_are_answered() {
    let (mut stub, mut client, _) = connected(Behavior::default()).await;
    let maker_side = stub.next_connection().await;
    // NET-24, NET-26, NET-67: Identify and wormhole are optional; `na`.
    for protocol in [
        "/ipfs/id/1.0.0",
        "/comit/xmr/btc/wormhole/1.0.0",
        "/ipfs/id/push/1.0.0",
    ] {
        let refused = maker_side.open(protocol).await.unwrap_err();
        assert!(refused.contains("na"), "{protocol}: {refused}");
    }
    // NET-30: a ping is echoed, repeatedly, on one long-lived stream.
    let mut ping = maker_side.open(PING_PROTOCOL_ID).await.expect("served");
    for round in 0u8..3 {
        let payload = [round; 32];
        futures::AsyncWriteExt::write_all(&mut ping, &payload)
            .await
            .expect("writes");
        let mut echo = [0u8; 32];
        futures::AsyncReadExt::read_exact(&mut ping, &mut echo)
            .await
            .expect("reads");
        assert_eq!(echo, payload);
    }
    assert_eq!(client.connection().open_streams(), 1);
    assert_eq!(client.connection().counters().inbound_served(), 1);
    // The refused streams did not stay open and did not end the connection.
    client.quote().await.expect("still works");
}

#[tokio::test]
async fn the_sixth_stream_is_refused_in_both_directions() {
    // The stub's own limit is raised so that it can misbehave; a real maker
    // has 5 (NET-14).
    let (mut stub, mut client, _) = connected(Behavior {
        stream_limit: 16,
        ..Behavior::default()
    })
    .await;
    let maker_side = stub.next_connection().await;
    let mut pings = Vec::new();
    for _ in 0..MAX_INBOUND_STREAMS {
        pings.push(maker_side.open(PING_PROTOCOL_ID).await.expect("served"));
    }
    assert_eq!(client.connection().open_streams(), MAX_INBOUND_STREAMS);

    // NET-15: the maker cannot take the slot reserved for this side. Its
    // fifth stream is reset, and the connection stays.
    assert!(maker_side.open(PING_PROTOCOL_ID).await.is_err());
    assert_eq!(client.connection().counters().inbound_over_cap(), 1);
    assert!(client.connection().closed_reason().is_none());
    assert_eq!(client.connection().open_streams(), MAX_INBOUND_STREAMS);

    // The reserved slot carries this side's request.
    client.quote().await.expect("the reserved slot is free");

    // Held by this side, the fifth stream fills the budget: an outbound
    // sixth is refused before anything is sent.
    let held = client
        .connection()
        .open(QUOTE_PROTOCOL_ID)
        .await
        .expect("the fifth stream");
    assert_eq!(
        client.connection().open_streams(),
        MAX_STREAMS_PER_CONNECTION
    );
    let quotes_before = stub.log().quote_requests.len();
    let error = client.quote().await.unwrap_err();
    assert!(
        matches!(
            error,
            StreamError::StreamCapReached(MAX_STREAMS_PER_CONNECTION)
        ),
        "{error}"
    );
    assert_eq!(stub.log().quote_requests.len(), quotes_before);

    // And an inbound sixth is reset as well.
    assert!(maker_side.open(PING_PROTOCOL_ID).await.is_err());
    assert_eq!(client.connection().counters().inbound_over_cap(), 2);
    assert!(client.connection().closed_reason().is_none());

    // A freed slot is usable again.
    drop(held);
    drop(pings.pop());
    for _ in 0..50 {
        if client.connection().open_streams() < MAX_INBOUND_STREAMS {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    client.quote().await.expect("a slot is free");
    assert!(maker_side.closed_reason().is_none());
}

#[tokio::test]
async fn a_maker_with_its_real_limit_is_never_pushed_over_it() {
    // NET-14, NET-15: the stub runs with the maker's limit of 5 and would
    // end the connection on a sixth stream. Four maker streams plus one of
    // ours is the worst case of NET-15 and must work.
    let (mut stub, mut client, _) = connected(Behavior::default()).await;
    let maker_side = stub.next_connection().await;
    let mut pings = Vec::new();
    for _ in 0..4 {
        pings.push(maker_side.open(PING_PROTOCOL_ID).await.expect("served"));
    }
    for _ in 0..3 {
        client.quote().await.expect("the fifth stream");
    }
    let mut wallet = TestWallet::new(Deciding::Commit);
    let taker = TestTaker::new(0x32, &quote_body("0.0"), 1_800_000_000);
    client
        .setup(&taker.terms, &taker.secrets(), &mut wallet, &mut rng())
        .await
        .expect("setup as the fifth stream");
    assert!(maker_side.closed_reason().is_none());
    assert!(client.connection().closed_reason().is_none());
}

// ---------------------------------------------------------------------------
// Connecting: identity, address and provider refusals
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_peer_other_than_the_expected_one_is_refused() {
    // NET-12, NET-22.
    let (stub, provider) = MakerStub::with_memory(Behavior::default(), true);
    let someone_else = NetworkIdentity::generate().peer_id();
    let error = MakerClient::connect(&plan(provider, someone_else), &NetworkIdentity::generate())
        .await
        .unwrap_err();
    match error {
        ConnectError::PeerMismatch { expected, actual } => {
            assert_eq!(expected, someone_else);
            assert_eq!(actual, stub.peer_id);
        }
        other => panic!("expected a peer mismatch, got {other}"),
    }
}

#[tokio::test]
async fn refusals_that_need_no_network_never_reach_the_provider() {
    let (stub, provider) = MakerStub::with_memory(Behavior::default(), false);
    let identity = NetworkIdentity::generate();
    let base = plan(provider.clone(), stub.peer_id);

    // TRANSPORTS "Fail closed", NET-8: the provider does not hide the address.
    let error = MakerClient::connect(
        &DialPlan {
            requirements: vec![Requirement::HideAddressFromPeer],
            ..base.clone()
        },
        &identity,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(error, ConnectError::RequirementsNotMet { .. }),
        "{error}"
    );

    // NET-47: untrusted, not routable.
    for address in [
        "/ip4/127.0.0.1/tcp/9939",
        "/ip4/192.168.0.9/tcp/9939",
        "/ip6/::1/tcp/9939",
        "/dns4/localhost/tcp/9939",
    ] {
        let error = MakerClient::connect(
            &DialPlan {
                address: address.parse().expect("a multiaddr"),
                ..base.clone()
            },
            &identity,
        )
        .await
        .unwrap_err();
        assert!(
            matches!(
                error,
                ConnectError::Address(AddressRefusal::Target(
                    TargetRefusal::NotRoutable(_) | TargetRefusal::LocalName(_)
                ))
            ),
            "{address}: {error}"
        );
    }

    // NET-22: the address names another peer.
    let other = NetworkIdentity::generate().peer_id();
    let error = MakerClient::connect(
        &DialPlan {
            address: format!("/ip4/1.2.3.4/tcp/9939/p2p/{other}")
                .parse()
                .expect("a multiaddr"),
            ..base.clone()
        },
        &identity,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(error, ConnectError::Address(AddressRefusal::PeerMismatch { named }) if named == other),
        "{error}"
    );

    // NET-5: valid, not supported here.
    let error = MakerClient::connect(
        &DialPlan {
            address: "/dns4/maker.example.org/tcp/443/wss"
                .parse()
                .expect("a multiaddr"),
            ..base.clone()
        },
        &identity,
    )
    .await
    .unwrap_err();
    assert!(matches!(
        error,
        ConnectError::Address(AddressRefusal::WebSocketUnsupported)
    ));

    assert_eq!(provider.dials(), 0, "nothing may have been dialed");

    // The same loopback address typed by the user is dialed (NET-47).
    let client = MakerClient::connect(
        &DialPlan {
            address: format!("/ip4/127.0.0.1/tcp/9939/p2p/{}", stub.peer_id)
                .parse()
                .expect("a multiaddr"),
            source: AddressSource::User,
            ..base
        },
        &identity,
    )
    .await
    .expect("connects");
    assert_eq!(provider.targets(), vec!["127.0.0.1:9939".to_owned()]);
    drop(client);
}

#[tokio::test]
async fn the_direct_provider_needs_the_explicit_allowance() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("binds");
    let port = listener.local_addr().expect("bound").port();
    let peer = NetworkIdentity::generate().peer_id();
    let refused = DialPlan {
        provider: Arc::new(DirectTcp::refusing()),
        requirements: Vec::new(),
        address: format!("/ip4/127.0.0.1/tcp/{port}")
            .parse()
            .expect("a multiaddr"),
        expected_peer: peer,
        source: AddressSource::User,
        upgrade_timeout: None,
    };
    let error = MakerClient::connect(&refused, &NetworkIdentity::generate())
        .await
        .unwrap_err();
    assert!(
        matches!(error, ConnectError::Dial(DialError::DirectNotAllowed)),
        "{error}"
    );
    assert!(error.to_string().contains("NET-8"));
    let untouched = tokio::time::timeout(Duration::from_millis(50), listener.accept()).await;
    assert!(untouched.is_err(), "no connection may have been made");

    // Allowed, it still satisfies no requirement.
    let allowed = DialPlan {
        provider: Arc::new(DirectTcp::allowed(DirectAllowance::PeerLearnsUserAddress)),
        requirements: vec![Requirement::HideAddressFromPeer],
        ..refused
    };
    assert!(matches!(
        MakerClient::connect(&allowed, &NetworkIdentity::generate())
            .await
            .unwrap_err(),
        ConnectError::RequirementsNotMet {
            provider: "direct-tcp",
            ..
        }
    ));
}

#[tokio::test]
async fn gateway_policy_and_saved_operator_are_checked_before_dial() {
    use eigenswap_net::provider::{
        BoxFuture, ByteStream, Disclosure, GatewayBinding, ProviderStatus,
        BACKEND_STREAM_DISCLOSURE,
    };
    use eigenswap_net::target::DialTarget;

    // In-memory streams only. The stand-in deliberately claims to accept
    // every policy; the dialer still enforces the gateway's disclosure.
    struct Gateway {
        binding: GatewayBinding,
        pipe: Arc<common::MemoryProvider>,
    }
    impl StreamProvider for Gateway {
        fn id(&self) -> &'static str {
            "backend-stream"
        }
        fn gateway_binding(&self) -> Option<&GatewayBinding> {
            Some(&self.binding)
        }
        fn disclosure(&self) -> Disclosure {
            BACKEND_STREAM_DISCLOSURE
        }
        fn satisfies(&self, _: &[Requirement]) -> bool {
            true
        }
        fn status(&self) -> BoxFuture<'_, ProviderStatus> {
            self.pipe.status()
        }
        fn dial(&self, target: DialTarget) -> BoxFuture<'_, Result<ByteStream, DialError>> {
            self.pipe.dial(target)
        }
    }

    let (stub, pipe) = MakerStub::with_memory(Behavior::default(), true);
    let gateway = |origin: &str, instance| {
        Arc::new(Gateway {
            binding: GatewayBinding::new(&origin.parse().unwrap(), instance).unwrap(),
            pipe: Arc::clone(&pipe),
        })
    };
    let origin = "https://gateway.example";
    let mut selected = plan(gateway(origin, "a"), stub.peer_id);
    selected.requirements = vec![
        Requirement::HideAddressFromPeer,
        Requirement::HidePeerFromOperator,
    ];
    let identity = NetworkIdentity::generate();
    assert!(matches!(
        MakerClient::connect(&selected, &identity).await,
        Err(ConnectError::RequirementsNotMet { .. })
    ));
    assert_eq!(pipe.dials(), 0);
    selected.requirements.pop();
    let client = MakerClient::connect(&selected, &identity).await.unwrap();
    let saved = client.endpoint().unwrap();
    client.close().await;
    for other in [gateway(origin, "b"), gateway("https://other.example", "a")] {
        let changed = DialPlan {
            provider: other,
            ..selected.clone()
        };
        assert!(matches!(
            MakerClient::reconnect(&changed, &identity, &saved).await,
            Err(ConnectError::SavedRouteChanged)
        ));
    }
    assert_eq!(pipe.dials(), 1);
    let resumed = MakerClient::reconnect(&selected, &identity, &saved)
        .await
        .unwrap();
    assert_eq!(resumed.endpoint().unwrap(), saved);
    assert_eq!(pipe.dials(), 2);
    resumed.close().await;
}

#[tokio::test]
async fn the_stored_identity_is_the_same_peer_on_a_later_connection() {
    // NET-21 first rule, FSM-60.
    let (stub, provider) = MakerStub::with_memory(Behavior::default(), true);
    let identity = NetworkIdentity::generate();
    let stored = identity.to_secret_bytes();
    let first = MakerClient::connect(&plan(provider.clone(), stub.peer_id), &identity)
        .await
        .expect("connects");
    first.close().await;
    let restored = NetworkIdentity::from_stored_secret(&*stored).expect("restores");
    let _second = MakerClient::connect(&plan(provider.clone(), stub.peer_id), &restored)
        .await
        .expect("connects");
    // A fresh identity is a different peer.
    let fresh = NetworkIdentity::generate();
    let _third = MakerClient::connect(&plan(provider, stub.peer_id), &fresh)
        .await
        .expect("connects");
    let peers = stub.log().taker_peers;
    assert_eq!(peers[0], identity.peer_id());
    assert_eq!(peers[1], identity.peer_id());
    assert_eq!(peers[2], fresh.peer_id());
    assert_ne!(peers[2], peers[0]);
}

// ---------------------------------------------------------------------------
// Real sockets on the loopback interface
// ---------------------------------------------------------------------------

/// Accepts TCP connections on loopback and hands them to the stub.
async fn tcp_stub(behavior: Behavior) -> (MakerStub, u16) {
    let stub = MakerStub::start(behavior);
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("binds");
    let port = listener.local_addr().expect("bound").port();
    let acceptor = stub.acceptor();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            acceptor.accept(stream);
        }
    });
    (stub, port)
}

#[tokio::test]
async fn quote_over_direct_tcp_on_loopback() {
    let (stub, port) = tcp_stub(Behavior::default()).await;
    let plan = DialPlan {
        provider: Arc::new(DirectTcp::allowed(DirectAllowance::PeerLearnsUserAddress)),
        requirements: Vec::new(),
        address: format!("/ip4/127.0.0.1/tcp/{port}/p2p/{}", stub.peer_id)
            .parse()
            .expect("a multiaddr"),
        expected_peer: stub.peer_id,
        source: AddressSource::User,
        upgrade_timeout: None,
    };
    let mut client = MakerClient::connect(&plan, &NetworkIdentity::generate())
        .await
        .expect("connects over TCP");
    let received = client.quote().await.expect("a quote");
    assert_eq!(received.quote.price, common::PRICE);
    assert_eq!(stub.log().quote_requests, vec![b"null".to_vec()]);
}

/// A minimal SOCKS5 forwarder on loopback: no authentication, CONNECT to an
/// IPv4 literal, then a transparent pipe. It records the requested port.
async fn socks_forwarder() -> (
    std::net::SocketAddr,
    tokio::sync::mpsc::UnboundedReceiver<u16>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("binds");
    let address = listener.local_addr().expect("bound");
    let (seen, requests) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            let seen = seen.clone();
            tokio::spawn(async move {
                // As a Tor SOCKS port: user name and password when offered,
                // which the provider does by default for isolation.
                let mut greeting = [0u8; 3];
                client.read_exact(&mut greeting).await.ok()?;
                client.write_all(&[5, greeting[2]]).await.ok()?;
                if greeting[2] == 2 {
                    let mut head = [0u8; 2];
                    client.read_exact(&mut head).await.ok()?;
                    let mut user = vec![0u8; usize::from(head[1])];
                    client.read_exact(&mut user).await.ok()?;
                    let mut length = [0u8; 1];
                    client.read_exact(&mut length).await.ok()?;
                    let mut password = vec![0u8; usize::from(length[0])];
                    client.read_exact(&mut password).await.ok()?;
                    client.write_all(&[1, 0]).await.ok()?;
                }
                let mut request = [0u8; 10];
                client.read_exact(&mut request).await.ok()?;
                let port = u16::from_be_bytes([request[8], request[9]]);
                let _ = seen.send(port);
                let mut target = TcpStream::connect(("127.0.0.1", port)).await.ok()?;
                client
                    .write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0])
                    .await
                    .ok()?;
                tokio::io::copy_bidirectional(&mut client, &mut target)
                    .await
                    .ok()?;
                Some(())
            });
        }
    });
    (address, requests)
}

#[tokio::test]
async fn quote_through_a_socks5_proxy_on_loopback() {
    // No Tor here: a fake proxy on loopback stands in for the SOCKS port.
    let (stub, port) = tcp_stub(Behavior::default()).await;
    let (proxy, mut requests) = socks_forwarder().await;
    let provider = Socks5Provider::local_tor(proxy).expect("loopback");
    let plan = DialPlan {
        provider: Arc::new(provider),
        requirements: vec![
            Requirement::HideAddressFromPeer,
            Requirement::HidePeerFromOperator,
        ],
        address: format!("/ip4/127.0.0.1/tcp/{port}")
            .parse()
            .expect("a multiaddr"),
        expected_peer: stub.peer_id,
        source: AddressSource::User,
        upgrade_timeout: None,
    };
    let mut client = MakerClient::connect(&plan, &NetworkIdentity::generate())
        .await
        .expect("connects through the proxy");
    client.quote().await.expect("a quote");
    assert_eq!(requests.recv().await, Some(port));
}

// ---------------------------------------------------------------------------
// Deadlines, on tokio's paused clock
// ---------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn the_upgrade_deadline_is_ten_seconds_and_thirty_for_onion() {
    // NET-16: the peer accepts the byte stream and never speaks.
    let (stub, provider) = MakerStub::with_memory(
        Behavior {
            stall_upgrade: true,
            ..Behavior::default()
        },
        true,
    );
    let start = tokio::time::Instant::now();
    let error = MakerClient::connect(
        &plan(provider.clone(), stub.peer_id),
        &NetworkIdentity::generate(),
    )
    .await
    .unwrap_err();
    assert!(
        matches!(error, ConnectError::TimedOut(limit) if limit == Duration::from_secs(10)),
        "{error}"
    );
    elapsed_is(start, 10);

    let start = tokio::time::Instant::now();
    let onion = DialPlan {
        address: "/onion3/3xl2zfur4tpebogsrgn3l7l2illzkhwi3755jplmycmn4q77nxsrl6qd:9939"
            .parse()
            .expect("a multiaddr"),
        ..plan(provider.clone(), stub.peer_id)
    };
    let error = MakerClient::connect(&onion, &NetworkIdentity::generate())
        .await
        .unwrap_err();
    assert!(
        matches!(error, ConnectError::TimedOut(limit) if limit == Duration::from_secs(30)),
        "{error}"
    );
    elapsed_is(start, 30);
    assert_eq!(
        provider.targets()[1],
        "3xl2zfur4tpebogsrgn3l7l2illzkhwi3755jplmycmn4q77nxsrl6qd.onion:9939"
    );
}

#[tokio::test(start_paused = true)]
async fn an_idle_ping_stream_ends_and_frees_its_slot() {
    // NET-30: 5.0.4 peers ping every 15 s. A served ping stream that stays
    // silent for 60 s is closed, so it cannot hold a slot for ever.
    let (mut stub, client, _) = connected(Behavior::default()).await;
    let maker_side = stub.next_connection().await;
    let open_streams = |expected: usize| {
        let connection = client.connection();
        async move {
            for _ in 0..100 {
                if connection.open_streams() == expected {
                    return true;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            false
        }
    };
    // A ping every 15 s keeps the stream for as long as it goes on.
    let mut active = maker_side.open(PING_PROTOCOL_ID).await.expect("served");
    assert!(open_streams(1).await);
    for round in 0u8..8 {
        tokio::time::sleep(Duration::from_secs(15)).await;
        futures::AsyncWriteExt::write_all(&mut active, &[round; 32])
            .await
            .expect("writes");
        let mut echo = [0u8; 32];
        futures::AsyncReadExt::read_exact(&mut active, &mut echo)
            .await
            .expect("answered");
    }
    assert!(
        open_streams(1).await,
        "two minutes of pings keep the stream"
    );

    // A silent one is closed after the idle deadline.
    let _silent = maker_side.open(PING_PROTOCOL_ID).await.expect("served");
    assert!(open_streams(2).await);
    tokio::time::sleep(PING_IDLE_TIMEOUT.saturating_sub(Duration::from_secs(5))).await;
    assert!(open_streams(2).await, "still inside the deadline");
    tokio::time::sleep(Duration::from_secs(10)).await;
    drop(active);
    assert!(open_streams(0).await, "the silent stream was closed");
    assert!(client.connection().closed_reason().is_none());
}

#[tokio::test(start_paused = true)]
async fn requests_time_out_after_sixty_seconds() {
    // NET-56.
    let (_stub, mut client, _) = connected(Behavior {
        quote: QuoteBehavior::Hang,
        ..Behavior::default()
    })
    .await;
    let start = tokio::time::Instant::now();
    let error = client.quote().await.unwrap_err();
    assert!(
        matches!(
            error,
            StreamError::TimedOut {
                seconds: 60,
                clause: "NET-56",
                ..
            }
        ),
        "{error}"
    );
    assert!(error.is_retryable());
    elapsed_is(start, 60);
    // The abandoned stream gave its slot back.
    tokio::task::yield_now().await;
    assert_eq!(client.connection().open_streams(), 0);

    // FSM-59.
    let (_stub, mut client, _) = connected(Behavior {
        encsig: EncsigBehavior::Hang,
        ..Behavior::default()
    })
    .await;
    let start = tokio::time::Instant::now();
    let error = client
        .send_encrypted_signature(&encsig_request(&SwapId::from_bytes([1; 16])))
        .await
        .unwrap_err();
    assert!(
        matches!(
            error,
            StreamError::TimedOut {
                seconds: 60,
                clause: "FSM-59",
                ..
            }
        ),
        "{error}"
    );
    elapsed_is(start, 60);
}

#[tokio::test(start_paused = true)]
async fn the_setup_negotiation_has_one_hundred_and_twenty_seconds() {
    // SET-80.
    let mut wallet = TestWallet::new(Deciding::Commit);
    let (stub, mut client, _) = connected(Behavior {
        setup: SetupBehavior::HangAt(Step::Message1),
        ..Behavior::default()
    })
    .await;
    let taker = TestTaker::new(0x33, &quote_body("0.0"), 1_800_000_000);
    let start = tokio::time::Instant::now();
    let failure = client
        .setup(&taker.terms, &taker.secrets(), &mut wallet, &mut rng())
        .await
        .unwrap_err();
    assert!(
        matches!(
            &failure,
            SetupFailure::Stream(StreamError::TimedOut {
                seconds: 120,
                clause: "SET-80",
                ..
            })
        ),
        "{failure}"
    );
    assert!(failure.is_transient() && !failure.commit_was_sent());
    elapsed_is(start, 120);
    assert_eq!(wallet.funded, 0);
    assert!(stub.log().decisions.is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_undecided_taker_sends_abort_before_the_window_closes() {
    // SET-66: 180 s less the 30 s margin.
    let mut wallet = TestWallet::new(Deciding::Never);
    let (stub, mut client, _) = connected(Behavior::default()).await;
    let taker = TestTaker::new(0x34, &quote_body("0.0"), 1_800_000_000);
    let start = tokio::time::Instant::now();
    let failure = client
        .setup(&taker.terms, &taker.secrets(), &mut wallet, &mut rng())
        .await
        .unwrap_err();
    assert!(
        matches!(
            failure,
            SetupFailure::Aborted(AbortReason::DecisionWindowClosed)
        ),
        "{failure}"
    );
    elapsed_is(start, 150);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let log = stub.log();
    assert_eq!(log.decisions, vec![Decision::Abort]);
    assert!(log.committed_swaps.is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_missing_confirmation_is_given_sixty_seconds() {
    // SET-69.
    let mut wallet = TestWallet::new(Deciding::Commit);
    let (stub, mut client, _) = connected(Behavior {
        setup: SetupBehavior::HangAt(Step::Confirmation),
        ..Behavior::default()
    })
    .await;
    let taker = TestTaker::new(0x35, &quote_body("0.0"), 1_800_000_000);
    let start = tokio::time::Instant::now();
    let failure = client
        .setup(&taker.terms, &taker.secrets(), &mut wallet, &mut rng())
        .await
        .unwrap_err();
    assert!(
        matches!(&failure, SetupFailure::CommitUnconfirmed(_)),
        "{failure}"
    );
    assert!(failure.commit_was_sent());
    elapsed_is(start, 60);
    assert_eq!(stub.log().decisions, vec![Decision::Commit]);
}

#[tokio::test(start_paused = true)]
async fn a_silent_inbound_stream_is_dropped_after_ten_seconds() {
    // NET-17, NET-80: the maker opens a stream, sends the header and
    // proposes nothing.
    let (mut stub, mut client, _) = connected(Behavior {
        stream_limit: 16,
        ..Behavior::default()
    })
    .await;
    let maker_side = stub.next_connection().await;
    let _silent = maker_side
        .open_raw(b"\x13/multistream/1.0.0\n")
        .await
        .expect("opens");
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(client.connection().open_streams(), 1);
    tokio::time::sleep(Duration::from_secs(6)).await;
    assert_eq!(client.connection().open_streams(), 0);
    assert_eq!(client.connection().counters().inbound_refused(), 1);
    // Garbage on another stream fails only that stream.
    let _garbage = maker_side.open_raw(&[0xff; 64]).await.expect("opens");
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(client.connection().counters().inbound_refused(), 2);
    client.quote().await.expect("the connection is unaffected");
}
