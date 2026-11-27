//! Fake chain backends for the harness tests: an Electrum server and a
//! Monero daemon, each on a loopback port, each backed by a few lines of
//! in-memory state. They speak the same protocols as the real services, so
//! the harness's own clients are what the tests exercise.
//!
//! They are not Bitcoin and not Monero. The Electrum fake checks that
//! inputs exist, are unspent and satisfy their relative timelock, and
//! nothing else: no signatures, no fees, no standardness.
#![allow(dead_code, clippy::missing_panics_doc)]

use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
};

use eigenswap_core::bitcoin::tx::{OutPoint, Transaction, TxIn, TxOut, Txid};
use eigenswap_regtest::{
    electrum::{parse_txid, script_hash},
    hex,
};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

/// Block headers of the three public chains' genesis blocks and regtest's.
pub const REGTEST_GENESIS_HEADER: &str = "0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4adae5494dffff7f2002000000";
pub const MAINNET_GENESIS_HEADER: &str = "0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c";
pub const TESTNET_GENESIS_HEADER: &str = "0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4adae5494dffff001d1aa4ae18";

/// The in-memory chain behind the Electrum fake.
pub struct Chain {
    pub tip: u32,
    pub genesis_header: &'static str,
    pub fee_btc_per_kvb: f64,
    transactions: Vec<(Transaction, Option<u32>)>,
    funded: u32,
    pub broadcasts: Vec<Txid>,
    /// Every submission, accepted or not, repeats included.
    pub submissions: Vec<Txid>,
    /// For this many calls the server answers as if the newest block did
    /// not exist yet, the way a real server lags behind its node.
    pub stale_answers: u32,
    /// Every script hash whose history was asked for (RVW-19).
    pub history_requests: Vec<String>,
    /// Entries a lying server adds to every history: a transaction and the
    /// height it claims, which no block holds.
    pub lies: Vec<(Txid, u32)>,
}

impl Chain {
    fn find(&self, txid: &Txid) -> Option<&(Transaction, Option<u32>)> {
        self.transactions
            .iter()
            .find(|(transaction, _)| transaction.txid() == *txid)
    }

    fn output(&self, outpoint: &OutPoint) -> Option<(&TxOut, Option<u32>)> {
        let (transaction, height) = self.find(&outpoint.txid)?;
        let output = transaction
            .outputs
            .get(usize::try_from(outpoint.vout).ok()?)?;
        Some((output, *height))
    }

    fn spent(&self, outpoint: &OutPoint) -> bool {
        self.transactions.iter().any(|(transaction, _)| {
            transaction
                .inputs
                .iter()
                .any(|input| input.previous_output == *outpoint)
        })
    }

    /// Accepts a transaction into the mempool, or says why not.
    pub fn accept(&mut self, transaction: Transaction) -> Result<Txid, String> {
        let txid = transaction.txid();
        self.submissions.push(txid);
        match self.find(&txid) {
            // Like a real node: a transaction already in the mempool is
            // accepted again; one already in a block is refused.
            Some((_, None)) => return Ok(txid),
            Some((_, Some(_))) => return Err("Transaction already in block chain".into()),
            None => {}
        }
        for input in &transaction.inputs {
            let Some((_, height)) = self.output(&input.previous_output) else {
                return Err("bad-txns-inputs-missingorspent (missing)".into());
            };
            if self.spent(&input.previous_output) {
                return Err("bad-txns-inputs-missingorspent (spent)".into());
            }
            // BIP 68, block-based relative locks only.
            let enforced = transaction.version >= 2
                && input.sequence & (1 << 31) == 0
                && input.sequence & (1 << 22) == 0;
            if enforced {
                let required = input.sequence & 0xffff;
                let confirmations = height.map_or(0, |height| self.tip - height + 1);
                if confirmations < required {
                    return Err(format!(
                        "non-BIP68-final ({confirmations} of {required} confirmations)"
                    ));
                }
            }
        }
        self.transactions.push((transaction, None));
        self.broadcasts.push(txid);
        Ok(txid)
    }

    /// Pays `value` to `script` in a new block, like a faucet.
    pub fn fund(&mut self, script: &[u8], value: u64) -> OutPoint {
        self.funded += 1;
        let mut marker = [0u8; 32];
        marker[..4].copy_from_slice(&self.funded.to_le_bytes());
        let transaction = Transaction {
            version: 2,
            lock_time: 0,
            inputs: vec![TxIn {
                previous_output: OutPoint {
                    txid: Txid::from_consensus_bytes(marker),
                    vout: u32::MAX,
                },
                script_sig: vec![0x51],
                sequence: u32::MAX,
                witness: Vec::new(),
            }],
            outputs: vec![TxOut {
                value,
                script_pubkey: script.to_vec(),
            }],
        };
        let txid = transaction.txid();
        self.tip += 1;
        self.transactions.push((transaction, Some(self.tip)));
        OutPoint { txid, vout: 0 }
    }

    /// Mines `blocks` blocks; the first one takes the whole mempool.
    pub fn mine(&mut self, blocks: u32) {
        if blocks == 0 {
            return;
        }
        let height = self.tip + 1;
        for (_, confirmed) in &mut self.transactions {
            confirmed.get_or_insert(height);
        }
        self.tip += blocks;
    }

    pub fn confirmations(&self, txid: &Txid) -> Option<u32> {
        self.find(txid)
            .map(|(_, height)| height.map_or(0, |height| self.tip - height + 1))
    }

    fn touching(&self, wanted: &str) -> Vec<&(Transaction, Option<u32>)> {
        self.transactions
            .iter()
            .filter(|(transaction, _)| {
                transaction
                    .outputs
                    .iter()
                    .any(|output| script_hash(&output.script_pubkey) == wanted)
                    || transaction.inputs.iter().any(|input| {
                        self.output(&input.previous_output)
                            .is_some_and(|(output, _)| script_hash(&output.script_pubkey) == wanted)
                    })
            })
            .collect()
    }

    fn answer(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        // A lagging index: the newest block and everything in it is unseen.
        if self.stale_answers > 0
            && method != "server.version"
            && method != "blockchain.block.header"
        {
            self.stale_answers -= 1;
            let newest = self.tip;
            let hidden: Vec<(Transaction, Option<u32>)> = self
                .transactions
                .iter()
                .filter(|(_, height)| *height == Some(newest))
                .cloned()
                .collect();
            self.transactions
                .retain(|(_, height)| *height != Some(newest));
            self.tip -= 1;
            let answer = self.answer_now(method, params);
            self.tip += 1;
            self.transactions.extend(hidden);
            return answer;
        }
        self.answer_now(method, params)
    }

    fn answer_now(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        let text = |index: usize| {
            params
                .get(index)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        match method {
            "server.version" => Ok(json!(["fake-electrum 0", "1.4"])),
            "blockchain.block.header" => Ok(json!(self.genesis_header)),
            "blockchain.headers.subscribe" => {
                Ok(json!({"height": self.tip, "hex": "00".repeat(80)}))
            }
            "blockchain.estimatefee" => Ok(json!(self.fee_btc_per_kvb)),
            "blockchain.relayfee" => Ok(json!(0.00001)),
            "blockchain.scripthash.get_history" => {
                self.history_requests.push(text(0));
                let mut entries = self.touching(&text(0));
                entries.sort_by_key(|(_, height)| height.unwrap_or(u32::MAX));
                let mut history: Vec<Value> = entries
                    .iter()
                    .map(|(transaction, height)| json!({"tx_hash": transaction.txid().to_string(), "height": height.unwrap_or(0)}))
                    .collect();
                history.extend(
                    self.lies.iter().map(
                        |(txid, height)| json!({"tx_hash": txid.to_string(), "height": height}),
                    ),
                );
                Ok(Value::Array(history))
            }
            "blockchain.scripthash.listunspent" => {
                let wanted = text(0);
                let mut unspent = Vec::new();
                for (transaction, height) in &self.transactions {
                    for (index, output) in transaction.outputs.iter().enumerate() {
                        let outpoint = OutPoint {
                            txid: transaction.txid(),
                            vout: u32::try_from(index).expect("small"),
                        };
                        if script_hash(&output.script_pubkey) == wanted && !self.spent(&outpoint) {
                            unspent.push(json!({
                                "tx_hash": outpoint.txid.to_string(), "tx_pos": index,
                                "value": output.value, "height": height.unwrap_or(0),
                            }));
                        }
                    }
                }
                Ok(Value::Array(unspent))
            }
            "blockchain.transaction.get" => parse_txid(&text(0))
                .and_then(|txid| self.find(&txid))
                .map(|(transaction, _)| json!(hex::encode(&transaction.serialize())))
                .ok_or_else(|| "No such mempool or blockchain transaction".to_owned()),
            "blockchain.transaction.broadcast" => {
                let transaction = hex::decode(&text(0))
                    .and_then(|raw| Transaction::deserialize(&raw).ok())
                    .ok_or_else(|| "TX decode failed".to_owned())?;
                self.accept(transaction).map(|txid| json!(txid.to_string()))
            }
            other => Err(format!("unknown method {other}")),
        }
    }
}

/// A fake Electrum server on a loopback port.
pub async fn electrum(genesis_header: &'static str) -> (SocketAddr, Arc<Mutex<Chain>>) {
    let chain = Arc::new(Mutex::new(Chain {
        tip: 110,
        genesis_header,
        fee_btc_per_kvb: 0.00008,
        transactions: Vec::new(),
        funded: 0,
        broadcasts: Vec::new(),
        submissions: Vec::new(),
        stale_answers: 0,
        history_requests: Vec::new(),
        lies: Vec::new(),
    }));
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("binds");
    let address = listener.local_addr().expect("bound");
    let shared = Arc::clone(&chain);
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let chain = Arc::clone(&shared);
            tokio::spawn(async move {
                let (read, mut write) = stream.into_split();
                let mut lines = BufReader::new(read).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let Ok(request) = serde_json::from_str::<Value>(&line) else {
                        break;
                    };
                    let method = request["method"].as_str().unwrap_or_default().to_owned();
                    let outcome = chain
                        .lock()
                        .expect("not poisoned")
                        .answer(&method, &request["params"]);
                    let answer = match outcome {
                        Ok(result) => {
                            json!({"jsonrpc": "2.0", "id": request["id"], "result": result})
                        }
                        Err(message) => {
                            json!({"jsonrpc": "2.0", "id": request["id"], "error": {"code": 1, "message": message}})
                        }
                    };
                    // A subscription notification first, to show the client skips it.
                    let noise = json!({"jsonrpc": "2.0", "method": "blockchain.headers.subscribe", "params": [{"height": 0, "hex": ""}]});
                    let reply = format!("{noise}\n{answer}\n");
                    if write.write_all(reply.as_bytes()).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    (address, chain)
}

/// The state behind the Monero daemon fake.
pub struct Monero {
    pub height: u64,
    pub nettype: &'static str,
    pub mainnet: bool,
    /// Transactions by hash hex: serialized hex and containing block.
    pub transactions: HashMap<String, (String, u64)>,
    /// Global output indices of a transaction, by hash hex.
    pub output_indices: HashMap<String, Vec<u64>>,
    /// Real outputs by global index: key and commitment, hex. Every other
    /// index is answered with a made-up, valid output.
    pub outs: HashMap<u64, (String, String)>,
    /// The block whose three extra outputs are the lock transaction's.
    pub lock_block: u64,
    /// Fee estimate: per-weight rates for priorities 1 to 4, and the mask.
    pub fees: Vec<u64>,
    pub quantization_mask: u64,
    /// How many submissions to refuse before accepting.
    pub refuse_submissions: u32,
    /// Every raw transaction that was submitted, in order, hex.
    pub submissions: Vec<String>,
    /// Every set of output indices that was asked for.
    pub requested_outs: Vec<Vec<u64>>,
    /// What `is_key_image_spent` answers.
    pub key_image_status: u64,
    /// The major version of every block header.
    pub hardfork_version: u8,
    /// Whether `get_info` flags its answer as untrusted.
    pub untrusted: bool,
    /// The daemon is gone: every request is dropped unanswered.
    pub down: bool,
    /// A hostile distribution in place of the real one (RVW-12).
    pub distribution_override: Option<Vec<u64>>,
    /// Answers this many `/get_outs` requests, after recording them, with a
    /// non-OK status (RVW-11).
    pub fail_outs: u32,
}

impl Monero {
    /// RingCT outputs up to and including `block`: one per block plus 20
    /// at the start, and three more from the lock transaction's block on.
    fn cumulative(&self, block: u64) -> u64 {
        block + 21 + if block >= self.lock_block { 3 } else { 0 }
    }
}

fn made_up_point(label: &str, index: u64) -> String {
    use sha2::{Digest, Sha256};
    let seed: [u8; 32] = Sha256::digest(format!("{label}{index}").as_bytes()).into();
    hex::encode(
        &monero_wallet::ed25519::Point::biased_hash(seed)
            .compress()
            .to_bytes(),
    )
}

/// A fake Monero daemon RPC on a loopback port.
pub async fn monerod() -> (SocketAddr, Arc<Mutex<Monero>>) {
    let state = Arc::new(Mutex::new(Monero {
        height: 130,
        nettype: "fakechain",
        mainnet: false,
        transactions: HashMap::new(),
        output_indices: HashMap::new(),
        outs: HashMap::new(),
        lock_block: 137,
        fees: vec![1_200_000, 4_700_000, 19_000_000, 240_000_000],
        quantization_mask: 10_000,
        refuse_submissions: 0,
        submissions: Vec::new(),
        requested_outs: Vec::new(),
        key_image_status: 0,
        hardfork_version: 16,
        untrusted: false,
        down: false,
        distribution_override: None,
        fail_outs: 0,
    }));
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("binds");
    let address = listener.local_addr().expect("bound");
    let shared = Arc::clone(&state);
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let state = Arc::clone(&shared);
            tokio::spawn(async move {
                let mut request = Vec::new();
                let mut chunk = [0u8; 4096];
                let (head_end, length) = loop {
                    let read = stream.read(&mut chunk).await.ok()?;
                    if read == 0 {
                        return None;
                    }
                    request.extend_from_slice(&chunk[..read]);
                    if let Some(end) = request.windows(4).position(|window| window == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&request[..end]).to_ascii_lowercase();
                        let length: usize = head
                            .lines()
                            .find_map(|line| line.strip_prefix("content-length:"))
                            .and_then(|value| value.trim().parse().ok())?;
                        break (end + 4, length);
                    }
                };
                while request.len() < head_end + length {
                    let read = stream.read(&mut chunk).await.ok()?;
                    if read == 0 {
                        return None;
                    }
                    request.extend_from_slice(&chunk[..read]);
                }
                let path = String::from_utf8_lossy(&request)
                    .split_whitespace()
                    .nth(1)?
                    .to_owned();
                let body: Value =
                    serde_json::from_slice(&request[head_end..head_end + length]).ok()?;
                let answer = {
                    let mut state = state.lock().expect("not poisoned");
                    if state.down {
                        return None;
                    }
                    match (path.as_str(), body["method"].as_str()) {
                        ("/json_rpc", Some("get_info")) => {
                            json!({"jsonrpc": "2.0", "id": "0", "result": {
                                "height": state.height, "nettype": state.nettype, "mainnet": state.mainnet,
                                "testnet": false, "stagenet": false, "status": "OK", "untrusted": state.untrusted,
                            }})
                        }
                        ("/json_rpc", Some("get_block_header_by_height")) => {
                            json!({"jsonrpc": "2.0", "id": "0", "result": {
                                "block_header": {"major_version": state.hardfork_version, "height": body["params"]["height"]}, "status": "OK",
                            }})
                        }
                        ("/json_rpc", Some("get_output_distribution")) => {
                            let from = body["params"]["from_height"].as_u64().unwrap_or(0);
                            let to = match body["params"]["to_height"].as_u64().unwrap_or(0) {
                                0 => state.height - 1,
                                to => to.min(state.height - 1),
                            };
                            let distribution: Vec<u64> = match &state.distribution_override {
                                Some(hostile) => hostile.clone(),
                                None => (from..=to).map(|block| state.cumulative(block)).collect(),
                            };
                            json!({"jsonrpc": "2.0", "id": "0", "result": {"status": "OK", "distributions": [{
                                "amount": 0, "base": 0, "start_height": from, "distribution": distribution,
                            }]}})
                        }
                        ("/json_rpc", Some("get_fee_estimate")) => {
                            json!({"jsonrpc": "2.0", "id": "0", "result": {
                                "status": "OK", "fee": state.fees[0], "fees": state.fees,
                                "quantization_mask": state.quantization_mask,
                            }})
                        }
                        ("/get_outs", _) => {
                            let indexes: Vec<u64> = body["outputs"]
                                .as_array()
                                .map(|outputs| {
                                    outputs
                                        .iter()
                                        .filter_map(|output| output["index"].as_u64())
                                        .collect()
                                })
                                .unwrap_or_default();
                            let outs: Vec<Value> = indexes
                                .iter()
                                .map(|index| {
                                    let (key, mask) = state.outs.get(index).cloned().unwrap_or_else(|| {
                                        (made_up_point("key", *index), made_up_point("mask", *index))
                                    });
                                    json!({"height": 1, "key": key, "mask": mask, "txid": "", "unlocked": true})
                                })
                                .collect();
                            state.requested_outs.push(indexes);
                            if state.fail_outs > 0 {
                                state.fail_outs -= 1;
                                json!({"status": "BUSY", "untrusted": false, "outs": []})
                            } else {
                                json!({"status": "OK", "untrusted": false, "outs": outs})
                            }
                        }
                        ("/send_raw_transaction", _) => {
                            let raw = body["tx_as_hex"].as_str().unwrap_or_default().to_owned();
                            state.submissions.push(raw.clone());
                            let hash = hex::decode(&raw).and_then(|bytes| {
                                eigenswap_regtest::sweep::transaction_hash(&bytes)
                            });
                            match hash {
                                Some(_) if state.refuse_submissions > 0 => {
                                    state.refuse_submissions -= 1;
                                    json!({"status": "Failed", "reason": "fee too low", "fee_too_low": true, "double_spend": false})
                                }
                                Some(hash) => {
                                    // In the pool until the next block: it is mined when the height moves.
                                    let block = state.height;
                                    state.transactions.insert(hex::encode(&hash), (raw, block));
                                    json!({"status": "OK", "not_relayed": false})
                                }
                                None => {
                                    json!({"status": "Failed", "reason": "invalid transaction"})
                                }
                            }
                        }
                        ("/is_key_image_spent", _) => {
                            json!({"status": "OK", "spent_status": [state.key_image_status]})
                        }
                        ("/get_transactions", _) => {
                            let hash = body["txs_hashes"][0].as_str().unwrap_or_default();
                            match state.transactions.get(hash) {
                                Some((raw, block)) => json!({
                                    "status": "OK", "untrusted": false,
                                    "txs": [{
                                        "tx_hash": hash, "as_hex": raw,
                                        "in_pool": *block >= state.height,
                                        "block_height": if *block >= state.height { u64::MAX } else { *block },
                                        "output_indices": state.output_indices.get(hash).cloned().unwrap_or_default(),
                                    }],
                                }),
                                None => {
                                    json!({"status": "OK", "untrusted": false, "missed_tx": [hash]})
                                }
                            }
                        }
                        _ => json!({"error": {"code": -32601, "message": "Method not found"}}),
                    }
                };
                let body = answer.to_string();
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).await.ok()?;
                stream.shutdown().await.ok()
            });
        }
    });
    (address, state)
}
