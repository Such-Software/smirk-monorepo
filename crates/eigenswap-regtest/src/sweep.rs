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
    address::{AddressType, MoneroAddress, Network},
    block::{Block, BlockHeader},
    ed25519::{CompressedPoint, Point, Scalar},
    interface::{
        EvaluateUnlocked, FeeRate, InterfaceError, ProvidesBlockchainMeta,
        ProvidesUnvalidatedDecoys, ScannableBlock, TransactionsError,
    },
    ringct::RctType,
    send::{Change, Eventuality, SignableTransaction},
    transaction::{Input, NotPruned, Pruned, Timelock, Transaction, TransactionPrefix},
    DecoyParameters, OutputWithDecoys, Scanner, ViewPair, WalletOutput,
};
use rand_core::{OsRng, RngCore, SeedableRng};
use zeroize::Zeroizing;

use crate::monerod::Monerod;

/// XMR-83: the ring size.
pub const RING_SIZE: u8 = 16;
/// XMR-85: the largest fee rate accepted, in piconero per weight unit.
pub const MAX_FEE_PER_WEIGHT: u64 = 10_000_000;
/// RVW-10 (amended): above this fee, in piconero (0.01 XMR), the sweep is
/// still built but carries a warning. The hard bound is XMR-85's
/// [`MAX_FEE_PER_WEIGHT`], as in the reference taker: nobody else can spend
/// the lock output once the sweep is due, so a high fee is the user's call,
/// not a reason to strand the Monero.
pub const SWEEP_FEE_WARNING: u64 = 10_000_000_000;
/// RVW-10 (amended): above this share of the input, in basis points
/// (1 percent), the sweep carries a warning.
pub const SWEEP_FEE_WARNING_BASIS_POINTS: u64 = 100;
/// RVW-10: the largest rounding unit accepted from the daemon. The fee is
/// rounded up to a multiple of it; mainnet's is 10^4.
pub const MAX_QUANTIZATION_MASK: u64 = 1_000_000;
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

/// Why no sweep was produced.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum SweepError {
    /// Nothing is wrong with the swap; the daemon or the chain is not ready.
    /// Building is tried again (XMR-89).
    #[error("the sweep cannot be built yet: {0}")]
    Retry(String),
    /// The sweep must not be built as asked. Trying again will not help.
    #[error("refused: {0}")]
    Refused(String),
}

/// A signed sweep.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BuiltSweep {
    /// The serialized transaction, as submitted and as stored.
    pub bytes: Vec<u8>,
    /// Its hash.
    pub txid: [u8; 32],
    /// The fee it pays, in piconero.
    pub fee: u64,
    /// What the destination receives, in piconero.
    pub amount: u64,
    /// The key image of its one input.
    pub key_image: [u8; 32],
    /// RVW-10 (amended): why the fee is unusually high, when it is.
    pub fee_warning: Option<String>,
}

fn retry(error: impl core::fmt::Display) -> SweepError {
    SweepError::Retry(error.to_string())
}

fn refused(error: impl core::fmt::Display) -> SweepError {
    SweepError::Refused(error.to_string())
}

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

/// Scans one transaction for outputs to `(spend, view)`, with the
/// transaction's real position among the chain's RingCT outputs, which
/// ring selection needs (XMR-82: one transaction, one block, nothing else).
pub fn scan_transaction(
    spend_public: &[u8; 32],
    view_private: &[u8; 32],
    raw: &[u8],
    first_output_index: u64,
    hardfork_version: u8,
) -> Result<Vec<WalletOutput>, SweepError> {
    let mut reader = raw;
    let transaction = Transaction::<NotPruned>::read(&mut reader).map_err(refused)?;
    if !reader.is_empty() {
        return Err(refused("trailing bytes after the transaction"));
    }
    let txid = transaction.hash();
    let pruned: Transaction<Pruned> = transaction.into();
    let spend = CompressedPoint::from(*spend_public)
        .decompress()
        .ok_or_else(|| refused("the spend key is not a point"))?;
    let view = Scalar::read(&mut view_private.as_slice()).map_err(refused)?;
    let pair = ViewPair::new(spend, Zeroizing::new(view)).map_err(refused)?;
    // The scanner works on blocks: wrap the transaction in one that holds
    // nothing else, so that its first output has the given global index.
    let miner_transaction = Transaction::V2 {
        prefix: TransactionPrefix {
            additional_timelock: Timelock::None,
            inputs: vec![Input::Gen(0)],
            outputs: Vec::new(),
            extra: Vec::new(),
        },
        proofs: None,
    };
    let header = BlockHeader {
        hardfork_version,
        hardfork_signal: 0,
        timestamp: 0,
        previous: [0; 32],
        nonce: 0,
    };
    let block = Block::new(header, miner_transaction, vec![txid])
        .ok_or_else(|| refused("could not wrap the transaction for scanning"))?;
    let found = Scanner::new(pair)
        .scan(ScannableBlock {
            block,
            transactions: vec![pruned],
            output_index_for_first_ringct_output: Some(first_output_index),
        })
        .map_err(|error| refused(format!("{error:?}")))?;
    Ok(found.not_additionally_locked())
}

/// The hash of a serialized transaction, when it decodes.
#[must_use]
pub fn transaction_hash(raw: &[u8]) -> Option<[u8; 32]> {
    let mut reader = raw;
    let transaction = Transaction::<NotPruned>::read(&mut reader).ok()?;
    reader.is_empty().then(|| transaction.hash())
}

/// Parses the destination: a standard address or a subaddress in the
/// format of the swap's Monero network, which on regtest is mainnet's
/// (XMR-84). An integrated address is refused: the sweep carries no
/// payment identifier.
pub fn parse_destination(text: &str) -> Result<MoneroAddress, SweepError> {
    let address = MoneroAddress::from_str(Network::Mainnet, text).map_err(|error| {
        refused(format!(
            "the destination is not a Monero address in mainnet format: {error:?}"
        ))
    })?;
    if address.payment_id().is_some() || address.is_guaranteed() {
        return Err(refused(
            "the destination must be a standard address or a subaddress",
        ));
    }
    Ok(address)
}

/// What a sweep is built from, already fetched and checked.
pub struct SweepPlan {
    /// The lock output with its ring.
    pub input: OutputWithDecoys,
    /// The amount of the lock output in piconero.
    pub input_amount: u64,
    /// The fee rate.
    pub fee_rate: FeeRate,
    /// Where the Monero goes.
    pub destination: MoneroAddress,
}

/// Constructs and signs the sweep from a plan (XMR-83, XMR-85). Pure: no
/// daemon is asked anything here.
pub fn sign(plan: &SweepPlan, spend_key: &Zeroizing<[u8; 32]>) -> Result<BuiltSweep, SweepError> {
    let mut seed = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(&mut *seed);
    // XMR-83: Monero wants two outputs; the second is zero to an address
    // nobody holds a key for.
    // SPEC-GAP(XMR-83): "a throwaway standard address" is read as two
    // points with no known discrete logarithm. See QUESTIONS.md, round
    // five, S1.
    let mut bytes = [0u8; 64];
    OsRng.fill_bytes(&mut bytes);
    let (spend, view) = bytes.split_at(32);
    let point = |half: &[u8]| Point::biased_hash(<[u8; 32]>::try_from(half).unwrap_or([0; 32]));
    let throwaway = MoneroAddress::new(
        Network::Mainnet,
        AddressType::Legacy,
        point(spend),
        point(view),
    );

    let signable = |amount: u64| {
        SignableTransaction::new(
            RctType::ClsagBulletproofPlus,
            seed.clone(),
            vec![plan.input.clone()],
            vec![(plan.destination, amount), (throwaway, 0)],
            // No change output: what is not paid out is the fee.
            Change::fingerprintable(None),
            Vec::new(),
            plan.fee_rate,
        )
        .map_err(|error| refused(format!("the sweep could not be constructed: {error}")))
    };
    // The fee depends on the transaction's size and the size on the fee's
    // encoding. Start from the shape that pays everything as fee, then
    // settle on the amount whose own necessary fee is what is left over.
    let mut fee = signable(0)?.necessary_fee();
    let mut settled = None;
    for _ in 0..4 {
        let amount = plan
            .input_amount
            .checked_sub(fee)
            .filter(|amount| *amount > 0)
            .ok_or_else(|| {
                refused(format!(
                    "XMR-85: the fee of {fee} piconero is not below the input of {}",
                    plan.input_amount
                ))
            })?;
        let candidate = signable(amount)?;
        let necessary = candidate.necessary_fee();
        if necessary == fee {
            settled = Some((candidate, amount));
            break;
        }
        fee = necessary;
    }
    let (signable, amount) = settled.ok_or_else(|| retry("the fee did not settle"))?;
    // RVW-10 (amended): the rate was bounded by XMR-85 in `fee_rate`; an
    // unusually high total is reported, not refused.
    let fee_warning = fee_warning(fee, plan.input_amount);
    // RVW-13: what the signed transaction must turn out to be.
    let intended = Eventuality::from(signable.clone());

    let spend = Scalar::read(&mut spend_key.as_slice()).map_err(refused)?;
    let transaction = signable
        .sign(&mut OsRng, &Zeroizing::new(spend))
        .map_err(|error| refused(format!("the sweep could not be signed: {error}")))?;
    // RVW-13: the signed sweep pays the stored destination exactly as
    // planned, before it is stored or submitted.
    let pruned: Transaction<Pruned> = transaction.clone().into();
    if !intended.matches(&pruned) {
        return Err(refused(
            "RVW-13: the signed sweep does not pay the destination as planned",
        ));
    }

    // XMR-83, XMR-85: check the shape and the fee of what was signed.
    let Transaction::V2 {
        prefix,
        proofs: Some(proofs),
    } = &transaction
    else {
        return Err(refused("the signed sweep is not a RingCT transaction"));
    };
    let [Input::ToKey {
        key_offsets,
        key_image,
        ..
    }] = prefix.inputs.as_slice()
    else {
        return Err(refused("the signed sweep does not have exactly one input"));
    };
    if key_offsets.len() != usize::from(RING_SIZE) || prefix.outputs.len() != 2 {
        return Err(refused(
            "the signed sweep has another ring size or output count than XMR-83 asks for",
        ));
    }
    if proofs.base.fee != fee || prefix.additional_timelock != Timelock::None {
        return Err(refused(format!(
            "XMR-85: the signed sweep pays a fee of {} piconero, the computed fee is {fee}",
            proofs.base.fee
        )));
    }
    Ok(BuiltSweep {
        bytes: transaction.serialize(),
        txid: transaction.hash(),
        fee,
        amount,
        key_image: key_image.to_bytes(),
        fee_warning,
    })
}

/// RVW-10 (amended): a warning when the sweep fee is above
/// [`SWEEP_FEE_WARNING`] or above [`SWEEP_FEE_WARNING_BASIS_POINTS`] of the
/// input. The wallet asks the user to approve such a fee; this test tool
/// reports it and goes on.
#[must_use]
pub fn fee_warning(fee: u64, input_amount: u64) -> Option<String> {
    let share = u128::from(input_amount) * u128::from(SWEEP_FEE_WARNING_BASIS_POINTS) / 10_000;
    let over_absolute = fee > SWEEP_FEE_WARNING;
    let over_share = u128::from(fee) > share;
    let which = match (over_absolute, over_share) {
        (false, false) => return None,
        (true, false) => format!("above {SWEEP_FEE_WARNING} piconero"),
        (false, true) => format!(
            "above {SWEEP_FEE_WARNING_BASIS_POINTS} basis points of the {input_amount} piconero input"
        ),
        (true, true) => format!(
            "above {SWEEP_FEE_WARNING} piconero and above {SWEEP_FEE_WARNING_BASIS_POINTS} basis points of the {input_amount} piconero input"
        ),
    };
    Some(format!(
        "RVW-10: the sweep fee of {fee} piconero is {which}"
    ))
}

/// The fee rate for the sweep: the daemon's estimate at priority 2,
/// "normal" (XMR-85). A rate above ten million piconero per weight unit is
/// refused.
///
/// RVW-10: the rates must not fall with priority, so priority 2 is never
/// below priority 1, the daemon's minimum; and the rounding unit is bounded.
pub fn fee_rate(fees: &[u64], quantization_mask: u64) -> Result<FeeRate, SweepError> {
    if fees.windows(2).any(|pair| pair[1] < pair[0]) {
        return Err(retry(
            "the daemon's fee estimates fall with priority; they are not used (RVW-10)",
        ));
    }
    if quantization_mask > MAX_QUANTIZATION_MASK {
        return Err(refused(format!(
            "RVW-10: the daemon's fee rounding unit of {quantization_mask} piconero is above {MAX_QUANTIZATION_MASK}"
        )));
    }
    // Four values are priorities 1 to 4; an older daemon reports one.
    // SPEC-GAP(XMR-85): "priority 2" is read as the second of the four
    // rates of `get_fee_estimate`. See QUESTIONS.md, round five, S3.
    let per_weight = *fees
        .get(1)
        .or_else(|| fees.first())
        .ok_or_else(|| retry("the daemon reported no fee"))?;
    if per_weight > MAX_FEE_PER_WEIGHT {
        return Err(refused(format!(
            "XMR-85: the daemon's fee estimate of {per_weight} piconero per weight unit is above {MAX_FEE_PER_WEIGHT}"
        )));
    }
    FeeRate::new(per_weight, quantization_mask)
        .ok_or_else(|| retry("the daemon reported a fee rate of zero"))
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
