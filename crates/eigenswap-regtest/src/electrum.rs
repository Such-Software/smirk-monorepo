//! A small Electrum client, written from the public Electrum protocol
//! documentation (protocol 1.4): newline-delimited JSON-RPC 2.0 over TCP.
//!
//! Only what the harness needs: the genesis header for the guard, the tip,
//! history and unspent outputs of a script, raw transactions, broadcast and
//! the fee estimate. One request is in flight at a time; a failed
//! connection is reopened on the next call.

use std::time::Duration;

use eigenswap_core::bitcoin::tx::{OutPoint, Transaction, Txid};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
};

use crate::{guard::Loopback, hex};

/// Longest answer line accepted: a transaction with witnesses, in hex,
/// inside JSON.
const MAX_LINE: usize = 8 * 1024 * 1024;
const CALL_TIMEOUT: Duration = Duration::from_secs(30);

/// A failure of an Electrum call.
#[derive(Debug, thiserror::Error)]
pub enum ElectrumError {
    /// The connection failed.
    #[error("Electrum connection failed: {0}")]
    Io(#[from] std::io::Error),
    /// The server did not answer in time.
    #[error("Electrum server did not answer {0} within 30 s")]
    Timeout(&'static str),
    /// The server answered with a JSON-RPC error.
    #[error("Electrum server refused {method}: {message}")]
    Server {
        /// The method that was called.
        method: &'static str,
        /// The server's error, as text.
        message: String,
    },
    /// The answer is not what the protocol documents.
    #[error("Electrum answer to {method} is malformed: {reason}")]
    Malformed {
        /// The method that was called.
        method: &'static str,
        /// What was wrong.
        reason: String,
    },
}

/// One entry of a script's history.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HistoryEntry {
    /// The transaction.
    pub txid: Txid,
    /// The block height, or `None` while the transaction is unconfirmed.
    pub height: Option<u32>,
}

/// One unspent output of a script.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Unspent {
    /// The output.
    pub outpoint: OutPoint,
    /// Its value in satoshi.
    pub value: u64,
    /// The block height, or `None` while unconfirmed.
    pub height: Option<u32>,
}

/// The Electrum script hash: SHA-256 of the output script, byte-reversed, in hex.
#[must_use]
pub fn script_hash(script: &[u8]) -> String {
    let mut digest: [u8; 32] = Sha256::digest(script).into();
    digest.reverse();
    hex::encode(&digest)
}

/// Parses a transaction identifier as explorers print it.
pub fn parse_txid(text: &str) -> Option<Txid> {
    let mut bytes: [u8; 32] = hex::decode(text)?.try_into().ok()?;
    bytes.reverse();
    Some(Txid::from_consensus_bytes(bytes))
}

/// Converts an amount in BTC, as Electrum reports fee rates, to satoshi.
fn btc_to_sat(value: &Value) -> Option<u64> {
    let btc = value.as_f64()?;
    if !btc.is_finite() || !(0.0..=21_000_000.0).contains(&btc) {
        return None;
    }
    // Bounded above by 2.1e15, which a u64 and an f64 both hold exactly.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let sat = (btc * 100_000_000.0).round() as u64;
    Some(sat)
}

/// An Electrum connection to a loopback server.
pub struct Electrum {
    address: Loopback,
    stream: Option<BufReader<TcpStream>>,
    next_id: u64,
}

impl Electrum {
    /// A client for the server at `address`. Connects on first use.
    pub(crate) const fn connect(address: Loopback) -> Self {
        Self {
            address,
            stream: None,
            next_id: 0,
        }
    }

    async fn exchange(
        &mut self,
        method: &'static str,
        params: Value,
    ) -> Result<Value, ElectrumError> {
        if self.stream.is_none() {
            let stream = TcpStream::connect(self.address.address()).await?;
            stream.set_nodelay(true)?;
            let mut stream = BufReader::new(stream);
            // The protocol asks for `server.version` first on a connection.
            // Its answer is read and not relied on.
            stream
                .get_mut()
                .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"server.version\",\"params\":[\"eigenswap-regtest\",\"1.4\"]}\n")
                .await?;
            let mut hello = Vec::new();
            (&mut stream)
                .take(u64::try_from(MAX_LINE).unwrap_or(u64::MAX))
                .read_until(b'\n', &mut hello)
                .await?;
            self.stream = Some(stream);
        }
        self.next_id += 1;
        let id = self.next_id;
        let mut request = serde_json::to_vec(&json!({
            "jsonrpc": "2.0", "id": id, "method": method, "params": params,
        }))
        .map_err(|error| ElectrumError::Malformed {
            method,
            reason: error.to_string(),
        })?;
        request.push(b'\n');
        let Some(stream) = self.stream.as_mut() else {
            return Err(ElectrumError::Timeout(method));
        };
        stream.get_mut().write_all(&request).await?;
        loop {
            let mut line = Vec::new();
            let read = (&mut *stream)
                .take(u64::try_from(MAX_LINE).unwrap_or(u64::MAX))
                .read_until(b'\n', &mut line)
                .await?;
            if read == 0 || line.last() != Some(&b'\n') {
                return Err(ElectrumError::Io(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "the server closed the connection or sent an over-long line",
                )));
            }
            let answer: Value =
                serde_json::from_slice(&line).map_err(|error| ElectrumError::Malformed {
                    method,
                    reason: error.to_string(),
                })?;
            // Notifications of subscriptions carry no matching id; skip them.
            if answer.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if let Some(error) = answer.get("error").filter(|error| !error.is_null()) {
                return Err(ElectrumError::Server {
                    method,
                    message: error.to_string(),
                });
            }
            return Ok(answer.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    /// One call, with a deadline. Any failure drops the connection so the
    /// next call starts clean.
    async fn call(&mut self, method: &'static str, params: Value) -> Result<Value, ElectrumError> {
        let outcome = tokio::time::timeout(CALL_TIMEOUT, self.exchange(method, params))
            .await
            .unwrap_or(Err(ElectrumError::Timeout(method)));
        if matches!(
            outcome,
            Err(ElectrumError::Io(_) | ElectrumError::Timeout(_) | ElectrumError::Malformed { .. })
        ) {
            self.stream = None;
        }
        outcome
    }

    /// The hash of block 0, as explorers print it. The regtest guard.
    pub async fn genesis_hash(&mut self) -> Result<String, ElectrumError> {
        let method = "blockchain.block.header";
        let malformed = |reason: &str| ElectrumError::Malformed {
            method,
            reason: reason.to_owned(),
        };
        let answer = self.call(method, json!([0])).await?;
        // Protocol 1.4 answers with the header hex; some servers wrap it.
        let text = answer
            .as_str()
            .or_else(|| answer.get("header").and_then(Value::as_str))
            .ok_or_else(|| malformed("no header hex"))?;
        let header = hex::decode(text).ok_or_else(|| malformed("header is not hex"))?;
        if header.len() != 80 {
            return Err(malformed("a block header is 80 bytes"));
        }
        let mut hash: [u8; 32] = Sha256::digest(Sha256::digest(&header)).into();
        hash.reverse();
        Ok(hex::encode(&hash))
    }

    /// The server's software and protocol version.
    pub async fn server_version(&mut self) -> Result<String, ElectrumError> {
        let answer = self
            .call("server.version", json!(["eigenswap-regtest", "1.4"]))
            .await?;
        Ok(answer.to_string())
    }

    /// The height of the best block.
    pub async fn tip_height(&mut self) -> Result<u32, ElectrumError> {
        let method = "blockchain.headers.subscribe";
        let answer = self.call(method, json!([])).await?;
        answer
            .get("height")
            .and_then(Value::as_u64)
            .and_then(|height| u32::try_from(height).ok())
            .ok_or_else(|| ElectrumError::Malformed {
                method,
                reason: "no height".into(),
            })
    }

    /// Every transaction that pays to or spends from `script`, confirmed
    /// ones first.
    pub async fn history(&mut self, script: &[u8]) -> Result<Vec<HistoryEntry>, ElectrumError> {
        let method = "blockchain.scripthash.get_history";
        let malformed = |reason: &str| ElectrumError::Malformed {
            method,
            reason: reason.to_owned(),
        };
        let answer = self.call(method, json!([script_hash(script)])).await?;
        answer
            .as_array()
            .ok_or_else(|| malformed("not a list"))?
            .iter()
            .map(|entry| {
                let txid = entry
                    .get("tx_hash")
                    .and_then(Value::as_str)
                    .and_then(parse_txid)
                    .ok_or_else(|| malformed("no tx_hash"))?;
                // Zero and negative heights mean "in the mempool".
                let height = entry
                    .get("height")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| malformed("no height"))?;
                Ok(HistoryEntry {
                    txid,
                    height: u32::try_from(height).ok().filter(|height| *height > 0),
                })
            })
            .collect()
    }

    /// The unspent outputs of `script`.
    pub async fn unspent(&mut self, script: &[u8]) -> Result<Vec<Unspent>, ElectrumError> {
        let method = "blockchain.scripthash.listunspent";
        let malformed = |reason: &str| ElectrumError::Malformed {
            method,
            reason: reason.to_owned(),
        };
        let answer = self.call(method, json!([script_hash(script)])).await?;
        answer
            .as_array()
            .ok_or_else(|| malformed("not a list"))?
            .iter()
            .map(|entry| {
                let txid = entry
                    .get("tx_hash")
                    .and_then(Value::as_str)
                    .and_then(parse_txid)
                    .ok_or_else(|| malformed("no tx_hash"))?;
                let vout = entry
                    .get("tx_pos")
                    .and_then(Value::as_u64)
                    .and_then(|vout| u32::try_from(vout).ok())
                    .ok_or_else(|| malformed("no tx_pos"))?;
                let value = entry
                    .get("value")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| malformed("no value"))?;
                let height = entry.get("height").and_then(Value::as_i64).unwrap_or(0);
                Ok(Unspent {
                    outpoint: OutPoint { txid, vout },
                    value,
                    height: u32::try_from(height).ok().filter(|height| *height > 0),
                })
            })
            .collect()
    }

    /// A transaction with its witnesses, by identifier. The bytes are
    /// checked to hash to the identifier that was asked for.
    pub async fn transaction(&mut self, txid: &Txid) -> Result<Transaction, ElectrumError> {
        let method = "blockchain.transaction.get";
        let malformed = |reason: String| ElectrumError::Malformed { method, reason };
        let answer = self.call(method, json!([txid.to_string()])).await?;
        let raw = answer
            .as_str()
            .and_then(hex::decode)
            .ok_or_else(|| malformed("not transaction hex".into()))?;
        let transaction =
            Transaction::deserialize(&raw).map_err(|error| malformed(error.to_string()))?;
        if transaction.txid() != *txid {
            return Err(malformed(
                "the server answered with another transaction".into(),
            ));
        }
        Ok(transaction)
    }

    /// Hands a transaction to the network.
    pub async fn broadcast(&mut self, transaction: &Transaction) -> Result<(), ElectrumError> {
        let method = "blockchain.transaction.broadcast";
        let answer = self
            .call(method, json!([hex::encode(&transaction.serialize())]))
            .await?;
        if answer.as_str() != Some(transaction.txid().to_string().as_str()) {
            return Err(ElectrumError::Malformed {
                method,
                reason: "the server acknowledged a different transaction identifier".into(),
            });
        }
        Ok(())
    }

    /// The server's fee estimate for confirmation within `blocks`, in
    /// satoshi per 1000 virtual bytes; `None` when it has none.
    pub async fn estimate_fee_per_kvb(
        &mut self,
        blocks: u32,
    ) -> Result<Option<u64>, ElectrumError> {
        let answer = self.call("blockchain.estimatefee", json!([blocks])).await?;
        Ok(btc_to_sat(&answer).filter(|rate| *rate > 0))
    }

    /// An estimate from the depth of the mempool (section 07 item 3): the
    /// fee rate at which the transactions paying more fill one block of
    /// 1,000,000 virtual bytes, in satoshi per 1000 virtual bytes. `None`
    /// when the mempool is lighter than a block.
    pub async fn mempool_depth_fee_per_kvb(&mut self) -> Result<Option<u64>, ElectrumError> {
        let answer = self.call("mempool.get_fee_histogram", json!([])).await?;
        // Pairs of (sat/vB, vsize), highest rate first.
        let Some(pairs) = answer.as_array() else {
            return Ok(None);
        };
        let mut filled = 0u64;
        for pair in pairs {
            let (Some(rate), Some(size)) = (
                pair.get(0).and_then(Value::as_f64),
                pair.get(1).and_then(Value::as_u64),
            ) else {
                continue;
            };
            filled = filled.saturating_add(size);
            if filled >= 1_000_000 {
                // A rate from the server, bounded before conversion.
                if !(0.0..=1_000_000.0).contains(&rate) {
                    return Ok(None);
                }
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                return Ok(Some((rate * 1000.0).ceil() as u64));
            }
        }
        Ok(None)
    }

    /// The server's minimum relay fee in satoshi per 1000 virtual bytes.
    pub async fn relay_fee_per_kvb(&mut self) -> Result<Option<u64>, ElectrumError> {
        let answer = self.call("blockchain.relayfee", json!([])).await?;
        Ok(btc_to_sat(&answer).filter(|rate| *rate > 0))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::net::TcpListener;

    use super::*;
    use crate::guard::REGTEST_GENESIS_HASH;

    const REGTEST_GENESIS_HEADER: &str = "0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4adae5494dffff7f2002000000";

    /// A scripted loopback server: answers the n-th request line with the
    /// n-th scripted line (`ID` stands for the request's id) and records
    /// what it was asked. `CLOSE` drops the connection instead.
    async fn scripted(script: Vec<&'static str>) -> (Electrum, Arc<Mutex<Vec<Value>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("binds");
        let address = Loopback::parse(
            "Electrum",
            &listener.local_addr().expect("bound").to_string(),
        )
        .expect("loopback");
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&seen);
        tokio::spawn(async move {
            let mut script = script.into_iter();
            while let Ok((stream, _)) = listener.accept().await {
                let (read, mut write) = stream.into_split();
                let mut lines = BufReader::new(read).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let request: Value =
                        serde_json::from_str(&line).expect("the client sends JSON lines");
                    let id = request["id"].to_string();
                    if request["method"] == "server.version" {
                        // The hello of every new connection, outside the script.
                        let hello = format!("{{\"id\":{id},\"result\":[\"scripted\",\"1.4\"]}}\n");
                        if write.write_all(hello.as_bytes()).await.is_err() {
                            break;
                        }
                        continue;
                    }
                    log.lock().expect("not poisoned").push(request);
                    let Some(answer) = script.next() else {
                        return;
                    };
                    if answer == "CLOSE" {
                        break;
                    }
                    let line = format!("{}\n", answer.replace("ID", &id));
                    if write.write_all(line.as_bytes()).await.is_err() {
                        break;
                    }
                }
            }
        });
        (Electrum::connect(address), seen)
    }

    #[test]
    fn script_hash_and_txid_text() {
        // The example of the Electrum protocol documentation.
        let script =
            hex::decode("76a91462e907b15cbf27d5425399ebf6f0fb50ebb88f1888ac").expect("hex");
        assert_eq!(
            script_hash(&script),
            "8b01df4e368ea28f8dc0423bcf7a4923e3a12d307c875e47a0cfbf90b5c39161"
        );
        let text = "55bcbe4883946b9edba908c8c26bf39da12e4b865cb6f7f8632eadf2cb253c76";
        assert_eq!(parse_txid(text).expect("parses").to_string(), text);
        assert!(parse_txid("55bc").is_none() && parse_txid("zz").is_none());
    }

    #[tokio::test]
    async fn requests_are_json_rpc_lines_and_the_genesis_hash_is_computed_locally() {
        let header: &'static str = Box::leak(
            format!(r#"{{"jsonrpc":"2.0","id":ID,"result":"{REGTEST_GENESIS_HEADER}"}}"#)
                .into_boxed_str(),
        );
        let (mut client, seen) = scripted(vec![
            header,
            r#"{"jsonrpc":"2.0","id":ID,"result":{"height":191,"hex":"00"}}"#,
            // A notification before the answer is skipped.
            "{\"jsonrpc\":\"2.0\",\"method\":\"blockchain.headers.subscribe\",\"params\":[{\"height\":192}]}\n{\"jsonrpc\":\"2.0\",\"id\":ID,\"result\":{\"height\":192,\"hex\":\"00\"}}",
        ])
        .await;
        // The hash is derived from the header bytes, not taken from the server.
        assert_eq!(
            client.genesis_hash().await.expect("answers"),
            REGTEST_GENESIS_HASH
        );
        assert_eq!(client.tip_height().await.expect("answers"), 191);
        assert_eq!(client.tip_height().await.expect("answers"), 192);
        let seen = seen.lock().expect("not poisoned");
        assert_eq!(seen[0]["method"], "blockchain.block.header");
        assert_eq!(seen[0]["params"], json!([0]));
        assert_eq!(seen[0]["jsonrpc"], "2.0");
        assert_eq!(seen[1]["method"], "blockchain.headers.subscribe");
        assert!(seen[1]["id"].as_u64() > seen[0]["id"].as_u64());
    }

    #[tokio::test]
    async fn history_and_unspent_outputs_are_parsed() {
        let txid = "55bcbe4883946b9edba908c8c26bf39da12e4b865cb6f7f8632eadf2cb253c76";
        let history: &'static str = Box::leak(
            format!(r#"{{"id":ID,"result":[{{"height":120,"tx_hash":"{txid}"}},{{"height":0,"tx_hash":"{txid}","fee":200}},{{"height":-1,"tx_hash":"{txid}"}}]}}"#).into_boxed_str(),
        );
        let unspent: &'static str = Box::leak(
            format!(r#"{{"id":ID,"result":[{{"tx_pos":1,"value":5000,"tx_hash":"{txid}","height":120}},{{"tx_pos":0,"value":7,"tx_hash":"{txid}","height":0}}]}}"#).into_boxed_str(),
        );
        let (mut client, seen) = scripted(vec![
            history,
            unspent,
            r#"{"id":ID,"result":[{"height":1}]}"#,
            r#"{"id":ID,"result":{}}"#,
        ])
        .await;
        let script = [0x00, 0x14, 7, 7];
        let entries = client.history(&script).await.expect("answers");
        assert_eq!(
            entries.iter().map(|entry| entry.height).collect::<Vec<_>>(),
            [Some(120), None, None],
            "zero and negative heights are the mempool"
        );
        assert_eq!(entries[0].txid.to_string(), txid);
        let coins = client.unspent(&script).await.expect("answers");
        assert_eq!(
            (coins[0].outpoint.vout, coins[0].value, coins[0].height),
            (1, 5000, Some(120))
        );
        assert_eq!(coins[1].height, None);
        assert_eq!(
            seen.lock().expect("not poisoned")[0]["params"],
            json!([script_hash(&script)])
        );
        // Malformed answers are refused, not guessed at.
        assert!(matches!(
            client.history(&script).await,
            Err(ElectrumError::Malformed { .. })
        ));
        assert!(matches!(
            client.unspent(&script).await,
            Err(ElectrumError::Malformed { .. })
        ));
    }

    #[tokio::test]
    async fn transactions_fees_errors_and_reconnects() {
        // A real transaction: the lock of the captured happy path.
        let vectors = format!(
            "{}/../eigenswap-core/tests/vectors/happy_path/bitcoin/transactions.json",
            env!("CARGO_MANIFEST_DIR")
        );
        let captured: Value =
            serde_json::from_slice(&std::fs::read(vectors).expect("vectors")).expect("json");
        let raw = captured[0]["raw_hex"].as_str().expect("text");
        let txid = parse_txid(captured[0]["txid"].as_str().expect("text")).expect("a txid");
        let answer: &'static str =
            Box::leak(format!(r#"{{"id":ID,"result":"{raw}"}}"#).into_boxed_str());
        let (mut client, seen) = scripted(vec![
            answer,
            answer,
            r#"{"id":ID,"result":"zz"}"#,
            r#"{"id":ID,"error":{"code":1,"message":"bad-txns-inputs-missingorspent"}}"#,
            r#"{"id":ID,"result":"some-other-txid"}"#,
            r#"{"id":ID,"result":0.00001}"#,
            r#"{"id":ID,"result":-1}"#,
            r#"{"id":ID,"result":"soon"}"#,
            r#"{"id":ID,"result":0.00008}"#,
            "CLOSE",
            r#"{"id":ID,"result":{"height":7}}"#,
        ])
        .await;
        let transaction = client.transaction(&txid).await.expect("the captured lock");
        assert_eq!(transaction.txid(), txid);
        assert_eq!(hex::encode(&transaction.serialize()), raw);
        // The same bytes for another identifier are refused.
        let other = parse_txid(&"11".repeat(32)).expect("a txid");
        assert!(matches!(
            client.transaction(&other).await,
            Err(ElectrumError::Malformed { .. })
        ));
        assert!(matches!(
            client.transaction(&txid).await,
            Err(ElectrumError::Malformed { .. })
        ));
        // A refused broadcast carries the server's reason.
        match client.broadcast(&transaction).await {
            Err(ElectrumError::Server { message, .. }) => {
                assert!(message.contains("missingorspent"))
            }
            other => panic!("expected a server error, got {other:?}"),
        }
        assert_eq!(
            seen.lock().expect("not poisoned")[3]["params"],
            json!([raw])
        );
        assert!(matches!(
            client.broadcast(&transaction).await,
            Err(ElectrumError::Malformed { .. })
        ));
        // Fee rates: BTC per kvB to satoshi per kvB; "no estimate" is none.
        assert_eq!(
            client.estimate_fee_per_kvb(2).await.expect("answers"),
            Some(1_000)
        );
        assert_eq!(client.estimate_fee_per_kvb(2).await.expect("answers"), None);
        assert_eq!(client.estimate_fee_per_kvb(2).await.expect("answers"), None);
        assert_eq!(
            client.relay_fee_per_kvb().await.expect("answers"),
            Some(8_000)
        );
        // A dropped connection is an error for that call and reopened for the next.
        assert!(matches!(
            client.tip_height().await,
            Err(ElectrumError::Io(_))
        ));
        assert_eq!(client.tip_height().await.expect("reconnects"), 7);
    }
}
