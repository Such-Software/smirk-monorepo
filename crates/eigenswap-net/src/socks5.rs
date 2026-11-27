//! A SOCKS5 client (RFC 1928, RFC 1929) with remote name resolution, and
//! the provider built on it for a local Tor SOCKS port (TRANSPORTS,
//! provider `desktop-tor`).
//!
//! Names are never resolved on this machine: a DNS name or an onion name is
//! sent to the proxy as a name (address type 3), so no resolver outside the
//! proxy sees it (NET-8). The proxy must be on the loopback interface.
//!
//! This module contains no Tor client and starts none.

use std::net::{IpAddr, SocketAddr};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
};

use crate::{
    limits::PROVIDER_STATUS_TIMEOUT,
    provider::{
        BoxFuture, ByteStream, DialError, Disclosure, OperatorLearns, PeerLearns, ProviderStatus,
        Requirement, StreamProvider,
    },
    target::{DialTarget, TargetHost},
};

const VERSION: u8 = 0x05;
const METHOD_NONE: u8 = 0x00;
const METHOD_USER_PASS: u8 = 0x02;
const METHOD_REFUSED: u8 = 0xff;
const USER_PASS_VERSION: u8 = 0x01;
const COMMAND_CONNECT: u8 = 0x01;
const ADDRESS_V4: u8 = 0x01;
const ADDRESS_NAME: u8 = 0x03;
const ADDRESS_V6: u8 = 0x04;

/// A failure of the SOCKS5 exchange. Each variant says what the proxy did.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum SocksError {
    /// The proxy did not answer as a SOCKS5 server.
    #[error("the proxy is not a SOCKS5 server (answered version {0:#04x})")]
    NotSocks5(u8),
    /// The proxy accepted none of the offered authentication methods.
    #[error("the SOCKS5 proxy accepted none of the offered authentication methods")]
    NoAcceptableMethod,
    /// The proxy chose a method that was not offered.
    #[error("the SOCKS5 proxy chose authentication method {0:#04x}, which was not offered")]
    UnofferedMethod(u8),
    /// The proxy rejected the isolation credentials.
    #[error("the SOCKS5 proxy rejected the credentials")]
    CredentialsRejected,
    /// A user name or password is empty or longer than 255 bytes (RFC 1929).
    #[error("refused: SOCKS5 user name and password must each be 1 to 255 bytes")]
    InvalidCredentials,
    /// The host name is longer than 255 bytes (RFC 1928).
    #[error("refused: a SOCKS5 host name is at most 255 bytes")]
    NameTooLong,
    /// The proxy refused or failed the connection; the code is from RFC 1928
    /// section 6, or a Tor extended code (0xF0 to 0xF7) for onion services.
    #[error("the SOCKS5 proxy could not connect: {}", reply_text(*.0))]
    Refused(u8),
    /// The reply is malformed.
    #[error("the SOCKS5 proxy sent a malformed reply: {0}")]
    Malformed(&'static str),
    /// The connection to the proxy ended in the middle of the exchange.
    #[error("the connection to the SOCKS5 proxy ended during the handshake")]
    Truncated,
}

fn reply_text(code: u8) -> String {
    let text = match code {
        0x01 => "general failure",
        0x02 => "connection not allowed by the rule set",
        0x03 => "network unreachable",
        0x04 => "host unreachable",
        0x05 => "connection refused",
        0x06 => "time to live expired",
        0x07 => "command not supported",
        0x08 => "address type not supported",
        0xf0 => "onion service descriptor not found",
        0xf1 => "onion service descriptor is invalid",
        0xf2 => "onion service introduction failed",
        0xf3 => "onion service rendezvous failed",
        0xf4 => "onion service requires client authorization",
        0xf5 => "onion service client authorization is wrong",
        0xf6 => "onion address is invalid",
        0xf7 => "onion service introduction timed out",
        _ => "unassigned reply code",
    };
    format!("{text} (code {code:#04x})")
}

/// Credentials sent to the proxy. A Tor SOCKS port puts streams with
/// different credentials on different circuits, so one pair per swap keeps
/// swaps from sharing an exit.
#[derive(Clone, PartialEq, Eq)]
pub struct Isolation {
    username: Vec<u8>,
    password: Vec<u8>,
}

impl core::fmt::Debug for Isolation {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Isolation(<redacted>)")
    }
}

impl Isolation {
    /// Fresh random credentials: 16 random bytes, hex, as user name and as
    /// password. A provider uses these unless the caller sets its own.
    #[must_use]
    pub fn random() -> Self {
        let mut bytes = [0u8; 32];
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut bytes);
        let hex = |part: &[u8]| {
            part.iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
                .into_bytes()
        };
        Self {
            username: hex(&bytes[..16]),
            password: hex(&bytes[16..]),
        }
    }

    /// Isolation credentials. Each part is 1 to 255 bytes (RFC 1929).
    pub fn new(username: &[u8], password: &[u8]) -> Result<Self, SocksError> {
        let valid = |part: &[u8]| (1..=255).contains(&part.len());
        if !valid(username) || !valid(password) {
            return Err(SocksError::InvalidCredentials);
        }
        Ok(Self {
            username: username.to_vec(),
            password: password.to_vec(),
        })
    }
}

async fn read_exact<S: AsyncRead + Unpin, const N: usize>(
    io: &mut S,
) -> Result<[u8; N], DialError> {
    let mut buffer = [0u8; N];
    match io.read_exact(&mut buffer).await {
        Ok(_) => Ok(buffer),
        Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => {
            Err(SocksError::Truncated.into())
        }
        Err(error) => Err(error.into()),
    }
}

/// Negotiates the authentication method (RFC 1928 section 3, RFC 1929).
///
/// With credentials only user name and password is offered, so a proxy
/// cannot quietly drop the isolation by choosing "no authentication".
async fn authenticate<S: AsyncRead + AsyncWrite + Unpin>(
    io: &mut S,
    isolation: Option<&Isolation>,
) -> Result<(), DialError> {
    let offered = if isolation.is_some() {
        METHOD_USER_PASS
    } else {
        METHOD_NONE
    };
    io.write_all(&[VERSION, 1, offered]).await?;
    io.flush().await?;
    let [version, method] = read_exact::<_, 2>(io).await?;
    if version != VERSION {
        return Err(SocksError::NotSocks5(version).into());
    }
    if method == METHOD_REFUSED {
        return Err(SocksError::NoAcceptableMethod.into());
    }
    if method != offered {
        return Err(SocksError::UnofferedMethod(method).into());
    }
    if let Some(isolation) = isolation {
        let mut request = vec![USER_PASS_VERSION];
        // Lengths were bounded to 255 when the credentials were formed.
        request.push(
            u8::try_from(isolation.username.len()).map_err(|_| SocksError::InvalidCredentials)?,
        );
        request.extend_from_slice(&isolation.username);
        request.push(
            u8::try_from(isolation.password.len()).map_err(|_| SocksError::InvalidCredentials)?,
        );
        request.extend_from_slice(&isolation.password);
        io.write_all(&request).await?;
        io.flush().await?;
        let [version, status] = read_exact::<_, 2>(io).await?;
        if version != USER_PASS_VERSION {
            return Err(SocksError::Malformed("unknown authentication reply version").into());
        }
        if status != 0 {
            return Err(SocksError::CredentialsRejected.into());
        }
    }
    Ok(())
}

/// Runs the SOCKS5 client side on `io` and asks the proxy to connect to
/// `target`. On success `io` is the byte stream to the target and no byte
/// beyond the proxy's reply has been consumed.
pub async fn connect_through<S: AsyncRead + AsyncWrite + Unpin>(
    io: &mut S,
    target: &DialTarget,
    isolation: Option<&Isolation>,
) -> Result<(), DialError> {
    // Build the request first: a refusal that needs no I/O comes first.
    let mut request = vec![VERSION, COMMAND_CONNECT, 0x00];
    match target.host() {
        TargetHost::Ip(IpAddr::V4(ip)) => {
            request.push(ADDRESS_V4);
            request.extend_from_slice(&ip.octets());
        }
        TargetHost::Ip(IpAddr::V6(ip)) => {
            request.push(ADDRESS_V6);
            request.extend_from_slice(&ip.octets());
        }
        TargetHost::Dns { .. } | TargetHost::Onion(_) => {
            // Remote resolution: the name goes to the proxy as a name.
            let name = target.host_text();
            let length = u8::try_from(name.len()).map_err(|_| SocksError::NameTooLong)?;
            request.push(ADDRESS_NAME);
            request.push(length);
            request.extend_from_slice(name.as_bytes());
        }
    }
    request.extend_from_slice(&target.port().to_be_bytes());

    authenticate(io, isolation).await?;
    io.write_all(&request).await?;
    io.flush().await?;

    let [version, reply, reserved, address_type] = read_exact::<_, 4>(io).await?;
    if version != VERSION {
        return Err(SocksError::NotSocks5(version).into());
    }
    if reply != 0 {
        return Err(SocksError::Refused(reply).into());
    }
    if reserved != 0 {
        return Err(SocksError::Malformed("reserved byte is not zero").into());
    }
    // The bound address is read and discarded, byte exact, so that the next
    // byte read belongs to the target.
    match address_type {
        ADDRESS_V4 => {
            read_exact::<_, 6>(io).await?;
        }
        ADDRESS_V6 => {
            read_exact::<_, 18>(io).await?;
        }
        ADDRESS_NAME => {
            let [length] = read_exact::<_, 1>(io).await?;
            let mut rest = vec![0u8; usize::from(length) + 2];
            io.read_exact(&mut rest).await.map_err(|error| {
                if error.kind() == std::io::ErrorKind::UnexpectedEof {
                    DialError::from(SocksError::Truncated)
                } else {
                    DialError::from(error)
                }
            })?;
        }
        _ => return Err(SocksError::Malformed("unknown bound address type").into()),
    }
    Ok(())
}

/// Streams through a SOCKS5 proxy on this machine that is an anonymizing
/// client, in practice a Tor SOCKS port.
///
/// The provider cannot verify what is behind the port. The caller states it
/// by choosing this constructor, and the disclosure repeats the assumption.
///
/// SPEC-GAP(TRANSPORTS): the dial interface has no way for a provider to
/// prove what it claims in `satisfies`. See QUESTIONS.md, round three, T9.
#[derive(Clone, Debug)]
pub struct Socks5Provider {
    proxy: SocketAddr,
    isolation: Option<Isolation>,
}

impl Socks5Provider {
    /// A provider for a Tor SOCKS port at `proxy`, which must be a loopback
    /// address: the request names the destination in the clear.
    ///
    /// Every provider starts with its own random isolation credentials, so
    /// its streams never share a circuit with other users of the same port,
    /// including another swap (TRANSPORTS). Use one provider per swap.
    pub fn local_tor(proxy: SocketAddr) -> Result<Self, DialError> {
        if !proxy.ip().is_loopback() {
            return Err(DialError::ProxyNotLoopback(proxy));
        }
        Ok(Self {
            proxy,
            isolation: Some(Isolation::random()),
        })
    }

    /// Sends these credentials with every dial instead of the random ones,
    /// for a caller that keys isolation itself, for example per swap.
    #[must_use]
    pub fn with_isolation(mut self, isolation: Isolation) -> Self {
        self.isolation = Some(isolation);
        self
    }

    /// Sends no credentials, so streams may share circuits with other users
    /// of the port. Only for a proxy that refuses user name and password.
    #[must_use]
    pub fn without_isolation(mut self) -> Self {
        self.isolation = None;
        self
    }
}

impl StreamProvider for Socks5Provider {
    fn id(&self) -> &'static str {
        "socks5-local-tor"
    }

    fn disclosure(&self) -> Disclosure {
        Disclosure {
            peer_learns: PeerLearns::AnonymizingCircuit,
            operator_learns: OperatorLearns::Nothing,
            summary: "Through the local Tor client: the peer sees a Tor circuit, not this device's network address. This holds only if the configured port is a Tor SOCKS port.",
        }
    }

    fn satisfies(&self, _requirements: &[Requirement]) -> bool {
        // Both requirements hold for a Tor SOCKS port: the peer sees a
        // circuit, and no single relay sees both ends.
        true
    }

    fn status(&self) -> BoxFuture<'_, ProviderStatus> {
        Box::pin(async move {
            // Evidence, not hope: the port must answer the SOCKS5 greeting,
            // and in bounded time. A port that accepts and stays silent is
            // unavailable, not ready.
            let probe = async {
                let mut stream = TcpStream::connect(self.proxy).await.ok()?;
                authenticate(&mut stream, self.isolation.as_ref())
                    .await
                    .ok()
            };
            match tokio::time::timeout(PROVIDER_STATUS_TIMEOUT, probe).await {
                Ok(Some(())) => ProviderStatus::Ready,
                Ok(None) | Err(_) => ProviderStatus::Unavailable,
            }
        })
    }

    fn dial(&self, target: DialTarget) -> BoxFuture<'_, Result<ByteStream, DialError>> {
        Box::pin(async move {
            let mut stream = TcpStream::connect(self.proxy).await?;
            stream.set_nodelay(true)?;
            connect_through(&mut stream, &target, self.isolation.as_ref()).await?;
            Ok(Box::new(stream) as ByteStream)
        })
    }
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use tokio::net::TcpListener;

    use super::*;
    use crate::target::AddressSource;

    /// What the fake proxy saw and how it was told to answer.
    #[derive(Clone, Debug, Default, PartialEq, Eq)]
    struct Seen {
        greeting: Vec<u8>,
        credentials: Option<(Vec<u8>, Vec<u8>)>,
        request: Vec<u8>,
    }

    #[derive(Clone, Copy)]
    struct Script {
        method: u8,
        auth_status: u8,
        reply: u8,
        bound_type: u8,
    }

    // A Tor SOCKS port accepts user name and password, which every provider
    // sends by default.
    const OK: Script = Script {
        method: METHOD_USER_PASS,
        auth_status: 0,
        reply: 0,
        bound_type: ADDRESS_V4,
    };

    /// A loopback fake SOCKS5 server for one connection. After a successful
    /// CONNECT it echoes what it reads, so the test can see that the stream
    /// is transparent and that no byte was lost.
    async fn fake_proxy(script: Script) -> (SocketAddr, tokio::task::JoinHandle<Seen>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .expect("binds");
        let address = listener.local_addr().expect("bound");
        let task = tokio::spawn(async move {
            let (mut io, _) = listener.accept().await.expect("accepts");
            let mut seen = Seen::default();
            let mut head = [0u8; 2];
            io.read_exact(&mut head).await.expect("greeting head");
            let mut methods = vec![0u8; usize::from(head[1])];
            io.read_exact(&mut methods).await.expect("methods");
            seen.greeting = [head.to_vec(), methods].concat();
            io.write_all(&[VERSION, script.method])
                .await
                .expect("method");
            if script.method == METHOD_REFUSED {
                return seen;
            }
            if script.method == METHOD_USER_PASS {
                let mut byte = [0u8; 2];
                io.read_exact(&mut byte).await.expect("auth head");
                let mut user = vec![0u8; usize::from(byte[1])];
                io.read_exact(&mut user).await.expect("user");
                let mut length = [0u8; 1];
                io.read_exact(&mut length).await.expect("password length");
                let mut password = vec![0u8; usize::from(length[0])];
                io.read_exact(&mut password).await.expect("password");
                seen.credentials = Some((user, password));
                io.write_all(&[USER_PASS_VERSION, script.auth_status])
                    .await
                    .expect("status");
                if script.auth_status != 0 {
                    return seen;
                }
            }
            let mut head = [0u8; 4];
            if io.read_exact(&mut head).await.is_err() {
                return seen;
            }
            let rest = match head[3] {
                ADDRESS_V4 => 4 + 2,
                ADDRESS_V6 => 16 + 2,
                _ => {
                    let mut length = [0u8; 1];
                    io.read_exact(&mut length).await.expect("name length");
                    seen.request.extend_from_slice(&head);
                    seen.request.push(length[0]);
                    usize::from(length[0]) + 2
                }
            };
            if seen.request.is_empty() {
                seen.request.extend_from_slice(&head);
            }
            let mut tail = vec![0u8; rest];
            io.read_exact(&mut tail).await.expect("request tail");
            seen.request.extend_from_slice(&tail);

            let mut reply = vec![VERSION, script.reply, 0x00, script.bound_type];
            match script.bound_type {
                ADDRESS_V4 => reply.extend_from_slice(&[0, 0, 0, 0, 0, 0]),
                ADDRESS_V6 => reply.extend_from_slice(&[0; 18]),
                ADDRESS_NAME => reply.extend_from_slice(&[3, b'a', b'b', b'c', 0x1f, 0x90]),
                _ => reply.extend_from_slice(&[0; 6]),
            }
            // The first target bytes follow the reply in the same write, to
            // prove the client does not read past the reply.
            reply.extend_from_slice(b"hello");
            io.write_all(&reply).await.expect("reply");
            if script.reply == 0 {
                let mut buffer = [0u8; 64];
                while let Ok(read) = io.read(&mut buffer).await {
                    if read == 0 || io.write_all(&buffer[..read]).await.is_err() {
                        break;
                    }
                }
            }
            seen
        });
        (address, task)
    }

    fn name_target() -> DialTarget {
        DialTarget::dns("maker.example.org", None, 9939, AddressSource::Untrusted).expect("valid")
    }

    async fn greeting_and_first_bytes(stream: &mut ByteStream) {
        let mut hello = [0u8; 5];
        stream.read_exact(&mut hello).await.expect("target bytes");
        assert_eq!(&hello, b"hello");
        stream.write_all(b"echo me").await.expect("writes");
        let mut echo = [0u8; 7];
        stream.read_exact(&mut echo).await.expect("echo");
        assert_eq!(&echo, b"echo me");
    }

    #[tokio::test]
    async fn names_are_resolved_by_the_proxy() {
        for bound_type in [ADDRESS_V4, ADDRESS_V6, ADDRESS_NAME] {
            let (proxy, task) = fake_proxy(Script { bound_type, ..OK }).await;
            let provider = Socks5Provider::local_tor(proxy).expect("loopback");
            let mut stream = provider.dial(name_target()).await.expect("connects");
            greeting_and_first_bytes(&mut stream).await;
            drop(stream);
            let seen = task.await.expect("proxy task");
            assert_eq!(seen.greeting, [VERSION, 1, METHOD_USER_PASS]);
            assert!(seen.credentials.is_some(), "isolation is on by default");
            let mut expected = vec![VERSION, COMMAND_CONNECT, 0, ADDRESS_NAME, 17];
            expected.extend_from_slice(b"maker.example.org");
            expected.extend_from_slice(&9939u16.to_be_bytes());
            assert_eq!(seen.request, expected, "the name itself goes to the proxy");
        }
    }

    #[tokio::test]
    async fn an_onion_address_is_sent_as_a_name() {
        let (proxy, task) = fake_proxy(OK).await;
        let provider = Socks5Provider::local_tor(proxy).expect("loopback");
        let address = "3xl2zfur4tpebogsrgn3l7l2illzkhwi3755jplmycmn4q77nxsrl6qd";
        let target = DialTarget::onion(address, 9939, AddressSource::Untrusted).expect("valid");
        let mut stream = provider.dial(target).await.expect("connects");
        greeting_and_first_bytes(&mut stream).await;
        drop(stream);
        let seen = task.await.expect("proxy task");
        assert_eq!(seen.request[3], ADDRESS_NAME);
        assert_eq!(usize::from(seen.request[4]), 62);
        assert_eq!(&seen.request[5..67], format!("{address}.onion").as_bytes());
        assert_eq!(&seen.request[67..], &9939u16.to_be_bytes());
    }

    #[tokio::test]
    async fn ip_literals_use_their_own_address_types() {
        for (text, kind, length) in [
            ("1.1.1.1", ADDRESS_V4, 4),
            ("2606:4700::1111", ADDRESS_V6, 16),
        ] {
            let (proxy, task) = fake_proxy(OK).await;
            let provider = Socks5Provider::local_tor(proxy).expect("loopback");
            let ip: IpAddr = text.parse().expect("an address");
            let target = DialTarget::ip(ip, 443, AddressSource::Untrusted).expect("routable");
            let stream = provider.dial(target).await.expect("connects");
            drop(stream);
            let seen = task.await.expect("proxy task");
            assert_eq!(seen.request[3], kind);
            assert_eq!(seen.request.len(), 4 + length + 2);
            assert_eq!(&seen.request[4 + length..], &443u16.to_be_bytes());
        }
    }

    #[tokio::test]
    async fn isolation_credentials_are_sent_and_never_downgraded() {
        let isolation = Isolation::new(b"swap-7", b"0123456789abcdef").expect("valid");
        let (proxy, task) = fake_proxy(Script {
            method: METHOD_USER_PASS,
            ..OK
        })
        .await;
        let provider = Socks5Provider::local_tor(proxy)
            .expect("loopback")
            .with_isolation(isolation.clone());
        let mut stream = provider.dial(name_target()).await.expect("connects");
        greeting_and_first_bytes(&mut stream).await;
        drop(stream);
        let seen = task.await.expect("proxy task");
        assert_eq!(seen.greeting, [VERSION, 1, METHOD_USER_PASS]);
        assert_eq!(
            seen.credentials,
            Some((b"swap-7".to_vec(), b"0123456789abcdef".to_vec()))
        );

        // A proxy that answers "no authentication" would drop the isolation,
        // with chosen and with default credentials alike.
        for provider in [
            Socks5Provider::local_tor(([127, 0, 0, 1], 9).into())
                .expect("loopback")
                .with_isolation(isolation.clone()),
            Socks5Provider::local_tor(([127, 0, 0, 1], 9).into()).expect("loopback"),
        ] {
            let (proxy, _task) = fake_proxy(Script {
                method: METHOD_NONE,
                ..OK
            })
            .await;
            let provider = Socks5Provider { proxy, ..provider };
            assert!(matches!(
                provider.dial(name_target()).await,
                Err(DialError::Socks(SocksError::UnofferedMethod(METHOD_NONE)))
            ));
        }
        // Only an explicit opt-out sends none.
        let (proxy, task) = fake_proxy(Script {
            method: METHOD_NONE,
            ..OK
        })
        .await;
        let provider = Socks5Provider::local_tor(proxy)
            .expect("loopback")
            .without_isolation();
        let stream = provider.dial(name_target()).await.expect("connects");
        drop(stream);
        let seen = task.await.expect("proxy task");
        assert_eq!(seen.greeting, [VERSION, 1, METHOD_NONE]);
        assert_eq!(seen.credentials, None);

        // Default credentials differ between providers, so two swaps never
        // share a circuit by accident (TRANSPORTS).
        let a = Socks5Provider::local_tor(([127, 0, 0, 1], 9).into()).expect("loopback");
        let b = Socks5Provider::local_tor(([127, 0, 0, 1], 9).into()).expect("loopback");
        assert!(a.isolation.is_some() && b.isolation.is_some());
        assert_ne!(a.isolation, b.isolation);
        let random = Isolation::random();
        assert_eq!((random.username.len(), random.password.len()), (32, 32));

        // Rejected credentials.
        let (proxy, _task) = fake_proxy(Script {
            method: METHOD_USER_PASS,
            auth_status: 1,
            ..OK
        })
        .await;
        let provider = Socks5Provider::local_tor(proxy)
            .expect("loopback")
            .with_isolation(isolation);
        assert!(matches!(
            provider.dial(name_target()).await,
            Err(DialError::Socks(SocksError::CredentialsRejected))
        ));

        assert_eq!(
            Isolation::new(b"", b"x"),
            Err(SocksError::InvalidCredentials)
        );
        assert_eq!(
            Isolation::new(b"x", &[0; 256]),
            Err(SocksError::InvalidCredentials)
        );
        assert_eq!(
            format!("{:?}", Isolation::new(b"user", b"secret").expect("valid")),
            "Isolation(<redacted>)"
        );
    }

    #[tokio::test]
    async fn proxy_refusals_are_typed() {
        for code in [
            0x01u8, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0xf0, 0xf7, 0x77,
        ] {
            let (proxy, _task) = fake_proxy(Script { reply: code, ..OK }).await;
            let provider = Socks5Provider::local_tor(proxy).expect("loopback");
            match provider.dial(name_target()).await {
                Err(DialError::Socks(SocksError::Refused(seen))) => {
                    assert_eq!(seen, code);
                    assert!(SocksError::Refused(seen).to_string().contains("code"));
                }
                other => panic!("code {code:#x}: {:?}", other.map(|_| "stream")),
            }
        }
        let (proxy, _task) = fake_proxy(Script {
            method: METHOD_REFUSED,
            ..OK
        })
        .await;
        let provider = Socks5Provider::local_tor(proxy).expect("loopback");
        assert!(matches!(
            provider.dial(name_target()).await,
            Err(DialError::Socks(SocksError::NoAcceptableMethod))
        ));
        let (proxy, _task) = fake_proxy(Script {
            bound_type: 0x09,
            ..OK
        })
        .await;
        let provider = Socks5Provider::local_tor(proxy).expect("loopback");
        assert!(matches!(
            provider.dial(name_target()).await,
            Err(DialError::Socks(SocksError::Malformed(_)))
        ));
    }

    #[tokio::test]
    async fn a_server_that_is_not_socks5_or_hangs_up_is_refused() {
        // Not SOCKS5: answers with an HTTP status line.
        let (mut client, mut server) = tokio::io::duplex(256);
        let answer = tokio::spawn(async move {
            let mut greeting = [0u8; 3];
            server.read_exact(&mut greeting).await.expect("greeting");
            server
                .write_all(b"HTTP/1.1 400 Bad Request\r\n")
                .await
                .expect("writes");
            server
        });
        assert!(matches!(
            connect_through(&mut client, &name_target(), None).await,
            Err(DialError::Socks(SocksError::NotSocks5(b'H')))
        ));
        drop(answer.await);

        // Hangs up after the method selection.
        let (mut client, mut server) = tokio::io::duplex(256);
        tokio::spawn(async move {
            let mut greeting = [0u8; 3];
            server.read_exact(&mut greeting).await.expect("greeting");
            server
                .write_all(&[VERSION, METHOD_NONE])
                .await
                .expect("writes");
            let mut request = [0u8; 24];
            server.read_exact(&mut request).await.expect("request");
            server.write_all(&[VERSION, 0]).await.expect("half a reply");
        });
        assert!(matches!(
            connect_through(&mut client, &name_target(), None).await,
            Err(DialError::Socks(SocksError::Truncated))
        ));
    }

    #[tokio::test]
    async fn the_proxy_must_be_on_this_machine_and_must_answer() {
        let remote: SocketAddr = "192.0.2.10:9050".parse().expect("an address");
        assert!(matches!(
            Socks5Provider::local_tor(remote),
            Err(DialError::ProxyNotLoopback(_))
        ));

        // Status is evidence: a port that answers the greeting is ready, a
        // closed port is unavailable.
        let (proxy, _task) = fake_proxy(OK).await;
        let provider = Socks5Provider::local_tor(proxy).expect("loopback");
        assert_eq!(provider.status().await, ProviderStatus::Ready);
        let closed = {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
                .await
                .expect("binds");
            listener.local_addr().expect("bound")
        };
        let provider = Socks5Provider::local_tor(closed).expect("loopback");
        assert_eq!(provider.status().await, ProviderStatus::Unavailable);
        assert!(matches!(
            provider.dial(name_target()).await,
            Err(DialError::Io(_))
        ));

        assert!(provider.satisfies(&[
            Requirement::HideAddressFromPeer,
            Requirement::HidePeerFromOperator
        ]));
        assert_eq!(
            provider.disclosure().peer_learns,
            PeerLearns::AnonymizingCircuit
        );
    }

    #[tokio::test]
    async fn an_over_long_name_is_refused_before_any_byte_is_sent() {
        let label = "a".repeat(63);
        let name = format!("{label}.{label}.{label}.{label}");
        assert_eq!(name.len(), 255);
        // 253 is the longest name a target accepts, so the SOCKS bound of 255
        // cannot be reached through `DialTarget`; the guard stays as a backstop.
        assert!(DialTarget::dns(&name, None, 1, AddressSource::User).is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_port_is_unavailable_within_the_probe_deadline() {
        // A port that accepts and never answers the greeting.
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .expect("binds");
        let proxy = listener.local_addr().expect("bound");
        let _held = tokio::spawn(async move {
            let (io, _) = listener.accept().await.expect("accepts");
            std::future::pending::<()>().await;
            drop(io);
        });
        let provider = Socks5Provider::local_tor(proxy).expect("loopback");
        let started = tokio::time::Instant::now();
        assert_eq!(provider.status().await, ProviderStatus::Unavailable);
        assert!(started.elapsed() >= PROVIDER_STATUS_TIMEOUT);
    }
}
