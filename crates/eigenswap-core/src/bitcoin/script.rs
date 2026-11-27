//! The shared 2-of-2 script, address decoding and dust thresholds
//! (BTC-2 to BTC-4, BTC-91 to BTC-93, SET-39).

use bech32::{segwit, Fe32, Hrp};
use sha2::{Digest, Sha256};

use crate::{
    bitcoin::tx::compact_size_len,
    keys::SecpPublicKey,
    params::{
        NetworkProfile, DUST_LEGACY_BASE, DUST_RATE, DUST_WITNESS_BASE, SHARED_SCRIPT_PUBKEY_LEN,
        SHARED_WITNESS_SCRIPT_LEN,
    },
};

const OP_0: u8 = 0x00;
const OP_1: u8 = 0x51;
const OP_16: u8 = 0x60;
const OP_RETURN: u8 = 0x6a;
const OP_DUP: u8 = 0x76;
const OP_EQUAL: u8 = 0x87;
const OP_EQUALVERIFY: u8 = 0x88;
const OP_HASH160: u8 = 0xa9;
const OP_CHECKSIG: u8 = 0xac;
const OP_CHECKSIGVERIFY: u8 = 0xad;
const PUSH_20: u8 = 0x14;
const PUSH_32: u8 = 0x20;
const PUSH_33: u8 = 0x21;

/// Longest address string the decoder looks at. A bech32 address is at most
/// 90 characters; base58 addresses are shorter.
const MAX_ADDRESS_CHARS: usize = 90;

/// A refusal raised while building the shared script or decoding an address.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum ScriptError {
    /// SET-30, BTC-2: the shared script needs two different keys.
    #[error("refused (SET-30, BTC-2): maker and taker Bitcoin keys are equal")]
    RepeatedKey,
    /// BTC-92: the string is not a valid bech32, bech32m or base58check address.
    #[error("refused (BTC-92): not a valid Bitcoin address")]
    InvalidAddress,
    /// BTC-92: the address belongs to another network.
    #[error("refused (BTC-92): address is not on the swap's Bitcoin network")]
    WrongNetwork,
    /// BTC-92: the address is not P2WPKH, P2WSH, P2TR, P2PKH or P2SH.
    #[error("refused (BTC-92): address type is not one of P2WPKH, P2WSH, P2TR, P2PKH, P2SH")]
    UnsupportedAddressType,
}

/// The output script types accepted for refund, redeem and punish (BTC-92).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AddressKind {
    /// Witness version 0, 20-byte program.
    P2wpkh,
    /// Witness version 0, 32-byte program.
    P2wsh,
    /// Witness version 1, 32-byte program.
    P2tr,
    /// Legacy pay to public key hash.
    P2pkh,
    /// Legacy pay to script hash.
    P2sh,
}

/// An output script derived from an address with a standard decoder (BTC-92).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ScriptPubkey {
    bytes: Vec<u8>,
    kind: AddressKind,
}

impl ScriptPubkey {
    /// Decodes an address string for the swap's network and returns its
    /// output script. Refuses other networks, scripts longer than 34 bytes
    /// and types outside the five of BTC-92.
    pub fn from_address(address: &str, profile: &NetworkProfile) -> Result<Self, ScriptError> {
        if address.len() > MAX_ADDRESS_CHARS || !address.is_ascii() {
            return Err(ScriptError::InvalidAddress);
        }
        if let Ok((hrp, version, program)) = segwit::decode(address) {
            let expected =
                Hrp::parse(profile.bech32_hrp).map_err(|_| ScriptError::InvalidAddress)?;
            if hrp != expected {
                return Err(ScriptError::WrongNetwork);
            }
            let (kind, opcode, push) = if version == Fe32::Q && program.len() == 20 {
                (AddressKind::P2wpkh, OP_0, PUSH_20)
            } else if version == Fe32::Q && program.len() == 32 {
                (AddressKind::P2wsh, OP_0, PUSH_32)
            } else if version == Fe32::P && program.len() == 32 {
                (AddressKind::P2tr, OP_1, PUSH_32)
            } else {
                return Err(ScriptError::UnsupportedAddressType);
            };
            let mut bytes = Vec::with_capacity(2 + program.len());
            bytes.push(opcode);
            bytes.push(push);
            bytes.extend_from_slice(&program);
            return Ok(Self { bytes, kind });
        }

        let decoded = bs58::decode(address)
            .with_check(None)
            .into_vec()
            .map_err(|_| ScriptError::InvalidAddress)?;
        let (&version, hash) = decoded.split_first().ok_or(ScriptError::InvalidAddress)?;
        if hash.len() != 20 {
            return Err(ScriptError::InvalidAddress);
        }
        if version == profile.p2pkh_version {
            let mut bytes = vec![OP_DUP, OP_HASH160, PUSH_20];
            bytes.extend_from_slice(hash);
            bytes.extend_from_slice(&[OP_EQUALVERIFY, OP_CHECKSIG]);
            Ok(Self {
                bytes,
                kind: AddressKind::P2pkh,
            })
        } else if version == profile.p2sh_version {
            let mut bytes = vec![OP_HASH160, PUSH_20];
            bytes.extend_from_slice(hash);
            bytes.push(OP_EQUAL);
            Ok(Self {
                bytes,
                kind: AddressKind::P2sh,
            })
        } else {
            Err(ScriptError::WrongNetwork)
        }
    }

    /// The script bytes used in the templates and in the fee schedule (BTC-92).
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// The script type.
    #[must_use]
    pub const fn kind(&self) -> AddressKind {
        self.kind
    }

    /// Dust threshold of this script (BTC-93, SET-39).
    #[must_use]
    pub fn dust(&self) -> u64 {
        dust_threshold(&self.bytes)
    }
}

/// The shared 2-of-2 output: witness script `<A> OP_CHECKSIGVERIFY <B>
/// OP_CHECKSIG` and its P2WSH output script (BTC-2, BTC-3).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SharedScript {
    witness_script: [u8; SHARED_WITNESS_SCRIPT_LEN],
    script_pubkey: [u8; SHARED_SCRIPT_PUBKEY_LEN],
    maker: SecpPublicKey,
    taker: SecpPublicKey,
}

impl SharedScript {
    /// Builds the script with the maker's key first and the taker's key
    /// second; keys are not sorted (BTC-2). Refuses equal keys (SET-30).
    pub fn new(maker: &SecpPublicKey, taker: &SecpPublicKey) -> Result<Self, ScriptError> {
        if maker == taker {
            return Err(ScriptError::RepeatedKey);
        }
        let mut witness_script = [0u8; SHARED_WITNESS_SCRIPT_LEN];
        witness_script[0] = PUSH_33;
        witness_script[1..34].copy_from_slice(&maker.to_bytes());
        witness_script[34] = OP_CHECKSIGVERIFY;
        witness_script[35] = PUSH_33;
        witness_script[36..69].copy_from_slice(&taker.to_bytes());
        witness_script[69] = OP_CHECKSIG;

        let mut script_pubkey = [0u8; SHARED_SCRIPT_PUBKEY_LEN];
        script_pubkey[0] = OP_0;
        script_pubkey[1] = PUSH_32;
        script_pubkey[2..].copy_from_slice(&Sha256::digest(witness_script));
        Ok(Self {
            witness_script,
            script_pubkey,
            maker: *maker,
            taker: *taker,
        })
    }

    /// The 70-byte witness script (BTC-2).
    #[must_use]
    pub const fn witness_script(&self) -> &[u8; SHARED_WITNESS_SCRIPT_LEN] {
        &self.witness_script
    }

    /// The 34-byte native P2WSH output script (BTC-3).
    #[must_use]
    pub const fn script_pubkey(&self) -> &[u8; SHARED_SCRIPT_PUBKEY_LEN] {
        &self.script_pubkey
    }

    /// The maker's key `A` (BTC-1).
    #[must_use]
    pub const fn maker_key(&self) -> &SecpPublicKey {
        &self.maker
    }

    /// The taker's key `B` (BTC-1).
    #[must_use]
    pub const fn taker_key(&self) -> &SecpPublicKey {
        &self.taker
    }

    /// The output descriptor without a checksum (BTC-3).
    #[must_use]
    pub fn descriptor(&self) -> String {
        let hex = |key: &SecpPublicKey| -> String {
            key.to_bytes()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect()
        };
        format!(
            "wsh(c:and_v(v:pk({}),pk_k({})))",
            hex(&self.maker),
            hex(&self.taker)
        )
    }

    /// The bech32 address of the shared output on the swap's network (BTC-3).
    #[must_use]
    pub fn address(&self, profile: &NetworkProfile) -> String {
        let hrp = Hrp::parse(profile.bech32_hrp).expect("profile prefixes are valid");
        segwit::encode_v0(hrp, &self.script_pubkey[2..]).expect("a 32-byte program always encodes")
    }
}

/// Whether a script is a witness program: 4 to 42 bytes, a version opcode,
/// then one direct push of 2 to 40 bytes that ends the script (SET-39).
#[must_use]
pub fn is_witness_program(script: &[u8]) -> bool {
    if script.len() < 4 || script.len() > 42 {
        return false;
    }
    let version_ok = script[0] == OP_0 || (OP_1..=OP_16).contains(&script[0]);
    version_ok && usize::from(script[1]) == script.len() - 2
}

/// Dust threshold of an output script at the 3 sat per virtual byte dust
/// relay rate (BTC-93, SET-39).
#[must_use]
pub fn dust_threshold(script: &[u8]) -> u64 {
    if script.first() == Some(&OP_RETURN) {
        return 0;
    }
    let len = u64::try_from(script.len()).expect("usize fits in u64 on supported targets");
    let base = if is_witness_program(script) {
        DUST_WITNESS_BASE
    } else {
        DUST_LEGACY_BASE
    };
    DUST_RATE * (base + compact_size_len(len) + len)
}

#[cfg(test)]
pub(crate) mod tests {
    use std::str::FromStr;

    use bitcoin::hashes::Hash as _;
    use rand_chacha::ChaCha20Rng;
    use rand_core::SeedableRng;

    use super::*;
    use crate::{keys::BitcoinSecretKey, params::SwapNetwork};

    pub(crate) fn key(seed: u8) -> SecpPublicKey {
        BitcoinSecretKey::random(&mut ChaCha20Rng::from_seed([seed; 32])).public_key()
    }

    fn oracle_network(network: SwapNetwork) -> bitcoin::Network {
        match network {
            SwapNetwork::Mainnet => bitcoin::Network::Bitcoin,
            SwapNetwork::Testnet => bitcoin::Network::Testnet,
            SwapNetwork::Regtest => bitcoin::Network::Regtest,
        }
    }

    /// Addresses of every supported type for a network, built by the oracle.
    pub(crate) fn oracle_addresses(network: SwapNetwork, seed: u8) -> Vec<(AddressKind, String)> {
        let net = oracle_network(network);
        let hash20 = [seed; 20];
        let hash32 = [seed.wrapping_add(1); 32];
        let program = |version, bytes: &[u8]| {
            bitcoin::Address::from_witness_program(
                bitcoin::WitnessProgram::new(version, bytes).expect("valid program"),
                net,
            )
            .to_string()
        };
        vec![
            (
                AddressKind::P2wpkh,
                program(bitcoin::WitnessVersion::V0, &hash20),
            ),
            (
                AddressKind::P2wsh,
                program(bitcoin::WitnessVersion::V0, &hash32),
            ),
            (
                AddressKind::P2tr,
                program(bitcoin::WitnessVersion::V1, &hash32),
            ),
            (
                AddressKind::P2pkh,
                bitcoin::Address::p2pkh(bitcoin::PubkeyHash::from_byte_array(hash20), net)
                    .to_string(),
            ),
            (
                AddressKind::P2sh,
                bitcoin::Address::p2sh_from_hash(bitcoin::ScriptHash::from_byte_array(hash20), net)
                    .to_string(),
            ),
        ]
    }

    #[test]
    fn shared_script_layout() {
        // BTC-2: exact bytes, maker first, no sorting.
        let (a, b) = (key(1), key(2));
        let shared = SharedScript::new(&a, &b).expect("distinct keys");
        let script = shared.witness_script();
        assert_eq!(script.len(), 70);
        assert_eq!(script[0], 0x21);
        assert_eq!(&script[1..34], &a.to_bytes());
        assert_eq!(script[34], 0xad);
        assert_eq!(script[35], 0x21);
        assert_eq!(&script[36..69], &b.to_bytes());
        assert_eq!(script[69], 0xac);
        // Swapping roles gives a different script: the order is by role.
        let swapped = SharedScript::new(&b, &a).expect("distinct keys");
        assert_ne!(swapped.witness_script(), shared.witness_script());
        assert_ne!(swapped.script_pubkey(), shared.script_pubkey());
        // SET-30.
        assert_eq!(
            SharedScript::new(&a, &a).unwrap_err(),
            ScriptError::RepeatedKey
        );
    }

    #[test]
    fn shared_output_script_and_address_agree_with_the_oracle() {
        // BTC-3: native P2WSH of the witness script.
        let shared = SharedScript::new(&key(3), &key(4)).expect("distinct keys");
        let witness_script = bitcoin::ScriptBuf::from_bytes(shared.witness_script().to_vec());
        let expected = bitcoin::ScriptBuf::new_p2wsh(&witness_script.wscript_hash());
        assert_eq!(expected.as_bytes(), shared.script_pubkey());
        assert_eq!(shared.script_pubkey().len(), 34);
        for network in [
            SwapNetwork::Mainnet,
            SwapNetwork::Testnet,
            SwapNetwork::Regtest,
        ] {
            let address = shared.address(&network.profile());
            let parsed = bitcoin::Address::from_str(&address)
                .expect("parses")
                .require_network(oracle_network(network))
                .expect("right network");
            assert_eq!(parsed.script_pubkey().as_bytes(), shared.script_pubkey());
            // Our own decoder returns the same script.
            let ours = ScriptPubkey::from_address(&address, &network.profile()).expect("decodes");
            assert_eq!(ours.as_bytes(), shared.script_pubkey());
            assert_eq!(ours.kind(), AddressKind::P2wsh);
        }
        let descriptor = shared.descriptor();
        assert!(descriptor.starts_with("wsh(c:and_v(v:pk(") && descriptor.ends_with(")))"));
        assert!(
            descriptor.find("pk_k(").expect("second key")
                > descriptor.find("v:pk(").expect("first key")
        );
    }

    #[test]
    fn address_scripts_and_dust_agree_with_the_oracle() {
        for network in [
            SwapNetwork::Mainnet,
            SwapNetwork::Testnet,
            SwapNetwork::Regtest,
        ] {
            let profile = network.profile();
            for (kind, address) in oracle_addresses(network, 0x5a) {
                let ours = ScriptPubkey::from_address(&address, &profile).expect("decodes");
                let theirs = bitcoin::Address::from_str(&address)
                    .expect("parses")
                    .require_network(oracle_network(network))
                    .expect("right network")
                    .script_pubkey();
                assert_eq!(ours.as_bytes(), theirs.as_bytes(), "{address}");
                assert_eq!(ours.kind(), kind);
                assert!(ours.as_bytes().len() <= 34);
                assert_eq!(ours.dust(), theirs.minimal_non_dust().to_sat(), "{address}");
            }
        }
    }

    #[test]
    fn dust_reference_values() {
        // BTC-93, SET-39.
        let profile = SwapNetwork::Mainnet.profile();
        let dust: Vec<u64> = oracle_addresses(SwapNetwork::Mainnet, 7)
            .iter()
            .map(|(_, address)| {
                ScriptPubkey::from_address(address, &profile)
                    .expect("decodes")
                    .dust()
            })
            .collect();
        assert_eq!(dust, vec![294, 330, 330, 546, 540]);
        assert_eq!(dust_threshold(&[0x6a, 0x01, 0x00]), 0);
        let shared = SharedScript::new(&key(5), &key(6)).expect("distinct keys");
        assert_eq!(dust_threshold(shared.script_pubkey()), 330);
    }

    #[test]
    fn witness_program_shape() {
        assert!(is_witness_program(&[0x00, 0x02, 1, 2]));
        assert!(is_witness_program(&[0x60, 0x02, 1, 2]));
        assert!(!is_witness_program(&[0x61, 0x02, 1, 2]));
        assert!(!is_witness_program(&[0x4f, 0x02, 1, 2]));
        assert!(!is_witness_program(&[0x00, 0x03, 1, 2]));
        assert!(!is_witness_program(&[0x00, 0x01, 1]));
        let mut longest = vec![0x51, 40];
        longest.extend_from_slice(&[0; 40]);
        assert!(is_witness_program(&longest));
        longest.push(0);
        assert!(!is_witness_program(&longest));
        assert!(!is_witness_program(&[]));
    }

    #[test]
    fn addresses_of_other_networks_and_types_are_refused() {
        // BTC-92.
        let mainnet = SwapNetwork::Mainnet.profile();
        for (_, address) in oracle_addresses(SwapNetwork::Testnet, 9) {
            assert_eq!(
                ScriptPubkey::from_address(&address, &mainnet).unwrap_err(),
                ScriptError::WrongNetwork,
                "{address}"
            );
        }
        // Regtest and testnet share base58 versions but not the bech32 prefix.
        let regtest_segwit = &oracle_addresses(SwapNetwork::Regtest, 9)[0].1;
        assert_eq!(
            ScriptPubkey::from_address(regtest_segwit, &SwapNetwork::Testnet.profile())
                .unwrap_err(),
            ScriptError::WrongNetwork
        );

        // A witness version 2 program and a 40-byte version 1 program are valid
        // addresses of unsupported types.
        let v2 = bitcoin::Address::from_witness_program(
            bitcoin::WitnessProgram::new(bitcoin::WitnessVersion::V2, &[1; 32]).expect("valid"),
            bitcoin::Network::Bitcoin,
        )
        .to_string();
        assert_eq!(
            ScriptPubkey::from_address(&v2, &mainnet).unwrap_err(),
            ScriptError::UnsupportedAddressType
        );
        let v1_long = bitcoin::Address::from_witness_program(
            bitcoin::WitnessProgram::new(bitcoin::WitnessVersion::V1, &[1; 40]).expect("valid"),
            bitcoin::Network::Bitcoin,
        )
        .to_string();
        assert_eq!(
            ScriptPubkey::from_address(&v1_long, &mainnet).unwrap_err(),
            ScriptError::UnsupportedAddressType
        );
    }

    #[test]
    fn malformed_addresses_are_refused_without_panicking() {
        let mainnet = SwapNetwork::Mainnet.profile();
        let good = &oracle_addresses(SwapNetwork::Mainnet, 11)[0].1;
        let mut bad_checksum = good.clone();
        let last = bad_checksum.pop().expect("non-empty");
        bad_checksum.push(if last == 'q' { 'p' } else { 'q' });
        for text in [
            "",
            " ",
            "bc1",
            "not an address",
            &bad_checksum,
            &"1".repeat(200),
            "bc1q\u{00e9}",
            "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3",
        ] {
            assert_eq!(
                ScriptPubkey::from_address(text, &mainnet).unwrap_err(),
                ScriptError::InvalidAddress,
                "{text:?}"
            );
        }
        // A taproot program under the bech32 (not bech32m) checksum is invalid.
        let wrong_variant =
            bech32::encode::<bech32::Bech32>(Hrp::parse("bc").expect("hrp"), &[1; 32])
                .expect("encodes");
        assert!(ScriptPubkey::from_address(&wrong_variant, &mainnet).is_err());
    }
}
