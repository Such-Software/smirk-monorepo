//! Monero lock verification and payout through bounded methods on the selected wallet backend.
use super::{eigen_backend::WalletNodes, fail, Result};
use crate::wallet_store::eigen_execution::Execution;
use base64::{engine::general_purpose::STANDARD, Engine};
use eigenswap_core::{
    keys::MakerSpendShare,
    machine::SwapRecord,
    monero::{LockEvidence, LockTransactionBytes, VerifiedLock},
    params::SwapNetwork,
    sweep,
};
use monero_wallet::{
    ed25519::{CompressedPoint, Point},
    interface::{
        EvaluateUnlocked, InterfaceError, ProvidesBlockchainMeta, ProvidesUnvalidatedDecoys,
        TransactionsError,
    },
    io::VarInt,
    DecoyParameters, OutputWithDecoys,
};
use rand_core::SeedableRng;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::ops::{Bound, RangeBounds};

fn bad() -> String {
    fail("eigen-monero-source-unverified")
}
fn interface(message: impl ToString) -> InterfaceError {
    InterfaceError::InvalidInterface(message.to_string())
}
pub(super) enum SweepOutcome {
    Signed(Vec<u8>),
    Review { fee: u64, id: String },
}

fn approval_id(
    swap: &[u8],
    payout: &str,
    output: &[u8; 32],
    ring: &[u8],
    amount: u64,
    fee: u64,
) -> String {
    hex::encode(
        Sha256::new()
            .chain_update(b"Smirk/eigenswap/sweep-review/v1\0")
            .chain_update(swap)
            .chain_update(Sha256::digest(payout.as_bytes()))
            .chain_update(output)
            .chain_update(Sha256::digest(ring))
            .chain_update(amount.to_le_bytes())
            .chain_update(fee.to_le_bytes())
            .finalize(),
    )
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
        approval: Option<&str>,
    ) -> Result<SweepOutcome> {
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
                let source = SweepSource {
                    network: record.profile().network,
                    top: usize::try_from(top).map_err(|_| bad())?,
                    fetch: |request| async move {
                        match request {
                            SweepRead::Distribution(to) => {
                                self.post(
                                    "wallet/eigenswap/ringct_distribution",
                                    &json!({"to":to}),
                                    12 * 1024 * 1024,
                                )
                                .await
                            }
                            SweepRead::Outputs(indices) => {
                                self.monero(
                                    json!({"operation":"outputs","indices":indices}),
                                    256 * 1024,
                                )
                                .await
                            }
                        }
                    },
                };
                let ring = OutputWithDecoys::new_for_chain(
                    &mut rng,
                    &source,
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
        let mut pending = None;
        let signed =
            sweep::sign_with_review(&plan, &key.to_le_bytes(), &mut rand_core::OsRng, |fee| {
                let id = approval_id(
                    record.swap_id().as_bytes(),
                    &journal.runtime_context().payout,
                    scope,
                    &bytes,
                    verified.amount,
                    fee,
                );
                if approval == Some(id.as_str()) {
                    return true;
                }
                pending = Some(SweepOutcome::Review { fee, id });
                false
            })
            .map_err(|_| bad())?;
        signed
            .map(|s| SweepOutcome::Signed(s.bytes))
            .or(pending)
            .ok_or_else(bad)
    }
}
enum SweepRead {
    Distribution(usize),
    Outputs(Vec<u64>),
}

struct SweepSource<F> {
    network: SwapNetwork,
    top: usize,
    fetch: F,
}

impl<F: Sync> ProvidesBlockchainMeta for SweepSource<F> {
    async fn latest_block_number(&self) -> std::result::Result<usize, InterfaceError> {
        Ok(self.top)
    }
}

const MAINNET_RINGCT: usize = 1_220_516;

impl<F, Fut> ProvidesUnvalidatedDecoys for SweepSource<F>
where
    F: Fn(SweepRead) -> Fut + Sync,
    Fut: std::future::Future<Output = Result<Value>> + Send,
{
    async fn ringct_output_distribution(
        &self,
        range: impl Send + RangeBounds<usize>,
    ) -> std::result::Result<Vec<u64>, InterfaceError> {
        let from = match range.start_bound() {
            Bound::Unbounded => 0,
            Bound::Included(v) => *v,
            Bound::Excluded(v) => v.checked_add(1).ok_or_else(|| interface("invalid start"))?,
        };
        let to = match range.end_bound() {
            Bound::Unbounded => self.latest_block_number().await?,
            Bound::Included(v) => *v,
            Bound::Excluded(v) => v.checked_sub(1).ok_or_else(|| interface("invalid end"))?,
        };
        let start = match self.network {
            SwapNetwork::Mainnet if (MAINNET_RINGCT..=6_000_000).contains(&to) => MAINNET_RINGCT,
            SwapNetwork::Regtest if (1..=400_000).contains(&to) => 0,
            _ => return Err(interface("unsupported distribution height")),
        };
        if from > to || to > self.top {
            return Err(interface("invalid distribution range"));
        }
        let reply = (self.fetch)(SweepRead::Distribution(to))
            .await
            .map_err(interface)?;
        if reply["start_height"] != start || reply["to_height"] != to {
            return Err(interface("wrong distribution interval"));
        }
        let encoded = reply["deltas"]
            .as_str()
            .ok_or_else(|| interface("missing distribution"))?;
        let packed = STANDARD.decode(encoded).map_err(interface)?;
        if packed.len() > 8 * 1024 * 1024 || packed.len() < to - start + 1 {
            return Err(interface("invalid distribution size"));
        }
        let mut reader = packed.as_slice();
        let mut counts = Vec::with_capacity(to - from.max(start) + 1);
        let mut count = 0u64;
        for height in start..=to {
            let delta: u64 = VarInt::read(&mut reader).map_err(interface)?;
            count = count
                .checked_add(delta)
                .ok_or_else(|| interface("distribution overflow"))?;
            if height >= from {
                counts.push(count);
            }
        }
        if !reader.is_empty() {
            return Err(interface("trailing distribution data"));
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
        // Selection asks for one ring, then smaller batches of replacements.
        if indices.is_empty() || indices.len() > 256 {
            return Err(interface("invalid output count").into());
        }
        let v = (self.fetch)(SweepRead::Outputs(indices.to_vec()))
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

#[cfg(test)]
mod tests {
    use super::*;
    use monero_wallet::{
        address::{AddressType, MoneroAddress, Network},
        ed25519::{Commitment, Scalar},
        WalletOutput,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};
    use zeroize::Zeroizing;

    #[tokio::test]
    async fn signs_a_sweep_at_mainnet_height_with_a_single_distribution_read() {
        const TOP: usize = 3_832_029;
        const AMOUNT: u64 = 1_000_000_000_000;
        const PER_BLOCK: u8 = 100;
        const REAL: u64 = ((TOP - MAINNET_RINGCT - 9) as u64) * PER_BLOCK as u64;
        let mut rng = rand_chacha::ChaCha20Rng::from_seed([34; 32]);
        let spend = Scalar::random(&mut rng);
        let key = Commitment::new(spend, 0).commit();
        let commitment = Commitment::new(Scalar::random(&mut rng), AMOUNT);
        // Synthetic serialized WalletOutput with no additional timelock or metadata.
        let mut raw = vec![0; 40];
        raw.extend(REAL.to_le_bytes());
        raw.extend(key.compress().to_bytes());
        Scalar::ZERO.write(&mut raw).unwrap();
        commitment.write(&mut raw).unwrap();
        raw.extend([0; 4]);
        let output = WalletOutput::read(&mut raw.as_slice()).unwrap();
        let reads = AtomicUsize::new(0);
        let source = SweepSource {
            network: SwapNetwork::Mainnet,
            top: TOP,
            fetch: |request| async {
                match request {
                    SweepRead::Distribution(to) => {
                        assert_eq!(to, TOP);
                        reads.fetch_add(1, Ordering::Relaxed);
                        let deltas = STANDARD.encode(vec![PER_BLOCK; TOP - MAINNET_RINGCT + 1]);
                        Ok(json!({"start_height":MAINNET_RINGCT,"to_height":TOP,"deltas":deltas}))
                    }
                    SweepRead::Outputs(indices) => {
                        assert_eq!(indices.len(), usize::from(sweep::RING_SIZE));
                        assert!(indices.contains(&REAL));
                        let outs = indices.into_iter().map(|i| {
                            let (k,m) = if i == REAL { (key,commitment.commit()) }
                            else { (Commitment::new(Scalar::ONE,i).commit(), Commitment::new(Scalar::ONE,i+1).commit()) };
                            json!({"unlocked":true,"key":hex::encode(k.compress().to_bytes()),"mask":hex::encode(m.compress().to_bytes())})
                        }).collect::<Vec<_>>();
                        assert!(serde_json::to_vec(&outs).unwrap().len() < 256 * 1024);
                        Ok(json!({"outs":outs}))
                    }
                }
            },
        };
        let input = OutputWithDecoys::new_for_chain(
            &mut rng,
            &source,
            DecoyParameters::MONERO,
            sweep::RING_SIZE,
            TOP,
            output,
        )
        .await
        .unwrap();
        assert_eq!(reads.load(Ordering::Relaxed), 1);
        let input = OutputWithDecoys::read(&mut input.serialize().as_slice()).unwrap();
        let plan = sweep::SweepPlan {
            input,
            input_amount: AMOUNT,
            fee_rate: sweep::fee_rate(&[20_000, 40_000], 10_000).unwrap(),
            destination: MoneroAddress::new(
                Network::Mainnet,
                AddressType::Legacy,
                Point::biased_hash([9; 32]),
                Point::biased_hash([10; 32]),
            ),
        };
        let mut expensive = sweep::SweepPlan {
            input: plan.input.clone(),
            input_amount: AMOUNT,
            fee_rate: sweep::fee_rate(&[10_000_000], 10_000).unwrap(),
            destination: plan.destination,
        };
        let mut offered = None;
        let key = Zeroizing::new(spend.into().to_bytes());
        let held = sweep::sign_with_review(&expensive, &key, &mut rng, |fee| {
            offered = Some(fee);
            false
        })
        .unwrap();
        assert!(held.is_none());
        let approved =
            sweep::sign_with_review(&expensive, &key, &mut rng, |fee| Some(fee) == offered)
                .unwrap()
                .unwrap();
        assert_eq!(Some(approved.fee), offered);
        expensive.fee_rate = sweep::fee_rate(&[9_900_000], 10_000).unwrap();
        assert!(
            sweep::sign_with_review(&expensive, &key, &mut rng, |fee| Some(fee) == offered)
                .unwrap()
                .is_none()
        );
        let id = |fee, ring: &[u8]| approval_id(&[2; 16], "payout", &[3; 32], ring, AMOUNT, fee);
        assert_ne!(id(42, &[1]), id(43, &[1]));
        assert_ne!(id(42, &[1]), id(42, &[2]));
        let signed =
            sweep::sign(&plan, &Zeroizing::new(spend.into().to_bytes()), &mut rng).unwrap();
        assert_eq!(sweep::transaction_hash(&signed.bytes), Some(signed.txid));
        assert_eq!(signed.amount + signed.fee, AMOUNT);
    }

    #[tokio::test]
    async fn validates_snapshot_interval_and_canonical_deltas() {
        async fn read(
            start: usize,
            deltas: &[u8],
        ) -> std::result::Result<Vec<u64>, InterfaceError> {
            let source = SweepSource {
                network: SwapNetwork::Regtest,
                top: 2,
                fetch: |_| async {
                    Ok(json!({"start_height":start,"to_height":2,"deltas":STANDARD.encode(deltas)}))
                },
            };
            source.ringct_output_distribution(1..=2).await
        }
        assert_eq!(read(0, &[7, 128, 1, 0]).await.unwrap(), vec![135, 135]);
        assert!(read(1, &[1, 1, 1]).await.is_err());
        assert!(read(0, &[1, 1]).await.is_err());
        assert!(read(0, &[1, 1, 1, 1]).await.is_err());
        assert!(read(0, &[1, 1, 128]).await.is_err());
        assert!(read(0, &[1, 1, 128, 0]).await.is_err());
        let mut overflow = vec![255; 9];
        overflow.extend([1, 1, 0]);
        assert!(read(0, &overflow).await.is_err());
    }
}
