//! A REGTEST-ONLY taker harness: a Bitcoin wallet, chain access, storage
//! and the driver around the taker state machine of `eigenswap-core`, with
//! the networking of `eigenswap-net`, for swaps against a reference maker
//! in a private regtest environment.
//!
//! It refuses to run against anything else ([`guard`]). It is a test tool,
//! not a wallet: it keeps its keys in the clear in its data directory and
//! it does not build the Monero sweep. It is not part of any application
//! and of no shipping dependency graph.
#![forbid(unsafe_code)]

pub mod commands;
pub mod driver;
pub mod electrum;
pub mod guard;
pub mod hex;
pub mod live;
pub mod log;
pub mod monerod;
pub mod registry;
pub mod store;
pub mod swap;
pub mod sweep;
pub mod wallet;
pub mod wallet_rpc;

/// Why a command failed. See [`HarnessError::exit_code`] for the codes.
#[derive(Debug, thiserror::Error)]
pub enum HarnessError {
    /// The regtest guard refused.
    #[error(transparent)]
    Guard(#[from] guard::GuardRefusal),
    /// The command line is not understood.
    #[error("{0}")]
    Usage(String),
    /// The data directory failed or is not in the state the command needs.
    #[error(transparent)]
    Store(#[from] store::StoreError),
    /// The Electrum server failed.
    #[error(transparent)]
    Electrum(#[from] electrum::ElectrumError),
    /// The Monero daemon failed.
    #[error(transparent)]
    Monerod(#[from] monerod::MonerodError),
    /// The wallet refused.
    #[error(transparent)]
    Wallet(#[from] wallet::WalletRefusal),
    /// The maker could not be reached.
    #[error(transparent)]
    Connect(Box<eigenswap_net::transport::ConnectError>),
    /// A request to the maker failed.
    #[error(transparent)]
    Stream(Box<eigenswap_net::protocol::StreamError>),
    /// The swap could not be started.
    #[error("{0}")]
    Refused(String),
    /// Nothing is wrong that waiting or asking again would not cure: the
    /// maker did not answer, or the server has not caught up. Exit code 2.
    #[error("{0}")]
    Waiting(String),
}

impl From<eigenswap_net::transport::ConnectError> for HarnessError {
    fn from(error: eigenswap_net::transport::ConnectError) -> Self {
        Self::Connect(Box::new(error))
    }
}

impl From<eigenswap_net::protocol::StreamError> for HarnessError {
    fn from(error: eigenswap_net::protocol::StreamError) -> Self {
        Self::Stream(Box::new(error))
    }
}

impl HarnessError {
    /// The process exit code for this failure.
    #[must_use]
    pub const fn exit_code(&self) -> u8 {
        match self {
            Self::Guard(refusal) => refusal.exit_code(),
            // RVW-22: another process drives this data directory; nothing
            // is wrong, try again once it has finished.
            Self::Waiting(_) | Self::Store(store::StoreError::InUse(_)) => 2,
            // RVW-23: a source that cannot be read is not a failure of the
            // swap and not an ordinary wait.
            Self::Electrum(_) | Self::Monerod(_) => 4,
            _ => 1,
        }
    }
}
