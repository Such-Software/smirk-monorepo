//! Recover the saved graph from the selected node and verify inclusion before using confirmations.
use super::{eigen_backend::WalletNodes, fail, Result};
use eigenswap_core::{
    bitcoin::{
        graph::TxKind,
        tx::{Transaction, Txid},
    },
    machine::{BitcoinView, SwapRecord, TxStatus},
};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;

#[derive(Deserialize)]
struct GraphHeights {
    height: u32,
    header: String,
    // An explicit null means Fulcrum has not seen this txid. Missing rows
    // must fail validation, even for transactions we expect to be absent.
    transactions: Vec<(String, Option<u32>)>,
}

impl GraphHeights {
    fn checked(self, ids: &[String]) -> Result<Vec<Option<u32>>> {
        if self.transactions.len() != ids.len()
            || self
                .transactions
                .iter()
                .zip(ids)
                .any(|((txid, _), id)| txid != id)
        {
            return Err(bad());
        }
        Ok(self
            .transactions
            .into_iter()
            .map(|(_, height)| height)
            .collect())
    }
}
#[derive(Deserialize)]
struct Header {
    height: u32,
    header: String,
}
#[derive(Deserialize)]
struct Inclusion {
    height: u32,
    header: String,
    position: u32,
    merkle: Vec<String>,
    raw: String,
}

fn bad() -> String {
    fail("eigen-bitcoin-inclusion-unverified")
}
fn check_proof(id: Txid, height: u32, active: &Header, p: Inclusion) -> Result<Transaction> {
    if active.height != height
        || p.height != height
        || p.header != active.header
        || p.header.len() != 160
        || p.raw.len() > 8_000_000
        || p.merkle.len() > 32
    {
        return Err(bad());
    }
    let header = hex::decode(p.header).map_err(|_| bad())?;
    let tx =
        Transaction::deserialize(&hex::decode(p.raw).map_err(|_| bad())?).map_err(|_| bad())?;
    if tx.txid() != id {
        return Err(bad());
    }
    let mut node = id.to_consensus_bytes();
    let mut index = p.position;
    for sibling in p.merkle {
        let mut other: [u8; 32] = hex::decode(sibling)
            .map_err(|_| bad())?
            .try_into()
            .map_err(|_| bad())?;
        other.reverse();
        let (left, right) = if index % 2 == 0 {
            (node, other)
        } else {
            (other, node)
        };
        node = Sha256::digest(
            Sha256::new()
                .chain_update(left)
                .chain_update(right)
                .finalize(),
        )
        .into();
        index /= 2;
    }
    if index != 0 || node.as_slice() != &header[36..68] {
        return Err(bad());
    }
    Ok(tx)
}
pub(super) struct GraphObservation {
    pub tip: u32,
    pub view: BitcoinView,
    pub redeem: Option<Transaction>,
}

impl WalletNodes<'_> {
    async fn active_header(&self, height: u32) -> Result<Header> {
        self.post("wallet/btc/header", &json!({"height":height}), 1024)
            .await
    }
    pub async fn bitcoin_graph(&self, record: &SwapRecord) -> Result<GraphObservation> {
        let graph = record.graph();
        let mut statuses = HashMap::new();
        let mut redeem = None;
        let lock = record.signed_lock().txid();
        let graph_ids: Vec<_> = std::iter::once(lock)
            .chain(graph.templates().iter().map(|t| t.txid()))
            .collect();
        let ids: Vec<_> = graph_ids.iter().map(ToString::to_string).collect();
        let heights: GraphHeights = self
            .post(
                "wallet/eigenswap/bitcoin_graph",
                &json!({"txids":ids}),
                2048,
            )
            .await?;
        let tip = heights.height;
        if tip == 0 || heights.header.len() != 160 {
            return Err(bad());
        }
        let anchor = heights.header.clone();
        for (id, height) in graph_ids.into_iter().zip(heights.checked(&ids)?) {
            let Some(height) = height else { continue };
            if height == 0 {
                statuses.insert(id, TxStatus::InMempool);
                continue;
            }
            if height > tip {
                return Err(bad());
            }
            let active = self.active_header(height).await?;
            let inclusion = self
                .post(
                    "wallet/btc/confirmed_transaction",
                    &json!({"txid":id.to_string(),"height":height}),
                    8_004_096,
                )
                .await?;
            let wire = check_proof(id, height, &active, inclusion)?;
            if graph.identify(&id) == Some(TxKind::Redeem) {
                redeem = Some(wire);
            }
            statuses.insert(id, TxStatus::Confirmed(tip - height + 1));
        }
        let active = self.active_header(tip).await?;
        if active.height != tip || active.header != anchor {
            return Err(bad());
        }
        let status = |kind| {
            graph
                .template(kind)
                .ok()
                .and_then(|t| statuses.get(&t.txid()).copied())
                .unwrap_or_default()
        };
        Ok(GraphObservation {
            tip,
            view: BitcoinView {
                lock: statuses.get(&lock).copied().unwrap_or_default(),
                redeem: status(TxKind::Redeem),
                cancel: status(TxKind::Cancel),
                early_refund: status(TxKind::EarlyRefund),
                punish: status(TxKind::Punish),
                full_refund: status(TxKind::FullRefund),
                partial_refund: status(TxKind::PartialRefund),
                reclaim: status(TxKind::Reclaim),
                withhold: status(TxKind::Withhold),
                mercy: status(TxKind::Mercy),
            },
            redeem,
        })
    }

    pub async fn relay_bitcoin(&self, tx: &Transaction) -> Result<()> {
        #[derive(Deserialize)]
        struct Reply {
            txid: String,
        }
        let reply: Reply = self
            .post(
                "wallet/utxo/broadcast",
                &json!({"asset":"btc","tx_hex":hex::encode(tx.serialize())}),
                1024,
            )
            .await?;
        if reply.txid != tx.txid().to_string() {
            return Err(fail("eigen-bitcoin-relay-unconfirmed"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use eigenswap_core::bitcoin::tx::{OutPoint, TxIn, TxOut};
    #[test]
    fn graph_requires_one_explicit_ordered_status_per_txid() {
        let ids = ["lock".into(), "cancel".into(), "refund".into()];
        let check = |rows| {
            serde_json::from_value::<GraphHeights>(
                json!({"height":99,"header":"00".repeat(80),"transactions":rows}),
            )
            .map_err(|_| bad())?
            .checked(&ids)
        };
        assert_eq!(
            check(json!([["lock", 99], ["cancel", 0], ["refund", null]])).unwrap(),
            vec![Some(99), Some(0), None]
        );
        assert!(check(json!([["lock", 99], ["cancel", 0]])).is_err());
        assert!(check(json!([["lock", 99], ["cancel", 0], ["cancel", null]])).is_err());
        assert!(check(json!([["lock", 99], ["cancel", -1], ["refund", null]])).is_err());
        assert!(check(json!([["lock", 99], ["cancel", 0], ["refund"]])).is_err());
    }

    #[test]
    fn rejects_changed_active_header_and_incorrect_merkle_position() {
        let wire = Transaction {
            version: 2,
            lock_time: 0,
            inputs: vec![TxIn {
                previous_output: OutPoint {
                    txid: Txid::from_consensus_bytes([1; 32]),
                    vout: 0,
                },
                script_sig: vec![],
                sequence: 0xfffffffe,
                witness: vec![],
            }],
            outputs: vec![TxOut {
                value: 99000,
                script_pubkey: vec![0x51],
            }],
        };
        let id = wire.txid();
        let mut h = [0u8; 80];
        h[36..68].copy_from_slice(&id.to_consensus_bytes());
        let head = Header {
            height: 24,
            header: hex::encode(h),
        };
        let proof = |pos| Inclusion {
            height: 24,
            header: head.header.clone(),
            position: pos,
            merkle: Vec::new(),
            raw: hex::encode(wire.serialize()),
        };
        assert_eq!(check_proof(id, 24, &head, proof(0)).unwrap(), wire);
        assert!(check_proof(id, 24, &head, proof(1)).is_err());
        let changed = Header {
            height: 24,
            header: hex::encode([7; 80]),
        };
        assert!(check_proof(id, 24, &changed, proof(0)).is_err());
    }
}
