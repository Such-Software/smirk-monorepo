//! The connection upgrade of NET section 3 on top of a [`StreamProvider`]:
//! multistream-select 1.0.0, Noise XX, Yamux with the maker's limits, and
//! the peer identity check.
//!
//! [`ProviderTransport`] is a libp2p transport whose dial asks a provider
//! for the byte stream. It cannot listen: a taker never does (NET-27).
//! [`establish`] runs the whole upgrade under one deadline and refuses a
//! peer other than the expected one (NET-22).

use std::{
    io,
    pin::Pin,
    sync::{Arc, Mutex, PoisonError},
    task::{Context, Poll},
    time::Duration,
};

use futures::future::{BoxFuture, Pending};
use libp2p_core::{
    muxing::StreamMuxerBox,
    transport::{DialOpts, ListenerId, PortUse, TransportError, TransportEvent},
    upgrade::Version,
    Endpoint, Transport,
};
use libp2p_identity::PeerId;
use multiaddr::Multiaddr;
use tokio_util::compat::{Compat, TokioAsyncReadCompatExt};

use crate::{
    address::{dial_target, AddressRefusal},
    identity::NetworkIdentity,
    limits::{MUXER_HARD_STREAM_LIMIT, ONION_UPGRADE_TIMEOUT, UPGRADE_TIMEOUT},
    provider::{
        bound_route, ByteStream, DialError, OperatorLearns, PeerLearns, Requirement, StreamProvider,
    },
    target::AddressSource,
};

/// A refusal or failure to establish a connection to a maker.
#[derive(Debug, thiserror::Error)]
pub enum ConnectError {
    /// The selected peer cannot be represented by a durable maker record.
    #[error("refused: unsupported maker identity length")]
    InvalidPeerIdentity,
    /// The resume route changed before a network request.
    #[error("refused: the selected maker or transport differs from the saved swap")]
    SavedRouteChanged,
    /// A planned endpoint could not be recorded.
    #[error(transparent)]
    Endpoint(#[from] eigenswap_core::machine::RecordRefusal),
    /// The provider does not satisfy what the caller requires. Nothing was dialed.
    #[error("refused: the selected provider ({provider}) does not satisfy {missing:?}; no other provider is tried")]
    RequirementsNotMet {
        /// The provider that was selected.
        provider: &'static str,
        /// The requirements it was asked for.
        missing: Vec<Requirement>,
    },
    /// The address may not be dialed.
    #[error(transparent)]
    Address(#[from] AddressRefusal),
    /// The provider refused or failed to open the byte stream.
    #[error(transparent)]
    Dial(#[from] DialError),
    /// NET-16: dial and upgrade did not finish in time.
    #[error("refused (NET-16): the connection was not established within {0:?}")]
    TimedOut(Duration),
    /// NET-10, NET-11, NET-14: multistream-select, Noise or Yamux failed.
    #[error("the connection upgrade failed (NET-10, NET-11, NET-14): {0}")]
    Upgrade(String),
    /// NET-22: the peer that authenticated is not the one that was dialed.
    #[error(
        "refused (NET-22): dialed peer {expected} but the connection authenticated as {actual}"
    )]
    PeerMismatch {
        /// The peer that was dialed.
        expected: PeerId,
        /// The peer the Noise handshake authenticated.
        actual: PeerId,
    },
}

/// The error a [`ProviderTransport`] reports to libp2p.
#[derive(Debug, thiserror::Error)]
pub enum ProviderTransportError {
    /// The address may not be dialed.
    #[error(transparent)]
    Address(#[from] AddressRefusal),
    /// The provider refused or failed. The typed cause is kept by the
    /// transport; see [`ProviderTransport::take_dial_error`].
    #[error("the stream provider did not open a stream: {0}")]
    Dial(String),
}

/// A libp2p transport that obtains its byte streams from a
/// [`StreamProvider`] (NET-4, NET-6).
///
/// Every dial targets one expected peer, so an address that names another
/// peer is refused before anything is dialed (NET-22), and the address
/// filter of NET-47 runs for the stated source.
pub struct ProviderTransport {
    provider: Arc<dyn StreamProvider>,
    expected_peer: PeerId,
    source: AddressSource,
    dial_error: Arc<Mutex<Option<DialError>>>,
}

impl ProviderTransport {
    /// A transport that dials `expected_peer` through `provider`.
    #[must_use]
    pub fn new(
        provider: Arc<dyn StreamProvider>,
        expected_peer: PeerId,
        source: AddressSource,
    ) -> Self {
        Self {
            provider,
            expected_peer,
            source,
            dial_error: Arc::new(Mutex::new(None)),
        }
    }

    /// The typed cause of the last failed provider dial, if any. libp2p's
    /// boxed transports flatten errors to text; this keeps the refusal a
    /// caller can match on.
    #[must_use]
    pub fn take_dial_error(&self) -> Option<DialError> {
        self.dial_error
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }

    fn dial_error_slot(&self) -> Arc<Mutex<Option<DialError>>> {
        Arc::clone(&self.dial_error)
    }
}

impl Transport for ProviderTransport {
    type Output = Compat<ByteStream>;
    type Error = ProviderTransportError;
    type ListenerUpgrade = Pending<Result<Self::Output, Self::Error>>;
    type Dial = BoxFuture<'static, Result<Self::Output, Self::Error>>;

    fn listen_on(
        &mut self,
        _id: ListenerId,
        addr: Multiaddr,
    ) -> Result<(), TransportError<Self::Error>> {
        // A taker never listens (NET-27, NET-60).
        Err(TransportError::MultiaddrNotSupported(addr))
    }

    fn remove_listener(&mut self, _id: ListenerId) -> bool {
        false
    }

    fn dial(
        &mut self,
        addr: Multiaddr,
        opts: DialOpts,
    ) -> Result<Self::Dial, TransportError<Self::Error>> {
        if opts.role != Endpoint::Dialer {
            // No hole punching (NET-2).
            return Err(TransportError::MultiaddrNotSupported(addr));
        }
        let target = dial_target(&addr, &self.expected_peer, self.source)
            .map_err(|refusal| TransportError::Other(refusal.into()))?;
        let provider = Arc::clone(&self.provider);
        let slot = Arc::clone(&self.dial_error);
        Ok(Box::pin(async move {
            match provider.dial(target).await {
                Ok(stream) => Ok(stream.compat()),
                Err(error) => {
                    let text = error.to_string();
                    *slot.lock().unwrap_or_else(PoisonError::into_inner) = Some(error);
                    Err(ProviderTransportError::Dial(text))
                }
            }
        }))
    }

    fn poll(
        self: Pin<&mut Self>,
        _cx: &mut Context<'_>,
    ) -> Poll<TransportEvent<Self::ListenerUpgrade, Self::Error>> {
        Poll::Pending
    }
}

/// The Yamux configuration of NET-14: the receive window, buffer limit,
/// frame size and update mode a 5.0.4 maker runs with.
///
/// Setting the stream limit selects the same Yamux generation the maker
/// runs (0.12), whose defaults are the remaining values of NET-14; they are
/// set here anyway so that a change of defaults cannot move them.
#[must_use]
pub fn yamux_config() -> libp2p_yamux::Config {
    let mut config = libp2p_yamux::Config::default();
    config.set_max_num_streams(MUXER_HARD_STREAM_LIMIT);
    #[allow(deprecated)]
    {
        config.set_receive_window_size(256 * 1024);
        config.set_max_buffer_size(1024 * 1024);
        config.set_window_update_mode(libp2p_yamux::WindowUpdateMode::on_read());
    }
    config
}

/// How to reach one maker.
#[derive(Clone)]
pub struct DialPlan {
    /// The provider that carries the stream. Sticky for a swap (TRANSPORTS).
    pub provider: Arc<dyn StreamProvider>,
    /// What the route must satisfy. An unsatisfied requirement refuses the
    /// dial; no other provider is tried (NET-8).
    pub requirements: Vec<Requirement>,
    /// The maker's address.
    pub address: Multiaddr,
    /// The peer the connection must authenticate as (NET-22).
    pub expected_peer: PeerId,
    /// Where the address came from (NET-47).
    pub source: AddressSource,
    /// Overrides the deadline of NET-16 (10 s, or 30 s for an onion target).
    pub upgrade_timeout: Option<Duration>,
}

impl core::fmt::Debug for DialPlan {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("DialPlan")
            .field("provider", &self.provider.id())
            .field("requirements", &self.requirements)
            .field("address", &self.address)
            .field("expected_peer", &self.expected_peer)
            .field("source", &self.source)
            .field("upgrade_timeout", &self.upgrade_timeout)
            .finish()
    }
}

fn error_chain(error: &(dyn std::error::Error + 'static)) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(inner) = source {
        let inner_text = inner.to_string();
        if !text.contains(&inner_text) {
            text.push_str(": ");
            text.push_str(&inner_text);
        }
        source = inner.source();
    }
    text
}

/// Dials the maker and runs the upgrade of NET section 3: multistream-select,
/// Noise XX with the taker's identity, Yamux with the limits of NET-14.
///
/// Refusals that need no network come first: an unsatisfied requirement,
/// then the address rules. The dial and the upgrade share one deadline
/// (NET-16).
///
/// SPEC-GAP(NET-16): the clause gives 10 s for the upgrade and "30 s or
/// more" as a local dial timeout for onion targets, without saying whether
/// the provider's dial counts against the 10 s on clearnet. Here one
/// deadline covers both, as in the upstream taker. See QUESTIONS.md, round
/// three, T3. The authenticated peer must be the expected one (NET-12,
/// NET-22); otherwise the connection is dropped and never used.
pub async fn establish(
    plan: &DialPlan,
    identity: &NetworkIdentity,
) -> Result<StreamMuxerBox, ConnectError> {
    bound_route(plan.provider.as_ref())?;
    let disclosure = plan.provider.disclosure();
    let missing: Vec<_> = plan
        .requirements
        .iter()
        .copied()
        .filter(|r| {
            let exposes = match r {
                Requirement::HideAddressFromPeer => {
                    disclosure.peer_learns == PeerLearns::UserAddress
                }
                Requirement::HidePeerFromOperator => {
                    disclosure.operator_learns == OperatorLearns::UserAddressAndDestination
                }
            };
            exposes || !plan.provider.satisfies(std::slice::from_ref(r))
        })
        .collect();
    if !missing.is_empty() || !plan.provider.satisfies(&plan.requirements) {
        return Err(ConnectError::RequirementsNotMet {
            provider: plan.provider.id(),
            missing,
        });
    }
    let target = dial_target(&plan.address, &plan.expected_peer, plan.source)?;
    let deadline = plan.upgrade_timeout.unwrap_or(if target.is_onion() {
        ONION_UPGRADE_TIMEOUT
    } else {
        UPGRADE_TIMEOUT
    });

    let noise = libp2p_noise::Config::new(identity.keypair())
        .map_err(|error| ConnectError::Upgrade(error_chain(&error)))?;
    let base = ProviderTransport::new(Arc::clone(&plan.provider), plan.expected_peer, plan.source);
    let dial_error = base.dial_error_slot();
    let mut transport = base
        .upgrade(Version::V1)
        .authenticate(noise)
        .multiplex(yamux_config())
        .boxed();
    let dial = transport
        .dial(
            plan.address.clone(),
            DialOpts {
                role: Endpoint::Dialer,
                port_use: PortUse::New,
            },
        )
        .map_err(|error| match error {
            TransportError::MultiaddrNotSupported(_) => ConnectError::Address(
                AddressRefusal::UnknownForm("the transport does not dial this address"),
            ),
            TransportError::Other(error) => ConnectError::Upgrade(error_chain(&error)),
        })?;

    // tokio's clock, not libp2p's timer, so that the deadline is testable.
    let outcome = tokio::time::timeout(deadline, dial).await;
    let (peer, muxer) = match outcome {
        Err(_elapsed) => return Err(ConnectError::TimedOut(deadline)),
        Ok(Err(error)) => {
            let typed = dial_error
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take();
            return Err(match typed {
                Some(dial) => ConnectError::Dial(dial),
                None => ConnectError::Upgrade(error_chain(&io::Error::other(error))),
            });
        }
        Ok(Ok(connected)) => connected,
    };
    if peer != plan.expected_peer {
        // NET-22: dropped here, never handed to a caller.
        drop(muxer);
        return Err(ConnectError::PeerMismatch {
            expected: plan.expected_peer,
            actual: peer,
        });
    }
    Ok(muxer)
}
