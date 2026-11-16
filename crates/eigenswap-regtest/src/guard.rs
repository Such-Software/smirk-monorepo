//! The regtest guard. Nothing in this crate talks to a chain or to a maker
//! without an [`Environment`], and an environment exists only when
//!
//! - every endpoint is an IP literal on the loopback interface, and
//! - the Electrum server's block 0 is Bitcoin regtest's genesis block, and
//! - the Monero daemon says it is a private test chain.
//!
//! There is no flag, environment variable or build option that relaxes any
//! of the three. The swap parameters are the regtest profile, fixed in code.

use std::net::SocketAddr;

use eigenswap_core::params::{NetworkProfile, SwapNetwork};
use libp2p_identity::PeerId;

use crate::{electrum::Electrum, monerod::Monerod};

/// The hash of Bitcoin regtest's genesis block, as block explorers print it.
pub const REGTEST_GENESIS_HASH: &str =
    "0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206";

/// A refusal of the guard. Exit code 3.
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

/// Where the four services are. All loopback by construction.
#[derive(Clone, Copy, Debug)]
pub struct Endpoints {
    /// The Electrum server.
    pub electrum: Loopback,
    /// The Monero daemon's RPC.
    pub monerod: Loopback,
    /// The maker's libp2p port.
    pub maker: Loopback,
    /// The maker's peer ID.
    pub maker_peer: PeerId,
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
    passed: GuardPassed,
}

impl Environment {
    /// Connects and runs the guard. This is the only way to obtain an
    /// environment.
    pub async fn open(endpoints: Endpoints) -> Result<Self, GuardRefusal> {
        let mut electrum = Electrum::connect(endpoints.electrum);
        let found = electrum
            .genesis_hash()
            .await
            .map_err(|error| GuardRefusal::GenesisUnknown(error.to_string()))?;
        if found != REGTEST_GENESIS_HASH {
            return Err(GuardRefusal::NotRegtest { found });
        }
        let monerod = Monerod::new(endpoints.monerod);
        let info = monerod
            .info()
            .await
            .map_err(|error| GuardRefusal::MoneroUnknown(error.to_string()))?;
        if info.nettype != "fakechain" || info.public_network {
            return Err(GuardRefusal::MoneroNotPrivate {
                found: info.nettype,
            });
        }
        Ok(Self {
            electrum,
            monerod,
            endpoints,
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
