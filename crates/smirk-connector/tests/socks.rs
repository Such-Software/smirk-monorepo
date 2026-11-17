//! The SOCKS5 server against plain loopback dialers: the protocol, the
//! isolation groups and the refusals. No Tor and no network.

use std::{
    future::Future,
    io,
    net::{Ipv4Addr, SocketAddr},
    pin::Pin,
    sync::{Arc, Mutex},
    time::Duration,
};

use smirk_connector::socks::{
    probe, Dialed, Dialer, IsolationKey, Limits, SocksServer, Stream, Target,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

/// An echo server on loopback.
async fn echo() -> SocketAddr {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            tokio::spawn(async move {
                let mut buffer = [0u8; 1024];
                loop {
                    match stream.read(&mut buffer).await {
                        Ok(0) | Err(_) => return,
                        Ok(read) => {
                            if stream.write_all(&buffer[..read]).await.is_err() {
                                return;
                            }
                        }
                    }
                }
            });
        }
    });
    address
}

/// Plain TCP to the requested target. Test-only on purpose: the library has
/// no dialer that goes around Tor.
struct DirectDialer;

impl Dialer for DirectDialer {
    fn connect(
        &self,
        target: Target,
        _isolation: IsolationKey,
    ) -> Pin<Box<dyn Future<Output = Dialed> + Send + '_>> {
        Box::pin(async move {
            let stream = match target {
                Target::Name(name, port) => TcpStream::connect((name.as_str(), port)).await?,
                Target::Address(address) => TcpStream::connect(address).await?,
            };
            Ok(Box::new(stream) as Box<dyn Stream>)
        })
    }
}

/// Connects every request to `to`, and records what was asked for.
struct Recording {
    to: SocketAddr,
    seen: Mutex<Vec<(Target, IsolationKey)>>,
}

impl Dialer for Recording {
    fn connect(
        &self,
        target: Target,
        isolation: IsolationKey,
    ) -> Pin<Box<dyn Future<Output = Dialed> + Send + '_>> {
        self.seen.lock().unwrap().push((target, isolation));
        Box::pin(async move { Ok(Box::new(TcpStream::connect(self.to).await?) as Box<dyn Stream>) })
    }
}

/// Refuses every request with the given error kind.
struct Failing(io::ErrorKind);

impl Dialer for Failing {
    fn connect(
        &self,
        _target: Target,
        _isolation: IsolationKey,
    ) -> Pin<Box<dyn Future<Output = Dialed> + Send + '_>> {
        let kind = self.0;
        Box::pin(async move { Err(io::Error::new(kind, "refused by the test")) })
    }
}

/// Never answers.
struct Hanging;

impl Dialer for Hanging {
    fn connect(
        &self,
        _target: Target,
        _isolation: IsolationKey,
    ) -> Pin<Box<dyn Future<Output = Dialed> + Send + '_>> {
        Box::pin(std::future::pending())
    }
}

/// A SOCKS5 CONNECT by name, with or without credentials. Returns the stream
/// and the reply code.
async fn connect(
    server: SocketAddr,
    credentials: Option<(&str, &str)>,
    name: &str,
    port: u16,
) -> (TcpStream, u8) {
    let mut stream = TcpStream::connect(server).await.unwrap();
    match credentials {
        Some(_) => stream.write_all(&[5, 1, 2]).await.unwrap(),
        None => stream.write_all(&[5, 1, 0]).await.unwrap(),
    }
    let mut choice = [0u8; 2];
    stream.read_exact(&mut choice).await.unwrap();
    if let Some((user, pass)) = credentials {
        assert_eq!(
            choice,
            [5, 2],
            "credentials offered: the method that carries them"
        );
        let mut auth = vec![1, user.len() as u8];
        auth.extend_from_slice(user.as_bytes());
        auth.push(pass.len() as u8);
        auth.extend_from_slice(pass.as_bytes());
        stream.write_all(&auth).await.unwrap();
        let mut status = [0u8; 2];
        stream.read_exact(&mut status).await.unwrap();
        assert_eq!(status, [1, 0]);
    } else {
        assert_eq!(choice, [5, 0]);
    }
    let mut request = vec![5, 1, 0, 3, name.len() as u8];
    request.extend_from_slice(name.as_bytes());
    request.extend_from_slice(&port.to_be_bytes());
    stream.write_all(&request).await.unwrap();
    let mut reply = [0u8; 10];
    stream.read_exact(&mut reply).await.unwrap();
    (stream, reply[1])
}

#[tokio::test]
async fn names_reach_the_dialer_unresolved_and_bytes_flow_both_ways() {
    let target = echo().await;
    let dialer = Arc::new(Recording {
        to: target,
        seen: Mutex::new(Vec::new()),
    });
    let server = SocksServer::start(dialer.clone(), Limits::default())
        .await
        .unwrap();
    assert!(server.address().ip().is_loopback());

    let onion = "abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion";
    let (mut stream, code) = connect(server.address(), None, onion, 80).await;
    assert_eq!(code, 0);
    stream.write_all(b"ping").await.unwrap();
    let mut back = [0u8; 4];
    stream.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"ping");

    let seen = dialer.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    // The name went to the dialer as a name: nothing was resolved here.
    assert_eq!(seen[0].0, Target::Name(onion.into(), 80));
    assert!(seen[0].1.is_shared());
}

#[tokio::test]
async fn credentials_name_isolation_groups() {
    let target = echo().await;
    let dialer = Arc::new(Recording {
        to: target,
        seen: Mutex::new(Vec::new()),
    });
    let server = SocksServer::start(dialer.clone(), Limits::default())
        .await
        .unwrap();
    for credentials in [
        ("swap-a", "x"),
        ("swap-a", "x"),
        ("swap-b", "x"),
        ("swap-a", "y"),
        ("swap-ax", ""),
    ] {
        let (_stream, code) =
            connect(server.address(), Some(credentials), "example.org", 443).await;
        assert_eq!(code, 0);
    }
    let keys: Vec<IsolationKey> = dialer
        .seen
        .lock()
        .unwrap()
        .iter()
        .map(|(_, key)| key.clone())
        .collect();
    assert_eq!(keys[0], keys[1], "the same credentials share a group");
    assert_ne!(keys[0], keys[2]);
    assert_ne!(keys[0], keys[3]);
    // "swap-a"+"x" and "swap-ax"+"" are different groups, not one string.
    assert_ne!(keys[0], keys[4]);
    assert!(keys.iter().all(|key| !key.is_shared()));
}

#[tokio::test]
async fn what_is_not_served_is_refused_with_its_reply() {
    let server = SocksServer::start(Arc::new(DirectDialer), Limits::default())
        .await
        .unwrap();

    // No acceptable method: GSSAPI only.
    let mut stream = TcpStream::connect(server.address()).await.unwrap();
    stream.write_all(&[5, 1, 1]).await.unwrap();
    let mut choice = [0u8; 2];
    stream.read_exact(&mut choice).await.unwrap();
    assert_eq!(choice, [5, 0xff]);

    // BIND is not served.
    let mut stream = TcpStream::connect(server.address()).await.unwrap();
    stream.write_all(&[5, 1, 0]).await.unwrap();
    stream.read_exact(&mut choice).await.unwrap();
    stream
        .write_all(&[5, 2, 0, 1, 127, 0, 0, 1, 0, 80])
        .await
        .unwrap();
    let mut reply = [0u8; 10];
    stream.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], 0x07);

    // An unknown address type.
    let mut stream = TcpStream::connect(server.address()).await.unwrap();
    stream.write_all(&[5, 1, 0]).await.unwrap();
    stream.read_exact(&mut choice).await.unwrap();
    stream.write_all(&[5, 1, 0, 9, 0, 0]).await.unwrap();
    stream.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], 0x08);
}

#[tokio::test]
async fn a_failed_or_slow_dial_is_reported_not_hidden() {
    let refused = SocksServer::start(
        Arc::new(Failing(io::ErrorKind::ConnectionRefused)),
        Limits::default(),
    )
    .await
    .unwrap();
    let (_stream, code) = connect(refused.address(), None, "example.org", 80).await;
    assert_eq!(code, 0x05);

    let unreachable =
        SocksServer::start(Arc::new(Failing(io::ErrorKind::Other)), Limits::default())
            .await
            .unwrap();
    let (_stream, code) = connect(unreachable.address(), None, "example.org", 80).await;
    assert_ne!(code, 0, "a failure is never a success");

    let limits = Limits {
        connect: Duration::from_millis(200),
        ..Limits::default()
    };
    let slow = SocksServer::start(Arc::new(Hanging), limits).await.unwrap();
    let (_stream, code) = connect(slow.address(), None, "example.org", 80).await;
    assert_eq!(code, 0x06);
}

#[tokio::test]
async fn a_client_that_never_finishes_the_handshake_is_dropped() {
    let limits = Limits {
        handshake: Duration::from_millis(200),
        ..Limits::default()
    };
    let server = SocksServer::start(Arc::new(DirectDialer), limits)
        .await
        .unwrap();
    let mut stream = TcpStream::connect(server.address()).await.unwrap();
    stream.write_all(&[5]).await.unwrap();
    let mut buffer = [0u8; 1];
    let read = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buffer))
        .await
        .expect("closed well before five seconds");
    assert!(
        matches!(read, Ok(0) | Err(_)),
        "the server closed the connection"
    );
}

#[tokio::test]
async fn the_probe_tells_a_socks_server_from_anything_else() {
    let server = SocksServer::start(Arc::new(DirectDialer), Limits::default())
        .await
        .unwrap();
    assert!(probe(server.address(), Duration::from_secs(2)).await);

    // An echo server is not SOCKS: it answers, but not with a choice.
    let not_socks = echo().await;
    assert!(!probe(not_socks, Duration::from_secs(2)).await);

    // Nothing listening.
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let closed = listener.local_addr().unwrap();
    drop(listener);
    assert!(!probe(closed, Duration::from_secs(2)).await);

    // Silent: accepts and never answers.
    let silent = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let address = silent.local_addr().unwrap();
    tokio::spawn(async move {
        let _held = silent.accept().await;
        std::future::pending::<()>().await;
    });
    assert!(!probe(address, Duration::from_millis(300)).await);
}
