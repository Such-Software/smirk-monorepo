//! Verification of the maker's Monero lock transaction (XMR-63 to XMR-68,
//! XMR-75, XMR-76).
//!
//! Pure: the transaction bytes and the chain facts are passed in. Parsing
//! and output scanning are done by the vendored monero-oxide crates; this
//! module adds the rules of the specification around them and turns every
//! failure into a typed refusal.
//!
//! What stays trusted is what XMR-77 lists: that the transaction is in the
//! best chain at the depth the source reports, and that it is valid under
//! consensus. Ring signatures and range proofs are not checked here.

use monero_wallet::{
    block::{Block, BlockHeader},
    ed25519::{CompressedPoint, Scalar},
    interface::ScannableBlock,
    ringct::RctType,
    transaction::{Input, NotPruned, Pruned, Timelock, Transaction, TransactionPrefix},
    ScanError, Scanner, ViewPair, WalletOutput,
};
use zeroize::Zeroizing;

use sigma_fun::ed25519::curve25519_dalek::{
    constants::ED25519_BASEPOINT_TABLE, scalar::Scalar as EdScalar,
};

use crate::keys::{JointMoneroKeys, MoneroPublicShare, MoneroSpendKey, MoneroViewKey};

/// Largest serialized non-miner transaction Monero allows; larger inputs are
/// not parsed.
const MAX_TRANSACTION_BYTES: usize = 1_000_000;

/// Latest hard fork version the flow understands (XMR-116).
const MAX_HARDFORK_VERSION: u8 = 16;
/// Earliest network hard fork version a swap may start on: the lock must be
/// a CLSAG and Bulletproofs+ transaction with view tags (XMR-116).
const MIN_NETWORK_HARDFORK_VERSION: u8 = 16;

/// Why the Monero network is not one a swap may start on (section 07
/// item 5, XMR-116).
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum MoneroNetworkRefusal {
    /// The daemon flagged its answer as untrusted (XMR-114).
    #[error("refused (XMR-114): the Monero daemon flagged its answer as untrusted; its hard fork version is no evidence")]
    SourceUntrusted,
    /// The network's current hard fork version is not one the taker
    /// verifies and sweeps. The Bitcoin must not be locked.
    #[error("refused (XMR-116, section 07 item 5): the Monero network is at hard fork version {found}; this taker supports {MIN_NETWORK_HARDFORK_VERSION} to {MAX_HARDFORK_VERSION}. Update before starting a swap")]
    UnsupportedHardFork {
        /// The version the daemon reported for its tip.
        found: u8,
    },
}

/// Checks, before `Commit`, that the Monero network's current hard fork
/// version and with it the transaction format are ones this taker can
/// verify and sweep (section 07 item 5). An unsupported network must be
/// found before the Bitcoin is locked, not after.
///
/// `tip_hardfork_version` is the major version of the daemon's newest block.
pub const fn check_network_supported(
    tip_hardfork_version: u8,
    source_flagged_untrusted: bool,
) -> Result<(), MoneroNetworkRefusal> {
    if source_flagged_untrusted {
        return Err(MoneroNetworkRefusal::SourceUntrusted);
    }
    if tip_hardfork_version < MIN_NETWORK_HARDFORK_VERSION
        || tip_hardfork_version > MAX_HARDFORK_VERSION
    {
        return Err(MoneroNetworkRefusal::UnsupportedHardFork {
            found: tip_hardfork_version,
        });
    }
    Ok(())
}

/// The compressed form of the Ed25519 identity point.
const IDENTITY_POINT: [u8; 32] = {
    let mut bytes = [0; 32];
    bytes[0] = 1;
    bytes
};

/// Verify the secret sent in the stock transfer proof and the wallet's fee
/// accounting against the signed primary-address lock before its first relay.
pub fn check_maker_draft(
    wire: &[u8],
    txid: &[u8; 32],
    proof: &[u8; 32],
    fee: u64,
) -> Result<Vec<[u8; 32]>, MoneroLockRefusal> {
    let (computed, tx) = parse(&LockTransactionBytes::Full(wire))?;
    if computed != *txid {
        return Err(MoneroLockRefusal::IdentifierMismatch);
    }
    let Transaction::V2 {
        prefix,
        proofs: Some(proofs),
    } = tx
    else {
        return Err(MoneroLockRefusal::NotVersion2);
    };
    if fee == 0 || proofs.base.fee != fee {
        return Err(MoneroLockRefusal::Malformed(
            "reported fee differs from signed transaction",
        ));
    }
    let secret = Zeroizing::new(
        EdScalar::from_canonical_bytes(*proof)
            .filter(|key| *key != EdScalar::zero())
            .ok_or(MoneroLockRefusal::Malformed("invalid transfer proof key"))?,
    );
    let published = monero_wallet::extra::Extra::read(&mut prefix.extra.as_slice())
        .ok()
        .and_then(|extra| extra.keys())
        .and_then(|(primary, _)| primary.first().copied());
    if published.map(|key| key.compress().to_bytes())
        != Some((&*secret * &ED25519_BASEPOINT_TABLE).compress().to_bytes())
    {
        return Err(MoneroLockRefusal::Malformed(
            "transfer proof differs from signed transaction",
        ));
    }
    if prefix.inputs.is_empty() {
        return Err(MoneroLockRefusal::Malformed("maker lock has no inputs"));
    }
    prefix
        .inputs
        .iter()
        .map(|input| match input {
            Input::ToKey { key_image, .. } => Ok(key_image.to_bytes()),
            Input::Gen(_) => Err(MoneroLockRefusal::Malformed("miner input in maker lock")),
        })
        .collect()
}

/// A refusal of a candidate lock transaction. Each variant names the clause
/// it enforces. A refused candidate ends the happy path (XMR-69).
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum MoneroLockRefusal {
    /// XMR-78, XMR-114: the daemon flagged its own answer as untrusted.
    #[error("refused (XMR-114): the daemon flagged its answer as untrusted")]
    SourceUntrusted,
    /// XMR-63: the bytes are not one complete Monero transaction.
    #[error("refused (XMR-63): the data is not a decodable Monero transaction")]
    Undecodable,
    /// XMR-63: the identifier recomputed from the data is not the candidate's.
    #[error("refused (XMR-63): the transaction identifier recomputed from the data differs from the candidate")]
    IdentifierMismatch,
    /// XMR-64: the transaction is not version 2.
    #[error("refused (XMR-64): the lock transaction is not version 2")]
    NotVersion2,
    /// XMR-116: the transaction is not CLSAG with Bulletproofs+.
    #[error("refused (XMR-116): the lock transaction is not a CLSAG and Bulletproofs+ RingCT transaction")]
    UnsupportedRingCtType,
    /// XMR-116: the source reports the containing block at a hard fork the
    /// flow does not know. The version is the daemon's claim and is not
    /// covered by the transaction identifier, so this is a fault of the
    /// source, never a verdict on the candidate (section 07 item 4).
    #[error(
        "refused (XMR-116): the source reports block hard fork version {0}, which is not supported"
    )]
    UnsupportedHardFork(u8),
    /// XMR-67: the unlock time field is not zero.
    #[error("refused (XMR-67): the lock transaction has a non-zero unlock time")]
    UnlockTime,
    /// XMR-24, XMR-68: the lock address keys cannot be used for scanning.
    #[error("refused (XMR-24, XMR-68): the lock address keys are not usable for scanning")]
    InvalidLockKeys,
    /// The scanner found the transaction structurally invalid.
    #[error("refused (XMR-64): the scanner rejected the transaction: {0}")]
    Malformed(&'static str),
    /// XMR-64, XMR-65, XMR-68: no output pays the primary lock address with
    /// a commitment that opens to its decrypted amount.
    #[error(
        "refused (XMR-64, XMR-65, XMR-68): no output of the transaction pays the lock address"
    )]
    NoOutputToLockAddress,
    /// XMR-66: outputs pay the lock address, but none with exactly the agreed amount.
    #[error("refused (XMR-66): the lock address received {largest_found} piconero, not exactly {expected}")]
    AmountMismatch {
        /// The agreed amount in piconero.
        expected: u64,
        /// The largest amount any matching output carries.
        largest_found: u64,
    },
    /// XMR-75: the output key already appeared in an earlier transaction to this address.
    #[error("refused (XMR-75): the lock output key already appeared in an earlier transaction")]
    DuplicateOutputKey,
}

impl MoneroLockRefusal {
    /// Whether the refusal is about the data a source served, not about the
    /// candidate transaction itself: an untrusted flag, undecodable bytes,
    /// bytes that hash to another identifier (XMR-63, XMR-114), or a block
    /// hard fork version the taker does not support (section 07 item 4).
    ///
    /// Such an answer is a faulty source. The check is repeated with another
    /// one; it does not end the happy path (XMR-69, XMR-78).
    #[must_use]
    pub const fn is_source_fault(&self) -> bool {
        matches!(
            self,
            Self::SourceUntrusted
                | Self::Undecodable
                | Self::IdentifierMismatch
                | Self::UnsupportedHardFork(_)
        )
    }
}

/// The transaction data as a daemon returns it (XMR-63, XMR-113).
#[derive(Clone, Copy, Debug)]
pub enum LockTransactionBytes<'a> {
    /// The full serialized transaction.
    Full(&'a [u8]),
    /// The pruned body with the hash of the prunable part, which may be
    /// taken from the daemon's answer: outputs, encrypted amounts and
    /// commitments are covered by the other two hashes (XMR-63).
    Pruned {
        /// The serialized pruned transaction.
        pruned: &'a [u8],
        /// The hash of the prunable part.
        prunable_hash: [u8; 32],
    },
}

/// A candidate and the facts about it, all supplied by the caller.
#[derive(Clone, Copy, Debug)]
pub struct LockEvidence<'a> {
    /// The candidate identifier `T` from a transfer proof or a scan (XMR-61, XMR-62).
    pub candidate_txid: [u8; 32],
    /// The transaction data fetched for `T`.
    pub transaction: LockTransactionBytes<'a>,
    /// Whether the daemon flagged its answer as untrusted (XMR-114).
    pub source_flagged_untrusted: bool,
    /// Hard fork version of the containing block, when the transaction is
    /// mined and the version is known (XMR-116).
    pub block_hardfork_version: Option<u8>,
    /// Output keys already seen in earlier transactions scanned for the lock
    /// address (XMR-75).
    pub earlier_output_keys: &'a [[u8; 32]],
}

/// A lock transaction that passed every check, with the output to sweep
/// identified by transaction and index (XMR-75).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VerifiedLock {
    /// The transaction identifier, recomputed from the data (XMR-63).
    pub txid: [u8; 32],
    /// Index of the lock output within the transaction (XMR-58, XMR-75).
    pub output_index: u64,
    /// The one-time key of the lock output (XMR-64, XMR-75).
    pub output_key: [u8; 32],
    /// The amount of the lock output: exactly the agreed amount (XMR-66).
    pub amount: u64,
    /// The largest output of the same transaction that pays the Hermes
    /// address, if any (XMR-76, FSM-88).
    pub hermes_funding: Option<u64>,
}

/// Confirmations of a Monero transaction: `t - h + 1` for a transaction in
/// block index `h` seen from top block index `t`, never less than 1 once
/// mined, and 0 in the pool or when unknown (XMR-71).
#[must_use]
pub const fn confirmations(top_block_index: u64, included_in_block: Option<u64>) -> u64 {
    match included_in_block {
        None => 0,
        Some(block) => {
            if top_block_index < block {
                1
            } else {
                (top_block_index - block).saturating_add(1)
            }
        }
    }
}

/// Parses the candidate and recomputes its identifier (XMR-63).
fn parse(
    bytes: &LockTransactionBytes<'_>,
) -> Result<([u8; 32], Transaction<Pruned>), MoneroLockRefusal> {
    let undecodable = MoneroLockRefusal::Undecodable;
    match *bytes {
        LockTransactionBytes::Full(raw) => {
            if raw.len() > MAX_TRANSACTION_BYTES {
                return Err(undecodable);
            }
            let mut reader = raw;
            let tx = Transaction::<NotPruned>::read(&mut reader).map_err(|_| undecodable)?;
            if !reader.is_empty() {
                return Err(undecodable);
            }
            Ok((tx.hash(), tx.into()))
        }
        LockTransactionBytes::Pruned {
            pruned,
            prunable_hash,
        } => {
            if pruned.len() > MAX_TRANSACTION_BYTES {
                return Err(undecodable);
            }
            let mut reader = pruned;
            let tx = Transaction::<Pruned>::read(&mut reader).map_err(|_| undecodable)?;
            if !reader.is_empty() {
                return Err(undecodable);
            }
            // A version 1 transaction has no such identifier; it is refused as not version 2.
            let hash = tx
                .hash_with_prunable_hash(prunable_hash)
                .ok_or(MoneroLockRefusal::NotVersion2)?;
            Ok((hash, tx))
        }
    }
}

/// Scans one transaction for outputs to the primary address of a view pair
/// (XMR-64, XMR-65, XMR-68). Outputs with an additional timelock are dropped
/// (XMR-67).
///
/// The vendored scanner works on blocks, so the transaction is wrapped in a
/// block that contains nothing else: an empty miner transaction and this one.
fn scan(
    spend: &[u8; 32],
    view: &MoneroViewKey,
    txid: [u8; 32],
    tx: &Transaction<Pruned>,
    hardfork_version: u8,
) -> Result<Vec<WalletOutput>, MoneroLockRefusal> {
    let spend = CompressedPoint::from(*spend)
        .decompress()
        .ok_or(MoneroLockRefusal::InvalidLockKeys)?;
    let view_bytes = view.to_bytes();
    let view =
        Scalar::read(&mut view_bytes.as_slice()).map_err(|_| MoneroLockRefusal::InvalidLockKeys)?;
    // The view pair refuses a spend key with a torsion component (XMR-68).
    let pair = ViewPair::new(spend, Zeroizing::new(view))
        .map_err(|_| MoneroLockRefusal::InvalidLockKeys)?;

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
    let block = Block::new(header, miner_transaction, vec![txid]).ok_or(
        MoneroLockRefusal::Malformed("could not wrap the transaction for scanning"),
    )?;
    let scannable = ScannableBlock {
        block,
        transactions: vec![tx.clone()],
        output_index_for_first_ringct_output: Some(0),
    };
    // Only the primary spend key is registered: subaddress outputs do not match (XMR-68).
    let found = Scanner::new(pair)
        .scan(scannable)
        .map_err(|error| match error {
            ScanError::UnsupportedProtocol(version) => {
                MoneroLockRefusal::UnsupportedHardFork(version)
            }
            ScanError::InvalidScannableBlock(reason) => MoneroLockRefusal::Malformed(reason),
        })?;
    // XMR-64, section 07 item 13: an output whose one-time key is the
    // identity is skipped. The vendored scanner has no such skip. Such an
    // output cannot be aimed at the joint key without `s_b`, so this is
    // defense in depth, not a reachable path.
    Ok(found
        .not_additionally_locked()
        .into_iter()
        .filter(|output| !is_identity(&output.key().compress().to_bytes()))
        .collect())
}

/// Whether a compressed Ed25519 point is the identity (XMR-64).
fn is_identity(compressed: &[u8; 32]) -> bool {
    *compressed == IDENTITY_POINT
}

/// Why control of a lock output could not be shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum ControlRefusal {
    /// The transaction data did not pass the checks of [`verify_lock`].
    #[error(transparent)]
    Lock(#[from] MoneroLockRefusal),
    /// XMR-75: the transaction has no output to the lock address at the
    /// verified index with the verified key.
    #[error("refused (XMR-75): the transaction does not hold the verified lock output")]
    OutputNotFound,
    /// XMR-80, XMR-83: the one-time secret derived from the spend key does
    /// not open the output key.
    #[error("refused (XMR-83): the spend key does not control the lock output")]
    KeyMismatch,
}

/// Shows that the full spend key `s` controls the verified lock output
/// (XMR-80, XMR-83): the one-time secret `x = s + H_s(8 v R || i)` must
/// satisfy `x * G = P`, the output's key. This is the check a sweep relies
/// on, made without building a transaction.
///
/// `evidence` is the lock transaction as fetched again; it is parsed and
/// scanned exactly as in [`verify_lock`].
pub fn check_output_control(
    joint: &JointMoneroKeys,
    spend_key: &MoneroSpendKey,
    verified: &VerifiedLock,
    evidence: &LockEvidence<'_>,
) -> Result<(), ControlRefusal> {
    let hardfork_version = evidence
        .block_hardfork_version
        .unwrap_or(MAX_HARDFORK_VERSION);
    let (txid, tx) = parse(&evidence.transaction)?;
    if txid != verified.txid || txid != evidence.candidate_txid {
        return Err(MoneroLockRefusal::IdentifierMismatch.into());
    }
    let outputs = scan(
        joint.spend_public(),
        joint.view_private(),
        txid,
        &tx,
        hardfork_version,
    )?;
    let output = outputs
        .iter()
        .find(|output| {
            output.index_in_transaction() == verified.output_index
                && output.key().compress().to_bytes() == verified.output_key
        })
        .ok_or(ControlRefusal::OutputNotFound)?;
    let mut offset = Vec::with_capacity(32);
    output
        .key_offset()
        .write(&mut offset)
        .map_err(|_| ControlRefusal::OutputNotFound)?;
    let offset = <[u8; 32]>::try_from(offset.as_slice())
        .ok()
        .and_then(EdScalar::from_canonical_bytes)
        .ok_or(ControlRefusal::OutputNotFound)?;
    let spend = EdScalar::from_canonical_bytes(*spend_key.to_le_bytes())
        .ok_or(ControlRefusal::KeyMismatch)?;
    let one_time = Zeroizing::new(spend + offset);
    if (&*one_time * &ED25519_BASEPOINT_TABLE)
        .compress()
        .to_bytes()
        == verified.output_key
    {
        Ok(())
    } else {
        Err(ControlRefusal::KeyMismatch)
    }
}

/// Verifies a candidate lock transaction against the joint keys and the
/// agreed amount (XMR-63 to XMR-68, XMR-75), and reads the Hermes funding
/// from the same transaction (XMR-76).
///
/// The candidate is valid if and only if the data hashes to the candidate
/// identifier, the transaction is version 2 with no unlock time, and at least
/// one output to the primary lock address opens its commitment to exactly
/// `expected_amount` piconero. Additional matching outputs are ignored
/// (XMR-66).
pub fn verify_lock(
    joint: &JointMoneroKeys,
    taker_share: &MoneroPublicShare,
    expected_amount: u64,
    evidence: &LockEvidence<'_>,
) -> Result<VerifiedLock, MoneroLockRefusal> {
    if evidence.source_flagged_untrusted {
        return Err(MoneroLockRefusal::SourceUntrusted);
    }
    let hardfork_version = evidence
        .block_hardfork_version
        .unwrap_or(MAX_HARDFORK_VERSION);
    if hardfork_version > MAX_HARDFORK_VERSION {
        return Err(MoneroLockRefusal::UnsupportedHardFork(hardfork_version));
    }
    let (txid, tx) = parse(&evidence.transaction)?;
    if txid != evidence.candidate_txid {
        return Err(MoneroLockRefusal::IdentifierMismatch);
    }
    let Transaction::V2 { prefix, proofs } = &tx else {
        return Err(MoneroLockRefusal::NotVersion2);
    };
    match proofs {
        Some(proofs) if proofs.rct_type == RctType::ClsagBulletproofPlus => {}
        _ => return Err(MoneroLockRefusal::UnsupportedRingCtType),
    }
    if prefix.additional_timelock != Timelock::None {
        return Err(MoneroLockRefusal::UnlockTime);
    }

    let outputs = scan(
        joint.spend_public(),
        joint.view_private(),
        txid,
        &tx,
        hardfork_version,
    )?;
    let largest_found = outputs
        .iter()
        .map(|output| output.commitment().amount)
        .max();
    let Some(largest_found) = largest_found else {
        return Err(MoneroLockRefusal::NoOutputToLockAddress);
    };
    let lock = outputs
        .iter()
        .find(|output| output.commitment().amount == expected_amount)
        .ok_or(MoneroLockRefusal::AmountMismatch {
            expected: expected_amount,
            largest_found,
        })?;
    let output_key = lock.key().compress().to_bytes();
    if evidence.earlier_output_keys.contains(&output_key) {
        return Err(MoneroLockRefusal::DuplicateOutputKey);
    }

    // XMR-76, FSM-88: the same transaction, scanned with the Hermes view pair.
    let hermes_funding = scan(
        &taker_share.to_bytes(),
        joint.view_private(),
        txid,
        &tx,
        hardfork_version,
    )?
    .iter()
    .map(|output| output.commitment().amount)
    .max();

    Ok(VerifiedLock {
        txid,
        output_index: lock.index_in_transaction(),
        output_key,
        amount: expected_amount,
        hermes_funding,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use std::{fs, path::PathBuf};

    use monero_wallet::ringct::EncryptedAmount;
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};
    use serde_json::Value;

    use super::*;
    use crate::keys::CrossCurveSecret;

    /// The scenarios of the capture in which the maker locked Monero.
    const LOCKED: [&str; 6] = [
        "happy_path",
        "refund_full",
        "punish",
        "partial_refund_reclaim",
        "partial_refund_withhold",
        "partial_refund_mercy",
    ];

    fn load(scenario: &str, relative: &str) -> Value {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/vectors")
            .join(scenario)
            .join(relative);
        serde_json::from_str(&fs::read_to_string(&path).expect("vector file")).expect("JSON")
    }

    fn hex(text: &str) -> Vec<u8> {
        (0..text.len() / 2)
            .map(|index| {
                u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).expect("hex digit")
            })
            .collect()
    }

    fn hex32(text: &str) -> [u8; 32] {
        hex(text).try_into().expect("32 bytes")
    }

    /// One captured lock transaction with the keys of its swap.
    pub(crate) struct CapturedLock {
        pub joint: JointMoneroKeys,
        pub taker_share: MoneroPublicShare,
        pub maker_secret: CrossCurveSecret,
        pub taker_secret: CrossCurveSecret,
        pub amount: u64,
        pub txid: [u8; 32],
        pub raw: Vec<u8>,
        pub prunable_hash: [u8; 32],
    }

    pub(crate) fn captured(scenario: &str) -> CapturedLock {
        let secrets = load(scenario, "crypto/setup_secrets_and_fees.json");
        let of = |kind: &str| {
            secrets
                .as_array()
                .expect("array")
                .iter()
                .find(|entry| entry["kind"] == kind)
                .expect("present")
                .clone()
        };
        let (maker, taker) = (of("maker_secrets"), of("taker_secrets"));
        let field = |entry: &Value, key: &str| hex32(entry[key].as_str().expect("text"));
        let maker_share =
            CrossCurveSecret::from_le_bytes(field(&maker, "s_a_le")).expect("in range");
        let taker_share =
            CrossCurveSecret::from_le_bytes(field(&taker, "s_b_le")).expect("in range");
        let joint = JointMoneroKeys::combine(
            &maker_share.public_ed25519(),
            &taker_share.public_ed25519(),
            &MoneroViewKey::from_canonical_bytes(field(&maker, "v_a")).expect("canonical"),
            &MoneroViewKey::from_canonical_bytes(field(&taker, "v_b")).expect("canonical"),
        )
        .expect("valid");
        let monero = load(scenario, "monero/transactions.json");
        let lock = &monero["lock"][0];
        CapturedLock {
            joint,
            taker_share: taker_share.public_ed25519(),
            maker_secret: maker_share.clone(),
            taker_secret: taker_share.clone(),
            amount: maker["xmr_pico"]
                .as_str()
                .expect("text")
                .parse()
                .expect("number"),
            txid: hex32(lock["txid"].as_str().expect("text")),
            raw: hex(lock["node_view"]["as_hex"].as_str().expect("text")),
            prunable_hash: hex32(lock["node_view"]["prunable_hash"].as_str().expect("text")),
        }
    }

    fn evidence<'a>(lock: &'a CapturedLock, raw: &'a [u8]) -> LockEvidence<'a> {
        LockEvidence {
            candidate_txid: lock.txid,
            transaction: LockTransactionBytes::Full(raw),
            source_flagged_untrusted: false,
            block_hardfork_version: Some(16),
            earlier_output_keys: &[],
        }
    }

    fn verify(
        lock: &CapturedLock,
        evidence: &LockEvidence<'_>,
    ) -> Result<VerifiedLock, MoneroLockRefusal> {
        verify_lock(&lock.joint, &lock.taker_share, lock.amount, evidence)
    }

    /// Re-serializes a captured transaction after an edit and returns the new
    /// bytes with their identifier.
    fn edited(
        lock: &CapturedLock,
        edit: impl FnOnce(&mut Transaction<NotPruned>),
    ) -> (Vec<u8>, [u8; 32]) {
        let mut tx = Transaction::<NotPruned>::read(&mut lock.raw.as_slice()).expect("decodes");
        edit(&mut tx);
        (tx.serialize(), tx.hash())
    }

    #[test]
    fn the_joint_spend_key_controls_the_captured_lock_outputs() {
        // XMR-80, XMR-83: with both shares the one-time secret opens the
        // output key of every captured lock; with a wrong share it does not.
        use crate::keys::{MakerSpendShare, MoneroSpendKey};
        for scenario in LOCKED {
            let lock = captured(scenario);
            let verified = verify(&lock, &evidence(&lock, &lock.raw)).expect("verifies");
            let maker = MakerSpendShare::from_revealed_ed25519(
                &lock.maker_secret.to_le_bytes(),
                &lock.maker_secret.public_ed25519(),
            )
            .expect("the maker's share");
            let spend = MoneroSpendKey::combine(&maker, &lock.taker_secret, &lock.joint)
                .expect("the joint key");
            check_output_control(&lock.joint, &spend, &verified, &evidence(&lock, &lock.raw))
                .unwrap_or_else(|refusal| panic!("{scenario}: {refusal}"));

            // Another output of the same transaction is not the lock output.
            let other = VerifiedLock {
                output_index: (verified.output_index + 1) % 3,
                ..verified
            };
            assert_eq!(
                check_output_control(&lock.joint, &spend, &other, &evidence(&lock, &lock.raw)),
                Err(ControlRefusal::OutputNotFound),
                "{scenario}"
            );
            // Another transaction identifier.
            let elsewhere = VerifiedLock {
                txid: [9; 32],
                ..verified
            };
            assert_eq!(
                check_output_control(&lock.joint, &spend, &elsewhere, &evidence(&lock, &lock.raw)),
                Err(ControlRefusal::Lock(MoneroLockRefusal::IdentifierMismatch)),
                "{scenario}"
            );
        }
        // A spend key that is not the joint one: the taker's share alone,
        // presented as if it were the whole key of another swap's address.
        let (first, second) = (captured(LOCKED[0]), captured(LOCKED[1]));
        let verified = verify(&first, &evidence(&first, &first.raw)).expect("verifies");
        let maker = MakerSpendShare::from_revealed_ed25519(
            &second.maker_secret.to_le_bytes(),
            &second.maker_secret.public_ed25519(),
        )
        .expect("the maker's share");
        let wrong = MoneroSpendKey::combine(&maker, &second.taker_secret, &second.joint)
            .expect("the joint key of another swap");
        assert_eq!(
            check_output_control(
                &first.joint,
                &wrong,
                &verified,
                &evidence(&first, &first.raw)
            ),
            Err(ControlRefusal::KeyMismatch)
        );
    }

    #[test]
    fn maker_draft_matches_stock_proof_and_wire_fee() {
        let lock = captured("happy_path");
        let source = load("happy_path", "monero/transactions.json");
        let key = hex32(
            source["lock"][0]["tx_key_for_lock_address"]
                .as_str()
                .unwrap(),
        );
        let (
            _,
            Transaction::V2 {
                proofs: Some(proofs),
                ..
            },
        ) = parse(&LockTransactionBytes::Full(&lock.raw)).unwrap()
        else {
            panic!("missing stock payment");
        };
        let fee = proofs.base.fee;
        check_maker_draft(&lock.raw, &lock.txid, &key, fee).unwrap();
        assert!(check_maker_draft(&lock.raw, &lock.txid, &[0; 32], fee).is_err());
        assert!(check_maker_draft(&lock.raw, &lock.txid, &key, fee + 1).is_err());
    }

    #[test]
    fn captured_lock_transactions_verify() {
        // VEC-17, XMR-58, XMR-63 to XMR-67, XMR-76.
        for scenario in LOCKED {
            let lock = captured(scenario);
            let verified = verify(&lock, &evidence(&lock, &lock.raw))
                .unwrap_or_else(|refusal| panic!("{scenario}: {refusal}"));
            assert_eq!(verified.txid, lock.txid, "{scenario}");
            assert_eq!(verified.amount, lock.amount, "{scenario}");
            // VEC-17: three outputs; the lock output is not at a fixed index (XMR-58).
            let tx = Transaction::<NotPruned>::read(&mut lock.raw.as_slice()).expect("decodes");
            assert_eq!(tx.prefix().outputs.len(), 3, "{scenario}");
            let index = usize::try_from(verified.output_index).expect("small");
            assert_eq!(
                tx.prefix().outputs[index].key.to_bytes(),
                verified.output_key,
                "{scenario}"
            );
            // FSM-86, FSM-88: the Hermes output is found and is above the usable
            // threshold. The capture funded it with 0.02 XMR, not the 0.0001 XMR
            // default of FSM-86; the amount is operator-configurable.
            assert_eq!(verified.hermes_funding, Some(20_000_000_000), "{scenario}");
            assert!(
                verified.hermes_funding.expect("funded")
                    > crate::params::HERMES_MIN_FUNDING_EXCLUSIVE_PICONERO
            );

            // XMR-63: the pruned body with the daemon's prunable hash gives the same verdict.
            let (pruned, _) = tx.pruned_with_prunable();
            let pruned = pruned.serialize();
            let from_pruned = verify(
                &lock,
                &LockEvidence {
                    transaction: LockTransactionBytes::Pruned {
                        pruned: &pruned,
                        prunable_hash: lock.prunable_hash,
                    },
                    ..evidence(&lock, &lock.raw)
                },
            )
            .unwrap_or_else(|refusal| panic!("{scenario}: pruned: {refusal}"));
            assert_eq!(from_pruned, verified, "{scenario}");
            // A pool transaction has no block yet; the verdict is the same.
            let in_pool = LockEvidence {
                block_hardfork_version: None,
                ..evidence(&lock, &lock.raw)
            };
            assert_eq!(verify(&lock, &in_pool), Ok(verified), "{scenario}");
        }
    }

    #[test]
    fn identifier_must_match_the_data() {
        // XMR-63.
        let lock = captured("happy_path");
        let other = captured("punish");
        // Another swap's transaction served for this candidate.
        assert_eq!(
            verify(&lock, &evidence(&lock, &other.raw)).unwrap_err(),
            MoneroLockRefusal::IdentifierMismatch
        );
        // A wrong prunable hash changes the identifier of a pruned body.
        let tx = Transaction::<NotPruned>::read(&mut lock.raw.as_slice()).expect("decodes");
        let pruned = tx.pruned_with_prunable().0.serialize();
        let wrong_hash = LockEvidence {
            transaction: LockTransactionBytes::Pruned {
                pruned: &pruned,
                prunable_hash: [7; 32],
            },
            ..evidence(&lock, &lock.raw)
        };
        assert_eq!(
            verify(&lock, &wrong_hash).unwrap_err(),
            MoneroLockRefusal::IdentifierMismatch
        );
        // One flipped byte in the extra field.
        let (raw, _) = edited(&lock, |tx| {
            let extra = &mut tx.prefix_mut().extra;
            let last = extra.len() - 1;
            extra[last] ^= 1;
        });
        assert_eq!(
            verify(&lock, &evidence(&lock, &raw)).unwrap_err(),
            MoneroLockRefusal::IdentifierMismatch
        );
    }

    #[test]
    fn amount_must_be_exact() {
        // XMR-66: equality, not "at least".
        let lock = captured("refund_full");
        for expected in [lock.amount - 1, lock.amount + 1, 1] {
            assert_eq!(
                verify_lock(
                    &lock.joint,
                    &lock.taker_share,
                    expected,
                    &evidence(&lock, &lock.raw)
                )
                .unwrap_err(),
                MoneroLockRefusal::AmountMismatch {
                    expected,
                    largest_found: lock.amount
                }
            );
        }
    }

    #[test]
    fn only_the_swap_keys_match() {
        // XMR-64: another swap's keys find nothing in this transaction.
        let lock = captured("happy_path");
        let other = captured("punish");
        assert_eq!(
            verify_lock(
                &other.joint,
                &other.taker_share,
                lock.amount,
                &evidence(&lock, &lock.raw)
            )
            .unwrap_err(),
            MoneroLockRefusal::NoOutputToLockAddress
        );
        // XMR-27, XMR-76: the Hermes output pays `S_b` alone; with another share
        // nothing is found, and the lock verdict is unaffected.
        let verified = verify_lock(
            &lock.joint,
            &other.taker_share,
            lock.amount,
            &evidence(&lock, &lock.raw),
        )
        .expect("the lock itself is valid");
        assert_eq!(verified.hermes_funding, None);
    }

    #[test]
    fn unlock_time_is_refused() {
        // XMR-67: a non-zero unlock time, by block and by time.
        let lock = captured("partial_refund_reclaim");
        for timelock in [Timelock::Block(1_000), Timelock::Time(1_900_000_000)] {
            let (raw, txid) = edited(&lock, |tx| tx.prefix_mut().additional_timelock = timelock);
            let evidence = LockEvidence {
                candidate_txid: txid,
                ..evidence(&lock, &raw)
            };
            assert_eq!(
                verify(&lock, &evidence).unwrap_err(),
                MoneroLockRefusal::UnlockTime
            );
        }
    }

    #[test]
    fn lying_encrypted_amount_is_ignored() {
        // XMR-65: an encrypted amount is not checked by consensus; the commitment is.
        let lock = captured("partial_refund_withhold");
        let verified = verify(&lock, &evidence(&lock, &lock.raw)).expect("valid");
        let index = usize::try_from(verified.output_index).expect("small");
        let (raw, txid) = edited(&lock, |tx| {
            let Transaction::V2 {
                proofs: Some(proofs),
                ..
            } = tx
            else {
                panic!("RingCT expected")
            };
            let EncryptedAmount::Compact { amount } = &mut proofs.base.encrypted_amounts[index]
            else {
                panic!("compact amount expected");
            };
            amount[0] ^= 1;
        });
        let evidence = LockEvidence {
            candidate_txid: txid,
            ..evidence(&lock, &raw)
        };
        assert_eq!(
            verify(&lock, &evidence).unwrap_err(),
            MoneroLockRefusal::NoOutputToLockAddress
        );
    }

    #[test]
    fn wrong_view_tag_or_output_key_does_not_match() {
        // XMR-64 steps 2 and 4.
        let lock = captured("partial_refund_mercy");
        let verified = verify(&lock, &evidence(&lock, &lock.raw)).expect("valid");
        let index = usize::try_from(verified.output_index).expect("small");
        let (raw, txid) = edited(&lock, |tx| {
            let tag = tx.prefix_mut().outputs[index]
                .view_tag
                .as_mut()
                .expect("view tag present");
            *tag = tag.wrapping_add(1);
        });
        let with_tag = LockEvidence {
            candidate_txid: txid,
            ..evidence(&lock, &raw)
        };
        assert_eq!(
            verify(&lock, &with_tag).unwrap_err(),
            MoneroLockRefusal::NoOutputToLockAddress
        );

        // Swapping the lock output's key with another output's key breaks the derivation.
        let other = (index + 1) % 3;
        let (raw, txid) = edited(&lock, |tx| {
            let outputs = &mut tx.prefix_mut().outputs;
            let key = outputs[index].key;
            outputs[index].key = outputs[other].key;
            outputs[other].key = key;
        });
        let swapped = LockEvidence {
            candidate_txid: txid,
            ..evidence(&lock, &raw)
        };
        assert_eq!(
            verify(&lock, &swapped).unwrap_err(),
            MoneroLockRefusal::NoOutputToLockAddress
        );
    }

    #[test]
    fn duplicate_output_key_is_refused() {
        // XMR-75.
        let lock = captured("happy_path");
        let verified = verify(&lock, &evidence(&lock, &lock.raw)).expect("valid");
        let seen = [[1u8; 32], verified.output_key];
        let evidence = LockEvidence {
            earlier_output_keys: &seen,
            ..evidence(&lock, &lock.raw)
        };
        assert_eq!(
            verify(&lock, &evidence).unwrap_err(),
            MoneroLockRefusal::DuplicateOutputKey
        );
        // Keys of other outputs do not trigger it.
        let unrelated = [[1u8; 32], [2u8; 32]];
        let evidence = LockEvidence {
            earlier_output_keys: &unrelated,
            ..self::evidence(&lock, &lock.raw)
        };
        assert_eq!(verify(&lock, &evidence), Ok(verified));
    }

    #[test]
    fn source_and_protocol_facts() {
        let lock = captured("happy_path");
        // XMR-114.
        let untrusted = LockEvidence {
            source_flagged_untrusted: true,
            ..evidence(&lock, &lock.raw)
        };
        assert_eq!(
            verify(&lock, &untrusted).unwrap_err(),
            MoneroLockRefusal::SourceUntrusted
        );
        // XMR-116.
        let future = LockEvidence {
            block_hardfork_version: Some(17),
            ..evidence(&lock, &lock.raw)
        };
        assert_eq!(
            verify(&lock, &future).unwrap_err(),
            MoneroLockRefusal::UnsupportedHardFork(17)
        );
        // Section 07 item 4: the version is the daemon's claim, so this
        // sends the check to another source and is no verdict.
        assert!(MoneroLockRefusal::UnsupportedHardFork(17).is_source_fault());
        // XMR-64: a version 1 transaction.
        let v1 = Transaction::<NotPruned>::V1 {
            prefix: TransactionPrefix {
                additional_timelock: Timelock::None,
                inputs: vec![Input::Gen(5)],
                outputs: Vec::new(),
                extra: Vec::new(),
            },
            signatures: Vec::new(),
        };
        let raw = v1.serialize();
        let evidence = LockEvidence {
            candidate_txid: v1.hash(),
            ..evidence(&lock, &raw)
        };
        assert_eq!(
            verify(&lock, &evidence).unwrap_err(),
            MoneroLockRefusal::NotVersion2
        );
        // XMR-116: a version 2 transaction without RingCT proofs (a miner transaction).
        let miner = Transaction::<NotPruned>::V2 {
            prefix: TransactionPrefix {
                additional_timelock: Timelock::None,
                inputs: vec![Input::Gen(5)],
                outputs: Vec::new(),
                extra: Vec::new(),
            },
            proofs: None,
        };
        let raw = miner.serialize();
        let evidence = LockEvidence {
            candidate_txid: miner.hash(),
            ..self::evidence(&lock, &raw)
        };
        assert_eq!(
            verify(&lock, &evidence).unwrap_err(),
            MoneroLockRefusal::UnsupportedRingCtType
        );
    }

    #[test]
    fn hostile_bytes_are_refused_without_panicking() {
        let lock = captured("happy_path");
        for cut in [0, 1, 2, 10, 100, lock.raw.len() / 2, lock.raw.len() - 1] {
            assert_eq!(
                verify(&lock, &evidence(&lock, &lock.raw[..cut])).unwrap_err(),
                MoneroLockRefusal::Undecodable,
                "cut at {cut}"
            );
        }
        let mut trailing = lock.raw.clone();
        trailing.push(0);
        assert_eq!(
            verify(&lock, &evidence(&lock, &trailing)).unwrap_err(),
            MoneroLockRefusal::Undecodable
        );
        let huge = vec![2u8; MAX_TRANSACTION_BYTES + 1];
        assert_eq!(
            verify(&lock, &evidence(&lock, &huge)).unwrap_err(),
            MoneroLockRefusal::Undecodable
        );

        let mut rng = ChaCha20Rng::from_seed([0x4d; 32]);
        for _ in 0..400 {
            let mut corrupted = lock.raw.clone();
            for _ in 0..=(rng.next_u32() % 3) {
                let index = usize::try_from(rng.next_u32()).expect("fits") % corrupted.len();
                corrupted[index] ^= 1 << (rng.next_u32() % 8);
            }
            // Any corruption changes the identifier or breaks decoding; nothing verifies.
            assert!(verify(&lock, &evidence(&lock, &corrupted)).is_err());
            let mut noise = vec![0u8; usize::try_from(rng.next_u32() % 300).expect("small")];
            rng.fill_bytes(&mut noise);
            assert!(verify(&lock, &evidence(&lock, &noise)).is_err());
        }
    }

    #[test]
    fn confirmation_counting() {
        // XMR-71.
        assert_eq!(confirmations(100, None), 0);
        assert_eq!(confirmations(100, Some(100)), 1);
        assert_eq!(confirmations(109, Some(100)), 10);
        assert_eq!(confirmations(99, Some(100)), 1);
        assert_eq!(confirmations(u64::MAX, Some(0)), u64::MAX);
    }

    #[test]
    fn a_swap_starts_only_on_a_supported_network() {
        // Section 07 item 5, XMR-116: checked before `Commit`.
        check_network_supported(16, false).expect("the current network");
        for found in [0, 15, 17, u8::MAX] {
            assert_eq!(
                check_network_supported(found, false).unwrap_err(),
                MoneroNetworkRefusal::UnsupportedHardFork { found }
            );
        }
        // XMR-114: an untrusted answer is no evidence, whatever it says.
        assert_eq!(
            check_network_supported(16, true).unwrap_err(),
            MoneroNetworkRefusal::SourceUntrusted
        );
    }

    #[test]
    fn the_identity_is_recognized_in_compressed_form() {
        // XMR-64, section 07 item 13.
        let identity = sigma_fun::ed25519::curve25519_dalek::edwards::EdwardsPoint::default()
            .compress()
            .to_bytes();
        assert!(is_identity(&identity));
        let base = ED25519_BASEPOINT_TABLE.basepoint().compress().to_bytes();
        assert!(!is_identity(&base));
        assert!(!is_identity(&[0; 32]));
    }
}
