//! Smirk Desktop's Tor connection (linking design W7, `docs/TRANSPORTS.md`
//! provider `desktop-tor`).
//!
//! An embedded arti client behind a SOCKS5 port on 127.0.0.1. Everything in
//! the desktop app that should leave over Tor (backend requests, swap
//! connections to makers) dials that port; the extension reaches it through
//! the desktop app later (W8).
//!
//! Rules this crate keeps:
//!
//! - **Nothing goes around Tor.** If arti is not ready, connections wait or
//!   fail; there is no clearnet fallback here or anywhere a caller can turn
//!   on by accident.
//! - **Names are resolved by Tor.** The SOCKS server never resolves a host
//!   name locally.
//! - **Isolation by credentials.** Different SOCKS username/password pairs
//!   never share a circuit; `eigenswap-net` uses random ones per swap.
//! - **Loopback only.** The port is random and bound to 127.0.0.1.
//! - **Adopt before managing.** [`socks::probe`] checks a Tor the user
//!   already runs (9050, or Tor Browser's 9150), which the app may use with
//!   the user's consent instead of starting its own. The app never stops a
//!   daemon it did not start.
//!
//! Default closed: nothing here runs until the desktop app starts it.

pub mod socks;
pub mod tor;

use std::sync::Arc;

use tokio::sync::watch;

pub use socks::{Limits, SocksServer};
pub use tor::{ArtiDialer, TorDirectories, TorError, TorStatus};

/// The embedded Tor client and the SOCKS5 port in front of it.
pub struct Connector {
    dialer: Arc<ArtiDialer>,
    socks: SocksServer,
    status: watch::Receiver<TorStatus>,
}

/// A failure to start the connector.
#[derive(Debug, thiserror::Error)]
pub enum ConnectorError {
    /// arti could not start.
    #[error(transparent)]
    Tor(#[from] TorError),
    /// The loopback port could not be opened.
    #[error("the local SOCKS port could not be opened: {0}")]
    Socks(#[from] std::io::Error),
}

impl Connector {
    /// Starts arti (bootstrapping in the background) and the SOCKS5 port.
    /// Must be called inside a tokio runtime.
    ///
    /// # Errors
    ///
    /// arti refused its directories or configuration, or the port could not
    /// be bound.
    pub async fn start(
        directories: &TorDirectories,
        limits: Limits,
    ) -> Result<Self, ConnectorError> {
        let (dialer, status) = ArtiDialer::start(directories)?;
        let dialer = Arc::new(dialer);
        let socks = SocksServer::start(dialer.clone(), limits).await?;
        Ok(Self {
            dialer,
            socks,
            status,
        })
    }

    /// Host the approved Desktop maker until the returned task is aborted.
    pub fn host_maker(&self, port: u16) -> Result<(String, tokio::task::JoinHandle<()>), TorError> {
        self.dialer.host_maker(port)
    }

    /// The SOCKS5 address to dial through, on 127.0.0.1.
    #[must_use]
    pub const fn socks_address(&self) -> std::net::SocketAddr {
        self.socks.address()
    }

    /// The bootstrap status, for the app's Tor status line.
    #[must_use]
    pub fn status(&self) -> watch::Receiver<TorStatus> {
        self.status.clone()
    }
}
