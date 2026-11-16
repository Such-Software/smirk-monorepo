//! The setup stream messages and their exact CBOR layouts (SET-7 to SET-83).
//!
//! Each message has an encoder and a decoder. The taker sends the spot price
//! request, Message0, Message2, Message4 and the decision, and receives the
//! rest; the other direction of each codec exists so that round trips can be
//! tested and a maker can be simulated.
//!
//! Decoders apply the decode-level rules of SET-13 to SET-15 only. The
//! ordered semantic checks of SET-29 and SET-53 live in [`crate::setup`].

use crate::{
    bitcoin::{
        lock::OwnershipProof,
        tx::{OutPoint, Transaction, TxIn, TxOut, Txid},
    },
    crypto::{
        adaptor::EncryptedSignature,
        dleq::{CrossCurveProof, RawBitResponse, RawCrossCurveProof},
        ecdsa::Signature,
    },
    keys::{decompress_canonical, MoneroPublicShare, MoneroViewKey, SecpPublicKey, SwapId},
    params::{PROOF_BITS, REDEEM_MULTIPLIER_MAX, REDEEM_MULTIPLIER_MIN, SETUP_MAX_FRAME_PAYLOAD},
    wire::cbor::{required, set_once, Decoder, Encoder, WireError, WireNumber},
};

// SPEC-GAP(SET-13): the specification bounds frames (SET-5) but not the
// text fields inside them. The two limits below are ours. See QUESTIONS.md.

/// Longest address or free-form error text kept from a peer.
const MAX_TEXT_BYTES: usize = 4096;
/// Longest Bitcoin address string: a bech32 address is at most 90 characters.
const MAX_ADDRESS_BYTES: usize = 128;

// ---------------------------------------------------------------------------
// Envelope (SET-7)
// ---------------------------------------------------------------------------

/// One frame payload: the message of the current step, or a setup error in
/// its place (SET-7).
#[derive(Clone, Debug, PartialEq)]
pub enum Envelope<T> {
    /// The message for the current protocol step.
    Ok(T),
    /// A setup error; the handshake is over.
    Err(SetupError),
}

fn encode_ok(body: impl FnOnce(&mut Encoder)) -> Vec<u8> {
    let mut encoder = Encoder::new();
    encoder.map(1).text("Ok");
    body(&mut encoder);
    encoder.finish()
}

fn decode_envelope<'a, T>(
    payload: &'a [u8],
    body: impl FnOnce(&mut Decoder<'a>) -> Result<T, WireError>,
) -> Result<Envelope<T>, WireError> {
    if payload.len() > SETUP_MAX_FRAME_PAYLOAD {
        return Err(WireError::TooLarge {
            what: "setup frame payload",
            actual: payload.len(),
            limit: SETUP_MAX_FRAME_PAYLOAD,
        });
    }
    let mut decoder = Decoder::new(payload);
    let entries = decoder.map()?;
    if entries != 1 {
        return Err(WireError::WrongLength {
            what: "envelope",
            expected: 1,
            actual: entries,
        });
    }
    let envelope = match decoder.text()? {
        "Ok" => Envelope::Ok(decoder.nested(body)?),
        "Err" => Envelope::Err(decoder.nested(decode_setup_error)?),
        _ => return Err(WireError::UnknownVariant("envelope")),
    };
    decoder.finish()?;
    Ok(envelope)
}

/// Reads an enumeration head: a bare text for a variant without data, or a
/// one-entry map whose key is the variant name (SET-8). Returns the name and
/// whether a value follows.
fn variant<'a>(
    decoder: &mut Decoder<'a>,
    what: &'static str,
) -> Result<(&'a str, bool), WireError> {
    if decoder.peek_text() {
        return Ok((decoder.text()?, false));
    }
    let entries = decoder.map()?;
    if entries != 1 {
        return Err(WireError::WrongLength {
            what,
            expected: 1,
            actual: entries,
        });
    }
    Ok((decoder.text()?, true))
}

fn bounded_text(
    decoder: &mut Decoder<'_>,
    limit: usize,
    what: &'static str,
) -> Result<String, WireError> {
    let text = decoder.text()?;
    if text.len() > limit {
        return Err(WireError::TooLarge {
            what,
            actual: text.len(),
            limit,
        });
    }
    Ok(text.to_owned())
}

// ---------------------------------------------------------------------------
// Errors (SET-19, SET-82)
// ---------------------------------------------------------------------------

/// The Bitcoin and Monero network names of one side (SET-17).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkPair {
    /// `Mainnet`, `Testnet`, `Signet` or `Regtest` (SET-13).
    pub bitcoin: String,
    /// `Mainnet`, `Stagenet` or `Testnet` (SET-13).
    pub monero: String,
}

fn encode_network_pair(encoder: &mut Encoder, pair: &NetworkPair) {
    encoder
        .map(2)
        .text("bitcoin")
        .text(&pair.bitcoin)
        .text("monero")
        .text(&pair.monero);
}

fn decode_network_pair(decoder: &mut Decoder<'_>) -> Result<NetworkPair, WireError> {
    let (mut bitcoin, mut monero) = (None, None);
    decoder.record(|key, d| match key {
        "bitcoin" => set_once(
            &mut bitcoin,
            bounded_text(d, MAX_ADDRESS_BYTES, "network name")?,
            "bitcoin",
        ),
        "monero" => set_once(
            &mut monero,
            bounded_text(d, MAX_ADDRESS_BYTES, "network name")?,
            "monero",
        ),
        _ => Ok(false),
    })?;
    Ok(NetworkPair {
        bitcoin: required(bitcoin, "bitcoin")?,
        monero: required(monero, "monero")?,
    })
}

/// A refusal of the spot price request, sent inside an `Ok` envelope (SET-19).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SpotPriceError {
    /// The maker is in resume-only mode.
    NoSwapsAccepted,
    /// The requested amount is below the maker's minimum.
    AmountBelowMinimum {
        /// The maker's minimum in sat.
        min: u64,
        /// The requested amount, echoed.
        buy: u64,
    },
    /// The requested amount is above the maker's maximum.
    AmountAboveMaximum {
        /// The maker's maximum in sat.
        max: u64,
        /// The requested amount, echoed.
        buy: u64,
    },
    /// The maker's unlocked XMR balance is too low.
    BalanceTooLow {
        /// The requested amount, echoed.
        buy: u64,
    },
    /// The network pair differs from the maker's.
    BlockchainNetworkMismatch {
        /// The pair the taker sent.
        cli: NetworkPair,
        /// The maker's pair.
        asb: NetworkPair,
    },
    /// The maker could not get a rate or compute a price.
    Other,
}

impl SpotPriceError {
    /// Whether the condition may clear later with the same request (SET-23).
    #[must_use]
    pub const fn may_clear_later(&self) -> bool {
        matches!(
            self,
            Self::NoSwapsAccepted | Self::BalanceTooLow { .. } | Self::Other
        )
    }
}

fn two_amounts(
    decoder: &mut Decoder<'_>,
    first: &'static str,
    second: &'static str,
) -> Result<(u64, u64), WireError> {
    let (mut a, mut b) = (None, None);
    decoder.record(|key, d| {
        if key == first {
            set_once(&mut a, d.uint()?, first)
        } else if key == second {
            set_once(&mut b, d.uint()?, second)
        } else {
            Ok(false)
        }
    })?;
    Ok((required(a, first)?, required(b, second)?))
}

fn encode_spot_price_error(encoder: &mut Encoder, error: &SpotPriceError) {
    match error {
        SpotPriceError::NoSwapsAccepted => {
            encoder.text("NoSwapsAccepted");
        }
        SpotPriceError::Other => {
            encoder.text("Other");
        }
        SpotPriceError::AmountBelowMinimum { min, buy } => {
            encoder
                .map(1)
                .text("AmountBelowMinimum")
                .map(2)
                .text("min")
                .uint(*min)
                .text("buy")
                .uint(*buy);
        }
        SpotPriceError::AmountAboveMaximum { max, buy } => {
            encoder
                .map(1)
                .text("AmountAboveMaximum")
                .map(2)
                .text("max")
                .uint(*max)
                .text("buy")
                .uint(*buy);
        }
        SpotPriceError::BalanceTooLow { buy } => {
            encoder
                .map(1)
                .text("BalanceTooLow")
                .map(1)
                .text("buy")
                .uint(*buy);
        }
        SpotPriceError::BlockchainNetworkMismatch { cli, asb } => {
            encoder
                .map(1)
                .text("BlockchainNetworkMismatch")
                .map(2)
                .text("cli");
            encode_network_pair(encoder, cli);
            encoder.text("asb");
            encode_network_pair(encoder, asb);
        }
    }
}

fn decode_spot_price_error(decoder: &mut Decoder<'_>) -> Result<SpotPriceError, WireError> {
    const WHAT: &str = "spot price error";
    let (name, has_value) = variant(decoder, WHAT)?;
    match (name, has_value) {
        ("NoSwapsAccepted", false) => Ok(SpotPriceError::NoSwapsAccepted),
        ("Other", false) => Ok(SpotPriceError::Other),
        ("AmountBelowMinimum", true) => {
            let (min, buy) = decoder.nested(|d| two_amounts(d, "min", "buy"))?;
            Ok(SpotPriceError::AmountBelowMinimum { min, buy })
        }
        ("AmountAboveMaximum", true) => {
            let (max, buy) = decoder.nested(|d| two_amounts(d, "max", "buy"))?;
            Ok(SpotPriceError::AmountAboveMaximum { max, buy })
        }
        ("BalanceTooLow", true) => {
            let mut buy = None;
            decoder.nested(|d| {
                d.record(|key, d| match key {
                    "buy" => set_once(&mut buy, d.uint()?, "buy"),
                    _ => Ok(false),
                })
            })?;
            Ok(SpotPriceError::BalanceTooLow {
                buy: required(buy, "buy")?,
            })
        }
        ("BlockchainNetworkMismatch", true) => {
            let (mut cli, mut asb) = (None, None);
            decoder.nested(|d| {
                d.record(|key, d| match key {
                    "cli" => set_once(&mut cli, d.nested(decode_network_pair)?, "cli"),
                    "asb" => set_once(&mut asb, d.nested(decode_network_pair)?, "asb"),
                    _ => Ok(false),
                })
            })?;
            Ok(SpotPriceError::BlockchainNetworkMismatch {
                cli: required(cli, "cli")?,
                asb: required(asb, "asb")?,
            })
        }
        _ => Err(WireError::UnknownVariant(WHAT)),
    }
}

/// A setup error, sent inside an `Err` envelope by either side (SET-82).
#[derive(Clone, Debug, PartialEq)]
pub enum SetupError {
    /// The proposed fee rate is outside the sender's limits; free-form text.
    InvalidFeeProposal(String),
    /// More than 25 lock inputs.
    TxLockTooManyInputs {
        /// Inputs in the lock transaction.
        actual: u64,
        /// The maker's limit.
        maximum: u64,
    },
    /// Malformed PSBT, wrong lock output, bad proof or wrong prevout value.
    LockInputVerificationFailed,
    /// The check could not complete; the only retryable variant.
    LockInputVerificationInconclusive,
    /// The cross-curve proof did not verify.
    InvalidDleqProof,
    /// The deposit is below the minimum of SET-38 rule 7.
    AntiSpamDepositTooSmall {
        /// The announced deposit in sat.
        deposit: u64,
        /// The minimum deposit in sat.
        minimum: u64,
    },
    /// The deposit ratio is above 0.2.
    AntiSpamDepositRatioTooHigh {
        /// The offending ratio.
        ratio: WireNumber,
        /// The sender's maximum.
        max: WireNumber,
    },
    /// The spending path fees exceed the sender's budget.
    SwapFeesExceedBudget {
        /// The path fees in sat.
        fees: u64,
        /// The budget in sat.
        budget: u64,
    },
    /// The lock fee is below half the maker's estimate.
    TransactionFeeTooLow {
        /// The lock fee in sat.
        fee: u64,
        /// The maker's estimate in sat.
        estimate: u64,
    },
}

impl SetupError {
    /// Whether the same setup may be retried (SET-81, SET-82): only
    /// `LockInputVerificationInconclusive`. Explicit rejections are final.
    #[must_use]
    pub const fn is_retryable(&self) -> bool {
        matches!(self, Self::LockInputVerificationInconclusive)
    }
}

fn encode_number(encoder: &mut Encoder, number: &WireNumber) {
    match number {
        WireNumber::Float(value) => encoder.float(*value),
        WireNumber::Integer(value) => encoder.uint(*value),
        WireNumber::Text(value) => encoder.text(value),
    };
}

fn encode_setup_error(encoder: &mut Encoder, error: &SetupError) {
    let pair = |encoder: &mut Encoder, name: &str, first: (&str, u64), second: (&str, u64)| {
        encoder
            .map(1)
            .text(name)
            .map(2)
            .text(first.0)
            .uint(first.1)
            .text(second.0)
            .uint(second.1);
    };
    match error {
        SetupError::InvalidFeeProposal(text) => {
            encoder.map(1).text("InvalidFeeProposal").text(text);
        }
        SetupError::LockInputVerificationFailed => {
            encoder.text("LockInputVerificationFailed");
        }
        SetupError::LockInputVerificationInconclusive => {
            encoder.text("LockInputVerificationInconclusive");
        }
        SetupError::InvalidDleqProof => {
            encoder.text("InvalidDleqProof");
        }
        SetupError::TxLockTooManyInputs { actual, maximum } => {
            pair(
                encoder,
                "TxLockTooManyInputs",
                ("actual", *actual),
                ("maximum", *maximum),
            );
        }
        SetupError::AntiSpamDepositTooSmall { deposit, minimum } => {
            pair(
                encoder,
                "AntiSpamDepositTooSmall",
                ("deposit", *deposit),
                ("minimum", *minimum),
            );
        }
        SetupError::SwapFeesExceedBudget { fees, budget } => {
            pair(
                encoder,
                "SwapFeesExceedBudget",
                ("fees", *fees),
                ("budget", *budget),
            );
        }
        SetupError::TransactionFeeTooLow { fee, estimate } => {
            pair(
                encoder,
                "TransactionFeeTooLow",
                ("fee", *fee),
                ("estimate", *estimate),
            );
        }
        SetupError::AntiSpamDepositRatioTooHigh { ratio, max } => {
            encoder
                .map(1)
                .text("AntiSpamDepositRatioTooHigh")
                .map(2)
                .text("ratio");
            encode_number(encoder, ratio);
            encoder.text("max");
            encode_number(encoder, max);
        }
    }
}

fn decode_setup_error(decoder: &mut Decoder<'_>) -> Result<SetupError, WireError> {
    const WHAT: &str = "setup error";
    let (name, has_value) = variant(decoder, WHAT)?;
    let amounts = |decoder: &mut Decoder<'_>, first: &'static str, second: &'static str| {
        decoder.nested(|d| two_amounts(d, first, second))
    };
    match (name, has_value) {
        ("LockInputVerificationFailed", false) => Ok(SetupError::LockInputVerificationFailed),
        ("LockInputVerificationInconclusive", false) => {
            Ok(SetupError::LockInputVerificationInconclusive)
        }
        ("InvalidDleqProof", false) => Ok(SetupError::InvalidDleqProof),
        ("InvalidFeeProposal", true) => Ok(SetupError::InvalidFeeProposal(bounded_text(
            decoder,
            MAX_TEXT_BYTES,
            "error text",
        )?)),
        ("TxLockTooManyInputs", true) => {
            let (actual, maximum) = amounts(decoder, "actual", "maximum")?;
            Ok(SetupError::TxLockTooManyInputs { actual, maximum })
        }
        ("AntiSpamDepositTooSmall", true) => {
            let (deposit, minimum) = amounts(decoder, "deposit", "minimum")?;
            Ok(SetupError::AntiSpamDepositTooSmall { deposit, minimum })
        }
        ("SwapFeesExceedBudget", true) => {
            let (fees, budget) = amounts(decoder, "fees", "budget")?;
            Ok(SetupError::SwapFeesExceedBudget { fees, budget })
        }
        ("TransactionFeeTooLow", true) => {
            let (fee, estimate) = amounts(decoder, "fee", "estimate")?;
            Ok(SetupError::TransactionFeeTooLow { fee, estimate })
        }
        ("AntiSpamDepositRatioTooHigh", true) => {
            let (mut ratio, mut max) = (None, None);
            decoder.nested(|d| {
                d.record(|key, d| match key {
                    "ratio" => set_once(&mut ratio, d.number()?, "ratio"),
                    "max" => set_once(&mut max, d.number()?, "max"),
                    _ => Ok(false),
                })
            })?;
            Ok(SetupError::AntiSpamDepositRatioTooHigh {
                ratio: required(ratio, "ratio")?,
                max: required(max, "max")?,
            })
        }
        _ => Err(WireError::UnknownVariant(WHAT)),
    }
}

/// Encodes an `Err` envelope the taker may send after a failed Message1
/// check (SET-85). Never used for a purely local failure.
#[must_use]
pub fn encode_setup_error_envelope(error: &SetupError) -> Vec<u8> {
    let mut encoder = Encoder::new();
    encoder.map(1).text("Err");
    encode_setup_error(&mut encoder, error);
    encoder.finish()
}

// ---------------------------------------------------------------------------
// Spot price exchange (SET-17 to SET-19)
// ---------------------------------------------------------------------------

/// The spot price request: the exact value of the shared lock output and
/// the taker's networks (SET-17).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SpotPriceRequest {
    /// The lock amount in sat.
    pub btc: u64,
    /// The networks the taker operates on.
    pub blockchain_network: NetworkPair,
}

/// Encodes the spot price request (SET-17).
#[must_use]
pub fn encode_spot_price_request(request: &SpotPriceRequest) -> Vec<u8> {
    encode_ok(|e| {
        e.map(2)
            .text("btc")
            .uint(request.btc)
            .text("blockchain_network");
        encode_network_pair(e, &request.blockchain_network);
    })
}

/// Decodes a spot price request, as the maker does (SET-17).
pub fn decode_spot_price_request(payload: &[u8]) -> Result<Envelope<SpotPriceRequest>, WireError> {
    decode_envelope(payload, |decoder| {
        let (mut btc, mut network) = (None, None);
        decoder.record(|key, d| match key {
            "btc" => set_once(&mut btc, d.uint()?, "btc"),
            "blockchain_network" => set_once(
                &mut network,
                d.nested(decode_network_pair)?,
                "blockchain_network",
            ),
            _ => Ok(false),
        })?;
        Ok(SpotPriceRequest {
            btc: required(btc, "btc")?,
            blockchain_network: required(network, "blockchain_network")?,
        })
    })
}

/// The maker's answer to the spot price request (SET-18).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SpotPriceResponse {
    /// The XMR the maker will lock for the requested amount, in piconero.
    Xmr(u64),
    /// A refusal.
    Error(SpotPriceError),
}

/// Encodes a spot price response, as the maker does (SET-18).
#[must_use]
pub fn encode_spot_price_response(response: &SpotPriceResponse) -> Vec<u8> {
    encode_ok(|e| match response {
        SpotPriceResponse::Xmr(piconero) => {
            e.map(1).text("Xmr").uint(*piconero);
        }
        SpotPriceResponse::Error(error) => {
            e.map(1).text("Error");
            encode_spot_price_error(e, error);
        }
    })
}

/// Decodes the spot price response (SET-18, SET-19).
pub fn decode_spot_price_response(
    payload: &[u8],
) -> Result<Envelope<SpotPriceResponse>, WireError> {
    const WHAT: &str = "spot price response";
    decode_envelope(payload, |decoder| match variant(decoder, WHAT)? {
        ("Xmr", true) => Ok(SpotPriceResponse::Xmr(decoder.uint()?)),
        ("Error", true) => Ok(SpotPriceResponse::Error(
            decoder.nested(decode_spot_price_error)?,
        )),
        _ => Err(WireError::UnknownVariant(WHAT)),
    })
}

// ---------------------------------------------------------------------------
// Primitive encodings (SET-13 to SET-15)
// ---------------------------------------------------------------------------

fn decode_secp_key(
    decoder: &mut Decoder<'_>,
    what: &'static str,
) -> Result<SecpPublicKey, WireError> {
    Ok(SecpPublicKey::from_bytes(decoder.byte_array::<33>(what)?)?)
}

fn encode_ed25519_key(encoder: &mut Encoder, bytes: &[u8; 32]) {
    encoder.map(1).text("point").byte_array(bytes);
}

/// An ed25519 public key: a one-entry map `point`. Decode-level rule only:
/// it must decompress and re-encode to the same bytes (SET-13).
fn decode_ed25519_key(decoder: &mut Decoder<'_>) -> Result<[u8; 32], WireError> {
    let mut point = None;
    decoder.record(|key, d| match key {
        "point" => set_once(
            &mut point,
            d.byte_array::<32>("ed25519 public key")?,
            "point",
        ),
        _ => Ok(false),
    })?;
    let bytes = required(point, "point")?;
    decompress_canonical(&bytes)?;
    Ok(bytes)
}

fn decode_view_key(decoder: &mut Decoder<'_>) -> Result<MoneroViewKey, WireError> {
    Ok(MoneroViewKey::from_canonical_bytes(
        decoder.fixed_bytes::<32>("view key share")?,
    )?)
}

fn decode_signature(decoder: &mut Decoder<'_>) -> Result<Signature, WireError> {
    Ok(Signature::from_bytes(
        decoder.byte_array::<64>("signature")?,
    )?)
}

fn decode_encrypted_signature(decoder: &mut Decoder<'_>) -> Result<EncryptedSignature, WireError> {
    Ok(EncryptedSignature::from_bytes(
        decoder.byte_array::<162>("adaptor signature")?,
    )?)
}

fn optional<T>(
    decoder: &mut Decoder<'_>,
    value: impl FnOnce(&mut Decoder<'_>) -> Result<T, WireError>,
) -> Result<Option<T>, WireError> {
    if decoder.peek_null() {
        decoder.null()?;
        Ok(None)
    } else {
        value(decoder).map(Some)
    }
}

fn encode_optional_signature(encoder: &mut Encoder, signature: Option<&Signature>) {
    match signature {
        Some(signature) => encoder.byte_array(&signature.to_bytes()),
        None => encoder.null(),
    };
}

fn encode_scalar_pair(encoder: &mut Encoder, secp: &[u8; 32], ed25519: &[u8; 32]) {
    encoder.array(2).byte_array(secp).byte_array(ed25519);
}

fn decode_scalar_pair(decoder: &mut Decoder<'_>) -> Result<([u8; 32], [u8; 32]), WireError> {
    decoder.array_exact(2, "scalar pair")?;
    decoder.nested(|d| {
        Ok((
            d.byte_array::<32>("secp256k1 scalar")?,
            d.byte_array::<32>("ed25519 scalar")?,
        ))
    })
}

/// Encodes a cross-curve proof (SET-15, XMR-40).
pub(crate) fn encode_proof(encoder: &mut Encoder, proof: &CrossCurveProof) {
    let raw = proof.to_raw();
    encoder.map(3).text("sum_blindings");
    encode_scalar_pair(encoder, &raw.sum_blinding_secp, &raw.sum_blinding_ed25519);
    encoder.text("commitments").array(raw.commitments.len());
    for (secp, ed25519) in &raw.commitments {
        encoder.array(2).byte_array(secp).byte_array(ed25519);
    }
    encoder
        .text("proof")
        .map(2)
        .text("challenge")
        .byte_array(&raw.challenge);
    encoder
        .text("response")
        .array(2)
        .array(raw.bit_responses.len());
    for bit in &raw.bit_responses {
        encoder.array(2).array(2);
        encode_scalar_pair(encoder, &bit.z0_secp, &bit.z0_ed25519);
        encoder.byte_array(&bit.e0);
        encode_scalar_pair(encoder, &bit.z1_secp, &bit.z1_ed25519);
    }
    encode_scalar_pair(encoder, &raw.z_secp, &raw.z_ed25519);
}

/// Decodes a cross-curve proof and validates every element (SET-15, XMR-39,
/// XMR-40). Both lists must have exactly 252 entries; the count is checked
/// before anything is allocated.
pub(crate) fn decode_proof(decoder: &mut Decoder<'_>) -> Result<CrossCurveProof, WireError> {
    let (mut sum_blindings, mut commitments, mut inner) = (None, None, None);
    decoder.record(|key, d| match key {
        "sum_blindings" => set_once(
            &mut sum_blindings,
            d.nested(decode_scalar_pair)?,
            "sum_blindings",
        ),
        "commitments" => {
            d.array_exact(PROOF_BITS, "commitments")?;
            let list = d.nested(|d| {
                let mut list = Vec::with_capacity(PROOF_BITS);
                for _ in 0..PROOF_BITS {
                    d.array_exact(2, "commitment pair")?;
                    list.push((
                        d.byte_array::<33>("secp256k1 commitment")?,
                        d.byte_array::<32>("ed25519 commitment")?,
                    ));
                }
                Ok(list)
            })?;
            set_once(&mut commitments, list, "commitments")
        }
        "proof" => set_once(&mut inner, d.nested(decode_proof_core)?, "proof"),
        _ => Ok(false),
    })?;
    let (sum_blinding_secp, sum_blinding_ed25519) = required(sum_blindings, "sum_blindings")?;
    let (challenge, bit_responses, (z_secp, z_ed25519)) = required(inner, "proof")?;
    let raw = RawCrossCurveProof {
        sum_blinding_secp,
        sum_blinding_ed25519,
        commitments: required(commitments, "commitments")?,
        challenge,
        bit_responses,
        z_secp,
        z_ed25519,
    };
    Ok(CrossCurveProof::from_raw(&raw)?)
}

type ProofCore = ([u8; 31], Vec<RawBitResponse>, ([u8; 32], [u8; 32]));

fn decode_proof_core(decoder: &mut Decoder<'_>) -> Result<ProofCore, WireError> {
    let (mut challenge, mut response) = (None, None);
    decoder.record(|key, d| match key {
        "challenge" => set_once(
            &mut challenge,
            d.byte_array::<31>("proof challenge")?,
            "challenge",
        ),
        "response" => {
            d.array_exact(2, "proof response")?;
            let value = d.nested(|d| {
                d.array_exact(PROOF_BITS, "bit responses")?;
                let bits = d.nested(|d| {
                    let mut bits = Vec::with_capacity(PROOF_BITS);
                    for _ in 0..PROOF_BITS {
                        d.array_exact(2, "bit response")?;
                        d.array_exact(2, "bit response left")?;
                        let (z0_secp, z0_ed25519) = decode_scalar_pair(d)?;
                        let e0 = d.byte_array::<31>("bit challenge")?;
                        let (z1_secp, z1_ed25519) = decode_scalar_pair(d)?;
                        bits.push(RawBitResponse {
                            z0_secp,
                            z0_ed25519,
                            e0,
                            z1_secp,
                            z1_ed25519,
                        });
                    }
                    Ok(bits)
                })?;
                Ok((bits, decode_scalar_pair(d)?))
            })?;
            set_once(&mut response, value, "response")
        }
        _ => Ok(false),
    })?;
    let (bits, last) = required(response, "response")?;
    Ok((required(challenge, "challenge")?, bits, last))
}

// ---------------------------------------------------------------------------
// Message0 (SET-24)
// ---------------------------------------------------------------------------

/// Message0, taker to maker (SET-24).
#[derive(Clone, Debug)]
pub struct Message0 {
    /// Identifier chosen by the taker.
    pub swap_id: SwapId,
    /// `B`, the taker's Bitcoin key.
    pub b: SecpPublicKey,
    /// `S_b^Q`, the taker's Monero spend key share.
    pub s_b_monero: MoneroPublicShare,
    /// `S_b^P`, the same secret on secp256k1.
    pub s_b_bitcoin: SecpPublicKey,
    /// Proof that the two share one discrete log.
    pub dleq_proof_s_b: CrossCurveProof,
    /// `v_b`, sent in the clear by design.
    pub v_b: MoneroViewKey,
    /// Destination of every refund path.
    pub refund_address: String,
}

/// Encodes Message0 (SET-24). The result is about 110 kilobytes (SET-5).
#[must_use]
pub fn encode_message0(message: &Message0) -> Vec<u8> {
    encode_ok(|e| {
        e.map(7).text("swap_id").bytes(message.swap_id.as_bytes());
        e.text("B").byte_array(&message.b.to_bytes());
        e.text("S_b_monero");
        encode_ed25519_key(e, &message.s_b_monero.to_bytes());
        e.text("S_b_bitcoin")
            .byte_array(&message.s_b_bitcoin.to_bytes());
        e.text("dleq_proof_s_b");
        encode_proof(e, &message.dleq_proof_s_b);
        e.text("v_b").bytes(message.v_b.to_bytes().as_slice());
        e.text("refund_address").text(&message.refund_address);
    })
}

/// Message0 as the maker decodes it: decode-level rules only (SET-24, SET-25).
#[derive(Clone, Debug)]
pub struct DecodedMessage0 {
    /// Identifier chosen by the taker.
    pub swap_id: SwapId,
    /// `B`.
    pub b: SecpPublicKey,
    /// `S_b^Q` as canonical point bytes.
    pub s_b_monero: [u8; 32],
    /// `S_b^P`.
    pub s_b_bitcoin: SecpPublicKey,
    /// The proof.
    pub dleq_proof_s_b: CrossCurveProof,
    /// `v_b`.
    pub v_b: MoneroViewKey,
    /// The refund address string.
    pub refund_address: String,
}

/// Decodes Message0, as the maker does (SET-24).
pub fn decode_message0(payload: &[u8]) -> Result<Envelope<DecodedMessage0>, WireError> {
    decode_envelope(payload, |decoder| {
        let (mut swap_id, mut b, mut s_monero, mut s_bitcoin) = (None, None, None, None);
        let (mut proof, mut v_b, mut refund) = (None, None, None);
        decoder.record(|key, d| match key {
            "swap_id" => set_once(
                &mut swap_id,
                d.fixed_bytes::<16>("swap identifier")?,
                "swap_id",
            ),
            "B" => set_once(&mut b, decode_secp_key(d, "B")?, "B"),
            "S_b_monero" => set_once(&mut s_monero, d.nested(decode_ed25519_key)?, "S_b_monero"),
            "S_b_bitcoin" => set_once(
                &mut s_bitcoin,
                decode_secp_key(d, "S_b_bitcoin")?,
                "S_b_bitcoin",
            ),
            "dleq_proof_s_b" => set_once(&mut proof, d.nested(decode_proof)?, "dleq_proof_s_b"),
            "v_b" => set_once(&mut v_b, decode_view_key(d)?, "v_b"),
            "refund_address" => set_once(
                &mut refund,
                bounded_text(d, MAX_ADDRESS_BYTES, "address")?,
                "refund_address",
            ),
            _ => Ok(false),
        })?;
        Ok(DecodedMessage0 {
            swap_id: SwapId::from_bytes(required(swap_id, "swap_id")?),
            b: required(b, "B")?,
            s_b_monero: required(s_monero, "S_b_monero")?,
            s_b_bitcoin: required(s_bitcoin, "S_b_bitcoin")?,
            dleq_proof_s_b: required(proof, "dleq_proof_s_b")?,
            v_b: required(v_b, "v_b")?,
            refund_address: required(refund, "refund_address")?,
        })
    })
}

// ---------------------------------------------------------------------------
// Message1 (SET-28)
// ---------------------------------------------------------------------------

/// Message1, maker to taker, after the decode-level rules of SET-13 to
/// SET-15 (SET-28, SET-29 check 1). Nothing in it is trusted yet.
#[derive(Clone, Debug)]
pub struct Message1 {
    /// `A`, the maker's Bitcoin key.
    pub a: SecpPublicKey,
    /// `S_a^Q` as canonical point bytes; subgroup membership is SET-29 check 9.
    pub s_a_monero: [u8; 32],
    /// `S_a^P`.
    pub s_a_bitcoin: SecpPublicKey,
    /// Proof for `(S_a^P, S_a^Q)`.
    pub dleq_proof_s_a: CrossCurveProof,
    /// `v_a`.
    pub v_a: MoneroViewKey,
    /// Where the maker redeems.
    pub redeem_address: String,
    /// Where the maker punishes.
    pub punish_address: String,
    /// Proposed rate in sat per 1,000 vB.
    pub fee_rate: u64,
    /// Redeem fee multiplier in hundredths, 200 to 400.
    pub redeem_multiplier: u64,
    /// The anti-spam deposit in sat; zero selects the full refund variant.
    pub amnesty_amount: u64,
}

/// Encodes Message1, as the maker does (SET-28).
#[must_use]
pub fn encode_message1(message: &Message1) -> Vec<u8> {
    encode_ok(|e| {
        e.map(10).text("A").byte_array(&message.a.to_bytes());
        e.text("S_a_monero");
        encode_ed25519_key(e, &message.s_a_monero);
        e.text("S_a_bitcoin")
            .byte_array(&message.s_a_bitcoin.to_bytes());
        e.text("dleq_proof_s_a");
        encode_proof(e, &message.dleq_proof_s_a);
        e.text("v_a").bytes(message.v_a.to_bytes().as_slice());
        e.text("redeem_address").text(&message.redeem_address);
        e.text("punish_address").text(&message.punish_address);
        e.text("fee_rate").uint(message.fee_rate);
        e.text("redeem_multiplier").uint(message.redeem_multiplier);
        e.text("amnesty_amount").uint(message.amnesty_amount);
    })
}

/// Decodes Message1 (SET-28, SET-29 check 1). A multiplier outside 200 to
/// 400 is a decode failure, as on the maker's own type.
pub fn decode_message1(payload: &[u8]) -> Result<Envelope<Message1>, WireError> {
    decode_envelope(payload, |decoder| {
        let (mut a, mut s_monero, mut s_bitcoin, mut proof, mut v_a) =
            (None, None, None, None, None);
        let (mut redeem, mut punish, mut rate, mut multiplier, mut amnesty) =
            (None, None, None, None, None);
        decoder.record(|key, d| match key {
            "A" => set_once(&mut a, decode_secp_key(d, "A")?, "A"),
            "S_a_monero" => set_once(&mut s_monero, d.nested(decode_ed25519_key)?, "S_a_monero"),
            "S_a_bitcoin" => set_once(
                &mut s_bitcoin,
                decode_secp_key(d, "S_a_bitcoin")?,
                "S_a_bitcoin",
            ),
            "dleq_proof_s_a" => set_once(&mut proof, d.nested(decode_proof)?, "dleq_proof_s_a"),
            "v_a" => set_once(&mut v_a, decode_view_key(d)?, "v_a"),
            "redeem_address" => set_once(
                &mut redeem,
                bounded_text(d, MAX_ADDRESS_BYTES, "address")?,
                "redeem_address",
            ),
            "punish_address" => set_once(
                &mut punish,
                bounded_text(d, MAX_ADDRESS_BYTES, "address")?,
                "punish_address",
            ),
            "fee_rate" => set_once(&mut rate, d.uint()?, "fee_rate"),
            "redeem_multiplier" => set_once(&mut multiplier, d.uint()?, "redeem_multiplier"),
            "amnesty_amount" => set_once(&mut amnesty, d.uint()?, "amnesty_amount"),
            _ => Ok(false),
        })?;
        let redeem_multiplier = required(multiplier, "redeem_multiplier")?;
        if !(REDEEM_MULTIPLIER_MIN..=REDEEM_MULTIPLIER_MAX).contains(&redeem_multiplier) {
            return Err(WireError::InvalidValue(
                "redeem multiplier is outside 200 to 400 (SET-28)",
            ));
        }
        Ok(Message1 {
            a: required(a, "A")?,
            s_a_monero: required(s_monero, "S_a_monero")?,
            s_a_bitcoin: required(s_bitcoin, "S_a_bitcoin")?,
            dleq_proof_s_a: required(proof, "dleq_proof_s_a")?,
            v_a: required(v_a, "v_a")?,
            redeem_address: required(redeem, "redeem_address")?,
            punish_address: required(punish, "punish_address")?,
            fee_rate: required(rate, "fee_rate")?,
            redeem_multiplier,
            amnesty_amount: required(amnesty, "amnesty_amount")?,
        })
    })
}

// ---------------------------------------------------------------------------
// Message2 (SET-40 to SET-46)
// ---------------------------------------------------------------------------

fn encode_tx_out(encoder: &mut Encoder, output: &TxOut) {
    encoder
        .map(2)
        .text("value")
        .uint(output.value)
        .text("script_pubkey")
        .bytes(&output.script_pubkey);
}

fn decode_tx_out(decoder: &mut Decoder<'_>) -> Result<TxOut, WireError> {
    let (mut value, mut script) = (None, None);
    decoder.record(|key, d| match key {
        "value" => set_once(&mut value, d.uint()?, "value"),
        "script_pubkey" => set_once(&mut script, d.bytes()?.to_vec(), "script_pubkey"),
        _ => Ok(false),
    })?;
    Ok(TxOut {
        value: required(value, "value")?,
        script_pubkey: required(script, "script_pubkey")?,
    })
}

/// The unsigned transaction map (SET-41).
fn encode_unsigned_tx(encoder: &mut Encoder, tx: &Transaction) {
    // The version is a signed 32-bit integer in the maker's model.
    let version = i64::from(i32::from_le_bytes(tx.version.to_le_bytes()));
    encoder
        .map(4)
        .text("version")
        .int(version)
        .text("lock_time")
        .uint(u64::from(tx.lock_time));
    encoder.text("input").array(tx.inputs.len());
    for input in &tx.inputs {
        encoder.map(4).text("previous_output").map(2);
        encoder
            .text("txid")
            .bytes(&input.previous_output.txid.to_consensus_bytes());
        encoder
            .text("vout")
            .uint(u64::from(input.previous_output.vout));
        // SET-41: both MUST be empty in the transaction sent in setup.
        encoder.text("script_sig").bytes(&[]);
        encoder.text("sequence").uint(u64::from(input.sequence));
        encoder.text("witness").array(0);
    }
    encoder.text("output").array(tx.outputs.len());
    for output in &tx.outputs {
        encode_tx_out(encoder, output);
    }
}

fn decode_u32(decoder: &mut Decoder<'_>) -> Result<u32, WireError> {
    u32::try_from(decoder.uint()?)
        .map_err(|_| WireError::InvalidValue("value does not fit 32 bits"))
}

fn decode_unsigned_tx(decoder: &mut Decoder<'_>) -> Result<Transaction, WireError> {
    let (mut version, mut lock_time, mut inputs, mut outputs) = (None, None, None, None);
    decoder.record(|key, d| match key {
        "version" => {
            let value = i32::try_from(d.int()?)
                .map_err(|_| WireError::InvalidValue("transaction version does not fit 32 bits"))?;
            set_once(
                &mut version,
                u32::from_le_bytes(value.to_le_bytes()),
                "version",
            )
        }
        "lock_time" => set_once(&mut lock_time, decode_u32(d)?, "lock_time"),
        "input" => {
            let count = d.array()?;
            let list = d.nested(|d| {
                let mut list = Vec::with_capacity(count);
                for _ in 0..count {
                    list.push(decode_tx_in(d)?);
                }
                Ok(list)
            })?;
            set_once(&mut inputs, list, "input")
        }
        "output" => {
            let count = d.array()?;
            let list = d.nested(|d| {
                let mut list = Vec::with_capacity(count);
                for _ in 0..count {
                    list.push(decode_tx_out(d)?);
                }
                Ok(list)
            })?;
            set_once(&mut outputs, list, "output")
        }
        _ => Ok(false),
    })?;
    Ok(Transaction {
        version: required(version, "version")?,
        lock_time: required(lock_time, "lock_time")?,
        inputs: required(inputs, "input")?,
        outputs: required(outputs, "output")?,
    })
}

fn decode_tx_in(decoder: &mut Decoder<'_>) -> Result<TxIn, WireError> {
    let (mut previous, mut script_sig, mut sequence, mut witness) = (None, None, None, None);
    decoder.record(|key, d| match key {
        "previous_output" => {
            let (mut txid, mut vout) = (None, None);
            d.nested(|d| {
                d.record(|key, d| match key {
                    "txid" => set_once(&mut txid, d.fixed_bytes::<32>("txid")?, "txid"),
                    "vout" => set_once(&mut vout, decode_u32(d)?, "vout"),
                    _ => Ok(false),
                })
            })?;
            let outpoint = OutPoint {
                txid: Txid::from_consensus_bytes(required(txid, "txid")?),
                vout: required(vout, "vout")?,
            };
            set_once(&mut previous, outpoint, "previous_output")
        }
        "script_sig" => set_once(&mut script_sig, d.bytes()?.to_vec(), "script_sig"),
        "sequence" => set_once(&mut sequence, decode_u32(d)?, "sequence"),
        "witness" => {
            let count = d.array()?;
            let items = d.nested(|d| {
                let mut items = Vec::with_capacity(count);
                for _ in 0..count {
                    items.push(d.bytes()?.to_vec());
                }
                Ok(items)
            })?;
            set_once(&mut witness, items, "witness")
        }
        _ => Ok(false),
    })?;
    Ok(TxIn {
        previous_output: required(previous, "previous_output")?,
        script_sig: required(script_sig, "script_sig")?,
        sequence: required(sequence, "sequence")?,
        witness: required(witness, "witness")?,
    })
}

/// One PSBT input map: twenty-one entries, of which the taker sets only
/// `witness_utxo` (SET-42).
fn encode_psbt_input(encoder: &mut Encoder, witness_utxo: &TxOut) {
    encoder.map(21);
    encoder.text("non_witness_utxo").null();
    encoder.text("witness_utxo");
    encode_tx_out(encoder, witness_utxo);
    encoder.text("partial_sigs").map(0);
    encoder.text("sighash_type").null();
    encoder.text("redeem_script").null();
    encoder.text("witness_script").null();
    encoder.text("bip32_derivation").map(0);
    encoder.text("final_script_sig").null();
    encoder.text("final_script_witness").null();
    encoder.text("ripemd160_preimages").map(0);
    encoder.text("sha256_preimages").map(0);
    encoder.text("hash160_preimages").map(0);
    encoder.text("hash256_preimages").map(0);
    encoder.text("tap_key_sig").null();
    encoder.text("tap_script_sigs").map(0);
    encoder.text("tap_scripts").map(0);
    encoder.text("tap_key_origins").map(0);
    encoder.text("tap_internal_key").null();
    encoder.text("tap_merkle_root").null();
    encoder.text("proprietary").map(0);
    encoder.text("unknown").map(0);
}

/// One PSBT output map: eight entries, all empty (SET-43).
fn encode_psbt_output(encoder: &mut Encoder) {
    encoder.map(8);
    encoder.text("redeem_script").null();
    encoder.text("witness_script").null();
    encoder.text("bip32_derivation").map(0);
    encoder.text("tap_internal_key").null();
    encoder.text("tap_tree").null();
    encoder.text("tap_key_origins").map(0);
    encoder.text("proprietary").map(0);
    encoder.text("unknown").map(0);
}

/// Encodes Message2: the unsigned lock transaction as a structured PSBT with
/// one witness UTXO per input, and one ownership proof per input in input
/// order (SET-40 to SET-46).
///
/// `prevouts` and `proofs` must each have one entry per input; the caller
/// obtains them from a [`crate::bitcoin::lock::CheckedLock`].
#[must_use]
pub fn encode_message2(tx: &Transaction, prevouts: &[TxOut], proofs: &[OwnershipProof]) -> Vec<u8> {
    encode_ok(|e| {
        e.map(2).text("tx_lock_psbt").map(7);
        e.text("unsigned_tx");
        encode_unsigned_tx(e, tx);
        e.text("version").uint(0);
        e.text("xpub").map(0);
        e.text("proprietary").map(0);
        e.text("unknown").map(0);
        e.text("inputs").array(prevouts.len());
        for prevout in prevouts {
            encode_psbt_input(e, prevout);
        }
        e.text("outputs").array(tx.outputs.len());
        for _ in &tx.outputs {
            encode_psbt_output(e);
        }
        e.text("tx_lock_proofs").array(proofs.len());
        for proof in proofs {
            e.map(2)
                .text("public_key")
                .byte_array(&proof.public_key().to_bytes());
            e.text("signature").bytes(proof.signature_der());
        }
    })
}

/// Message2 reduced to what the maker keeps: the unsigned transaction, the
/// witness UTXO of each input and the proofs (SET-48).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DecodedMessage2 {
    /// The unsigned lock transaction.
    pub unsigned_tx: Transaction,
    /// The witness UTXO of each input map, `None` where absent.
    pub witness_utxos: Vec<Option<TxOut>>,
    /// Number of PSBT output maps.
    pub output_maps: usize,
    /// The ownership proofs in input order.
    pub proofs: Vec<OwnershipProof>,
}

/// Decodes Message2, as the maker does (SET-40, SET-48).
pub fn decode_message2(payload: &[u8]) -> Result<Envelope<DecodedMessage2>, WireError> {
    decode_envelope(payload, |decoder| {
        let (mut psbt, mut proofs) = (None, None);
        decoder.record(|key, d| match key {
            "tx_lock_psbt" => set_once(&mut psbt, d.nested(decode_psbt)?, "tx_lock_psbt"),
            "tx_lock_proofs" => {
                let count = d.array()?;
                let list = d.nested(|d| {
                    let mut list = Vec::with_capacity(count);
                    for _ in 0..count {
                        let (mut public_key, mut signature) = (None, None);
                        d.record(|key, d| match key {
                            "public_key" => set_once(
                                &mut public_key,
                                decode_secp_key(d, "public_key")?,
                                "public_key",
                            ),
                            "signature" => {
                                set_once(&mut signature, d.bytes()?.to_vec(), "signature")
                            }
                            _ => Ok(false),
                        })?;
                        list.push(OwnershipProof::from_wallet(
                            required(public_key, "public_key")?,
                            required(signature, "signature")?,
                        ));
                    }
                    Ok(list)
                })?;
                set_once(&mut proofs, list, "tx_lock_proofs")
            }
            _ => Ok(false),
        })?;
        let (unsigned_tx, witness_utxos, output_maps) = required(psbt, "tx_lock_psbt")?;
        Ok(DecodedMessage2 {
            unsigned_tx,
            witness_utxos,
            output_maps,
            proofs: required(proofs, "tx_lock_proofs")?,
        })
    })
}

fn decode_psbt(
    decoder: &mut Decoder<'_>,
) -> Result<(Transaction, Vec<Option<TxOut>>, usize), WireError> {
    let (mut tx, mut inputs, mut outputs) = (None, None, None);
    decoder.record(|key, d| match key {
        "unsigned_tx" => set_once(&mut tx, d.nested(decode_unsigned_tx)?, "unsigned_tx"),
        "inputs" => {
            let count = d.array()?;
            let list = d.nested(|d| {
                let mut list = Vec::with_capacity(count);
                for _ in 0..count {
                    let mut utxo = None;
                    d.record(|key, d| match key {
                        "witness_utxo" => {
                            let value = optional(d, |d| d.nested(decode_tx_out))?;
                            set_once(&mut utxo, value, "witness_utxo")
                        }
                        _ => Ok(false),
                    })?;
                    list.push(utxo.flatten());
                }
                Ok(list)
            })?;
            set_once(&mut inputs, list, "inputs")
        }
        "outputs" => {
            let count = d.array()?;
            d.nested(|d| {
                for _ in 0..count {
                    d.skip()?;
                }
                Ok(())
            })?;
            set_once(&mut outputs, count, "outputs")
        }
        _ => Ok(false),
    })?;
    Ok((
        required(tx, "unsigned_tx")?,
        required(inputs, "inputs")?,
        required(outputs, "outputs")?,
    ))
}

// ---------------------------------------------------------------------------
// Message3 (SET-52)
// ---------------------------------------------------------------------------

/// Message3, maker to taker: the maker's signatures for cancel and refund
/// (SET-52). Decoded, not yet verified.
#[derive(Clone, Debug, PartialEq)]
pub struct Message3 {
    /// The maker's signature on the cancel transaction.
    pub tx_cancel_sig: Signature,
    /// The maker's adaptor signature on the full refund, if any.
    pub tx_full_refund_encsig: Option<EncryptedSignature>,
    /// The maker's adaptor signature on the partial refund, if any.
    pub tx_partial_refund_encsig: Option<EncryptedSignature>,
    /// The maker's signature on the reclaim transaction, if any.
    pub tx_reclaim_sig: Option<Signature>,
}

/// Encodes Message3, as the maker does (SET-52).
#[must_use]
pub fn encode_message3(message: &Message3) -> Vec<u8> {
    let encsig = |e: &mut Encoder, value: Option<&EncryptedSignature>| {
        match value {
            Some(value) => e.byte_array(&value.to_bytes()),
            None => e.null(),
        };
    };
    encode_ok(|e| {
        e.map(4)
            .text("tx_cancel_sig")
            .byte_array(&message.tx_cancel_sig.to_bytes());
        e.text("tx_full_refund_encsig");
        encsig(e, message.tx_full_refund_encsig.as_ref());
        e.text("tx_partial_refund_encsig");
        encsig(e, message.tx_partial_refund_encsig.as_ref());
        e.text("tx_reclaim_sig");
        encode_optional_signature(e, message.tx_reclaim_sig.as_ref());
    })
}

/// Decodes Message3 (SET-52). An optional entry is absent when its value is
/// `null` or its key is missing (SET-10).
pub fn decode_message3(payload: &[u8]) -> Result<Envelope<Message3>, WireError> {
    decode_envelope(payload, |decoder| {
        let (mut cancel, mut full, mut partial, mut reclaim) = (None, None, None, None);
        decoder.record(|key, d| match key {
            "tx_cancel_sig" => set_once(&mut cancel, decode_signature(d)?, "tx_cancel_sig"),
            "tx_full_refund_encsig" => set_once(
                &mut full,
                optional(d, decode_encrypted_signature)?,
                "tx_full_refund_encsig",
            ),
            "tx_partial_refund_encsig" => set_once(
                &mut partial,
                optional(d, decode_encrypted_signature)?,
                "tx_partial_refund_encsig",
            ),
            "tx_reclaim_sig" => set_once(
                &mut reclaim,
                optional(d, decode_signature)?,
                "tx_reclaim_sig",
            ),
            _ => Ok(false),
        })?;
        Ok(Message3 {
            tx_cancel_sig: required(cancel, "tx_cancel_sig")?,
            tx_full_refund_encsig: full.flatten(),
            tx_partial_refund_encsig: partial.flatten(),
            tx_reclaim_sig: reclaim.flatten(),
        })
    })
}

// ---------------------------------------------------------------------------
// Message4 (SET-56)
// ---------------------------------------------------------------------------

/// Message4, taker to maker: the taker's signatures (SET-56).
#[derive(Clone, Debug, PartialEq)]
pub struct Message4 {
    /// The taker's signature on the punish transaction.
    pub tx_punish_sig: Signature,
    /// The taker's signature on the cancel transaction.
    pub tx_cancel_sig: Signature,
    /// The taker's signature on the early refund transaction.
    pub tx_early_refund_sig: Signature,
    /// The taker's signature on the reclaim transaction; present with a deposit.
    pub tx_reclaim_sig: Option<Signature>,
    /// The taker's signature on the withhold transaction; present with a deposit.
    pub tx_withhold_sig: Option<Signature>,
    /// The taker's signature on the mercy transaction; present with a deposit.
    pub tx_mercy_sig: Option<Signature>,
}

/// Encodes Message4 (SET-56). Absent signatures are sent as `null`; their
/// keys are always present.
#[must_use]
pub fn encode_message4(message: &Message4) -> Vec<u8> {
    encode_ok(|e| {
        e.map(6)
            .text("tx_punish_sig")
            .byte_array(&message.tx_punish_sig.to_bytes());
        e.text("tx_cancel_sig")
            .byte_array(&message.tx_cancel_sig.to_bytes());
        e.text("tx_early_refund_sig")
            .byte_array(&message.tx_early_refund_sig.to_bytes());
        e.text("tx_reclaim_sig");
        encode_optional_signature(e, message.tx_reclaim_sig.as_ref());
        e.text("tx_withhold_sig");
        encode_optional_signature(e, message.tx_withhold_sig.as_ref());
        e.text("tx_mercy_sig");
        encode_optional_signature(e, message.tx_mercy_sig.as_ref());
    })
}

/// Decodes Message4, as the maker does (SET-56).
pub fn decode_message4(payload: &[u8]) -> Result<Envelope<Message4>, WireError> {
    decode_envelope(payload, |decoder| {
        let (mut punish, mut cancel, mut early) = (None, None, None);
        let (mut reclaim, mut withhold, mut mercy) = (None, None, None);
        decoder.record(|key, d| match key {
            "tx_punish_sig" => set_once(&mut punish, decode_signature(d)?, "tx_punish_sig"),
            "tx_cancel_sig" => set_once(&mut cancel, decode_signature(d)?, "tx_cancel_sig"),
            "tx_early_refund_sig" => {
                set_once(&mut early, decode_signature(d)?, "tx_early_refund_sig")
            }
            "tx_reclaim_sig" => set_once(
                &mut reclaim,
                optional(d, decode_signature)?,
                "tx_reclaim_sig",
            ),
            "tx_withhold_sig" => set_once(
                &mut withhold,
                optional(d, decode_signature)?,
                "tx_withhold_sig",
            ),
            "tx_mercy_sig" => set_once(&mut mercy, optional(d, decode_signature)?, "tx_mercy_sig"),
            _ => Ok(false),
        })?;
        Ok(Message4 {
            tx_punish_sig: required(punish, "tx_punish_sig")?,
            tx_cancel_sig: required(cancel, "tx_cancel_sig")?,
            tx_early_refund_sig: required(early, "tx_early_refund_sig")?,
            tx_reclaim_sig: reclaim.flatten(),
            tx_withhold_sig: withhold.flatten(),
            tx_mercy_sig: mercy.flatten(),
        })
    })
}

// ---------------------------------------------------------------------------
// Decision and persistence confirmation (SET-63, SET-68)
// ---------------------------------------------------------------------------

/// The taker's decision after Message4 (SET-63).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    /// The taker will lock; the maker persists the swap.
    Commit,
    /// The taker will not lock; the maker releases the inputs.
    Abort,
}

/// Encodes the decision (SET-63).
#[must_use]
pub fn encode_decision(decision: Decision) -> Vec<u8> {
    encode_ok(|e| {
        e.text(match decision {
            Decision::Commit => "Commit",
            Decision::Abort => "Abort",
        });
    })
}

/// Decodes a decision, as the maker does (SET-63).
pub fn decode_decision(payload: &[u8]) -> Result<Envelope<Decision>, WireError> {
    decode_envelope(payload, |decoder| match decoder.text()? {
        "Commit" => Ok(Decision::Commit),
        "Abort" => Ok(Decision::Abort),
        _ => Err(WireError::UnknownVariant("decision")),
    })
}

/// Encodes the persistence confirmation, as the maker does (SET-68).
#[must_use]
pub fn encode_persistence_confirmation() -> Vec<u8> {
    encode_ok(|e| {
        e.null();
    })
}

/// Decodes the persistence confirmation: an `Ok` envelope around an empty
/// record (SET-68). An `Err` envelope is decodable here (SET-84).
pub fn decode_persistence_confirmation(payload: &[u8]) -> Result<Envelope<()>, WireError> {
    decode_envelope(payload, Decoder::null)
}

#[cfg(test)]
pub(crate) mod tests {
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};

    use super::*;
    use crate::{
        bitcoin::{
            graph::tests::parties,
            lock::tests::{funded_lock, wallet_key},
            script::SharedScript,
        },
        crypto::{adaptor, dleq, ecdsa},
        keys::{BitcoinSecretKey, CrossCurveSecret},
    };

    fn hex(text: &str) -> Vec<u8> {
        assert_eq!(text.len() % 2, 0);
        (0..text.len() / 2)
            .map(|index| u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).expect("hex"))
            .collect()
    }

    fn mainnet() -> NetworkPair {
        NetworkPair {
            bitcoin: "Mainnet".to_owned(),
            monero: "Mainnet".to_owned(),
        }
    }

    fn signature(seed: u8) -> Signature {
        ecdsa::sign(
            &BitcoinSecretKey::random(&mut ChaCha20Rng::from_seed([seed; 32])),
            &[seed; 32],
        )
    }

    fn encsig(seed: u8) -> EncryptedSignature {
        let mut rng = ChaCha20Rng::from_seed([seed; 32]);
        let key = BitcoinSecretKey::random(&mut rng);
        adaptor::encrypted_sign(
            &key,
            &CrossCurveSecret::random(&mut rng).public_secp(),
            &[seed; 32],
        )
    }

    pub(crate) fn message0() -> Message0 {
        let (secret, proof) = dleq::tests::shared();
        let mut rng = ChaCha20Rng::from_seed([0x70; 32]);
        Message0 {
            swap_id: SwapId::from_bytes([0x11; 16]),
            b: BitcoinSecretKey::random(&mut rng).public_key(),
            s_b_monero: secret.public_ed25519(),
            s_b_bitcoin: secret.public_secp(),
            dleq_proof_s_b: proof.clone(),
            v_b: MoneroViewKey::random(&mut rng),
            refund_address: "bc1qexampleaddress".to_owned(),
        }
    }

    pub(crate) fn message1() -> Message1 {
        let (secret, proof) = dleq::tests::shared();
        let mut rng = ChaCha20Rng::from_seed([0x71; 32]);
        Message1 {
            a: BitcoinSecretKey::random(&mut rng).public_key(),
            s_a_monero: secret.public_ed25519().to_bytes(),
            s_a_bitcoin: secret.public_secp(),
            dleq_proof_s_a: proof.clone(),
            v_a: MoneroViewKey::random(&mut rng),
            redeem_address: "bc1qredeem".to_owned(),
            punish_address: "bc1qpunish".to_owned(),
            fee_rate: 2500,
            redeem_multiplier: 250,
            amnesty_amount: 12_345,
        }
    }

    #[test]
    fn specification_examples_encode_byte_for_byte() {
        // SET-17: mainnet, 1,000,000 sat; 65 bytes.
        let request = encode_spot_price_request(&SpotPriceRequest {
            btc: 1_000_000,
            blockchain_network: mainnet(),
        });
        assert_eq!(
            request,
            hex("a1624f6ba2636274631a000f424072626c6f636b636861696e5f6e6574776f726ba267626974636f696e674d61696e6e6574666d6f6e65726f674d61696e6e6574")
        );
        assert_eq!(request.len(), 65);
        // SET-18: an offer of 5 XMR.
        assert_eq!(
            encode_spot_price_response(&SpotPriceResponse::Xmr(5_000_000_000_000)),
            hex("a1624f6ba163586d721b0000048c27395000")
        );
        // SET-19.
        assert_eq!(
            encode_spot_price_response(&SpotPriceResponse::Error(SpotPriceError::NoSwapsAccepted)),
            hex("a1624f6ba1654572726f726f4e6f53776170734163636570746564")
        );
        assert_eq!(
            encode_spot_price_response(&SpotPriceResponse::Error(SpotPriceError::AmountBelowMinimum {
                min: 100_000,
                buy: 50_000
            })),
            hex("a1624f6ba1654572726f72a172416d6f756e7442656c6f774d696e696d756da2636d696e1a000186a06362757919c350")
        );
        // SET-63.
        assert_eq!(
            encode_decision(Decision::Commit),
            hex("a1624f6b66436f6d6d6974")
        );
        assert_eq!(
            encode_decision(Decision::Abort),
            hex("a1624f6b6541626f7274")
        );
        // SET-68.
        assert_eq!(encode_persistence_confirmation(), hex("a1624f6bf6"));
        // SET-82.
        assert_eq!(
            encode_setup_error_envelope(&SetupError::LockInputVerificationInconclusive),
            hex("a16345727278214c6f636b496e707574566572696669636174696f6e496e636f6e636c7573697665")
        );
        assert_eq!(
            encode_setup_error_envelope(&SetupError::TxLockTooManyInputs { actual: 26, maximum: 25 }),
            hex("a163457272a17354784c6f636b546f6f4d616e79496e70757473a26661637475616c181a676d6178696d756d1819")
        );
        assert_eq!(
            encode_setup_error_envelope(&SetupError::TransactionFeeTooLow { fee: 609, estimate: 1220 }),
            hex("a163457272a1745472616e73616374696f6e466565546f6f4c6f77a26366656519026168657374696d6174651904c4")
        );
    }

    #[test]
    fn specification_examples_decode() {
        assert_eq!(
            decode_spot_price_response(&hex("a1624f6ba163586d721b0000048c27395000")),
            Ok(Envelope::Ok(SpotPriceResponse::Xmr(5_000_000_000_000)))
        );
        assert_eq!(
            decode_spot_price_response(&hex(
                "a1624f6ba1654572726f726f4e6f53776170734163636570746564"
            )),
            Ok(Envelope::Ok(SpotPriceResponse::Error(
                SpotPriceError::NoSwapsAccepted
            )))
        );
        assert_eq!(
            decode_persistence_confirmation(&hex("a1624f6bf6")),
            Ok(Envelope::Ok(()))
        );
        assert_eq!(
            decode_decision(&hex("a1624f6b66436f6d6d6974")),
            Ok(Envelope::Ok(Decision::Commit))
        );
        // An Err envelope decodes in place of any message (SET-7, SET-84).
        let inconclusive =
            hex("a16345727278214c6f636b496e707574566572696669636174696f6e496e636f6e636c7573697665");
        assert_eq!(
            decode_message3(&inconclusive),
            Ok(Envelope::Err(SetupError::LockInputVerificationInconclusive))
        );
        assert_eq!(
            decode_persistence_confirmation(&inconclusive),
            Ok(Envelope::Err(SetupError::LockInputVerificationInconclusive))
        );
        assert_eq!(
            decode_message1(&hex(
                "a163457272a1745472616e73616374696f6e466565546f6f4c6f77a26366656519026168657374696d6174651904c4"
            ))
            .map(|envelope| matches!(envelope, Envelope::Err(SetupError::TransactionFeeTooLow { fee: 609, estimate: 1220 }))),
            Ok(true)
        );
    }

    #[test]
    fn every_error_variant_round_trips() {
        let spot = vec![
            SpotPriceError::NoSwapsAccepted,
            SpotPriceError::AmountBelowMinimum { min: 1, buy: 2 },
            SpotPriceError::AmountAboveMaximum {
                max: u64::MAX,
                buy: 4,
            },
            SpotPriceError::BalanceTooLow { buy: 5 },
            SpotPriceError::BlockchainNetworkMismatch {
                cli: mainnet(),
                asb: NetworkPair {
                    bitcoin: "Testnet".to_owned(),
                    monero: "Stagenet".to_owned(),
                },
            },
            SpotPriceError::Other,
        ];
        for error in spot {
            let wire = encode_spot_price_response(&SpotPriceResponse::Error(error.clone()));
            assert_eq!(
                decode_spot_price_response(&wire),
                Ok(Envelope::Ok(SpotPriceResponse::Error(error)))
            );
        }
        // SET-23.
        assert!(SpotPriceError::NoSwapsAccepted.may_clear_later());
        assert!(SpotPriceError::BalanceTooLow { buy: 1 }.may_clear_later());
        assert!(!SpotPriceError::AmountBelowMinimum { min: 1, buy: 1 }.may_clear_later());

        let setup = vec![
            SetupError::InvalidFeeProposal("rate 1 outside 2..3".to_owned()),
            SetupError::TxLockTooManyInputs {
                actual: 26,
                maximum: 25,
            },
            SetupError::LockInputVerificationFailed,
            SetupError::LockInputVerificationInconclusive,
            SetupError::InvalidDleqProof,
            SetupError::AntiSpamDepositTooSmall {
                deposit: 600,
                minimum: 656,
            },
            SetupError::AntiSpamDepositRatioTooHigh {
                ratio: WireNumber::Float(0.25),
                max: WireNumber::Float(0.2),
            },
            SetupError::SwapFeesExceedBudget { fees: 9, budget: 8 },
            SetupError::TransactionFeeTooLow {
                fee: 609,
                estimate: 1220,
            },
        ];
        for error in setup {
            let wire = encode_setup_error_envelope(&error);
            assert_eq!(
                decode_message1(&wire).map(|e| match e {
                    Envelope::Err(decoded) => decoded,
                    Envelope::Ok(_) => panic!("not an error"),
                }),
                Ok(error.clone())
            );
            // SET-81, SET-82: only the inconclusive check is retryable.
            assert_eq!(
                error.is_retryable(),
                error == SetupError::LockInputVerificationInconclusive
            );
        }
        // SET-83: the ratio may also arrive as an integer or as text.
        let mut encoder = Encoder::new();
        encoder
            .map(1)
            .text("Err")
            .map(1)
            .text("AntiSpamDepositRatioTooHigh")
            .map(2);
        encoder.text("ratio").uint(1).text("max").text("0.2");
        assert_eq!(
            decode_message1(&encoder.finish()).map(|e| matches!(
                e,
                Envelope::Err(SetupError::AntiSpamDepositRatioTooHigh {
                    ratio: WireNumber::Integer(1),
                    max: WireNumber::Text(_)
                })
            )),
            Ok(true)
        );
    }

    #[test]
    fn message0_layout_and_round_trip() {
        let message = message0();
        let wire = encode_message0(&message);
        // SET-5: about 110 kilobytes, within the frame limit.
        assert!(
            wire.len() > 90_000 && wire.len() < 130_000,
            "{}",
            wire.len()
        );
        assert!(wire.len() <= SETUP_MAX_FRAME_PAYLOAD);
        // SET-24: envelope, seven entries, the swap identifier as a 16-byte string first.
        assert_eq!(&wire[..5], &hex("a1624f6ba7")[..]);
        assert_eq!(&wire[5..13], &hex("67737761705f6964")[..]);
        assert_eq!(wire[13], 0x50);
        assert_eq!(&wire[14..30], &[0x11; 16]);
        // Then `B` as an array of 33 integers.
        assert_eq!(&wire[30..34], &hex("61429821")[..]);

        let Envelope::Ok(decoded) = decode_message0(&wire).expect("decodes") else {
            panic!("not an error envelope");
        };
        assert_eq!(decoded.swap_id, message.swap_id);
        assert_eq!(decoded.b, message.b);
        assert_eq!(decoded.s_b_monero, message.s_b_monero.to_bytes());
        assert_eq!(decoded.s_b_bitcoin, message.s_b_bitcoin);
        assert_eq!(decoded.dleq_proof_s_b, message.dleq_proof_s_b);
        assert_eq!(*decoded.v_b.to_bytes(), *message.v_b.to_bytes());
        assert_eq!(decoded.refund_address, message.refund_address);
    }

    #[test]
    fn proof_layout() {
        // SET-15, XMR-40: key order and the recurring array headers.
        let (_, proof) = dleq::tests::shared();
        let mut encoder = Encoder::new();
        encode_proof(&mut encoder, proof);
        let wire = encoder.finish();
        assert!(
            wire.len() > 90_000 && wire.len() < 125_000,
            "{}",
            wire.len()
        );
        let find = |needle: &[u8]| {
            wire.windows(needle.len())
                .position(|window| window == needle)
        };
        let sum = find(b"sum_blindings").expect("present");
        let commitments = find(b"commitments").expect("present");
        let inner = find(b"proof").expect("present");
        let challenge = find(b"challenge").expect("present");
        let response = find(b"response").expect("present");
        assert!(
            sum < commitments && commitments < inner && inner < challenge && challenge < response
        );
        assert_eq!(wire[0], 0xa3);
        // `commitments` is followed by an array of 252, each an array of 2 starting with 33 integers.
        let after = commitments + b"commitments".len();
        assert_eq!(&wire[after..after + 5], &[0x98, 0xfc, 0x82, 0x98, 0x21]);
        // `challenge` is an array of 31 integers.
        assert_eq!(&wire[challenge + 9..challenge + 11], &[0x98, 0x1f]);
        // `response` is an array of 2 whose first item is an array of 252 nested pairs.
        assert_eq!(
            &wire[response + 8..response + 14],
            &[0x82, 0x98, 0xfc, 0x82, 0x82, 0x82]
        );

        let decoded = decode_proof(&mut Decoder::new(&wire)).expect("round trip");
        assert_eq!(&decoded, proof);
    }

    #[test]
    fn proof_with_a_wrong_count_is_refused_before_allocation() {
        // SET-15: exactly 252 commitments and 252 bit responses.
        let mut encoder = Encoder::new();
        encoder.map(3).text("sum_blindings");
        encode_scalar_pair(&mut encoder, &[0; 32], &[0; 32]);
        encoder.text("commitments").array(251);
        assert_eq!(
            decode_proof(&mut Decoder::new(&encoder.finish())).unwrap_err(),
            WireError::LengthOutOfBounds
        );
        let (_, proof) = dleq::tests::shared();
        let mut encoder = Encoder::new();
        encode_proof(&mut encoder, proof);
        let mut wire = encoder.finish();
        let position = wire
            .windows(2)
            .position(|window| window == [0x98, 0xfc])
            .expect("present");
        wire[position + 1] = 0xfb;
        assert!(matches!(
            decode_proof(&mut Decoder::new(&wire)).unwrap_err(),
            WireError::WrongLength {
                expected: 252,
                actual: 251,
                ..
            }
        ));
    }

    #[test]
    fn message1_round_trip_and_tolerance() {
        let message = message1();
        let wire = encode_message1(&message);
        assert_eq!(&wire[..5], &hex("a1624f6baa")[..]);
        let Envelope::Ok(decoded) = decode_message1(&wire).expect("decodes") else {
            panic!("not an error envelope");
        };
        assert_eq!(decoded.a, message.a);
        assert_eq!(decoded.s_a_monero, message.s_a_monero);
        assert_eq!(decoded.s_a_bitcoin, message.s_a_bitcoin);
        assert_eq!(decoded.dleq_proof_s_a, message.dleq_proof_s_a);
        assert_eq!(*decoded.v_a.to_bytes(), *message.v_a.to_bytes());
        assert_eq!(
            (
                decoded.redeem_address.as_str(),
                decoded.punish_address.as_str()
            ),
            ("bc1qredeem", "bc1qpunish")
        );
        assert_eq!(
            (
                decoded.fee_rate,
                decoded.redeem_multiplier,
                decoded.amnesty_amount
            ),
            (2500, 250, 12_345)
        );
    }

    type FieldWriter = Box<dyn Fn(&mut Encoder)>;

    /// Message1 with small stand-ins for everything but the field under test.
    fn message1_with(
        edit: impl Fn(&str, &mut Encoder) -> bool,
        skip: Option<&str>,
        extra: bool,
    ) -> Vec<u8> {
        let message = message1();
        let fields: Vec<(&str, FieldWriter)> = vec![
            (
                "amnesty_amount",
                Box::new(|e| {
                    e.uint(1);
                }),
            ),
            (
                "fee_rate",
                Box::new(|e| {
                    e.uint(2000);
                }),
            ),
            (
                "A",
                Box::new({
                    let a = message.a;
                    move |e| {
                        e.byte_array(&a.to_bytes());
                    }
                }),
            ),
            (
                "S_a_monero",
                Box::new({
                    let s = message.s_a_monero;
                    move |e| encode_ed25519_key(e, &s)
                }),
            ),
            (
                "S_a_bitcoin",
                Box::new({
                    let s = message.s_a_bitcoin;
                    move |e| {
                        e.byte_array(&s.to_bytes());
                    }
                }),
            ),
            (
                "dleq_proof_s_a",
                Box::new({
                    let p = message.dleq_proof_s_a.clone();
                    move |e| encode_proof(e, &p)
                }),
            ),
            (
                "v_a",
                Box::new({
                    let v = message.v_a.clone();
                    move |e| {
                        e.bytes(v.to_bytes().as_slice());
                    }
                }),
            ),
            (
                "redeem_address",
                Box::new(|e| {
                    e.text("r");
                }),
            ),
            (
                "punish_address",
                Box::new(|e| {
                    e.text("p");
                }),
            ),
            (
                "redeem_multiplier",
                Box::new(|e| {
                    e.uint(200);
                }),
            ),
        ];
        let count = fields.len() - usize::from(skip.is_some()) + usize::from(extra);
        let mut encoder = Encoder::new();
        encoder.map(1).text("Ok").map(count);
        if extra {
            encoder
                .text("future_field")
                .map(1)
                .text("x")
                .array(2)
                .uint(1)
                .null();
        }
        for (name, default) in &fields {
            if skip == Some(*name) {
                continue;
            }
            encoder.text(name);
            if !edit(name, &mut encoder) {
                default(&mut encoder);
            }
        }
        encoder.finish()
    }

    #[test]
    fn message1_decoder_rules() {
        // SET-10: any key order, unknown keys ignored.
        assert!(matches!(
            decode_message1(&message1_with(|_, _| false, None, true)),
            Ok(Envelope::Ok(_))
        ));
        // SET-10: a missing required key is refused, for every key.
        for key in [
            "A",
            "S_a_monero",
            "S_a_bitcoin",
            "dleq_proof_s_a",
            "v_a",
            "redeem_address",
            "punish_address",
            "fee_rate",
            "redeem_multiplier",
            "amnesty_amount",
        ] {
            assert_eq!(
                decode_message1(&message1_with(|_, _| false, Some(key), false)).unwrap_err(),
                WireError::MissingKey(key)
            );
        }
        // SET-28: a multiplier outside 200 to 400 is a decode failure.
        for multiplier in [0u64, 199, 401] {
            let wire = message1_with(
                |name, e| {
                    if name == "redeem_multiplier" {
                        e.uint(multiplier);
                        true
                    } else {
                        false
                    }
                },
                None,
                false,
            );
            assert!(matches!(
                decode_message1(&wire).unwrap_err(),
                WireError::InvalidValue(_)
            ));
        }
        let replace = |field: &'static str, write: &dyn Fn(&mut Encoder)| {
            message1_with(
                |name, e| {
                    if name == field {
                        write(e);
                        true
                    } else {
                        false
                    }
                },
                None,
                false,
            )
        };
        // SET-13: a byte string where an array of integers is required, and the reverse.
        assert!(matches!(
            decode_message1(&replace("A", &|e| {
                e.bytes(&[2; 33]);
            }))
            .unwrap_err(),
            WireError::UnexpectedType { .. }
        ));
        assert!(matches!(
            decode_message1(&replace("v_a", &|e| {
                e.byte_array(&[0; 32]);
            }))
            .unwrap_err(),
            WireError::UnexpectedType { .. }
        ));
        // SET-13: the point at infinity and an off-curve key.
        assert!(matches!(
            decode_message1(&replace("A", &|e| {
                e.byte_array(&[0; 33]);
            }))
            .unwrap_err(),
            WireError::Key(_)
        ));
        // SET-13: a view key share at or above l.
        assert!(matches!(
            decode_message1(&replace("v_a", &|e| {
                e.bytes(&[0xff; 32]);
            }))
            .unwrap_err(),
            WireError::Key(_)
        ));
        // SET-13: wrong lengths.
        assert!(matches!(
            decode_message1(&replace("v_a", &|e| {
                e.bytes(&[0; 31]);
            }))
            .unwrap_err(),
            WireError::WrongLength {
                expected: 32,
                actual: 31,
                ..
            }
        ));
        assert!(matches!(
            decode_message1(&replace("S_a_bitcoin", &|e| {
                e.byte_array(&[2; 32]);
            }))
            .unwrap_err(),
            WireError::WrongLength {
                expected: 33,
                actual: 32,
                ..
            }
        ));
        // SET-13: an ed25519 key that does not decompress, and a non-canonical one.
        assert!(matches!(
            decode_message1(&replace("S_a_monero", &|e| {
                let mut y_is_two = [0u8; 32];
                y_is_two[0] = 2;
                encode_ed25519_key(e, &y_is_two);
            }))
            .unwrap_err(),
            WireError::Key(_)
        ));
        assert!(matches!(
            decode_message1(&replace("S_a_monero", &|e| {
                let mut non_canonical = [0xffu8; 32];
                non_canonical[0] = 0xee;
                non_canonical[31] = 0x7f;
                encode_ed25519_key(e, &non_canonical);
            }))
            .unwrap_err(),
            WireError::Key(_)
        ));
        // SET-13: the key must be wrapped in the `point` map.
        assert!(decode_message1(&replace("S_a_monero", &|e| {
            e.byte_array(&[1; 32]);
        }))
        .is_err());
        // A duplicate key.
        let mut duplicate = message1_with(|_, _| false, None, false);
        duplicate[4] = 0xab;
        let mut again = Encoder::new();
        again.text("fee_rate").uint(1);
        duplicate.extend_from_slice(&again.finish());
        assert_eq!(
            decode_message1(&duplicate).unwrap_err(),
            WireError::DuplicateKey("fee_rate")
        );
    }

    #[test]
    fn message2_layout_and_round_trip() {
        let p = parties(0x72);
        let shared = SharedScript::new(&p.maker_key.public_key(), &p.taker_key.public_key())
            .expect("distinct");
        let (tx, prevouts, keys) = funded_lock(&shared, 700_000, 2, 1_800);
        let challenge = [0x33; 32];
        let proofs: Vec<OwnershipProof> = keys
            .iter()
            .map(|key| {
                OwnershipProof::from_wallet(key.public_key(), ecdsa::sign(key, &challenge).to_der())
            })
            .collect();
        let wire = encode_message2(&tx, &prevouts, &proofs);

        // SET-40: two entries, PSBT first with seven entries, `unsigned_tx` first.
        assert_eq!(&wire[..5], &hex("a1624f6ba2")[..]);
        let text = |name: &str| {
            let mut encoder = Encoder::new();
            encoder.text(name);
            encoder.finish()
        };
        let position = |name: &str| {
            let needle = text(name);
            wire.windows(needle.len())
                .position(|window| window == needle)
                .expect("present")
        };
        let order: Vec<usize> = [
            "tx_lock_psbt",
            "unsigned_tx",
            "lock_time",
            "inputs",
            "outputs",
            "tx_lock_proofs",
        ]
        .iter()
        .map(|name| position(name))
        .collect();
        assert!(order.windows(2).all(|pair| pair[0] < pair[1]));
        // SET-41: empty script signature `40` and empty witness `80` after their keys.
        let script_sig = position("script_sig") + text("script_sig").len();
        assert_eq!(wire[script_sig], 0x40);
        let witness = position("witness") + text("witness").len();
        assert_eq!(wire[witness], 0x80);
        // SET-41: the txid is a 32-byte string in consensus order.
        let txid = position("txid") + text("txid").len();
        assert_eq!(&wire[txid..txid + 2], &[0x58, 0x20]);
        assert_eq!(
            &wire[txid + 2..txid + 34],
            &tx.inputs[0].previous_output.txid.to_consensus_bytes()
        );
        // SET-42: each input map has 21 entries, starting with a null `non_witness_utxo`.
        let input_map = position("non_witness_utxo");
        assert_eq!(wire[input_map - 1], 0xb5);
        assert_eq!(wire[input_map + text("non_witness_utxo").len()], 0xf6);
        // SET-43: each output map has 8 entries and sits after the inputs.
        let outputs = position("outputs") + text("outputs").len();
        assert_eq!(&wire[outputs..outputs + 2], &[0x82, 0xa8]);
        // SET-40: `version` 0 and three empty maps.
        let xpub = position("xpub") + text("xpub").len();
        assert_eq!(wire[xpub], 0xa0);
        // SET-46: the signature is a byte string, the key an array of 33 integers.
        let public_key = position("public_key") + text("public_key").len();
        assert_eq!(&wire[public_key..public_key + 2], &[0x98, 0x21]);

        let Envelope::Ok(decoded) = decode_message2(&wire).expect("decodes") else {
            panic!("not an error envelope");
        };
        assert_eq!(decoded.unsigned_tx, tx);
        assert_eq!(
            decoded.witness_utxos,
            prevouts.into_iter().map(Some).collect::<Vec<_>>()
        );
        assert_eq!(decoded.output_maps, tx.outputs.len());
        assert_eq!(decoded.proofs, proofs);
        // The identifier survives the trip: the maker builds its templates on the same outpoint.
        assert_eq!(decoded.unsigned_tx.txid(), tx.txid());
        let _ = wallet_key(1);
    }

    #[test]
    fn message3_shapes() {
        // SET-52: the two shapes a 5.0.4 maker sends, and optional keys as null.
        let full = Message3 {
            tx_cancel_sig: signature(1),
            tx_full_refund_encsig: Some(encsig(2)),
            tx_partial_refund_encsig: None,
            tx_reclaim_sig: None,
        };
        let partial = Message3 {
            tx_cancel_sig: signature(3),
            tx_full_refund_encsig: None,
            tx_partial_refund_encsig: Some(encsig(4)),
            tx_reclaim_sig: Some(signature(5)),
        };
        for message in [full, partial] {
            let wire = encode_message3(&message);
            assert_eq!(&wire[..5], &hex("a1624f6ba4")[..]);
            assert_eq!(decode_message3(&wire), Ok(Envelope::Ok(message)));
        }
        // SET-10: a missing optional key is absent; a missing required key is refused.
        let mut encoder = Encoder::new();
        encoder
            .map(1)
            .text("Ok")
            .map(1)
            .text("tx_cancel_sig")
            .byte_array(&signature(6).to_bytes());
        let Envelope::Ok(decoded) = decode_message3(&encoder.finish()).expect("decodes") else {
            panic!("not an error envelope");
        };
        assert!(decoded.tx_full_refund_encsig.is_none() && decoded.tx_reclaim_sig.is_none());
        let mut encoder = Encoder::new();
        encoder
            .map(1)
            .text("Ok")
            .map(1)
            .text("tx_reclaim_sig")
            .null();
        assert_eq!(
            decode_message3(&encoder.finish()).unwrap_err(),
            WireError::MissingKey("tx_cancel_sig")
        );
        // SET-13: a zero signature component and a malformed adaptor signature are decode failures.
        let mut encoder = Encoder::new();
        encoder
            .map(1)
            .text("Ok")
            .map(1)
            .text("tx_cancel_sig")
            .byte_array(&[0; 64]);
        assert!(matches!(
            decode_message3(&encoder.finish()).unwrap_err(),
            WireError::Signature(_)
        ));
        let mut encoder = Encoder::new();
        encoder
            .map(1)
            .text("Ok")
            .map(2)
            .text("tx_cancel_sig")
            .byte_array(&signature(7).to_bytes());
        encoder.text("tx_full_refund_encsig").byte_array(&[0; 162]);
        assert!(matches!(
            decode_message3(&encoder.finish()).unwrap_err(),
            WireError::Adaptor(_)
        ));
        let mut encoder = Encoder::new();
        encoder
            .map(1)
            .text("Ok")
            .map(2)
            .text("tx_cancel_sig")
            .byte_array(&signature(8).to_bytes());
        encoder.text("tx_full_refund_encsig").byte_array(&[2; 161]);
        assert!(matches!(
            decode_message3(&encoder.finish()).unwrap_err(),
            WireError::WrongLength {
                expected: 162,
                actual: 161,
                ..
            }
        ));
    }

    #[test]
    fn message4_layout() {
        // SET-56: six keys in order; the three optional ones are null without a deposit.
        let without = Message4 {
            tx_punish_sig: signature(10),
            tx_cancel_sig: signature(11),
            tx_early_refund_sig: signature(12),
            tx_reclaim_sig: None,
            tx_withhold_sig: None,
            tx_mercy_sig: None,
        };
        let wire = encode_message4(&without);
        assert_eq!(&wire[..5], &hex("a1624f6ba6")[..]);
        let keys = [
            "tx_punish_sig",
            "tx_cancel_sig",
            "tx_early_refund_sig",
            "tx_reclaim_sig",
            "tx_withhold_sig",
            "tx_mercy_sig",
        ];
        let positions: Vec<usize> = keys
            .iter()
            .map(|key| {
                wire.windows(key.len())
                    .position(|window| window == key.as_bytes())
                    .expect("present")
            })
            .collect();
        assert!(positions.windows(2).all(|pair| pair[0] < pair[1]));
        assert_eq!(wire[wire.len() - 1], 0xf6);
        assert_eq!(decode_message4(&wire), Ok(Envelope::Ok(without.clone())));

        let with = Message4 {
            tx_reclaim_sig: Some(signature(13)),
            tx_withhold_sig: Some(signature(14)),
            tx_mercy_sig: Some(signature(15)),
            ..without
        };
        assert_eq!(
            decode_message4(&encode_message4(&with)),
            Ok(Envelope::Ok(with))
        );
    }

    #[test]
    fn envelope_rules() {
        // SET-7: exactly one entry, key `Ok` or `Err`.
        assert!(matches!(
            decode_decision(&hex("a0")).unwrap_err(),
            WireError::WrongLength { .. }
        ));
        assert!(matches!(
            decode_decision(&hex("a2624f6b66436f6d6d6974624f6b66436f6d6d6974")).unwrap_err(),
            WireError::WrongLength { .. }
        ));
        assert_eq!(
            decode_decision(&hex("a1634f6b6166436f6d6d6974")).unwrap_err(),
            WireError::UnknownVariant("envelope")
        );
        assert_eq!(
            decode_decision(&hex("a1624f6b665265766f6b65")).unwrap_err(),
            WireError::UnknownVariant("decision")
        );
        // Trailing bytes after the item, and an oversized payload.
        assert_eq!(
            decode_decision(&hex("a1624f6b66436f6d6d697400")).unwrap_err(),
            WireError::TrailingBytes
        );
        assert!(matches!(
            decode_decision(&vec![0u8; SETUP_MAX_FRAME_PAYLOAD + 1]).unwrap_err(),
            WireError::TooLarge { .. }
        ));
        // The confirmation is null, not an empty map or array.
        assert!(decode_persistence_confirmation(&hex("a1624f6ba0")).is_err());
        assert!(decode_persistence_confirmation(&hex("a1624f6b80")).is_err());
        // An unknown error variant, and a unit variant sent with data.
        assert_eq!(
            decode_message3(&hex("a163457272674e6f7453657475")).unwrap_err(),
            WireError::UnknownVariant("setup error")
        );
    }

    #[test]
    fn decoders_are_total_on_mutated_messages() {
        // Truncation at every prefix length of a small message, and random
        // single-byte corruption of a large one: errors, never panics.
        let small = encode_message4(&Message4 {
            tx_punish_sig: signature(20),
            tx_cancel_sig: signature(21),
            tx_early_refund_sig: signature(22),
            tx_reclaim_sig: None,
            tx_withhold_sig: None,
            tx_mercy_sig: None,
        });
        for cut in 0..small.len() {
            assert!(decode_message4(&small[..cut]).is_err());
            let _ = decode_message3(&small[..cut]);
            let _ = decode_message1(&small[..cut]);
        }
        let large = encode_message1(&message1());
        let mut rng = ChaCha20Rng::from_seed([0x7f; 32]);
        for _ in 0..40 {
            let mut corrupted = large.clone();
            let index = usize::try_from(rng.next_u32()).expect("fits") % corrupted.len();
            corrupted[index] ^= 1 << (rng.next_u32() % 8);
            let _ = decode_message1(&corrupted);
        }
        for cut in [0, 1, 5, 6, 100, 5_000, 60_000, large.len() - 1] {
            assert!(decode_message1(&large[..cut]).is_err());
        }
        for _ in 0..3000 {
            let mut noise = vec![0u8; usize::try_from(rng.next_u32() % 96).expect("small")];
            rng.fill_bytes(&mut noise);
            let _ = decode_message1(&noise);
            let _ = decode_message3(&noise);
            let _ = decode_spot_price_response(&noise);
            let _ = decode_persistence_confirmation(&noise);
            let _ = decode_message0(&noise);
            let _ = decode_message2(&noise);
            let _ = decode_message4(&noise);
            let _ = decode_decision(&noise);
            let _ = decode_spot_price_request(&noise);
        }
    }
}
