//! The dial interface of `docs/TRANSPORTS.md`: a provider turns a host and
//! port into an ordered byte stream, declares who learns what, and says
//! which requirements it satisfies.
//!
//! Protocol code names requirements, never a provider. A dial fails closed:
//! there is no fallback from one provider to another that discloses more
//! (NET-8, TRANSPORTS "Fail closed").

use std::{future::Future, io, net::SocketAddr, pin::Pin};

use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
};

use crate::{
    socks5::SocksError,
    target::{is_globally_routable, AddressSource, DialTarget, IpFamily, TargetHost},
};

/// What the caller needs from the route to a peer (TRANSPORTS).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Requirement {
    /// The peer must not learn the user's network address.
    HideAddressFromPeer,
    /// No server may learn the destination.
    HidePeerFromOperator,
}

/// What the peer at the far end learns about the user.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PeerLearns {
    /// The user's own network address (NET-8, NET-81).
    UserAddress,
    /// The exit of an anonymizing circuit.
    AnonymizingCircuit,
}

/// What a server between the user and the peer learns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OperatorLearns {
    /// There is no server in between.
    NoOperator,
    /// A server is involved and learns neither the user nor the destination.
    Nothing,
    /// The Tor gateway sees both the incoming connection and the selected maker.
    UserAddressAndDestination,
}

/// Who learns what when this provider carries a stream. Shown to the user.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Disclosure {
    /// What the peer learns.
    pub peer_learns: PeerLearns,
    /// What a server in between learns.
    pub operator_learns: OperatorLearns,
    /// One sentence for the user.
    pub summary: &'static str,
}

/// A configured backend operator and origin, pinned before dialing. The hash fits
/// the existing 64-byte provider field and keeps backend names out of swap logs.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GatewayBinding(String);

impl GatewayBinding {
    /// Binds the selected HTTPS origin and its operator-supplied instance ID.
    /// The capability read supplying that ID must use this same authenticated origin.
    pub fn new(origin: &url::Url, instance: &str) -> Result<Self, DialError> {
        if origin.scheme() != "https"
            || origin.host_str().is_none()
            || !origin.username().is_empty()
            || origin.password().is_some()
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
            || instance.is_empty()
            || instance.len() > 128
            || instance.chars().any(char::is_control)
        {
            return Err(DialError::GatewayIdentity);
        }
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        hash.update(b"smirk/backend-stream/v1\0");
        hash.update(origin.origin().ascii_serialization().as_bytes());
        hash.update([0]);
        hash.update(instance.as_bytes());
        Ok(Self(format!("{:x}", hash.finalize())))
    }
}

/// Disclosure for the extension-only maker gateway, independent of its availability.
pub const BACKEND_STREAM_DISCLOSURE: Disclosure = Disclosure {
    peer_learns: PeerLearns::AnonymizingCircuit,
    operator_learns: OperatorLearns::UserAddressAndDestination,
    summary:
        "Your gateway sees your address and the maker you select. The maker sees a Tor connection.",
};

/// Whether a provider can dial right now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderStatus {
    /// A dial can be attempted.
    Ready,
    /// The provider would work but the user has not agreed to what it discloses.
    NeedsConsent,
    /// The provider cannot dial. Never reported as ready on absent evidence.
    Unavailable,
}

/// A refusal or failure to open a byte stream.
#[derive(Debug, thiserror::Error)]
pub enum DialError {
    /// Routing through an operator requires a stable, configured identity.
    #[error("refused: the gateway needs an HTTPS origin and a valid instance identity")]
    GatewayIdentity,
    /// The direct provider was not explicitly allowed to expose the user's address.
    #[error("refused (NET-8): a direct connection shows the user's network address to the peer and was not explicitly allowed")]
    DirectNotAllowed,
    /// NET-8: an onion service cannot be reached without Tor.
    #[error("refused (NET-8): an onion address cannot be dialed without Tor, and no direct fallback is made")]
    OnionNeedsTor,
    /// NET-47: every address the name resolved to is non-routable.
    #[error("refused (NET-47): {name} resolves only to non-routable addresses")]
    ResolvesToNonRoutable {
        /// The name that was resolved.
        name: String,
    },
    /// The name did not resolve to any address of the wanted family.
    #[error("the name {name} has no usable address")]
    NoAddress {
        /// The name that was resolved.
        name: String,
    },
    /// The proxy is not on this machine.
    #[error("refused: the SOCKS5 proxy at {0} is not a loopback address; the destination would cross the network in the clear")]
    ProxyNotLoopback(SocketAddr),
    /// The SOCKS5 exchange failed or the proxy refused.
    #[error(transparent)]
    Socks(#[from] SocksError),
    /// The underlying connection failed.
    #[error("connection failed: {0}")]
    Io(#[from] io::Error),
}

/// An ordered, reliable byte stream to the target.
pub trait ByteStreamIo: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> ByteStreamIo for T {}

/// A boxed [`ByteStreamIo`].
pub type ByteStream = Box<dyn ByteStreamIo>;

/// A boxed future, so that the trait stays usable as `dyn StreamProvider`.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// A way to open byte streams (TRANSPORTS, "The dial interface").
///
/// Dropping the future returned by [`StreamProvider::dial`] abandons the
/// dial; that is the abort signal of the interface sketch.
pub trait StreamProvider: Send + Sync + 'static {
    /// A stable name for logs and for the swap record ("sticky per swap").
    fn id(&self) -> &'static str;

    /// Configured identity for an operator-routed stream. Immutable for this provider.
    fn gateway_binding(&self) -> Option<&GatewayBinding> {
        None
    }

    /// Who learns what. Shown to the user before first use.
    fn disclosure(&self) -> Disclosure;

    /// Whether every listed requirement holds for streams of this provider.
    fn satisfies(&self, requirements: &[Requirement]) -> bool;

    /// Whether a dial can be attempted now.
    fn status(&self) -> BoxFuture<'_, ProviderStatus>;

    /// Opens a stream. Fails closed: an error is final for this provider.
    fn dial(&self, target: DialTarget) -> BoxFuture<'_, Result<ByteStream, DialError>>;
}

pub(crate) fn bound_route(provider: &dyn StreamProvider) -> Result<&str, DialError> {
    match (
        provider.disclosure().operator_learns,
        provider.gateway_binding(),
    ) {
        (OperatorLearns::UserAddressAndDestination, Some(binding)) => Ok(&binding.0),
        (OperatorLearns::UserAddressAndDestination, None) | (_, Some(_)) => {
            Err(DialError::GatewayIdentity)
        }
        (_, None) => Ok(provider.id()),
    }
}

/// The explicit allowance a caller must construct to use [`DirectTcp`].
///
/// It has one variant with a long name on purpose: the allowance has to be
/// spelled out at the call site.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DirectAllowance {
    /// The caller accepts that every peer dialed learns the user's network
    /// address (NET-8, NET-81).
    PeerLearnsUserAddress,
}

/// Plain TCP from this machine, with the system resolver (NET-4).
///
/// Intended for regtest and tests. It shows the user's address to every
/// peer it dials, satisfies no requirement, cannot reach onion services,
/// and refuses every dial unless it was built with a [`DirectAllowance`].
#[derive(Clone, Copy, Debug, Default)]
pub struct DirectTcp {
    allowance: Option<DirectAllowance>,
}

impl DirectTcp {
    /// A provider that refuses every dial. This is the default.
    #[must_use]
    pub const fn refusing() -> Self {
        Self { allowance: None }
    }

    /// A provider that dials, exposing the user's address to each peer.
    #[must_use]
    pub const fn allowed(allowance: DirectAllowance) -> Self {
        Self {
            allowance: Some(allowance),
        }
    }

    async fn connect(target: DialTarget) -> Result<ByteStream, DialError> {
        let untrusted = target.source() == AddressSource::Untrusted;
        let candidates: Vec<SocketAddr> = match target.host() {
            TargetHost::Onion(_) => return Err(DialError::OnionNeedsTor),
            // The range rule was applied when the target was formed.
            TargetHost::Ip(ip) => vec![SocketAddr::new(*ip, target.port())],
            TargetHost::Dns { name, family } => {
                let resolved: Vec<SocketAddr> =
                    tokio::net::lookup_host((name.as_str(), target.port()))
                        .await?
                        .collect();
                select_addresses(name, *family, untrusted, resolved)?
            }
        };
        let mut last_error = None;
        for address in candidates {
            match TcpStream::connect(address).await {
                Ok(stream) => {
                    // NET-4.
                    stream.set_nodelay(true)?;
                    return Ok(Box::new(stream));
                }
                Err(error) => last_error = Some(error),
            }
        }
        Err(last_error
            .unwrap_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no address to connect to"))
            .into())
    }
}

/// Picks the addresses a resolved name may be dialed at: the wanted family
/// only, and for an untrusted source only globally routable ones (NET-47,
/// connect-time rule).
fn select_addresses(
    name: &str,
    family: Option<IpFamily>,
    untrusted: bool,
    resolved: Vec<SocketAddr>,
) -> Result<Vec<SocketAddr>, DialError> {
    let of_family: Vec<SocketAddr> = resolved
        .into_iter()
        .filter(|address| match family {
            None => true,
            Some(IpFamily::V4) => address.is_ipv4(),
            Some(IpFamily::V6) => address.is_ipv6(),
        })
        .collect();
    if of_family.is_empty() {
        return Err(DialError::NoAddress {
            name: name.to_owned(),
        });
    }
    let usable: Vec<SocketAddr> = of_family
        .into_iter()
        .filter(|address| !untrusted || is_globally_routable(address.ip()))
        .collect();
    if usable.is_empty() {
        return Err(DialError::ResolvesToNonRoutable {
            name: name.to_owned(),
        });
    }
    Ok(usable)
}

impl StreamProvider for DirectTcp {
    fn id(&self) -> &'static str {
        "direct-tcp"
    }

    fn disclosure(&self) -> Disclosure {
        Disclosure {
            peer_learns: PeerLearns::UserAddress,
            operator_learns: OperatorLearns::NoOperator,
            summary: "Direct connection: the peer, and anyone on the path, sees this device's network address.",
        }
    }

    fn satisfies(&self, requirements: &[Requirement]) -> bool {
        // Hides nothing from the peer; a DNS name is also shown to the resolver.
        requirements.is_empty()
    }

    fn status(&self) -> BoxFuture<'_, ProviderStatus> {
        let status = if self.allowance.is_some() {
            ProviderStatus::Ready
        } else {
            ProviderStatus::NeedsConsent
        };
        Box::pin(async move { status })
    }

    fn dial(&self, target: DialTarget) -> BoxFuture<'_, Result<ByteStream, DialError>> {
        let allowed = self.allowance.is_some();
        Box::pin(async move {
            // The cheap refusal comes before any resolution or connection.
            if !allowed {
                return Err(DialError::DirectNotAllowed);
            }
            Self::connect(target).await
        })
    }
}

#[cfg(test)]
mod tests {
    use std::net::{IpAddr, Ipv4Addr};

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    async fn listener() -> (TcpListener, DialTarget) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .expect("binds");
        let port = listener.local_addr().expect("bound").port();
        let target = DialTarget::ip(IpAddr::V4(Ipv4Addr::LOCALHOST), port, AddressSource::User)
            .expect("user-supplied loopback");
        (listener, target)
    }

    #[tokio::test]
    async fn direct_refuses_without_the_explicit_allowance() {
        let (listener, target) = listener().await;
        let provider = DirectTcp::default();
        assert_eq!(provider.status().await, ProviderStatus::NeedsConsent);
        assert!(matches!(
            provider.dial(target.clone()).await,
            Err(DialError::DirectNotAllowed)
        ));
        // Nothing reached the listener.
        let accepted =
            tokio::time::timeout(std::time::Duration::from_millis(50), listener.accept()).await;
        assert!(accepted.is_err(), "no connection may have been made");

        // The same target with the allowance connects and carries bytes.
        let provider = DirectTcp::allowed(DirectAllowance::PeerLearnsUserAddress);
        assert_eq!(provider.status().await, ProviderStatus::Ready);
        let (stream, accepted) = tokio::join!(provider.dial(target), listener.accept());
        let mut stream = stream.expect("connects");
        let (mut peer, _) = accepted.expect("accepted");
        stream.write_all(b"ping").await.expect("writes");
        let mut buffer = [0u8; 4];
        peer.read_exact(&mut buffer).await.expect("reads");
        assert_eq!(&buffer, b"ping");
    }

    #[tokio::test]
    async fn direct_declares_what_it_exposes() {
        let provider = DirectTcp::allowed(DirectAllowance::PeerLearnsUserAddress);
        assert_eq!(provider.disclosure().peer_learns, PeerLearns::UserAddress);
        assert!(provider.satisfies(&[]));
        assert!(!provider.satisfies(&[Requirement::HideAddressFromPeer]));
        assert!(!provider.satisfies(&[Requirement::HidePeerFromOperator]));
    }

    #[tokio::test]
    async fn direct_never_dials_an_onion_service() {
        // NET-8: no fallback, and no resolver is asked about the name.
        let provider = DirectTcp::allowed(DirectAllowance::PeerLearnsUserAddress);
        let target = DialTarget::onion(
            "3xl2zfur4tpebogsrgn3l7l2illzkhwi3755jplmycmn4q77nxsrl6qd",
            9939,
            AddressSource::User,
        )
        .expect("valid");
        assert!(matches!(
            provider.dial(target).await,
            Err(DialError::OnionNeedsTor)
        ));
    }

    #[test]
    fn an_untrusted_name_that_resolves_locally_is_refused() {
        // NET-47, connect-time rule, without asking any resolver.
        let address = |text: &str| -> SocketAddr { text.parse().expect("an address") };
        let local = vec![
            address("127.0.0.1:9939"),
            address("[::1]:9939"),
            address("10.0.0.7:9939"),
        ];
        assert!(matches!(
            select_addresses("evil.example", None, true, local.clone()),
            Err(DialError::ResolvesToNonRoutable { .. })
        ));
        // The user's own names may point anywhere.
        assert_eq!(
            select_addresses("evil.example", None, false, local.clone()).expect("allowed"),
            local
        );
        // Mixed answers: only the routable ones are dialed.
        let mixed = vec![
            address("192.168.1.9:1"),
            address("1.1.1.1:1"),
            address("[2606:4700::1111]:1"),
        ];
        assert_eq!(
            select_addresses("mixed.example", None, true, mixed.clone()).expect("one is routable"),
            vec![address("1.1.1.1:1"), address("[2606:4700::1111]:1")]
        );
        assert_eq!(
            select_addresses("mixed.example", Some(IpFamily::V6), true, mixed.clone())
                .expect("one is routable"),
            vec![address("[2606:4700::1111]:1")]
        );
        assert!(matches!(
            select_addresses(
                "v4only.example",
                Some(IpFamily::V6),
                false,
                vec![address("1.1.1.1:1")]
            ),
            Err(DialError::NoAddress { .. })
        ));
        assert!(matches!(
            select_addresses("empty.example", None, false, Vec::new()),
            Err(DialError::NoAddress { .. })
        ));
    }
}
