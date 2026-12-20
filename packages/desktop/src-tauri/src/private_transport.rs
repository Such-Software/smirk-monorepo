//! Private transport (v0.3.3 T2): Tor for the desktop wallet's own traffic.
//!
//! The wallet window asks for one of two modes, each only after the user
//! chose it:
//!
//! - **managed**: the `smirk-connector` sidecar (arti in its own process,
//!   with its own lock), state and cache in the app's data directory. It
//!   exits when the app closes its stdin or dies;
//! - **adopted**: a Tor the user already runs on 9050 (tor) or 9150 (Tor
//!   Browser), checked with a SOCKS greeting first. The app never stops a
//!   daemon it did not start.
//!
//! HTTP goes through [`fetch`], which serves only the origins the wallet
//! registered with [`set_routes`] (its backend's canonical URL and onion),
//! never follows redirects, and fails when Tor is off or not answering.
//! There is no clearnet fallback in this module: a caller that wants one
//! must not use it.
//!
//! Default closed twice: the `private-transport` feature is off in builds,
//! and nothing starts until the wallet window asks.

use std::{
    collections::BTreeSet,
    net::SocketAddr,
    sync::{Arc, Mutex as StdMutex},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use tauri::Manager;
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::Mutex,
};

/// Loopback ports reserved for detecting a user-selected SOCKS listener.
/// A port number and handshake are not proof of the listener's identity.
pub const LOCAL_TOR_PORTS: [u16; 2] = [9050, 9150];
/// The largest response body handed back to the wallet.
const MAX_BODY: usize = 16 * 1024 * 1024;
/// One request, end to end. Onion services can take tens of seconds on a
/// cold circuit, and bootstrap may still be running.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(180);
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
/// How long the sidecar may take to open its SOCKS port. Bootstrap itself
/// continues in the background and is reported as status.
const SIDECAR_START_TIMEOUT: Duration = Duration::from_secs(30);
/// The sidecar's name in `bundle.externalBin`.
#[cfg(not(windows))]
const SIDECAR: &str = "smirk-connector";

/// Whether a SOCKS5 server answers at `address`: a greeting offering no
/// authentication must come back accepted. This does not identify Tor.
async fn probe(address: SocketAddr, within: Duration) -> bool {
    let attempt = async {
        let mut stream = TcpStream::connect(address).await?;
        stream.write_all(&[5, 1, 0]).await?;
        let mut answer = [0u8; 2];
        stream.read_exact(&mut answer).await?;
        Ok::<_, std::io::Error>(answer == [5, 0])
    };
    matches!(tokio::time::timeout(within, attempt).await, Ok(Ok(true)))
}

#[path = "private_transport_ws.rs"]
mod ws;

type Result<T> = std::result::Result<T, String>;

fn fail(reason: impl Into<String>) -> String {
    reason.into()
}

/// Only the bundled main wallet window may drive this, as for the other
/// native commands.
fn caller(webview: &tauri::Webview) -> Result<()> {
    let url = webview.url().map_err(|_| fail("origin-unavailable"))?;
    let bundled = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"));
    if webview.label() != "main" || webview.window().label() != "main" || !bundled {
        return Err(fail("bundled-main-required"));
    }
    Ok(())
}

/// The running sidecar: its SOCKS port and its last reported status.
struct Sidecar {
    child: Option<CommandChild>,
    maker: tokio::sync::watch::Receiver<Option<(u64, Result<String>)>>,
    socks: SocketAddr,
    status: Arc<StdMutex<StatusView>>,
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        // Closing our end of its stdin would stop it too; killing is
        // immediate and also covers a sidecar that stopped reading.
        if let Some(child) = self.child.take() {
            let _ = child.kill();
        }
    }
}

enum Mode {
    Off,
    Managed(Sidecar),
    Adopted(SocketAddr),
}

struct Inner {
    mode: Mode,
    routes: BTreeSet<String>,
    browser_backend: Option<LinkedBackend>,
}

/// The transport's state, owned by the plugin.
pub struct Owner(Mutex<Inner>);

impl Default for Owner {
    fn default() -> Self {
        Self(Mutex::new(Inner {
            mode: Mode::Off,
            routes: BTreeSet::new(),
            browser_backend: None,
        }))
    }
}

/// What the wallet's Tor status line shows.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum StatusView {
    /// Tor is not in use.
    Off,
    /// The embedded client is bootstrapping.
    Starting {
        /// From 0 to 1.
        fraction: f32,
        /// Why it is stuck, when known.
        blocked: Option<String>,
    },
    /// The selected route is ready to accept requests.
    Ready {
        /// A user-selected local SOCKS listener.
        adopted: bool,
    },
    /// The selected route is unavailable. The choice stays selected.
    Failed {
        /// An availability reason.
        reason: String,
    },
}

fn view(mode: &Mode) -> StatusView {
    match mode {
        Mode::Off => StatusView::Off,
        Mode::Adopted(_) => StatusView::Ready { adopted: true },
        Mode::Managed(sidecar) => sidecar
            .status
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone(),
    }
}

/// One stdout line of the sidecar, as `smirk-connector`'s `src/main.rs`
/// documents it. Unknown lines are ignored.
enum SidecarLine {
    Listening(SocketAddr),
    Maker(u64, Result<String>),
    Status(StatusView),
    Error(String),
}

fn parse_sidecar_line(line: &[u8]) -> Option<SidecarLine> {
    let value: serde_json::Value = serde_json::from_slice(line).ok()?;
    let text = |key: &str| value.get(key).and_then(serde_json::Value::as_str);
    match text("event")? {
        "maker" => {
            let id = value.get("id")?.as_u64()?;
            let address = text("address").filter(|host| is_onion_host(host)).map(str::to_owned)
                .ok_or_else(|| "Tor could not start the maker onion service.".to_string());
            Some(SidecarLine::Maker(id, address))
        }
        "listening" => {
            let socks: SocketAddr = text("socks")?.parse().ok()?;
            // The sidecar binds loopback only; anything else is not ours.
            socks
                .ip()
                .is_loopback()
                .then_some(SidecarLine::Listening(socks))
        }
        "status" => Some(SidecarLine::Status(match text("state")? {
            "starting" => StatusView::Starting {
                fraction: value.get("fraction")?.as_f64()? as f32,
                blocked: text("blocked").map(str::to_owned),
            },
            "ready" => StatusView::Ready { adopted: false },
            "failed" => StatusView::Failed {
                reason: text("reason").unwrap_or("unknown").to_owned(),
            },
            _ => return None,
        })),
        "error" => Some(SidecarLine::Error(
            text("reason").unwrap_or("unknown").to_owned(),
        )),
        _ => None,
    }
}

/// Starts the sidecar and waits for its SOCKS port. Its later status lines
/// keep `status` current; if it ends, the status says so and requests fail.
async fn start_sidecar(app: &tauri::AppHandle, root: &std::path::Path) -> Result<Sidecar> {
    let state = root.join("state");
    let cache = root.join("cache");
    #[cfg(windows)]
    let image = crate::wallet_store::connector_image(
        root,
        include_bytes!(env!("SMIRK_EMBEDDED_CONNECTOR")),
    )
    .map_err(|e| fail(format!("tor-sidecar-unavailable: {e}")))?;
    #[cfg(windows)]
    let command = app
        .shell()
        .command(&image.path)
        .current_dir(image.path.parent().expect("connector directory"));
    #[cfg(not(windows))]
    let command = app
        .shell()
        .sidecar(SIDECAR)
        .map_err(|error| fail(format!("tor-sidecar-unavailable: {error}")))?;
    let (mut events, child) = command
        .args([
            "tor".as_ref(),
            "--state".as_ref(),
            state.as_os_str(),
            "--cache".as_ref(),
            cache.as_os_str(),
        ])
        .spawn()
        .map_err(|error| fail(format!("tor-sidecar-unavailable: {error}")))?;
    let status = Arc::new(StdMutex::new(StatusView::Starting {
        fraction: 0.0,
        blocked: None,
    }));
    let listening = tokio::time::timeout(SIDECAR_START_TIMEOUT, async {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stdout(line) => match parse_sidecar_line(&line) {
                    Some(SidecarLine::Listening(socks)) => return Ok(socks),
                    Some(SidecarLine::Error(reason)) => {
                        return Err(fail(format!("tor-start-failed: {reason}")))
                    }
                    _ => {}
                },
                CommandEvent::Terminated(_) => return Err(fail("tor-sidecar-exited")),
                _ => {}
            }
        }
        Err(fail("tor-sidecar-exited"))
    })
    .await;
    let socks = match listening {
        Ok(Ok(socks)) => socks,
        Ok(Err(reason)) => {
            let _ = child.kill();
            return Err(reason);
        }
        Err(_) => {
            let _ = child.kill();
            return Err(fail("tor-sidecar-start-timeout"));
        }
    };
    let (maker_tx, maker) = tokio::sync::watch::channel(None);
    let watched = Arc::clone(&status);
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            let next = match event {
                CommandEvent::Stdout(line) => match parse_sidecar_line(&line) {
                    Some(SidecarLine::Maker(id, result)) => { maker_tx.send_replace(Some((id, result))); continue; }
                    Some(SidecarLine::Status(view)) => view,
                    Some(SidecarLine::Error(reason)) => StatusView::Failed { reason },
                    _ => continue,
                },
                CommandEvent::Terminated(_) => StatusView::Failed {
                    reason: "the Tor sidecar exited".into(),
                },
                _ => continue,
            };
            *watched
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = next;
        }
    });
    Ok(Sidecar {
        child: Some(child),
        maker,
        socks,
        status,
    })
}

/// Request hosting only from the managed connector selected by this wallet.
#[cfg(all(unix, feature = "eigen-regtest"))]
pub(crate) async fn start_maker(owner: &Owner, id: u64, port: u16) -> Result<(String, tokio::sync::watch::Receiver<Option<(u64, Result<String>)>>)> {
    let mut updates = {
        let mut inner = owner.0.lock().await;
        let Mode::Managed(sidecar) = &mut inner.mode else {
            return Err(fail("Select managed Tor to host a maker onion address."));
        };
        let receiver = sidecar.maker.clone();
        sidecar.child.as_mut().ok_or_else(|| fail("Tor has stopped."))?
            .write(format!("host-maker {id} {port}\n").as_bytes())
            .map_err(|_| fail("The Tor connector is unavailable."))?;
        receiver
    };
    let address = tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            if let Some((received, result)) = updates.borrow_and_update().clone() {
                if received == id { return result; }
            }
            updates.changed().await.map_err(|_| fail("The Tor connector stopped."))?;
        }
    }).await.map_err(|_| fail("The Tor connector did not acknowledge maker hosting."))??;
    Ok((address, updates))
}

#[cfg(all(unix, feature = "eigen-regtest"))]
pub(crate) async fn stop_maker(owner: &Owner, id: u64) {
    let mut inner = owner.0.lock().await;
    if let Mode::Managed(sidecar) = &mut inner.mode {
        if let Some(child) = sidecar.child.as_mut() {
            let _ = child.write(format!("stop-maker {id}\n").as_bytes());
        }
    }
}

/// An origin the wallet may reach: `https://host[:port]` anywhere, or
/// `http://<v3>.onion[:port]`. Plain http is only for onions, which carry
/// their own encryption and authentication.
/// A v3 onion host: 56 base32 characters and `.onion`, nothing in front.
fn is_onion_host(host: &str) -> bool {
    host.len() == 62
        && host.ends_with(".onion")
        && host[..56]
            .bytes()
            .all(|byte| matches!(byte, b'a'..=b'z' | b'2'..=b'7'))
}

/// The SOCKS port requests go through now, or why there is none. Never a
/// direct route.
pub(crate) async fn socks_address(owner: &Owner) -> Result<SocketAddr> {
    let inner = owner.0.lock().await;
    match &inner.mode {
        Mode::Off => Err(fail("tor-off")),
        Mode::Adopted(address) => Ok(*address),
        Mode::Managed(sidecar) => {
            if let StatusView::Failed { reason } = view(&inner.mode) {
                return Err(fail(format!("tor-failed: {reason}")));
            }
            Ok(sidecar.socks)
        }
    }
}

pub fn route_origin(text: &str) -> Result<String> {
    let url = url::Url::parse(text).map_err(|_| fail("route-not-a-url"))?;
    let host = url.host_str().ok_or_else(|| fail("route-without-host"))?;
    let scheme_ok = match url.scheme() {
        "https" => true,
        "http" => is_onion_host(host),
        _ => false,
    };
    if !scheme_ok || !url.username().is_empty() || url.password().is_some() {
        return Err(fail("route-refused"));
    }
    Ok(url.origin().ascii_serialization())
}

async fn owner_status(owner: &Owner) -> StatusView {
    loop {
        let address = {
            let inner = owner.0.lock().await;
            match &inner.mode {
                Mode::Adopted(address) => *address,
                mode => return view(mode),
            }
        };
        let answering = probe(address, PROBE_TIMEOUT).await;
        let inner = owner.0.lock().await;
        match &inner.mode {
            Mode::Adopted(current) if *current != address => continue,
            Mode::Adopted(_) if !answering => {
                return StatusView::Failed {
                    reason: format!("Local SOCKS on port {} is unavailable.", address.port()),
                };
            }
            mode => return view(mode),
        }
    }
}

#[tauri::command]
async fn status(webview: tauri::Webview, state: tauri::State<'_, Owner>) -> Result<StatusView> {
    caller(&webview)?;
    Ok(owner_status(&state).await)
}

/// Which of the supported loopback ports answer as SOCKS5 right now.
#[tauri::command]
async fn probe_local(webview: tauri::Webview) -> Result<Vec<u16>> {
    caller(&webview)?;
    let mut answering = Vec::new();
    for port in LOCAL_TOR_PORTS {
        if probe(SocketAddr::from(([127, 0, 0, 1], port)), PROBE_TIMEOUT).await {
            answering.push(port);
        }
    }
    Ok(answering)
}

/// Starts the embedded client. The user chose this.
#[tauri::command]
async fn enable_managed(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
) -> Result<StatusView> {
    caller(&webview)?;
    let mut inner = state.0.lock().await;
    if !matches!(inner.mode, Mode::Managed(_)) {
        let root = app
            .path()
            .app_data_dir()
            .map_err(|_| fail("data-directory-unavailable"))?
            .join("tor");
        inner.mode = Mode::Managed(start_sidecar(&app, &root).await?);
    }
    Ok(view(&inner.mode))
}

/// Uses a Tor the user already runs, after checking that it answers.
#[tauri::command]
async fn adopt(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    port: u16,
) -> Result<StatusView> {
    caller(&webview)?;
    if !LOCAL_TOR_PORTS.contains(&port) {
        return Err(fail("adopt-port-refused"));
    }
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    if !probe(address, PROBE_TIMEOUT).await {
        return Err(fail("adopt-no-answer"));
    }
    let mut inner = state.0.lock().await;
    // Replacing a managed client drops it, which stops it. An adopted
    // daemon is never stopped by us.
    inner.mode = Mode::Adopted(address);
    Ok(view(&inner.mode))
}

#[tauri::command]
async fn disable(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    sockets: tauri::State<'_, ws::Sockets>,
) -> Result<StatusView> {
    caller(&webview)?;
    ws::close_all(&sockets).await;
    let mut inner = state.0.lock().await;
    inner.browser_backend = None;
    inner.mode = Mode::Off;
    Ok(view(&inner.mode))
}

/// Replaces the origins [`fetch`] may reach.
#[tauri::command]
async fn set_routes(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    origins: Vec<String>,
    backend_base: Option<String>,
    backend_onion: Option<String>,
) -> Result<Vec<String>> {
    caller(&webview)?;
    let mut inner = state.0.lock().await;
    inner.browser_backend = None;
    if origins.len() > 16 {
        return Err(fail("too-many-routes"));
    }
    let routes = origins
        .iter()
        .map(|origin| route_origin(origin))
        .collect::<Result<BTreeSet<_>>>()?;
    inner.browser_backend = backend_base.and_then(|base| {
        let canonical = linked_endpoint(&base, origins.first()?)?;
        LinkedBackend::new(canonical, backend_onion.as_deref(), &routes)
    });
    inner.routes = routes;
    Ok(inner.routes.iter().cloned().collect())
}

#[derive(Clone, PartialEq, Eq)]
pub struct LinkedBackend {
    canonical: url::Url,
    destination: url::Url,
}

impl LinkedBackend {
    fn new(
        canonical: url::Url,
        onion: Option<&str>,
        registered: &BTreeSet<String>,
    ) -> Option<Self> {
        let destination = match onion {
            Some(alias) => {
                let origin = route_origin(alias).ok()?;
                let endpoint = linked_endpoint(alias, &origin)?;
                if !registered.contains(&origin) || !is_onion_host(endpoint.host_str()?) {
                    return None;
                }
                endpoint
            }
            None => canonical.clone(),
        };
        Some(Self {
            canonical,
            destination,
        })
    }
}

// Expose only a canonical version-one public capabilities resource. Backends using
// custom API paths remain available to the desktop wallet.
fn linked_endpoint(base: &str, first_origin: &str) -> Option<url::Url> {
    let url = url::Url::parse(base).ok()?;
    if route_origin(base).ok()? != first_origin
        || url.path().trim_end_matches('/') != "/api/v1"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    url.join("/api/v1/capabilities").ok()
}

pub async fn linked_backend(owner: &Owner) -> Result<LinkedBackend> {
    let inner = owner.0.lock().await;
    if !matches!(view(&inner.mode), StatusView::Ready { .. }) {
        return Err(fail("tor-not-ready"));
    }
    inner
        .browser_backend
        .clone()
        .ok_or_else(|| fail("no-canonical-backend"))
}

pub async fn linked_chains(owner: &Owner, approved: &LinkedBackend) -> Result<u8> {
    if &linked_backend(owner).await? != approved {
        return Err(fail("backend-changed"));
    }
    let socks = socks_address(owner).await?;
    let client = tor_client(socks, "browser-capabilities", Duration::from_secs(5))?;
    let mut response = client
        .get(approved.destination.clone())
        .send()
        .await
        .map_err(|_| fail("read-failed"))?;
    if !response.status().is_success() {
        return Err(fail("read-refused"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| fail("read-failed"))? {
        if bytes.len() + chunk.len() > 65536 {
            return Err(fail("response-too-large"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let mask = enabled_chains(&bytes)?;
    if &linked_backend(owner).await? != approved {
        return Err(fail("backend-changed"));
    }
    Ok(mask)
}

fn enabled_chains(bytes: &[u8]) -> Result<u8> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| fail("invalid-capabilities"))?;
    ["btc", "ltc", "xmr", "wow", "grin"]
        .iter()
        .enumerate()
        .try_fold(0, |mask, (index, chain)| {
            let enabled = value["chains"][*chain]["enabled"]
                .as_bool()
                .ok_or_else(|| fail("invalid-capabilities"))?;
            Ok(mask | ((enabled as u8) << index))
        })
}

/// A request from the wallet.
#[derive(Debug, Deserialize)]
pub struct FetchRequest {
    url: String,
    method: String,
    #[serde(default)]
    headers: Vec<(String, String)>,
    /// Base64.
    #[serde(default)]
    body: Option<String>,
    /// The isolation group: requests with different values never share a
    /// circuit. `[A-Za-z0-9_-]`, at most 64 characters.
    isolation: String,
}

/// The answer, as the wallet's `fetch` shim rebuilds a `Response` from it.
#[derive(Debug, Serialize)]
pub struct FetchResponse {
    status: u16,
    headers: Vec<(String, String)>,
    /// Base64.
    body: String,
}

/// Headers the transport owns or that would identify the route.
fn forwarded(name: &str) -> bool {
    !matches!(
        name.to_ascii_lowercase().as_str(),
        "host"
            | "connection"
            | "keep-alive"
            | "proxy-authorization"
            | "proxy-connection"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
            | "content-length"
    )
}

fn tor_client(socks: SocketAddr, isolation: &str, timeout: Duration) -> Result<reqwest::Client> {
    let proxy = reqwest::Proxy::all(format!("socks5h://{isolation}:smirk@{socks}"))
        .map_err(|_| fail("proxy-refused"))?;
    reqwest::Client::builder()
        .proxy(proxy)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|_| fail("client-refused"))
}

#[tauri::command]
async fn fetch(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    request: FetchRequest,
) -> Result<FetchResponse> {
    caller(&webview)?;
    let url = url::Url::parse(&request.url).map_err(|_| fail("fetch-not-a-url"))?;
    let origin = route_origin(url.as_str())?;
    let isolation = &request.isolation;
    if isolation.is_empty()
        || isolation.len() > 64
        || !isolation
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(fail("fetch-isolation-refused"));
    }
    if !state.0.lock().await.routes.contains(&origin) {
        return Err(fail("fetch-route-not-registered"));
    }
    let socks = socks_address(&state).await?;
    let method = match request.method.to_ascii_uppercase().as_str() {
        method @ ("GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS") => {
            reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| fail("fetch-method"))?
        }
        _ => return Err(fail("fetch-method-refused")),
    };
    // socks5h: the name goes to Tor, never to a local resolver. The
    // credentials name the isolation group (smirk-connector, and Tor's own
    // IsolateSOCKSAuth for an adopted daemon).
    let client = tor_client(socks, isolation, REQUEST_TIMEOUT)?;
    let mut builder = client.request(method, url);
    for (name, value) in request.headers.iter().filter(|(name, _)| forwarded(name)) {
        builder = builder.header(name, value);
    }
    if let Some(body) = request.body {
        let bytes = STANDARD
            .decode(body)
            .map_err(|_| fail("fetch-body-not-base64"))?;
        if bytes.len() > MAX_BODY {
            return Err(fail("fetch-body-too-large"));
        }
        builder = builder.body(bytes);
    }
    let mut response = builder
        .send()
        .await
        .map_err(|error| fail(format!("fetch-failed: {}", error.without_url())))?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            Some((name.as_str().to_owned(), value.to_str().ok()?.to_owned()))
        })
        .collect();
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| fail(format!("fetch-body-failed: {}", error.without_url())))?
    {
        if body.len() + chunk.len() > MAX_BODY {
            return Err(fail("fetch-response-too-large"));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(FetchResponse {
        status,
        headers,
        body: STANDARD.encode(body),
    })
}

mod eigen_backend;
mod eigen_bitcoin;
mod eigen_monero;
mod eigen_monitor;
mod eigen_runtime;
mod eigen_chains;
mod eigen_setup;

#[derive(Default)]
struct EigenQuoteInFlight(Mutex<()>);

#[tauri::command]
async fn eigen_quote(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    in_flight: tauri::State<'_, EigenQuoteInFlight>,
    address: String,
    peer: String,
) -> Result<serde_json::Value> {
    use eigenswap_net::{
        client::MakerClient, identity::NetworkIdentity, provider::Requirement,
        socks5::Socks5Provider, target::AddressSource, transport::DialPlan,
    };

    caller(&webview)?;
    if address.len() > 512 || peer.len() > 128 {
        return Err(fail("eigen-invalid-maker"));
    }
    let address = address.parse().map_err(|_| fail("eigen-invalid-maker"))?;
    let expected_peer = peer.parse().map_err(|_| fail("eigen-invalid-maker"))?;
    let _request = in_flight
        .0
        .try_lock()
        .map_err(|_| fail("eigen-quote-busy"))?;
    let socks = socks_address(&state).await?;
    let provider = Socks5Provider::local_tor(socks).map_err(|_| fail("eigen-tor-unavailable"))?;
    let plan = DialPlan {
        provider: Arc::new(provider),
        requirements: vec![
            Requirement::HideAddressFromPeer,
            Requirement::HidePeerFromOperator,
        ],
        address,
        expected_peer,
        source: AddressSource::Untrusted,
        upgrade_timeout: None,
    };
    let mut client = MakerClient::connect(&plan, &NetworkIdentity::generate())
        .await
        .map_err(|_| fail("eigen-connect-failed"))?;
    let received = client.quote().await.map_err(|_| fail("eigen-quote-failed"));
    let maker = client.peer().to_string();
    client.close().await;
    let received = received?;
    if received.accept().is_err() {
        return Err(fail("eigen-no-offer"));
    }
    let quote = received.quote;
    Ok(serde_json::json!({
        "makerPeer": maker,
        "priceSatPerXmr": quote.price.to_string(),
        "minSat": quote.min_quantity.to_string(),
        "maxSat": quote.max_quantity.to_string(),
        "depositRatio": quote.refund_policy.anti_spam_deposit_ratio.to_string(),
    }))
}

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("private-transport")
        .setup(|app, _| {
            app.manage(Owner::default());
            app.manage(EigenQuoteInFlight::default());
            app.manage(eigen_setup::Orders::default());
            app.manage(ws::Sockets::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            status,
            probe_local,
            enable_managed,
            adopt,
            disable,
            set_routes,
            fetch,
            eigen_quote,
            eigen_chains::eigen_chain_profile,
            eigen_setup::eigen_setup,
            eigen_setup::eigen_setup_reply,
            eigen_setup::eigen_resume,
            ws::ws_open,
            ws::ws_send,
            ws::ws_close
        ])
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linked_read_is_canonical_public_and_requires_explicit_chain_flags() {
        let origin = "https://backend.invalid";
        assert_eq!(
            linked_endpoint("https://backend.invalid/api/v1", origin)
                .unwrap()
                .path(),
            "/api/v1/capabilities"
        );
        for base in [
            "https://other.invalid/api/v1",
            "https://backend.invalid/private/api/v1",
            "https://backend.invalid/api/v1?token=x",
            "https://user@backend.invalid/api/v1",
        ] {
            assert!(linked_endpoint(base, origin).is_none());
        }
        let mut caps = serde_json::json!({"chains": {"btc":{"enabled":false},"ltc":{"enabled":true},"xmr":{"enabled":false},"wow":{"enabled":true},"grin":{"enabled":false}}});
        assert_eq!(
            enabled_chains(&serde_json::to_vec(&caps).unwrap()).unwrap(),
            10
        );
        caps["chains"]["xmr"] = serde_json::Value::Null;
        assert!(enabled_chains(&serde_json::to_vec(&caps).unwrap()).is_err());
    }

    #[tokio::test]
    async fn linked_read_refuses_before_network_when_off_or_backend_changed() {
        let owner = Owner::default();
        let canonical = url::Url::parse("https://test.invalid/api/v1/capabilities").unwrap();
        let approved = LinkedBackend::new(canonical.clone(), None, &BTreeSet::new()).unwrap();
        owner.0.lock().await.browser_backend = Some(approved.clone());
        assert!(linked_chains(&owner, &approved)
            .await
            .unwrap_err()
            .contains("tor-not-ready"));
        let mut inner = owner.0.lock().await;
        inner.mode = Mode::Adopted("127.0.0.1:1".parse().unwrap());
        let alias = format!("http://{}.onion", "b".repeat(56));
        let registered = [alias.clone()].into_iter().collect();
        inner.browser_backend =
            LinkedBackend::new(canonical, Some(&format!("{alias}/api/v1")), &registered);
        assert_eq!(
            inner
                .browser_backend
                .as_ref()
                .unwrap()
                .destination
                .host_str(),
            url::Url::parse(&alias).unwrap().host_str()
        );
        drop(inner);
        assert!(linked_chains(&owner, &approved)
            .await
            .unwrap_err()
            .contains("backend-changed"));
    }

    #[test]
    fn routes_are_https_or_onion_origins_only() {
        let onion = "http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion/api/v1";
        assert_eq!(
            route_origin(onion).unwrap(),
            "http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion"
        );
        assert_eq!(
            route_origin("https://api.smirk.cash/api/v1").unwrap(),
            "https://api.smirk.cash"
        );
        // Host names are case-insensitive; the origin is the lowercase form.
        assert_eq!(
            route_origin("http://ABCDEFGHIJKLMNOPQRSTUVWXYZ234567abcdefghijklmnopqrstuvwx.onion/")
                .unwrap(),
            "http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion"
        );
        for refused in [
            "http://api.smirk.cash/api/v1",
            "http://127.0.0.1:8080/",
            "http://short.onion/",
            "http://evil.abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion/",
            "https://user:pass@api.smirk.cash/",
            "ftp://api.smirk.cash/",
            "not a url",
        ] {
            assert!(route_origin(refused).is_err(), "{refused}");
        }
    }

    #[tokio::test]
    async fn adopted_listener_reports_outage_and_recovery_without_releasing_its_route() {
        use tokio::net::TcpListener;

        async fn respond(listener: TcpListener) {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut greeting = [0; 3];
            socket.read_exact(&mut greeting).await.unwrap();
            assert_eq!(greeting, [5, 1, 0]);
            socket.write_all(&[5, 0]).await.unwrap();
        }

        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let owner = Owner::default();
        owner.0.lock().await.mode = Mode::Adopted(address);
        let (status, ()) = tokio::join!(owner_status(&owner), respond(listener));
        assert_eq!(status, StatusView::Ready { adopted: true });

        assert!(matches!(owner_status(&owner).await, StatusView::Failed { .. }));
        assert_eq!(socks_address(&owner).await.unwrap(), address);

        let listener = TcpListener::bind(address).await.unwrap();
        let (status, ()) = tokio::join!(owner_status(&owner), respond(listener));
        assert_eq!(status, StatusView::Ready { adopted: true });
        assert_eq!(socks_address(&owner).await.unwrap(), address);
    }

    #[test]
    fn sidecar_lines_are_read_strictly() {
        assert!(matches!(
            parse_sidecar_line(br#"{"event":"listening","socks":"127.0.0.1:41234"}"#),
            Some(SidecarLine::Listening(socks)) if socks.port() == 41234
        ));
        // A SOCKS port off loopback is not the sidecar's.
        assert!(parse_sidecar_line(br#"{"event":"listening","socks":"10.0.0.2:9050"}"#).is_none());
        assert!(matches!(
            parse_sidecar_line(
                br#"{"event":"status","state":"starting","fraction":0.25,"blocked":null}"#
            ),
            Some(SidecarLine::Status(StatusView::Starting {
                blocked: None,
                ..
            }))
        ));
        assert!(matches!(
            parse_sidecar_line(br#"{"event":"status","state":"ready"}"#),
            Some(SidecarLine::Status(StatusView::Ready { adopted: false }))
        ));
        assert!(matches!(
            parse_sidecar_line(br#"{"event":"status","state":"failed","reason":"x"}"#),
            Some(SidecarLine::Status(StatusView::Failed { .. }))
        ));
        assert!(matches!(
            parse_sidecar_line(br#"{"event":"error","reason":"x"}"#),
            Some(SidecarLine::Error(_))
        ));
        for ignored in [
            &b"not json"[..],
            br#"{"event":"other"}"#,
            br#"{"state":"ready"}"#,
        ] {
            assert!(parse_sidecar_line(ignored).is_none());
        }
    }

    #[test]
    fn the_route_and_identity_headers_are_the_transports() {
        for owned in [
            "Host",
            "connection",
            "Proxy-Authorization",
            "Transfer-Encoding",
        ] {
            assert!(!forwarded(owned), "{owned}");
        }
        for passed in ["Authorization", "Content-Type", "Accept", "X-Smirk-Request"] {
            assert!(forwarded(passed), "{passed}");
        }
    }
}
