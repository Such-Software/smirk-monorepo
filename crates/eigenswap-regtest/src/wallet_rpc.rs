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
        let height = self.call("get_height", json!({})).await?;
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
