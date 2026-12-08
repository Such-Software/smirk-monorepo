//! The regtest guard. Nothing in this crate talks to a chain or to a maker
//! without an [`Environment`], and an environment exists only when
//!
//! - both chain endpoints and every direct maker or proxy socket are on loopback, and
//! - the Electrum server's block 0 is Bitcoin regtest's genesis block, and
//! - the Monero daemon says it is a private test chain.
//!
//! RVW-18: `resume` and `status` must reach the Bitcoin timelock actions
//! even while the Monero daemon is down. For them
//! [`Environment::open_for_resume`] accepts a daemon that does not answer:
//! its client is then left unverified and refuses every call for the rest
//! of the run, so nothing is ever sent to a daemon the guard has not
//! checked. A daemon that answers and is on a public network is refused as
//! always.
//!
//! Desktop can address a maker through its configured Tor listener. The CLI
//! accepts a local maker only. Neither path can change either chain identity. The swap parameters are the regtest profile, fixed in code.

use std::net::SocketAddr;

use eigenswap_core::params::{NetworkProfile, SwapNetwork};
use libp2p_identity::PeerId;

use crate::{electrum::Electrum, monerod::Monerod};

/// The hash of Bitcoin regtest's genesis block, as block explorers print it.
pub const REGTEST_GENESIS_HASH: &str =
    "0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206";

/// A refusal of the guard. Exit code 3, or 4 when a source did not answer
/// at all (RVW-23).
#[derive(Debug, thiserror::Error)]
pub enum GuardRefusal {
    /// The endpoint is not an IP literal with a port.
    #[error("refused (regtest guard): the {what} endpoint {text:?} is not an IP address and port; host names are never resolved")]
    NotAnAddress {
        /// Which endpoint.
        what: &'static str,
        /// What was given.
        text: String,
    },
    /// The endpoint is not on the loopback interface.
    #[error("refused (regtest guard): the {what} endpoint {address} is not a loopback address; this tool only talks to a private regtest environment on this machine")]
    NotLoopback {
        /// Which endpoint.
        what: &'static str,
        /// The address.
        address: SocketAddr,
    },
    /// The Electrum server could not be asked for its genesis block.
    #[error(
        "refused (regtest guard): the Electrum server did not prove which chain it serves: {0}"
    )]
    GenesisUnknown(String),
    /// The Electrum server serves another chain.
    #[error("refused (regtest guard): the Electrum server's genesis block is {found}, not Bitcoin regtest's ({REGTEST_GENESIS_HASH}); this tool cannot be used on any other network")]
    NotRegtest {
        /// The genesis hash the server reported.
        found: String,
    },
    /// The Monero daemon could not be asked which network it is on.
    #[error("refused (regtest guard): the Monero daemon did not say which network it is on: {0}")]
    MoneroUnknown(String),
    /// The Monero daemon is on a public network.
    #[error("refused (regtest guard): the Monero daemon reports network type {found:?}, not a private test chain (\"fakechain\")")]
    MoneroNotPrivate {
        /// The network type the daemon reported.
        found: String,
    },
}

/// A socket address that is known to be on the loopback interface.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Loopback(SocketAddr);

impl Loopback {
    /// Parses `ip:port` and refuses anything that is not loopback. A host
    /// name is refused without being resolved.
    pub fn parse(what: &'static str, text: &str) -> Result<Self, GuardRefusal> {
        let address: SocketAddr = text.parse().map_err(|_| GuardRefusal::NotAnAddress {
            what,
            text: text.to_owned(),
        })?;
        if !address.ip().is_loopback() {
            return Err(GuardRefusal::NotLoopback { what, address });
        }
        Ok(Self(address))
    }

    /// The address.
    #[must_use]
    pub const fn address(&self) -> SocketAddr {
        self.0
    }
}

/// Maker selected by the user. The CLI accepts only the loopback variant.
#[derive(Clone, Copy, Debug)]
pub enum MakerRoute {
    /// A private maker on this machine.
    Local(Loopback),
    /// A v3 onion service reached through the current Desktop Tor listener.
    Onion {
        /// Binary onion service identifier.
        service: [u8; 35],
        /// Remote onion service port.
        port: u16,
        /// Currently configured local Tor listener, absent when Tor is off.
        proxy: Option<Loopback>,
    },
}

impl MakerRoute {
    /// The durable maker address excludes the session's local Tor port.
    pub fn address(self) -> String {
        match self {
            Self::Local(local) => local.address().to_string(),
            Self::Onion { service, port, .. } => {
                multiaddr::Multiaddr::from(multiaddr::Protocol::Onion3((service, port).into()))
                    .to_string()
            }
        }
    }
}

/// Both chain sources always use the guarded loopback interface.
#[derive(Clone, Copy, Debug)]
pub struct Endpoints {
    /// The Electrum server.
    pub electrum: Loopback,
    /// The Monero daemon's RPC.
    pub monerod: Loopback,
    /// The maker's libp2p port.
    pub maker: MakerRoute,
    /// The maker's peer ID.
    pub maker_peer: PeerId,
}

impl Endpoints {
    /// The maker address and peer come from the decrypted swap record. Chain
    /// RPC and the Tor listener must remain on loopback in this build.
    pub fn for_wallet(
        electrum: &str,
        monero: &str,
        address: &str,
        peer: &[u8],
        socks: SocketAddr,
    ) -> Result<Self, String> {
        let addr: multiaddr::Multiaddr = address
            .parse()
            .map_err(|_| "Invalid saved maker address.")?;
        let mut parts = addr.iter();
        let (Some(multiaddr::Protocol::Onion3(onion)), None) = (parts.next(), parts.next()) else {
            return Err("The saved maker requires a v3 onion service.".into());
        };
        let local = |what, value: &str| Loopback::parse(what, value).map_err(|e| e.to_string());
        Ok(Self {
            electrum: local("Electrum", electrum)?,
            monerod: local("Monero", monero)?,
            maker: MakerRoute::Onion {
                service: *onion.hash(),
                port: onion.port(),
                proxy: Some(local("Tor", &socks.to_string())?),
            },
            maker_peer: PeerId::from_bytes(peer).map_err(|_| "Invalid saved maker peer.")?,
        })
    }
}

/// The mark of an environment that went through [`Environment::open`].
#[derive(Debug)]
struct GuardPassed(());

/// A regtest environment that passed the guard.
pub struct Environment {
    /// The Electrum client.
    pub electrum: Electrum,
    /// The Monero daemon client.
    pub monerod: Monerod,
    /// The endpoints.
    pub endpoints: Endpoints,
    /// RVW-18: why the Monero daemon is not used in this run, when it did
    /// not answer the guard.
    pub monero_unavailable: Option<String>,
    passed: GuardPassed,
}

impl GuardRefusal {
    /// RVW-23: a source that did not answer is "sources unreachable" (4),
    /// not a refusal; every other refusal is 3.
    #[must_use]
    pub const fn exit_code(&self) -> u8 {
        match self {
            Self::GenesisUnknown(_) | Self::MoneroUnknown(_) => 4,
            _ => 3,
        }
    }
}

impl Environment {
    /// Connects and runs the guard. This is the only way to obtain an
    /// environment.
    pub async fn open(endpoints: Endpoints) -> Result<Self, GuardRefusal> {
        Self::open_with(endpoints, false).await
    }

    /// The guard for `resume` and `status` (RVW-18): a Monero daemon that
    /// does not answer leaves Monero unused for this run instead of
    /// stopping the Bitcoin side. See the module documentation.
    pub async fn open_for_resume(endpoints: Endpoints) -> Result<Self, GuardRefusal> {
        Self::open_with(endpoints, true).await
    }

    async fn open_with(endpoints: Endpoints, monero_optional: bool) -> Result<Self, GuardRefusal> {
        let mut electrum = Electrum::connect(endpoints.electrum);
        let found = electrum
            .genesis_hash()
            .await
            .map_err(|error| GuardRefusal::GenesisUnknown(error.to_string()))?;
        if found != REGTEST_GENESIS_HASH {
            return Err(GuardRefusal::NotRegtest { found });
        }
        let unverified = Monerod::unverified(endpoints.monerod);
        let (monerod, monero_unavailable) = match unverified.network_info().await {
            Ok(info) => {
                if info.nettype != "fakechain" || info.public_network {
                    return Err(GuardRefusal::MoneroNotPrivate {
                        found: info.nettype,
                    });
                }
                (unverified.verified(), None)
            }
            Err(error) if monero_optional => (unverified, Some(error.to_string())),
            Err(error) => return Err(GuardRefusal::MoneroUnknown(error.to_string())),
        };
        Ok(Self {
            electrum,
            monerod,
            endpoints,
            monero_unavailable,
            passed: GuardPassed(()),
        })
    }

    /// Whether the guard ran. Always true: there is no other constructor.
    #[must_use]
    pub const fn guard_passed(&self) -> bool {
        matches!(self.passed, GuardPassed(()))
    }

    /// The swap parameters: always the regtest profile.
    #[must_use]
    pub fn profile() -> NetworkProfile {
        SwapNetwork::Regtest.profile()
    }
}
