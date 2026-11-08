//! Fundless differential test only. The view scalar is fixed at seven.
//! No real key, wallet, network or signing API is accepted.
use std::io::{self, Read};
use zeroize::Zeroizing;
use monero_wallet::{
    block::{Block, BlockHeader, WowneroBlock},
    ed25519::{CompressedPoint, Scalar},
    interface::ScannableBlock,
    primitives::keccak256,
    transaction::{Input, Pruned, Timelock, Transaction, TransactionPrefix},
    Scanner, ViewPair,
};
fn blocks(value: &serde_json::Value) -> Option<Vec<serde_json::Value>> {
    let values = value.as_array()?;
    if values.len() > 64 { return None; }
    values.iter().map(|value| {
        let bytes = hex::decode(value.as_str()?).ok()?;
        if bytes.len() > 1_000_000 { return None; }
        let mut cursor = bytes.as_slice();
        let block = WowneroBlock::read(&mut cursor).ok()?;
        if !cursor.is_empty() || !(18..=20).contains(&block.block.header.hardfork_version) || block.serialize().ok()? != bytes { return None; }
        Some(serde_json::json!({"height":block.block.number(),"hash":hex::encode(block.hash().ok()?),
            "transactions":block.block.transactions.iter().map(hex::encode).collect::<Vec<_>>()}))
    }).collect()
}
fn run() -> Option<serde_json::Value> {
    let mode = std::env::args().nth(1)?;
    if mode != "--fundless" && mode != "--public-blocks" { return None; }
    let mut raw = Vec::new();
    io::stdin().take(2_000_001).read_to_end(&mut raw).ok()?;
    if raw.len() > 2_000_000 { return None; }
    let v: serde_json::Value = serde_json::from_slice(&raw).ok()?;
    if mode == "--public-blocks" {
        if v.as_object()?.len() != 1 { return None; }
        return Some(serde_json::json!({"blocks":blocks(&v["blocks"])?,"financialAuthority":false}));
    }
    let parsed_blocks = blocks(&v["blocks"])?;
    let bytes = hex::decode(v["pruned"].as_str()?).ok()?;
    let mut cursor = bytes.as_slice();
    let tx = Transaction::<Pruned>::read(&mut cursor).ok()?;
    if !cursor.is_empty() { return None; }
    let prunable = hex::decode(v["prunable"].as_str()?).ok()?;
    let hash = tx.hash_with_prunable_hash(keccak256(&prunable))?;
    let fee = match &tx { Transaction::V2 { proofs: Some(p), .. } => p.base.fee, _ => return None };
    let spend: [u8;32] = hex::decode(v["publicSpendKey"].as_str()?).ok()?.try_into().ok()?;
    let spend = CompressedPoint::from(spend).decompress()?;
    let mut fixed = [0u8;32]; fixed[0] = 7;
    let view = Scalar::read(&mut fixed.as_slice()).ok()?;
    let pair = ViewPair::new(spend, Zeroizing::new(view)).ok()?;
    let miner = Transaction::V1 { prefix: TransactionPrefix { additional_timelock: Timelock::None, inputs: vec![Input::Gen(10)], outputs: vec![], extra: vec![] }, signatures: vec![] };
    let block = Block::new(BlockHeader { hardfork_version:16, hardfork_signal:16, timestamp:1, previous:[0u8;32], nonce:0 }, miner, vec![hash])?;
    let scanned = Scanner::new(pair).scan(ScannableBlock { block, transactions:vec![tx], output_index_for_first_ringct_output:Some(0) }).ok()?.not_additionally_locked();
    let outputs: Vec<_> = scanned.iter().map(|o|serde_json::json!({"index":o.index_in_transaction(),"amountAtoms":o.commitment().amount.to_string(),"publicKey32":hex::encode(o.key().compress().to_bytes())})).collect();
    Some(serde_json::json!({"transaction32":hex::encode(hash),"feeAtoms":fee.to_string(),"outputs":outputs,"blocks":parsed_blocks,"financialAuthority":false}))
}
fn main() { match run() { Some(v) => println!("{}",v), None => { println!("{{\"state\":\"refused\",\"cause\":\"fundless-credit-cross-check-input\"}}"); std::process::exit(1); } } }
