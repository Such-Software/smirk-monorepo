//! Address derivation for BTC and LTC.
//!
//! Two flavors implemented in v1:
//! - **P2WPKH** (BIP84): native segwit, `bc1q…` / `ltc1q…`.
//! - **P2TR** (BIP86): taproot, `bc1p…` / `ltc1p…`. Uses BIP341
//!   key-only spend with no script tree.
//!
//! Recipient decoding additionally accepts legacy P2PKH and P2SH outputs.
//! Address derivation and wallet input signing modes are unchanged.
//!
//! For LTC we encode bech32/bech32m manually with the `bech32` crate
//! because rust-bitcoin's `bitcoin::address::Address` uses BTC HRPs only.
//! The cryptographic prep (HASH160, BIP341 taproot tweak) is the same for
//! both chains, so we reuse rust-bitcoin for those steps.

use bech32::{segwit, Fe32, Hrp};
use bitcoin::bip32::Xpriv;
use bitcoin::hashes::{hash160, Hash};
use bitcoin::key::TapTweak;
use bitcoin::secp256k1::Secp256k1;
use bitcoin::PublicKey;

use crate::network::Network;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AddressKind {
    /// Native segwit (BIP84). bech32, witness version 0.
    P2wpkh,
    /// Taproot (BIP86). bech32m, witness version 1, key-only spend.
    P2tr,
}

#[derive(Debug)]
pub enum AddressError {
    Bech32Encode,
    Bech32Decode,
    Base58Decode,
    BadVersion,
    BadHrp,
    UnsupportedWitness,
}

impl core::fmt::Display for AddressError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            AddressError::Bech32Encode => write!(f, "bech32 encoding failed"),
            AddressError::Bech32Decode => write!(f, "bech32 decoding failed"),
            AddressError::Base58Decode => write!(
                f,
                "base58check recipient encoding or hash length is invalid"
            ),
            AddressError::BadVersion => {
                write!(f, "recipient version does not match the selected network")
            }
            AddressError::BadHrp => write!(f, "invalid bech32 HRP for network"),
            AddressError::UnsupportedWitness => {
                write!(f, "unsupported witness version / program length")
            }
        }
    }
}

impl std::error::Error for AddressError {}

/// Decode a recipient into its transaction output script. Supports legacy
/// P2PKH/P2SH, P2WPKH (witness v0, 20 bytes) and P2TR (witness v1, 32 bytes).
/// The default-off `swap-p2wsh-recipient` feature also accepts P2WSH outputs
/// (witness v0, 32-byte program). Decoding does not establish wallet ownership
/// or add an input signing mode.
///
/// Works for BTC and LTC. Network mismatches (e.g. mainnet `bc1` parsed
/// under LtcMainnet) return [`AddressError::BadHrp`]. Witness versions
/// or program lengths outside the enabled output types return
/// [`AddressError::UnsupportedWitness`].
///
/// We can't use rust-bitcoin's `Address::from_str` directly here because
/// it only knows BTC HRPs (`bc`/`tb`); LTC's `ltc`/`tltc` HRPs would
/// silently fail to parse. Doing our own bech32 decode + ScriptBuf
/// construction handles both chains uniformly.
pub fn decode_recipient_script(
    addr: &str,
    network: Network,
) -> Result<bitcoin::ScriptBuf, AddressError> {
    let Ok((hrp, version, program)) = bech32::segwit::decode(addr) else {
        // A one-byte version and 20-byte hash encode to at most 35 characters.
        if addr.len() > 35 {
            return Err(AddressError::Base58Decode);
        }
        let payload = bs58::decode(addr)
            .with_check(None)
            .into_vec()
            .map_err(|_| AddressError::Base58Decode)?;
        let bytes: [u8; 21] = payload.try_into().map_err(|_| AddressError::Base58Decode)?;
        let hash: [u8; 20] = bytes[1..]
            .try_into()
            .map_err(|_| AddressError::Base58Decode)?;
        return if bytes[0] == network.p2pkh_version() {
            Ok(bitcoin::ScriptBuf::new_p2pkh(
                &bitcoin::PubkeyHash::from_byte_array(hash),
            ))
        } else if bytes[0] == network.p2sh_version() {
            Ok(bitcoin::ScriptBuf::new_p2sh(
                &bitcoin::ScriptHash::from_byte_array(hash),
            ))
        } else {
            Err(AddressError::BadVersion)
        };
    };
    if !hrp.as_str().eq_ignore_ascii_case(network.bech32_hrp()) {
        return Err(AddressError::BadHrp);
    }
    match (version.to_u8(), program.len()) {
        (0, 20) => {
            let arr: [u8; 20] = program
                .as_slice()
                .try_into()
                .map_err(|_| AddressError::Bech32Decode)?;
            let wpkh = bitcoin::WPubkeyHash::from_byte_array(arr);
            Ok(bitcoin::ScriptBuf::new_p2wpkh(&wpkh))
        }
        #[cfg(feature = "swap-p2wsh-recipient")]
        (0, 32) => {
            let arr: [u8; 32] = program
                .as_slice()
                .try_into()
                .map_err(|_| AddressError::Bech32Decode)?;
            Ok(bitcoin::ScriptBuf::new_p2wsh(
                &bitcoin::WScriptHash::from_byte_array(arr),
            ))
        }
        (1, 32) => {
            let arr: [u8; 32] = program
                .as_slice()
                .try_into()
                .map_err(|_| AddressError::Bech32Decode)?;
            let xonly = bitcoin::secp256k1::XOnlyPublicKey::from_slice(&arr)
                .map_err(|_| AddressError::Bech32Decode)?;
            // The address ENCODES the post-tweak output key directly
            // (BIP341 key-only spend). We're constructing the
            // script_pubkey for a recipient; we never need to spend
            // from it, so wrapping the x-only as "already tweaked" is
            // exactly right here.
            let tweaked = bitcoin::key::TweakedPublicKey::dangerous_assume_tweaked(xonly);
            Ok(bitcoin::ScriptBuf::new_p2tr_tweaked(tweaked))
        }
        _ => Err(AddressError::UnsupportedWitness),
    }
}

/// Derive an address from a child xprv. The xprv is expected to be already
/// at the leaf path (e.g. `m/84'/0'/0'/0/0` for BIP84 receive index 0); we
/// don't apply further derivation here.
pub fn derive_address(
    xprv: &Xpriv,
    kind: AddressKind,
    network: Network,
) -> Result<String, AddressError> {
    let secp = Secp256k1::new();
    let pubkey = PublicKey::new(xprv.private_key.public_key(&secp));

    let hrp = Hrp::parse(network.bech32_hrp()).map_err(|_| AddressError::BadHrp)?;

    match kind {
        AddressKind::P2wpkh => {
            // BIP141: witness program is HASH160(compressed_pubkey).
            let pk_bytes = pubkey.inner.serialize();
            let hash = hash160::Hash::hash(&pk_bytes);
            // Witness version 0 → bech32 (not bech32m).
            segwit::encode(hrp, Fe32::Q, hash.as_byte_array())
                .map_err(|_| AddressError::Bech32Encode)
        }
        AddressKind::P2tr => {
            // BIP341 key-only spend: tweak the internal pubkey with
            // tagged_hash("TapTweak", x_only_pubkey).
            let (xonly, _parity) = pubkey.inner.x_only_public_key();
            let (tweaked, _parity) = xonly.tap_tweak(&secp, None);
            let program = tweaked.to_x_only_public_key().serialize();
            // Witness version 1 → bech32m.
            segwit::encode(hrp, Fe32::P, &program).map_err(|_| AddressError::Bech32Encode)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bip32::{derive_xpriv, mnemonic_to_xpriv};

    const ABANDON_MNEMONIC: &str =
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

    #[test]
    fn uppercase_qr_addresses_accept_only_uniform_case_and_matching_network() {
        for network in [Network::BtcMainnet, Network::LtcMainnet] {
            let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", network).unwrap();
            for kind in [AddressKind::P2wpkh, AddressKind::P2tr] {
                let addr = derive_address(&master, kind, network).unwrap();
                let uppercase = addr.to_ascii_uppercase();
                let expected = decode_recipient_script(&addr, network).unwrap();
                assert_eq!(decode_recipient_script(&uppercase, network).unwrap(), expected);
                let mixed = format!("{}{}", &uppercase[..1], &addr[1..]);
                assert!(decode_recipient_script(&mixed, network).is_err());
                assert!(decode_recipient_script(&uppercase, Network::BtcTestnet).is_err());
            }
        }
    }

    #[test]
    fn bip84_first_address_btc_mainnet() {
        // BIP84 reference vector (from the BIP itself):
        //   m/84'/0'/0'/0/0 → bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let child = derive_xpriv(&master, "m/84'/0'/0'/0/0").unwrap();
        let addr = derive_address(&child, AddressKind::P2wpkh, Network::BtcMainnet).unwrap();
        assert_eq!(addr, "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
    }

    #[test]
    fn bip86_first_address_btc_mainnet() {
        // BIP86 reference vector (from the BIP itself):
        //   m/86'/0'/0'/0/0 → bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcMainnet).unwrap();
        let child = derive_xpriv(&master, "m/86'/0'/0'/0/0").unwrap();
        let addr = derive_address(&child, AddressKind::P2tr, Network::BtcMainnet).unwrap();
        assert_eq!(
            addr,
            "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr"
        );
    }

    #[test]
    fn ltc_p2wpkh_uses_ltc_hrp() {
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::LtcMainnet).unwrap();
        let child = derive_xpriv(&master, "m/84'/2'/0'/0/0").unwrap();
        let addr = derive_address(&child, AddressKind::P2wpkh, Network::LtcMainnet).unwrap();
        assert!(addr.starts_with("ltc1q"), "got {addr}");
    }

    #[test]
    fn testnet_p2wpkh_uses_tb_hrp() {
        let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", Network::BtcTestnet).unwrap();
        let child = derive_xpriv(&master, "m/84'/1'/0'/0/0").unwrap();
        let addr = derive_address(&child, AddressKind::P2wpkh, Network::BtcTestnet).unwrap();
        assert!(addr.starts_with("tb1q"), "got {addr}");
    }

    #[test]
    fn p2wsh_recipient_feature_policy() {
        for network in [
            Network::BtcMainnet,
            Network::BtcTestnet,
            Network::LtcMainnet,
            Network::LtcTestnet,
        ] {
            let program = [0x42; 32];
            let address =
                segwit::encode_v0(Hrp::parse(network.bech32_hrp()).unwrap(), &program).unwrap();
            let decoded = decode_recipient_script(&address, network);
            #[cfg(not(feature = "swap-p2wsh-recipient"))]
            assert!(matches!(decoded, Err(AddressError::UnsupportedWitness)));
            #[cfg(feature = "swap-p2wsh-recipient")]
            assert!(
                decoded.unwrap()
                    == bitcoin::ScriptBuf::new_p2wsh(&bitcoin::WScriptHash::from_byte_array(
                        program
                    ))
            );
        }
    }

    #[test]
    fn recipient_decoder_preserves_p2wpkh_and_p2tr() {
        for network in [
            Network::BtcMainnet,
            Network::BtcTestnet,
            Network::LtcMainnet,
            Network::LtcTestnet,
        ] {
            let master = mnemonic_to_xpriv(ABANDON_MNEMONIC, "", network).unwrap();
            for kind in [AddressKind::P2wpkh, AddressKind::P2tr] {
                let child = derive_xpriv(&master, "m/0/0").unwrap();
                let address = derive_address(&child, kind, network).unwrap();
                let script = decode_recipient_script(&address, network).unwrap();
                assert!(match kind {
                    AddressKind::P2wpkh => script.is_p2wpkh(),
                    AddressKind::P2tr => script.is_p2tr(),
                });
            }
        }
    }

    #[cfg(feature = "swap-p2wsh-recipient")]
    #[test]
    fn p2wsh_recipient_rejects_invalid_encoding_and_network() {
        for network in [
            Network::BtcMainnet,
            Network::BtcTestnet,
            Network::LtcMainnet,
            Network::LtcTestnet,
        ] {
            let hrp = Hrp::parse(network.bech32_hrp()).unwrap();
            let address = segwit::encode_v0(hrp, &[0x42; 32]).unwrap();
            let wrong_hrp = segwit::encode_v0(Hrp::parse("other").unwrap(), &[0x42; 32]).unwrap();
            assert!(matches!(
                decode_recipient_script(&wrong_hrp, network),
                Err(AddressError::BadHrp)
            ));
            let mut bad_checksum = address.into_bytes();
            let last = bad_checksum.last_mut().unwrap();
            *last = if *last == b'q' { b'p' } else { b'q' };
            assert!(
                decode_recipient_script(std::str::from_utf8(&bad_checksum).unwrap(), network)
                    .is_err()
            );
            for (version, length) in [(0, 19), (0, 21), (0, 31), (0, 33), (1, 20), (2, 32)] {
                let mut invalid = String::new();
                // The unchecked encoder creates checksum-valid negative fixtures.
                segwit::encode_to_fmt_unchecked(
                    &mut invalid,
                    hrp,
                    Fe32::try_from(version).unwrap(),
                    &vec![0x42; length],
                )
                .unwrap();
                assert!(decode_recipient_script(&invalid, network).is_err());
            }
        }
    }

    #[test]
    fn legacy_recipient_checksum_hash_and_network_policy() {
        for address in [
            "1BoatSLRHtKNngkdXEeobR76b53LETtpyT",
            "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy",
        ] {
            let independent = address
                .parse::<bitcoin::Address<bitcoin::address::NetworkUnchecked>>()
                .unwrap()
                .require_network(bitcoin::Network::Bitcoin)
                .unwrap();
            assert_eq!(
                decode_recipient_script(address, Network::BtcMainnet).unwrap(),
                independent.script_pubkey()
            );
            assert!(matches!(
                decode_recipient_script(address, Network::LtcMainnet),
                Err(AddressError::BadVersion)
            ));
            let mut bad = address.as_bytes().to_vec();
            *bad.last_mut().unwrap() = b'0';
            assert!(decode_recipient_script(
                std::str::from_utf8(&bad).unwrap(),
                Network::BtcMainnet
            )
            .is_err());
        }
        for network in [
            Network::BtcMainnet,
            Network::BtcTestnet,
            Network::LtcMainnet,
            Network::LtcTestnet,
        ] {
            let hash = [0x42; 20];
            for (version, script) in [
                (
                    network.p2pkh_version(),
                    bitcoin::ScriptBuf::new_p2pkh(&bitcoin::PubkeyHash::from_byte_array(hash)),
                ),
                (
                    network.p2sh_version(),
                    bitcoin::ScriptBuf::new_p2sh(&bitcoin::ScriptHash::from_byte_array(hash)),
                ),
            ] {
                let address = bs58::encode([&[version], hash.as_slice()].concat())
                    .with_check()
                    .into_string();
                assert_eq!(decode_recipient_script(&address, network).unwrap(), script);
                for length in [19, 21] {
                    let malformed = bs58::encode([vec![version], vec![0x42; length]].concat())
                        .with_check()
                        .into_string();
                    assert!(decode_recipient_script(&malformed, network).is_err());
                }
            }
        }
    }
}
