//! Monero lock verification and payout through bounded methods on the selected wallet backend.
use super::{eigen_backend::WalletNodes, fail, Result};
use crate::wallet_store::eigen_execution::Execution;
use eigenswap_core::{
    keys::MakerSpendShare,
    machine::SwapRecord,
    monero::{LockEvidence, LockTransactionBytes, VerifiedLock},
    sweep,
};
use monero_wallet::{
    ed25519::{CompressedPoint, Point},
    interface::{
        EvaluateUnlocked, InterfaceError, ProvidesBlockchainMeta, ProvidesUnvalidatedDecoys,
        TransactionsError,
    },
    DecoyParameters, OutputWithDecoys,
};
use rand_core::SeedableRng;
use serde_json::{json, Value};
use std::ops::{Bound, RangeBounds};

fn bad() -> String {
    fail("eigen-monero-source-unverified")
}
fn interface(message: impl ToString) -> InterfaceError {
    InterfaceError::InvalidInterface(message.to_string())
}
pub struct Mined {
    pub raw: Vec<u8>,
    pub height: u64,
    pub hardfork: u8,
    pub indices: Vec<u64>,
}
impl WalletNodes<'_> {
    async fn monero(&self, request: Value, limit: usize) -> Result<Value> {
        let response: Value = self
            .post("wallet/eigenswap/monero_read", &request, limit)
            .await?;
        if response.get("error").is_some_and(|e| !e.is_null()) {
            return Err(bad());
        }
        let result = response.get("result").unwrap_or(&response);
        if result["status"] != "OK" || result["untrusted"] != false {
            return Err(bad());
        }
        Ok(result.clone())
    }
    pub async fn monero_top(&self) -> Result<u64> {
        self.monero(json!({"operation":"info"}), 16384).await?["height"]
            .as_u64()
            .and_then(|h| h.checked_sub(1))
            .ok_or_else(bad)
    }
    pub async fn mined(&self, hash: &[u8; 32]) -> Result<Option<Mined>> {
        let id = hex::encode(hash);
        let r = self
            .monero(json!({"operation":"transaction","txid":id}), 2_100_000)
            .await?;
        let Some(entry) = r["txs"].as_array().and_then(|rows| rows.first()) else {
            return Ok(None);
        };
        if entry["in_pool"] == true {
            return Ok(None);
        }
        if entry["tx_hash"] != id || entry["in_pool"] != false {
            return Err(bad());
        }
        let raw = hex::decode(entry["as_hex"].as_str().ok_or_else(bad)?).map_err(|_| bad())?;
        if sweep::transaction_hash(&raw).as_ref() != Some(hash) {
            return Err(bad());
        }
        let height = entry["block_height"]
            .as_u64()
            .filter(|h| *h <= u64::from(u32::MAX))
            .ok_or_else(bad)?;
        let header = self
            .monero(json!({"operation":"header","height":height}), 16384)
            .await?;
        let h = &header["block_header"];
        if h["height"] != height || h["orphan_status"] != false {
            return Err(bad());
        }
        let hardfork = h["major_version"]
            .as_u64()
            .and_then(|v| u8::try_from(v).ok())
            .ok_or_else(bad)?;
        let indices = serde_json::from_value(entry["output_indices"].clone()).map_err(|_| bad())?;
        Ok(Some(Mined {
            raw,
            height,
            hardfork,
            indices,
        }))
    }
    pub async fn confirmations(&self, hash: &[u8; 32]) -> Result<u64> {
        let Some(tx) = self.mined(hash).await? else {
            return Ok(0);
        };
        let top = self.monero_top().await?;
        if top < tx.height {
            return Err(bad());
        }
        Ok(top - tx.height + 1)
    }
    pub async fn publish_sweep(&self, bytes: &[u8]) -> Result<()> {
        let hash = sweep::transaction_hash(bytes).ok_or_else(bad)?;
        if self.sweep_observed(hash, bytes).await? {
            return Ok(());
        }
        let relay: Result<Value> = self
            .post(
                "wallet/eigenswap/monero_sweep",
                &json!({"tx_hex":hex::encode(bytes)}),
                4096,
            )
            .await;
        if self.sweep_observed(hash, bytes).await? {
            return Ok(());
        }
        relay?;
        Err(fail("eigen-monero-relay-unconfirmed"))
    }
    async fn sweep_observed(&self, hash: [u8; 32], bytes: &[u8]) -> Result<bool> {
        let reply = self
            .monero(
                json!({"operation":"transaction","txid":hex::encode(hash)}),
                2_100_000,
            )
            .await?;
        let entries = reply["txs"].as_array();
        let Some(entry) = entries.and_then(|items| items.first()) else {
            let missed = reply["missed_tx"].as_array().is_some_and(|items| {
                items
                    .iter()
                    .any(|item| item.as_str() == Some(hex::encode(hash).as_str()))
            });
            return if missed { Ok(false) } else { Err(bad()) };
        };
        let observed = entry["as_hex"].as_str().ok_or_else(bad)?;
        if hex::decode(observed).map_err(|_| bad())? != bytes {
            return Err(bad());
        }
        Ok(true)
    }
    pub async fn build_sweep(
        &self,
        journal: &Execution,
        record: &SwapRecord,
        share: &MakerSpendShare,
        verified: &VerifiedLock,
    ) -> Result<Vec<u8>> {
        let tx = self.mined(&verified.txid).await?.ok_or_else(bad)?;
        let top = self.monero_top().await?;
        if top < tx.height
            || top - tx.height + 1 < eigenswap_core::params::MONERO_SPENDABLE_CONFIRMATIONS
        {
            return Err(bad());
        }
        let key = record.spend_key(share).map_err(|_| bad())?;
        let evidence = LockEvidence {
            candidate_txid: verified.txid,
            transaction: LockTransactionBytes::Full(&tx.raw),
            source_flagged_untrusted: false,
            block_hardfork_version: Some(tx.hardfork),
            earlier_output_keys: &[],
        };
        eigenswap_core::monero::check_output_control(
            record.joint_keys(),
            &key,
            verified,
            &evidence,
        )
        .map_err(|_| bad())?;
        let outputs = sweep::scan_transaction(
            record.joint_keys().spend_public(),
            &record.joint_keys().view_private().to_bytes(),
            &tx.raw,
            *tx.indices.first().ok_or_else(bad)?,
            tx.hardfork,
        )
        .map_err(|_| bad())?;
        let output = outputs
            .into_iter()
            .find(|o| {
                o.index_in_transaction() == verified.output_index
                    && o.key().compress().to_bytes() == verified.output_key
                    && o.commitment().amount == verified.amount
            })
            .ok_or_else(bad)?;
        if tx
            .indices
            .get(usize::try_from(verified.output_index).map_err(|_| bad())?)
            != Some(&output.index_on_blockchain())
        {
            return Err(bad());
        }
        let fees = self.monero(json!({"operation":"fee"}), 8192).await?;
        let levels: Vec<u64> = serde_json::from_value(fees["fees"].clone()).map_err(|_| bad())?;
        let fee_rate =
            sweep::fee_rate(&levels, fees["quantization_mask"].as_u64().ok_or_else(bad)?)
                .map_err(|_| bad())?;
        let scope = &verified.output_key;
        let bytes = match journal.sweep_ring(scope, None).map_err(|_| bad())? {
            Some(saved) => saved,
            None => {
                let seed = journal.selection_seed(scope);
                let mut rng = rand_chacha::ChaCha20Rng::from_seed(*seed);
                // Freeze the decoy snapshot at the first spendable block, including across crashes.
                let block = usize::try_from(
                    tx.height + eigenswap_core::params::MONERO_SPENDABLE_CONFIRMATIONS - 1,
                )
                .map_err(|_| bad())?;
                let ring = OutputWithDecoys::new_for_chain(
                    &mut rng,
                    self,
                    DecoyParameters::MONERO,
                    sweep::RING_SIZE,
                    block,
                    output.clone(),
                )
                .await
                .map_err(|_| bad())?;
                journal
                    .sweep_ring(scope, Some(&ring.serialize()))
                    .map_err(|_| bad())?
                    .ok_or_else(bad)?
            }
        };
        let mut reader = bytes.as_slice();
        let input = OutputWithDecoys::read(&mut reader).map_err(|_| bad())?;
        let decoys = input.decoys();
        if !reader.is_empty()
            || input.key() != output.key()
            || input.commitment().commit() != output.commitment().commit()
            || decoys.len() != usize::from(sweep::RING_SIZE)
            || decoys.positions().get(usize::from(decoys.signer_index()))
                != Some(&output.index_on_blockchain())
        {
            return Err(bad());
        }
        let destination =
            sweep::parse_destination(&journal.runtime_context().payout).map_err(|_| bad())?;
        let plan = sweep::SweepPlan {
            input,
            input_amount: verified.amount,
            fee_rate,
            destination,
        };
        let signed =
            sweep::sign(&plan, &key.to_le_bytes(), &mut rand_core::OsRng).map_err(|_| bad())?;
        Ok(signed.bytes)
    }
}
impl ProvidesBlockchainMeta for WalletNodes<'_> {
    async fn latest_block_number(&self) -> std::result::Result<usize, InterfaceError> {
        usize::try_from(self.monero_top().await.map_err(interface)?).map_err(interface)
    }
}
impl ProvidesUnvalidatedDecoys for WalletNodes<'_> {
    async fn ringct_output_distribution(
        &self,
        range: impl Send + RangeBounds<usize>,
    ) -> std::result::Result<Vec<u64>, InterfaceError> {
        let mut from = match range.start_bound() {
            Bound::Unbounded => 0,
            Bound::Included(v) => *v,
            Bound::Excluded(v) => v.checked_add(1).ok_or_else(|| interface("invalid start"))?,
        };
        let to = match range.end_bound() {
            Bound::Unbounded => self.latest_block_number().await?,
            Bound::Included(v) => *v,
            Bound::Excluded(v) => v.checked_sub(1).ok_or_else(|| interface("invalid end"))?,
        };
        if from > to || to - from > 400_000 {
            return Err(interface("invalid distribution range"));
        }
        let mut counts = Vec::new();
        while from <= to {
            let last = from.saturating_add(8191).min(to);
            let r = self
                .monero(
                    json!({"operation":"distribution","from":from,"to":last.max(1)}),
                    256 * 1024,
                )
                .await
                .map_err(interface)?;
            let d = &r["distributions"][0];
            let start = d["start_height"]
                .as_u64()
                .and_then(|h| usize::try_from(h).ok())
                .ok_or_else(|| interface("distribution start missing"))?;
            if start < from || start > last.max(1) || (!counts.is_empty() && start != from) {
                return Err(interface("distribution gap"));
            }
            let mut part: Vec<u64> =
                serde_json::from_value(d["distribution"].clone()).map_err(interface)?;
            if last == 0 {
                part.truncate(1);
            }
            if part.len() != last.saturating_sub(start) + 1 {
                return Err(interface("incomplete distribution"));
            }
            counts.extend(part);
            from = last + 1;
        }
        if counts.windows(2).any(|p| p[0] > p[1]) {
            return Err(interface("decreasing distribution"));
        }
        Ok(counts)
    }
    async fn unlocked_ringct_outputs(
        &self,
        indices: &[u64],
        unlocked: EvaluateUnlocked,
    ) -> std::result::Result<Vec<Option<[Point; 2]>>, TransactionsError> {
        if !matches!(unlocked, EvaluateUnlocked::Normal) {
            return Err(interface("invalid unlock policy").into());
        }
        let v = self
            .monero(json!({"operation":"outputs","indices":indices}), 256 * 1024)
            .await
            .map_err(interface)?;
        let outs = v["outs"]
            .as_array()
            .filter(|o| o.len() == indices.len())
            .ok_or_else(|| interface("missing outputs"))?;
        outs.iter()
            .map(|o| {
                if o["unlocked"] == false {
                    return Ok(None);
                }
                if o["unlocked"] != true {
                    return Err(interface("missing unlock flag").into());
                }
                let point = |field: &str| {
                    let bytes: [u8; 32] = hex::decode(
                        o[field]
                            .as_str()
                            .ok_or_else(|| interface("missing point"))?,
                    )
                    .map_err(interface)?
                    .try_into()
                    .map_err(|_| interface("invalid point length"))?;
                    CompressedPoint::from(bytes)
                        .decompress()
                        .ok_or_else(|| interface("invalid point"))
                };
                Ok(Some([point("key")?, point("mask")?]))
            })
            .collect()
    }
}
