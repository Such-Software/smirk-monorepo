//! The Monero sweep of the joint lock output (XMR-80 to XMR-90).
//!
//! The transaction is built and signed by the vendored wallet library; this
//! module supplies what it needs (the output with its position on the
//! chain, the ring members, the fee rate) and checks what comes out.
//!
//! One input, ring size 16, no change, no extra data; one output to the
//! destination and one of zero amount to a throwaway address (XMR-83). The
//! fee is the minimum for that shape at the daemon's "normal" rate, and the
//! destination receives the input less the fee (XMR-85).
//!
//! Nothing here can lose funds by being repeated (XMR-89): a sweep that is
//! not signed leaves the output where it is, and once one is signed the
//! same bytes are stored and submitted again, never a second signature.

use std::{
    future::Future,
    ops::{Bound, RangeBounds},
    path::Path,
    time::Duration,
};

use eigenswap_core::{
    keys::{JointMoneroKeys, MakerSpendShare, MoneroSpendKey},
    machine::SwapRecord,
    monero::{confirmations, LockEvidence, LockTransactionBytes, VerifiedLock},
    params::MONERO_SPENDABLE_CONFIRMATIONS,
};
use monero_wallet::{
    ed25519::{CompressedPoint, Point},
    interface::{EvaluateUnlocked, InterfaceError, ProvidesBlockchainMeta, ProvidesUnvalidatedDecoys, TransactionsError},
    DecoyParameters, OutputWithDecoys, WalletOutput,
};
use rand_core::{OsRng, RngCore, SeedableRng};
use zeroize::Zeroizing;

use crate::monerod::Monerod;

pub use eigenswap_core::sweep::{
    fee_rate, fee_warning, parse_destination, scan_transaction, transaction_hash, BuiltSweep,
    SweepError, SweepPlan, MAX_FEE_PER_WEIGHT, MAX_QUANTIZATION_MASK, RING_SIZE, SWEEP_FEE_WARNING,
    SWEEP_FEE_WARNING_BASIS_POINTS,
};
fn retry(error: impl core::fmt::Display) -> SweepError {
    SweepError::Retry(error.to_string())
}
fn refused(error: impl core::fmt::Display) -> SweepError {
    SweepError::Refused(error.to_string())
}
pub fn sign(plan: &SweepPlan, spend_key: &Zeroizing<[u8; 32]>) -> Result<BuiltSweep, SweepError> {
    eigenswap_core::sweep::sign(plan, spend_key, &mut OsRng)
}
/// RVW-12: how long ring selection may take before it is abandoned.
pub const RING_SELECTION_TIMEOUT: Duration = Duration::from_secs(120);
/// RVW-11: the file in the swap directory that holds the ring.
pub const RING_FILE: &str = "sweep-ring.bin";
/// RVW-11: the file that holds the ring selection's random seed and block
/// height, written before the first request of a selection. A selection
/// that fails partway is repeated with the same requests, so the daemon
/// never sees two different first requests (each holds the real output)
/// whose intersection would point at it.
pub const RING_SEED_FILE: &str = "sweep-ring-seed.bin";

fn interface(error: impl core::fmt::Display) -> InterfaceError {
    InterfaceError::InterfaceError(error.to_string())
}

impl ProvidesBlockchainMeta for Monerod {
    fn latest_block_number(&self) -> impl Send + Future<Output = Result<usize, InterfaceError>> {
        async move {
            let info = self.info().await.map_err(interface)?;
            usize::try_from(info.height.saturating_sub(1)).map_err(interface)
        }
    }
}

/// The data ring selection needs, from the daemon's JSON endpoints. The
/// wallet library validates what is returned (monotonic distribution, the
/// real output among the answers).
///
/// SPEC-GAP(XMR-83): the clause says "decoys selected from the daemon's
/// output distribution" and names no endpoint. These are the JSON forms of
/// `get_output_distribution` and `get_outs`, written from the public
/// daemon RPC documentation and never run against a real daemon. See
/// QUESTIONS.md, round five, S2.
impl ProvidesUnvalidatedDecoys for Monerod {
    fn ringct_output_distribution(
        &self,
        range: impl Send + RangeBounds<usize>,
    ) -> impl Send + Future<Output = Result<Vec<u64>, InterfaceError>> {
        let from = match range.start_bound() {
            Bound::Included(from) => Some(*from),
            Bound::Excluded(from) => from.checked_add(1),
            Bound::Unbounded => Some(0),
        };
        let to = match range.end_bound() {
            Bound::Included(to) => Some(Some(*to)),
            Bound::Excluded(to) => to.checked_sub(1).map(Some),
            Bound::Unbounded => Some(None),
        };
        async move {
            let internal = |reason: &str| InterfaceError::InternalError(reason.to_owned());
            let from = from.ok_or_else(|| internal("the range's start is not representable"))?;
            let to = match to.ok_or_else(|| internal("the range's end is not representable"))? {
                Some(to) => to,
                None => self.latest_block_number().await?,
            };
            if from > to {
                return Err(internal("the range is empty"));
            }
            let (from_height, to_height) = (
                u64::try_from(from).map_err(interface)?,
                u64::try_from(to).map_err(interface)?,
            );
            // The daemon reads a `to_height` of zero as "up to the tip".
            let zero_zero = from == 0 && to == 0;
            let (start, mut distribution) = self
                .output_distribution(from_height, if zero_zero { 1 } else { to_height })
                .await
                .map_err(interface)?;
            if start < from_height || start > to_height.max(1) {
                return Err(InterfaceError::InvalidInterface(format!(
                    "asked for the distribution of blocks {from} to {to}, got one starting at {start}"
                )));
            }
            if zero_zero {
                distribution.truncate(1);
                return Ok(distribution);
            }
            let expected = usize::try_from(to_height - start).map_err(interface)? + 1;
            if distribution.len() != expected {
                return Err(InterfaceError::InvalidInterface(format!(
                    "the distribution has {} entries for {expected} blocks",
                    distribution.len()
                )));
            }
            check_distribution(&distribution).map_err(InterfaceError::InvalidInterface)?;
            Ok(distribution)
        }
    }

    fn unlocked_ringct_outputs(
        &self,
        indexes: &[u64],
        evaluate_unlocked: EvaluateUnlocked,
    ) -> impl Send + Future<Output = Result<Vec<Option<[Point; 2]>>, TransactionsError>> {
        async move {
            if !matches!(evaluate_unlocked, EvaluateUnlocked::Normal) {
                return Err(TransactionsError::InterfaceError(
                    InterfaceError::InternalError(
                        "only the daemon's own view of what is unlocked is supported".into(),
                    ),
                ));
            }
            let outputs = self.outputs(indexes).await.map_err(interface)?;
            outputs
                .into_iter()
                .map(|output| {
                    if !output.unlocked {
                        return Ok(None);
                    }
                    // An undecodable key cannot be a ring member; the output is skipped.
                    let Some(key) = CompressedPoint::from(output.key).decompress() else {
                        return Ok(None);
                    };
                    let commitment =
                        CompressedPoint::from(output.mask)
                            .decompress()
                            .ok_or_else(|| {
                                TransactionsError::InterfaceError(InterfaceError::InvalidInterface(
                                    "the daemon returned an output whose commitment is not a point"
                                        .into(),
                                ))
                            })?;
                    Ok(Some([key, commitment]))
                })
                .collect()
        }
    }
}

/// RVW-12: the cumulative output counts a daemon reports must never fall,
/// and over a long range they must grow. A flat distribution would make the
/// selection sample the same few outputs for ever.
fn check_distribution(distribution: &[u64]) -> Result<(), String> {
    if distribution.windows(2).any(|pair| pair[1] < pair[0]) {
        return Err("the output distribution falls somewhere; it must be cumulative".into());
    }
    // The selection reads the last year of blocks; over more blocks than the
    // ten of the spendable age, a chain in use has more outputs than a ring.
    let (first, last) = (
        distribution.first().copied().unwrap_or(0),
        distribution.last().copied().unwrap_or(0),
    );
    if distribution.len() > 10 && last.saturating_sub(first) < u64::from(RING_SIZE) {
        return Err(format!(
            "the output distribution grows by {} outputs over {} blocks, too few to select a ring from",
            last.saturating_sub(first),
            distribution.len()
        ));
    }
    Ok(())
}

/// Builds and signs the sweep of the verified lock output (XMR-80 to
/// XMR-85). The control of the output by the joint key is checked before
/// anything is signed.
pub async fn build(
    monerod: &Monerod,
    record: &SwapRecord,
    maker_share: &MakerSpendShare,
    verified: &VerifiedLock,
    destination: &str,
    ring_path: &Path,
) -> Result<BuiltSweep, SweepError> {
    let spend_key = record.spend_key(maker_share).map_err(refused)?;
    build_joint(
        monerod,
        record.joint_keys(),
        &spend_key,
        verified,
        destination,
        ring_path,
    )
    .await
}

/// Sign a private-chain sweep with a lexically scoped joint spend key.
pub async fn build_joint(
    monerod: &Monerod,
    joint: &JointMoneroKeys,
    spend_key: &MoneroSpendKey,
    verified: &VerifiedLock,
    destination: &str,
    ring_path: &Path,
) -> Result<BuiltSweep, SweepError> {
    let destination = parse_destination(destination)?;

    // XMR-82: the lock transaction must be mined; one transaction, one block.
    let found = monerod
        .transaction(&verified.txid)
        .await
        .map_err(retry)?
        .ok_or_else(|| retry("the daemon does not know the lock transaction"))?;
    let block = found
        .block_height
        .ok_or_else(|| retry("the lock transaction is not in a block"))?;
    let info = monerod.info().await.map_err(retry)?;
    let top = info.height.saturating_sub(1);
    // XMR-81: the output cannot be spent earlier.
    let depth = confirmations(top, Some(block));
    if depth < MONERO_SPENDABLE_CONFIRMATIONS {
        return Err(retry(format!(
            "the lock has {depth} of {MONERO_SPENDABLE_CONFIRMATIONS} confirmations"
        )));
    }
    let version = monerod.hardfork_version(block).await.map_err(retry)?;
    let evidence = LockEvidence {
        candidate_txid: verified.txid,
        transaction: LockTransactionBytes::Full(&found.raw),
        source_flagged_untrusted: found.untrusted || info.untrusted,
        block_hardfork_version: Some(version),
        earlier_output_keys: &[],
    };
    if evidence.source_flagged_untrusted {
        return Err(retry(
            "the daemon flagged its answer as untrusted (XMR-114)",
        ));
    }
    // The check a sweep rests on, before any signature exists.
    eigenswap_core::monero::check_output_control(joint, spend_key, verified, &evidence)
        .map_err(refused)?;

    // SPEC-GAP(XMR-82): the clause fetches the block; the output's global
    // index is taken from the daemon's answer for the transaction instead.
    // See QUESTIONS.md, round five, S4.
    let first_index = *found
        .output_indices
        .first()
        .ok_or_else(|| retry("the daemon did not report the lock transaction's output indices"))?;
    let outputs = scan_transaction(
        joint.spend_public(),
        &joint.view_private().to_bytes(),
        &found.raw,
        first_index,
        version,
    )?;
    let output = outputs
        .into_iter()
        .find(|output| {
            output.index_in_transaction() == verified.output_index
                && output.key().compress().to_bytes() == verified.output_key
                && output.commitment().amount == verified.amount
        })
        .ok_or_else(|| refused("XMR-75: the lock transaction does not hold the verified output"))?;
    // The daemon's own index for that output must agree with its position.
    let expected_index = usize::try_from(verified.output_index)
        .ok()
        .and_then(|index| found.output_indices.get(index))
        .copied();
    if expected_index != Some(output.index_on_blockchain()) {
        return Err(retry(
            "the daemon's output indices do not match the transaction's outputs",
        ));
    }

    // RVW-11: everything that can fail is fetched before the ring is
    // selected, so a failure never leads to a second selection.
    let estimate = monerod.fee_estimate().await.map_err(retry)?;
    let fee_rate = fee_rate(&estimate.fees, estimate.quantization_mask)?;

    // XMR-83, RVW-11: ring members from the daemon's output distribution,
    // selected once, stored with the swap, and reused for every retry and
    // rebuild. Different requests between retries would let the daemon
    // tell the real output from the decoys.
    let input = match load_ring(ring_path, &output)? {
        Some(input) => input,
        None => {
            let (seed, top_block) = selection_seed(&ring_path.with_file_name(RING_SEED_FILE), top)?;
            let input = select_ring(*monerod, top_block, output, &seed).await?;
            crate::store::write_atomic(ring_path, &input.serialize())
                .map_err(|error| retry(format!("the ring could not be stored: {error}")))?;
            input
        }
    };
    let plan = SweepPlan {
        input,
        input_amount: verified.amount,
        fee_rate,
        destination,
    };
    sign(&plan, &spend_key.to_le_bytes())
}

/// RVW-11: the seed and block height of the ring selection, stored before
/// the selection's first request and reused until the ring is stored. A
/// stored seed that cannot be read is refused and never replaced.
fn selection_seed(path: &Path, top: u64) -> Result<(Zeroizing<[u8; 32]>, usize), SweepError> {
    let parse = |bytes: &[u8]| -> Option<(Zeroizing<[u8; 32]>, usize)> {
        let seed: [u8; 32] = bytes.get(..32)?.try_into().ok()?;
        let height: [u8; 8] = bytes.get(32..)?.try_into().ok()?;
        Some((
            Zeroizing::new(seed),
            usize::try_from(u64::from_le_bytes(height)).ok()?,
        ))
    };
    match std::fs::read(path) {
        Ok(bytes) => {
            return parse(&bytes).ok_or_else(|| {
                refused(format!(
                    "RVW-11: the stored ring selection seed {} does not decode; it is not replaced",
                    path.display()
                ))
            });
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(retry(format!(
                "the stored ring selection seed {} cannot be read: {error}",
                path.display()
            )))
        }
    }
    let mut bytes = Zeroizing::new(vec![0u8; 40]);
    OsRng.fill_bytes(&mut bytes[..32]);
    bytes[32..].copy_from_slice(&top.to_le_bytes());
    crate::store::write_atomic(path, &bytes).map_err(|error| {
        retry(format!(
            "the ring selection seed could not be stored: {error}"
        ))
    })?;
    parse(&bytes).ok_or_else(|| retry("the ring selection seed did not round-trip"))
}

/// RVW-11: the stored ring, if one was selected before. A stored ring that
/// cannot be read, or that is not for this output, is refused and never
/// replaced: replacing it is what the clause forbids.
pub fn load_ring(
    path: &Path,
    output: &WalletOutput,
) -> Result<Option<OutputWithDecoys>, SweepError> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(retry(format!(
                "the stored ring {} cannot be read: {error}",
                path.display()
            )))
        }
    };
    let mut reader = bytes.as_slice();
    let input = OutputWithDecoys::read(&mut reader)
        .ok()
        .filter(|_| reader.is_empty())
        .ok_or_else(|| {
            refused(format!(
                "RVW-11: the stored ring {} does not decode; it is not replaced",
                path.display()
            ))
        })?;
    let decoys = input.decoys();
    let real = usize::from(decoys.signer_index());
    let same_output = input.key() == output.key()
        && input.commitment().amount == output.commitment().amount
        && input.commitment().commit() == output.commitment().commit()
        && decoys.len() == usize::from(RING_SIZE)
        && decoys.positions().get(real).copied() == Some(output.index_on_blockchain());
    if !same_output {
        return Err(refused(format!(
            "RVW-11: the stored ring {} is not for this lock output; it is not replaced",
            path.display()
        )));
    }
    Ok(Some(input))
}

/// RVW-11, RVW-12: ring selection from the stored seed, bounded in time.
/// The same seed, height and daemon data give the same requests. The
/// vendored selection bounds
/// its own sampling (`MAX_CANDIDATE_DRAWS`) and every daemon call is bounded
/// by the client, so the whole selection runs under one deadline here.
async fn select_ring(
    monerod: Monerod,
    top_block: usize,
    output: WalletOutput,
    seed: &Zeroizing<[u8; 32]>,
) -> Result<OutputWithDecoys, SweepError> {
    let mut rng = rand_chacha::ChaCha20Rng::from_seed(**seed);
    let selection = OutputWithDecoys::new_for_chain(
        &mut rng,
        &monerod,
        DecoyParameters::MONERO,
        RING_SIZE,
        top_block,
        output,
    );
    match tokio::time::timeout(RING_SELECTION_TIMEOUT, selection).await {
        Ok(selected) => {
            selected.map_err(|error| retry(format!("ring selection failed: {error:?}")))
        }
        Err(_elapsed) => Err(retry(format!(
            "RVW-12: ring selection did not finish within {} s",
            RING_SELECTION_TIMEOUT.as_secs()
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_distribution_must_be_cumulative_and_growing() {
        // RVW-12.
        let growing: Vec<u64> = (0..40).map(|block| 20 + block * 2).collect();
        check_distribution(&growing).expect("a chain in use");
        let mut falling = growing.clone();
        falling[20] = 0;
        assert!(check_distribution(&falling).is_err());
        // Flat for long: the selection would sample the same outputs for ever.
        assert!(check_distribution(&[500; 40]).is_err());
        // A short range is too short to judge growth.
        check_distribution(&[500; 5]).expect("a few blocks");
    }
}
