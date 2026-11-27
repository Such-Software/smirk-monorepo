//! A SOCKS5 server on the loopback interface (RFC 1928, with the
//! username/password method of RFC 1929) that hands every CONNECT to a
//! [`Dialer`].
//!
//! Only CONNECT is served. Host names are passed to the dialer as names and
//! never resolved here: with Tor, the exit resolves them, so a local DNS
//! query cannot reveal where the wallet connects.
//!
//! The username and password are not a login. They name an isolation group,
//! the convention Tor itself uses: connections offered with different
//! credentials never share a circuit. A client that offers no credentials
//! gets the shared group. `eigenswap-net` sends random credentials per swap.

use std::{
    future::Future,
    io,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    pin::Pin,
    sync::Arc,
    time::Duration,
};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    task::JoinHandle,
};

const VERSION: u8 = 0x05;
const METHOD_NONE: u8 = 0x00;
const METHOD_USER_PASS: u8 = 0x02;
const METHOD_REFUSED: u8 = 0xff;
const USER_PASS_VERSION: u8 = 0x01;
const COMMAND_CONNECT: u8 = 0x01;
const ADDRESS_IPV4: u8 = 0x01;
const ADDRESS_NAME: u8 = 0x03;
const ADDRESS_IPV6: u8 = 0x04;

const REPLY_SUCCEEDED: u8 = 0x00;
const REPLY_HOST_UNREACHABLE: u8 = 0x04;
const REPLY_CONNECTION_REFUSED: u8 = 0x05;
const REPLY_TTL_EXPIRED: u8 = 0x06;
const REPLY_COMMAND_NOT_SUPPORTED: u8 = 0x07;
const REPLY_ADDRESS_NOT_SUPPORTED: u8 = 0x08;

/// Where a client asked to connect.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    /// A host name, resolved by the dialer (for Tor, by the exit), or an
    /// onion address.
    Name(String, u16),
    /// An IP address the client already had.
    Address(SocketAddr),
}

/// The isolation group a client chose with its credentials. Empty for a
/// client that offered none.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Default)]
pub struct IsolationKey(Vec<u8>);

impl IsolationKey {
    fn from_credentials(username: &[u8], password: &[u8]) -> Self {
        // Length-prefixed, so ("ab", "c") and ("a", "bc") differ.
        let mut key = Vec::with_capacity(2 + username.len() + password.len());
        key.push(u8::try_from(username.len()).unwrap_or(u8::MAX));
        key.extend_from_slice(username);
        key.push(u8::try_from(password.len()).unwrap_or(u8::MAX));
        key.extend_from_slice(password);
        Self(key)
    }

    /// Whether the client offered no credentials.
    #[must_use]
    pub fn is_shared(&self) -> bool {
        self.0.is_empty()
    }
}

/// A connected byte stream.
pub trait Stream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Stream for T {}

/// The result of a dial.
pub type Dialed = io::Result<Box<dyn Stream>>;

/// What a CONNECT is handed to: Tor in production, a plain TCP dialer in
/// tests.
pub trait Dialer: Send + Sync + 'static {
    /// Opens a stream to `target` in the isolation group `isolation`.
    fn connect(
        &self,
        target: Target,
        isolation: IsolationKey,
    ) -> Pin<Box<dyn Future<Output = Dialed> + Send + '_>>;
}

/// Bounds of the server.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Time for a client to finish the SOCKS exchange.
    pub handshake: Duration,
    /// Time for the dialer to open the stream. Onion services can take tens
    /// of seconds on a cold circuit.
    pub connect: Duration,
    /// Connections served at once; more wait for a slot.
    pub concurrent: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            handshake: Duration::from_secs(10),
            connect: Duration::from_secs(90),
            concurrent: 256,
        }
    }
}

/// A running SOCKS5 server. Dropping it stops accepting connections;
/// streams already open run to their end.
pub struct SocksServer {
    address: SocketAddr,
    task: JoinHandle<()>,
}

impl SocksServer {
    /// Binds a random port on 127.0.0.1 and serves CONNECT through `dialer`.
    ///
    /// # Errors
    ///
    /// The loopback port could not be bound.
    pub async fn start(dialer: Arc<dyn Dialer>, limits: Limits) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let address = listener.local_addr()?;
        let slots = Arc::new(Semaphore::new(limits.concurrent.max(1)));
        let task = tokio::spawn(async move {
            loop {
                let Ok((client, _)) = listener.accept().await else {
                    continue;
                };
                let Ok(slot) = Arc::clone(&slots).acquire_owned().await else {
                    return;
                };
                let dialer = Arc::clone(&dialer);
                tokio::spawn(async move {
                    let _slot = slot;
                    let _ = serve(client, dialer.as_ref(), limits).await;
                });
            }
        });
        Ok(Self { address, task })
    }

    /// The loopback address to give SOCKS5 clients.
    #[must_use]
    pub const fn address(&self) -> SocketAddr {
        self.address
    }
}

impl Drop for SocksServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// One client: the SOCKS exchange under the handshake deadline, the dial
/// under the connect deadline, then the bytes both ways.
async fn serve(mut client: TcpStream, dialer: &dyn Dialer, limits: Limits) -> io::Result<()> {
    let (target, isolation) = tokio::time::timeout(limits.handshake, handshake(&mut client))
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "SOCKS handshake timed out"))??;
    let dialed = tokio::time::timeout(limits.connect, dialer.connect(target, isolation)).await;
    let mut upstream = match dialed {
        Ok(Ok(stream)) => stream,
        Ok(Err(error)) => {
            let code = match error.kind() {
                io::ErrorKind::ConnectionRefused => REPLY_CONNECTION_REFUSED,
                io::ErrorKind::TimedOut => REPLY_TTL_EXPIRED,
                _ => REPLY_HOST_UNREACHABLE,
            };
            reply(&mut client, code).await?;
            return Err(error);
        }
        Err(_) => {
            reply(&mut client, REPLY_TTL_EXPIRED).await?;
            return Err(io::Error::new(io::ErrorKind::TimedOut, "dial timed out"));
        }
    };
    reply(&mut client, REPLY_SUCCEEDED).await?;
    tokio::io::copy_bidirectional(&mut client, &mut upstream).await?;
    Ok(())
}

fn refused(reason: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, reason)
}

/// The greeting, the optional credentials and the request. On a request
/// that is not served the client gets the matching reply before the error.
async fn handshake(client: &mut TcpStream) -> io::Result<(Target, IsolationKey)> {
    let mut head = [0u8; 2];
    client.read_exact(&mut head).await?;
    if head[0] != VERSION {
        return Err(refused("not SOCKS5"));
    }
    let mut methods = vec![0u8; usize::from(head[1])];
    client.read_exact(&mut methods).await?;
    // Credentials name an isolation group, so a client that offers them gets
    // the method that carries them.
    let method = if methods.contains(&METHOD_USER_PASS) {
        METHOD_USER_PASS
    } else if methods.contains(&METHOD_NONE) {
        METHOD_NONE
    } else {
        client.write_all(&[VERSION, METHOD_REFUSED]).await?;
        return Err(refused("no acceptable authentication method"));
    };
    client.write_all(&[VERSION, method]).await?;

    let isolation = if method == METHOD_USER_PASS {
        let mut version = [0u8; 1];
        client.read_exact(&mut version).await?;
        if version[0] != USER_PASS_VERSION {
            return Err(refused("bad username/password version"));
        }
        let username = read_counted(client).await?;
        let password = read_counted(client).await?;
        client.write_all(&[USER_PASS_VERSION, 0x00]).await?;
        IsolationKey::from_credentials(&username, &password)
    } else {
        IsolationKey::default()
    };

    let mut request = [0u8; 4];
    client.read_exact(&mut request).await?;
    if request[0] != VERSION {
        return Err(refused("not SOCKS5"));
    }
    if request[1] != COMMAND_CONNECT {
        reply(client, REPLY_COMMAND_NOT_SUPPORTED).await?;
        return Err(refused("only CONNECT is served"));
    }
    let target = match request[3] {
        ADDRESS_IPV4 => {
            let mut ip = [0u8; 4];
            client.read_exact(&mut ip).await?;
            Target::Address(SocketAddr::from((
                Ipv4Addr::from(ip),
                read_port(client).await?,
            )))
        }
        ADDRESS_IPV6 => {
            let mut ip = [0u8; 16];
            client.read_exact(&mut ip).await?;
            Target::Address(SocketAddr::from((
                Ipv6Addr::from(ip),
                read_port(client).await?,
            )))
        }
        ADDRESS_NAME => {
            let name = read_counted(client).await?;
            let port = read_port(client).await?;
            match String::from_utf8(name) {
                Ok(name) if !name.is_empty() && name.is_ascii() => Target::Name(name, port),
                _ => {
                    reply(client, REPLY_ADDRESS_NOT_SUPPORTED).await?;
                    return Err(refused("the host name is not ASCII"));
                }
            }
        }
        _ => {
            reply(client, REPLY_ADDRESS_NOT_SUPPORTED).await?;
            return Err(refused("unknown address type"));
        }
    };
    Ok((target, isolation))
}

async fn read_counted(client: &mut TcpStream) -> io::Result<Vec<u8>> {
    let mut length = [0u8; 1];
    client.read_exact(&mut length).await?;
    let mut bytes = vec![0u8; usize::from(length[0])];
    client.read_exact(&mut bytes).await?;
    Ok(bytes)
}

async fn read_port(client: &mut TcpStream) -> io::Result<u16> {
    let mut port = [0u8; 2];
    client.read_exact(&mut port).await?;
    Ok(u16::from_be_bytes(port))
}

/// A reply without a bound address: nothing a client of this server uses,
/// and nothing about the exit is disclosed.
async fn reply(client: &mut TcpStream, code: u8) -> io::Result<()> {
    client
        .write_all(&[VERSION, code, 0x00, ADDRESS_IPV4, 0, 0, 0, 0, 0, 0])
        .await
}

/// Whether a SOCKS5 server answers at `address` within `within`: the probe
/// before adopting a Tor the user already runs (9050, or Tor Browser's 9150).
/// Absent evidence is not health: no answer, a wrong answer and a timeout
/// all give `false`.
pub async fn probe(address: SocketAddr, within: Duration) -> bool {
    let attempt = async {
        let mut stream = TcpStream::connect(address).await?;
        stream.write_all(&[VERSION, 1, METHOD_NONE]).await?;
        let mut answer = [0u8; 2];
        stream.read_exact(&mut answer).await?;
        Ok::<_, io::Error>(answer == [VERSION, METHOD_NONE])
    };
    matches!(tokio::time::timeout(within, attempt).await, Ok(Ok(true)))
}
