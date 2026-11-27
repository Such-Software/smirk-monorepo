//! One established connection to a maker: the task that drives the
//! multiplexer, the stream budget of NET-15, and the inbound protocols a
//! taker serves (NET-80).
//!
//! The budget counts streams opened by either side. An outbound stream that
//! would be the sixth is refused before the multiplexer is asked. One of the
//! five slots is reserved for this side: an inbound stream that would be the
//! fifth inbound one, or the sixth in all, is reset, and the connection
//! stays (NET-15, last item). Nothing a peer sends on one stream can end
//! the driver or disturb another stream (NET-80).

use std::{
    collections::VecDeque,
    future::poll_fn,
    io,
    pin::Pin,
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex, PoisonError,
    },
    task::{Context, Poll},
};

use eigenswap_core::{params::TRANSFER_PROOF_PROTOCOL_ID, wire::post_setup::TransferProofRequest};
use futures::{AsyncRead, AsyncWrite};
use libp2p_core::muxing::{StreamMuxerBox, StreamMuxerExt, SubstreamBox};
use libp2p_identity::PeerId;
use multistream_select::Negotiated;
use tokio::sync::{mpsc, oneshot};

use crate::{
    limits::{
        CLOSE_TIMEOUT, MAX_INBOUND_STREAMS, MAX_STREAMS_PER_CONNECTION, PING_PROTOCOL_ID,
        REQUEST_TIMEOUT, STREAM_NEGOTIATION_TIMEOUT,
    },
    protocol::{self, StreamError, SERVED_PROTOCOLS},
};

/// Counters a caller or a test can read. They never influence behavior.
#[derive(Debug, Default)]
pub struct ConnectionCounters {
    inbound_over_cap: AtomicU64,
    inbound_refused: AtomicU64,
    inbound_served: AtomicU64,
}

impl ConnectionCounters {
    /// Inbound streams reset because the inbound share of the budget, or the
    /// whole budget, was in use (NET-15).
    #[must_use]
    pub fn inbound_over_cap(&self) -> u64 {
        self.inbound_over_cap.load(Ordering::Relaxed)
    }

    /// Inbound streams that ended in negotiation: a protocol this taker
    /// does not serve (answered `na`, NET-24), or no proposal in time.
    #[must_use]
    pub fn inbound_refused(&self) -> u64 {
        self.inbound_refused.load(Ordering::Relaxed)
    }

    /// Inbound streams negotiated for a served protocol.
    #[must_use]
    pub fn inbound_served(&self) -> u64 {
        self.inbound_served.load(Ordering::Relaxed)
    }
}

/// The stream budget of one connection (NET-15): five streams in all, of
/// which the peer may hold at most four.
///
/// Both counts live in one word, so that a slot is taken against both
/// limits at once: the low half counts all open streams, the high half the
/// inbound ones.
#[derive(Debug, Default)]
struct Budget {
    open: AtomicUsize,
}

/// The shift of the inbound count inside [`Budget::open`].
const INBOUND_SHIFT: u32 = usize::BITS / 2;
const TOTAL_MASK: usize = (1 << INBOUND_SHIFT) - 1;

impl Budget {
    /// Takes a slot for a stream in `direction`, or reports that none is
    /// free for it.
    fn try_acquire(self: &Arc<Self>, direction: Direction) -> Option<Slot> {
        self.open
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |open| {
                let total = open & TOTAL_MASK;
                let inbound = open >> INBOUND_SHIFT;
                let free = total < MAX_STREAMS_PER_CONNECTION
                    && (direction == Direction::Outbound || inbound < MAX_INBOUND_STREAMS);
                free.then(|| open + direction.weight())
            })
            .ok()
            .map(|_| Slot {
                budget: Arc::clone(self),
                direction,
            })
    }

    /// Streams open in both directions.
    fn total(&self) -> usize {
        self.open.load(Ordering::Acquire) & TOTAL_MASK
    }
}

/// Which side opened a stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Direction {
    Inbound,
    Outbound,
}

impl Direction {
    /// What a stream adds to [`Budget::open`].
    const fn weight(self) -> usize {
        match self {
            Self::Inbound => 1 + (1 << INBOUND_SHIFT),
            Self::Outbound => 1,
        }
    }
}

/// One slot of the budget; freed when the stream it belongs to is dropped.
#[derive(Debug)]
struct Slot {
    budget: Arc<Budget>,
    direction: Direction,
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.budget
            .open
            .fetch_sub(self.direction.weight(), Ordering::AcqRel);
    }
}

/// A substream that holds one slot of the stream budget for as long as it
/// lives. Dropping it closes or resets the stream and frees the slot.
pub struct Substream {
    io: SubstreamBox,
    _slot: Slot,
}

impl core::fmt::Debug for Substream {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Substream")
    }
}

impl AsyncRead for Substream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut [u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.io).poll_read(cx, buf)
    }
}

impl AsyncWrite for Substream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.io).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }

    fn poll_close(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_close(cx)
    }
}

/// A transfer proof request that has been read and not yet acknowledged
/// (FSM-61).
///
/// The request arrived on the connection authenticated as [`Self::peer`].
/// Before acting on it the caller MUST check that this peer is the maker of
/// the named swap and that the swap is known (FSM-63), and MUST persist the
/// proof before acknowledging (FSM-66). Dropping this value without calling
/// [`Self::acknowledge`] resets the stream: the maker keeps retrying
/// (FSM-62, FSM-65 rules 3 and 4).
#[derive(Debug)]
pub struct PendingTransferProof {
    peer: PeerId,
    request: TransferProofRequest,
    acknowledge: oneshot::Sender<()>,
}

impl PendingTransferProof {
    /// The peer the connection is authenticated as (NET-22, FSM-63).
    #[must_use]
    pub const fn peer(&self) -> &PeerId {
        &self.peer
    }

    /// The request: the swap identifier and the maker's hint. The hint is
    /// not evidence (FSM-64).
    #[must_use]
    pub const fn request(&self) -> &TransferProofRequest {
        &self.request
    }

    /// Sends the empty acknowledgment. Call only after the proof was taken
    /// by the state machine and persisted (FSM-65, FSM-66). Returns whether
    /// the stream was still waiting for it.
    pub fn acknowledge(self) -> bool {
        self.acknowledge.send(()).is_ok()
    }
}

/// Receives the maker's transfer proof requests of one connection.
#[derive(Debug)]
pub struct TransferProofs {
    receiver: mpsc::Receiver<PendingTransferProof>,
}

impl TransferProofs {
    /// The next request, or `None` once the connection is closed.
    pub async fn next(&mut self) -> Option<PendingTransferProof> {
        self.receiver.recv().await
    }
}

enum Command {
    Open(oneshot::Sender<Result<SubstreamBox, StreamError>>),
    Close,
}

struct Shared {
    peer: PeerId,
    budget: Arc<Budget>,
    counters: ConnectionCounters,
    closed: Mutex<Option<String>>,
}

impl Shared {
    fn closed_reason(&self) -> Option<String> {
        self.closed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

/// A connection to one maker, authenticated as its peer ID (NET-22).
pub struct Connection {
    shared: Arc<Shared>,
    commands: mpsc::UnboundedSender<Command>,
    transfer_proofs: Option<TransferProofs>,
    driver: tokio::task::JoinHandle<()>,
}

impl core::fmt::Debug for Connection {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Connection")
            .field("peer", &self.shared.peer)
            .field("open_streams", &self.open_streams())
            .field("closed", &self.shared.closed_reason())
            .finish_non_exhaustive()
    }
}

impl Connection {
    /// Takes over an upgraded connection and starts driving it.
    ///
    /// `peer` is the identity [`crate::transport::establish`] verified. Must
    /// be called inside a tokio runtime.
    #[must_use]
    pub fn start(peer: PeerId, muxer: StreamMuxerBox) -> Self {
        let shared = Arc::new(Shared {
            peer,
            budget: Arc::new(Budget::default()),
            counters: ConnectionCounters::default(),
            closed: Mutex::new(None),
        });
        let (commands, command_receiver) = mpsc::unbounded_channel();
        // A maker sends one proof per swap; a few slots absorb retries.
        //
        // SPEC-GAP(FSM-65): the clause does not say how many unacknowledged
        // proofs a taker holds per connection. Four here; a fifth is not
        // taken and not acknowledged, so the maker retries it (FSM-62). See
        // QUESTIONS.md, round three, T8.
        let (proof_sender, proof_receiver) = mpsc::channel(4);
        let driver = tokio::spawn(drive(
            muxer,
            command_receiver,
            Arc::clone(&shared),
            proof_sender,
        ));
        Self {
            shared,
            commands,
            transfer_proofs: Some(TransferProofs {
                receiver: proof_receiver,
            }),
            driver,
        }
    }

    /// The maker's peer ID.
    #[must_use]
    pub fn peer(&self) -> &PeerId {
        &self.shared.peer
    }

    /// Streams currently open on this connection, both directions (NET-15).
    #[must_use]
    pub fn open_streams(&self) -> usize {
        self.shared.budget.total()
    }

    /// Counters for observation.
    #[must_use]
    pub fn counters(&self) -> &ConnectionCounters {
        &self.shared.counters
    }

    /// Why the connection ended, or `None` while it is alive.
    #[must_use]
    pub fn closed_reason(&self) -> Option<String> {
        self.shared.closed_reason()
    }

    /// The receiver for the maker's transfer proofs. There is one per
    /// connection; a second call returns `None`.
    pub fn take_transfer_proofs(&mut self) -> Option<TransferProofs> {
        self.transfer_proofs.take()
    }

    /// Opens a stream and negotiates `protocol` on it (NET-10, NET-24).
    ///
    /// Refuses when five streams are already open, counting the maker's
    /// (NET-15). The caller applies the deadline: the request timeout for a
    /// request-response exchange, or the negotiation timeout (NET-17).
    pub async fn open(&self, protocol: &'static str) -> Result<Negotiated<Substream>, StreamError> {
        if let Some(reason) = self.shared.closed_reason() {
            return Err(StreamError::ConnectionClosed(reason));
        }
        // The slot is taken before the multiplexer is asked, so a refusal
        // costs nothing and the multiplexer's own limit is never reached.
        let slot = self
            .shared
            .budget
            .try_acquire(Direction::Outbound)
            .ok_or(StreamError::StreamCapReached(MAX_STREAMS_PER_CONNECTION))?;
        let (reply, opened) = oneshot::channel();
        let gone = || {
            StreamError::ConnectionClosed(
                self.shared
                    .closed_reason()
                    .unwrap_or_else(|| "the connection driver stopped".into()),
            )
        };
        self.commands
            .send(Command::Open(reply))
            .map_err(|_| gone())?;
        let io = opened.await.map_err(|_| gone())??;
        protocol::negotiate_outbound(Substream { io, _slot: slot }, protocol).await
    }

    /// Closes the connection. Open streams fail; the maker sees a GoAway.
    ///
    /// Waits at most [`CLOSE_TIMEOUT`] for the close to finish; a peer that
    /// never answers cannot hold the caller. The driver is stopped either way.
    pub async fn close(mut self) {
        let _ = self.commands.send(Command::Close);
        if tokio::time::timeout(CLOSE_TIMEOUT, &mut self.driver)
            .await
            .is_err()
        {
            self.driver.abort();
            let mut closed = self
                .shared
                .closed
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            closed.get_or_insert_with(|| {
                format!(
                    "closed by this side; the peer did not finish within {} s",
                    CLOSE_TIMEOUT.as_secs()
                )
            });
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        // The driver ends when the command channel closes; aborting as well
        // makes sure a dropped connection never lingers.
        self.driver.abort();
    }
}

/// Serves one inbound stream. Every failure ends this stream only (NET-80).
async fn serve_inbound(
    io: Substream,
    shared: Arc<Shared>,
    proofs: mpsc::Sender<PendingTransferProof>,
) {
    // NET-17: a peer that opens a stream and proposes nothing is dropped.
    let negotiated = tokio::time::timeout(
        STREAM_NEGOTIATION_TIMEOUT,
        protocol::negotiate_inbound(io, &SERVED_PROTOCOLS),
    )
    .await;
    let Ok(Ok((accepted, mut io))) = negotiated else {
        shared
            .counters
            .inbound_refused
            .fetch_add(1, Ordering::Relaxed);
        return;
    };
    shared
        .counters
        .inbound_served
        .fetch_add(1, Ordering::Relaxed);
    if accepted == PING_PROTOCOL_ID {
        // Long-lived by design (NET-30); it holds one slot while it lives.
        let _ = protocol::serve_ping(&mut io).await;
    } else if accepted == TRANSFER_PROOF_PROTOCOL_ID {
        // FSM-59: the whole exchange has 60 s.
        let _ = tokio::time::timeout(REQUEST_TIMEOUT, async {
            let request = protocol::read_transfer_proof(&mut io).await?;
            let (acknowledge, acknowledged) = oneshot::channel();
            let pending = PendingTransferProof {
                peer: shared.peer,
                request,
                acknowledge,
            };
            // A full queue or a caller that is not listening means the proof
            // is not taken, so it is not acknowledged (FSM-65 rule 4).
            if proofs.try_send(pending).is_ok() && acknowledged.await.is_ok() {
                protocol::acknowledge(&mut io).await?;
            }
            Ok::<(), StreamError>(())
        })
        .await;
    }
    // Dropping `io` here closes or resets the stream and frees its slot.
}

/// Drives the multiplexer until the connection ends.
async fn drive(
    mut muxer: StreamMuxerBox,
    mut commands: mpsc::UnboundedReceiver<Command>,
    shared: Arc<Shared>,
    proofs: mpsc::Sender<PendingTransferProof>,
) {
    let mut pending_opens: VecDeque<oneshot::Sender<Result<SubstreamBox, StreamError>>> =
        VecDeque::new();
    let mut closing = false;

    let reason: String = poll_fn(|cx| {
        // Commands first: they are cheap and may end the connection.
        loop {
            match commands.poll_recv(cx) {
                Poll::Ready(Some(Command::Open(reply))) => pending_opens.push_back(reply),
                Poll::Ready(Some(Command::Close) | None) => {
                    closing = true;
                    break;
                }
                Poll::Pending => break,
            }
        }
        if closing {
            return match muxer.poll_close_unpin(cx) {
                Poll::Ready(Ok(())) => Poll::Ready("closed by this side".to_owned()),
                Poll::Ready(Err(error)) => Poll::Ready(format!("closed by this side ({error})")),
                Poll::Pending => Poll::Pending,
            };
        }

        // Inbound before outbound: polling the inbound side lets the
        // multiplexer forget streams this side dropped, so its own count is
        // current before a new stream is opened.
        //
        // And inbound again after every outbound stream: the multiplexer
        // only notices a new stream's writes once its inbound side has been
        // polled after the stream was created. Without the second pass a
        // stream opened while another one is alive would never send a byte.
        loop {
            loop {
                match muxer.poll_inbound_unpin(cx) {
                    Poll::Ready(Ok(io)) => match shared.budget.try_acquire(Direction::Inbound) {
                        Some(slot) => {
                            tokio::spawn(serve_inbound(
                                Substream { io, _slot: slot },
                                Arc::clone(&shared),
                                proofs.clone(),
                            ));
                        }
                        None => {
                            // NET-15: a stream over the peer's share, or the
                            // sixth in all, is reset; the connection stays.
                            shared
                                .counters
                                .inbound_over_cap
                                .fetch_add(1, Ordering::Relaxed);
                            drop(io);
                        }
                    },
                    Poll::Ready(Err(error)) => return Poll::Ready(error.to_string()),
                    Poll::Pending => break,
                }
            }
            match muxer.poll_unpin(cx) {
                Poll::Ready(Err(error)) => return Poll::Ready(error.to_string()),
                // Address changes do not exist on this transport.
                Poll::Ready(Ok(_)) | Poll::Pending => {}
            }

            let mut opened = false;
            while let Some(reply) = pending_opens.front() {
                if reply.is_closed() {
                    // The caller gave up; its slot is already free.
                    pending_opens.pop_front();
                    continue;
                }
                match muxer.poll_outbound_unpin(cx) {
                    Poll::Ready(Ok(io)) => {
                        opened = true;
                        if let Some(reply) = pending_opens.pop_front() {
                            let _ = reply.send(Ok(io));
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

    *shared.closed.lock().unwrap_or_else(PoisonError::into_inner) = Some(reason.clone());
    for reply in pending_opens {
        let _ = reply.send(Err(StreamError::ConnectionClosed(reason.clone())));
    }
    // Dropping the multiplexer fails every open stream of this connection.
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use libp2p_core::muxing::{StreamMuxer, StreamMuxerEvent};

    use super::*;

    /// A multiplexer whose peer never answers anything, a close included.
    struct Silent;

    impl StreamMuxer for Silent {
        type Substream = futures::io::Cursor<Vec<u8>>;
        type Error = io::Error;

        fn poll_inbound(
            self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
        ) -> Poll<Result<Self::Substream, Self::Error>> {
            Poll::Pending
        }

        fn poll_outbound(
            self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
        ) -> Poll<Result<Self::Substream, Self::Error>> {
            Poll::Pending
        }

        fn poll_close(
            self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
        ) -> Poll<Result<(), Self::Error>> {
            Poll::Pending
        }

        fn poll(
            self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
        ) -> Poll<Result<StreamMuxerEvent, Self::Error>> {
            Poll::Pending
        }
    }

    #[tokio::test(start_paused = true)]
    async fn closing_a_silent_peer_is_bounded() {
        let connection = Connection::start(PeerId::random(), StreamMuxerBox::new(Silent));
        let shared = Arc::clone(&connection.shared);
        let started = tokio::time::Instant::now();
        connection.close().await;
        let elapsed = started.elapsed();
        assert!(
            elapsed >= CLOSE_TIMEOUT && elapsed < CLOSE_TIMEOUT + Duration::from_secs(1),
            "{elapsed:?}"
        );
        let reason = shared.closed_reason().expect("a reason is recorded");
        assert!(reason.contains("did not finish"), "{reason}");
    }

    #[test]
    fn the_peer_cannot_take_the_reserved_slot() {
        // NET-15: four inbound streams at most, five in all.
        let budget = Arc::new(Budget::default());
        let inbound: Vec<_> = (0..MAX_INBOUND_STREAMS)
            .map(|_| budget.try_acquire(Direction::Inbound).expect("free"))
            .collect();
        assert!(budget.try_acquire(Direction::Inbound).is_none());
        let outbound = budget.try_acquire(Direction::Outbound).expect("reserved");
        assert_eq!(budget.total(), MAX_STREAMS_PER_CONNECTION);
        assert!(budget.try_acquire(Direction::Outbound).is_none());
        drop(outbound);
        // This side may use every slot; the peer then finds none.
        drop(inbound);
        let all: Vec<_> = (0..MAX_STREAMS_PER_CONNECTION)
            .map(|_| budget.try_acquire(Direction::Outbound).expect("free"))
            .collect();
        assert!(budget.try_acquire(Direction::Inbound).is_none());
        drop(all);
        assert_eq!(budget.total(), 0);
        assert_eq!(budget.open.load(Ordering::Acquire), 0);
    }
}
