//! Read-only Monero wallet RPC observation for an exclusive fakechain maker.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{
    guard::{Environment, Loopback},
    hex,
    monerod::{post_loopback, DaemonInfo, MonerodError},
};

#[derive(Debug, thiserror::Error)]
pub enum WalletRpcError {
    #[error(transparent)]
    Transport(#[from] MonerodError),
    #[error("the wallet RPC is unavailable, unsynchronized or belongs to a different wallet")]
    Unknown,
}

pub struct WalletObserver {
    rpc: Loopback,
    expected_primary_address: String,
}

#[derive(Debug, PartialEq, Eq)]
pub struct UnlockedInventory {
    pub wallet_id: String,
    pub piconero: u64,
    pub chain_height: u64,
}

fn fakechain(info: &DaemonInfo) -> bool {
    info.nettype == "fakechain" && !info.public_network && !info.untrusted && info.height > 0
}

impl WalletObserver {
    pub fn new(rpc: Loopback, expected_primary_address: String) -> Result<Self, WalletRpcError> {
        super::sweep::parse_destination(&expected_primary_address)
            .map_err(|_| WalletRpcError::Unknown)?;
        Ok(Self {
            rpc,
            expected_primary_address,
        })
    }

    async fn call(&self, method: &'static str, params: Value) -> Result<Value, WalletRpcError> {
        let answer = post_loopback(
            self.rpc,
            "/json_rpc",
            &json!({
                "jsonrpc": "2.0", "id": "smirk-maker-inventory", "method": method, "params": params
            }),
        )
        .await?;
        if answer["id"] != "smirk-maker-inventory"
            || answer["jsonrpc"] != "2.0"
            || !answer["error"].is_null()
            || !answer["result"].is_object()
        {
            return Err(WalletRpcError::Unknown);
        }
        Ok(answer["result"].clone())
    }

    /// Report one synchronized balance for one explicitly bound wallet.
    /// The caller is responsible for exclusive ownership of the wallet RPC
    /// and starting it against the same private daemon.
    pub async fn observe(&self, env: &Environment) -> Result<UnlockedInventory, WalletRpcError> {
        let before = env.monerod.info().await?;
        if !fakechain(&before) {
            return Err(WalletRpcError::Unknown);
        }
        let address = self
            .call("get_address", json!({"account_index": 0}))
            .await?;
        if address["address"].as_str() != Some(self.expected_primary_address.as_str()) {
            return Err(WalletRpcError::Unknown);
        }
        let mut height = self.call("get_height", json!({})).await?;
        if height["height"].as_u64().is_some_and(|h| h < before.height) {
            self.call("refresh", json!({})).await?;
            height = self.call("get_height", json!({})).await?;
        }
        let balance = self
            .call("get_balance", json!({"account_index": 0, "strict": true}))
            .await?;
        let after = env.monerod.info().await?;
        if before != after
            || height["height"].as_u64() != Some(after.height)
            || address["address"].as_str() != Some(&self.expected_primary_address)
        {
            return Err(WalletRpcError::Unknown);
        }
        let unlocked = balance["unlocked_balance"]
            .as_u64()
            .ok_or(WalletRpcError::Unknown)?;
        let total = balance["balance"].as_u64().ok_or(WalletRpcError::Unknown)?;
        if unlocked > total {
            return Err(WalletRpcError::Unknown);
        }
        Ok(UnlockedInventory {
            wallet_id: hex::encode(&Sha256::digest(self.expected_primary_address.as_bytes())),
            piconero: unlocked,
            chain_height: after.height,
        })
    }
}

/// One signed test transaction. This record must be held in native storage.
pub struct WalletDraft {
    pub txid: [u8; 32],
    pub transaction: zeroize::Zeroizing<Vec<u8>>,
    pub transaction_key: zeroize::Zeroizing<[u8; 32]>,
    pub fee: u64,
}

impl WalletObserver {
    /// Prepare a private fakechain transfer with relay disabled. The maker
    /// verifies the returned bytes against its own shared output.
    pub async fn prepare_unrelayed(
        &self,
        env: &Environment,
        wallet_id: &str,
        destination: &str,
        amount: u64,
        maximum_fee: u64,
    ) -> Result<WalletDraft, WalletRpcError> {
        super::sweep::parse_destination(destination).map_err(|_| WalletRpcError::Unknown)?;
        let balance = self.observe(env).await?;
        if balance.wallet_id != wallet_id
            || amount == 0
            || maximum_fee == 0
            || amount
                .checked_add(maximum_fee)
                .is_none_or(|needed| needed > balance.piconero)
        {
            return Err(WalletRpcError::Unknown);
        }
        let result = self.call("transfer", json!({
            "account_index": 0, "destinations": [{"address": destination, "amount": amount}],
            "priority": 0, "unlock_time": 0, "do_not_relay": true,
            "get_tx_key": true, "get_tx_hex": true,
        })).await?;
        let fee = result["fee"]
            .as_u64()
            .filter(|fee| (1..=maximum_fee).contains(fee))
            .ok_or(WalletRpcError::Unknown)?;
        if result["amount"].as_u64() != Some(amount)
            || result["unsigned_txset"]
                .as_str()
                .is_some_and(|text| !text.is_empty())
            || result["multisig_txset"]
                .as_str()
                .is_some_and(|text| !text.is_empty())
        {
            return Err(WalletRpcError::Unknown);
        }
        let txid = result["tx_hash"]
            .as_str()
            .and_then(hex::decode_array)
            .ok_or(WalletRpcError::Unknown)?;
        let transaction = result["tx_blob"]
            .as_str()
            .filter(|encoded| (1..=2 * 128 * 1024).contains(&encoded.len()))
            .and_then(hex::decode)
            .map(zeroize::Zeroizing::new)
            .ok_or(WalletRpcError::Unknown)?;
        let transaction_key = result["tx_key"]
            .as_str()
            .and_then(hex::decode_array)
            .map(zeroize::Zeroizing::new)
            .ok_or(WalletRpcError::Unknown)?;
        if *transaction_key == [0; 32] {
            return Err(WalletRpcError::Unknown);
        }
        Ok(WalletDraft {
            txid,
            transaction,
            transaction_key,
            fee,
        })
    }
}
