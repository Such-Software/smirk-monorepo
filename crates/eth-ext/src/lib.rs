//! Offline Ethereum support. No network, provider, general message signing or
//! caller-selected derivation path. The caller owns consent and nonce persistence.
use alloy_consensus::{SignableTransaction, TxEip1559};
use alloy_primitives::{hex, Address, Signature, TxKind, B256, U256};
use bitcoin::{
    bip32::{DerivationPath, Xpriv},
    secp256k1::{All, Message, Secp256k1, SecretKey},
    Network,
};
use serde::{Deserialize, Serialize};

type Result<T> = std::result::Result<T, &'static str>;

fn with_account<T>(
    seed: &[u8],
    use_key: impl FnOnce(&Secp256k1<All>, &SecretKey, Address) -> Result<T>,
) -> Result<T> {
    if seed.len() != 64 {
        return Err("Expected a BIP39 seed.");
    }
    let path: DerivationPath = "m/44'/60'/0'/0/0"
        .parse()
        .map_err(|_| "Invalid ETH path.")?;
    let secp = Secp256k1::new();
    // Network sets the extended key version. Only the child scalar is used.
    let mut root = Xpriv::new_master(Network::Bitcoin, seed).map_err(|_| "Invalid ETH seed.")?;
    let child = root.derive_priv(&secp, &path);
    root.private_key.non_secure_erase();
    let mut child = child.map_err(|_| "ETH derivation failed.")?;
    let public = child.private_key.public_key(&secp).serialize_uncompressed();
    let address = Address::from_raw_public_key(&public[1..]);
    let result = use_key(&secp, &child.private_key, address);
    child.private_key.non_secure_erase();
    result
}

pub fn address(seed: &[u8]) -> Result<String> {
    with_account(seed, |_, _, address| Ok(address.to_checksum(None)))
}

// Ethereum mainnet only. Fixed contracts and transfer(address,uint256) only.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
pub enum Token {
    USDC,
    USDT,
    DAI,
}
impl Token {
    fn address(self) -> Address {
        match self {
            Self::USDC => alloy_primitives::address!("0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"),
            Self::USDT => alloy_primitives::address!("0xdac17f958d2ee523a2206206994597c13d831ec7"),
            Self::DAI => alloy_primitives::address!("0x6b175474e89094c44da98b954eedeac495271d0f"),
        }
    }
    fn for_address(address: Address) -> Option<Self> {
        [Self::USDC, Self::USDT, Self::DAI]
            .into_iter()
            .find(|t| t.address() == address)
    }
    fn transfer(self, recipient: Address, units: U256) -> [u8; 68] {
        let mut input = [0; 68];
        input[..4].copy_from_slice(&[0xa9, 0x05, 0x9c, 0xbb]);
        input[16..36].copy_from_slice(recipient.as_slice());
        input[36..].copy_from_slice(&units.to_be_bytes::<32>());
        input
    }
}

/// All amounts cross the JS boundary as exact decimal strings in base units.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Transfer {
    token: Option<Token>,
    chain_id: u64,
    nonce: u64,
    gas: String,
    to: String,
    value: String,
    max_fee_per_gas: String,
    max_priority_fee_per_gas: String,
}

#[derive(Serialize)]
pub struct Review {
    pub to: String,
    pub unsigned: String,
}

#[derive(Serialize)]
pub struct SignedTransfer {
    pub raw: String,
    pub hash: String,
}

fn wei(text: &str) -> Result<U256> {
    if text.is_empty()
        || text.len() > 78
        || (text.len() > 1 && text.starts_with('0'))
        || !text.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("Invalid wei amount.");
    }
    U256::from_str_radix(text, 10).map_err(|_| "Wei amount exceeds 256 bits.")
}

impl Transfer {
    fn transaction(&self) -> Result<TxEip1559> {
        if self.chain_id != 1 || self.nonce > (1 << 53) - 1 {
            return Err("Expected a mainnet ETH transfer with an exact nonce.");
        }
        if self.to.len() != 42 || !self.to.starts_with("0x") {
            return Err("Invalid ETH recipient.");
        }
        let to: Address = self.to.parse().map_err(|_| "Invalid ETH recipient.")?;
        if to.is_zero()
            || (self.to != self.to.to_ascii_lowercase() && self.to != to.to_checksum(None))
        {
            return Err("Zero address or invalid ETH checksum.");
        }
        let value = wei(&self.value)?;
        let cap = wei(&self.max_fee_per_gas)?;
        let tip = wei(&self.max_priority_fee_per_gas)?;
        if value.is_zero() || cap.is_zero() || tip > cap || cap > U256::from(u128::MAX) {
            return Err("Invalid ETH value or fee limit.");
        }
        let gas = self.gas.parse::<u64>().map_err(|_| "Invalid gas limit.")?;
        if gas.to_string() != self.gas
            || Token::for_address(to).is_some()
            || to.as_slice()[..18] == [0; 18]
        {
            return Err("Invalid gas limit or recipient.");
        }
        let (target, value, input) = match self.token {
            Some(token) if (21001..=150000).contains(&gas) => (
                token.address(),
                U256::ZERO,
                token.transfer(to, value).to_vec().into(),
            ),
            None if gas == 21000 => (to, value, Default::default()),
            _ => return Err("Invalid gas for Ethereum payment."),
        };
        value
            .checked_add(cap * U256::from(gas))
            .ok_or("ETH total exceeds 256 bits.")?;
        Ok(TxEip1559 {
            chain_id: 1,
            nonce: self.nonce,
            gas_limit: gas,
            max_fee_per_gas: cap.to(),
            max_priority_fee_per_gas: tip.to(),
            to: TxKind::Call(target),
            input,
            value,
            ..Default::default()
        })
    }

    pub fn review(&self) -> Result<Review> {
        let tx = self.transaction()?;
        let to = self
            .to
            .parse::<Address>()
            .map_err(|_| "Invalid ETH recipient.")?
            .to_checksum(None);
        Ok(Review {
            to,
            unsigned: hex::encode_prefixed(tx.encoded_for_signing()),
        })
    }

    /// Reconstruct the approved payment locally. Never sign caller-supplied bytes.
    pub fn sign(&self, seed: &[u8], from: &str, reviewed: &str) -> Result<SignedTransfer> {
        let tx = self.transaction()?;
        if reviewed != hex::encode_prefixed(tx.encoded_for_signing()) {
            return Err("ETH transfer changed since review.");
        }
        with_account(seed, |secp, secret, address| {
            if from != address.to_checksum(None) {
                return Err("ETH account changed since review.");
            }
            let message = Message::from_digest(tx.signature_hash().into());
            let (id, bytes) = secp
                .sign_ecdsa_recoverable(&message, secret)
                .serialize_compact();
            let parity = match id.to_i32() {
                0 => false,
                1 => true,
                _ => return Err("Invalid ETH recovery parity."),
            };
            let signature = Signature::from_scalars_and_parity(
                B256::from_slice(&bytes[..32]),
                B256::from_slice(&bytes[32..]),
                parity,
            );
            let signed = tx.into_signed(signature);
            let mut raw = Vec::new();
            signed.eip2718_encode(&mut raw);
            Ok(SignedTransfer {
                raw: hex::encode_prefixed(raw),
                hash: hex::encode_prefixed(signed.hash()),
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn example() -> Transfer {
        Transfer {
            token: None,
            chain_id: 1,
            nonce: 0,
            gas: "21000".into(),
            to: "0x52908400098527886e0f7030069857d2e4169ee7".into(),
            value: "1000000000000000000".into(),
            max_fee_per_gas: "25000000000".into(),
            max_priority_fee_per_gas: "1000000000".into(),
        }
    }

    #[test]
    fn token_signing_binds_asset_recipient_and_units() {
        let seed = [7; 64];
        let from = address(&seed).unwrap();
        for token in [Token::USDC, Token::USDT, Token::DAI] {
            let mut payment = Transfer {
                token: Some(token),
                gas: "85000".into(),
                ..example()
            };
            let tx = payment.transaction().unwrap();
            assert_eq!(tx.to.to(), Some(&token.address()));
            assert!(tx.value.is_zero());
            assert_eq!(tx.input.len(), 68);
            let review = payment.review().unwrap();
            assert_eq!(review.to, example().review().unwrap().to);
            assert!(payment.sign(&seed, &from, &review.unsigned).is_ok());
            payment.value = "1".into();
            assert!(payment.sign(&seed, &from, &review.unsigned).is_err());
            payment.gas = "150001".into();
            assert!(payment.review().is_err());
        }
    }

    #[test]
    fn review_binds_the_exact_transfer_and_account() {
        let mut tx = example();
        let seed = [42; 64];
        let from = address(&seed).unwrap();
        let review = tx.review().unwrap();
        assert_eq!(review.to, "0x52908400098527886E0F7030069857D2E4169EE7");
        let signed = tx.sign(&seed, &from, &review.unsigned).unwrap();
        assert!(signed.raw.starts_with("0x02"));
        assert_eq!(
            signed.hash,
            hex::encode_prefixed(alloy_primitives::keccak256(
                hex::decode(signed.raw).unwrap()
            ))
        );
        assert!(tx.sign(&[43; 64], &from, &review.unsigned).is_err());
        tx.nonce += 1;
        assert!(tx.sign(&seed, &from, &review.unsigned).is_err());
    }

    #[test]
    fn rejects_ambiguous_or_unrepresentable_values() {
        for amount in ["", "-1", "1.0", "01", "0x1", " 1", "+1", "0"] {
            assert!(Transfer {
                value: amount.into(),
                ..example()
            }
            .review()
            .is_err());
        }
        assert!(Transfer {
            value: U256::MAX.to_string(),
            ..example()
        }
        .review()
        .is_err());
        assert!(Transfer {
            chain_id: 5,
            ..example()
        }
        .review()
        .is_err());
        assert!(Transfer {
            nonce: 1 << 53,
            ..example()
        }
        .review()
        .is_err());
        assert!(Transfer {
            gas: "50000".into(),
            ..example()
        }
        .review()
        .is_err());
        assert!(address(&[]).is_err());
    }
}
