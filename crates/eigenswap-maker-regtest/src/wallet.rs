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
    async fn relay_checkpoint(
        &self,
        _order: &SwapId,
        _txid: &[u8; 32],
        _submitted: bool,
    ) -> Result<(), WalletRpcError> {
        Ok(())
    }

    async fn identity(&self, env: &Environment) -> Result<String, WalletRpcError> {
        Ok(self.observe(env).await?.wallet_id)
    }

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

/// Public output references from the ordinary wallet. The wallet attests
/// ownership and amount. The fakechain daemon establishes membership and
/// checks whether the selected output is currently unlocked and unspent.
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MakerOutput {
    pub global_index: u64,
    pub public_key32: String,
    pub commitment32: String,
    pub key_image32: String,
    pub amount: String,
}

pub async fn verify_private_inventory(
    env: &Environment,
    address: &str,
    outputs: &[MakerOutput],
) -> Result<UnlockedInventory, WalletRpcError> {
    use eigenswap_regtest::hex;
    use sha2::{Digest, Sha256};
    use std::collections::HashSet;
    let unknown = || WalletRpcError::Unknown;
    let before = env.monerod.info().await?;
    if before.public_network
        || before.nettype != "fakechain"
        || before.untrusted
        || before.height == 0
        || outputs.len() > 4096
    {
        return Err(unknown());
    }
    let mut indexes = HashSet::new();
    let mut keys = HashSet::new();
    let mut images = HashSet::new();
    let mut balance = 0u64;
    for group in outputs.chunks(128) {
        let positions = group.iter().map(|out| out.global_index).collect::<Vec<_>>();
        let actual = env.monerod.outputs(&positions).await?;
        let mut group_images = Vec::with_capacity(group.len());
        for (requested, chain) in group.iter().zip(actual) {
            let key = hex::decode_array::<32>(&requested.public_key32).ok_or_else(unknown)?;
            let mask = hex::decode_array::<32>(&requested.commitment32).ok_or_else(unknown)?;
            let image = hex::decode_array::<32>(&requested.key_image32).ok_or_else(unknown)?;
            let amount = requested.amount.parse::<u64>().map_err(|_| unknown())?;
            if amount == 0
                || amount.to_string() != requested.amount
                || !indexes.insert(requested.global_index)
                || !keys.insert(key)
                || !images.insert(image)
                || key != chain.key
                || mask != chain.mask
                || !chain.unlocked
            {
                return Err(unknown());
            }
            group_images.push(image);
            balance = balance.checked_add(amount).ok_or_else(unknown)?;
        }
        if env
            .monerod
            .key_image_statuses(&group_images)
            .await?
            .iter()
            .any(|&state| state != 0)
        {
            return Err(unknown());
        }
    }
    if before != env.monerod.info().await? {
        return Err(unknown());
    }
    Ok(UnlockedInventory {
        wallet_id: hex::encode(&Sha256::digest(address.as_bytes())),
        piconero: balance,
        chain_height: before.height,
    })
}

/// The Desktop signer returns only public output references or one signed
/// transaction and its per-transfer proof. Wallet spending keys stay local.
pub struct OrdinaryMakerWallet {
    address: String,
    signer: std::sync::Arc<dyn eigenswap_regtest::wallet::DesktopFundingSigner>,
}

impl OrdinaryMakerWallet {
    pub fn new(
        address: String,
        signer: std::sync::Arc<dyn eigenswap_regtest::wallet::DesktopFundingSigner>,
    ) -> Result<Self, WalletRpcError> {
        eigenswap_regtest::sweep::parse_destination(&address)
            .map_err(|_| WalletRpcError::Unknown)?;
        Ok(Self { address, signer })
    }

    async fn inventory(
        &self,
        env: &Environment,
        order: Option<&SwapId>,
    ) -> Result<(UnlockedInventory, Vec<MakerOutput>), WalletRpcError> {
        let bytes = self
            .signer
            .sign(
                serde_json::json!({"kind":"maker-inventory", "address":self.address,
            "order":order.map(|id| eigenswap_regtest::hex::encode(id.as_bytes()))}),
            )
            .await
            .map_err(|_| WalletRpcError::Unknown)?;
        if bytes.len() > 2 * 1024 * 1024 {
            return Err(WalletRpcError::Unknown);
        }
        let outputs: Vec<MakerOutput> =
            serde_json::from_slice(&bytes).map_err(|_| WalletRpcError::Unknown)?;
        let checked = verify_private_inventory(env, &self.address, &outputs).await?;
        Ok((checked, outputs))
    }
}

#[async_trait]
impl MakerWallet for OrdinaryMakerWallet {
    async fn relay_checkpoint(
        &self,
        order: &SwapId,
        txid: &[u8; 32],
        submitted: bool,
    ) -> Result<(), WalletRpcError> {
        use eigenswap_regtest::hex;
        let ack = self.signer.sign(serde_json::json!({"kind":"maker-relay", "address":self.address,
            "order":hex::encode(order.as_bytes()), "txid":hex::encode(txid), "submitted":submitted}))
            .await.map_err(|_| WalletRpcError::Unknown)?;
        if ack != txid {
            return Err(WalletRpcError::Unknown);
        }
        Ok(())
    }

    async fn identity(&self, _env: &Environment) -> Result<String, WalletRpcError> {
        use sha2::{Digest, Sha256};
        let address = self
            .signer
            .sign(serde_json::json!({"kind":"maker-identity", "address":self.address}))
            .await
            .map_err(|_| WalletRpcError::Unknown)?;
        if address != self.address.as_bytes() {
            return Err(WalletRpcError::Unknown);
        }
        Ok(eigenswap_regtest::hex::encode(&Sha256::digest(&address)))
    }

    async fn observe(&self, env: &Environment) -> Result<UnlockedInventory, WalletRpcError> {
        Ok(self.inventory(env, None).await?.0)
    }

    async fn prepare_unrelayed(
        &self,
        env: &Environment,
        order: &SwapId,
        wallet_id: &str,
        destination: &str,
        amount: u64,
        maximum_fee: u64,
    ) -> Result<WalletDraft, WalletRpcError> {
        use eigenswap_regtest::hex;
        use zeroize::Zeroizing;
        let (inventory, outputs) = self.inventory(env, Some(order)).await?;
        if inventory.wallet_id != wallet_id
            || amount == 0
            || maximum_fee == 0
            || amount
                .checked_add(maximum_fee)
                .is_none_or(|total| total > inventory.piconero)
        {
            return Err(WalletRpcError::Unknown);
        }
        let request = serde_json::json!({"kind":"maker-draft", "address":self.address, "order":hex::encode(order.as_bytes()),
            "destination":destination,"amount":amount.to_string(),"maximumFee":maximum_fee.to_string(),"inputs":outputs});
        let reply = Zeroizing::new(
            self.signer
                .sign(request)
                .await
                .map_err(|_| WalletRpcError::Unknown)?,
        );
        // 32-byte txid, 32-byte proof, big-endian u64 fee, signed transaction.
        if !(73..=72 + 128 * 1024).contains(&reply.len()) {
            return Err(WalletRpcError::Unknown);
        }
        let txid = reply[..32]
            .try_into()
            .map_err(|_| WalletRpcError::Unknown)?;
        let transaction_key = Zeroizing::new(
            reply[32..64]
                .try_into()
                .map_err(|_| WalletRpcError::Unknown)?,
        );
        let fee = u64::from_be_bytes(
            reply[64..72]
                .try_into()
                .map_err(|_| WalletRpcError::Unknown)?,
        );
        if fee == 0 || fee > maximum_fee {
            return Err(WalletRpcError::Unknown);
        }
        let images =
            eigenswap_core::monero::check_maker_draft(&reply[72..], &txid, &transaction_key, fee)
                .map_err(|_| WalletRpcError::Unknown)?;
        let mut approved: std::collections::HashSet<_> =
            outputs.iter().map(|out| out.key_image32.as_str()).collect();
        if images
            .into_iter()
            .any(|image| !approved.remove(hex::encode(&image).as_str()))
        {
            return Err(WalletRpcError::Unknown);
        }
        Ok(WalletDraft {
            txid,
            transaction: Zeroizing::new(reply[72..].to_vec()),
            transaction_key,
            fee,
        })
    }
}
