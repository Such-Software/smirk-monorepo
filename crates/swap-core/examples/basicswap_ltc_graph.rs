//! Pipe-only public-data differential adapter. No network, signing, or wallet.
use bitcoin::{
    consensus::{deserialize, serialize},
    Transaction,
};
use serde::{Deserialize, Serialize};
use std::io::{self, Read};
use swap_core::basicswap::ltc_graph::{
    CsvDelay, Destination, FeeRate, Graph, SuppliedLockTransaction, Terms,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    lock: String,
    leader: String,
    follower: String,
    amount: u64,
    lock1: u32,
    lock2: u32,
    fee_rate: u64,
    leader_destination: String,
    follower_destination: String,
    templates: Option<[String; 4]>,
}
#[derive(Serialize)]
struct Response {
    lock_script: String,
    refund_script: String,
    templates: [String; 4],
    sighashes: [String; 4],
}
fn bytes<const N: usize>(value: &str) -> Result<[u8; N], &'static str> {
    let mut bytes = [0; N];
    hex::decode_to_slice(value, &mut bytes).map_err(|_| "invalid public hex field")?;
    Ok(bytes)
}
fn transaction(value: &str) -> Result<Transaction, &'static str> {
    if value.len() > 2000 {
        return Err("child exceeds size bound");
    }
    let bytes = hex::decode(value).map_err(|_| "invalid child hex")?;
    let tx = deserialize(&bytes).map_err(|_| "invalid child transaction")?;
    if serialize(&tx) != bytes {
        return Err("noncanonical child transaction");
    }
    Ok(tx)
}
fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = String::new();
    io::stdin()
        .take(256_001)
        .read_to_string(&mut input)
        .map_err(|_| "cannot read public fixture stdin")?;
    if input.len() > 256_000 {
        return Err("fixture input exceeds size bound".into());
    }
    let request: Request =
        serde_json::from_str(&input).map_err(|_| "invalid public fixture JSON schema")?;
    if request.lock.len() > 200_000 {
        return Err("lock exceeds size bound".into());
    }
    let lock = SuppliedLockTransaction::decode(
        &hex::decode(request.lock).map_err(|_| "invalid supplied lock hex")?,
    )?;
    let terms = Terms::new(
        bytes(&request.leader)?,
        bytes(&request.follower)?,
        request.amount,
        CsvDelay::from_sequence(request.lock1)?,
        CsvDelay::from_sequence(request.lock2)?,
        FeeRate::sat_per_kvb(request.fee_rate)?,
        Destination::p2wpkh(bytes(&request.leader_destination)?),
        Destination::p2wpkh(bytes(&request.follower_destination)?),
    )?;
    let graph = if let Some(values) = request.templates {
        Graph {
            asset: swap_core::basicswap::chain_pair::UtxoAsset::Litecoin,
            refund: transaction(&values[0])?,
            refund_spend: transaction(&values[1])?,
            swipe: transaction(&values[2])?,
            claim: transaction(&values[3])?,
        }
    } else {
        Graph::build(&lock, &terms)?
    };
    let sighashes = graph.sighashes(&lock, &terms)?.map(hex::encode);
    let response = Response {
        lock_script: hex::encode(terms.lock_script()),
        refund_script: hex::encode(terms.refund_script()),
        templates: [
            &graph.refund,
            &graph.refund_spend,
            &graph.swipe,
            &graph.claim,
        ]
        .map(|tx| hex::encode(serialize(tx))),
        sighashes,
    };
    println!(
        "{}",
        serde_json::to_string(&response).map_err(|_| "cannot encode public graph response")?
    );
    Ok(())
}
fn main() {
    if let Err(error) = run() {
        eprintln!("public graph fixture refused: {error}");
        std::process::exit(1);
    }
}
