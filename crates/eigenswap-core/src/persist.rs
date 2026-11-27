//! Versioned byte encodings of the swap record and of a state log entry
//! (FSM-8 to FSM-11, SET-73, XMR-18).
//!
//! This is Smirk's own format; nothing in it is visible to a maker and it is
//! not the upstream on-disk format (FSM-11). It reuses the bounded CBOR
//! reader of [`crate::wire::cbor`] and adds nothing else. The crate still
//! performs no I/O: these functions turn values into bytes and back, and the
//! caller stores them.
//!
//! Both encodings contain wallet secrets (`b`, `s_b`, the joint view key,
//! and `s_a` once known; XMR-20). The caller MUST encrypt them at rest. The
//! encoders return zeroizing buffers.
//!
//! Decoding is validating, not just parsing. A record is rebuilt through
//! the same constructor as at setup, which completes every transaction the
//! taker may need (FSM-9: "written and read back"); a state entry is checked
//! against the record it belongs to. A damaged or foreign entry is refused
//! when it is loaded, not when the refund is due.

use zeroize::Zeroizing;

use crate::{
    bitcoin::{
        fees::FeeSchedule,
        tx::{OutPoint, Transaction, TxDecodeError, Txid},
    },
    crypto::{adaptor::EncryptedSignature, ecdsa::Signature},
    keys::{
        BitcoinSecretKey, CrossCurveSecret, MakerSpendShare, MoneroPublicShare, MoneroViewKey,
        PeerIdentity, SecpPublicKey, SwapId,
    },
    machine::{
        MakerEndpoint, MoneroLockRef, Progress, RecordParts, RecordRefusal, State, SwapRecord,
    },
    monero::VerifiedLock,
    params::{NetworkProfile, SwapNetwork},
    setup::RefundSignatures,
    wire::cbor::{required, set_once, Decoder, Encoder, WireError},
};

/// Version of the record encoding this crate writes and reads.
pub const RECORD_VERSION: u64 = 2;
/// Version of the state entry encoding this crate writes and reads.
pub const STATE_VERSION: u64 = 3;

const RECORD_KIND: &str = "smirk-eigenswap-record";
const STATE_KIND: &str = "smirk-eigenswap-state";

/// Largest encoded record or state entry accepted. A record is a few
/// kilobytes; a state entry with a Monero sweep is well below this.
const MAX_ENCODED_BYTES: usize = 2 * 1024 * 1024;

/// A refusal to load stored bytes. Explicit for every malformed input.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum PersistError {
    /// The bytes are not what this codec wrote: truncated, mistyped or out of range.
    #[error("stored swap data refused: {0}")]
    Decode(#[from] WireError),
    /// The bytes are a different kind of entry than the one asked for.
    #[error("stored swap data refused: this is not a {expected} entry")]
    WrongKind {
        /// The kind the caller asked for.
        expected: &'static str,
    },
    /// The entry was written by a format version this build does not know.
    /// It is never guessed at: an unknown version needs a migration.
    #[error("stored swap data refused: format version {found} is not supported (this build reads version {supported})")]
    UnsupportedVersion {
        /// The version in the entry.
        found: u64,
        /// The version this build reads.
        supported: u64,
    },
    /// The network name is not one of the three profiles (SET-88).
    #[error("stored swap data refused: unknown network profile")]
    UnknownNetwork,
    /// The state name is not one this build knows (FSM-12).
    #[error("stored swap data refused: unknown state name")]
    UnknownState,
    /// The stored lock transaction does not decode (BTC-34).
    #[error("stored swap data refused: {0}")]
    Transaction(#[from] TxDecodeError),
    /// The stored fields do not form a usable record (FSM-9, BTC-18).
    #[error("stored swap data refused: {0}")]
    Record(#[from] RecordRefusal),
    /// The state entry does not belong to the record it was loaded with.
    #[error("stored swap data refused: {0}")]
    Inconsistent(&'static str),
}

// A decode failure of a key, signature or share is a decode failure.
impl From<crate::keys::KeyError> for PersistError {
    fn from(error: crate::keys::KeyError) -> Self {
        Self::Decode(error.into())
    }
}
impl From<crate::crypto::ecdsa::SignatureError> for PersistError {
    fn from(error: crate::crypto::ecdsa::SignatureError) -> Self {
        Self::Decode(error.into())
    }
}
impl From<crate::crypto::adaptor::AdaptorError> for PersistError {
    fn from(error: crate::crypto::adaptor::AdaptorError) -> Self {
        Self::Decode(error.into())
    }
}

const fn network_name(network: SwapNetwork) -> &'static str {
    match network {
        SwapNetwork::Mainnet => "mainnet",
        SwapNetwork::Testnet => "testnet",
        SwapNetwork::Regtest => "regtest",
    }
}

fn network_from_name(name: &str) -> Result<SwapNetwork, PersistError> {
    [
        SwapNetwork::Mainnet,
        SwapNetwork::Testnet,
        SwapNetwork::Regtest,
    ]
    .into_iter()
    .find(|network| network_name(*network) == name)
    .ok_or(PersistError::UnknownNetwork)
}

/// Reads the envelope `[kind, version, ...]` and returns the element count.
fn open<'a>(
    bytes: &'a [u8],
    kind: &'static str,
    version: u64,
) -> Result<(Decoder<'a>, usize), PersistError> {
    if bytes.len() > MAX_ENCODED_BYTES {
        return Err(WireError::TooLarge {
            what: "stored swap entry",
            actual: bytes.len(),
            limit: MAX_ENCODED_BYTES,
        }
        .into());
    }
    let mut decoder = Decoder::new(bytes);
    let elements = decoder.array()?;
    if decoder.text()? != kind {
        return Err(PersistError::WrongKind { expected: kind });
    }
    let found = decoder.uint()?;
    if found != version {
        return Err(PersistError::UnsupportedVersion {
            found,
            supported: version,
        });
    }
    Ok((decoder, elements))
}

fn narrow(value: u64) -> Result<u32, PersistError> {
    u32::try_from(value)
        .map_err(|_| WireError::InvalidValue("stored value does not fit 32 bits").into())
}

// ---------------------------------------------------------------------------
// Record
// ---------------------------------------------------------------------------

/// Encodes a swap record (FSM-8, SET-73). The result contains `b`, `s_b`
/// and the joint view key: encrypt it at rest (XMR-20).
#[must_use]
pub fn encode_record(record: &SwapRecord) -> Zeroizing<Vec<u8>> {
    let parts = record.parts();
    let mut e = Encoder::new();
    e.array(3).text(RECORD_KIND).uint(RECORD_VERSION).map(30);
    e.text("swap_id").bytes(parts.swap_id.as_bytes());
    // RVW-16: who the maker is and how it was reached.
    e.text("maker_peer").bytes(parts.maker.peer().as_bytes());
    e.text("maker_address").text(parts.maker.address());
    e.text("provider").text(parts.maker.provider());
    e.text("network").text(network_name(parts.profile.network));
    e.text("cancel_timelock")
        .uint(u64::from(parts.profile.cancel_timelock));
    e.text("punish_timelock")
        .uint(u64::from(parts.profile.punish_timelock));
    e.text("reclaim_timelock")
        .uint(u64::from(parts.profile.reclaim_timelock));
    e.text("b")
        .bytes(parts.bitcoin_key.to_be_bytes().as_slice());
    e.text("s_b")
        .bytes(parts.spend_share.to_le_bytes().as_slice());
    e.text("A").bytes(&parts.maker_key.to_bytes());
    e.text("S_a_bitcoin")
        .bytes(&parts.maker_share_secp.to_bytes());
    e.text("S_a_monero")
        .bytes(&parts.maker_share_ed25519.to_bytes());
    e.text("v").bytes(parts.view_key.to_bytes().as_slice());
    e.text("lock_txid")
        .bytes(&parts.lock_outpoint.txid.to_consensus_bytes());
    e.text("lock_vout")
        .uint(u64::from(parts.lock_outpoint.vout));
    e.text("lock_amount").uint(parts.lock_amount);
    e.text("deposit").uint(parts.deposit);
    e.text("max_vsize").uint(parts.fees.max_vsize);
    e.text("base_fee").uint(parts.fees.base);
    e.text("redeem_fee").uint(parts.fees.redeem_fee);
    e.text("redeem_address").text(&parts.redeem_address);
    e.text("punish_address").text(&parts.punish_address);
    e.text("refund_address").text(&parts.refund_address);
    e.text("signed_lock").bytes(&parts.signed_lock.serialize());
    e.text("cancel_sig").bytes(&parts.cancel_sig.to_bytes());
    e.text("refund");
    match &parts.refund {
        RefundSignatures::Full { encsig } => {
            e.array(2).text("full").bytes(&encsig.to_bytes());
        }
        RefundSignatures::Partial {
            encsig,
            reclaim_sig,
        } => {
            e.array(3)
                .text("partial")
                .bytes(&encsig.to_bytes())
                .bytes(&reclaim_sig.to_bytes());
        }
    }
    e.text("xmr_amount").uint(parts.xmr_amount);
    e.text("monero_scan_start_height")
        .uint(parts.monero_scan_start_height);
    e.text("publish_deadline_secs")
        .uint(parts.publish_deadline_secs);
    Zeroizing::new(e.finish())
}

fn decode_refund(decoder: &mut Decoder<'_>) -> Result<RefundSignatures, PersistError> {
    let elements = decoder.array()?;
    let encsig = |decoder: &mut Decoder<'_>| -> Result<EncryptedSignature, PersistError> {
        Ok(EncryptedSignature::from_bytes(
            decoder.fixed_bytes::<162>("adaptor signature")?,
        )?)
    };
    match (decoder.text()?, elements) {
        ("full", 2) => Ok(RefundSignatures::Full {
            encsig: encsig(decoder)?,
        }),
        ("partial", 3) => Ok(RefundSignatures::Partial {
            encsig: encsig(decoder)?,
            reclaim_sig: Signature::from_bytes(decoder.fixed_bytes::<64>("signature")?)?,
        }),
        _ => Err(WireError::UnknownVariant("refund signatures").into()),
    }
}

/// Decodes and revalidates a swap record.
///
/// Refuses an unknown version. Rebuilds the transaction graph from the
/// stored values and completes cancel, refund, reclaim and the redeem
/// adaptor signature once, so that a record that loads is a record that can
/// refund (FSM-9, BTC-18).
pub fn decode_record(bytes: &[u8]) -> Result<SwapRecord, PersistError> {
    let (mut decoder, elements) = open(bytes, RECORD_KIND, RECORD_VERSION)?;
    if elements != 3 {
        return Err(WireError::WrongLength {
            what: "record entry",
            expected: 3,
            actual: elements,
        }
        .into());
    }
    // Each slot holds a decoded field or the first error met while decoding it.
    let mut failure: Option<PersistError> = None;
    let (mut swap_id, mut network, mut cancel, mut punish, mut reclaim) =
        (None, None, None, None, None);
    let (mut b, mut s_b, mut a, mut s_a_p, mut s_a_q, mut v) = (None, None, None, None, None, None);
    let (mut txid, mut vout, mut amount, mut deposit) = (None, None, None, None);
    let (mut max_vsize, mut base, mut redeem_fee) = (None, None, None);
    let (mut redeem, mut punish_address, mut refund_address) = (None, None, None);
    let (mut signed_lock, mut cancel_sig, mut refund) = (None, None, None);
    let (mut xmr, mut height, mut deadline) = (None, None, None);
    let (mut maker_peer, mut maker_address, mut provider) = (None, None, None);
    decoder
        .record(|key, d| {
            let mut fail = |error: PersistError| {
                failure.get_or_insert(error);
                WireError::InvalidValue("stored field is invalid")
            };
            match key {
                "swap_id" => set_once(
                    &mut swap_id,
                    d.fixed_bytes::<16>("swap identifier")?,
                    "swap_id",
                ),
                "maker_peer" => set_once(&mut maker_peer, d.bytes()?.to_vec(), "maker_peer"),
                "maker_address" => {
                    set_once(&mut maker_address, d.text()?.to_owned(), "maker_address")
                }
                "provider" => set_once(&mut provider, d.text()?.to_owned(), "provider"),
                "network" => set_once(&mut network, d.text()?.to_owned(), "network"),
                "cancel_timelock" => set_once(&mut cancel, d.uint()?, "cancel_timelock"),
                "punish_timelock" => set_once(&mut punish, d.uint()?, "punish_timelock"),
                "reclaim_timelock" => set_once(&mut reclaim, d.uint()?, "reclaim_timelock"),
                "b" => set_once(&mut b, Zeroizing::new(d.fixed_bytes::<32>("b")?), "b"),
                "s_b" => set_once(&mut s_b, Zeroizing::new(d.fixed_bytes::<32>("s_b")?), "s_b"),
                "A" => set_once(&mut a, d.fixed_bytes::<33>("A")?, "A"),
                "S_a_bitcoin" => set_once(
                    &mut s_a_p,
                    d.fixed_bytes::<33>("S_a_bitcoin")?,
                    "S_a_bitcoin",
                ),
                "S_a_monero" => {
                    set_once(&mut s_a_q, d.fixed_bytes::<32>("S_a_monero")?, "S_a_monero")
                }
                "v" => set_once(&mut v, Zeroizing::new(d.fixed_bytes::<32>("v")?), "v"),
                "lock_txid" => set_once(&mut txid, d.fixed_bytes::<32>("lock_txid")?, "lock_txid"),
                "lock_vout" => set_once(&mut vout, d.uint()?, "lock_vout"),
                "lock_amount" => set_once(&mut amount, d.uint()?, "lock_amount"),
                "deposit" => set_once(&mut deposit, d.uint()?, "deposit"),
                "max_vsize" => set_once(&mut max_vsize, d.uint()?, "max_vsize"),
                "base_fee" => set_once(&mut base, d.uint()?, "base_fee"),
                "redeem_fee" => set_once(&mut redeem_fee, d.uint()?, "redeem_fee"),
                "redeem_address" => set_once(&mut redeem, d.text()?.to_owned(), "redeem_address"),
                "punish_address" => {
                    set_once(&mut punish_address, d.text()?.to_owned(), "punish_address")
                }
                "refund_address" => {
                    set_once(&mut refund_address, d.text()?.to_owned(), "refund_address")
                }
                "signed_lock" => set_once(&mut signed_lock, d.bytes()?.to_vec(), "signed_lock"),
                "cancel_sig" => set_once(
                    &mut cancel_sig,
                    d.fixed_bytes::<64>("cancel_sig")?,
                    "cancel_sig",
                ),
                "refund" => {
                    let value = d.nested(|d| decode_refund(d).map_err(&mut fail))?;
                    set_once(&mut refund, value, "refund")
                }
                "xmr_amount" => set_once(&mut xmr, d.uint()?, "xmr_amount"),
                "monero_scan_start_height" => {
                    set_once(&mut height, d.uint()?, "monero_scan_start_height")
                }
                "publish_deadline_secs" => {
                    set_once(&mut deadline, d.uint()?, "publish_deadline_secs")
                }
                _ => Ok(false),
            }
        })
        .map_err(|error| failure.take().unwrap_or(PersistError::Decode(error)))?;
    decoder.finish()?;

    let network = network_from_name(&required(network, "network")?)?;
    let profile = NetworkProfile {
        cancel_timelock: narrow(required(cancel, "cancel_timelock")?)?,
        punish_timelock: narrow(required(punish, "punish_timelock")?)?,
        reclaim_timelock: narrow(required(reclaim, "reclaim_timelock")?)?,
        ..network.profile()
    };
    // RVW-16: a record without the maker's identity is not a record.
    let maker = MakerEndpoint::new(
        PeerIdentity::from_bytes(&required(maker_peer, "maker_peer")?)?,
        &required(maker_address, "maker_address")?,
        &required(provider, "provider")?,
    )?;
    let parts = RecordParts {
        swap_id: SwapId::from_bytes(required(swap_id, "swap_id")?),
        maker,
        profile,
        bitcoin_key: BitcoinSecretKey::from_be_bytes(*required(b, "b")?)?,
        spend_share: CrossCurveSecret::from_le_bytes(*required(s_b, "s_b")?)?,
        maker_key: SecpPublicKey::from_bytes(required(a, "A")?)?,
        maker_share_secp: SecpPublicKey::from_bytes(required(s_a_p, "S_a_bitcoin")?)?,
        maker_share_ed25519: MoneroPublicShare::from_bytes(required(s_a_q, "S_a_monero")?)?,
        view_key: MoneroViewKey::from_canonical_bytes(*required(v, "v")?)?,
        lock_outpoint: OutPoint {
            txid: Txid::from_consensus_bytes(required(txid, "lock_txid")?),
            vout: narrow(required(vout, "lock_vout")?)?,
        },
        lock_amount: required(amount, "lock_amount")?,
        deposit: required(deposit, "deposit")?,
        fees: FeeSchedule {
            max_vsize: required(max_vsize, "max_vsize")?,
            base: required(base, "base_fee")?,
            redeem_fee: required(redeem_fee, "redeem_fee")?,
        },
        redeem_address: required(redeem, "redeem_address")?,
        punish_address: required(punish_address, "punish_address")?,
        refund_address: required(refund_address, "refund_address")?,
        signed_lock: Transaction::deserialize(&required(signed_lock, "signed_lock")?)?,
        cancel_sig: Signature::from_bytes(required(cancel_sig, "cancel_sig")?)?,
        refund: required(refund, "refund")?,
        xmr_amount: required(xmr, "xmr_amount")?,
        monero_scan_start_height: required(height, "monero_scan_start_height")?,
        publish_deadline_secs: required(deadline, "publish_deadline_secs")?,
    };
    Ok(SwapRecord::from_parts(parts)?)
}

// ---------------------------------------------------------------------------
// State entry
// ---------------------------------------------------------------------------

fn encode_verified_lock(e: &mut Encoder, lock: &VerifiedLock) {
    e.array(5)
        .bytes(&lock.txid)
        .uint(lock.output_index)
        .bytes(&lock.output_key)
        .uint(lock.amount);
    match lock.hermes_funding {
        Some(amount) => e.uint(amount),
        None => e.null(),
    };
}

fn decode_verified_lock(d: &mut Decoder<'_>) -> Result<VerifiedLock, WireError> {
    d.array_exact(5, "verified lock")?;
    Ok(VerifiedLock {
        txid: d.fixed_bytes::<32>("lock txid")?,
        output_index: d.uint()?,
        output_key: d.fixed_bytes::<32>("lock output key")?,
        amount: d.uint()?,
        hermes_funding: if d.peek_null() {
            d.null()?;
            None
        } else {
            Some(d.uint()?)
        },
    })
}

fn encode_lock_ref(e: &mut Encoder, lock_tx: Option<&MoneroLockRef>) {
    match lock_tx {
        None => {
            e.null();
        }
        Some(MoneroLockRef::VerifiedByTaker(lock)) => {
            e.array(2).text("verified");
            encode_verified_lock(e, lock);
        }
        Some(MoneroLockRef::ClaimedByMaker(hash)) => {
            e.array(2).text("claimed").bytes(hash);
        }
    }
}

fn decode_lock_ref(d: &mut Decoder<'_>) -> Result<Option<MoneroLockRef>, PersistError> {
    if d.peek_null() {
        d.null()?;
        return Ok(None);
    }
    d.array_exact(2, "lock reference")?;
    Ok(Some(match d.text()? {
        "verified" => MoneroLockRef::VerifiedByTaker(d.nested(decode_verified_lock)?),
        "claimed" => MoneroLockRef::ClaimedByMaker(d.fixed_bytes::<32>("transaction hash")?),
        _ => return Err(WireError::UnknownVariant("lock reference").into()),
    }))
}

/// XMR-54, XMR-107: a stored maker share must still open the record's `S_a^Q`.
fn decode_maker_share(
    d: &mut Decoder<'_>,
    record: &SwapRecord,
) -> Result<MakerSpendShare, PersistError> {
    let share = Zeroizing::new(d.fixed_bytes::<32>("maker spend share")?);
    MakerSpendShare::from_revealed_ed25519(&share, record.maker_share_ed25519()).map_err(|_| {
        PersistError::Inconsistent("the stored maker key share is not this swap's (XMR-54)")
    })
}

/// The stable name of a state in the log. Renaming a variant in code does
/// not change these.
const fn state_name(state: &State) -> &'static str {
    match state {
        State::SetupDone => "SetupDone",
        State::LockSigned { .. } => "LockSigned",
        State::BtcLocked => "BtcLocked",
        State::XmrCandidate { .. } => "XmrCandidate",
        State::XmrSeen { .. } => "XmrSeen",
        State::XmrConfirmed { .. } => "XmrConfirmed",
        State::SigReady { .. } => "SigReady",
        State::SigSent { .. } => "SigSent",
        State::BtcRedeemed { .. } => "BtcRedeemed",
        State::SweepBuilt { .. } => "SweepBuilt",
        State::SweepPublished { .. } => "SweepPublished",
        State::Redeemed => "Redeemed",
        State::WaitCancel => "WaitCancel",
        State::CancelDue => "CancelDue",
        State::CancelPublished => "CancelPublished",
        State::Canceled => "Canceled",
        State::FullRefundPublished => "FullRefundPublished",
        State::PartialRefundPublished => "PartialRefundPublished",
        State::Refunded => "Refunded",
        State::EarlyRefundSeen => "EarlyRefundSeen",
        State::EarlyRefunded => "EarlyRefunded",
        State::PartiallyRefunded => "PartiallyRefunded",
        State::WaitReclaim => "WaitReclaim",
        State::ReclaimDue => "ReclaimDue",
        State::ReclaimPublished => "ReclaimPublished",
        State::ReclaimDone => "ReclaimDone",
        State::WithholdSeen => "WithholdSeen",
        State::Withheld => "Withheld",
        State::MercySeen => "MercySeen",
        State::MercyDone => "MercyDone",
        State::Punished => "Punished",
        State::Aborted => "Aborted",
    }
}

fn encode_state_value(e: &mut Encoder, state: &State) {
    let name = state_name(state);
    match state {
        State::LockSigned { broadcast_started } => {
            e.array(2).text(name).bool(*broadcast_started);
        }
        State::XmrCandidate { tx_hash }
        | State::XmrSeen { tx_hash }
        | State::XmrConfirmed { tx_hash } => {
            e.array(2).text(name).bytes(tx_hash);
        }
        State::SigReady { tx_hash, released } | State::SigSent { tx_hash, released } => {
            e.array(3)
                .text(name)
                .bytes(tx_hash)
                .bytes(&released.to_bytes());
        }
        State::BtcRedeemed {
            maker_share,
            lock_tx,
        } => {
            e.array(3)
                .text(name)
                .bytes(maker_share.to_le_bytes().as_slice());
            encode_lock_ref(e, lock_tx.as_ref());
        }
        // RVW-8: the maker's share and the lock reference stay in the entry
        // until the sweep is final.
        State::SweepBuilt {
            sweep,
            maker_share,
            lock_tx,
        }
        | State::SweepPublished {
            sweep,
            maker_share,
            lock_tx,
        } => {
            e.array(4)
                .text(name)
                .bytes(sweep)
                .bytes(maker_share.to_le_bytes().as_slice());
            encode_lock_ref(e, lock_tx.as_ref());
        }
        _ => {
            e.array(1).text(name);
        }
    }
}

/// Encodes one state log entry: the state and the progress stored with it
/// (FSM-10). A `BtcRedeemed` entry contains `s_a`: encrypt at rest (XMR-20).
#[must_use]
pub fn encode_state(state: &State, progress: &Progress) -> Zeroizing<Vec<u8>> {
    let mut e = Encoder::new();
    e.array(4).text(STATE_KIND).uint(STATE_VERSION);
    encode_state_value(&mut e, state);
    e.array(3);
    match &progress.verified_lock {
        Some(lock) => encode_verified_lock(&mut e, lock),
        None => {
            e.null();
        }
    }
    e.bool(progress.signature_released);
    e.bool(progress.redeem_claim_rejected);
    Zeroizing::new(e.finish())
}

fn decode_state_value(d: &mut Decoder<'_>, record: &SwapRecord) -> Result<State, PersistError> {
    let elements = d.array()?;
    let name = d.text()?;
    let arity = |expected: usize| -> Result<(), PersistError> {
        if elements == expected {
            Ok(())
        } else {
            Err(WireError::WrongLength {
                what: "state entry",
                expected,
                actual: elements,
            }
            .into())
        }
    };
    let hash = |d: &mut Decoder<'_>| d.fixed_bytes::<32>("transaction hash");
    let released = |d: &mut Decoder<'_>| -> Result<EncryptedSignature, PersistError> {
        let stored = EncryptedSignature::from_bytes(d.fixed_bytes::<162>("adaptor signature")?)?;
        // XMR-55, FSM-72: the released signature is a function of the record.
        let expected = record
            .redeem_encsig()
            .map_err(|error| PersistError::Record(RecordRefusal::Unusable(error)))?;
        if stored.to_bytes() != expected.to_bytes() {
            return Err(PersistError::Inconsistent(
                "the released adaptor signature is not this swap's (XMR-55)",
            ));
        }
        Ok(stored)
    };
    let state = match name {
        "LockSigned" => {
            arity(2)?;
            State::LockSigned {
                broadcast_started: d.bool()?,
            }
        }
        "XmrCandidate" => {
            arity(2)?;
            State::XmrCandidate { tx_hash: hash(d)? }
        }
        "XmrSeen" => {
            arity(2)?;
            State::XmrSeen { tx_hash: hash(d)? }
        }
        "XmrConfirmed" => {
            arity(2)?;
            State::XmrConfirmed { tx_hash: hash(d)? }
        }
        "SigReady" => {
            arity(3)?;
            State::SigReady {
                tx_hash: hash(d)?,
                released: released(d)?,
            }
        }
        "SigSent" => {
            arity(3)?;
            State::SigSent {
                tx_hash: hash(d)?,
                released: released(d)?,
            }
        }
        "BtcRedeemed" => {
            arity(3)?;
            State::BtcRedeemed {
                maker_share: decode_maker_share(d, record)?,
                lock_tx: decode_lock_ref(d)?,
            }
        }
        "SweepBuilt" => {
            arity(4)?;
            State::SweepBuilt {
                sweep: d.bytes()?.to_vec(),
                maker_share: decode_maker_share(d, record)?,
                lock_tx: decode_lock_ref(d)?,
            }
        }
        "SweepPublished" => {
            arity(4)?;
            State::SweepPublished {
                sweep: d.bytes()?.to_vec(),
                maker_share: decode_maker_share(d, record)?,
                lock_tx: decode_lock_ref(d)?,
            }
        }
        other => {
            arity(1)?;
            match other {
                "SetupDone" => State::SetupDone,
                "BtcLocked" => State::BtcLocked,
                "Redeemed" => State::Redeemed,
                "WaitCancel" => State::WaitCancel,
                "CancelDue" => State::CancelDue,
                "CancelPublished" => State::CancelPublished,
                "Canceled" => State::Canceled,
                "FullRefundPublished" => State::FullRefundPublished,
                "PartialRefundPublished" => State::PartialRefundPublished,
                "Refunded" => State::Refunded,
                "EarlyRefundSeen" => State::EarlyRefundSeen,
                "EarlyRefunded" => State::EarlyRefunded,
                "PartiallyRefunded" => State::PartiallyRefunded,
                "WaitReclaim" => State::WaitReclaim,
                "ReclaimDue" => State::ReclaimDue,
                "ReclaimPublished" => State::ReclaimPublished,
                "ReclaimDone" => State::ReclaimDone,
                "WithholdSeen" => State::WithholdSeen,
                "Withheld" => State::Withheld,
                "MercySeen" => State::MercySeen,
                "MercyDone" => State::MercyDone,
                "Punished" => State::Punished,
                "Aborted" => State::Aborted,
                _ => return Err(PersistError::UnknownState),
            }
        }
    };
    Ok(state)
}

/// Decodes one state log entry and checks it against its record.
///
/// Refuses an unknown version and an unknown state name. A released adaptor
/// signature must be the one the record generates (XMR-55), and a stored
/// maker key share must open the record's `S_a^Q` (XMR-54).
pub fn decode_state(bytes: &[u8], record: &SwapRecord) -> Result<(State, Progress), PersistError> {
    let (mut decoder, elements) = open(bytes, STATE_KIND, STATE_VERSION)?;
    if elements != 4 {
        return Err(WireError::WrongLength {
            what: "state entry",
            expected: 4,
            actual: elements,
        }
        .into());
    }
    let state = decode_state_value(&mut decoder, record)?;
    decoder.array_exact(3, "progress")?;
    let verified_lock = if decoder.peek_null() {
        decoder.null()?;
        None
    } else {
        Some(decoder.nested(decode_verified_lock)?)
    };
    let progress = Progress {
        verified_lock,
        signature_released: decoder.bool()?,
        redeem_claim_rejected: decoder.bool()?,
    };
    decoder.finish()?;
    Ok((state, progress))
}

#[cfg(test)]
mod tests {
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};

    use super::*;
    use crate::{bitcoin::graph::TxKind, machine::tests::record, setup::tests::maker};

    fn lock() -> VerifiedLock {
        VerifiedLock {
            txid: [0x77; 32],
            output_index: 2,
            output_key: [0x31; 32],
            amount: 2_000_000_000_000,
            hermes_funding: Some(20_000_000_000),
        }
    }

    /// Every state of FSM-12, with representative data.
    fn every_state(record: &SwapRecord) -> Vec<State> {
        let released = record.redeem_encsig().expect("signs");
        let share = || {
            MakerSpendShare::from_revealed_ed25519(
                &maker().spend_share.to_le_bytes(),
                record.maker_share_ed25519(),
            )
            .expect("the simulated maker's share")
        };
        let tx_hash = [0x77; 32];
        vec![
            State::SetupDone,
            State::LockSigned {
                broadcast_started: false,
            },
            State::LockSigned {
                broadcast_started: true,
            },
            State::BtcLocked,
            State::XmrCandidate { tx_hash },
            State::XmrSeen { tx_hash },
            State::XmrConfirmed { tx_hash },
            State::SigReady {
                tx_hash,
                released: released.clone(),
            },
            State::SigSent { tx_hash, released },
            State::BtcRedeemed {
                maker_share: share(),
                lock_tx: None,
            },
            State::BtcRedeemed {
                maker_share: share(),
                lock_tx: Some(MoneroLockRef::VerifiedByTaker(lock())),
            },
            State::BtcRedeemed {
                maker_share: share(),
                lock_tx: Some(MoneroLockRef::ClaimedByMaker([9; 32])),
            },
            State::SweepBuilt {
                sweep: vec![1, 2, 3, 4],
                maker_share: share(),
                lock_tx: None,
            },
            State::SweepPublished {
                sweep: vec![0xab; 3000],
                maker_share: share(),
                lock_tx: Some(MoneroLockRef::VerifiedByTaker(lock())),
            },
            State::SweepPublished {
                sweep: vec![0xcd; 16],
                maker_share: share(),
                lock_tx: Some(MoneroLockRef::ClaimedByMaker([9; 32])),
            },
            State::Redeemed,
            State::WaitCancel,
            State::CancelDue,
            State::CancelPublished,
            State::Canceled,
            State::FullRefundPublished,
            State::PartialRefundPublished,
            State::Refunded,
            State::EarlyRefundSeen,
            State::EarlyRefunded,
            State::PartiallyRefunded,
            State::WaitReclaim,
            State::ReclaimDue,
            State::ReclaimPublished,
            State::ReclaimDone,
            State::WithholdSeen,
            State::Withheld,
            State::MercySeen,
            State::MercyDone,
            State::Punished,
            State::Aborted,
        ]
    }

    #[test]
    fn record_round_trips_and_stays_usable() {
        // FSM-8, FSM-9, SET-73: both refund variants.
        for ratio in ["0", "0.02"] {
            let (_, original) = record(ratio);
            let bytes = encode_record(&original);
            let loaded = decode_record(&bytes).expect("round trip");
            assert_eq!(
                *encode_record(&loaded),
                *bytes,
                "{ratio}: re-encoding is stable"
            );
            // The loaded record completes the same transactions, byte for byte.
            assert_eq!(loaded.signed_cancel(), original.signed_cancel());
            assert_eq!(loaded.signed_refund(), original.signed_refund());
            assert_eq!(loaded.signed_reclaim(), original.signed_reclaim());
            assert_eq!(
                loaded.redeem_encsig().expect("signs").to_bytes(),
                original.redeem_encsig().expect("signs").to_bytes()
            );
            assert_eq!(loaded.swap_id(), original.swap_id());
            // RVW-16: the maker's identity, address and provider come back.
            assert_eq!(loaded.maker(), original.maker());
            assert_eq!(loaded.profile(), original.profile());
            assert_eq!(loaded.xmr_amount(), original.xmr_amount());
            assert_eq!(loaded.deposit(), original.deposit());
            assert_eq!(
                loaded.publish_deadline_secs(),
                original.publish_deadline_secs()
            );
            assert_eq!(
                loaded.monero_scan_start_height(),
                original.monero_scan_start_height()
            );
            assert_eq!(loaded.signed_lock(), original.signed_lock());
            assert_eq!(
                loaded.joint_keys().spend_public(),
                original.joint_keys().spend_public()
            );
            assert_eq!(
                loaded.joint_keys().view_public(),
                original.joint_keys().view_public()
            );
            assert_eq!(
                loaded
                    .graph()
                    .template(TxKind::Cancel)
                    .expect("exists")
                    .txid(),
                original
                    .graph()
                    .template(TxKind::Cancel)
                    .expect("exists")
                    .txid()
            );
            assert!(bytes.len() < 4096, "{ratio}: {} bytes", bytes.len());
        }
    }

    #[test]
    fn unknown_versions_and_kinds_are_refused() {
        let (_, original) = record("0");
        let bytes = encode_record(&original).to_vec();
        // The version sits right after the kind text: one byte of array
        // head, one byte of text head, the text, then the integer.
        let version_at = 1 + 1 + RECORD_KIND.len();
        assert_eq!(u64::from(bytes[version_at]), RECORD_VERSION);
        // Every other version is refused, the previous one included: no
        // deployed data exists, so nothing is migrated (RVW-16).
        for other in (0u8..24).filter(|other| u64::from(*other) != RECORD_VERSION) {
            let mut edited = bytes.clone();
            edited[version_at] = other;
            assert_eq!(
                decode_record(&edited).unwrap_err(),
                PersistError::UnsupportedVersion {
                    found: u64::from(other),
                    supported: RECORD_VERSION
                }
            );
        }
        // A state entry is not a record, and the reverse.
        let state = encode_state(&State::BtcLocked, &Progress::default());
        assert_eq!(
            decode_record(&state).unwrap_err(),
            PersistError::WrongKind {
                expected: RECORD_KIND
            }
        );
        assert_eq!(
            decode_state(&bytes, &original).unwrap_err(),
            PersistError::WrongKind {
                expected: STATE_KIND
            }
        );
        // Any other state version, earlier or later (RVW-8 changed the layout).
        let version_at = 1 + 1 + STATE_KIND.len();
        assert_eq!(u64::from(state[version_at]), STATE_VERSION);
        for other in (0u8..24).filter(|other| u64::from(*other) != STATE_VERSION) {
            let mut edited = state.to_vec();
            edited[version_at] = other;
            assert_eq!(
                decode_state(&edited, &original).unwrap_err(),
                PersistError::UnsupportedVersion {
                    found: u64::from(other),
                    supported: STATE_VERSION
                }
            );
        }
    }

    /// Re-encodes a record with one field replaced by a raw CBOR value.
    fn with_field(bytes: &[u8], field: &str, value: &dyn Fn(&mut Encoder)) -> Vec<u8> {
        let mut decoder = Decoder::new(bytes);
        decoder.array().expect("array");
        decoder.text().expect("kind");
        decoder.uint().expect("version");
        let entries = decoder.map().expect("map");
        let mut out = Encoder::new();
        out.array(3)
            .text(RECORD_KIND)
            .uint(RECORD_VERSION)
            .map(entries);
        for _ in 0..entries {
            let key = decoder.text().expect("key").to_owned();
            let before = decoder.clone();
            decoder.skip().expect("value");
            out.text(&key);
            if key == field {
                value(&mut out);
            } else {
                // Copy the original value bytes unchanged.
                let consumed = remaining(&before) - remaining(&decoder);
                out.raw(&tail(&before)[..consumed]);
            }
        }
        out.finish()
    }

    fn remaining(decoder: &Decoder<'_>) -> usize {
        tail(decoder).len()
    }

    fn tail<'a>(decoder: &Decoder<'a>) -> &'a [u8] {
        decoder.rest()
    }

    #[test]
    fn damaged_records_are_refused_on_load() {
        // FSM-9: a record that loads is a record that can refund.
        let (_, original) = record("0.02");
        let bytes = encode_record(&original).to_vec();
        let edit = |field: &str, value: &dyn Fn(&mut Encoder)| {
            decode_record(&with_field(&bytes, field, value))
        };

        // Sanity: the rewriter itself is neutral.
        assert_eq!(with_field(&bytes, "no such field", &|_| {}), bytes);

        // RVW-16: the maker's identity is checked on load and changes with
        // the bytes; an endpoint that could not have been stored is refused.
        let moved = edit("maker_peer", &|e| {
            e.bytes(&[0x4e; 38]);
        })
        .expect("another well-formed identity loads");
        assert_ne!(moved.maker().peer(), original.maker().peer());
        assert!(!moved.accepts_message_from(original.maker().peer(), original.swap_id()));
        assert!(matches!(
            edit("maker_peer", &|e| {
                e.bytes(&[]);
            })
            .unwrap_err(),
            PersistError::Decode(WireError::Key(_))
        ));
        for field in ["maker_address", "provider"] {
            assert!(
                matches!(
                    edit(field, &|e| {
                        e.text("");
                    })
                    .unwrap_err(),
                    PersistError::Record(RecordRefusal::Endpoint(_))
                ),
                "{field}"
            );
        }

        // Another Bitcoin key: the stored lock no longer pays the shared script.
        assert!(matches!(
            edit("b", &|e| {
                e.bytes(&[7; 32]);
            })
            .unwrap_err(),
            PersistError::Record(_)
        ));
        // Another spend share: the maker's refund signature no longer decrypts for it.
        assert!(matches!(
            edit("s_b", &|e| {
                e.bytes(&[7; 32]);
            })
            .unwrap_err(),
            PersistError::Record(_)
        ));
        // A changed fee, amount, timelock or address changes the templates the signatures are on.
        for (field, value) in [
            ("base_fee", 1u64),
            ("lock_amount", 5),
            ("deposit", 123_456),
            ("cancel_timelock", 31),
            ("reclaim_timelock", 9),
            ("lock_vout", 1),
        ] {
            assert!(
                matches!(
                    edit(field, &|e| {
                        e.uint(value);
                    })
                    .unwrap_err(),
                    PersistError::Record(_)
                ),
                "{field}"
            );
        }
        // Invalid values are decode failures with the clause of the type.
        assert!(matches!(
            edit("b", &|e| {
                e.bytes(&[0; 32]);
            })
            .unwrap_err(),
            PersistError::Decode(WireError::Key(_))
        ));
        assert!(matches!(
            edit("s_b", &|e| {
                e.bytes(&[0xff; 32]);
            })
            .unwrap_err(),
            PersistError::Decode(WireError::Key(_))
        ));
        assert!(matches!(
            edit("A", &|e| {
                e.bytes(&[0; 33]);
            })
            .unwrap_err(),
            PersistError::Decode(WireError::Key(_))
        ));
        assert!(matches!(
            edit("cancel_sig", &|e| {
                e.bytes(&[0; 64]);
            })
            .unwrap_err(),
            PersistError::Decode(WireError::Signature(_))
        ));
        assert!(matches!(
            edit("b", &|e| {
                e.bytes(&[1; 31]);
            })
            .unwrap_err(),
            PersistError::Decode(WireError::WrongLength { .. })
        ));
        assert!(matches!(
            edit("b", &|e| {
                e.uint(5);
            })
            .unwrap_err(),
            PersistError::Decode(WireError::UnexpectedType { .. })
        ));
        assert_eq!(
            edit("network", &|e| {
                e.text("moonnet");
            })
            .unwrap_err(),
            PersistError::UnknownNetwork
        );
        assert!(matches!(
            edit("signed_lock", &|e| {
                e.bytes(&[1, 2, 3]);
            })
            .unwrap_err(),
            PersistError::Transaction(_)
        ));
        assert!(matches!(
            edit("cancel_timelock", &|e| {
                e.uint(u64::MAX);
            })
            .unwrap_err(),
            PersistError::Decode(_)
        ));
        assert!(matches!(
            edit("refund_address", &|e| {
                e.text("nonsense");
            })
            .unwrap_err(),
            PersistError::Record(RecordRefusal::Address(_))
        ));
        assert!(matches!(
            edit("refund", &|e| {
                e.array(2).text("full").bytes(&[0; 162]);
            })
            .unwrap_err(),
            PersistError::Decode(WireError::Adaptor(_))
        ));
        assert!(matches!(
            edit("refund", &|e| {
                e.array(1).text("none");
            })
            .unwrap_err(),
            PersistError::Decode(WireError::UnknownVariant(_))
        ));

        // Truncation anywhere, trailing bytes and an oversized entry.
        for cut in (0..bytes.len()).step_by(7) {
            assert!(decode_record(&bytes[..cut]).is_err(), "cut at {cut}");
        }
        let mut trailing = bytes.clone();
        trailing.push(0);
        assert_eq!(
            decode_record(&trailing).unwrap_err(),
            PersistError::Decode(WireError::TrailingBytes)
        );
        assert!(matches!(
            decode_record(&vec![0x83; MAX_ENCODED_BYTES + 1]).unwrap_err(),
            PersistError::Decode(WireError::TooLarge { .. })
        ));
    }

    #[test]
    fn every_state_round_trips() {
        // FSM-10, FSM-12: every state, with each shape of progress.
        let (_, record) = record("0.02");
        let progresses = [
            Progress::default(),
            Progress {
                verified_lock: Some(lock()),
                signature_released: false,
                ..Progress::default()
            },
            Progress {
                verified_lock: Some(VerifiedLock {
                    hermes_funding: None,
                    ..lock()
                }),
                signature_released: true,
                redeem_claim_rejected: true,
            },
        ];
        let states = every_state(&record);
        let mut names = std::collections::BTreeSet::new();
        for state in &states {
            names.insert(state_name(state));
            for progress in &progresses {
                let bytes = encode_state(state, progress);
                let (decoded, decoded_progress) = decode_state(&bytes, &record)
                    .unwrap_or_else(|error| panic!("{state:?}: {error}"));
                assert_eq!(decoded_progress, *progress, "{state:?}");
                assert_eq!(state_name(&decoded), state_name(state));
                // The state has no equality (it can hold a secret); compare the encodings.
                assert_eq!(
                    *encode_state(&decoded, &decoded_progress),
                    *bytes,
                    "{state:?}"
                );
                assert_eq!(decoded.is_terminal(), state.is_terminal());
            }
        }
        // All 32 states of FSM-12 except `Started`, which precedes the record.
        assert_eq!(names.len(), 32);
    }

    #[test]
    fn state_entries_are_bound_to_their_record() {
        let (_, record_a) = record("0");
        let (_, record_b) = record("0.02");
        // XMR-55: a released signature from another swap's graph is refused.
        let foreign = State::SigSent {
            tx_hash: [1; 32],
            released: record_b.redeem_encsig().expect("signs"),
        };
        assert!(matches!(
            decode_state(&encode_state(&foreign, &Progress::default()), &record_a).unwrap_err(),
            PersistError::Inconsistent(_)
        ));
        // XMR-54: a maker key share that does not open this record's S_a^Q.
        let mut e = Encoder::new();
        e.array(4).text(STATE_KIND).uint(STATE_VERSION);
        let mut wrong = *maker().spend_share.to_le_bytes();
        wrong[0] ^= 1;
        e.array(3).text("BtcRedeemed").bytes(&wrong).null();
        e.array(3).null().bool(false).bool(false);
        assert!(matches!(
            decode_state(&e.finish(), &record_a).unwrap_err(),
            PersistError::Inconsistent(_)
        ));

        // RVW-8: the sweep states carry the maker's share through the log,
        // and it is checked like the one in `BtcRedeemed`.
        let share = *maker().spend_share.to_le_bytes();
        for name in ["SweepBuilt", "SweepPublished"] {
            let entry = |share: &[u8; 32]| {
                let mut e = Encoder::new();
                e.array(4).text(STATE_KIND).uint(STATE_VERSION);
                e.array(4).text(name).bytes(&[5, 6, 7]).bytes(share).null();
                e.array(3).null().bool(false).bool(false);
                decode_state(&e.finish(), &record_a)
            };
            let (state, _) = entry(&share).expect("a sweep entry with this swap's share");
            let (State::SweepBuilt { maker_share, .. } | State::SweepPublished { maker_share, .. }) =
                &state
            else {
                panic!("expected a sweep state");
            };
            assert_eq!(*maker_share.to_le_bytes(), share);
            assert!(matches!(
                entry(&wrong).unwrap_err(),
                PersistError::Inconsistent(_)
            ));
            // The previous layout, a sweep without the share, is not accepted.
            let mut e = Encoder::new();
            e.array(4).text(STATE_KIND).uint(STATE_VERSION);
            e.array(2).text(name).bytes(&[5, 6, 7]);
            e.array(3).null().bool(false).bool(false);
            assert!(decode_state(&e.finish(), &record_a).is_err());
        }
    }

    #[test]
    fn malformed_state_entries_are_refused() {
        let (_, record) = record("0");
        let entry = |state: &dyn Fn(&mut Encoder)| {
            let mut e = Encoder::new();
            e.array(4).text(STATE_KIND).uint(STATE_VERSION);
            state(&mut e);
            e.array(3).null().bool(false).bool(false);
            decode_state(&e.finish(), &record)
        };
        assert_eq!(
            entry(&|e| {
                e.array(1).text("Dreaming");
            })
            .unwrap_err(),
            PersistError::UnknownState
        );
        // A unit state with data, a data state without, a wrong field type.
        assert!(matches!(
            entry(&|e| {
                e.array(2).text("Canceled").uint(1);
            })
            .unwrap_err(),
            PersistError::Decode(_)
        ));
        assert!(matches!(
            entry(&|e| {
                e.array(1).text("XmrSeen");
            })
            .unwrap_err(),
            PersistError::Decode(_)
        ));
        assert!(matches!(
            entry(&|e| {
                e.array(2).text("LockSigned").uint(1);
            })
            .unwrap_err(),
            PersistError::Decode(_)
        ));
        assert!(matches!(
            entry(&|e| {
                e.array(2).text("XmrSeen").bytes(&[1; 31]);
            })
            .unwrap_err(),
            PersistError::Decode(_)
        ));
        assert!(entry(&|e| {
            e.array(1).text("Canceled");
        })
        .is_ok());

        // Truncation, trailing bytes and noise never panic.
        let good = encode_state(
            &State::SigReady {
                tx_hash: [3; 32],
                released: record.redeem_encsig().expect("signs"),
            },
            &Progress {
                verified_lock: Some(lock()),
                signature_released: true,
                ..Progress::default()
            },
        )
        .to_vec();
        for cut in 0..good.len() {
            assert!(decode_state(&good[..cut], &record).is_err(), "cut at {cut}");
        }
        let mut trailing = good.clone();
        trailing.push(0xf6);
        assert_eq!(
            decode_state(&trailing, &record).unwrap_err(),
            PersistError::Decode(WireError::TrailingBytes)
        );
        let mut rng = ChaCha20Rng::from_seed([0x9e; 32]);
        for _ in 0..2000 {
            let mut corrupted = good.clone();
            let index = usize::try_from(rng.next_u32()).expect("fits") % corrupted.len();
            corrupted[index] ^= 1 << (rng.next_u32() % 8);
            let _ = decode_state(&corrupted, &record);
            let mut noise = vec![0u8; usize::try_from(rng.next_u32() % 120).expect("small")];
            rng.fill_bytes(&mut noise);
            let _ = decode_state(&noise, &record);
            let _ = decode_record(&noise);
        }
    }

    #[test]
    fn stored_timelocks_win_over_compiled_constants() {
        // SET-73: an in-flight swap keeps the timelocks it was set up with.
        let (_, original) = record("0");
        let bytes = encode_record(&original);
        let loaded = decode_record(&bytes).expect("round trip");
        assert_eq!(
            loaded.profile().cancel_timelock,
            SwapNetwork::Mainnet.profile().cancel_timelock
        );
        // The values are stored explicitly, not looked up by network name.
        let needle = Encoder::new()
            .text("cancel_timelock")
            .uint(30)
            .clone()
            .finish();
        assert!(bytes.windows(needle.len()).any(|window| window == needle));
    }
}
