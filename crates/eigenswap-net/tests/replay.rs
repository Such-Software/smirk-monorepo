//! Captured bytes of the reference maker and taker, replayed at the stream
//! level.
//!
//! The maker's side of each exchange is played back exactly as captured
//! (`tests/vectors/streams.json`, and the setup frames in
//! `../eigenswap-core/tests/vectors/happy_path`). The client's side must
//! accept those bytes and must emit the reference taker's bytes wherever
//! they are deterministic. This is evidence about the real peer's wire
//! format; it is not a live maker, so it says nothing about timing, about
//! what a maker does with our bytes, or about anything inside Noise.

mod common;

use std::sync::{Arc, Mutex};

use common::{hex, Behavior, MakerStub, MemoryProvider, TokioClock};
use eigenswap_core::{
    bitcoin::{fees::LocalFeeLimits, graph::TxKind, lock::OwnershipProof},
    crypto::dleq,
    keys::{BitcoinSecretKey, CrossCurveSecret, MoneroPublicShare, MoneroViewKey, SwapId},
    params::{
        NetworkProfile, SwapNetwork, COOPERATIVE_REDEEM_PROTOCOL_ID,
        ENCRYPTED_SIGNATURE_PROTOCOL_ID, QUOTE_PROTOCOL_ID, SETUP_PROTOCOL_ID,
        TRANSFER_PROOF_PROTOCOL_ID,
    },
    setup::{
        AcceptedQuote, FinalTerms, LockPlan, PriceLimit, RefundSignatures, SetupRefusal,
        SetupTerms, TakerSecrets, VerifiedMessage1, VerifiedMessage3,
    },
    wire::{
        frame::FrameReader,
        post_setup::CooperativeRedeemResponse,
        quote::{decode_quote, RefundPolicyKind},
        setup::{decode_message0, decode_message2, decode_message4, Decision, Envelope},
    },
};
use eigenswap_net::{
    client::MakerClient,
    identity::NetworkIdentity,
    limits::PING_PROTOCOL_ID,
    protocol::{self, StreamError, SERVED_PROTOCOLS},
    setup::{run_setup, HookRefusal, LockFunding, SetupHooks},
    target::AddressSource,
    transport::{ConnectError, DialPlan},
};
use futures::{AsyncReadExt, AsyncWriteExt};
use rand_chacha::ChaCha20Rng;
use rand_core::SeedableRng;
use serde_json::Value;
use tokio::io::DuplexStream;
use tokio_util::compat::{Compat, TokioAsyncReadCompatExt};

fn load(path: &str) -> Value {
    let full = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_slice(&std::fs::read(&full).unwrap_or_else(|error| panic!("{full}: {error}")))
        .unwrap_or_else(|error| panic!("{full}: {error}"))
}

fn streams() -> Value {
    load("tests/vectors/streams.json")
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key]
        .as_str()
        .unwrap_or_else(|| panic!("no text field {key}"))
}

fn bytes(value: &Value, key: &str) -> Vec<u8> {
    hex(text(value, key))
}

/// The captured stream of `protocol` opened by `opened_by`.
fn stream(protocol: &str, opened_by: &str) -> Value {
    streams()["streams"]
        .as_array()
        .expect("a list")
        .iter()
        .find(|entry| entry["protocol"] == protocol && entry["opened_by"] == opened_by)
        .unwrap_or_else(|| panic!("no captured {protocol} stream opened by the {opened_by}"))
        .clone()
}

fn pipe() -> (Compat<DuplexStream>, Compat<DuplexStream>) {
    let (near, far) = tokio::io::duplex(1 << 20);
    (near.compat(), far.compat())
}

/// Plays the maker on a stream the taker opened: checks nothing itself and
/// returns what the taker sent, split into negotiation and request.
fn play_maker(
    mut io: Compat<DuplexStream>,
    entry: &Value,
) -> tokio::task::JoinHandle<(Vec<u8>, Vec<u8>)> {
    let opener = bytes(entry, "opener_multistream_hex");
    let responder = bytes(entry, "responder_multistream_hex");
    let response = bytes(entry, "maker_hex");
    tokio::spawn(async move {
        let mut negotiation = vec![0u8; opener.len()];
        io.read_exact(&mut negotiation)
            .await
            .expect("the taker negotiates");
        io.write_all(&responder).await.expect("writes");
        io.flush().await.expect("flushes");
        let mut request = Vec::new();
        io.read_to_end(&mut request)
            .await
            .expect("the taker closes its side");
        io.write_all(&response).await.expect("writes");
        io.close().await.expect("closes");
        (negotiation, request)
    })
}

// ---------------------------------------------------------------------------
// Streams the taker opens
// ---------------------------------------------------------------------------

#[tokio::test]
async fn quote_stream_replays_byte_for_byte() {
    let entry = stream(QUOTE_PROTOCOL_ID, "taker");
    let (near, far) = pipe();
    let maker = play_maker(far, &entry);
    let mut io = protocol::negotiate_outbound(near, QUOTE_PROTOCOL_ID)
        .await
        .expect("the captured answer accepts the protocol");
    let quote = protocol::fetch_quote(&mut io, 1 << 20)
        .await
        .expect("a quote");
    let (negotiation, request) = maker.await.expect("joins");

    // NET-10, VEC-5: header and proposal, exactly as the reference taker.
    assert_eq!(negotiation, bytes(&entry, "opener_multistream_hex"));
    // NET-51, VEC-1.
    assert_eq!(request, bytes(&entry, "taker_hex"));
    assert_eq!(request, b"null");

    // NET-52, NET-53, NET-55: the capture ran while the maker's balance was
    // committed to the swap, so it carries the real price with zero bounds.
    assert_eq!(quote.price, 1_000_000);
    assert_eq!((quote.min_quantity, quote.max_quantity), (0, 0));
    assert_eq!(quote.refund_policy.kind, RefundPolicyKind::PartialRefund);
    assert!(quote.refund_policy.anti_spam_deposit_ratio.is_zero());
    assert_eq!(
        AcceptedQuote::check(&quote, 0).unwrap_err(),
        SetupRefusal::NoOffer
    );
    // NET-54: the proof's message is the maker's own peer ID.
    let proof = quote
        .reserve_proof
        .expect("the capture has a reserve proof");
    assert_eq!(
        proof.message,
        text(&streams()["connection"], "maker_peer_id")
    );
    // The same body through the codec directly.
    assert_eq!(
        decode_quote(&bytes(&entry, "maker_hex"), 1 << 20)
            .expect("decodes")
            .price,
        1_000_000
    );
}

#[tokio::test]
async fn encrypted_signature_stream_replays_byte_for_byte() {
    let entry = stream(ENCRYPTED_SIGNATURE_PROTOCOL_ID, "taker");
    let (near, far) = pipe();
    let maker = play_maker(far, &entry);
    let mut io = protocol::negotiate_outbound(near, ENCRYPTED_SIGNATURE_PROTOCOL_ID)
        .await
        .expect("accepted");
    // The reference taker's request is what the state machine would hand us.
    let request = bytes(&entry, "taker_hex");
    protocol::send_encrypted_signature(&mut io, &request)
        .await
        .expect("the captured acknowledgment is accepted");
    let (negotiation, sent) = maker.await.expect("joins");
    assert_eq!(negotiation, bytes(&entry, "opener_multistream_hex"));
    assert_eq!(sent, request);
    assert_eq!(bytes(&entry, "maker_hex"), [0x80]);
}

#[tokio::test]
async fn a_dropped_encrypted_signature_request_reads_as_an_empty_response() {
    // FSM-69 rule 3: in the punish scenario the maker left every request
    // unanswered. What the taker sees is a close without data.
    let dropped = &streams()["dropped_encrypted_signature_requests"];
    assert!(dropped["count"].as_u64().expect("a count") > 0);
    assert_eq!(dropped["responder_bytes"], serde_json::json!([0]));

    let mut entry = stream(ENCRYPTED_SIGNATURE_PROTOCOL_ID, "taker");
    entry["maker_hex"] = Value::String(String::new());
    let (near, far) = pipe();
    let maker = play_maker(far, &entry);
    let mut io = protocol::negotiate_outbound(near, ENCRYPTED_SIGNATURE_PROTOCOL_ID)
        .await
        .expect("accepted");
    let error = protocol::send_encrypted_signature(&mut io, &bytes(&entry, "taker_hex"))
        .await
        .unwrap_err();
    assert!(
        matches!(error, StreamError::EmptyResponse) && error.is_retryable(),
        "{error}"
    );
    maker.await.expect("joins");
}

#[tokio::test]
async fn cooperative_redeem_stream_replays_byte_for_byte() {
    let entry = stream(COOPERATIVE_REDEEM_PROTOCOL_ID, "taker");
    let (near, far) = pipe();
    let maker = play_maker(far, &entry);
    let mut io = protocol::negotiate_outbound(near, COOPERATIVE_REDEEM_PROTOCOL_ID)
        .await
        .expect("accepted");
    let request = bytes(&entry, "taker_hex");
    let response = protocol::request_cooperative_redeem(&mut io, &request)
        .await
        .expect("the captured response decodes");
    let (negotiation, sent) = maker.await.expect("joins");
    assert_eq!(negotiation, bytes(&entry, "opener_multistream_hex"));
    assert_eq!(sent, request);
    // VEC-18: `Fullfilled` with the swap identifier of the request.
    let CooperativeRedeemResponse::Fullfilled { swap_id, .. } = response else {
        panic!("the capture holds a fulfilled response");
    };
    assert_eq!(
        swap_id.as_bytes().as_slice(),
        &request[request.len() - 16..]
    );
}

// ---------------------------------------------------------------------------
// Streams the maker opens
// ---------------------------------------------------------------------------

/// Plays the maker on a stream it opened: sends its negotiation and request
/// and returns every byte the taker wrote.
fn play_opening_maker(
    mut io: Compat<DuplexStream>,
    negotiation: Vec<u8>,
    request: Vec<u8>,
) -> tokio::task::JoinHandle<Vec<u8>> {
    tokio::spawn(async move {
        io.write_all(&negotiation).await.expect("writes");
        io.write_all(&request).await.expect("writes");
        io.close().await.expect("closes its side");
        let mut answer = Vec::new();
        let _ = io.read_to_end(&mut answer).await;
        answer
    })
}

#[tokio::test]
async fn transfer_proof_stream_replays_byte_for_byte() {
    let entry = stream(TRANSFER_PROOF_PROTOCOL_ID, "maker");
    let (near, far) = pipe();
    let maker = play_opening_maker(
        far,
        bytes(&entry, "opener_multistream_hex"),
        bytes(&entry, "maker_hex"),
    );
    let (accepted, mut io) = protocol::negotiate_inbound(near, &SERVED_PROTOCOLS)
        .await
        .expect("a served protocol");
    assert_eq!(accepted, TRANSFER_PROOF_PROTOCOL_ID);
    let request = protocol::read_transfer_proof(&mut io)
        .await
        .expect("decodes");
    // VEC-18: the swap identifier is the one of the captured swap.
    let secrets =
        load("../eigenswap-core/tests/vectors/happy_path/crypto/setup_secrets_and_fees.json");
    assert_eq!(request.swap_id, captured_swap_id(&secrets));
    protocol::acknowledge(&mut io).await.expect("writes");
    drop(io);
    // The taker's negotiation answer and acknowledgment, as the reference's.
    let mut expected = bytes(&entry, "responder_multistream_hex");
    expected.extend_from_slice(&bytes(&entry, "taker_hex"));
    assert_eq!(maker.await.expect("joins"), expected);
}

#[tokio::test]
async fn ping_stream_replays_byte_for_byte() {
    let entry = stream(PING_PROTOCOL_ID, "maker");
    let (near, far) = pipe();
    let maker = play_opening_maker(
        far,
        bytes(&entry, "opener_multistream_hex"),
        bytes(&entry, "opener_payload_hex"),
    );
    let (accepted, mut io) = protocol::negotiate_inbound(near, &SERVED_PROTOCOLS)
        .await
        .expect("a served protocol");
    assert_eq!(accepted, PING_PROTOCOL_ID);
    protocol::serve_ping(&mut io)
        .await
        .expect("ends when the maker closes");
    drop(io);
    let mut expected = bytes(&entry, "responder_multistream_hex");
    expected.extend_from_slice(&bytes(&entry, "responder_payload_hex"));
    assert_eq!(maker.await.expect("joins"), expected);
}

#[tokio::test]
async fn identify_from_the_maker_is_answered_with_na() {
    // NET-24, NET-26: optional; this taker does not serve it. The reference
    // taker does, so here our bytes differ from the capture on purpose.
    let entry = stream("/ipfs/id/1.0.0", "maker");
    let (near, far) = pipe();
    let maker = play_opening_maker(far, bytes(&entry, "opener_multistream_hex"), Vec::new());
    assert!(protocol::negotiate_inbound(near, &SERVED_PROTOCOLS)
        .await
        .is_err());
    let mut expected = b"\x13/multistream/1.0.0\n".to_vec();
    expected.extend_from_slice(b"\x03na\n");
    assert_eq!(maker.await.expect("joins"), expected);
}

// ---------------------------------------------------------------------------
// The setup stream
// ---------------------------------------------------------------------------

fn hex_array<const N: usize>(value: &Value, key: &str) -> [u8; N] {
    bytes(value, key)
        .try_into()
        .unwrap_or_else(|_| panic!("{key} is not {N} bytes"))
}

fn event<'a>(file: &'a Value, kind: &str) -> &'a Value {
    file.as_array()
        .expect("a list")
        .iter()
        .find(|entry| entry["kind"] == kind)
        .unwrap_or_else(|| panic!("no {kind} event"))
}

fn captured_swap_id(secrets: &Value) -> SwapId {
    let uuid = text(event(secrets, "taker_secrets"), "swap_id").replace('-', "");
    SwapId::from_bytes(hex(&uuid).try_into().expect("16 bytes"))
}

/// A wallet that answers with the reference taker's lock transaction and
/// ownership proofs, taken from the captured Message2.
struct ReplayWallet {
    funding: LockFunding,
    proofs: Vec<OwnershipProof>,
}

impl SetupHooks for ReplayWallet {
    async fn fund_lock(
        &mut self,
        _terms: &SetupTerms,
        _verified: &VerifiedMessage1,
    ) -> Result<LockFunding, HookRefusal> {
        Ok(self.funding.clone())
    }

    async fn prove_ownership(
        &mut self,
        _plan: &LockPlan,
    ) -> Result<Vec<OwnershipProof>, HookRefusal> {
        Ok(self.proofs.clone())
    }

    async fn decide(
        &mut self,
        _plan: &LockPlan,
        _verified: &VerifiedMessage1,
        _signatures: &VerifiedMessage3,
        _final_terms: &FinalTerms,
    ) -> Decision {
        Decision::Commit
    }
}

#[tokio::test]
async fn setup_stream_replays_the_happy_path_capture() {
    let secrets =
        load("../eigenswap-core/tests/vectors/happy_path/crypto/setup_secrets_and_fees.json");
    let messages = load("../eigenswap-core/tests/vectors/happy_path/network/messages.json");
    let entry = stream(SETUP_PROTOCOL_ID, "taker");

    // The captured frames of the setup stream, in order, with their prefix.
    let mut frames: Vec<(bool, Vec<u8>)> = messages
        .as_array()
        .expect("a list")
        .iter()
        .filter(|message| message["protocol"] == SETUP_PROTOCOL_ID)
        .map(|message| {
            (
                message["order"].as_u64().expect("an order"),
                message["from"] == "taker",
                bytes(message, "hex"),
            )
        })
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .map(|(_, from_taker, frame)| (from_taker, frame))
        .collect();
    assert_eq!(
        frames
            .iter()
            .map(|(from_taker, _)| *from_taker)
            .collect::<Vec<_>>(),
        // VEC-6: request, response, Message0 to Message4, decision, confirmation.
        [true, false, true, false, true, false, true, true, false]
    );
    let payload = |frame: &[u8]| {
        let mut reader = FrameReader::new();
        reader.push(frame).expect("fits");
        reader.next_frame().expect("well formed").expect("complete")
    };
    let captured_taker: Vec<Vec<u8>> = frames
        .iter()
        .filter(|(from_taker, _)| *from_taker)
        .map(|(_, frame)| payload(frame))
        .collect();

    // The taker of the capture: its keys, terms and wallet answers.
    let taker = event(&secrets, "taker_secrets");
    let bitcoin = BitcoinSecretKey::from_be_bytes(hex_array(taker, "b")).expect("valid");
    let spend_share = CrossCurveSecret::from_le_bytes(hex_array(taker, "s_b_le")).expect("valid");
    let view_share = MoneroViewKey::from_canonical_bytes(hex_array(taker, "v_b")).expect("valid");
    let secrets_of_taker = TakerSecrets {
        bitcoin: &bitcoin,
        spend_share: &spend_share,
        view_share: &view_share,
    };
    // VEC, section "Scenarios captured": this scenario ran with 180, 50, 5.
    let profile = NetworkProfile {
        cancel_timelock: 180,
        punish_timelock: 50,
        reclaim_timelock: 5,
        ..SwapNetwork::Regtest.profile()
    };
    let btc: u64 = text(taker, "btc_sat").parse().expect("a number");
    let quote = br#"{"price":1000000,"min_quantity":20000,"max_quantity":5000000,"refund_policy":{"type":"PartialRefund","content":{"anti_spam_deposit_ratio":0.0}}}"#;
    let clock = TokioClock::new();
    let terms = SetupTerms::new(
        profile,
        common::reserved(captured_swap_id(&secrets)),
        btc,
        text(taker, "refund_address"),
        AcceptedQuote::check(&decode_quote(quote, 4096).expect("decodes"), 1_800_000_000)
            .expect("an offer"),
        // The captured swap ran at the quoted price.
        PriceLimit::MaxPriceSatPerXmr(1_000_000),
        5,
        LocalFeeLimits::from_estimate_per_kvb(8_000, btc).expect("fits"),
    )
    .expect("valid terms");
    let Envelope::Ok(message2) = decode_message2(&captured_taker[2]).expect("decodes") else {
        panic!("the captured Message2 is not an error");
    };
    let mut wallet = ReplayWallet {
        funding: LockFunding {
            unsigned_lock: message2.unsigned_tx,
            prevouts: message2
                .witness_utxos
                .into_iter()
                .map(|utxo| utxo.expect("present"))
                .collect(),
        },
        proofs: message2.proofs,
    };

    // The maker: the captured negotiation answer, then its captured frames,
    // each written when the taker's frame before it has arrived.
    let (near, mut far) = pipe();
    let opener = bytes(&entry, "opener_multistream_hex");
    let responder = bytes(&entry, "responder_multistream_hex");
    frames.reverse();
    let maker = tokio::spawn(async move {
        let mut negotiation = vec![0u8; opener.len()];
        far.read_exact(&mut negotiation)
            .await
            .expect("the taker negotiates");
        far.write_all(&responder).await.expect("writes");
        far.flush().await.expect("flushes");
        let mut reader = FrameReader::new();
        let mut seen = Vec::new();
        let mut chunk = [0u8; 16 * 1024];
        while let Some((from_taker, frame)) = frames.pop() {
            if from_taker {
                let payload = loop {
                    if let Some(payload) = reader.next_frame().expect("a well-formed frame") {
                        break payload;
                    }
                    let read = far.read(&mut chunk).await.expect("reads");
                    assert!(read > 0, "the taker closed before frame {}", seen.len());
                    reader.push(&chunk[..read]).expect("fits");
                };
                seen.push(payload);
            } else {
                far.write_all(&frame).await.expect("writes");
                far.flush().await.expect("flushes");
            }
        }
        (negotiation, seen)
    });

    let io = protocol::negotiate_outbound(near, SETUP_PROTOCOL_ID)
        .await
        .expect("accepted");
    let setup = run_setup(
        io,
        clock.as_ref(),
        &terms,
        &secrets_of_taker,
        &mut wallet,
        &mut ChaCha20Rng::from_seed([0x11; 32]),
    )
    .await
    .unwrap_or_else(|failure| panic!("the captured maker frames were refused: {failure}"));
    let (negotiation, ours) = maker.await.expect("joins");

    assert_eq!(negotiation, bytes(&entry, "opener_multistream_hex"));
    assert_eq!(ours.len(), 5);
    // Spot price request: byte for byte (SET-18).
    assert_eq!(ours[0], captured_taker[0]);
    // Message0: every field but the proof, whose randomness is fresh; our
    // proof verifies for the same public shares (SET-24, XMR-44).
    let message0 = |payload: &[u8]| match decode_message0(payload).expect("decodes") {
        Envelope::Ok(message0) => message0,
        Envelope::Err(error) => panic!("an error in place of Message0: {error:?}"),
    };
    let (mine, theirs) = (message0(&ours[1]), message0(&captured_taker[1]));
    assert_eq!(mine.swap_id, theirs.swap_id);
    assert_eq!(mine.b, theirs.b);
    assert_eq!(mine.s_b_monero, theirs.s_b_monero);
    assert_eq!(mine.s_b_bitcoin, theirs.s_b_bitcoin);
    assert_eq!(*mine.v_b.to_bytes(), *theirs.v_b.to_bytes());
    assert_eq!(mine.refund_address, theirs.refund_address);
    for message in [&mine, &theirs] {
        dleq::verify(
            &message.dleq_proof_s_b,
            &message.s_b_bitcoin,
            &MoneroPublicShare::from_bytes(message.s_b_monero).expect("a point"),
        )
        .expect("the proof verifies");
    }
    // Message2: byte for byte (SET-40 to SET-46).
    assert_eq!(ours[2], captured_taker[2]);
    // Message4: the same shape, and every signature of ours verifies on the
    // template it is for. The bytes differ from the reference's only by the
    // nonce of plain signatures (XMR-56, optional to match).
    let message4 = |payload: &[u8]| match decode_message4(payload).expect("decodes") {
        Envelope::Ok(message4) => message4,
        Envelope::Err(error) => panic!("an error in place of Message4: {error:?}"),
    };
    let (mine, theirs) = (message4(&ours[3]), message4(&captured_taker[3]));
    let graph = setup.plan().graph();
    let taker_key = bitcoin.public_key();
    for (kind, mine, theirs) in [
        (
            TxKind::Punish,
            Some(&mine.tx_punish_sig),
            Some(&theirs.tx_punish_sig),
        ),
        (
            TxKind::Cancel,
            Some(&mine.tx_cancel_sig),
            Some(&theirs.tx_cancel_sig),
        ),
        (
            TxKind::EarlyRefund,
            Some(&mine.tx_early_refund_sig),
            Some(&theirs.tx_early_refund_sig),
        ),
        (
            TxKind::Reclaim,
            mine.tx_reclaim_sig.as_ref(),
            theirs.tx_reclaim_sig.as_ref(),
        ),
        (
            TxKind::Withhold,
            mine.tx_withhold_sig.as_ref(),
            theirs.tx_withhold_sig.as_ref(),
        ),
        (
            TxKind::Mercy,
            mine.tx_mercy_sig.as_ref(),
            theirs.tx_mercy_sig.as_ref(),
        ),
    ] {
        assert_eq!(mine.is_some(), theirs.is_some(), "{kind:?} presence");
        for signature in [mine, theirs].into_iter().flatten() {
            assert!(
                graph.verify(kind, &taker_key, signature).expect("exists"),
                "{kind:?}"
            );
        }
    }
    // The decision: byte for byte (SET-63).
    assert_eq!(ours[4], captured_taker[4]);

    // What the real maker signed is a full refund path for a zero deposit.
    assert!(matches!(
        setup.message3().refund(),
        RefundSignatures::Full { .. }
    ));
    assert_eq!(setup.message1().deposit(), 0);
}

// ---------------------------------------------------------------------------
// Below the streams: what is visible on the raw byte stream
// ---------------------------------------------------------------------------

/// The bytes one side wrote on the raw stream.
type Recorded = Arc<Mutex<Vec<u8>>>;

/// Sits between the client and the stub and records each direction.
fn tap(
    mut incoming: tokio::sync::mpsc::UnboundedReceiver<DuplexStream>,
    stub: &MakerStub,
) -> (Recorded, Recorded) {
    let from_taker = Arc::new(Mutex::new(Vec::new()));
    let from_maker = Arc::new(Mutex::new(Vec::new()));
    let acceptor = stub.acceptor();
    let (taker_log, maker_log) = (Arc::clone(&from_taker), Arc::clone(&from_maker));
    tokio::spawn(async move {
        let Some(client_side) = incoming.recv().await else {
            return;
        };
        let (stub_side, stub_end) = tokio::io::duplex(256 * 1024);
        acceptor.accept(stub_end);
        let (mut client_read, mut client_write) = tokio::io::split(client_side);
        let (mut stub_read, mut stub_write) = tokio::io::split(stub_side);
        let copy = |log: Arc<Mutex<Vec<u8>>>| {
            move |chunk: &[u8]| log.lock().expect("not poisoned").extend_from_slice(chunk)
        };
        let (record_taker, record_maker) = (copy(taker_log), copy(maker_log));
        let up = async {
            let mut chunk = [0u8; 4096];
            while let Ok(read) = tokio::io::AsyncReadExt::read(&mut client_read, &mut chunk).await {
                if read == 0
                    || tokio::io::AsyncWriteExt::write_all(&mut stub_write, &chunk[..read])
                        .await
                        .is_err()
                {
                    break;
                }
                record_taker(&chunk[..read]);
            }
        };
        let down = async {
            let mut chunk = [0u8; 4096];
            while let Ok(read) = tokio::io::AsyncReadExt::read(&mut stub_read, &mut chunk).await {
                if read == 0
                    || tokio::io::AsyncWriteExt::write_all(&mut client_write, &chunk[..read])
                        .await
                        .is_err()
                {
                    break;
                }
                record_maker(&chunk[..read]);
            }
        };
        tokio::join!(up, down);
    });
    (from_taker, from_maker)
}

/// Splits a raw byte stream after the `/noise` negotiation into the lengths
/// of its Noise frames (NET-11: two-byte big-endian length, then the body).
fn noise_frame_lengths(mut raw: &[u8]) -> Vec<usize> {
    let mut lengths = Vec::new();
    while raw.len() >= 2 {
        let length = usize::from(u16::from_be_bytes([raw[0], raw[1]]));
        if raw.len() < 2 + length {
            break;
        }
        lengths.push(length);
        raw = &raw[2 + length..];
    }
    lengths
}

#[tokio::test]
async fn the_connection_upgrade_matches_the_capture_where_it_is_visible() {
    let vectors = streams();
    let connection = &vectors["connection"];
    let security = &connection["security"];
    let (provider, incoming) = MemoryProvider::new(true);
    let stub = MakerStub::start(Behavior::default());
    let (from_taker, from_maker) = tap(incoming, &stub);

    let plan = DialPlan {
        provider,
        requirements: Vec::new(),
        address: "/ip4/1.2.3.4/tcp/9939".parse().expect("a multiaddr"),
        expected_peer: stub.peer_id,
        source: AddressSource::Untrusted,
        upgrade_timeout: None,
    };
    let mut client = MakerClient::connect(&plan, &NetworkIdentity::generate())
        .await
        .expect("connects");
    client.quote().await.expect("the tapped connection works");

    let taker_bytes = from_taker.lock().expect("not poisoned").clone();
    let maker_bytes = from_maker.lock().expect("not poisoned").clone();
    // NET-10, NET-11: the dialer's first bytes are the header and `/noise`,
    // exactly what the reference taker sent.
    let negotiation = bytes(security, "dialer_hex");
    assert_eq!(&taker_bytes[..negotiation.len()], negotiation.as_slice());
    // The stub is rust-libp2p too, so this half only shows the stub is sane.
    let answer = bytes(security, "listener_hex");
    assert_eq!(&maker_bytes[..answer.len()], answer.as_slice());

    // NET-11, NET-12: the handshake messages and the encrypted Yamux
    // negotiation have the sizes the reference peers produced. Message 3 at
    // 168 bytes means an Ed25519 identity key, its signature and no
    // extensions.
    let captured = |side: &str| -> Vec<usize> {
        connection["noise_handshake_frames"]
            .as_array()
            .expect("a list")
            .iter()
            .filter(|frame| frame["from"] == side)
            .map(|frame| {
                usize::try_from(frame["length"].as_u64().expect("a length")).expect("fits")
            })
            .collect()
    };
    let ours = noise_frame_lengths(&taker_bytes[negotiation.len()..]);
    assert_eq!(&ours[..3], captured("taker").as_slice());
    assert_eq!(captured("taker"), [32, 168, 50]);
    let theirs = noise_frame_lengths(&maker_bytes[answer.len()..]);
    assert_eq!(&theirs[..3], captured("maker").as_slice());
    // NET-13: no frame of ours exceeds 65535 bytes (the prefix cannot say
    // more) and none carries more than the 64511 plaintext bytes plus tag.
    assert!(ours.iter().all(|length| *length <= 64_511 + 16));
}

#[tokio::test]
async fn a_peer_that_stops_after_the_negotiation_is_an_upgrade_failure() {
    // The captured listener bytes for `/noise`, then silence and a close:
    // the client must fail the connection, not hang and not hand it out.
    let security = streams()["connection"]["security"].clone();
    let (provider, mut incoming) = MemoryProvider::new(true);
    let script = tokio::spawn(async move {
        let mut io = incoming.recv().await.expect("a dial").compat();
        let expected = bytes(&security, "dialer_hex");
        let mut seen = vec![0u8; expected.len()];
        io.read_exact(&mut seen).await.expect("reads");
        io.write_all(&bytes(&security, "listener_hex"))
            .await
            .expect("writes");
        io.flush().await.expect("flushes");
        // The first Noise message: 32 bytes, an ephemeral key and an empty
        // payload (NET-11).
        let mut first = [0u8; 34];
        io.read_exact(&mut first).await.expect("reads");
        (seen == expected, first[0], first[1])
    });
    let plan = DialPlan {
        provider,
        requirements: Vec::new(),
        address: "/ip4/1.2.3.4/tcp/9939".parse().expect("a multiaddr"),
        expected_peer: NetworkIdentity::generate().peer_id(),
        source: AddressSource::Untrusted,
        upgrade_timeout: None,
    };
    let error = MakerClient::connect(&plan, &NetworkIdentity::generate())
        .await
        .unwrap_err();
    assert!(matches!(error, ConnectError::Upgrade(_)), "{error}");
    assert_eq!(script.await.expect("joins"), (true, 0x00, 0x20));
}
