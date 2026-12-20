//! Build and verify a one-input Monero payout for an authenticated swap output.
use monero_wallet::{
    address::{AddressType, MoneroAddress, Network},
    block::{Block, BlockHeader},
    ed25519::{CompressedPoint, Point, Scalar},
    interface::{FeeRate, ScannableBlock},
    ringct::RctType,
    send::{Change, Eventuality, SignableTransaction},
    transaction::{Input, NotPruned, Pruned, Timelock, Transaction, TransactionPrefix},
    OutputWithDecoys, Scanner, ViewPair, WalletOutput,
};
use rand_core::{CryptoRng, RngCore};
use zeroize::Zeroizing;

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
pub fn sign(
    plan: &SweepPlan,
    spend_key: &Zeroizing<[u8; 32]>,
    rng: &mut (impl RngCore + CryptoRng),
) -> Result<BuiltSweep, SweepError> {
    sign_with_review(plan, spend_key, rng, |_| true)?
        .ok_or_else(|| refused("unexpected sweep review"))
}

/// Build the exact fee first. If the warning threshold is crossed, the
/// wallet must approve that amount before even the signing key is read.
/// A pending review produces no signed bytes.
pub fn sign_with_review(
    plan: &SweepPlan,
    spend_key: &Zeroizing<[u8; 32]>,
    rng: &mut (impl RngCore + CryptoRng),
    approve: impl FnOnce(u64) -> bool,
) -> Result<Option<BuiltSweep>, SweepError> {
    let mut seed = Zeroizing::new([0u8; 32]);
    rng.fill_bytes(&mut *seed);
    // XMR-83: Monero wants two outputs; the second is zero to an address
    // nobody holds a key for.
    // SPEC-GAP(XMR-83): "a throwaway standard address" is read as two
    // points with no known discrete logarithm. See QUESTIONS.md, round
    // five, S1.
    let mut bytes = [0u8; 64];
    rng.fill_bytes(&mut bytes);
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
    if fee_warning.is_some() && !approve(fee) {
        return Ok(None);
    }
    // RVW-13: what the signed transaction must turn out to be.
    let intended = Eventuality::from(signable.clone());

    let spend = Scalar::read(&mut spend_key.as_slice()).map_err(refused)?;
    let transaction = signable
        .sign(rng, &Zeroizing::new(spend))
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
    Ok(Some(BuiltSweep {
        bytes: transaction.serialize(),
        txid: transaction.hash(),
        fee,
        amount,
        key_image: key_image.to_bytes(),
        fee_warning,
    }))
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
