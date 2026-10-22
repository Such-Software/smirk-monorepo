use crate::{refuse, Error, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

const MAX_RESPONSE: usize = 128 * 1024;
const MAX_HEADERS: usize = 8192;

/// Native custody supplies this value in process. It is never loaded from a
/// URL, command line, JavaScript, journal or environment by this crate.
/// ```compile_fail
/// use basicswap_desktop_engine::Credentials;
/// fn leaks<T: std::fmt::Debug>() {}
/// leaks::<Credentials>();
/// ```
/// ```compile_fail
/// use basicswap_desktop_engine::Credentials;
/// fn leaks<T: serde::Serialize>() {}
/// leaks::<Credentials>();
/// ```
pub struct Credentials(Zeroizing<String>);
impl Credentials {
    pub fn from_password(password: Zeroizing<Vec<u8>>) -> Result<Self> {
        if password.is_empty()
            || password.len() > 1024
            || std::str::from_utf8(&password).is_err()
            || password.iter().any(|byte| *byte < 32 || *byte == 127)
        {
            return Err(refuse(
                "native engine credential is empty, invalid or too long",
            ));
        }
        // BasicSwap ignores the username. The supplied password is only ever
        // sent to the explicitly pinned numeric loopback endpoint.
        let mut clear = Zeroizing::new(Vec::with_capacity(6 + password.len()));
        clear.extend_from_slice(b"smirk:");
        clear.extend_from_slice(&password);
        let encoded = Zeroizing::new(STANDARD.encode(&clear));
        drop(password); // Consume and wipe the supplied native credential.
        Ok(Self(encoded))
    }
}

/// Constructors are private: the public controller alone selects API methods.
pub struct Request {
    path: String,
    body: Option<Vec<u8>>,
    send_before: Option<Instant>,
}
impl Request {
    pub(crate) fn get(path: String) -> Self {
        Self {
            path,
            body: None,
            send_before: None,
        }
    }
    pub(crate) fn post(path: String, body: Vec<u8>, send_before: Instant) -> Self {
        Self {
            path,
            body: Some(body),
            send_before: Some(send_before),
        }
    }
    pub fn path(&self) -> &str {
        &self.path
    }
    pub fn body(&self) -> Option<&[u8]> {
        self.body.as_deref()
    }
    /// Latest monotonic time for sending any POST bytes. Trusted adapters must
    /// enforce this after connection/admission work and before each write.
    pub fn send_deadline(&self) -> Option<Instant> {
        self.send_before
    }
}

/// Trusted native adapter seam. Implementations must preserve endpoint binding,
/// bounded responses, send deadlines and single-attempt semantics. HTTP errors may follow a
/// committed mutation. Raw response bytes must never be logged or exposed to UI.
pub trait EngineTransport {
    fn endpoint(&self) -> SocketAddr;
    fn exchange(&mut self, request: &Request) -> Result<Zeroizing<Vec<u8>>>;
}

/// HTTP/1.x over numeric loopback only. No DNS, TLS fallback, redirects, proxies,
/// cookies, compression, HTTP retry or generic JSON-RPC forwarding.
pub struct LoopbackHttp {
    endpoint: SocketAddr,
    credentials: Credentials,
    timeout: Duration,
}
impl LoopbackHttp {
    pub fn new(endpoint: SocketAddr, credentials: Credentials, timeout: Duration) -> Result<Self> {
        if !endpoint.ip().is_loopback()
            || endpoint.port() == 0
            || timeout.is_zero()
            || timeout > Duration::from_secs(30)
        {
            return Err(refuse(
                "engine HTTP requires numeric loopback and a bounded nonzero timeout",
            ));
        }
        Ok(Self {
            endpoint,
            credentials,
            timeout,
        })
    }
}
fn io(stage: &'static str, error: std::io::Error) -> Error {
    let kind = error.kind();
    drop(error); // Do not retain an arbitrary underlying message.
    Error::Io { stage, kind }
}
fn remaining(deadline: Instant) -> Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or_else(|| refuse("local engine HTTP deadline exceeded"))
}
impl EngineTransport for LoopbackHttp {
    fn endpoint(&self) -> SocketAddr {
        self.endpoint
    }
    fn exchange(&mut self, request: &Request) -> Result<Zeroizing<Vec<u8>>> {
        self.exchange_checked(request, |_| Ok(()))
    }
}
impl LoopbackHttp {
    /// Run a trusted native channel-ownership check after connecting and before
    /// any HTTP or credential bytes are sent. The callback must be bounded and
    /// must not read/write the stream. POST expiry is checked after it returns.
    pub fn exchange_checked(
        &mut self,
        request: &Request,
        check_connected: impl FnOnce(&TcpStream) -> Result<()>,
    ) -> Result<Zeroizing<Vec<u8>>> {
        if !request.path.starts_with("/json")
            || request.path.len() > 256
            || request.path.bytes().any(|b| !(33..=126).contains(&b))
            || request.body.as_ref().is_some_and(|body| body.len() > 8192)
        {
            return Err(refuse("local engine request exceeds its fixed API bounds"));
        }
        let deadline = Instant::now() + self.timeout;
        let send_deadline = request
            .send_before
            .map_or(deadline, |limit| limit.min(deadline));
        let mut stream = TcpStream::connect_timeout(&self.endpoint, remaining(send_deadline)?)
            .map_err(|e| io("local engine connect failed", e))?;
        check_connected(&stream)?;
        remaining(send_deadline)?;
        let method = if request.body.is_some() {
            "POST"
        } else {
            "GET"
        };
        let body = request.body.as_deref().unwrap_or_default();
        let mut outgoing = Zeroizing::new(Vec::with_capacity(2048 + body.len()));
        write!(&mut *outgoing, "{method} {} HTTP/1.0\r\nHost: {}\r\nAuthorization: Basic {}\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", request.path, self.endpoint, self.credentials.0.as_str(), body.len())
            .map_err(|e| io("local engine request encoding failed", e))?;
        outgoing.extend_from_slice(body);
        let mut written = 0;
        while written < outgoing.len() {
            stream
                .set_write_timeout(Some(remaining(send_deadline)?))
                .map_err(|e| io("local engine write timeout setup failed", e))?;
            let count = stream
                .write(&outgoing[written..])
                .map_err(|e| io("local engine request write failed", e))?;
            if count == 0 {
                return Err(refuse("local engine request write stopped"));
            }
            written += count;
        }
        let mut response = Zeroizing::new(Vec::with_capacity(MAX_RESPONSE + MAX_HEADERS + 1));
        let mut buffer = Zeroizing::new([0u8; 4096]);
        loop {
            stream
                .set_read_timeout(Some(remaining(deadline)?))
                .map_err(|e| io("local engine read timeout setup failed", e))?;
            let count = stream
                .read(&mut *buffer)
                .map_err(|e| io("local engine response read failed", e))?;
            if count == 0 {
                break;
            }
            if response.len() + count > MAX_RESPONSE + MAX_HEADERS {
                return Err(refuse("local engine response exceeds size bound"));
            }
            response.extend_from_slice(&buffer[..count]);
        }
        let mut headers = [httparse::EMPTY_HEADER; 32];
        let mut parsed = httparse::Response::new(&mut headers);
        let offset = match parsed
            .parse(&response)
            .map_err(|_| refuse("invalid local engine HTTP headers"))?
        {
            httparse::Status::Complete(offset) if offset <= MAX_HEADERS => offset,
            _ => return Err(refuse("incomplete or oversized local engine HTTP headers")),
        };
        let status = parsed
            .code
            .ok_or_else(|| refuse("missing local engine HTTP status"))?;
        if status != 200 {
            return Err(Error::HttpStatus(status));
        }
        let mut content_length = None;
        let mut content_type = false;
        for header in parsed.headers {
            if header.name.eq_ignore_ascii_case("transfer-encoding")
                || header.name.eq_ignore_ascii_case("content-encoding")
            {
                return Err(refuse("unsupported local engine HTTP transfer encoding"));
            }
            if header.name.eq_ignore_ascii_case("content-length") {
                if content_length.is_some() {
                    return Err(refuse("duplicate local engine content length"));
                }
                let text = std::str::from_utf8(header.value)
                    .map_err(|_| refuse("invalid local engine content length"))?;
                if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(refuse("invalid local engine content length"));
                }
                content_length = Some(
                    text.parse::<usize>()
                        .map_err(|_| refuse("invalid local engine content length"))?,
                );
            }
            if header.name.eq_ignore_ascii_case("content-type") {
                if content_type
                    || !header
                        .value
                        .split(|b| *b == b';')
                        .next()
                        .is_some_and(|t| t.eq_ignore_ascii_case(b"application/json"))
                {
                    return Err(refuse("invalid local engine content type"));
                }
                content_type = true;
            }
        }
        let body = &response[offset..];
        if !content_type
            || body.len() > MAX_RESPONSE
            || content_length.is_some_and(|n| n != body.len())
        {
            return Err(refuse(
                "missing or inconsistent local engine response framing",
            ));
        }
        Ok(Zeroizing::new(body.to_vec()))
    }
}
