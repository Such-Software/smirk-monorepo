//! Funding owner for a reviewed maker offer. An owner may sign an unrelayed
//! payment. The settlement worker persists and verifies it before relay.
use async_trait::async_trait;
use eigenswap_core::keys::SwapId;
use eigenswap_regtest::{
    guard::Environment,
    wallet_rpc::{UnlockedInventory, WalletDraft, WalletObserver, WalletRpcError},
};

#[async_trait]
pub trait MakerWallet: Send + Sync {
    async fn observe(&self, env: &Environment) -> Result<UnlockedInventory, WalletRpcError>;

    /// Repeated calls for this order must return the same retained draft.
    async fn prepare_unrelayed(
        &self,
        env: &Environment,
        order: &SwapId,
        wallet_id: &str,
        destination: &str,
        amount: u64,
        maximum_fee: u64,
    ) -> Result<WalletDraft, WalletRpcError>;
}

#[async_trait]
impl MakerWallet for WalletObserver {
    async fn observe(&self, env: &Environment) -> Result<UnlockedInventory, WalletRpcError> {
        WalletObserver::observe(self, env).await
    }

    async fn prepare_unrelayed(
        &self,
        env: &Environment,
        _order: &SwapId,
        wallet_id: &str,
        destination: &str,
        amount: u64,
        maximum_fee: u64,
    ) -> Result<WalletDraft, WalletRpcError> {
        WalletObserver::prepare_unrelayed(self, env, wallet_id, destination, amount, maximum_fee)
            .await
    }
}
