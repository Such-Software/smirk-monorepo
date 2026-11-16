//! Test support: an in-process maker stub, an in-memory stream provider and
//! a throwaway taker wallet.
//!
//! THE STUB IS NOT A MAKER. It is written from the [maker-observed] clauses
//! of the same specification the client is written from, with the same
//! codecs. A test that passes against it shows that the client and the
//! specification as we read it agree with each other: self-consistency. It
//! says nothing about a real 5.0.4 maker. Only the replay tests
//! (`tests/replay.rs`), which play captured maker bytes, and a run against
//! the reference maker carry evidence about the real peer.
#![allow(dead_code, clippy::missing_panics_doc)]

use std::{
    collections::VecDeque,
    future::poll_fn,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex, OnceLock,
    },
    task::Poll,
    time::Duration,
};

use ecdsa_fun::{
    adaptor::{Adaptor, HashTranscript},
    nonce::Deterministic,
    ECDSA,
};
use eigenswap_core::{
    bitcoin::{
        fees::{FeeSchedule, LocalFeeLimits},
        graph::{GraphParams, TransactionGraph, TxKind},
        lock::OwnershipProof,
        script::{ScriptPubkey, SharedScript},
        tx::{OutPoint, Transaction, TxIn, TxOut, Txid},
    },
    crypto::{
        adaptor::EncryptedSignature,
        dleq::{self, CrossCurveProof},
        ecdsa::Signature,
    },
    keys::{
        BitcoinSecretKey, CrossCurveSecret, MoneroPublicShare, MoneroViewKey, SecpPublicKey, SwapId,
    },
    params::{
        NetworkProfile, SwapNetwork, COOPERATIVE_REDEEM_PROTOCOL_ID,
        ENCRYPTED_SIGNATURE_PROTOCOL_ID, QUOTE_PROTOCOL_ID, SETUP_PROTOCOL_ID,
    },
    setup::{
        AcceptedQuote, FinalTerms, LockPlan, PriceLimit, RegistryAnswer, ReservedSwapId,
        SetupTerms, SwapIdRegistry, TakerSecrets, VerifiedMessage1, VerifiedMessage3,
    },
    wire::{
        frame::{encode_frame, FrameReader},
        post_setup::{
            decode_encrypted_signature_request, encode_cooperative_redeem_response,
            encode_transfer_proof_request, CooperativeRedeemResponse, RejectReason, TransferProof,
            TransferProofRequest,
        },
        quote::decode_quote,
        setup::{
            decode_decision, decode_message0, decode_message2, decode_message4,
            decode_spot_price_request, encode_message1, encode_message3,
            encode_persistence_confirmation, encode_setup_error_envelope,
            encode_spot_price_response, Decision, Envelope, Message1, Message3, SetupError,
            SpotPriceResponse,
        },
    },
};
use eigenswap_net::{
    limits::PING_PROTOCOL_ID,
    protocol,
    provider::{
        BoxFuture, ByteStream, DialError, Disclosure, OperatorLearns, PeerLearns, ProviderStatus,
        Requirement, StreamProvider,
    },
    setup::{Clock, HookRefusal, LockFunding, SetupHooks},
    target::DialTarget,
};
use futures::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use libp2p_core::{
    muxing::{StreamMuxerBox, StreamMuxerExt, SubstreamBox},
    upgrade::InboundConnectionUpgrade,
};
use libp2p_identity::{Keypair, PeerId};
use multistream_select::{listener_select_proto, Negotiated};
use rand_chacha::ChaCha20Rng;
use rand_core::SeedableRng;
use ripemd::Ripemd160;
use sha2::{Digest, Sha256};
use tokio::{
    io::DuplexStream,
    sync::{mpsc, oneshot},
};
use tokio_util::compat::TokioAsyncReadCompatExt;

// ---------------------------------------------------------------------------
// Swap parameters shared by the stub and the test taker
// ---------------------------------------------------------------------------

/// Satoshis per XMR in the stub's quote.
pub const PRICE: u64 = 1_000_000;
/// The swap amount in satoshis.
pub const BTC: u64 = 1_000_000;
/// The maker's fee rate in sat per kvB and its redeem multiplier.
pub const FEE_RATE: u64 = 8_000;
pub const REDEEM_MULTIPLIER: u64 = 250;
/// Regtest addresses taken from the capture; nobody holds funds there.
pub const REFUND_ADDRESS: &str = "bcrt1qmv8f3d3r5z8tzjjwas6njsqyqy653tk98w998x";
pub const MAKER_ADDRESS: &str = "bcrt1qe84lvv02dr7p5kfuft7yhp4ecmfhj569sx8dvs";

pub fn profile() -> NetworkProfile {
    SwapNetwork::Regtest.profile()
}

/// The quote body a maker with this deposit ratio sends (NET-52, NET-53).
pub fn quote_body(ratio: &str) -> Vec<u8> {
    format!(
        r#"{{"price":{PRICE},"min_quantity":20000,"max_quantity":5000000,"refund_policy":{{"type":"PartialRefund","content":{{"anti_spam_deposit_ratio":{ratio}}}}}}}"#
    )
    .into_bytes()
}

// ---------------------------------------------------------------------------
// A clock that follows tokio's (pausable) time
// ---------------------------------------------------------------------------

/// Seconds since an arbitrary base, advancing with tokio's clock, so that
/// tests under `start_paused` see the recorded times move with the timers.
#[derive(Debug)]
pub struct TokioClock {
    started: tokio::time::Instant,
    base_secs: u64,
}

impl TokioClock {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            started: tokio::time::Instant::now(),
            base_secs: 1_800_000_000,
        })
    }
}

impl Clock for TokioClock {
    fn now_secs(&self) -> u64 {
        self.base_secs + self.started.elapsed().as_secs()
    }
}

// ---------------------------------------------------------------------------
// In-memory provider
// ---------------------------------------------------------------------------

/// A provider whose streams are in-process pipes to whoever holds the
/// receiving end. It ignores the target, counts its dials, and claims the
/// requirements it is told to claim.
pub struct MemoryProvider {
    accept: mpsc::UnboundedSender<DuplexStream>,
    hides_address: bool,
    dials: AtomicUsize,
    targets: Mutex<Vec<String>>,
}

impl MemoryProvider {
    pub fn new(hides_address: bool) -> (Arc<Self>, mpsc::UnboundedReceiver<DuplexStream>) {
        let (accept, incoming) = mpsc::unbounded_channel();
        (
            Arc::new(Self {
                accept,
                hides_address,
                dials: AtomicUsize::new(0),
                targets: Mutex::new(Vec::new()),
            }),
            incoming,
        )
    }

    pub fn dials(&self) -> usize {
        self.dials.load(Ordering::SeqCst)
    }

    pub fn targets(&self) -> Vec<String> {
        self.targets.lock().expect("not poisoned").clone()
    }
}

impl StreamProvider for MemoryProvider {
    fn id(&self) -> &'static str {
        "memory"
    }

    fn disclosure(&self) -> Disclosure {
        Disclosure {
            peer_learns: if self.hides_address {
                PeerLearns::AnonymizingCircuit
            } else {
                PeerLearns::UserAddress
            },
            operator_learns: OperatorLearns::NoOperator,
            summary: "In-process pipe for tests.",
        }
    }

    fn satisfies(&self, requirements: &[Requirement]) -> bool {
        self.hides_address || requirements.is_empty()
    }

    fn status(&self) -> BoxFuture<'_, ProviderStatus> {
        Box::pin(async { ProviderStatus::Ready })
    }

    fn dial(&self, target: DialTarget) -> BoxFuture<'_, Result<ByteStream, DialError>> {
        Box::pin(async move {
            self.dials.fetch_add(1, Ordering::SeqCst);
            self.targets
                .lock()
                .expect("not poisoned")
                .push(target.to_string());
            let (near, far) = tokio::io::duplex(256 * 1024);
            self.accept.send(far).map_err(|_| {
                DialError::Io(std::io::Error::new(
                    std::io::ErrorKind::ConnectionRefused,
                    "nobody is listening on the in-memory provider",
                ))
            })?;
            Ok(Box::new(near) as ByteStream)
        })
    }
}

// ---------------------------------------------------------------------------
// The maker stub
// ---------------------------------------------------------------------------

/// A step of the setup stream at which the stub can misbehave.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    SpotPrice,
    Message1,
    Message3,
    Confirmation,
}

#[derive(Clone, Debug)]
pub enum QuoteBehavior {
    /// Answer with this body.
    Body(Vec<u8>),
    /// Close without writing (NET-56: a replaced request).
    Empty,
    /// Read the request and never answer.
    Hang,
    /// Refuse the protocol with `na`.
    Unsupported,
}

#[derive(Clone, Debug)]
pub enum SetupBehavior {
    /// The handshake of an honest maker.
    Honest,
    /// Send this error in place of the message of that step (SET-7).
    ErrorAt(Step, SetupError),
    /// Never send the message of that step.
    HangAt(Step),
    /// Close the stream in place of the message of that step.
    CloseAt(Step),
    /// Announce a frame larger than the limit at that step (SET-5).
    OversizeAt(Step),
    /// Refuse the protocol with `na` (NET-75).
    Unsupported,
}

#[derive(Clone, Copy, Debug)]
pub enum EncsigBehavior {
    Acknowledge,
    /// FSM-69 rule 3: close without a response.
    Drop,
    Hang,
}

/// What the stub does. One value per stub; tests build the one they need.
#[derive(Clone, Debug)]
pub struct Behavior {
    pub quote: QuoteBehavior,
    pub setup: SetupBehavior,
    pub encsig: EncsigBehavior,
    pub cooperative_redeem: Option<RejectReason>,
    /// The anti-spam deposit the stub asks for in Message1.
    pub deposit: u64,
    /// The stub's Yamux stream limit. A 5.0.4 maker runs with 5 (NET-14).
    pub stream_limit: usize,
    /// Accept the byte stream and never speak (for the upgrade deadline).
    pub stall_upgrade: bool,
    /// Send a Message1 whose cross-curve proof is for another key.
    pub wrong_proof: bool,
    /// The stub's keys. Replaced by tests that replay captured data.
    pub keys: fn() -> &'static MakerKeys,
    /// The Monero lock transaction named in a cooperative redeem answer.
    pub lock_txid: [u8; 32],
    /// Answer a cooperative redeem with this share in place of the real one.
    pub wrong_share: Option<[u8; 32]>,
}

impl Default for Behavior {
    fn default() -> Self {
        Self {
            quote: QuoteBehavior::Body(quote_body("0.0")),
            setup: SetupBehavior::Honest,
            encsig: EncsigBehavior::Acknowledge,
            cooperative_redeem: None,
            deposit: 0,
            stream_limit: 5,
            stall_upgrade: false,
            wrong_proof: false,
            keys: maker_keys,
            lock_txid: [0x47; 32],
            wrong_share: None,
        }
    }
}

/// What the stub saw, for assertions.
#[derive(Clone, Debug, Default)]
pub struct StubLog {
    pub quote_requests: Vec<Vec<u8>>,
    pub setup_frames: Vec<Vec<u8>>,
    pub decisions: Vec<Decision>,
    pub setup_errors_received: Vec<SetupError>,
    pub encsig_requests: Vec<Vec<u8>>,
    pub redeem_requests: Vec<Vec<u8>>,
    pub taker_peers: Vec<PeerId>,
    pub committed_swaps: Vec<SwapId>,
}

/// The stub's long-term keys. The cross-curve proof is made once.
pub struct MakerKeys {
    pub bitcoin: BitcoinSecretKey,
    pub spend_share: CrossCurveSecret,
    pub view_share: MoneroViewKey,
    pub proof: CrossCurveProof,
}

pub fn maker_keys() -> &'static MakerKeys {
    static KEYS: OnceLock<MakerKeys> = OnceLock::new();
    KEYS.get_or_init(|| {
        let mut rng = ChaCha20Rng::from_seed([0xa1; 32]);
        let spend_share = CrossCurveSecret::random(&mut rng);
        let proof = dleq::prove(&spend_share, &mut rng);
        MakerKeys {
            bitcoin: BitcoinSecretKey::random(&mut rng),
            view_share: MoneroViewKey::random(&mut rng),
            spend_share,
            proof,
        }
    })
}

/// An adaptor signature by `signer` under `encryption_key`, made with the
/// pinned library directly: the stub is outside `eigenswap-core`, whose own
/// signer is deliberately crate-private (BTC-9).
pub fn adaptor_sign(
    signer: &BitcoinSecretKey,
    encryption_key: &SecpPublicKey,
    digest: &[u8; 32],
) -> EncryptedSignature {
    let scheme = Adaptor::<HashTranscript<Sha256, ChaCha20Rng>, Deterministic<Sha256>>::default();
    let secret =
        secp256kfun::Scalar::<secp256kfun::marker::Secret, secp256kfun::marker::Zero>::from_bytes(
            *signer.to_be_bytes(),
        )
        .and_then(secp256kfun::Scalar::non_zero)
        .expect("a valid secret key");
    let signature = scheme.encrypted_sign(&secret, &encryption_key.point(), digest);
    let bytes: [u8; 162] = bincode::serialize(&signature)
        .expect("serializes")
        .try_into()
        .expect("162 bytes");
    EncryptedSignature::from_bytes(bytes).expect("a valid adaptor signature")
}

/// A plain ECDSA signature made with the pinned library, low `s`.
pub fn ecdsa_sign(signer: &BitcoinSecretKey, digest: &[u8; 32]) -> Signature {
    let secret =
        secp256kfun::Scalar::<secp256kfun::marker::Secret, secp256kfun::marker::Zero>::from_bytes(
            *signer.to_be_bytes(),
        )
        .and_then(secp256kfun::Scalar::non_zero)
        .expect("a valid secret key");
    let signature = ECDSA::<Deterministic<Sha256>>::default().sign(&secret, digest);
    Signature::from_bytes(signature.to_bytes())
        .expect("a valid signature")
        .normalized()
}

type OpenReply = oneshot::Sender<Result<SubstreamBox, String>>;

/// The stub's side of one connection, for tests that make the maker act.
#[derive(Clone)]
pub struct StubConnection {
    pub taker: PeerId,
    open: mpsc::UnboundedSender<OpenReply>,
    closed: Arc<Mutex<Option<String>>>,
    close: mpsc::UnboundedSender<()>,
}

impl StubConnection {
    /// Opens a stream towards the taker and negotiates `protocol`.
    pub async fn open(&self, protocol: &'static str) -> Result<Negotiated<SubstreamBox>, String> {
        let (reply, opened) = oneshot::channel();
        self.open
            .send(reply)
            .map_err(|_| "stub connection is gone".to_owned())?;
        let io = opened
            .await
            .map_err(|_| "stub connection is gone".to_owned())??;
        protocol::negotiate_outbound(io, protocol)
            .await
            .map_err(|error| error.to_string())
    }

    /// Opens a stream and writes `bytes` on it without negotiating.
    pub async fn open_raw(&self, bytes: &[u8]) -> Result<SubstreamBox, String> {
        let (reply, opened) = oneshot::channel();
        self.open
            .send(reply)
            .map_err(|_| "stub connection is gone".to_owned())?;
        let mut io = opened
            .await
            .map_err(|_| "stub connection is gone".to_owned())??;
        io.write_all(bytes)
            .await
            .map_err(|error| error.to_string())?;
        io.flush().await.map_err(|error| error.to_string())?;
        Ok(io)
    }

    /// Sends a transfer proof request the way a maker does (FSM-61) and
    /// returns what the taker answered; empty when it closed without one.
    pub async fn push_transfer_proof(
        &self,
        request: &TransferProofRequest,
    ) -> Result<Vec<u8>, String> {
        let mut io = self
            .open(eigenswap_core::params::TRANSFER_PROOF_PROTOCOL_ID)
            .await?;
        io.write_all(&encode_transfer_proof_request(request))
            .await
            .map_err(|error| error.to_string())?;
        io.close().await.map_err(|error| error.to_string())?;
        let mut response = Vec::new();
        // A reset stream reads as an error: the taker did not acknowledge.
        let _ = io.read_to_end(&mut response).await;
        Ok(response)
    }

    /// Drops the connection from the stub's side, the way a maker closes
    /// one that has been idle (NET-32).
    pub fn close(&self) {
        let _ = self.close.send(());
    }

    /// Why the stub's side of the connection ended, if it did.
    pub fn closed_reason(&self) -> Option<String> {
        self.closed.lock().expect("not poisoned").clone()
    }
}

/// Handle to a running stub.
pub struct MakerStub {
    pub peer_id: PeerId,
    pub log: Arc<Mutex<StubLog>>,
    connections: mpsc::UnboundedReceiver<StubConnection>,
    raw: mpsc::UnboundedSender<Box<dyn RawIo>>,
}

/// Feeds accepted byte streams to a stub.
#[derive(Clone)]
pub struct StubAcceptor(mpsc::UnboundedSender<Box<dyn RawIo>>);

impl StubAcceptor {
    pub fn accept(&self, io: impl RawIo) {
        let _ = self.0.send(Box::new(io));
    }
}

pub trait RawIo: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin + 'static {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin + 'static> RawIo for T {}

impl MakerStub {
    /// Starts a stub. Byte streams are handed to it with [`Self::accept`]
    /// or arrive through the in-memory provider of [`Self::with_memory`].
    pub fn start(behavior: Behavior) -> Self {
        let identity = Keypair::generate_ed25519();
        let peer_id = identity.public().to_peer_id();
        let log = Arc::new(Mutex::new(StubLog::default()));
        let (connection_sender, connections) = mpsc::unbounded_channel();
        let (raw, mut raw_receiver) = mpsc::unbounded_channel::<Box<dyn RawIo>>();
        let task_log = Arc::clone(&log);
        tokio::spawn(async move {
            while let Some(io) = raw_receiver.recv().await {
                tokio::spawn(serve_connection(
                    io,
                    identity.clone(),
                    behavior.clone(),
                    Arc::clone(&task_log),
                    connection_sender.clone(),
                ));
            }
        });
        Self {
            peer_id,
            log,
            connections,
            raw,
        }
    }

    /// A stub fed by an in-memory provider.
    pub fn with_memory(behavior: Behavior, hides_address: bool) -> (Self, Arc<MemoryProvider>) {
        let stub = Self::start(behavior);
        let (provider, mut incoming) = MemoryProvider::new(hides_address);
        let raw = stub.raw.clone();
        tokio::spawn(async move {
            while let Some(io) = incoming.recv().await {
                if raw.send(Box::new(io)).is_err() {
                    break;
                }
            }
        });
        (stub, provider)
    }

    /// Hands the stub one accepted byte stream.
    pub fn accept(&self, io: impl RawIo) {
        let _ = self.raw.send(Box::new(io));
    }

    /// A handle that feeds accepted byte streams to the stub from a task.
    pub fn acceptor(&self) -> StubAcceptor {
        StubAcceptor(self.raw.clone())
    }

    /// The stub's side of the next upgraded connection.
    pub async fn next_connection(&mut self) -> StubConnection {
        tokio::time::timeout(Duration::from_secs(30), self.connections.recv())
            .await
            .expect("the stub saw a connection in time")
            .expect("the stub is running")
    }

    pub fn log(&self) -> StubLog {
        self.log.lock().expect("not poisoned").clone()
    }
}

/// The maker's Yamux settings (NET-14) with a chosen stream limit.
fn maker_yamux(stream_limit: usize) -> libp2p_yamux::Config {
    let mut config = libp2p_yamux::Config::default();
    config.set_max_num_streams(stream_limit);
    config
}

async fn serve_connection(
    io: Box<dyn RawIo>,
    identity: Keypair,
    behavior: Behavior,
    log: Arc<Mutex<StubLog>>,
    connections: mpsc::UnboundedSender<StubConnection>,
) {
    if behavior.stall_upgrade {
        // Hold the stream open and say nothing.
        let _held = io;
        std::future::pending::<()>().await;
        return;
    }
    // NET-10, NET-11, NET-14: the listener's side of the upgrade.
    let Ok((_, io)) = listener_select_proto(io.compat(), ["/noise"]).await else {
        return;
    };
    let noise = libp2p_noise::Config::new(&identity).expect("a noise configuration");
    let Ok((taker, io)) = noise.upgrade_inbound(io, "/noise").await else {
        return;
    };
    let Ok((_, io)) = listener_select_proto(io, ["/yamux/1.0.0"]).await else {
        return;
    };
    let Ok(muxer) = maker_yamux(behavior.stream_limit)
        .upgrade_inbound(io, "/yamux/1.0.0")
        .await
    else {
        return;
    };
    let mut muxer = StreamMuxerBox::new(muxer);
    log.lock().expect("not poisoned").taker_peers.push(taker);

    let (open, mut open_requests) = mpsc::unbounded_channel::<OpenReply>();
    let closed = Arc::new(Mutex::new(None));
    let (close, mut close_requests) = mpsc::unbounded_channel::<()>();
    let _ = connections.send(StubConnection {
        taker,
        open,
        closed: Arc::clone(&closed),
        close,
    });

    let mut pending: VecDeque<OpenReply> = VecDeque::new();
    let reason = poll_fn(|cx| {
        if let Poll::Ready(Some(())) = close_requests.poll_recv(cx) {
            return Poll::Ready("closed by the stub".to_owned());
        }
        while let Poll::Ready(Some(reply)) = open_requests.poll_recv(cx) {
            pending.push_back(reply);
        }
        // Inbound again after every outbound stream; see the note in
        // `eigenswap_net::connection`.
        loop {
            loop {
                match muxer.poll_inbound_unpin(cx) {
                    Poll::Ready(Ok(stream)) => {
                        tokio::spawn(serve_stream(stream, behavior.clone(), Arc::clone(&log)));
                    }
                    Poll::Ready(Err(error)) => return Poll::Ready(error.to_string()),
                    Poll::Pending => break,
                }
            }
            if let Poll::Ready(Err(error)) = muxer.poll_unpin(cx) {
                return Poll::Ready(error.to_string());
            }
            let mut opened = false;
            while !pending.is_empty() {
                match muxer.poll_outbound_unpin(cx) {
                    Poll::Ready(Ok(stream)) => {
                        opened = true;
                        if let Some(reply) = pending.pop_front() {
                            let _ = reply.send(Ok(stream));
                        }
                    }
                    Poll::Ready(Err(error)) => return Poll::Ready(error.to_string()),
                    Poll::Pending => break,
                }
            }
            if !opened {
                return Poll::Pending;
            }
        }
    })
    .await;
    for reply in pending {
        let _ = reply.send(Err(reason.clone()));
    }
    *closed.lock().expect("not poisoned") = Some(reason);
}

/// The protocols a maker serves to a taker (NET-23), plus ping.
async fn serve_stream(stream: SubstreamBox, behavior: Behavior, log: Arc<Mutex<StubLog>>) {
    let mut served = vec![
        PING_PROTOCOL_ID,
        ENCRYPTED_SIGNATURE_PROTOCOL_ID,
        COOPERATIVE_REDEEM_PROTOCOL_ID,
    ];
    if !matches!(behavior.quote, QuoteBehavior::Unsupported) {
        served.push(QUOTE_PROTOCOL_ID);
    }
    if !matches!(behavior.setup, SetupBehavior::Unsupported) {
        served.push(SETUP_PROTOCOL_ID);
    }
    let Ok((accepted, mut io)) = protocol::negotiate_inbound(stream, &served).await else {
        return;
    };
    if accepted == PING_PROTOCOL_ID {
        let _ = protocol::serve_ping(&mut io).await;
    } else if accepted == QUOTE_PROTOCOL_ID {
        let Ok(request) = protocol::read_to_close(&mut io, 1024, "quote request").await else {
            return;
        };
        log.lock()
            .expect("not poisoned")
            .quote_requests
            .push(request);
        match &behavior.quote {
            QuoteBehavior::Body(body) => {
                let _ = protocol::respond(&mut io, body).await;
            }
            QuoteBehavior::Empty | QuoteBehavior::Unsupported => {
                let _ = io.close().await;
            }
            QuoteBehavior::Hang => std::future::pending::<()>().await,
        }
    } else if accepted == SETUP_PROTOCOL_ID {
        serve_setup(io, &behavior, &log).await;
    } else if accepted == ENCRYPTED_SIGNATURE_PROTOCOL_ID {
        let Ok(request) = protocol::read_to_close(&mut io, 1 << 20, "request").await else {
            return;
        };
        let valid = decode_encrypted_signature_request(&request).is_ok();
        log.lock()
            .expect("not poisoned")
            .encsig_requests
            .push(request);
        match behavior.encsig {
            EncsigBehavior::Acknowledge if valid => {
                let _ = protocol::acknowledge(&mut io).await;
            }
            EncsigBehavior::Acknowledge | EncsigBehavior::Drop => {
                let _ = io.close().await;
            }
            EncsigBehavior::Hang => std::future::pending::<()>().await,
        }
    } else if accepted == COOPERATIVE_REDEEM_PROTOCOL_ID {
        let Ok(request) = protocol::read_to_close(&mut io, 1 << 20, "request").await else {
            return;
        };
        // FSM-74: a map with one entry, `swap_id`, a byte string of 16 bytes.
        let swap_id = request
            .get(request.len().saturating_sub(16)..)
            .and_then(|tail| <[u8; 16]>::try_from(tail).ok())
            .map_or_else(|| SwapId::from_bytes([0; 16]), SwapId::from_bytes);
        log.lock()
            .expect("not poisoned")
            .redeem_requests
            .push(request);
        let response = match behavior.cooperative_redeem {
            Some(reason) => CooperativeRedeemResponse::Rejected { swap_id, reason },
            None => CooperativeRedeemResponse::Fullfilled {
                swap_id,
                s_a: behavior
                    .wrong_share
                    .unwrap_or_else(|| *(behavior.keys)().spend_share.to_le_bytes()),
                lock_transfer_proof: TransferProof {
                    tx_hash: behavior.lock_txid,
                    tx_key: [0x09; 32],
                },
            },
        };
        let _ = protocol::respond(&mut io, &encode_cooperative_redeem_response(&response)).await;
    }
}

struct StubFrames<S> {
    io: S,
    reader: FrameReader,
}

impl<S: AsyncRead + AsyncWrite + Unpin> StubFrames<S> {
    async fn send(&mut self, payload: &[u8]) -> Option<()> {
        self.io.write_all(&encode_frame(payload).ok()?).await.ok()?;
        self.io.flush().await.ok()
    }

    async fn receive(&mut self) -> Option<Vec<u8>> {
        let mut chunk = [0u8; 16 * 1024];
        loop {
            if let Some(payload) = self.reader.next_frame().ok()? {
                return Some(payload);
            }
            let read = self.io.read(&mut chunk).await.ok()?;
            if read == 0 {
                return None;
            }
            self.reader.push(&chunk[..read]).ok()?;
        }
    }

    /// Plays the stub's misbehavior for `step`, or sends the honest payload.
    /// Returns `None` when the handshake is over.
    async fn step(&mut self, behavior: &SetupBehavior, step: Step, honest: Vec<u8>) -> Option<()> {
        match behavior {
            SetupBehavior::ErrorAt(at, error) if *at == step => {
                self.send(&encode_setup_error_envelope(error)).await?;
                None
            }
            SetupBehavior::HangAt(at) if *at == step => {
                std::future::pending::<()>().await;
                None
            }
            SetupBehavior::CloseAt(at) if *at == step => {
                let _ = self.io.close().await;
                None
            }
            SetupBehavior::OversizeAt(at) if *at == step => {
                // A length prefix announcing 400,000 bytes (SET-5 allows
                // 307,200), followed by some of them.
                let mut frame = vec![0x80, 0xb5, 0x18];
                frame.extend_from_slice(&[0u8; 4096]);
                self.io.write_all(&frame).await.ok()?;
                self.io.flush().await.ok()?;
                std::future::pending::<()>().await;
                None
            }
            _ => self.send(&honest).await,
        }
    }
}

/// The maker's side of the setup stream, from the [maker-observed] clauses
/// SET-18 to SET-70. It checks what the taker sends the way those clauses
/// say a maker does, so a client bug shows as a stub refusal.
async fn serve_setup<S: AsyncRead + AsyncWrite + Unpin>(
    io: S,
    behavior: &Behavior,
    log: &Arc<Mutex<StubLog>>,
) {
    let mut frames = StubFrames {
        io,
        reader: FrameReader::new(),
    };
    let _ = async {
        let keys = (behavior.keys)();
        let profile = profile();
        let record = |payload: &[u8]| {
            log.lock()
                .expect("not poisoned")
                .setup_frames
                .push(payload.to_vec())
        };

        // SET-18 to SET-21: spot price.
        let payload = frames.receive().await?;
        record(&payload);
        let Ok(Envelope::Ok(request)) = decode_spot_price_request(&payload) else {
            return None;
        };
        let xmr =
            u64::try_from(u128::from(request.btc) * 1_000_000_000_000 / u128::from(PRICE)).ok()?;
        frames
            .step(
                &behavior.setup,
                Step::SpotPrice,
                encode_spot_price_response(&SpotPriceResponse::Xmr(xmr)),
            )
            .await?;

        // SET-24 to SET-28: Message0 in, Message1 out.
        let payload = frames.receive().await?;
        record(&payload);
        let message0 = match decode_message0(&payload) {
            Ok(Envelope::Ok(message0)) => message0,
            Ok(Envelope::Err(error)) => {
                log.lock()
                    .expect("not poisoned")
                    .setup_errors_received
                    .push(error);
                return None;
            }
            Err(_) => return None,
        };
        let taker_share = MoneroPublicShare::from_bytes(message0.s_b_monero).ok()?;
        if dleq::verify(
            &message0.dleq_proof_s_b,
            &message0.s_b_bitcoin,
            &taker_share,
        )
        .is_err()
        {
            frames
                .send(&encode_setup_error_envelope(&SetupError::InvalidDleqProof))
                .await?;
            return None;
        }
        let message1 = Message1 {
            a: keys.bitcoin.public_key(),
            s_a_monero: keys.spend_share.public_ed25519().to_bytes(),
            s_a_bitcoin: if behavior.wrong_proof {
                keys.bitcoin.public_key()
            } else {
                keys.spend_share.public_secp()
            },
            dleq_proof_s_a: keys.proof.clone(),
            v_a: keys.view_share.clone(),
            redeem_address: MAKER_ADDRESS.to_owned(),
            punish_address: MAKER_ADDRESS.to_owned(),
            fee_rate: FEE_RATE,
            redeem_multiplier: REDEEM_MULTIPLIER,
            amnesty_amount: behavior.deposit,
        };
        frames
            .step(&behavior.setup, Step::Message1, encode_message1(&message1))
            .await?;

        // SET-40 to SET-52: Message2 in, Message3 out.
        let payload = frames.receive().await?;
        record(&payload);
        let message2 = match decode_message2(&payload) {
            Ok(Envelope::Ok(message2)) => message2,
            Ok(Envelope::Err(error)) => {
                log.lock()
                    .expect("not poisoned")
                    .setup_errors_received
                    .push(error);
                return None;
            }
            Err(_) => return None,
        };
        let shared = SharedScript::new(&keys.bitcoin.public_key(), &message0.b).ok()?;
        let vout = message2.unsigned_tx.outputs.iter().position(|output| {
            output.script_pubkey == shared.script_pubkey() && output.value == request.btc
        })?;
        let script = |address: &str| ScriptPubkey::from_address(address, &profile).ok();
        let (redeem, punish, refund) = (
            script(MAKER_ADDRESS)?,
            script(MAKER_ADDRESS)?,
            script(&message0.refund_address)?,
        );
        let graph = TransactionGraph::build(&GraphParams {
            profile,
            maker_key: keys.bitcoin.public_key(),
            taker_key: message0.b,
            lock_outpoint: OutPoint {
                txid: message2.unsigned_tx.txid(),
                vout: u32::try_from(vout).ok()?,
            },
            lock_amount: request.btc,
            deposit: behavior.deposit,
            fees: FeeSchedule::derive(
                FEE_RATE,
                REDEEM_MULTIPLIER,
                behavior.deposit,
                &redeem,
                &punish,
                &refund,
            )
            .ok()?,
            redeem_script: redeem,
            punish_script: punish,
            refund_script: refund,
        })
        .ok()?;
        let sign = |kind| graph.sign(kind, &keys.bitcoin).ok();
        let encsig = |kind| {
            Some(adaptor_sign(
                &keys.bitcoin,
                &message0.s_b_bitcoin,
                graph.template(kind).ok()?.digest(),
            ))
        };
        // SET-52, VEC-8: full refund for a zero deposit, otherwise the pair.
        let message3 = if behavior.deposit == 0 {
            Message3 {
                tx_cancel_sig: sign(TxKind::Cancel)?,
                tx_full_refund_encsig: Some(encsig(TxKind::FullRefund)?),
                tx_partial_refund_encsig: None,
                tx_reclaim_sig: None,
            }
        } else {
            Message3 {
                tx_cancel_sig: sign(TxKind::Cancel)?,
                tx_full_refund_encsig: None,
                tx_partial_refund_encsig: Some(encsig(TxKind::PartialRefund)?),
                tx_reclaim_sig: Some(sign(TxKind::Reclaim)?),
            }
        };
        frames
            .step(&behavior.setup, Step::Message3, encode_message3(&message3))
            .await?;

        // SET-56 to SET-62: Message4 in, verified against the stub's own graph.
        let payload = frames.receive().await?;
        record(&payload);
        let message4 = match decode_message4(&payload) {
            Ok(Envelope::Ok(message4)) => message4,
            Ok(Envelope::Err(error)) => {
                log.lock()
                    .expect("not poisoned")
                    .setup_errors_received
                    .push(error);
                return None;
            }
            Err(_) => return None,
        };
        let valid = |kind, signature: &Signature| {
            graph.verify(kind, &message0.b, signature).unwrap_or(false)
        };
        if !(valid(TxKind::Punish, &message4.tx_punish_sig)
            && valid(TxKind::Cancel, &message4.tx_cancel_sig)
            && valid(TxKind::EarlyRefund, &message4.tx_early_refund_sig))
        {
            return None;
        }

        // SET-63 to SET-68: the decision, then the confirmation.
        let payload = frames.receive().await?;
        record(&payload);
        let Ok(Envelope::Ok(decision)) = decode_decision(&payload) else {
            return None;
        };
        log.lock().expect("not poisoned").decisions.push(decision);
        if decision == Decision::Commit {
            log.lock()
                .expect("not poisoned")
                .committed_swaps
                .push(message0.swap_id);
            frames
                .step(
                    &behavior.setup,
                    Step::Confirmation,
                    encode_persistence_confirmation(),
                )
                .await?;
            let _ = frames.io.close().await;
        }
        Some(())
    }
    .await;
}

// ---------------------------------------------------------------------------
// A throwaway taker
// ---------------------------------------------------------------------------

fn hash160(bytes: &[u8]) -> [u8; 20] {
    Ripemd160::digest(Sha256::digest(bytes)).into()
}

fn p2wpkh(key: &SecpPublicKey) -> Vec<u8> {
    let mut script = vec![0x00, 0x14];
    script.extend_from_slice(&hash160(&key.to_bytes()));
    script
}

/// A swap identifier registry that lives as long as the value. For tests
/// only: nothing here is durable (RVW-17).
#[derive(Default)]
pub struct MemoryRegistry(std::collections::HashSet<SwapId>);

impl SwapIdRegistry for MemoryRegistry {
    type Error = std::convert::Infallible;

    fn record(&mut self, swap_id: &SwapId) -> Result<RegistryAnswer, Self::Error> {
        Ok(if self.0.insert(*swap_id) {
            RegistryAnswer::RecordedNew
        } else {
            RegistryAnswer::SeenBefore
        })
    }
}

/// Reserves an identifier in a registry of its own.
pub fn reserved(swap_id: SwapId) -> ReservedSwapId {
    ReservedSwapId::reserve(&mut MemoryRegistry::default(), swap_id).expect("a new identifier")
}

/// The taker's side of one attempt: fresh keys and terms for the stub's quote.
pub struct TestTaker {
    pub bitcoin: BitcoinSecretKey,
    pub spend_share: CrossCurveSecret,
    pub view_share: MoneroViewKey,
    pub terms: SetupTerms,
}

impl TestTaker {
    /// A taker that accepted `quote` (a quote body) at `received_at_secs`.
    pub fn new(seed: u8, quote: &[u8], received_at_secs: u64) -> Self {
        let mut rng = ChaCha20Rng::from_seed([seed; 32]);
        let quote = AcceptedQuote::check(
            &decode_quote(quote, 1 << 20).expect("decodes"),
            received_at_secs,
        )
        .expect("an offer");
        let terms = SetupTerms::new(
            profile(),
            reserved(SwapId::random(&mut rng)),
            BTC,
            REFUND_ADDRESS,
            quote,
            // RVW-15: the test taker accepts up to ten percent above the stub's price.
            PriceLimit::MaxPriceSatPerXmr(PRICE + PRICE / 10),
            5,
            LocalFeeLimits::from_estimate_per_kvb(FEE_RATE, BTC).expect("fits"),
        )
        .expect("valid terms");
        Self {
            bitcoin: BitcoinSecretKey::random(&mut rng),
            spend_share: CrossCurveSecret::random(&mut rng),
            view_share: MoneroViewKey::random(&mut rng),
            terms,
        }
    }

    pub fn secrets(&self) -> TakerSecrets<'_> {
        TakerSecrets {
            bitcoin: &self.bitcoin,
            spend_share: &self.spend_share,
            view_share: &self.view_share,
        }
    }
}

/// What the test wallet does when asked to decide.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Deciding {
    Commit,
    Abort,
    /// Never answer: the decision window must close.
    Never,
}

/// A wallet with two P2WPKH coins and no chain behind it.
pub struct TestWallet {
    keys: Vec<BitcoinSecretKey>,
    pub deciding: Deciding,
    pub funded: usize,
    pub proved: usize,
    pub decided: usize,
    pub fail_funding: bool,
    /// How long the wallet takes to decide, on tokio's clock.
    pub decide_after: Option<std::time::Duration>,
    /// The final terms the wallet was shown when asked to decide (RVW-15).
    pub shown: Option<FinalTerms>,
}

impl TestWallet {
    pub fn new(deciding: Deciding) -> Self {
        let mut rng = ChaCha20Rng::from_seed([0x77; 32]);
        Self {
            keys: (0..2).map(|_| BitcoinSecretKey::random(&mut rng)).collect(),
            deciding,
            funded: 0,
            proved: 0,
            decided: 0,
            fail_funding: false,
            decide_after: None,
            shown: None,
        }
    }
}

impl SetupHooks for TestWallet {
    async fn fund_lock(
        &mut self,
        terms: &SetupTerms,
        verified: &VerifiedMessage1,
    ) -> Result<LockFunding, HookRefusal> {
        self.funded += 1;
        if self.fail_funding {
            return Err(HookRefusal("the wallet has no coins".into()));
        }
        let fee = 1_500;
        let per_input = (terms.btc() + fee + 5_000) / 2 + 1;
        let prevouts: Vec<TxOut> = self
            .keys
            .iter()
            .map(|key| TxOut {
                value: per_input,
                script_pubkey: p2wpkh(&key.public_key()),
            })
            .collect();
        let total: u64 = prevouts.iter().map(|prevout| prevout.value).sum();
        let unsigned_lock = Transaction {
            version: 2,
            lock_time: 0,
            inputs: (1u8..=2)
                .map(|index| TxIn {
                    previous_output: OutPoint {
                        txid: Txid::from_consensus_bytes([index; 32]),
                        vout: 0,
                    },
                    script_sig: Vec::new(),
                    sequence: 0xffff_fffd,
                    witness: Vec::new(),
                })
                .collect(),
            outputs: vec![
                TxOut {
                    value: terms.btc(),
                    script_pubkey: verified.shared_script().script_pubkey().to_vec(),
                },
                TxOut {
                    value: total - terms.btc() - fee,
                    script_pubkey: p2wpkh(&self.keys[0].public_key()),
                },
            ],
        };
        Ok(LockFunding {
            unsigned_lock,
            prevouts,
        })
    }

    async fn prove_ownership(
        &mut self,
        plan: &LockPlan,
    ) -> Result<Vec<OwnershipProof>, HookRefusal> {
        self.proved += 1;
        Ok(self
            .keys
            .iter()
            .map(|key| {
                OwnershipProof::from_wallet(
                    key.public_key(),
                    ecdsa_sign(key, plan.ownership_challenge()).to_der(),
                )
            })
            .collect())
    }

    async fn decide(
        &mut self,
        _plan: &LockPlan,
        _verified: &VerifiedMessage1,
        _signatures: &VerifiedMessage3,
        final_terms: &FinalTerms,
    ) -> Decision {
        self.decided += 1;
        self.shown = Some(*final_terms);
        if let Some(delay) = self.decide_after {
            tokio::time::sleep(delay).await;
        }
        match self.deciding {
            Deciding::Commit => Decision::Commit,
            Deciding::Abort => Decision::Abort,
            Deciding::Never => std::future::pending().await,
        }
    }
}

pub fn hex(text: &str) -> Vec<u8> {
    assert!(text.len().is_multiple_of(2), "odd hex length");
    (0..text.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&text[index..index + 2], 16).expect("hex"))
        .collect()
}
