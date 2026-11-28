//! WebSockets through Tor for the wallet window (v0.3.3 T2): Nostr relays,
//! swap relays and anything else the wallet opens with `new WebSocket` while
//! Tor is on.
//!
//! The webview cannot proxy its own sockets, so the wallet's WebSocket shim
//! asks this module instead: [`ws_open`] connects through the same SOCKS
//! port as `fetch` (names resolved by Tor), does TLS for `wss`, and streams
//! events back over a Tauri channel; [`ws_send`] and [`ws_close`] act on the
//! returned id. `wss` may go to any host; plain `ws` only to an onion, which
//! has its own encryption. When Tor is off or failed, opening fails.

use std::{collections::HashMap, net::SocketAddr, sync::Arc, time::Duration};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
    sync::{mpsc, Mutex},
};
use tokio_tungstenite::tungstenite::{
    protocol::{frame::coding::CloseCode, CloseFrame, WebSocketConfig},
    Message,
};

use super::{caller, fail, is_onion_host, socks_address, Owner, Result};

/// Sockets open at once, across the wallet window.
const MAX_SOCKETS: usize = 32;
/// The largest message either way. Nostr events and swap messages are far
/// smaller.
const MAX_MESSAGE: usize = 4 * 1024 * 1024;
const MAX_FRAME: usize = 1024 * 1024;
/// SOCKS, TLS and the WebSocket handshake together.
const OPEN_TIMEOUT: Duration = Duration::from_secs(90);

/// What the wallet's shim receives.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum WsEvent {
    Open,
    Text {
        data: String,
    },
    /// Base64.
    Binary {
        data: String,
    },
    Close {
        code: u16,
        reason: String,
    },
    Error {
        message: String,
    },
}

enum Outgoing {
    Text(String),
    Binary(Vec<u8>),
    Close(u16, String),
}

/// The open sockets.
#[derive(Default)]
pub struct Sockets {
    next: Mutex<u32>,
    open: Arc<Mutex<HashMap<u32, mpsc::Sender<Outgoing>>>>,
}

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

/// The target of a WebSocket URL, after the policy: `wss` anywhere, `ws`
/// only to an onion.
fn target(url: &url::Url) -> Result<(String, u16, bool)> {
    let host = url
        .host_str()
        .ok_or_else(|| fail("ws-without-host"))?
        .to_owned();
    let tls = match url.scheme() {
        "wss" => true,
        "ws" if is_onion_host(&host) => false,
        _ => return Err(fail("ws-refused")),
    };
    if !url.username().is_empty() || url.password().is_some() {
        return Err(fail("ws-refused"));
    }
    let port = url.port().unwrap_or(if tls { 443 } else { 80 });
    Ok((host, port, tls))
}

/// A SOCKS5 CONNECT by name with isolation credentials (RFC 1928, 1929).
async fn socks_connect(
    socks: SocketAddr,
    host: &str,
    port: u16,
    isolation: &str,
) -> Result<TcpStream> {
    let io = |error: std::io::Error| fail(format!("ws-socks: {error}"));
    let mut stream = TcpStream::connect(socks).await.map_err(io)?;
    stream.write_all(&[5, 1, 2]).await.map_err(io)?;
    let mut choice = [0u8; 2];
    stream.read_exact(&mut choice).await.map_err(io)?;
    if choice != [5, 2] {
        return Err(fail("ws-socks-method-refused"));
    }
    let (user, pass) = (isolation.as_bytes(), b"smirk");
    let mut auth = vec![
        1,
        u8::try_from(user.len()).map_err(|_| fail("ws-isolation"))?,
    ];
    auth.extend_from_slice(user);
    auth.push(u8::try_from(pass.len()).unwrap_or(5));
    auth.extend_from_slice(pass);
    stream.write_all(&auth).await.map_err(io)?;
    let mut status = [0u8; 2];
    stream.read_exact(&mut status).await.map_err(io)?;
    if status != [1, 0] {
        return Err(fail("ws-socks-auth-refused"));
    }
    let name = host.as_bytes();
    let mut request = vec![
        5,
        1,
        0,
        3,
        u8::try_from(name.len()).map_err(|_| fail("ws-host-too-long"))?,
    ];
    request.extend_from_slice(name);
    request.extend_from_slice(&port.to_be_bytes());
    stream.write_all(&request).await.map_err(io)?;
    let mut reply = [0u8; 4];
    stream.read_exact(&mut reply).await.map_err(io)?;
    if reply[0] != 5 || reply[1] != 0 {
        return Err(fail(format!("ws-socks-reply-{:#04x}", reply[1])));
    }
    let rest = match reply[3] {
        1 => 4 + 2,
        4 => 16 + 2,
        3 => {
            let mut length = [0u8; 1];
            stream.read_exact(&mut length).await.map_err(io)?;
            usize::from(length[0]) + 2
        }
        _ => return Err(fail("ws-socks-reply-malformed")),
    };
    let mut bound = vec![0u8; rest];
    stream.read_exact(&mut bound).await.map_err(io)?;
    Ok(stream)
}

async fn connect(socks: SocketAddr, url: &url::Url, isolation: &str) -> Result<Box<dyn Io>> {
    let (host, port, tls) = target(url)?;
    let stream = socks_connect(socks, &host, port, isolation).await?;
    if !tls {
        return Ok(Box::new(stream));
    }
    let mut roots = tokio_rustls::rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = tokio_rustls::rustls::ClientConfig::builder_with_provider(Arc::new(
        tokio_rustls::rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|_| fail("ws-tls-config"))?
    .with_root_certificates(roots)
    .with_no_client_auth();
    let name = tokio_rustls::rustls::pki_types::ServerName::try_from(host)
        .map_err(|_| fail("ws-tls-name"))?;
    let tls = tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(name, stream)
        .await
        .map_err(|error| fail(format!("ws-tls: {error}")))?;
    Ok(Box::new(tls))
}

/// Derive the SOCKS group from the full canonical relay origin. Paths on the
/// same origin can reuse circuits, including when multiple feeds follow it.
fn relay_isolation(url: &url::Url) -> String {
    let mut hash = Sha256::new();
    hash.update(b"smirk-relay-origin-v1:");
    hash.update(url.origin().ascii_serialization().as_bytes());
    hex::encode(hash.finalize())
}

#[tauri::command]
pub(super) async fn ws_open(
    webview: tauri::Webview,
    transport: tauri::State<'_, Owner>,
    sockets: tauri::State<'_, Sockets>,
    url: String,
    events: Channel<WsEvent>,
) -> Result<u32> {
    caller(&webview)?;
    let parsed = url::Url::parse(&url).map_err(|_| fail("ws-not-a-url"))?;
    target(&parsed)?;
    let isolation = relay_isolation(&parsed);
    let socks = socks_address(&transport).await?;
    let (sender, mut outgoing) = mpsc::channel::<Outgoing>(64);
    let id = {
        let mut open = sockets.open.lock().await;
        if open.len() >= MAX_SOCKETS {
            return Err(fail("ws-too-many"));
        }
        let mut next = sockets.next.lock().await;
        *next = next.wrapping_add(1);
        open.insert(*next, sender);
        *next
    };
    let open = Arc::clone(&sockets.open);
    tauri::async_runtime::spawn(async move {
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_MESSAGE))
            .max_frame_size(Some(MAX_FRAME));
        let opened = tokio::time::timeout(OPEN_TIMEOUT, async {
            let stream = connect(socks, &parsed, &isolation).await?;
            tokio_tungstenite::client_async_with_config(parsed.as_str(), stream, Some(config))
                .await
                .map_err(|error| fail(format!("ws-handshake: {error}")))
        })
        .await;
        let socket = match opened {
            Ok(Ok((socket, _response))) => socket,
            Ok(Err(message)) => {
                let _ = events.send(WsEvent::Error { message });
                let _ = events.send(WsEvent::Close {
                    code: 1006,
                    reason: String::new(),
                });
                open.lock().await.remove(&id);
                return;
            }
            Err(_) => {
                let _ = events.send(WsEvent::Error {
                    message: "ws-open-timeout".into(),
                });
                let _ = events.send(WsEvent::Close {
                    code: 1006,
                    reason: String::new(),
                });
                open.lock().await.remove(&id);
                return;
            }
        };
        let _ = events.send(WsEvent::Open);
        let (mut sink, mut stream) = socket.split();
        let closed = loop {
            tokio::select! {
                incoming = stream.next() => match incoming {
                    Some(Ok(Message::Text(text))) => {
                        let _ = events.send(WsEvent::Text { data: text.as_str().to_owned() });
                    }
                    Some(Ok(Message::Binary(bytes))) => {
                        let _ = events.send(WsEvent::Binary { data: STANDARD.encode(&bytes) });
                    }
                    Some(Ok(Message::Close(frame))) => {
                        break frame.map_or((1005, String::new()), |frame| {
                            (u16::from(frame.code), frame.reason.as_str().to_owned())
                        });
                    }
                    Some(Ok(_)) => {}
                    Some(Err(error)) => {
                        let _ = events.send(WsEvent::Error { message: format!("ws: {error}") });
                        break (1006, String::new());
                    }
                    None => break (1006, String::new()),
                },
                command = outgoing.recv() => match command {
                    Some(Outgoing::Text(text)) => {
                        if sink.send(Message::Text(text.into())).await.is_err() {
                            break (1006, String::new());
                        }
                    }
                    Some(Outgoing::Binary(bytes)) => {
                        if sink.send(Message::Binary(bytes.into())).await.is_err() {
                            break (1006, String::new());
                        }
                    }
                    Some(Outgoing::Close(code, reason)) => {
                        let frame = CloseFrame { code: CloseCode::from(code), reason: reason.clone().into() };
                        let _ = sink.send(Message::Close(Some(frame))).await;
                        break (code, reason);
                    }
                    None => break (1001, String::new()),
                },
            }
        };
        let _ = sink.close().await;
        open.lock().await.remove(&id);
        let _ = events.send(WsEvent::Close {
            code: closed.0,
            reason: closed.1,
        });
    });
    Ok(id)
}

#[derive(Debug, Deserialize)]
pub(super) struct WsSend {
    id: u32,
    text: Option<String>,
    /// Base64.
    binary: Option<String>,
}

#[tauri::command]
pub(super) async fn ws_send(
    webview: tauri::Webview,
    sockets: tauri::State<'_, Sockets>,
    message: WsSend,
) -> Result<()> {
    caller(&webview)?;
    let outgoing = match (message.text, message.binary) {
        (Some(text), None) if text.len() <= MAX_MESSAGE => Outgoing::Text(text),
        (None, Some(binary)) => {
            let bytes = STANDARD
                .decode(binary)
                .map_err(|_| fail("ws-binary-not-base64"))?;
            if bytes.len() > MAX_MESSAGE {
                return Err(fail("ws-message-too-large"));
            }
            Outgoing::Binary(bytes)
        }
        _ => return Err(fail("ws-message-refused")),
    };
    let sender = sockets.open.lock().await.get(&message.id).cloned();
    sender
        .ok_or_else(|| fail("ws-not-open"))?
        .send(outgoing)
        .await
        .map_err(|_| fail("ws-not-open"))
}

#[tauri::command]
pub(super) async fn ws_close(
    webview: tauri::Webview,
    sockets: tauri::State<'_, Sockets>,
    id: u32,
    code: Option<u16>,
    reason: Option<String>,
) -> Result<()> {
    caller(&webview)?;
    let code = code.unwrap_or(1000);
    // RFC 6455: 1000, or 3000 to 4999 from an application.
    if code != 1000 && !(3000..=4999).contains(&code) {
        return Err(fail("ws-close-code"));
    }
    let reason = reason.unwrap_or_default();
    if reason.len() > 123 {
        return Err(fail("ws-close-reason"));
    }
    if let Some(sender) = sockets.open.lock().await.get(&id).cloned() {
        let _ = sender.send(Outgoing::Close(code, reason)).await;
    }
    Ok(())
}

/// Closes every socket, when Tor is turned off.
pub(super) async fn close_all(sockets: &Sockets) {
    let senders: Vec<_> = sockets.open.lock().await.values().cloned().collect();
    for sender in senders {
        let _ = sender
            .send(Outgoing::Close(1001, "tor turned off".into()))
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wss_anywhere_plain_ws_only_to_an_onion() {
        let onion = "ws://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion/";
        assert_eq!(target(&url::Url::parse(onion).unwrap()).unwrap().1, 80);
        let (host, port, tls) =
            target(&url::Url::parse("wss://relay.example.org").unwrap()).unwrap();
        assert_eq!((host.as_str(), port, tls), ("relay.example.org", 443, true));
        for refused in [
            "ws://relay.example.org/",
            "ws://127.0.0.1:7777/",
            "https://relay.example.org/",
            "wss://user:pass@relay.example.org/",
        ] {
            assert!(
                target(&url::Url::parse(refused).unwrap()).is_err(),
                "{refused}"
            );
        }
    }

    /// A SOCKS5 server that checks the client's credentials and CONNECT,
    /// then hands the stream to a local WebSocket echo server, whatever
    /// name was asked for. Returns its address and what it was asked.
    async fn fake_socks() -> (SocketAddr, Arc<std::sync::Mutex<Vec<(String, String, u16)>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let record = Arc::clone(&seen);
        tokio::spawn(async move {
            let (mut client, _) = listener.accept().await.unwrap();
            let mut head = [0u8; 3];
            client.read_exact(&mut head).await.unwrap();
            assert_eq!(head, [5, 1, 2], "only username/password is offered");
            client.write_all(&[5, 2]).await.unwrap();
            let mut version = [0u8; 2];
            client.read_exact(&mut version).await.unwrap();
            let mut user = vec![0u8; usize::from(version[1])];
            client.read_exact(&mut user).await.unwrap();
            let mut length = [0u8; 1];
            client.read_exact(&mut length).await.unwrap();
            let mut pass = vec![0u8; usize::from(length[0])];
            client.read_exact(&mut pass).await.unwrap();
            client.write_all(&[1, 0]).await.unwrap();
            let mut request = [0u8; 5];
            client.read_exact(&mut request).await.unwrap();
            assert_eq!(&request[..4], &[5, 1, 0, 3], "CONNECT by name, never a resolved address");
            let mut name = vec![0u8; usize::from(request[4])];
            client.read_exact(&mut name).await.unwrap();
            let mut port = [0u8; 2];
            client.read_exact(&mut port).await.unwrap();
            record.lock().unwrap().push((
                String::from_utf8(user).unwrap(),
                String::from_utf8(name).unwrap(),
                u16::from_be_bytes(port),
            ));
            client.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.unwrap();
            // The far end: a WebSocket echo server on this stream.
            let mut socket = tokio_tungstenite::accept_async(client).await.unwrap();
            while let Some(Ok(message)) = socket.next().await {
                if message.is_close() {
                    break;
                }
                socket.send(message).await.unwrap();
            }
        });
        (address, seen)
    }

    #[tokio::test]
    async fn a_socket_goes_through_socks_by_name_with_its_isolation_group() {
        let (socks, seen) = fake_socks().await;
        let url = url::Url::parse(
            "ws://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion/relay",
        )
        .unwrap();
        let stream = connect(socks, &url, "nostr-relay").await.unwrap();
        let (mut socket, _) = tokio_tungstenite::client_async(url.as_str(), stream).await.unwrap();
        socket.send(Message::Text("[\"REQ\",\"x\",{}]".into())).await.unwrap();
        let echoed = socket.next().await.unwrap().unwrap();
        assert_eq!(echoed.into_text().unwrap().as_str(), "[\"REQ\",\"x\",{}]");
        let asked = seen.lock().unwrap().clone();
        assert_eq!(
            asked,
            vec![(
                "nostr-relay".to_owned(),
                "abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion".to_owned(),
                80
            )]
        );
    }

    #[tokio::test]
    async fn a_refused_socks_connect_is_an_error() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut client, _) = listener.accept().await.unwrap();
            let mut head = [0u8; 3];
            client.read_exact(&mut head).await.unwrap();
            // No acceptable method.
            client.write_all(&[5, 0xff]).await.unwrap();
        });
        assert!(socks_connect(address, "relay.example.org", 443, "x").await.is_err());
    }

    #[test]
    fn relay_isolation_follows_the_complete_origin() {
        let group = |url: &str| relay_isolation(&url::Url::parse(url).unwrap());
        let first = group("wss://chat.example.org/");
        assert_eq!(first.len(), 64);
        assert_eq!(first, group("wss://CHAT.example.org:443/another/feed"));
        assert_ne!(first, group("wss://chat-example.org/"));
        assert_ne!(first, group("wss://chat.example.org:444/"));
        let prefix = "x".repeat(60);
        assert_ne!(
            group(&format!("wss://{prefix}.one.example/")),
            group(&format!("wss://{prefix}.two.example/"))
        );
    }
}
