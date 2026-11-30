//! The taker's operations against one maker, each on its own stream of one
//! authenticated connection (NET-22, NET-23).
//!
//! Operations take `&mut self`: at most one stream this side opened is in
//! use at any time, so quotes are never polled while a setup stream is
//! open and no more than one quote request is in flight (NET-15, NET-56,
//! NET-57). The maker's transfer proofs arrive on streams the maker opens
//! and are received separately ([`MakerClient::take_transfer_proofs`]).

use std::sync::Arc;

use eigenswap_core::{
    keys::PeerIdentity,
    machine::{MakerEndpoint, RecordRefusal},
    params::{
        COOPERATIVE_REDEEM_PROTOCOL_ID, ENCRYPTED_SIGNATURE_PROTOCOL_ID, QUOTE_MAX_RESPONSE,
        QUOTE_PROTOCOL_ID, SETUP_PROTOCOL_ID,
    },
    setup::{AcceptedQuote, CommittedSetup, SetupRefusal, SetupTerms, TakerSecrets},
    wire::{post_setup::CooperativeRedeemResponse, quote::Quote},
};
use libp2p_identity::PeerId;
use rand_core::{CryptoRng, RngCore};

use crate::{
    connection::{Connection, TransferProofs},
    identity::NetworkIdentity,
    limits::{DEFAULT_QUOTE_LIMIT, REQUEST_TIMEOUT, STREAM_NEGOTIATION_TIMEOUT},
    protocol::{self, StreamError},
    setup::{run_setup, Clock, SetupFailure, SetupHooks, SystemClock},
    transport::{establish, ConnectError, DialPlan},
};

/// A quote as it arrived, with the time of arrival.
///
/// It came over a connection authenticated as the maker's peer ID, which is
/// item 1 of NET-60. The remaining offline items are applied by
/// [`Self::accept`]; the plausibility of the price (item 5) is the caller's.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReceivedQuote {
    /// The decoded quote.
    pub quote: Quote,
    /// When it was read, in seconds (NET-57: it expires 180 s later).
    pub received_at_secs: u64,
}

impl ReceivedQuote {
    /// Applies NET-60 items 2 to 4: an offer exists and the deposit ratio is
    /// within bounds. A zero quote is "no offer" (NET-55).
    pub fn accept(&self) -> Result<AcceptedQuote, SetupRefusal> {
        AcceptedQuote::check(&self.quote, self.received_at_secs)
    }
}

/// The peer identity in the form the swap record and the state machine
/// take it: the bytes of the peer ID (RVW-16, FSM-63).
///
/// Use it for the peer of a received transfer proof and for the peer of
/// the connection an acknowledgment or an answer arrived on.
#[must_use]
pub fn peer_identity(peer: &PeerId) -> PeerIdentity {
    // A peer ID is a multihash of 34 to 42 bytes: always within the bounds.
    PeerIdentity::from_bytes(&peer.to_bytes())
        .expect("a libp2p peer ID is between 2 and 64 bytes long")
}

/// A connection to one maker and the operations a taker runs on it.
///
/// Hold one per maker: a taker must not keep more than one connection to a
/// maker on purpose (NET-31). Redialing after a close (NET-33, FSM-60), the
/// retry policies of the requests (NET-34, FSM-71, FSM-73, FSM-76) and
/// keeping the connection from idling out (NET-32) are the caller's.
pub struct MakerClient {
    connection: Connection,
    endpoint: MakerEndpoint,
    clock: Arc<dyn Clock>,
    quote_limit: usize,
    request_timeout: std::time::Duration,
}

impl core::fmt::Debug for MakerClient {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("MakerClient")
            .field("connection", &self.connection)
            .field("quote_limit", &self.quote_limit)
            .finish_non_exhaustive()
    }
}

const fn request_timed_out(what: &'static str, clause: &'static str, seconds: u64) -> StreamError {
    StreamError::TimedOut {
        what,
        seconds,
        clause,
    }
}

impl MakerClient {
    /// Dials the maker and upgrades the connection (NET section 3).
    ///
    /// `identity` is the taker's network identity for this swap; it must be
    /// the one used at setup on every later connection for the same swap
    /// (NET-21, FSM-60). The connection is refused unless it authenticates
    /// as `plan.expected_peer` (NET-22).
    pub async fn connect(
        plan: &DialPlan,
        identity: &NetworkIdentity,
    ) -> Result<Self, ConnectError> {
        Self::connect_bound(plan, identity, None).await
    }

    /// Redials an existing swap. Refuse any change in peer, address, provider
    /// or gateway operator before sending bytes, including a Noise handshake.
    pub async fn reconnect(
        plan: &DialPlan,
        identity: &NetworkIdentity,
        saved: &MakerEndpoint,
    ) -> Result<Self, ConnectError> {
        Self::connect_bound(plan, identity, Some(saved)).await
    }

    async fn connect_bound(
        plan: &DialPlan,
        identity: &NetworkIdentity,
        saved: Option<&MakerEndpoint>,
    ) -> Result<Self, ConnectError> {
        let endpoint = MakerEndpoint::new(
            peer_identity(&plan.expected_peer),
            &plan.address.to_string(),
            crate::provider::bound_route(plan.provider.as_ref())?,
        )?;
        if saved.is_some_and(|previous| previous != &endpoint) {
            return Err(ConnectError::SavedRouteChanged);
        }
        let muxer = establish(plan, identity).await?;
        Ok(Self {
            connection: Connection::start(plan.expected_peer, muxer),
            endpoint,
            clock: Arc::new(SystemClock),
            quote_limit: DEFAULT_QUOTE_LIMIT,
            request_timeout: REQUEST_TIMEOUT,
        })
    }

    /// Replaces the clock that stamps quotes and setup times.
    #[must_use]
    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    /// Sets the largest quote response accepted. The default is
    /// [`DEFAULT_QUOTE_LIMIT`]; values above the 10 MiB hard cap of NET-79
    /// are clamped to it.
    #[must_use]
    pub fn with_quote_limit(mut self, limit: usize) -> Self {
        self.quote_limit = limit.min(QUOTE_MAX_RESPONSE);
        self
    }

    /// Shortens the deadline of each quote, encrypted signature and
    /// cooperative redeem exchange. Values above the 60 s of NET-56 and
    /// FSM-59 are clamped to it: a taker may give up sooner, never later.
    #[must_use]
    pub fn with_request_timeout(mut self, timeout: std::time::Duration) -> Self {
        self.request_timeout = timeout.min(REQUEST_TIMEOUT);
        self
    }

    /// The maker's peer ID, as authenticated by the handshake.
    #[must_use]
    pub fn peer(&self) -> &PeerId {
        self.connection.peer()
    }

    /// Who the maker is and how this connection reached it, for the swap
    /// record (RVW-16, FSM-8): the peer identity the connection
    /// authenticated as, the address that was dialed and the identifier of
    /// the stream provider. Later connections for the same swap use the
    /// stored values (NET-21, FSM-60).
    pub fn endpoint(&self) -> Result<MakerEndpoint, RecordRefusal> {
        Ok(self.endpoint.clone())
    }

    /// The underlying connection, for its counters and state.
    #[must_use]
    pub const fn connection(&self) -> &Connection {
        &self.connection
    }

    /// The receiver for the maker's transfer proofs (FSM-61). One per
    /// connection.
    pub fn take_transfer_proofs(&mut self) -> Option<TransferProofs> {
        self.connection.take_transfer_proofs()
    }

    /// Requests a quote (NET-50). The whole exchange has 60 s (NET-56).
    ///
    /// A maker that answers `na` does not serve quotes (NET-58). A stream
    /// closed without data is a retryable failure (NET-57).
    pub async fn quote(&mut self) -> Result<ReceivedQuote, StreamError> {
        let limit = self.quote_limit;
        let seconds = self.request_timeout.as_secs();
        let quote = tokio::time::timeout(self.request_timeout, async {
            let mut io = self.connection.open(QUOTE_PROTOCOL_ID).await?;
            protocol::fetch_quote(&mut io, limit).await
        })
        .await
        .unwrap_or_else(|_elapsed| {
            Err(request_timed_out("the quote request", "NET-56", seconds))
        })?;
        Ok(ReceivedQuote {
            quote,
            received_at_secs: self.clock.now_secs(),
        })
    }

    /// Reads a single quote for display and closes the authenticated connection
    /// on success or refusal. The peer ID comes from the Noise handshake.
    pub async fn quote_and_close(mut self) -> Result<(PeerId, ReceivedQuote), StreamError> {
        let maker = *self.peer();
        let received = self.quote().await;
        self.close().await;
        received.map(|quote| (maker, quote))
    }

    /// Runs the swap setup handshake through Message4, the decision and the
    /// maker's confirmation (SET-16). See [`run_setup`] for the timers and
    /// for what the result does and does not allow.
    ///
    /// A maker that answers `na` runs another setup version (NET-75).
    ///
    /// The accepted quote must be younger than 180 s (NET-60 item 6): an
    /// older one is refused here, before the stream is opened.
    pub async fn setup<H, R>(
        &mut self,
        terms: &SetupTerms,
        secrets: &TakerSecrets<'_>,
        hooks: &mut H,
        rng: &mut R,
    ) -> Result<CommittedSetup, SetupFailure>
    where
        H: SetupHooks,
        R: RngCore + CryptoRng + Send,
    {
        terms.check_quote_fresh(self.clock.now_secs())?;
        let io = tokio::time::timeout(
            STREAM_NEGOTIATION_TIMEOUT,
            self.connection.open(SETUP_PROTOCOL_ID),
        )
        .await
        .unwrap_or_else(|_elapsed| {
            Err(StreamError::TimedOut {
                what: "negotiating the setup protocol",
                seconds: STREAM_NEGOTIATION_TIMEOUT.as_secs(),
                clause: "NET-17",
            })
        })?;
        run_setup(io, self.clock.as_ref(), terms, secrets, hooks, rng).await
    }

    /// Sends the encrypted signature request the state machine produced and
    /// waits for the acknowledgment (FSM-68). 60 s for the exchange
    /// (FSM-59). The same bytes on every retry (FSM-72); the retry policy
    /// is the caller's (FSM-71, FSM-73).
    ///
    /// The acknowledgment means "taken", not "valid" (FSM-70). A maker that
    /// drops the request answers nothing: the result is then
    /// [`StreamError::EmptyResponse`] or a timeout (FSM-69 rule 3).
    pub async fn send_encrypted_signature(&mut self, request: &[u8]) -> Result<(), StreamError> {
        let seconds = self.request_timeout.as_secs();
        tokio::time::timeout(self.request_timeout, async {
            let mut io = self
                .connection
                .open(ENCRYPTED_SIGNATURE_PROTOCOL_ID)
                .await?;
            protocol::send_encrypted_signature(&mut io, request).await
        })
        .await
        .unwrap_or_else(|_elapsed| {
            Err(request_timed_out(
                "the encrypted signature request",
                "FSM-59",
                seconds,
            ))
        })
    }

    /// Asks the maker for its Monero key share after a punish (FSM-74).
    /// 60 s for the exchange (FSM-59).
    ///
    /// The response is untrusted input for the state machine, which checks
    /// the revealed share against the maker's public share and the swap
    /// identifier before using it (FSM-77).
    pub async fn request_cooperative_redeem(
        &mut self,
        request: &[u8],
    ) -> Result<CooperativeRedeemResponse, StreamError> {
        let seconds = self.request_timeout.as_secs();
        tokio::time::timeout(self.request_timeout, async {
            let mut io = self.connection.open(COOPERATIVE_REDEEM_PROTOCOL_ID).await?;
            protocol::request_cooperative_redeem(&mut io, request).await
        })
        .await
        .unwrap_or_else(|_elapsed| {
            Err(request_timed_out(
                "the cooperative redeem request",
                "FSM-59",
                seconds,
            ))
        })
    }

    /// Closes the connection.
    pub async fn close(self) {
        self.connection.close().await;
    }
}
