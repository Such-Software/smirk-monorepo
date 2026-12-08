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
    /// RVW-18: the daemon did not answer when this run started, so the
    /// regtest guard could not check its network, and it is not used for
    /// the rest of the run.
    #[error("the Monero daemon was not reachable when this run started, so it is not used in this run; run the command again once it answers")]
    NotVerified,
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
    /// The global index of each output, for a mined transaction.
    pub output_indices: Vec<u64>,
}

/// One output as the daemon serves it for ring selection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DaemonOutput {
    /// The output's one-time key.
    pub key: [u8; 32],
    /// The output's amount commitment.
    pub mask: [u8; 32],
    /// Whether the daemon considers it spendable now.
    pub unlocked: bool,
}

/// The daemon's fee estimate.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FeeEstimate {
    /// Piconero per weight unit for priorities 1 to 4, when the daemon
    /// reports them; otherwise only the base rate.
    pub fees: Vec<u64>,
    /// The rounding mask.
    pub quantization_mask: u64,
}

/// A client for the daemon at a loopback address.
#[derive(Clone, Copy, Debug)]
pub struct Monerod {
    address: Loopback,
    /// Set only by the guard, once the daemon proved it is on a private
    /// test chain. An unverified client never sends a request.
    verified: bool,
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
        // RVW-12: a hostile chunk size must not overflow or panic.
        if size > MAX_RESPONSE || rest.len() < size.saturating_add(2) {
            return Err(malformed("truncated or oversized chunk"));
        }
        out.extend_from_slice(&rest[..size]);
        rest = &rest[size + 2..];
    }
}

/// Bounded transport for loopback-only Monero daemon and wallet test RPCs.
pub(crate) async fn post_loopback(
    address: Loopback,
    path: &'static str,
    body: &Value,
) -> Result<Value, MonerodError> {
    let exchange = async {
        let body = body.to_string();
        let mut stream = TcpStream::connect(address.address()).await?;
        let request = format!(
                "POST {path} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                address.address(),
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

impl Monerod {
    /// A client that has not been checked by the guard: it may ask for the
    /// network type and nothing else.
    pub(crate) const fn unverified(address: Loopback) -> Self {
        Self {
            address,
            verified: false,
        }
    }

    /// The guard's mark that the daemon is on a private test chain.
    pub(crate) const fn verified(self) -> Self {
        Self {
            verified: true,
            ..self
        }
    }

    async fn post(&self, path: &'static str, body: &Value) -> Result<Value, MonerodError> {
        if !self.verified {
            return Err(MonerodError::NotVerified);
        }
        self.post_unchecked(path, body).await
    }

    async fn post_unchecked(
        &self,
        path: &'static str,
        body: &Value,
    ) -> Result<Value, MonerodError> {
        post_loopback(self.address, path, body).await
    }

    async fn json_rpc(&self, method: &'static str, params: Value) -> Result<Value, MonerodError> {
        if !self.verified {
            return Err(MonerodError::NotVerified);
        }
        self.json_rpc_unchecked(method, params).await
    }

    async fn json_rpc_unchecked(
        &self,
        method: &'static str,
        params: Value,
    ) -> Result<Value, MonerodError> {
        let answer = self
            .post_unchecked(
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
        if !self.verified {
            return Err(MonerodError::NotVerified);
        }
        self.network_info().await
    }

    /// `get_info` for the guard, the one call an unverified client makes.
    pub(crate) async fn network_info(&self) -> Result<DaemonInfo, MonerodError> {
        let result = self.json_rpc_unchecked("get_info", json!({})).await?;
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
            output_indices: entry
                .get("output_indices")
                .and_then(Value::as_array)
                .map(|indices| indices.iter().filter_map(Value::as_u64).collect())
                .unwrap_or_default(),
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

    /// The cumulative number of RingCT outputs after each block from
    /// `from` to `to`, and the block the list starts at.
    pub async fn output_distribution(
        &self,
        from: u64,
        to: u64,
    ) -> Result<(u64, Vec<u64>), MonerodError> {
        let method = "get_output_distribution";
        let malformed = |reason: &str| MonerodError::Malformed {
            path: method,
            reason: reason.to_owned(),
        };
        let result = self
            .json_rpc(
                method,
                json!({"amounts": [0], "cumulative": true, "from_height": from, "to_height": to, "binary": false, "compress": false}),
            )
            .await?;
        let entry = result
            .get("distributions")
            .and_then(Value::as_array)
            .and_then(|list| list.first())
            .ok_or_else(|| malformed("no distribution"))?;
        let start = entry
            .get("start_height")
            .and_then(Value::as_u64)
            .ok_or_else(|| malformed("no start_height"))?;
        let distribution = entry
            .get("distribution")
            .and_then(Value::as_array)
            .ok_or_else(|| malformed("the distribution is not a list of numbers; the daemon may have ignored binary=false"))?
            .iter()
            .map(|value| value.as_u64().ok_or_else(|| malformed("a count is not a number")))
            .collect::<Result<Vec<u64>, _>>()?;
        Ok((start, distribution))
    }

    /// RingCT outputs by global index, in the order asked.
    pub async fn outputs(&self, indexes: &[u64]) -> Result<Vec<DaemonOutput>, MonerodError> {
        let path = "/get_outs";
        let malformed = |reason: &str| MonerodError::Malformed {
            path,
            reason: reason.to_owned(),
        };
        let answer = self
            .post(
                path,
                &json!({"outputs": indexes.iter().map(|index| json!({"amount": 0, "index": index})).collect::<Vec<_>>(), "get_txid": false}),
            )
            .await?;
        if answer.get("status").and_then(Value::as_str) != Some("OK")
            || answer.get("untrusted").and_then(Value::as_bool) == Some(true)
        {
            return Err(malformed("output response is unavailable or untrusted"));
        }
        let outs = answer
            .get("outs")
            .and_then(Value::as_array)
            .ok_or_else(|| malformed("no outs"))?;
        if outs.len() != indexes.len() {
            return Err(malformed(
                "the daemon returned another number of outputs than asked",
            ));
        }
        outs.iter()
            .map(|out| {
                let point = |name: &str| {
                    out.get(name)
                        .and_then(Value::as_str)
                        .and_then(hex::decode_array::<32>)
                };
                Ok(DaemonOutput {
                    key: point("key").ok_or_else(|| malformed("no key"))?,
                    mask: point("mask").ok_or_else(|| malformed("no mask"))?,
                    unlocked: out
                        .get("unlocked")
                        .and_then(Value::as_bool)
                        .ok_or_else(|| malformed("no unlocked flag"))?,
                })
            })
            .collect()
    }

    /// The daemon's fee estimate (XMR-85).
    pub async fn fee_estimate(&self) -> Result<FeeEstimate, MonerodError> {
        let method = "get_fee_estimate";
        let result = self.json_rpc(method, json!({"grace_blocks": 10})).await?;
        let base = result.get("fee").and_then(Value::as_u64);
        let fees: Vec<u64> = result
            .get("fees")
            .and_then(Value::as_array)
            .map(|fees| fees.iter().filter_map(Value::as_u64).collect())
            .filter(|fees: &Vec<u64>| !fees.is_empty())
            .or_else(|| base.map(|fee| vec![fee]))
            .ok_or(MonerodError::Malformed {
                path: method,
                reason: "no fee".into(),
            })?;
        Ok(FeeEstimate {
            fees,
            quantization_mask: result
                .get("quantization_mask")
                .and_then(Value::as_u64)
                .unwrap_or(1)
                .max(1),
        })
    }

    /// Submits a raw transaction. `Ok(None)` when the daemon took it,
    /// `Ok(Some(reason))` when it answered and refused.
    pub async fn submit(&self, raw: &[u8]) -> Result<Option<String>, MonerodError> {
        let answer = self
            .post(
                "/send_raw_transaction",
                &json!({"tx_as_hex": hex::encode(raw), "do_not_relay": false}),
            )
            .await?;
        if answer.get("status").and_then(Value::as_str) == Some("OK") {
            return Ok(None);
        }
        // The flags the daemon sets say why; pass them on as they are.
        let mut refused = answer;
        if let Some(object) = refused.as_object_mut() {
            object.retain(|_, value| {
                *value != Value::Bool(false) && *value != json!("") && *value != json!(0)
            });
        }
        Ok(Some(refused.to_string()))
    }

    /// Whether a key image is spent: 0 no, 1 in the chain, 2 in the pool.
    pub async fn key_image_status(&self, key_image: &[u8; 32]) -> Result<u64, MonerodError> {
        Ok(self
            .key_image_statuses(std::slice::from_ref(key_image))
            .await?[0])
    }

    /// Read a bounded batch in request order. Every status must be present.
    pub async fn key_image_statuses(&self, images: &[[u8; 32]]) -> Result<Vec<u64>, MonerodError> {
        let path = "/is_key_image_spent";
        if images.is_empty() || images.len() > 128 {
            return Err(MonerodError::Malformed {
                path,
                reason: "invalid key image count".into(),
            });
        }
        let encoded: Vec<_> = images.iter().map(|image| hex::encode(image)).collect();
        let answer = self.post(path, &json!({"key_images": encoded})).await?;
        // XMR-114: status OK, and nothing relayed from a bootstrap daemon.
        if answer.get("status").and_then(Value::as_str) != Some("OK")
            || answer.get("untrusted").and_then(Value::as_bool) == Some(true)
        {
            return Err(MonerodError::Malformed {
                path,
                reason: "status not OK, or the answer is flagged untrusted".into(),
            });
        }
        let states = answer
            .get("spent_status")
            .and_then(Value::as_array)
            .filter(|list| list.len() == images.len())
            .ok_or(MonerodError::Malformed {
                path,
                reason: "wrong spent status count".into(),
            })?;
        states
            .iter()
            .map(|value| {
                value
                    .as_u64()
                    .filter(|status| *status <= 2)
                    .ok_or(MonerodError::Malformed {
                        path,
                        reason: "invalid spent status".into(),
                    })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::parse_http;

    #[test]
    fn a_hostile_chunk_size_is_an_error_not_a_panic() {
        // RVW-12: a daemon cannot crash the taker with its framing.
        for size in ["ffffffffffffffff", "fffffffffffffffe", "1000001"] {
            let response = format!(
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{size}\r\nab\r\n0\r\n\r\n"
            );
            assert!(parse_http("/test", response.as_bytes()).is_err(), "{size}");
        }
        let fine = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nab\r\n0\r\n\r\n";
        assert_eq!(parse_http("/test", fine).expect("well formed"), b"ab");
    }
}
