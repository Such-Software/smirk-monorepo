//! The embedded Tor client: arti, bootstrapped in the background, behind
//! the [`Dialer`] interface of the SOCKS5 server.

use std::{
    collections::HashMap,
    future::Future,
    io,
    path::PathBuf,
    pin::Pin,
    sync::{Arc, Mutex},
};

use arti_client::{
    config::{BoolOrAuto, TorClientConfigBuilder},
    BootstrapBehavior, DangerouslyIntoTorAddr, IntoTorAddr, IsolationToken, StreamPrefs, TorClient,
};
use futures::StreamExt;
use tokio::sync::watch;
use tor_rtcompat::PreferredRuntime;

use crate::socks::{Dialed, Dialer, IsolationKey, Stream, Target};

/// Where arti keeps its state and its directory cache. Both belong to the
/// desktop app's data directory; nothing is written elsewhere.
#[derive(Clone, Debug)]
pub struct TorDirectories {
    /// Guards and other long-lived state.
    pub state: PathBuf,
    /// The consensus and descriptors, about 2 MB fetched on first start.
    pub cache: PathBuf,
}

/// How far the embedded client has come.
#[derive(Clone, Debug, PartialEq)]
pub enum TorStatus {
    /// Bootstrapping; `fraction` runs from 0 to 1.
    Starting {
        /// arti's own estimate.
        fraction: f32,
        /// Why it is not progressing, when arti knows.
        blocked: Option<String>,
    },
    /// Circuits can be built.
    Ready,
    /// Bootstrap failed. Connections keep failing until the client is
    /// started again; nothing goes around Tor.
    Failed(String),
}

/// A failure to start the embedded client.
#[derive(Debug, thiserror::Error)]
pub enum TorError {
    /// The configuration was refused.
    #[error("the Tor client configuration is invalid: {0}")]
    Config(String),
    /// The client could not be created.
    #[error("the Tor client could not start: {0}")]
    Start(String),
}

/// The embedded client as a [`Dialer`]. Each [`IsolationKey`] gets its own
/// arti isolation token, so connections with different SOCKS credentials
/// never share a circuit.
pub struct ArtiDialer {
    client: Arc<TorClient<PreferredRuntime>>,
    groups: Mutex<HashMap<IsolationKey, IsolationToken>>,
}

impl ArtiDialer {
    /// Creates the client and starts bootstrapping it in the background on
    /// the current tokio runtime. Returns at once, with the status the
    /// desktop app shows; connections wait for the bootstrap.
    ///
    /// # Errors
    ///
    /// The directories or the configuration are refused, or arti cannot be
    /// created.
    pub fn start(
        directories: &TorDirectories,
    ) -> Result<(Self, watch::Receiver<TorStatus>), TorError> {
        // arti refuses to run without a rustls crypto provider. Install
        // ring unless the application already chose one; an error here only
        // means one is installed.
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let config =
            TorClientConfigBuilder::from_directories(&directories.state, &directories.cache)
                .build()
                .map_err(|error| TorError::Config(error.to_string()))?;
        let client = TorClient::builder()
            .config(config)
            .bootstrap_behavior(BootstrapBehavior::OnDemand)
            .create_unbootstrapped()
            .map_err(|error| TorError::Start(error.to_string()))?;

        let (status, watcher) = watch::channel(TorStatus::Starting {
            fraction: 0.0,
            blocked: None,
        });
        let mut events = client.bootstrap_events();
        let progress = status.clone();
        tokio::spawn(async move {
            while let Some(event) = events.next().await {
                let next = if event.ready_for_traffic() {
                    TorStatus::Ready
                } else {
                    TorStatus::Starting {
                        fraction: event.as_frac(),
                        blocked: event.blocked().map(|blockage| blockage.to_string()),
                    }
                };
                // A failure reported by the bootstrap itself stays shown.
                if !matches!(*progress.borrow(), TorStatus::Failed(_)) {
                    progress.send_replace(next);
                }
            }
        });
        let bootstrapping = Arc::clone(&client);
        tokio::spawn(async move {
            if let Err(error) = bootstrapping.bootstrap().await {
                status.send_replace(TorStatus::Failed(error.to_string()));
            }
        });
        Ok((
            Self {
                client,
                groups: Mutex::new(HashMap::new()),
            },
            watcher,
        ))
    }

    pub(crate) fn host_maker(
        &self,
        port: u16,
    ) -> Result<(String, tokio::task::JoinHandle<()>), TorError> {
        use safelog::DisplayRedacted;
        use tor_cell::relaycell::msg::{Connected, End};
        use tor_hsservice::{config::OnionServiceConfigBuilder, handle_rend_requests};
        use tor_proto::stream::IncomingStreamRequest;
        if port == 0 {
            return Err(TorError::Config("a maker listener is required".into()));
        }
        let config = OnionServiceConfigBuilder::default()
            .nickname("eigenswap-maker".parse().expect("static onion nickname"))
            .build()
            .map_err(|e| TorError::Config(e.to_string()))?;
        let (service, requests) = self
            .client
            .launch_onion_service(config)
            .map_err(|e| TorError::Start(e.to_string()))?
            .ok_or_else(|| TorError::Config("onion hosting is disabled".into()))?;
        let address = service
            .onion_address()
            .ok_or_else(|| TorError::Start("maker onion address unavailable".into()))?
            .display_unredacted()
            .to_string();
        let task = tokio::spawn(async move {
            let _service = service;
            handle_rend_requests(requests).for_each_concurrent(8, move |request| async move {
                if !matches!(request.request(), IncomingStreamRequest::Begin(begin) if begin.port() == port) {
                    let _ = request.reject(End::new_misc()).await;
                    return;
                }
                let Ok(mut local) = tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).await else {
                    let _ = request.reject(End::new_misc()).await;
                    return;
                };
                if let Ok(mut stream) = request.accept(Connected::new_empty()).await {
                    let _ = tokio::io::copy_bidirectional(&mut stream, &mut local).await;
                }
            }).await;
        });
        Ok((address, task))
    }

    fn token(&self, key: IsolationKey) -> IsolationToken {
        let mut groups = self
            .groups
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *groups.entry(key).or_insert_with(IsolationToken::new)
    }
}

fn to_io(error: arti_client::Error) -> io::Error {
    io::Error::other(error)
}

impl Dialer for ArtiDialer {
    fn connect(
        &self,
        target: Target,
        isolation: IsolationKey,
    ) -> Pin<Box<dyn Future<Output = Dialed> + Send + '_>> {
        Box::pin(async move {
            let mut prefs = StreamPrefs::new();
            prefs.set_isolation(self.token(isolation));
            prefs.connect_to_onion_services(BoolOrAuto::Explicit(true));
            // Never a local address through Tor: an exit cannot reach one,
            // and asking would only disclose it.
            prefs.connect_to_local_addrs(BoolOrAuto::Explicit(false));
            let address = match target {
                Target::Name(name, port) => (name.as_str(), port)
                    .into_tor_addr()
                    .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?,
                // The client resolved this itself; Tor can still carry it.
                Target::Address(address) => address
                    .into_tor_addr_dangerously()
                    .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?,
            };
            let stream = self
                .client
                .connect_with_prefs(address, &prefs)
                .await
                .map_err(to_io)?;
            Ok(Box::new(stream) as Box<dyn Stream>)
        })
    }
}
