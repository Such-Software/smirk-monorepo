//! The checks a setup attempt makes on its own terms, against the
//! in-process maker stub of `tests/common`: the age of the quote where the
//! setup opens and at `Commit` (NET-60 item 6, section 07 item 14), what
//! the decision hook is shown (RVW-15, FSM-78), the bound on the write of
//! `Commit`, and the maker endpoint for the swap record (RVW-16).
//!
//! SELF-CONSISTENCY ONLY, like `tests/loopback.rs`: the stub is written
//! from the same specification as the client.

mod common;

use std::{
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
    time::Duration,
};

use common::{quote_body, Behavior, Deciding, MakerStub, TestTaker, TestWallet, TokioClock, BTC};
use eigenswap_core::{
    params::{QUOTE_LIFETIME_SECS, SETUP_PROTOCOL_ID},
    setup::{RefundVariant, SetupRefusal},
    wire::setup::Decision,
};
use eigenswap_net::{
    client::{peer_identity, MakerClient},
    identity::NetworkIdentity,
    setup::{run_setup, AbortReason, SetupFailure, COMMIT_WRITE_TIMEOUT},
    target::AddressSource,
    transport::DialPlan,
};
use futures::{AsyncRead, AsyncWrite};
use rand_chacha::ChaCha20Rng;
use rand_core::SeedableRng;

/// The base of [`TokioClock`]: the time at which a test starts.
const NOW: u64 = 1_800_000_000;
const ADDRESS: &str = "/ip4/1.2.3.4/tcp/9939";

async fn connected(behavior: Behavior) -> (MakerStub, MakerClient, Arc<TokioClock>) {
    let (stub, provider) = MakerStub::with_memory(behavior, true);
    let plan = DialPlan {
        provider,
        requirements: Vec::new(),
        address: ADDRESS.parse().expect("a multiaddr"),
        expected_peer: stub.peer_id,
        source: AddressSource::Untrusted,
        upgrade_timeout: None,
    };
    let clock = TokioClock::new();
    let client = MakerClient::connect(&plan, &NetworkIdentity::generate())
        .await
        .expect("connects to the stub")
        .with_clock(clock.clone());
    (stub, client, clock)
}

fn rng() -> ChaCha20Rng {
    ChaCha20Rng::from_seed([0x5f; 32])
}

#[tokio::test(start_paused = true)]
async fn a_stale_quote_opens_no_setup_stream() {
    // NET-60 item 6: the check runs before the stream is opened.
    let (stub, mut client, _) = connected(Behavior::default()).await;
    let mut wallet = TestWallet::new(Deciding::Commit);
    for (age, fresh) in [
        (QUOTE_LIFETIME_SECS, false),
        (QUOTE_LIFETIME_SECS - 1, true),
    ] {
        let taker = TestTaker::new(0x41, &quote_body("0.0"), NOW - age);
        let outcome = client
            .setup(&taker.terms, &taker.secrets(), &mut wallet, &mut rng())
            .await;
        if fresh {
            outcome.expect("a quote of 179 s is used");
        } else {
            let failure = outcome.unwrap_err();
            assert!(
                matches!(failure, SetupFailure::Refused(SetupRefusal::QuoteExpired)),
                "{failure}"
            );
            assert!(!failure.commit_was_sent());
            // Nothing reached the maker and the wallet was never asked.
            let log = stub.log();
            assert!(log.setup_frames.is_empty() && log.decisions.is_empty());
            assert_eq!((wallet.funded, wallet.decided), (0, 0));
            assert_eq!(client.connection().open_streams(), 0);
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_quote_that_ages_out_before_commit_is_aborted() {
    // Section 07 item 14: fresh when the setup opened, 180 s old when the
    // user decided. `Abort` is sent in place of `Commit`.
    let (stub, mut client, _) = connected(Behavior::default()).await;
    let taker = TestTaker::new(0x42, &quote_body("0.0"), NOW - 100);
    let mut wallet = TestWallet::new(Deciding::Commit);
    wallet.decide_after = Some(Duration::from_secs(100));
    let failure = client
        .setup(&taker.terms, &taker.secrets(), &mut wallet, &mut rng())
        .await
        .unwrap_err();
    assert!(
        matches!(failure, SetupFailure::Aborted(AbortReason::QuoteExpired)),
        "{failure}"
    );
    assert!(!failure.commit_was_sent());
    tokio::task::yield_now().await;
    let log = stub.log();
    assert_eq!(log.decisions, vec![Decision::Abort]);
    assert!(log.committed_swaps.is_empty());

    // The same wait with a quote that is still young commits.
    let (stub, mut client, _) = connected(Behavior::default()).await;
    let taker = TestTaker::new(0x43, &quote_body("0.0"), NOW);
    client
        .setup(&taker.terms, &taker.secrets(), &mut wallet, &mut rng())
        .await
        .expect("committed");
    assert_eq!(stub.log().decisions, vec![Decision::Commit]);
}

#[tokio::test]
async fn the_decision_hook_is_shown_the_final_terms() {
    // RVW-15, FSM-78, FSM-82, SET-64.
    for (ratio, deposit, variant) in [
        ("0.0", 0, RefundVariant::Full),
        ("0.05", BTC / 20, RefundVariant::PartialWithReclaim),
    ] {
        let (_stub, mut client, _) = connected(Behavior {
            deposit,
            ..Behavior::default()
        })
        .await;
        let taker = TestTaker::new(0x44, &quote_body(ratio), NOW);
        let mut wallet = TestWallet::new(Deciding::Commit);
        let setup = client
            .setup(&taker.terms, &taker.secrets(), &mut wallet, &mut rng())
            .await
            .expect("committed");
        let shown = wallet.shown.expect("the wallet was asked to decide");
        let fees = setup.message1().fees();
        assert_eq!(shown.btc, BTC);
        assert_eq!(shown.deposit, deposit);
        assert_eq!(shown.refund_variant, variant);
        assert_eq!(
            shown.xmr_piconero,
            setup.message1().offered_xmr().piconero()
        );
        assert_eq!(shown.least_xmr_piconero, taker.terms.least_xmr());
        assert!(shown.xmr_piconero >= shown.least_xmr_piconero);
        assert_eq!(shown.lock_fee, setup.plan().lock().fee());
        assert_eq!(shown.redeem_path_fee, fees.redeem_fee);
        assert!(shown.refund_path_fee >= 2 * fees.base);
        assert_eq!(
            shown.refund_path_fee > shown.punish_path_fee,
            variant == RefundVariant::PartialWithReclaim
        );
        assert_eq!(
            shown.cooperative_redeem_at_risk,
            setup.message1().cooperative_redeem_at_risk()
        );
        assert_eq!(shown.quote_received_at_secs, NOW);
    }
}

#[tokio::test]
async fn the_client_names_the_maker_endpoint_for_the_record() {
    // RVW-16: the identity the connection authenticated as, the address
    // dialed and the provider, from the connection itself.
    let (stub, client, _) = connected(Behavior::default()).await;
    let endpoint = client.endpoint().expect("storable");
    assert_eq!(endpoint.peer(), &peer_identity(&stub.peer_id).expect("valid peer"));
    assert_eq!(endpoint.peer().as_bytes(), stub.peer_id.to_bytes());
    assert_eq!(endpoint.peer().to_string(), stub.peer_id.to_string());
    assert_eq!(endpoint.address(), ADDRESS);
    assert!(!endpoint.provider().is_empty());
    // Another peer has another identity.
    assert_ne!(
        endpoint.peer(),
        &peer_identity(&NetworkIdentity::generate().peer_id()).expect("valid peer")
    );
}

/// A stream that takes a number of flushed frames and then never accepts
/// another byte, like a peer whose window stays closed.
struct StallsAfter<S> {
    inner: S,
    frames_left: usize,
}

impl<S: AsyncRead + Unpin> AsyncRead for StallsAfter<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut [u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for StallsAfter<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        if self.frames_left == 0 {
            return Poll::Pending;
        }
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        let flushed = Pin::new(&mut self.inner).poll_flush(cx);
        if flushed.is_ready() {
            self.frames_left = self.frames_left.saturating_sub(1);
        }
        flushed
    }

    fn poll_close(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_close(cx)
    }
}

#[tokio::test(start_paused = true)]
async fn a_stalled_commit_write_ends_with_a_named_timeout() {
    // The four frames of the negotiation pass; the decision frame stalls.
    let (stub, client, clock) = connected(Behavior::default()).await;
    let taker = TestTaker::new(0x45, &quote_body("0.0"), NOW);
    let mut wallet = TestWallet::new(Deciding::Commit);
    let io = StallsAfter {
        inner: client
            .connection()
            .open(SETUP_PROTOCOL_ID)
            .await
            .expect("the setup stream"),
        frames_left: 4,
    };
    let start = tokio::time::Instant::now();
    let failure = run_setup(
        io,
        clock.as_ref(),
        &taker.terms,
        &taker.secrets(),
        &mut wallet,
        &mut rng(),
    )
    .await
    .unwrap_err();
    // SET-69: part of the frame may have left, so the identifier is spent.
    assert!(failure.commit_was_sent(), "{failure}");
    assert!(failure.to_string().contains("Commit"), "{failure}");
    let elapsed = start.elapsed();
    assert!(
        elapsed >= COMMIT_WRITE_TIMEOUT && elapsed < COMMIT_WRITE_TIMEOUT + Duration::from_secs(3),
        "the write of Commit must be bounded, took {elapsed:?}"
    );
    assert_eq!(wallet.decided, 1);
    assert!(stub.log().decisions.is_empty());
}
