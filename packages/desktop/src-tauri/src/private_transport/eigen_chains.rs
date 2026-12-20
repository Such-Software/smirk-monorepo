//! Chain identity for wallet-owned EigenSwap execution over the current Tor route.
use super::{
    caller, fail, linked_backend, socks_address, tor_client, LinkedBackend, Owner, Result,
};
use eigenswap_core::params::SwapNetwork;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::Manager;
use zeroize::Zeroizing;

const BTC_MAIN: &str = "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f";
const BTC_REGTEST: &str = "0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206";
const XMR_GENESIS: &str = "418015bb9ae982a1975da7d79277c2705727a56894ba0fb246adaabb1f4632e3";

#[derive(Deserialize)]
struct Evidence {
    bitcoin_genesis_header: String,
    monero_genesis_hash: String,
    monero_nettype: String,
    settlement_api: Option<u8>,
    monitor_api: Option<u8>,
}

fn verify(evidence: Evidence, expected: SwapNetwork, setup: bool) -> Result<()> {
    if setup && evidence.settlement_api != Some(2) {
        return Err(fail("eigen-settlement-api-unavailable"));
    }
    if setup && evidence.monitor_api != Some(1) {
        return Err(fail("eigen-monitor-api-unavailable"));
    }
    let mismatch = || fail("eigen-chain-profile-mismatch");
    if evidence.bitcoin_genesis_header.len() != 160 {
        return Err(mismatch());
    }
    let header = hex::decode(evidence.bitcoin_genesis_header).map_err(|_| mismatch())?;
    let mut hash = Sha256::digest(Sha256::digest(header));
    hash.reverse();
    let (btc, xmr) = match expected {
        SwapNetwork::Mainnet => (BTC_MAIN, "mainnet"),
        SwapNetwork::Regtest => (BTC_REGTEST, "fakechain"),
        _ => return Err(mismatch()),
    };
    if hex::encode(hash) != btc
        || evidence.monero_genesis_hash != XMR_GENESIS
        || evidence.monero_nettype != xmr
    {
        return Err(mismatch());
    }
    Ok(())
}

pub(super) async fn authenticate(
    state: &Owner,
    base: &str,
    token: &str,
    network: SwapNetwork,
) -> Result<LinkedBackend> {
    let source = selected(state, base, token).await?;
    authenticate_on(state, &source, token, network, false).await?;
    Ok(source)
}

pub(super) async fn authenticate_setup(
    state: &Owner,
    base: &str,
    token: &str,
    network: SwapNetwork,
) -> Result<LinkedBackend> {
    let source = selected(state, base, token).await?;
    authenticate_on(state, &source, token, network, true).await?;
    Ok(source)
}

pub(super) async fn selected(state: &Owner, base: &str, token: &str) -> Result<LinkedBackend> {
    let source = linked_backend(state).await?;
    let canonical = source
        .canonical
        .join(".")
        .map_err(|_| fail("no-canonical-backend"))?;
    if canonical.as_str().trim_end_matches('/') != base.trim_end_matches('/') {
        return Err(fail("backend-changed"));
    }
    if token.is_empty() || token.len() > 8192 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(fail("eigen-wallet-auth-required"));
    }
    Ok(source)
}

/// Keep the scoped credential bound to the exact approved destination,
/// including its Tor alias, across every wake and backend change.
pub(super) async fn authenticate_on(
    state: &Owner,
    source: &LinkedBackend,
    token: &str,
    network: SwapNetwork,
    setup: bool,
) -> Result<()> {
    if &linked_backend(state).await? != source {
        return Err(fail("backend-changed"));
    }
    let client = tor_client(
        socks_address(state).await?,
        "backend",
        Duration::from_secs(15),
    )?;
    let endpoint = source
        .destination
        .join(if setup {
            "wallet/eigenswap/chains?setup=true"
        } else {
            "wallet/eigenswap/chains"
        })
        .map_err(|_| fail("no-canonical-backend"))?;
    let mut response = client
        .get(endpoint)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| fail("eigen-chain-source-unavailable"))?;
    if matches!(response.status().as_u16(), 401 | 403) {
        return Err(fail("eigen-wallet-auth-required"));
    }
    if !response.status().is_success() {
        return Err(fail("eigen-chain-source-unavailable"));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| fail("eigen-chain-source-unavailable"))?
    {
        if body.len() + chunk.len() > 2048 {
            return Err(fail("eigen-chain-profile-mismatch"));
        }
        body.extend_from_slice(&chunk);
    }
    verify(
        serde_json::from_slice(&body).map_err(|_| fail("eigen-chain-profile-mismatch"))?,
        network,
        setup,
    )?;
    if &linked_backend(state).await? != source {
        return Err(fail("backend-changed"));
    }
    Ok(())
}

pub(super) fn wallet_network(identifier: &str) -> Result<SwapNetwork> {
    match identifier {
        "cash.smirk.wallet" => Ok(SwapNetwork::Mainnet),
        #[cfg(feature = "eigen-regtest")]
        "cash.smirk.wallet.eigen-regtest" => Ok(SwapNetwork::Regtest),
        _ => Err(fail("eigen-unsupported-wallet")),
    }
}

#[tauri::command]
pub(super) async fn eigen_chain_profile(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    base: String,
    token: String,
) -> Result<&'static str> {
    let token = Zeroizing::new(token);
    caller(&webview)?;
    let network = wallet_network(&webview.app_handle().config().identifier)?;
    let name = if network == SwapNetwork::Mainnet {
        "Mainnet"
    } else {
        "Regtest"
    };
    authenticate(&state, &base, &token, network).await?;
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    const PREFIX:&str="0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a";
    fn evidence(end: &str, net: &str) -> Evidence {
        Evidence {
            bitcoin_genesis_header: format!("{PREFIX}{end}"),
            monero_genesis_hash: XMR_GENESIS.into(),
            monero_nettype: net.into(),
            settlement_api: None,
            monitor_api: None,
        }
    }
    #[test]
    fn rejects_mixed_networks_and_accepts_only_the_paired_genesis() {
        let main = "29ab5f49ffff001d1dac2b7c";
        let mut ready = evidence(main, "mainnet");
        assert!(verify(evidence(main, "mainnet"), SwapNetwork::Mainnet, true).is_err());
        ready.settlement_api = Some(2);
        let mut unscoped = evidence(main, "mainnet");
        unscoped.settlement_api = Some(2);
        assert!(verify(unscoped, SwapNetwork::Mainnet, true).is_err());
        ready.monitor_api = Some(1);
        assert!(verify(ready, SwapNetwork::Mainnet, true).is_ok());
        let regtest = "dae5494dffff7f2002000000";
        assert!(verify(evidence(main, "mainnet"), SwapNetwork::Mainnet, false).is_ok());
        assert!(verify(evidence(regtest, "fakechain"), SwapNetwork::Regtest, false).is_ok());
        assert!(verify(evidence(main, "fakechain"), SwapNetwork::Mainnet, false).is_err());
        assert!(verify(evidence(regtest, "mainnet"), SwapNetwork::Mainnet, false).is_err());
        let mut wrong = evidence(main, "mainnet");
        wrong.monero_genesis_hash = "0".repeat(64);
        assert!(verify(wrong, SwapNetwork::Mainnet, false).is_err());
    }
}
