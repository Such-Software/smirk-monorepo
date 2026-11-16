//! A minimal client for the Monero daemon's RPC over HTTP, for a daemon on
//! the loopback interface: network type and height, one transaction by
//! hash, and a block header's hard fork version.
//!
//! The HTTP exchange is written out by hand (one request per connection,
//! `Connection: close`), so the harness needs no HTTP library.

use std::time::Duration;

use serde_json::{json, Value};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

use crate::{guard::Loopback, hex};

const MAX_RESPONSE: usize = 16 * 1024 * 1024;
const CALL_TIMEOUT: Duration = Duration::from_secs(30);

/// A failure of a daemon call.
#[derive(Debug, thiserror::Error)]
pub enum MonerodError {
    /// The connection failed.
    #[error("Monero daemon connection failed: {0}")]
    Io(#[from] std::io::Error),
    /// The daemon did not answer in time.
    #[error("Monero daemon did not answer {0} within 30 s")]
    Timeout(&'static str),
    /// The answer is not usable.
    #[error("Monero daemon answer to {path} is unusable: {reason}")]
    Malformed {
        /// The path that was called.
        path: &'static str,
        /// What was wrong.
        reason: String,
    },
}

/// What `get_info` says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DaemonInfo {
    /// The number of blocks; the top block's index is one less.
    pub height: u64,
    /// The network type text, `fakechain` for a private test chain.
    pub nettype: String,
    /// Whether any of the mainnet, testnet or stagenet flags is set.
    pub public_network: bool,
    /// Whether the daemon flagged its answer as untrusted (XMR-114).
    pub untrusted: bool,
}

/// One transaction as the daemon serves it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DaemonTransaction {
    /// The full serialized transaction.
    pub raw: Vec<u8>,
    /// The index of the containing block, `None` while in the pool.
    pub block_height: Option<u64>,
    /// Whether the daemon flagged its answer as untrusted (XMR-114).
    pub untrusted: bool,
}

/// A client for the daemon at a loopback address.
#[derive(Clone, Copy, Debug)]
pub struct Monerod {
    address: Loopback,
}

/// Splits an HTTP/1.1 response into status and body, undoing chunked
/// transfer encoding when the daemon used it.
fn parse_http(path: &'static str, response: &[u8]) -> Result<Vec<u8>, MonerodError> {
    let malformed = |reason: &str| MonerodError::Malformed {
        path,
        reason: reason.to_owned(),
    };
    let split = response
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| malformed("no end of headers"))?;
    let head =
        std::str::from_utf8(&response[..split]).map_err(|_| malformed("headers are not text"))?;
    let body = &response[split + 4..];
    let status = head.lines().next().unwrap_or_default();
    if status.split_whitespace().nth(1) != Some("200") {
        return Err(MonerodError::Malformed {
            path,
            reason: format!("status line {status:?}"),
        });
    }
    let chunked = head.lines().any(|line| {
        let line = line.to_ascii_lowercase();
        line.starts_with("transfer-encoding:") && line.contains("chunked")
    });
    if !chunked {
        return Ok(body.to_vec());
    }
    let mut out = Vec::new();
    let mut rest = body;
    loop {
        let line_end = rest
            .windows(2)
            .position(|window| window == b"\r\n")
            .ok_or_else(|| malformed("truncated chunk header"))?;
        let size_text =
            std::str::from_utf8(&rest[..line_end]).map_err(|_| malformed("chunk size"))?;
        let size =
            usize::from_str_radix(size_text.split(';').next().unwrap_or_default().trim(), 16)
                .map_err(|_| malformed("chunk size"))?;
        rest = &rest[line_end + 2..];
        if size == 0 {
            return Ok(out);
        }
        if rest.len() < size + 2 {
            return Err(malformed("truncated chunk"));
        }
        out.extend_from_slice(&rest[..size]);
        rest = &rest[size + 2..];
    }
}

impl Monerod {
    pub(crate) const fn new(address: Loopback) -> Self {
        Self { address }
    }

    async fn post(&self, path: &'static str, body: &Value) -> Result<Value, MonerodError> {
        let exchange = async {
            let body = body.to_string();
            let mut stream = TcpStream::connect(self.address.address()).await?;
            let request = format!(
                "POST {path} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                self.address.address(),
                body.len()
            );
            stream.write_all(request.as_bytes()).await?;
            let mut response = Vec::new();
            stream
                .take(u64::try_from(MAX_RESPONSE).unwrap_or(u64::MAX))
                .read_to_end(&mut response)
                .await?;
            let body = parse_http(path, &response)?;
            serde_json::from_slice::<Value>(&body).map_err(|error| MonerodError::Malformed {
                path,
                reason: error.to_string(),
            })
        };
        tokio::time::timeout(CALL_TIMEOUT, exchange)
            .await
            .unwrap_or(Err(MonerodError::Timeout(path)))
    }

    async fn json_rpc(&self, method: &'static str, params: Value) -> Result<Value, MonerodError> {
        let answer = self
            .post(
                "/json_rpc",
                &json!({"jsonrpc": "2.0", "id": "0", "method": method, "params": params}),
            )
            .await?;
        if let Some(error) = answer.get("error").filter(|error| !error.is_null()) {
            return Err(MonerodError::Malformed {
                path: method,
                reason: error.to_string(),
            });
        }
        answer
            .get("result")
            .cloned()
            .ok_or(MonerodError::Malformed {
                path: method,
                reason: "no result".into(),
            })
    }

    /// Height and network type.
    pub async fn info(&self) -> Result<DaemonInfo, MonerodError> {
        let result = self.json_rpc("get_info", json!({})).await?;
        let flag = |name: &str| result.get(name).and_then(Value::as_bool).unwrap_or(false);
        Ok(DaemonInfo {
            height: result.get("height").and_then(Value::as_u64).ok_or(
                MonerodError::Malformed {
                    path: "get_info",
                    reason: "no height".into(),
                },
            )?,
            nettype: result
                .get("nettype")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_owned(),
            public_network: flag("mainnet") || flag("testnet") || flag("stagenet"),
            untrusted: flag("untrusted"),
        })
    }

    /// One transaction by hash; `None` when the daemon does not know it.
    pub async fn transaction(
        &self,
        hash: &[u8; 32],
    ) -> Result<Option<DaemonTransaction>, MonerodError> {
        let path = "/get_transactions";
        let malformed = |reason: &str| MonerodError::Malformed {
            path,
            reason: reason.to_owned(),
        };
        let answer = self
            .post(
                path,
                &json!({"txs_hashes": [hex::encode(hash)], "decode_as_json": false, "prune": false}),
            )
            .await?;
        if answer.get("status").and_then(Value::as_str) != Some("OK") {
            return Err(malformed("status is not OK"));
        }
        let Some(entry) = answer
            .get("txs")
            .and_then(Value::as_array)
            .and_then(|txs| txs.first())
        else {
            return Ok(None);
        };
        let raw = entry
            .get("as_hex")
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .and_then(hex::decode)
            .ok_or_else(|| malformed("no transaction hex"))?;
        let in_pool = entry
            .get("in_pool")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let block_height = if in_pool {
            None
        } else {
            // The daemon reports 2^64 - 1 for "not in a block".
            entry
                .get("block_height")
                .and_then(Value::as_u64)
                .filter(|height| *height < u64::MAX / 2)
        };
        Ok(Some(DaemonTransaction {
            raw,
            block_height,
            untrusted: answer
                .get("untrusted")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        }))
    }

    /// The hard fork version of the block at `height` (XMR-116).
    ///
    /// SPEC-GAP(XMR-116): taken from the block header's `major_version`,
    /// as reported by the same daemon. See QUESTIONS.md, round four, H6.
    pub async fn hardfork_version(&self, height: u64) -> Result<u8, MonerodError> {
        let method = "get_block_header_by_height";
        let result = self.json_rpc(method, json!({"height": height})).await?;
        result
            .get("block_header")
            .and_then(|header| header.get("major_version"))
            .and_then(Value::as_u64)
            .and_then(|version| u8::try_from(version).ok())
            .ok_or(MonerodError::Malformed {
                path: method,
                reason: "no major_version".into(),
            })
    }
}
