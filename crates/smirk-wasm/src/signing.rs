//! Transaction signing - construct and sign Monero transactions.
//!
//! This module handles the core transaction construction flow:
//! 1. Parse owned outputs from LWS `get_unspent_outs`
//! 2. Parse decoy ring members from LWS `get_random_outs`
//! 3. Combine into `OutputWithDecoys`
//! 4. Build `SignableTransaction` with destination and change
//! 5. Sign with the spend key
//
// TODO(post-port-review): this module was lifted verbatim from the
// pre-monorepo `smirk-wasm-monero` package; it carries some clippy
// noise (useless_conversion on dalek wrappers, manual checked_div /
// div_ceil in fee math). Allowed here so CI passes; clean up when
// we revisit XMR/WOW signing for the registry-aware send flow.
#![allow(
    clippy::useless_conversion,
    clippy::manual_div_ceil,
    clippy::manual_checked_ops,
)]

use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

use monero_oxide::ed25519::{CompressedPoint, Point, Scalar, Commitment};
use monero_oxide::ringct::{RctType, clsag::Decoys};
use monero_oxide::transaction::Transaction;
use monero_wallet::{
    OutputWithDecoys,
    address::{MoneroAddress, AddressType, Network},
    interface::FeeRate,
    send::{Change, SignableTransaction},
};

use crate::output::{derive_key_offset, derive_commitment_mask};
use crate::result::WasmResult;

/// Deserialize a `u64` from either a JSON number or a decimal string. The backend
/// sends atomic amounts as strings so a value above 2^53 is not mangled by a
/// JavaScript number before it reaches the signer; older callers that still send a
/// JSON number keep working. Signing math is unchanged: the result is the same
/// `u64` either way.
fn de_u64_flex<'de, D>(deserializer: D) -> Result<u64, D::Error>
where
    D: serde::Deserializer<'de>,
{
    use serde::de::{self, Visitor};
    struct FlexU64;
    impl Visitor<'_> for FlexU64 {
        type Value = u64;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("a u64 as a JSON number or a decimal string")
        }
        fn visit_u64<E>(self, v: u64) -> Result<u64, E> {
            Ok(v)
        }
        fn visit_i64<E: de::Error>(self, v: i64) -> Result<u64, E> {
            u64::try_from(v).map_err(|_| E::custom("amount must be a non-negative integer"))
        }
        fn visit_str<E: de::Error>(self, v: &str) -> Result<u64, E> {
            v.parse::<u64>()
                .map_err(|_| E::custom("amount string is not a valid u64"))
        }
    }
    deserializer.deserialize_any(FlexU64)
}

/// Generate a fresh per-transaction `outgoing_view_key` from OS randomness.
///
/// SECURITY: `outgoing_view_key` is treated as a private key by monero-oxide:
/// it seeds the RNG that produces the per-tx scalar `r` and the ECDH
/// shared secrets with each receiver. A constant value (e.g. zeros) lets
/// any observer recompute `r`, derive the same shared secret, and decrypt
/// amounts or link outputs back to the recipient.
///
/// Reuse across two signs of the same UTXO is also catastrophic: the same
/// seed produces the same CLSAG nonce, and CLSAG nonce reuse on shared key
/// material leaks the spend key. Per-tx randomness from `OsRng` avoids
/// both failure modes.
///
/// **Do not** replace this with a hardcoded value, a hash of the spend
/// key, or any other deterministic source. The regression test
/// `test_outgoing_view_key_is_fresh_per_call` asserts this.
pub(crate) fn fresh_outgoing_view_key() -> Zeroizing<[u8; 32]> {
    use rand_core::RngCore;
    let mut bytes = [0u8; 32];
    rand_core::OsRng.fill_bytes(&mut bytes);
    Zeroizing::new(bytes)
}

// ============================================================================
// Input types from LWS
// ============================================================================

/// An unspent output from LWS `get_unspent_outs`.
///
/// `height` and `rct` are deserialized but not currently read; they're
/// part of the LWS API contract (round-trip fidelity) and `rct` becomes
/// load-bearing once we wire the RingCT commitment-recovery path; until
/// then dead-code-allowed.
#[derive(Debug, Clone, Deserialize)]
#[allow(dead_code)]
pub struct LwsOutput {
    /// Amount in atomic units (JSON number or decimal string)
    #[serde(deserialize_with = "de_u64_flex")]
    pub amount: u64,
    /// Output public key (hex)
    pub public_key: String,
    /// Transaction public key (hex)
    pub tx_pub_key: String,
    /// Output index within transaction
    pub index: u32,
    /// Global output index on blockchain
    pub global_index: u64,
    /// Block height
    pub height: u64,
    /// RingCT data (hex) - commitment
    #[serde(default)]
    pub rct: String,
    /// Subaddress index this output was received on.
    ///
    /// `#[serde(default)]` so existing primary-only LWS payloads (which omit the
    /// field) still parse; absent (or `(0, 0)`) means the output was received on
    /// the primary address and the spend path is byte-identical to before. When
    /// present with a non-zero index, the subaddress spend secret `m` is folded
    /// into the key offset so the output is spendable.
    #[serde(default)]
    pub subaddr_index: Option<SubaddrIndex>,
}

/// Subaddress index `(major, minor)` for an owned output.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct SubaddrIndex {
    pub major: u32,
    pub minor: u32,
}

impl LwsOutput {
    /// The subaddress index as a plain `(major, minor)` tuple, or `None` for a
    /// primary-address output. Passed straight into `derive_key_offset`.
    fn subaddr_tuple(&self) -> Option<(u32, u32)> {
        self.subaddr_index.map(|s| (s.major, s.minor))
    }
}

/// A random output for decoy selection from LWS `get_random_outs`.
#[derive(Debug, Clone, Deserialize)]
pub struct LwsDecoy {
    /// Global output index
    pub global_index: u64,
    /// Output public key (hex)
    pub public_key: String,
    /// RingCT commitment (hex)
    pub rct: String,
}

/// Input for transaction: owned output + decoys.
#[derive(Debug, Clone, Deserialize)]
pub struct TxInput {
    /// The owned output being spent
    pub output: LwsOutput,
    /// Ring members (decoys) for this input
    pub decoys: Vec<LwsDecoy>,
}

/// Transaction destination.
#[derive(Debug, Clone, Deserialize)]
pub struct TxDestination {
    /// Recipient address
    pub address: String,
    /// Amount in atomic units (JSON number or decimal string)
    #[serde(deserialize_with = "de_u64_flex")]
    pub amount: u64,
}

/// Parameters for building a transaction.
#[derive(Debug, Clone, Deserialize)]
pub struct TxParams {
    /// Inputs (owned outputs with decoys)
    pub inputs: Vec<TxInput>,
    /// Destinations (can be multiple)
    pub destinations: Vec<TxDestination>,
    /// Change address
    pub change_address: String,
    /// Fee per byte
    pub fee_per_byte: u64,
    /// Fee mask for rounding
    pub fee_mask: u64,
    /// Private view key (hex)
    pub view_key: String,
    /// Private spend key (hex)
    pub spend_key: String,
    /// Network: "mainnet", "testnet", or "stagenet"
    #[serde(default = "default_network")]
    pub network: String,
    /// Coin type: "xmr" or "wow" - affects RCT type encoding
    #[serde(default = "default_coin")]
    pub coin: String,
    /// Optional UTF-8 memo carried as `tx_extra` arbitrary data (marker 127),
    /// the field THORChain's Monero signer reads its swap instruction from.
    /// At most `monero_wallet::extra::MAX_ARBITRARY_DATA_SIZE` bytes; longer
    /// memos are refused, never truncated. Absent for ordinary sends, which
    /// therefore stay byte-identical to the pre-memo path.
    #[serde(default)]
    pub memo: Option<String>,
}

/// Turn the optional memo into `SignableTransaction`'s data list.
pub(crate) fn memo_data(memo: Option<&str>) -> Result<Vec<Vec<u8>>, String> {
    match memo {
        None => Ok(vec![]),
        Some(m) => {
            let bytes = m.as_bytes();
            if bytes.is_empty() || bytes.len() > monero_wallet::extra::MAX_ARBITRARY_DATA_SIZE {
                return Err(format!(
                    "Memo of {} bytes is outside 1..={}",
                    bytes.len(),
                    monero_wallet::extra::MAX_ARBITRARY_DATA_SIZE
                ));
            }
            Ok(vec![bytes.to_vec()])
        }
    }
}

fn default_network() -> String {
    "mainnet".to_string()
}

fn default_coin() -> String {
    "xmr".to_string()
}

// ============================================================================
// Output types
// ============================================================================

/// Result of transaction signing.
#[derive(Debug, Clone, Serialize)]
pub struct SignedTx {
    /// Signed transaction as hex
    pub tx_hex: String,
    /// Transaction hash
    pub tx_hash: String,
    /// Fee paid
    pub fee: u64,
    /// SECRET. The per-transaction `outgoing_view_key` this signature used.
    ///
    /// Returned so the wallet can persist it and later reproduce the
    /// transaction key, which is what a payment proof is made from. The key is
    /// fresh OS randomness per call and is not recoverable from the seed, so a
    /// caller that drops this can never prove this payment afterwards: the same
    /// reason monero-core stores `m_tx_keys[txid]` in its wallet cache rather
    /// than deriving them.
    ///
    /// monero-oxide derives the transaction key from this plus the input keys
    /// (`TransactionKeys::new`), so storing these 32 bytes reproduces the tx key
    /// AND the additional keys a subaddress send uses, rather than just one.
    ///
    /// Treat it as key material: never log it, and store it where the wallet
    /// stores secrets.
    pub outgoing_view_key: String,
    /// SECRET. The transaction private key `r`, hex, as `get_tx_key` reports it.
    ///
    /// Reproducing it later from `outgoing_view_key` also needs the spent
    /// outputs' keys and commitments, which the wallet does not keep, so it is
    /// derived here while those are in hand. It is returned ONLY when `r·G`
    /// equals the public key the signed transaction actually published; any
    /// other case (a subaddress destination, where the published key is `r·D`
    /// and per-output keys apply, or an internal ordering change in the
    /// library) yields `None` rather than a key that would produce a false
    /// payment proof. Same handling as `outgoing_view_key`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tx_key: Option<String>,
}

/// The transaction private key the library derives for these inputs: the first
/// draw of `TransactionKeys`, seeded exactly as `SignableTransaction` seeds it.
pub(crate) fn derive_tx_key(
    outgoing_view_key: &Zeroizing<[u8; 32]>,
    input_keys_and_commitments: Vec<(Point, Point)>,
) -> Zeroizing<Scalar> {
    monero_wallet::send::TransactionKeys::new(outgoing_view_key, input_keys_and_commitments)
        .next()
        .expect("TransactionKeys is a never-ending iterator")
}

/// `tx_key` as hex if, and only if, `tx_key·G` is the primary public key in the
/// transaction's `extra`. Fails closed: an unparseable extra, a missing key or a
/// mismatch all return `None`.
pub(crate) fn verified_tx_key_hex(tx_key: &Zeroizing<Scalar>, extra: &[u8]) -> Option<String> {
    verified_tx_key_bytes(tx_key, extra).map(|bytes| hex::encode(bytes.as_slice()))
}

pub(crate) fn verified_tx_key_bytes(
    tx_key: &Zeroizing<Scalar>,
    extra: &[u8],
) -> Option<Zeroizing<[u8; 32]>> {
    let parsed = monero_wallet::extra::Extra::read(&mut &extra[..]).ok()?;
    let (keys, _additional) = parsed.keys()?;
    let published: curve25519_dalek::EdwardsPoint = (*keys.first()?).into();
    let scalar: curve25519_dalek::Scalar = (**tx_key).into();
    let derived = curve25519_dalek::constants::ED25519_BASEPOINT_POINT * scalar;
    if derived != published {
        return None;
    }
    Some(Zeroizing::new(<[u8; 32]>::from(**tx_key)))
}

// ============================================================================
// Helper functions
// ============================================================================

/// Parse a 32-byte hex string into a fixed array.
fn parse_hex_32(s: &str) -> Result<[u8; 32], String> {
    let bytes = hex::decode(s).map_err(|e| format!("Invalid hex: {}", e))?;
    if bytes.len() != 32 {
        return Err(format!("Expected 32 bytes, got {}", bytes.len()));
    }
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&bytes);
    Ok(arr)
}

/// Parse a point from hex.
fn parse_point(s: &str) -> Result<Point, String> {
    let bytes = parse_hex_32(s)?;
    CompressedPoint::from(bytes)
        .decompress()
        .ok_or_else(|| "Invalid point".to_string())
}

/// Parse commitment from LWS rct field.
/// LWS returns commitment as 64 hex chars (32 bytes).
fn parse_commitment_point(rct: &str) -> Result<Point, String> {
    // LWS returns just the commitment point (32 bytes = 64 hex chars)
    if rct.len() < 64 {
        return Err(format!("RCT too short: {} chars", rct.len()));
    }
    parse_point(&rct[..64])
}

/// Build OutputWithDecoys from LWS data.
///
/// This constructs the monero-oxide OutputWithDecoys by serializing
/// OutputData and Decoys in the format expected by OutputWithDecoys::read().
pub(crate) fn build_output_with_decoys(
    input: &TxInput,
    view_key: &[u8; 32],
    spend_scalar: &Scalar,
) -> Result<OutputWithDecoys, String> {
    let output = &input.output;

    // Parse the output public key
    let output_key = parse_point(&output.public_key)?;

    // Parse transaction public key
    let tx_pub_key = parse_hex_32(&output.tx_pub_key)?;

    // Derive key_offset from view_key and tx_pub_key. For a subaddress output
    // (`subaddr_index` present and non-zero) this folds in the subaddress spend
    // secret `m`; for primary outputs it is the bare shared secret (unchanged).
    let key_offset = Zeroizing::new(
        derive_key_offset(
            view_key,
            &tx_pub_key,
            output.index as usize,
            output.subaddr_tuple(),
        )
        .map_err(|e| e.to_string())?,
    );

    // Derive commitment mask. This is subaddress-independent (it only depends on
    // the shared secret), so it is NOT threaded with subaddr_index.
    let mask = Zeroizing::new(
        derive_commitment_mask(view_key, &tx_pub_key, output.index as usize)
            .map_err(|e| e.to_string())?,
    );

    // Defense-in-depth self-check: the recovered one-time private key
    // `x = spend_scalar + key_offset` must actually control this output, i.e.
    // `x·G == P` (the output public key). A mismatch means a wrong key_offset
    // (e.g. a missing or incorrect subaddress term), a wrong spend/view key, or
    // corrupt LWS data. monero-oxide's `sign()` also asserts this and returns
    // `WrongPrivateKey`, so this is belt-and-suspenders: either way no bad
    // transaction is ever broadcast. We fail loudly here BEFORE building the
    // signable transaction so the error is legible.
    {
        let one_time_priv = Zeroizing::new(
            curve25519_dalek::Scalar::from((*spend_scalar).into())
                + curve25519_dalek::Scalar::from((*key_offset).into()),
        );
        let recovered = curve25519_dalek::constants::ED25519_BASEPOINT_POINT * *one_time_priv;
        if recovered.compress().to_bytes() != output_key.compress().to_bytes() {
            return Err(
                "Output one-time key mismatch: recovered key does not control the output \
                 public key (wrong spend key, view key, or subaddress index); refusing to sign"
                    .to_string(),
            );
        }
    }

    // Create the commitment, and PROVE it against the chain before signing.
    //
    // A COINBASE (miner) output is not RingCT: its commitment uses mask = 1 (see
    // monero-oxide `scan.rs`, which leaves `Commitment::zero()`'s mask of ONE in
    // place for miner transactions), while an ordinary output uses the derived
    // mask. Deriving the mask unconditionally produced a commitment that does not
    // match the chain, and the self-check above only proves the one-time KEY is
    // ours, never that the commitment balances. So the transaction built cleanly
    // and was rejected by the daemon at submit with no legible error. Input
    // selection is greedy largest-first, so a single mined output could poison
    // otherwise-ordinary sends too.
    //
    // Rather than infer the output type from LWS field shapes (which vary), try
    // the RingCT mask, fall back to the coinbase mask, and require that the
    // result reproduces the on-chain commitment. Whatever we sign is then proven
    // correct rather than assumed.
    let onchain_commitment = if output.rct.trim().is_empty() {
        None
    } else {
        Some(parse_commitment_point(&output.rct).map_err(|e| {
            format!(
                "Could not parse the on-chain commitment for output {}: {e}",
                output.index
            )
        })?)
    };

    let ringct = Zeroizing::new(Commitment::new(*mask, output.amount));
    let coinbase = Zeroizing::new(Commitment::new(Scalar::ONE, output.amount));
    let commitment = match onchain_commitment {
        Some(onchain) => {
            if ringct.commit() == onchain {
                ringct
            } else if coinbase.commit() == onchain {
                coinbase
            } else {
                // Neither opening reproduces the chain: the amount, view key, or
                // LWS data is wrong. Refuse rather than build an invalid tx.
                return Err(format!(
                    "Commitment mismatch for output {}: neither the derived RingCT mask nor the \
                     coinbase mask reproduces the on-chain commitment; refusing to sign",
                    output.index
                ));
            }
        }
        // No commitment reported. Preserve the previous behaviour rather than
        // failing closed on outputs the server simply does not annotate.
        None => ringct,
    };

    // Build the ring: combine real output with decoys, then sort by global_index
    let mut ring_members: Vec<(u64, [Point; 2])> = Vec::with_capacity(16);

    // Add the real output
    ring_members.push((output.global_index, [output_key, commitment.commit()]));

    // Add decoys
    for decoy in &input.decoys {
        let decoy_key = parse_point(&decoy.public_key)?;
        let decoy_commitment = parse_commitment_point(&decoy.rct)?;
        ring_members.push((decoy.global_index, [decoy_key, decoy_commitment]));
    }

    // Sort by global_index
    ring_members.sort_by_key(|(idx, _)| *idx);

    // Find signer index after sorting
    let signer_index = ring_members
        .iter()
        .position(|(idx, _)| *idx == output.global_index)
        .ok_or("Real output not found in ring")?;

    // Convert absolute indices to offsets
    let mut offsets = Vec::with_capacity(ring_members.len());
    offsets.push(ring_members[0].0);
    for i in 1..ring_members.len() {
        offsets.push(ring_members[i].0 - ring_members[i - 1].0);
    }

    // Extract ring points
    let ring: Vec<[Point; 2]> = ring_members.into_iter().map(|(_, pts)| pts).collect();

    // Create Decoys struct.
    //
    // The overwhelmingly likely cause of a rejection here is a repeated global
    // index in the ring: offsets are deltas, and `Decoys::new` requires each one
    // to strictly increase the running sum, so a duplicate encodes as a zero and
    // is not representable. The client deduplicates before building the ring
    // (see `buildDecoyRings`), so reaching this means the pool was too
    // collision-heavy to fill, which the next sample usually fixes.
    let decoys = Decoys::new(offsets, signer_index as u8, ring)
        .ok_or("Could not build the ring for this input (the node returned overlapping decoys). Try again in a moment.")?;

    struct BoundedWriter<'a>(&'a mut [u8]);
    impl std_shims::io::Write for BoundedWriter<'_> {
        fn flush(&mut self) -> std_shims::io::Result<()> {
            Ok(())
        }

        fn write(&mut self, bytes: &[u8]) -> std_shims::io::Result<usize> {
            if bytes.len() > self.0.len() {
                return Err(std_shims::io::Error::other("private input writer bound"));
            }
            let (target, remaining) = std::mem::take(&mut self.0).split_at_mut(bytes.len());
            target.copy_from_slice(bytes);
            self.0 = remaining;
            Ok(bytes.len())
        }
    }
    // Fixed slice writer cannot reallocate after key offsets or openings enter it.
    fn varint_len(mut value: u64) -> usize {
        let mut length = 1;
        while value >= 128 {
            value >>= 7;
            length += 1;
        }
        length
    }
    let ring_len = decoys.len();
    let size = 104usize
        .checked_add(varint_len(
            u64::try_from(ring_len).map_err(|_| "Ring length overflow")?,
        ))
        .and_then(|size| {
            size.checked_add(
                decoys
                    .offsets()
                    .iter()
                    .map(|offset| varint_len(*offset))
                    .sum::<usize>(),
            )
        })
        .and_then(|size| size.checked_add(1))
        .and_then(|size| {
            ring_len
                .checked_mul(64)
                .and_then(|ring| size.checked_add(ring))
        })
        .ok_or("Input encoding length overflow")?;
    let mut serialized = Zeroizing::new(vec![0u8; size]);
    let mut writer = BoundedWriter(serialized.as_mut_slice());
    // The first field is public; all subsequent secret fields use upstream write().
    std_shims::io::Write::write_all(&mut writer, &output_key.compress().to_bytes())
        .map_err(|e| format!("Write output key: {e:?}"))?;
    key_offset
        .write(&mut writer)
        .map_err(|e| format!("Write key_offset: {e:?}"))?;
    commitment
        .write(&mut writer)
        .map_err(|e| format!("Write commitment: {e:?}"))?;
    decoys
        .write(&mut writer)
        .map_err(|e| format!("Write decoys: {e:?}"))?;
    if !writer.0.is_empty() {
        return Err("Input encoding length differs".to_string());
    }
    OutputWithDecoys::read(&mut serialized.as_slice())
        .map_err(|e| format!("Read OutputWithDecoys: {e:?}"))
}

// ============================================================================
// Address parsing helpers
// ============================================================================

/// The chain a signing request spends on.
///
/// Everything that differs between the two (ring size, RCT type, and which
/// address prefixes a destination may carry) hangs off this, so an
/// unrecognized `coin` string is an error rather than a silent default.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Coin {
    Xmr,
    Wow,
}

impl Coin {
    fn parse(coin: &str) -> Result<Self, String> {
        match coin.to_lowercase().as_str() {
            "xmr" => Ok(Coin::Xmr),
            "wow" => Ok(Coin::Wow),
            other => Err(format!("Unknown coin '{}': expected 'xmr' or 'wow'", other)),
        }
    }
}

/// Parse a Monero or Wownero address, for the coin being spent.
///
/// Monero addresses use single-byte prefixes (18, 19, 42, etc.) which monero-oxide handles.
/// Wownero addresses use multi-byte varint prefixes (4146, 4148, 12208) which we parse manually.
///
/// Only the parser belonging to `coin` may accept. The two prefix sets are
/// disjoint, so trying both (which is what we used to do) means a Monero
/// address is a constructible destination for a Wownero spend and vice versa:
/// the transaction signs and broadcasts on the source chain, but the output is
/// owned by keys on a chain that never sees it, and the funds are gone. No
/// caller validates the destination against the asset before us, so this is
/// the gate. It also refuses keys no wallet could hold; see
/// [`check_recipient_keys`].
pub(crate) fn parse_address(address: &str, network: Network, coin: Coin) -> Result<MoneroAddress, String> {
    let addr = parse_address_encoding(address, network, coin)?;
    check_recipient_keys(&addr)?;
    Ok(addr)
}

/// Refuse an address whose public spend or view key is not a usable key.
///
/// Decoding only proves each key is a canonical point on the curve. A point
/// can still be the identity, or carry a small-order (torsion) component, and
/// no honest wallet produces either: a real key is `x·G` for a secret `x`,
/// which lies in the prime-order subgroup and is never the identity. Paying
/// such an address builds an output the recipient's wallet derives
/// differently from the sender, so we refuse it before signing.
fn check_recipient_keys(addr: &MoneroAddress) -> Result<(), String> {
    use curve25519_dalek::traits::IsIdentity;
    for key in [addr.spend(), addr.view()] {
        let point = key.into();
        if point.is_identity() || !point.is_torsion_free() {
            return Err("recipient address has an invalid public key".to_string());
        }
    }
    Ok(())
}

/// Decode an address string for `coin`, without judging its keys.
fn parse_address_encoding(address: &str, network: Network, coin: Coin) -> Result<MoneroAddress, String> {
    match coin {
        Coin::Xmr => MoneroAddress::from_str(network, address).map_err(|e| {
            if parse_wownero_address(address, network).is_ok() {
                "this is a Wownero address; a Monero transaction cannot pay it".to_string()
            } else {
                format!("{}", e)
            }
        }),
        Coin::Wow => {
            if MoneroAddress::from_str(network, address).is_ok() {
                return Err("this is a Monero address; a Wownero transaction cannot pay it".to_string());
            }
            parse_wownero_address(address, network)
        }
    }
}

/// Parse a Wownero address manually.
///
/// Wownero prefixes from upstream `cryptonote_config.h`:
/// - Standard:    4146  (0x1032, varint [0xB2, 0x20])
/// - Integrated:  4148  (0x1034, varint [0xB4, 0x20])
/// - Subaddress: 12208  (0x2FB0, varint [0xB0, 0x5F])
///
/// Pre-2026-05-12: the integrated arm was 6810, which doesn't match any
/// real Wownero address: a phantom value from a stale doc. Verified by
/// round-tripping a Stack-Wallet subaddress (`WW3pXrjga...CCM5ge` →
/// prefix 12208) and aligning with current upstream constants.
fn parse_wownero_address(address: &str, network: Network) -> Result<MoneroAddress, String> {
    use monero_base58::decode_check;

    let raw = decode_check(address).ok_or("Invalid base58 encoding")?;
    if raw.len() < 65 {
        return Err("Address too short".to_string());
    }

    // Read varint prefix
    let (prefix, prefix_len) = read_varint(&raw)?;

    // Determine address type from prefix
    let (is_subaddress, has_payment_id) = match prefix {
        4146 => (false, false),   // Standard
        4148 => (false, true),    // Integrated
        12208 => (true, false),   // Subaddress
        _ => return Err(format!("Unknown Wownero prefix: {}", prefix)),
    };

    // Expected lengths
    let expected_len = if has_payment_id {
        prefix_len + 32 + 32 + 8
    } else {
        prefix_len + 32 + 32
    };

    if raw.len() != expected_len {
        return Err(format!("Invalid address length: expected {}, got {}", expected_len, raw.len()));
    }

    // Extract keys
    let spend_bytes: [u8; 32] = raw[prefix_len..prefix_len + 32]
        .try_into()
        .map_err(|_| "Invalid spend key length")?;
    let view_bytes: [u8; 32] = raw[prefix_len + 32..prefix_len + 64]
        .try_into()
        .map_err(|_| "Invalid view key length")?;

    // Decompress to Points
    let spend = CompressedPoint::from(spend_bytes)
        .decompress()
        .ok_or("Invalid spend key - not on curve")?;
    let view = CompressedPoint::from(view_bytes)
        .decompress()
        .ok_or("Invalid view key - not on curve")?;

    // Determine address type
    let kind = if is_subaddress {
        AddressType::Subaddress
    } else if has_payment_id {
        // Extract payment ID for integrated addresses
        let payment_id: [u8; 8] = raw[prefix_len + 64..prefix_len + 72]
            .try_into()
            .map_err(|_| "Invalid payment ID")?;
        AddressType::LegacyIntegrated(payment_id)
    } else {
        AddressType::Legacy
    };

    Ok(MoneroAddress::new(network, kind, spend, view))
}

/// Read a varint from bytes, returning (value, bytes_consumed).
fn read_varint(data: &[u8]) -> Result<(u64, usize), String> {
    let mut result: u64 = 0;
    let mut shift = 0;

    for (i, &byte) in data.iter().enumerate() {
        if i >= 10 {
            return Err("Varint too long".to_string());
        }

        result |= ((byte & 0x7F) as u64) << shift;

        if byte & 0x80 == 0 {
            return Ok((result, i + 1));
        }

        shift += 7;
    }

    Err("Incomplete varint".to_string())
}

// ============================================================================
// Public API
// ============================================================================

/// Build and sign a transaction.
///
/// This takes LWS-format data and produces a signed transaction ready for broadcast.
///
/// # Arguments
/// * `params_json` - JSON string containing `TxParams`
///
/// # Returns
/// JSON with `SignedTx` or error.
#[wasm_bindgen]
pub fn sign_transaction(params_json: &str) -> String {
    match sign_transaction_inner(params_json) {
        Ok(tx) => WasmResult::ok_json(&tx),
        Err(e) => WasmResult::err(&e),
    }
}

#[derive(Deserialize)]
struct LimitedTxParams {
    #[serde(flatten)]
    transaction: TxParams,
    /// Required owner-approved absolute fee, checked before any signature.
    #[serde(deserialize_with = "de_u64_flex")]
    max_fee: u64,
}
#[derive(Serialize)]
struct TransactionQuote {
    fee_atomic: String,
    recipient_atomic: String,
    input_atomic: String,
}
struct UnsignedTransaction {
    signable: SignableTransaction,
    spend_scalar: Zeroizing<Scalar>,
    tx_key_seed: Zeroizing<[u8; 32]>,
    input_keys_and_commitments: Vec<(Point, Point)>,
}
fn build_unsigned_transaction(params: &TxParams) -> Result<UnsignedTransaction, String> {
    // Validate inputs
    if params.inputs.is_empty() {
        return Err("No inputs provided".to_string());
    }
    if params.destinations.is_empty() {
        return Err("No destinations provided".to_string());
    }

    // Which chain we're spending on. Gates the ring size and RCT type below,
    // and (money gate) which address prefixes a destination may carry.
    let coin = Coin::parse(&params.coin)?;

    // Parse keys
    let view_key = parse_hex_32(&params.view_key)?;
    let spend_key_bytes = parse_hex_32(&params.spend_key)?;

    let spend_scalar = Zeroizing::new(Scalar::from(Option::<curve25519_dalek::Scalar>::from(curve25519_dalek::Scalar::from_canonical_bytes(spend_key_bytes))
        .ok_or("Invalid canonical spend key")?));

    // Check ring size:
    // - XMR: 16 (15 decoys + 1 real)
    // - WOW: 22 (21 decoys + 1 real) - required since HF v9
    let expected_decoys = if coin == Coin::Wow { 21 } else { 15 };
    for (i, input) in params.inputs.iter().enumerate() {
        if input.decoys.len() != expected_decoys {
            return Err(format!(
                "Input {} has {} decoys, expected {} for coin '{}' (ring size {})",
                i,
                input.decoys.len(),
                expected_decoys,
                params.coin,
                expected_decoys + 1
            ));
        }
    }

    // Build OutputWithDecoys for each input
    let mut inputs_with_decoys = Vec::with_capacity(params.inputs.len());
    for input in &params.inputs {
        let owd = build_output_with_decoys(input, &view_key, &spend_scalar)?;
        inputs_with_decoys.push(owd);
    }

    // Determine network from first address (or param)
    let network = match params.network.as_str() {
        "mainnet" => Network::Mainnet,
        "testnet" => Network::Testnet,
        "stagenet" => Network::Stagenet,
        _ => return Err(format!("Unknown network: {}", params.network)),
    };

    // Parse destination addresses (supports both Monero and Wownero)
    let mut payments: Vec<(MoneroAddress, u64)> = Vec::new();
    for dest in &params.destinations {
        let addr = parse_address(&dest.address, network, coin)
            .map_err(|e| format!("Invalid address '{}': {}", dest.address, e))?;
        payments.push((addr, dest.amount));
    }

    // Parse change address (supports both Monero and Wownero)
    let change_addr = parse_address(&params.change_address, network, coin)
        .map_err(|e| format!("Invalid change address '{}': {}", params.change_address, e))?;

    // Create fee rate
    let fee_rate = FeeRate::new(params.fee_per_byte, params.fee_mask).ok_or("Invalid fee rate")?;
    // A conservative serialized-size bound for each fixed 16/22-member input,
    // output and proof bounds multiplication before the vendored constructor.
    // This is an arithmetic guard, not an economic fee ceiling or input cap.
    let items = params.inputs.len().checked_add(params.destinations.len()).and_then(|v| v.checked_add(1)).ok_or("Fee arithmetic overflow")?;
    let weight_bound = u64::try_from(items).ok().and_then(|v| v.checked_mul(10_000)).ok_or("Fee arithmetic overflow")?;
    params.fee_per_byte.checked_mul(weight_bound).and_then(|v| v.checked_add(params.fee_mask - 1))
        .ok_or("Fee arithmetic overflow")?;

    let outgoing_view_key = fresh_outgoing_view_key();
    // The tx key is seeded from the outgoing view key AND the spent outputs, in
    // the order the builder receives them; capture both before it consumes them.
    let tx_key_seed = outgoing_view_key.clone();
    let input_keys_and_commitments: Vec<(Point, Point)> = inputs_with_decoys
        .iter()
        .map(|o| (o.key(), o.commitment().commit()))
        .collect();

    // Build SignableTransaction
    // Note: Change::fingerprintable is used as we don't have the full view pair
    let change = Change::fingerprintable(Some(change_addr));

    // Use Wownero-specific RCT type for WOW (ring size 22 = 21 decoys)
    let rct_type = if coin == Coin::Wow {
        RctType::WowneroClsagBulletproofPlus
    } else {
        RctType::ClsagBulletproofPlus
    };

    let signable = SignableTransaction::new(
        rct_type,
        outgoing_view_key,
        inputs_with_decoys,
        payments,
        change,
        memo_data(params.memo.as_deref())?,
        fee_rate,
    ).map_err(|e| format!("Failed to create signable tx: {:?}", e))?;

    Ok(UnsignedTransaction {signable, spend_scalar, tx_key_seed, input_keys_and_commitments})
}
/// Construct the same unsigned transaction used by signing, without persisting
/// a recipe or producing a signature. Secret-bearing input JSON never escapes.
#[wasm_bindgen]
pub fn quote_transaction(params_json: &str) -> String {
    let quoted = (|| -> Result<TransactionQuote, String> {
        let params: TxParams = serde_json::from_str(params_json).map_err(|_| "Failed to parse quote params")?;
        let built = build_unsigned_transaction(&params)?;
        let total = params.inputs.iter().try_fold(0u64, |sum, input| sum.checked_add(input.output.amount).ok_or("Input amount overflow"))?;
        let recipients = params.destinations.iter().try_fold(0u64, |sum, dest| sum.checked_add(dest.amount).ok_or("Recipient amount overflow"))?;
        Ok(TransactionQuote {fee_atomic: built.signable.necessary_fee().to_string(), recipient_atomic: recipients.to_string(), input_atomic: total.to_string()})
    })();
    match quoted {Ok(quote) => WasmResult::ok_json(&quote), Err(error) => WasmResult::err(&error)}
}
#[cfg(test)]
pub(crate) static SIGNATURE_ATTEMPTS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
fn sign_transaction_inner(params_json: &str) -> Result<SignedTx, String> {
    let limited: LimitedTxParams = serde_json::from_str(params_json).map_err(|_| "Failed to parse fee-limited params")?;
    let UnsignedTransaction {signable, spend_scalar, tx_key_seed, input_keys_and_commitments} = build_unsigned_transaction(&limited.transaction)?;
    let outgoing_view_key_hex = hex::encode(*tx_key_seed);
    // Get the fee before signing (sign consumes the transaction)
    let fee = signable.necessary_fee();
    if fee > limited.max_fee { return Err("Constructed fee exceeds approved maximum".into()); }

    // Sign the transaction
    let mut rng = rand_core::OsRng;
    let spend_key_zeroizing = spend_scalar;
    #[cfg(test)]
    SIGNATURE_ATTEMPTS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let tx: Transaction = signable.sign(&mut rng, &spend_key_zeroizing)
        .map_err(|e| format!("Failed to sign: {:?}", e))?;

    // Serialize transaction
    // For Wownero (WowneroClsagBulletproofPlus), monero-oxide now handles:
    // - Serializing RCT type as 8 (not 6)
    // - Scaling outPk commitments by INV_EIGHT
    // So no post-processing is needed here.
    let tx_bytes = tx.serialize();

    let tx_hex = hex::encode(&tx_bytes);
    let tx_hash = hex::encode(tx.hash());
    let tx_key = verified_tx_key_hex(
        &derive_tx_key(&tx_key_seed, input_keys_and_commitments),
        &tx.prefix().extra,
    );

    Ok(SignedTx {
        tx_hex,
        tx_hash,
        fee,
        // Hand the caller the key material needed to prove this payment later.
        // Dropping it here is irreversible: it is fresh OS randomness, so no
        // amount of seed knowledge reconstructs it afterwards.
        outgoing_view_key: outgoing_view_key_hex,
        tx_key,
    })
}

/// Estimate the fee for a transaction.
///
/// # Arguments
/// * `num_inputs` - Number of inputs
/// * `num_outputs` - Number of outputs (including change)
/// * `fee_per_byte` - Fee per byte from LWS
/// * `fee_mask` - Fee mask for rounding
///
/// # Returns
/// Estimated fee in atomic units.
#[wasm_bindgen]
pub fn estimate_fee(
    num_inputs: u32,
    num_outputs: u32,
    fee_per_byte: u64,
    fee_mask: u64,
) -> String {
    // Rough transaction size estimation
    // Based on monero-wallet-cli estimates:
    // - Base: ~100 bytes
    // - Per input: ~2500 bytes (ring size 16, CLSAG)
    // - Per output: ~100 bytes
    // - Bulletproof+: ~700 bytes for 2 outputs, scales logarithmically

    let base_size: u64 = 100;
    let per_input: u64 = 2500;
    let per_output: u64 = 100;

    // Bulletproof+ size approximation
    let bp_size: u64 = if num_outputs <= 2 {
        700
    } else if num_outputs <= 4 {
        900
    } else if num_outputs <= 8 {
        1100
    } else {
        1300
    };

    let estimated_size = base_size
        + (num_inputs as u64 * per_input)
        + (num_outputs as u64 * per_output)
        + bp_size;

    if fee_per_byte == 0 || fee_mask == 0 {return WasmResult::err("Invalid fee rate or mask");}
    let rounded_fee = estimated_size.checked_mul(fee_per_byte).and_then(|fee| fee.div_ceil(fee_mask).checked_mul(fee_mask));
    match rounded_fee {Some(fee) => WasmResult::ok(fee), None => WasmResult::err("Fee arithmetic overflow") }
}

/// Derive key image for an output (useful for spend detection).
///
/// # Arguments
/// * `view_key` - Private view key (hex)
/// * `spend_key` - Private spend key (hex)
/// * `tx_pub_key` - Transaction public key (hex)
/// * `output_index` - Output index within transaction
/// * `output_key` - Output public key (hex)
/// * `subaddr_major` / `subaddr_minor` - Optional subaddress index the output
///   was received on. Both absent (or `(0, 0)`) = primary address, unchanged.
///   For a subaddress output both MUST be supplied so the subaddress secret `m`
///   is folded into the key offset (else the key image is wrong). Supplying
///   only one of the two is an error, not a fallback to the primary address.
///
/// # Returns
/// Key image as hex string, or an error when the derived one-time key does not
/// control `output_key` (wrong keys or wrong/missing subaddress index).
#[wasm_bindgen]
pub fn derive_output_key_image(
    view_key: &str,
    spend_key: &str,
    tx_pub_key: &str,
    output_index: u32,
    output_key: &str,
    subaddr_major: Option<u32>,
    subaddr_minor: Option<u32>,
) -> String {
    let subaddr_index = match subaddr_index_from_parts(subaddr_major, subaddr_minor) {
        Ok(idx) => idx,
        Err(e) => return WasmResult::err(&e),
    };
    match derive_output_key_image_inner(
        view_key,
        spend_key,
        tx_pub_key,
        output_index,
        output_key,
        subaddr_index,
    ) {
        Ok(ki) => WasmResult::ok(ki),
        Err(e) => WasmResult::err(&e),
    }
}

/// Build an `Option<(major, minor)>` from two optional wasm args.
///
/// Both absent is the primary address (`None`), byte-identical to the
/// pre-subaddress behavior when callers omit the arguments entirely. Both
/// present is a subaddress index.
///
/// A half-supplied index is rejected. Silently treating `(Some(major), None)`
/// as the primary address would derive a key offset without the subaddress
/// secret `m`, producing a key image that does not match the on-chain output:
/// the wallet would then miss a real spend and could reuse an already-spent
/// output. The caller must supply both components or neither.
fn subaddr_index_from_parts(
    major: Option<u32>,
    minor: Option<u32>,
) -> Result<Option<(u32, u32)>, String> {
    match (major, minor) {
        (None, None) => Ok(None),
        (Some(maj), Some(min)) => Ok(Some((maj, min))),
        (Some(_), None) => Err(
            "subaddr_minor is required when subaddr_major is supplied \
             (a subaddress index is the full (major, minor) pair)"
                .to_string(),
        ),
        (None, Some(_)) => Err(
            "subaddr_major is required when subaddr_minor is supplied \
             (a subaddress index is the full (major, minor) pair)"
                .to_string(),
        ),
    }
}

fn derive_output_key_image_inner(
    view_key: &str,
    spend_key: &str,
    tx_pub_key: &str,
    output_index: u32,
    output_key: &str,
    subaddr_index: Option<(u32, u32)>,
) -> Result<String, String> {
    let view_key_bytes = parse_hex_32(view_key)?;
    let spend_key_bytes = parse_hex_32(spend_key)?;
    let tx_pub_key_bytes = parse_hex_32(tx_pub_key)?;

    // Derive key offset (folds in the subaddress secret when subaddr_index is set)
    let key_offset =
        derive_key_offset(&view_key_bytes, &tx_pub_key_bytes, output_index as usize, subaddr_index)
            .map_err(|e| e.to_string())?;

    // Parse spend key
    let spend_scalar = subtle::CtOption::<curve25519_dalek::Scalar>::from(
        curve25519_dalek::Scalar::from_canonical_bytes(spend_key_bytes)
    );
    if !bool::from(spend_scalar.is_some()) {
        return Err("Invalid spend key".to_string());
    }
    let spend_scalar = spend_scalar.unwrap();

    // one_time_key = spend_key + key_offset
    let one_time_key = spend_scalar + curve25519_dalek::Scalar::from(key_offset.into());

    // Parse output key point
    let output_point = parse_point(output_key)?;

    // Fail-closed self-check, identical to the one `build_output_with_decoys`
    // runs before signing: the recovered one-time private key `x` must actually
    // control this output, i.e. `x·G == P`. Without it, a caller that passed the
    // wrong keys or omitted the subaddress index would get a plausible-looking
    // but WRONG key image back, and the wallet would mark the wrong output (or
    // no output) as spent. Refusing is the only safe answer.
    {
        let recovered = curve25519_dalek::constants::ED25519_BASEPOINT_POINT * one_time_key;
        if recovered.compress().to_bytes() != output_point.compress().to_bytes() {
            return Err(
                "Output one-time key mismatch: recovered key does not control the output \
                 public key (wrong spend key, view key, or subaddress index); refusing to \
                 derive a key image"
                    .to_string(),
            );
        }
    }

    // Compute Hp(output_key)
    let hp = Point::biased_hash(output_point.compress().to_bytes());

    // Key image = one_time_key * Hp(output_key)
    let key_image = curve25519_dalek::EdwardsPoint::from(hp.into()) * one_time_key;
    let key_image_compressed = key_image.compress();

    Ok(hex::encode(key_image_compressed.to_bytes()))
}

/// Compute key image without needing the output public key.
///
/// This version derives the output key from the view/spend keys and tx_pub_key,
/// useful for verifying spent outputs from LWS which doesn't provide output_key.
///
/// Returns JSON: { "success": true, "data": "<key_image_hex>" }
/// or: { "success": false, "error": "<message>" }
///
/// `subaddr_major` / `subaddr_minor` are optional: both absent (or `(0, 0)`) =
/// primary address (unchanged). For a subaddress-received output both MUST be
/// supplied so the subaddress secret `m` is folded into the key offset; otherwise
/// the derived output key and key image would not match the on-chain output.
/// Supplying only one of the two is an error, not a fallback to the primary
/// address.
#[wasm_bindgen]
pub fn compute_key_image(
    view_key: &str,
    spend_key: &str,
    tx_pub_key: &str,
    output_index: u32,
    subaddr_major: Option<u32>,
    subaddr_minor: Option<u32>,
) -> String {
    let subaddr_index = match subaddr_index_from_parts(subaddr_major, subaddr_minor) {
        Ok(idx) => idx,
        Err(e) => return WasmResult::err(&e),
    };
    match compute_key_image_inner(view_key, spend_key, tx_pub_key, output_index, subaddr_index) {
        Ok(ki) => WasmResult::ok(ki),
        Err(e) => WasmResult::err(&e),
    }
}

fn compute_key_image_inner(
    view_key: &str,
    spend_key: &str,
    tx_pub_key: &str,
    output_index: u32,
    subaddr_index: Option<(u32, u32)>,
) -> Result<String, String> {
    let view_key_bytes = parse_hex_32(view_key)?;
    let spend_key_bytes = parse_hex_32(spend_key)?;
    let tx_pub_key_bytes = parse_hex_32(tx_pub_key)?;

    // Derive key offset: Hs(a*R || output_index) (+ subaddress secret m when set)
    let key_offset =
        derive_key_offset(&view_key_bytes, &tx_pub_key_bytes, output_index as usize, subaddr_index)
            .map_err(|e| e.to_string())?;

    // Parse spend key
    let spend_scalar = subtle::CtOption::<curve25519_dalek::Scalar>::from(
        curve25519_dalek::Scalar::from_canonical_bytes(spend_key_bytes)
    );
    if !bool::from(spend_scalar.is_some()) {
        return Err("Invalid spend key".to_string());
    }
    let spend_scalar = spend_scalar.unwrap();

    // one_time_private_key = spend_key + key_offset
    let one_time_private_key = spend_scalar + curve25519_dalek::Scalar::from(key_offset.into());

    // Derive the output public key: P = one_time_private_key * G
    let output_point = curve25519_dalek::constants::ED25519_BASEPOINT_POINT * one_time_private_key;
    let output_point_bytes = output_point.compress().to_bytes();

    // Compute Hp(P) using monero-oxide's biased_hash (proper hash_to_point)
    let hp = Point::biased_hash(output_point_bytes);

    // Key image = one_time_private_key * Hp(P)
    let key_image = curve25519_dalek::EdwardsPoint::from(hp.into()) * one_time_private_key;
    let key_image_compressed = key_image.compress();

    Ok(hex::encode(key_image_compressed.to_bytes()))
}

#[cfg(test)]
mod amount_deser_tests {
    use super::{LwsOutput, TxDestination};

    // Above 2^53: JSON-number precision would be lost in JavaScript, so the wallet
    // sends the amount as a decimal string. The signer must parse it exactly.
    const BIG: u64 = 9_007_199_254_740_993; // 2^53 + 1

    #[test]
    fn lws_output_amount_from_string_is_exact() {
        let json = format!(
            r#"{{"amount":"{BIG}","public_key":"aa","tx_pub_key":"bb","index":0,"global_index":1,"height":2,"rct":""}}"#
        );
        let out: LwsOutput = serde_json::from_str(&json).unwrap();
        assert_eq!(out.amount, BIG);
    }

    #[test]
    fn lws_output_amount_from_number_still_works() {
        // Backward compatibility: a JSON number (small, exact) must still deserialize.
        let json = r#"{"amount":12345,"public_key":"aa","tx_pub_key":"bb","index":0,"global_index":1,"height":2,"rct":""}"#;
        let out: LwsOutput = serde_json::from_str(json).unwrap();
        assert_eq!(out.amount, 12345);
    }

    #[test]
    fn destination_amount_from_string_is_exact() {
        let json = format!(r#"{{"address":"x","amount":"{BIG}"}}"#);
        let dest: TxDestination = serde_json::from_str(&json).unwrap();
        assert_eq!(dest.amount, BIG);
    }

    #[test]
    fn negative_or_garbage_amount_is_rejected() {
        assert!(serde_json::from_str::<TxDestination>(r#"{"address":"x","amount":"-1"}"#).is_err());
        assert!(serde_json::from_str::<TxDestination>(r#"{"address":"x","amount":"nope"}"#).is_err());
    }
}

#[cfg(test)]
mod subaddr_index_tests {
    use super::LwsOutput;

    /// Backward compat: an existing primary-only payload with NO subaddr_index
    /// field still parses, and maps to the primary (None) spend path.
    #[test]
    fn missing_subaddr_index_parses_as_primary() {
        let json = r#"{"amount":10,"public_key":"aa","tx_pub_key":"bb","index":0,"global_index":1,"height":2,"rct":""}"#;
        let out: LwsOutput = serde_json::from_str(json).unwrap();
        assert_eq!(out.subaddr_tuple(), None);
    }

    /// An explicit primary index (0,0) also maps to None-equivalent primary path.
    #[test]
    fn explicit_zero_subaddr_index_parses() {
        let json = r#"{"amount":10,"public_key":"aa","tx_pub_key":"bb","index":0,"global_index":1,"height":2,"rct":"","subaddr_index":{"major":0,"minor":0}}"#;
        let out: LwsOutput = serde_json::from_str(json).unwrap();
        assert_eq!(out.subaddr_tuple(), Some((0, 0)));
    }

    /// A real subaddress index is threaded through as (major, minor).
    #[test]
    fn subaddr_index_maps_to_tuple() {
        let json = r#"{"amount":10,"public_key":"aa","tx_pub_key":"bb","index":0,"global_index":1,"height":2,"rct":"","subaddr_index":{"major":1,"minor":7}}"#;
        let out: LwsOutput = serde_json::from_str(json).unwrap();
        assert_eq!(out.subaddr_tuple(), Some((1, 7)));
    }
}

#[cfg(test)]
mod key_image_guard_tests {
    use super::*;
    use crate::output::{derive_shared_secret, subaddress_secret};
    use curve25519_dalek::Scalar as DScalar;
    use curve25519_dalek::constants::ED25519_BASEPOINT_POINT;

    const OUTPUT_INDEX: u32 = 3;

    /// A self-consistent output as it would exist on chain.
    ///
    /// For a subaddress `(major, minor)`: `D = (b + m)·G` is the subaddress
    /// public spend key, the sender publishes `R = r·D`, and the one-time key is
    /// `P = Hs(8aR || o)·G + D`. For the primary address `D = B = b·G` and
    /// `R = r·G`. Returns `(view_key_hex, spend_key_hex, tx_pub_key_hex,
    /// output_key_hex)`.
    fn on_chain_output(subaddr: Option<(u32, u32)>) -> (String, String, String, String) {
        let a = DScalar::from_bytes_mod_order([7u8; 32]);
        let view_key = a.to_bytes();
        let b = DScalar::from_bytes_mod_order([11u8; 32]);

        // The subaddress spend secret, or zero for the primary address.
        let m = match subaddr {
            None | Some((0, 0)) => DScalar::ZERO,
            Some((major, minor)) => {
                DScalar::from(subaddress_secret(&view_key, major, minor).into())
            }
        };
        let d = ED25519_BASEPOINT_POINT * (b + m);

        // R = r·D (r·G for the primary address, where D == B).
        let r = DScalar::from_bytes_mod_order([13u8; 32]);
        let tx_pub_point = d * r;
        let tx_pub_key = tx_pub_point.compress().to_bytes();

        let shared =
            derive_shared_secret(&view_key, &tx_pub_key, OUTPUT_INDEX as usize).unwrap();
        let p = (ED25519_BASEPOINT_POINT * DScalar::from(shared.into())) + d;

        (
            hex::encode(view_key),
            hex::encode(b.to_bytes()),
            hex::encode(tx_pub_key),
            hex::encode(p.compress().to_bytes()),
        )
    }

    /// Both parts absent is the primary address; both present is a subaddress.
    #[test]
    fn subaddr_index_from_parts_accepts_both_or_neither() {
        assert_eq!(subaddr_index_from_parts(None, None).unwrap(), None);
        assert_eq!(
            subaddr_index_from_parts(Some(1), Some(7)).unwrap(),
            Some((1, 7))
        );
        assert_eq!(
            subaddr_index_from_parts(Some(0), Some(0)).unwrap(),
            Some((0, 0))
        );
    }

    /// A half-supplied index must be rejected, not silently downgraded to the
    /// primary derivation (which would return a wrong key image as a success).
    #[test]
    fn subaddr_index_from_parts_rejects_half_supplied_index() {
        assert!(subaddr_index_from_parts(Some(1), None).is_err());
        assert!(subaddr_index_from_parts(None, Some(7)).is_err());
    }

    /// The wasm entry points surface that rejection as an error result rather
    /// than a key image.
    #[test]
    fn wasm_entry_points_reject_half_supplied_index() {
        let (view_key, spend_key, tx_pub_key, output_key) = on_chain_output(Some((1, 7)));

        let out = derive_output_key_image(
            &view_key,
            &spend_key,
            &tx_pub_key,
            OUTPUT_INDEX,
            &output_key,
            Some(1),
            None,
        );
        assert!(out.contains(r#""success":false"#), "got {out}");
        assert!(out.contains("subaddr_minor is required"), "got {out}");

        let out = compute_key_image(&view_key, &spend_key, &tx_pub_key, OUTPUT_INDEX, None, Some(7));
        assert!(out.contains(r#""success":false"#), "got {out}");
        assert!(out.contains("subaddr_major is required"), "got {out}");
    }

    /// Regression: the primary-address path is untouched. A primary output still
    /// derives a key image, and it is the same one both entry points produce.
    #[test]
    fn primary_output_key_image_still_derives() {
        let (view_key, spend_key, tx_pub_key, output_key) = on_chain_output(None);

        let ki = derive_output_key_image_inner(
            &view_key,
            &spend_key,
            &tx_pub_key,
            OUTPUT_INDEX,
            &output_key,
            None,
        )
        .expect("primary output must still derive a key image");

        let computed =
            compute_key_image_inner(&view_key, &spend_key, &tx_pub_key, OUTPUT_INDEX, None)
                .unwrap();
        assert_eq!(ki, computed);
    }

    /// With the correct subaddress index the derivation succeeds and agrees with
    /// `compute_key_image_inner`, which reconstructs the output key from the same
    /// one-time private key.
    #[test]
    fn subaddress_output_with_correct_index_derives() {
        for idx in [(0u32, 1u32), (0, 7), (1, 2), (3, 100)] {
            let (view_key, spend_key, tx_pub_key, output_key) = on_chain_output(Some(idx));

            let ki = derive_output_key_image_inner(
                &view_key,
                &spend_key,
                &tx_pub_key,
                OUTPUT_INDEX,
                &output_key,
                Some(idx),
            )
            .unwrap_or_else(|e| panic!("subaddress {idx:?} must derive: {e}"));

            let computed = compute_key_image_inner(
                &view_key,
                &spend_key,
                &tx_pub_key,
                OUTPUT_INDEX,
                Some(idx),
            )
            .unwrap();
            assert_eq!(ki, computed, "both entry points must agree for {idx:?}");
        }
    }

    /// The money gate: a subaddress output whose index is omitted (or wrong) must
    /// NOT produce a key image. Before the `x·G == P` check this returned a
    /// well-formed but wrong key image, so the wallet would fail to recognize the
    /// output as spent.
    #[test]
    fn subaddress_output_without_index_is_refused() {
        let (view_key, spend_key, tx_pub_key, output_key) = on_chain_output(Some((1, 7)));

        let err = derive_output_key_image_inner(
            &view_key,
            &spend_key,
            &tx_pub_key,
            OUTPUT_INDEX,
            &output_key,
            None,
        )
        .expect_err("omitting the subaddress index must be refused, not silently wrong");
        assert!(err.contains("one-time key mismatch"), "got {err}");

        let err = derive_output_key_image_inner(
            &view_key,
            &spend_key,
            &tx_pub_key,
            OUTPUT_INDEX,
            &output_key,
            Some((1, 8)),
        )
        .expect_err("a wrong subaddress index must be refused");
        assert!(err.contains("one-time key mismatch"), "got {err}");
    }

    /// A wrong spend key is refused too (the check is not subaddress-specific).
    #[test]
    fn wrong_spend_key_is_refused() {
        let (view_key, _spend_key, tx_pub_key, output_key) = on_chain_output(None);
        let wrong = hex::encode(DScalar::from_bytes_mod_order([12u8; 32]).to_bytes());

        let err = derive_output_key_image_inner(
            &view_key,
            &wrong,
            &tx_pub_key,
            OUTPUT_INDEX,
            &output_key,
            None,
        )
        .expect_err("a wrong spend key must be refused");
        assert!(err.contains("one-time key mismatch"), "got {err}");
    }
}

#[cfg(test)]
mod recipient_key_tests {
    use super::*;
    use curve25519_dalek::constants::{ED25519_BASEPOINT_POINT, EIGHT_TORSION};
    use curve25519_dalek::traits::Identity;
    use curve25519_dalek::{EdwardsPoint, Scalar as DScalar};

    /// A key a real wallet could hold: `x·G` for a secret `x`.
    fn honest_key(seed: u8) -> EdwardsPoint {
        ED25519_BASEPOINT_POINT * DScalar::from_bytes_mod_order([seed; 32])
    }

    /// The point types an honest wallet never produces.
    fn bad_keys() -> Vec<(&'static str, EdwardsPoint)> {
        vec![
            ("identity", EdwardsPoint::identity()),
            ("small-order point", EIGHT_TORSION[1]),
            ("key with a torsion component", honest_key(5) + EIGHT_TORSION[3]),
        ]
    }

    /// Encode a Monero address with monero-oxide, as any sender would.
    fn xmr_address(kind: AddressType, spend: EdwardsPoint, view: EdwardsPoint) -> String {
        MoneroAddress::new(Network::Mainnet, kind, Point::from(spend), Point::from(view)).to_string()
    }

    /// Encode a Wownero address with its varint prefix.
    fn wow_address(prefix: &[u8], spend: EdwardsPoint, view: EdwardsPoint, payment_id: Option<[u8; 8]>) -> String {
        let mut raw = prefix.to_vec();
        raw.extend_from_slice(&spend.compress().to_bytes());
        raw.extend_from_slice(&view.compress().to_bytes());
        if let Some(id) = payment_id {
            raw.extend_from_slice(&id);
        }
        monero_base58::encode_check(raw)
    }

    const WOW_STANDARD: &[u8] = &[0xB2, 0x20];
    const WOW_INTEGRATED: &[u8] = &[0xB4, 0x20];
    const WOW_SUBADDRESS: &[u8] = &[0xB0, 0x5F];

    fn every_address(spend: EdwardsPoint, view: EdwardsPoint) -> Vec<(&'static str, String, Coin)> {
        vec![
            ("xmr standard", xmr_address(AddressType::Legacy, spend, view), Coin::Xmr),
            ("xmr integrated", xmr_address(AddressType::LegacyIntegrated([9; 8]), spend, view), Coin::Xmr),
            ("xmr subaddress", xmr_address(AddressType::Subaddress, spend, view), Coin::Xmr),
            ("wow standard", wow_address(WOW_STANDARD, spend, view, None), Coin::Wow),
            ("wow integrated", wow_address(WOW_INTEGRATED, spend, view, Some([9; 8])), Coin::Wow),
            ("wow subaddress", wow_address(WOW_SUBADDRESS, spend, view, None), Coin::Wow),
        ]
    }

    #[test]
    fn honest_keys_parse_for_every_address_kind() {
        for (label, address, coin) in every_address(honest_key(3), honest_key(4)) {
            assert!(
                parse_address(&address, Network::Mainnet, coin).is_ok(),
                "{label} with honest keys was refused"
            );
        }
    }

    #[test]
    fn a_bad_spend_key_is_refused() {
        for (key_label, bad) in bad_keys() {
            for (label, address, coin) in every_address(bad, honest_key(4)) {
                let err = parse_address(&address, Network::Mainnet, coin)
                    .expect_err(&format!("{label} with a {key_label} spend key was accepted"));
                assert!(err.contains("invalid public key"), "{label}: {err}");
            }
        }
    }

    #[test]
    fn a_bad_view_key_is_refused() {
        for (key_label, bad) in bad_keys() {
            for (label, address, coin) in every_address(honest_key(3), bad) {
                let err = parse_address(&address, Network::Mainnet, coin)
                    .expect_err(&format!("{label} with a {key_label} view key was accepted"));
                assert!(err.contains("invalid public key"), "{label}: {err}");
            }
        }
    }

    /// The refusal stays inside the coin gate: a key check never turns a
    /// cross-chain address into an accepted one.
    #[test]
    fn coin_gate_still_refuses_cross_chain_addresses() {
        let xmr = xmr_address(AddressType::Legacy, honest_key(3), honest_key(4));
        let wow = wow_address(WOW_STANDARD, honest_key(3), honest_key(4), None);
        assert!(parse_address(&xmr, Network::Mainnet, Coin::Wow).is_err());
        assert!(parse_address(&wow, Network::Mainnet, Coin::Xmr).is_err());
    }
}
