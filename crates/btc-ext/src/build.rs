//! Build unsigned PSBTs for BTC/LTC sends.
//!
//! v1 scope: single-recipient send with optional change output, P2WPKH
//! (BIP84) inputs and outputs. The caller supplies (a) the master xprv
//! (so we can derive each input's pubkey + populate `bip32_derivation`
//! origin info that `sign_psbt` will resolve later) and (b) a list of
//! inputs from the caller's UTXO set + the recipient/change parameters.
//!
//! Out of scope (v1): P2TR (BIP86) inputs (sender side), multi-recipient
//! sends, RBF-replacement of an earlier tx, manual locktime overrides.
//! Each is layered on top of the same PSBT primitive; add when needed.
//!
//! Why the master xprv is required (not just the master xpub): the
//! `bip32_derivation` map needs the master fingerprint, and the cheapest
//! way to get a stable fingerprint matching `sign_psbt`'s later view of
//! the same key is to derive both from the same xprv at PSBT-build time.
//! Callers that don't want to pass the xprv here can build a parallel
//! function from the xpub once we have one.

use bitcoin::absolute::LockTime;
use bitcoin::bip32::{DerivationPath, Xpriv};
use bitcoin::psbt::{Input as PsbtInput, Output as PsbtOutput, Psbt};
use bitcoin::secp256k1::Secp256k1;
use bitcoin::transaction::Version;
use bitcoin::{
    Amount, CompressedPublicKey, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Txid,
    Witness,
};
use core::str::FromStr;
use std::collections::BTreeMap;

use crate::address::decode_recipient_script;
use crate::network::Network;

#[derive(Debug)]
pub enum BuildError {
    InvalidTxid,
    InvalidRecipient,
    InvalidChangeAddress,
    InvalidInputPath,
    InsufficientFunds {
        selected_sat: u64,
        needed_sat: u64,
    },
    DerivationFailed,
    AddressNetworkMismatch,
    DustChange,
    InvalidPsbt,
    NotFinalized,
    /// Fail-closed money gate G9: the P2WPKH script derived from an input's
    /// `master_path` did not match the `owner_address` the caller tagged that
    /// UTXO with. Signing anyway would build against the wrong key/path and
    /// broadcast a wrong-sighash (or wrong-owner) transaction. We refuse at
    /// build time instead, turning a would-be bad broadcast into an error.
    InputScriptMismatch {
        input_index: usize,
    },
    /// The `owner_address` tag on an input could not be decoded for the
    /// selected network (bad bech32 / wrong HRP). Fail closed rather than skip
    /// the G9 check.
    InvalidOwnerAddress {
        input_index: usize,
    },
    /// The `OP_RETURN` payload was empty or longer than
    /// [`MAX_OP_RETURN_BYTES`].
    InvalidOpReturn {
        len: usize,
    },
}

impl core::fmt::Display for BuildError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            BuildError::InvalidTxid => write!(f, "invalid input txid"),
            BuildError::InvalidRecipient => write!(f, "invalid recipient address"),
            BuildError::InvalidChangeAddress => write!(f, "invalid change address"),
            BuildError::InvalidInputPath => write!(f, "invalid input BIP32 path"),
            BuildError::InsufficientFunds {
                selected_sat,
                needed_sat,
            } => write!(
                f,
                "insufficient funds: selected {selected_sat} sat, need {needed_sat} sat"
            ),
            BuildError::DerivationFailed => write!(f, "BIP32 derivation failed"),
            BuildError::AddressNetworkMismatch => {
                write!(f, "recipient/change address network does not match selected network")
            }
            BuildError::DustChange => write!(f, "change output below dust limit"),
            BuildError::InvalidPsbt => write!(f, "invalid PSBT"),
            BuildError::NotFinalized => write!(f, "PSBT is not fully signed/finalized"),
            BuildError::InputScriptMismatch { input_index } => write!(
                f,
                "input {input_index}: derived script_pubkey does not match the tagged owner address (path/address mismatch)"
            ),
            BuildError::InvalidOwnerAddress { input_index } => {
                write!(f, "input {input_index}: owner address could not be decoded for this network")
            }
            BuildError::InvalidOpReturn { len } => write!(
                f,
                "OP_RETURN payload of {len} bytes is outside 1..={MAX_OP_RETURN_BYTES}"
            ),
        }
    }
}

impl std::error::Error for BuildError {}

/// One UTXO the caller wants to spend.
///
/// `master_path` is the BIP32 path (relative to the master xprv) where
/// this UTXO's address was derived, e.g. `m/84'/0'/0'/0/3` for the
/// fourth receive address on the first BIP84 account. This is what the
/// PSBT `bip32_derivation` map needs, and it's what makes `sign_psbt`
/// know which child key to use when signing later.
#[derive(Debug, Clone)]
pub struct UnsignedInput {
    pub txid: String,
    pub vout: u32,
    pub value_sat: u64,
    pub master_path: String,
    /// Optional bech32 address this UTXO belongs to (the wallet's own tag for
    /// which receive/change address owns it). When present, `build_psbt`
    /// asserts the P2WPKH script derived from `master_path` equals this
    /// address's script: money gate G9. `None` preserves the pre-fresh-address
    /// single-path behavior (no cross-check), so flag-off callers are
    /// byte-for-byte unchanged.
    pub owner_address: Option<String>,
}

/// Parameters for `build_psbt`.
pub struct BuildParams<'a> {
    pub network: Network,
    pub inputs: &'a [UnsignedInput],
    pub recipient_address: &'a str,
    pub recipient_sat: u64,
    /// Optional change output. Omit (or pass with `change_sat = 0`) to send
    /// everything net of fee to the recipient.
    pub change_address: Option<&'a str>,
    pub change_sat: u64,
    /// Master xprv: used to derive each input's pubkey + populate
    /// `bip32_derivation` origin. The xprv version bytes should match
    /// `network`; otherwise the resulting PSBT will be useless on the
    /// target chain.
    pub master_xpriv: &'a Xpriv,
    /// Optional `OP_RETURN` payload, appended as the LAST output with a zero
    /// value. THORChain reads its swap memo from here, and its quote notes
    /// require exactly this order: inbound address first, change second,
    /// `OP_RETURN` third. At most [`MAX_OP_RETURN_BYTES`]; larger payloads are
    /// refused rather than truncated, since a truncated memo routes funds by
    /// whatever prefix survived.
    pub op_return_data: Option<&'a [u8]>,
}

/// Standard relay policy caps an `OP_RETURN` payload at 80 bytes.
pub const MAX_OP_RETURN_BYTES: usize = 80;

/// P2WPKH dust limit per BIP-376 / Bitcoin Core. LTC inherits this.
pub const DUST_LIMIT_P2WPKH: u64 = 294;

/// Extract the final network-broadcastable transaction hex from a fully-
/// signed PSBT. Wraps `bitcoin::Psbt::extract_tx`, which finalizes the
/// PSBT (combining all signatures into witness scripts) and serializes
/// the resulting transaction as raw hex.
pub fn extract_tx(psbt_base64: &str) -> Result<String, BuildError> {
    use bitcoin::consensus::encode::serialize_hex;
    let psbt = Psbt::from_str(psbt_base64).map_err(|_| BuildError::InvalidPsbt)?;
    let tx = psbt.extract_tx().map_err(|_| BuildError::NotFinalized)?;
    Ok(serialize_hex(&tx))
}

/// Build an unsigned base64-encoded PSBT ready for `sign_psbt`.
///
/// Caller responsibility:
/// - UTXO selection (we assume `inputs` is the final spend set).
/// - Fee math (we trust `recipient_sat + change_sat <= sum(inputs)`;
///   the difference is the fee; we don't validate it here).
/// - Change address generation (any change goes to `change_address`;
///   pass `None` to skip).
///
/// Sequence is set to `0xfffffffd` on every input to signal RBF
/// (BIP125). Locktime is 0; we don't use absolute locktimes for normal
/// sends.
pub fn build_psbt(params: &BuildParams<'_>) -> Result<String, BuildError> {
    let total_in: u64 = params.inputs.iter().map(|i| i.value_sat).sum();
    let total_out = params.recipient_sat.saturating_add(params.change_sat);
    if total_in < total_out {
        return Err(BuildError::InsufficientFunds {
            selected_sat: total_in,
            needed_sat: total_out,
        });
    }

    // Dust-check change. The recipient amount is the user's
    // responsibility: if they ask to send dust we let them.
    if params.change_address.is_some()
        && params.change_sat > 0
        && params.change_sat < DUST_LIMIT_P2WPKH
    {
        return Err(BuildError::DustChange);
    }

    let secp = Secp256k1::new();
    let btc_network = params.network.as_bitcoin_network();

    // ---- Parse recipient + change addresses ----
    //
    // We can't use `bitcoin::Address::from_str` here because rust-bitcoin's
    // Address parser only knows BTC's bech32 HRPs (`bc` / `tb`); LTC's
    // `ltc` / `tltc` addresses would fail to parse. `decode_recipient_script`
    // handles both chains uniformly (decodes bech32 directly, checks HRP
    // against the selected network, constructs the script_pubkey for
    // legacy P2PKH/P2SH or enabled witness recipients).
    let recipient_script = decode_recipient_script(params.recipient_address, params.network)
        .map_err(|_| BuildError::InvalidRecipient)?;
    let change_script = match params.change_address {
        Some(addr) if params.change_sat > 0 => Some(
            decode_recipient_script(addr, params.network)
                .map_err(|_| BuildError::InvalidChangeAddress)?,
        ),
        _ => None,
    };

    // ---- Build the unsigned transaction skeleton ----
    let tx_in: Vec<TxIn> = params
        .inputs
        .iter()
        .map(|i| {
            let txid = Txid::from_str(&i.txid).map_err(|_| BuildError::InvalidTxid)?;
            Ok(TxIn {
                previous_output: OutPoint::new(txid, i.vout),
                script_sig: ScriptBuf::new(),
                sequence: Sequence(0xfffffffd), // RBF-enabled
                witness: Witness::new(),
            })
        })
        .collect::<Result<_, BuildError>>()?;

    let mut tx_out = vec![TxOut {
        value: Amount::from_sat(params.recipient_sat),
        script_pubkey: recipient_script,
    }];
    if let Some(script) = change_script {
        tx_out.push(TxOut {
            value: Amount::from_sat(params.change_sat),
            script_pubkey: script,
        });
    }
    if let Some(data) = params.op_return_data {
        if data.is_empty() || data.len() > MAX_OP_RETURN_BYTES {
            return Err(BuildError::InvalidOpReturn { len: data.len() });
        }
        let push = bitcoin::script::PushBytesBuf::try_from(data.to_vec())
            .map_err(|_| BuildError::InvalidOpReturn { len: data.len() })?;
        tx_out.push(TxOut {
            value: Amount::ZERO,
            script_pubkey: ScriptBuf::new_op_return(push),
        });
    }

    let unsigned_tx = Transaction {
        version: Version::TWO,
        lock_time: LockTime::ZERO,
        input: tx_in,
        output: tx_out,
    };

    // ---- Wrap as PSBT, populate per-input fields ----
    let mut psbt = Psbt::from_unsigned_tx(unsigned_tx).map_err(|_| BuildError::DerivationFailed)?;
    let master_fingerprint = params.master_xpriv.fingerprint(&secp);

    for (idx, input_meta) in params.inputs.iter().enumerate() {
        let path: DerivationPath = input_meta
            .master_path
            .parse()
            .map_err(|_| BuildError::InvalidInputPath)?;
        let child_xpriv = params
            .master_xpriv
            .derive_priv(&secp, &path)
            .map_err(|_| BuildError::DerivationFailed)?;
        let child_pubkey = CompressedPublicKey::from_private_key(&secp, &child_xpriv.to_priv())
            .map_err(|_| BuildError::DerivationFailed)?;

        // P2WPKH script_pubkey from the child pubkey's hash160.
        let script_pubkey = ScriptBuf::new_p2wpkh(&child_pubkey.wpubkey_hash());

        // Money gate G9 (fail-closed): if the caller tagged this UTXO with the
        // address it believes owns it, the script we just derived from
        // `master_path` MUST match that address's script. A mismatch means the
        // path and the on-chain output disagree; signing would produce a
        // wrong-sighash / wrong-owner spend. Refuse to build instead. When
        // `owner_address` is None (single-address / flag-off path) this check
        // is skipped and behavior is unchanged.
        if let Some(owner) = input_meta.owner_address.as_deref() {
            let owner_script = decode_recipient_script(owner, params.network)
                .map_err(|_| BuildError::InvalidOwnerAddress { input_index: idx })?;
            if owner_script != script_pubkey {
                return Err(BuildError::InputScriptMismatch { input_index: idx });
            }
        }

        // bip32_derivation map entry: `sign_psbt` walks this to know
        // which child key signs which input.
        let mut bip32_derivation = BTreeMap::new();
        bip32_derivation.insert(child_pubkey.0, (master_fingerprint, path));

        psbt.inputs[idx] = PsbtInput {
            witness_utxo: Some(TxOut {
                value: Amount::from_sat(input_meta.value_sat),
                script_pubkey,
            }),
            bip32_derivation,
            ..Default::default()
        };
    }

    // Empty PsbtOutput entries for each output: keeps the PSBT spec-
    // valid; signers and bookkeepers may attach metadata later.
    psbt.outputs = (0..psbt.unsigned_tx.output.len())
        .map(|_| PsbtOutput::default())
        .collect();

    // Sanity check we didn't accidentally end up on the wrong network
    // (e.g. xprv is mainnet but addresses were testnet; already caught
    // by `decode_recipient_script`'s HRP comparison, this is
    // belt-and-suspenders).
    if params.master_xpriv.network != btc_network.into() {
        return Err(BuildError::AddressNetworkMismatch);
    }

    Ok(psbt.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bip32::mnemonic_to_xpriv;

    const ABANDON_MNEMONIC: &str =
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

    #[test]
    fn build_psbt_single_input_single_output_no_change() {
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).expect("xprv");

        // Fake UTXO: txid = 32 bytes of 0x11, vout 0, value 1 BTC.
        let inputs = vec![UnsignedInput {
            txid: "1111111111111111111111111111111111111111111111111111111111111111".to_string(),
            vout: 0,
            value_sat: 100_000_000,
            master_path: "m/84'/0'/0'/0/0".to_string(),
            owner_address: None,
        }];

        let psbt_b64 = build_psbt(&BuildParams {
            network: Network::BtcMainnet,
            inputs: &inputs,
            recipient_address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", // BIP-173 sample
            recipient_sat: 99_000_000,
            change_address: None,
            change_sat: 0,
            master_xpriv: &master,
            op_return_data: None,
        })
        .expect("build_psbt");

        // Round-trip: parse back, check input + output counts.
        let psbt = Psbt::from_str(&psbt_b64).expect("parse");
        assert_eq!(psbt.inputs.len(), 1);
        assert_eq!(psbt.outputs.len(), 1);
        assert!(psbt.inputs[0].witness_utxo.is_some());
        assert_eq!(psbt.inputs[0].bip32_derivation.len(), 1);
    }

    #[test]
    fn build_psbt_accepts_ltc_recipient_address() {
        // Regression: `bitcoin::Address::from_str` doesn't know LTC HRPs,
        // so the old `parse_address_for_network` helper rejected every
        // valid LTC recipient. `decode_recipient_script` handles both
        // chains via direct bech32 decoding + HRP check.
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::LtcMainnet).unwrap();
        let inputs = vec![UnsignedInput {
            txid: "2222222222222222222222222222222222222222222222222222222222222222".to_string(),
            vout: 0,
            value_sat: 1_000_000,
            master_path: "m/84'/2'/0'/0/0".to_string(),
            owner_address: None,
        }];

        let psbt_b64 = build_psbt(&BuildParams {
            network: Network::LtcMainnet,
            inputs: &inputs,
            // Real-shape LTC bech32 P2WPKH; specific address doesn't matter.
            recipient_address: "ltc1q7r4kygvluu4q8syms7kvxyl35e3aehgquatz2e",
            recipient_sat: 999_000,
            change_address: None,
            change_sat: 0,
            master_xpriv: &master,
            op_return_data: None,
        })
        .expect("build_psbt should accept LTC recipient");

        let psbt = Psbt::from_str(&psbt_b64).unwrap();
        assert_eq!(psbt.outputs.len(), 1);
    }

    #[test]
    fn build_psbt_rejects_btc_address_on_ltc_network() {
        // Network mismatch: BTC address sent to an LTC tx → BadHrp →
        // InvalidRecipient.
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::LtcMainnet).unwrap();
        let inputs = vec![UnsignedInput {
            txid: "2222222222222222222222222222222222222222222222222222222222222222".to_string(),
            vout: 0,
            value_sat: 1_000_000,
            master_path: "m/84'/2'/0'/0/0".to_string(),
            owner_address: None,
        }];

        let err = build_psbt(&BuildParams {
            network: Network::LtcMainnet,
            inputs: &inputs,
            recipient_address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", // BTC, not LTC
            recipient_sat: 999_000,
            change_address: None,
            change_sat: 0,
            master_xpriv: &master,
            op_return_data: None,
        })
        .unwrap_err();
        assert!(matches!(err, BuildError::InvalidRecipient));
    }

    #[test]
    fn build_psbt_with_change() {
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let inputs = vec![UnsignedInput {
            txid: "1111111111111111111111111111111111111111111111111111111111111111".to_string(),
            vout: 0,
            value_sat: 100_000_000,
            master_path: "m/84'/0'/0'/0/0".to_string(),
            owner_address: None,
        }];

        let psbt_b64 = build_psbt(&BuildParams {
            network: Network::BtcMainnet,
            inputs: &inputs,
            recipient_address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
            recipient_sat: 50_000_000,
            change_address: Some("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4"),
            change_sat: 49_999_000, // 1000 sat fee
            master_xpriv: &master,
            op_return_data: None,
        })
        .expect("build_psbt with change");

        let psbt = Psbt::from_str(&psbt_b64).unwrap();
        assert_eq!(psbt.inputs.len(), 1);
        assert_eq!(psbt.outputs.len(), 2);
    }

    #[test]
    fn insufficient_funds_errors() {
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let inputs = vec![UnsignedInput {
            txid: "1111111111111111111111111111111111111111111111111111111111111111".to_string(),
            vout: 0,
            value_sat: 1000,
            master_path: "m/84'/0'/0'/0/0".to_string(),
            owner_address: None,
        }];

        let err = build_psbt(&BuildParams {
            network: Network::BtcMainnet,
            inputs: &inputs,
            recipient_address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
            recipient_sat: 2000,
            change_address: None,
            change_sat: 0,
            master_xpriv: &master,
            op_return_data: None,
        })
        .unwrap_err();
        assert!(matches!(err, BuildError::InsufficientFunds { .. }));
    }

    #[test]
    fn dust_change_errors() {
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let inputs = vec![UnsignedInput {
            txid: "1111111111111111111111111111111111111111111111111111111111111111".to_string(),
            vout: 0,
            value_sat: 100_000,
            master_path: "m/84'/0'/0'/0/0".to_string(),
            owner_address: None,
        }];

        let err = build_psbt(&BuildParams {
            network: Network::BtcMainnet,
            inputs: &inputs,
            recipient_address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
            recipient_sat: 99_900,
            change_address: Some("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4"),
            change_sat: 100, // below DUST_LIMIT_P2WPKH = 294
            master_xpriv: &master,
            op_return_data: None,
        })
        .unwrap_err();
        assert!(matches!(err, BuildError::DustChange));
    }

    #[test]
    fn owner_address_match_builds_ok() {
        // Money gate G9 (happy path): an input tagged with the address its own
        // `master_path` derives to must build cleanly. We derive the expected
        // address from the same path via the crate's own helpers so the test is
        // self-consistent (no hardcoded vector to drift).
        use crate::address::AddressKind;
        use crate::{derive_address, derive_xpriv};
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let child = derive_xpriv(&master, "m/84'/0'/0'/0/0").unwrap();
        let owner = derive_address(&child, AddressKind::P2wpkh, Network::BtcMainnet).unwrap();

        let inputs = vec![UnsignedInput {
            txid: "1111111111111111111111111111111111111111111111111111111111111111".to_string(),
            vout: 0,
            value_sat: 100_000_000,
            master_path: "m/84'/0'/0'/0/0".to_string(),
            owner_address: Some(owner),
        }];
        build_psbt(&BuildParams {
            network: Network::BtcMainnet,
            inputs: &inputs,
            recipient_address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
            recipient_sat: 99_000_000,
            change_address: None,
            change_sat: 0,
            master_xpriv: &master,
            op_return_data: None,
        })
        .expect("matching owner address should build");
    }

    #[test]
    fn owner_address_mismatch_fails_closed() {
        // Money gate G9 (fail-closed): tag an input at path `.../0/0` with the
        // address of a DIFFERENT path (`.../0/1`). The script derived from the
        // build path won't match the tag, so build_psbt must refuse rather than
        // sign a wrong-owner/wrong-sighash spend.
        use crate::address::AddressKind;
        use crate::{derive_address, derive_xpriv};
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let other_child = derive_xpriv(&master, "m/84'/0'/0'/0/1").unwrap();
        let wrong_owner =
            derive_address(&other_child, AddressKind::P2wpkh, Network::BtcMainnet).unwrap();

        let inputs = vec![UnsignedInput {
            txid: "1111111111111111111111111111111111111111111111111111111111111111".to_string(),
            vout: 0,
            value_sat: 100_000_000,
            master_path: "m/84'/0'/0'/0/0".to_string(),
            owner_address: Some(wrong_owner),
        }];
        let err = build_psbt(&BuildParams {
            network: Network::BtcMainnet,
            inputs: &inputs,
            recipient_address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
            recipient_sat: 99_000_000,
            change_address: None,
            change_sat: 0,
            master_xpriv: &master,
            op_return_data: None,
        })
        .unwrap_err();
        assert!(matches!(
            err,
            BuildError::InputScriptMismatch { input_index: 0 }
        ));
    }

    #[test]
    fn round_trip_through_sign_psbt() {
        // Build → sign → finalize → extract. Asserts that the final
        // extracted tx has a non-empty witness for the input, i.e. the
        // PSBT was actually finalized (not just signed-with-partial-sigs).
        // Pre-2026-05-12 sign_psbt skipped finalization and extract_tx
        // returned a tx with empty witnesses, which every node rejected
        // as "the transaction was rejected by network rules".
        use crate::psbt::sign_psbt;
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let inputs = vec![UnsignedInput {
            txid: "1111111111111111111111111111111111111111111111111111111111111111".to_string(),
            vout: 0,
            value_sat: 100_000_000,
            master_path: "m/84'/0'/0'/0/0".to_string(),
            owner_address: None,
        }];
        let unsigned = build_psbt(&BuildParams {
            network: Network::BtcMainnet,
            inputs: &inputs,
            recipient_address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
            recipient_sat: 99_999_000,
            change_address: None,
            change_sat: 0,
            master_xpriv: &master,
            op_return_data: None,
        })
        .unwrap();

        let (signed_psbt, report) = sign_psbt(&unsigned, &master).expect("sign");
        assert_eq!(report.inputs_total, 1);
        assert_eq!(report.inputs_signed, 1);

        // Extract the final network-format tx and verify the witness is
        // populated. P2WPKH witness = [sig+sighash_byte, compressed_pubkey]
        // → exactly 2 items, neither empty.
        let tx_hex = extract_tx(&signed_psbt).expect("extract_tx");
        let tx_bytes = hex::decode(&tx_hex).unwrap();
        let tx: bitcoin::Transaction =
            bitcoin::consensus::encode::deserialize(&tx_bytes).expect("decode tx");
        assert_eq!(tx.input.len(), 1);
        let witness = &tx.input[0].witness;
        assert_eq!(
            witness.len(),
            2,
            "P2WPKH witness should have 2 items (sig, pubkey)"
        );
        assert!(
            !witness.iter().any(<[u8]>::is_empty),
            "witness items must be non-empty"
        );
    }

    fn memo_inputs() -> Vec<UnsignedInput> {
        vec![UnsignedInput {
            txid: "1111111111111111111111111111111111111111111111111111111111111111".to_string(),
            vout: 0,
            value_sat: 100_000_000,
            master_path: "m/84'/0'/0'/0/0".to_string(),
            owner_address: None,
        }]
    }

    fn memo_params<'a>(
        inputs: &'a [UnsignedInput],
        master: &'a Xpriv,
        change: bool,
        memo: Option<&'a [u8]>,
    ) -> BuildParams<'a> {
        BuildParams {
            network: Network::BtcMainnet,
            inputs,
            recipient_address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
            recipient_sat: if change { 50_000_000 } else { 99_000_000 },
            change_address: change.then_some("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4"),
            change_sat: if change { 49_999_000 } else { 0 },
            master_xpriv: master,
            op_return_data: memo,
        }
    }

    fn op_return_payload(script: &ScriptBuf) -> Vec<u8> {
        script
            .instructions()
            .filter_map(|i| match i {
                Ok(bitcoin::script::Instruction::PushBytes(b)) => Some(b.as_bytes().to_vec()),
                _ => None,
            })
            .flatten()
            .collect()
    }

    #[test]
    fn op_return_memo_is_the_last_zero_value_output() {
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let inputs = memo_inputs();
        let memo: &[u8] = b"=:l:ltc1qp6r3vr50h7ehdq5qw2k8alzqwjq76xd5ux38mz:1212699958";
        let psbt_b64 = build_psbt(&memo_params(&inputs, &master, true, Some(memo))).expect("memo");
        let psbt = Psbt::from_str(&psbt_b64).unwrap();
        let outs = &psbt.unsigned_tx.output;
        assert_eq!(outs.len(), 3, "inbound, change, OP_RETURN");
        assert_eq!(psbt.outputs.len(), 3);
        assert_eq!(outs[0].value, Amount::from_sat(50_000_000));
        assert_eq!(outs[1].value, Amount::from_sat(49_999_000));
        assert_eq!(outs[2].value, Amount::ZERO);
        assert!(outs[2].script_pubkey.is_op_return());
        assert_eq!(op_return_payload(&outs[2].script_pubkey), memo.to_vec());
    }

    #[test]
    fn op_return_memo_without_change_follows_the_recipient() {
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let inputs = memo_inputs();
        let psbt_b64 = build_psbt(&memo_params(&inputs, &master, false, Some(b"=:l:x"))).unwrap();
        let psbt = Psbt::from_str(&psbt_b64).unwrap();
        assert_eq!(psbt.unsigned_tx.output.len(), 2);
        assert!(psbt.unsigned_tx.output[1].script_pubkey.is_op_return());
    }

    #[test]
    fn op_return_memo_outside_policy_size_is_refused() {
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let inputs = memo_inputs();
        let empty: Vec<u8> = vec![];
        let long = vec![b'a'; MAX_OP_RETURN_BYTES + 1];
        for memo in [&empty, &long] {
            let err = build_psbt(&memo_params(&inputs, &master, false, Some(memo))).unwrap_err();
            assert!(matches!(err, BuildError::InvalidOpReturn { .. }));
        }
        let at_limit = vec![b'a'; MAX_OP_RETURN_BYTES];
        assert!(build_psbt(&memo_params(&inputs, &master, false, Some(&at_limit))).is_ok());
    }

    #[test]
    fn p2wsh_recipient_builder_policy_and_signed_template() {
        use crate::address::{derive_address, AddressKind};
        use crate::bip32::derive_xpriv;
        for network in [Network::BtcMainnet, Network::LtcMainnet] {
            let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", network).unwrap();
            let input_path = format!("m/84'/{}'/0'/0/0", network.bip44_coin_type());
            let owner = derive_address(
                &derive_xpriv(&master, &input_path).unwrap(),
                AddressKind::P2wpkh,
                network,
            )
            .unwrap();
            let change_path = format!("m/84'/{}'/0'/1/0", network.bip44_coin_type());
            let change = derive_address(
                &derive_xpriv(&master, &change_path).unwrap(),
                AddressKind::P2wpkh,
                network,
            )
            .unwrap();
            let recipient = bech32::segwit::encode_v0(
                bech32::Hrp::parse(network.bech32_hrp()).unwrap(),
                &[0x42; 32],
            )
            .unwrap();
            let inputs: Vec<_> = [0x22, 0x11]
                .into_iter()
                .map(|byte| UnsignedInput {
                    txid: hex::encode([byte; 32]),
                    vout: 1,
                    value_sat: 500_000,
                    master_path: input_path.clone(),
                    owner_address: Some(owner.clone()),
                })
                .collect();
            let params = BuildParams {
                network,
                inputs: &inputs,
                recipient_address: &recipient,
                recipient_sat: 600_000,
                change_address: Some(&change),
                change_sat: 399_000,
                master_xpriv: &master,
                op_return_data: None,
            };
            let result = build_psbt(&params);
            #[cfg(not(feature = "swap-p2wsh-recipient"))]
            assert!(matches!(result, Err(BuildError::InvalidRecipient)));
            #[cfg(feature = "swap-p2wsh-recipient")]
            {
                use crate::psbt::sign_psbt;
                use bitcoin::hashes::Hash;
                let unsigned = result.unwrap();
                let psbt = Psbt::from_str(&unsigned).unwrap();
                let expected = Transaction {
                    version: Version::TWO,
                    lock_time: LockTime::ZERO,
                    input: inputs
                        .iter()
                        .map(|input| TxIn {
                            previous_output: OutPoint::new(
                                Txid::from_str(&input.txid).unwrap(),
                                input.vout,
                            ),
                            script_sig: ScriptBuf::new(),
                            sequence: Sequence(0xfffffffd),
                            witness: Witness::new(),
                        })
                        .collect(),
                    output: vec![
                        TxOut {
                            value: Amount::from_sat(600_000),
                            script_pubkey: ScriptBuf::new_p2wsh(
                                &bitcoin::WScriptHash::from_byte_array([0x42; 32]),
                            ),
                        },
                        TxOut {
                            value: Amount::from_sat(399_000),
                            script_pubkey: decode_recipient_script(&change, network).unwrap(),
                        },
                    ],
                };
                assert!(psbt.unsigned_tx == expected);
                let (signed, report) = sign_psbt(&unsigned, &master).unwrap();
                assert_eq!(report.inputs_signed, inputs.len());
                assert_eq!(report.inputs_total, inputs.len());
                assert!(Psbt::from_str(&signed).unwrap().unsigned_tx == expected);
                let bytes = hex::decode(extract_tx(&signed).unwrap()).unwrap();
                let mut transaction: Transaction = bitcoin::consensus::deserialize(&bytes).unwrap();
                assert!(transaction.compute_txid() == expected.compute_txid());
                assert!(transaction.output == expected.output);
                assert!(transaction
                    .input
                    .iter()
                    .all(|input| !input.witness.is_empty()
                        && input.witness.iter().all(|part| !part.is_empty())));
                for input in &mut transaction.input {
                    input.witness.clear();
                }
                assert!(
                    bitcoin::consensus::serialize(&transaction)
                        == bitcoin::consensus::serialize(&expected)
                );
                // Output decoding cannot establish ownership of a P2WSH input.
                let mut wrong_owner = inputs.clone();
                wrong_owner[0].owner_address = Some(recipient.clone());
                assert!(matches!(
                    build_psbt(&BuildParams {
                        inputs: &wrong_owner,
                        ..params
                    }),
                    Err(BuildError::InputScriptMismatch { input_index: 0 })
                ));
            }
        }
    }

    #[test]
    fn legacy_recipient_signed_outputs_preserve_value_fee_and_valid_witness() {
        use crate::psbt::sign_psbt;
        use bitcoin::hashes::Hash;
        for network in [Network::BtcMainnet, Network::LtcMainnet] {
            let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", network).unwrap();
            let path = if network.is_litecoin() {
                "m/84'/2'/0'/0/0"
            } else {
                "m/84'/0'/0'/0/0"
            };
            let child = crate::bip32::derive_xpriv(&master, path).unwrap();
            let owner = crate::address::derive_address(
                &child,
                crate::address::AddressKind::P2wpkh,
                network,
            )
            .unwrap();
            let owner_script = decode_recipient_script(&owner, network).unwrap();
            let inputs = vec![UnsignedInput {
                txid: "00".repeat(32),
                vout: 0,
                value_sat: 100_000,
                master_path: path.to_owned(),
                owner_address: None,
            }];
            for version in [network.p2pkh_version(), network.p2sh_version()] {
                let recipient = bs58::encode([vec![version], vec![0x42; 20]].concat())
                    .with_check()
                    .into_string();
                let expected_script = decode_recipient_script(&recipient, network).unwrap();
                for (sweep, memo) in [
                    (false, None),
                    (true, None),
                    (false, Some("=:LTC:public-fixture")),
                ] {
                    let memo_bytes = memo.map_or(0, |text| 11 + text.len());
                    let outputs =
                        9 + expected_script.len() + if sweep { 0 } else { 31 } + memo_bytes;
                    let rate = 7_u64;
                    let vsize = (4 * (10 + 41 + outputs) + 111).div_ceil(4);
                    let fee = vsize as u64 * rate;
                    let recipient_sat = if sweep { 100_000 - fee } else { 50_000 };
                    let change_sat = if sweep {
                        0
                    } else {
                        100_000 - recipient_sat - fee
                    };
                    let unsigned = build_psbt(&BuildParams {
                        network,
                        inputs: &inputs,
                        recipient_address: &recipient,
                        recipient_sat,
                        change_address: if sweep { None } else { Some(&owner) },
                        change_sat,
                        master_xpriv: &master,
                        op_return_data: memo.map(str::as_bytes),
                    })
                    .unwrap();
                    let (signed, report) = sign_psbt(&unsigned, &master).unwrap();
                    assert_eq!(report.inputs_signed, 1);
                    let raw = hex::decode(extract_tx(&signed).unwrap()).unwrap();
                    let tx: bitcoin::Transaction = bitcoin::consensus::deserialize(&raw).unwrap();
                    assert_eq!(tx.output[0].script_pubkey, expected_script);
                    assert_eq!(tx.output[0].value.to_sat(), recipient_sat);
                    assert_eq!(
                        100_000 - tx.output.iter().map(|out| out.value.to_sat()).sum::<u64>(),
                        fee
                    );
                    assert!(fee >= tx.vsize() as u64 * rate);
                    let signature =
                        bitcoin::ecdsa::Signature::from_slice(&tx.input[0].witness[0]).unwrap();
                    let public = bitcoin::PublicKey::from_slice(&tx.input[0].witness[1]).unwrap();
                    let sighash = bitcoin::sighash::SighashCache::new(&tx)
                        .p2wpkh_signature_hash(
                            0,
                            &owner_script,
                            bitcoin::Amount::from_sat(100_000),
                            signature.sighash_type,
                        )
                        .unwrap();
                    Secp256k1::verification_only()
                        .verify_ecdsa(
                            &bitcoin::secp256k1::Message::from_digest(sighash.to_byte_array()),
                            &signature.signature,
                            &public.inner,
                        )
                        .unwrap();
                }
            }
        }
    }
}
