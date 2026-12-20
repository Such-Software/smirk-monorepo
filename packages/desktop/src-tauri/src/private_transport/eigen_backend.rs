//! Fixed wallet API operations against the approved backend and current Tor listener.
use super::{fail, linked_backend, socks_address, tor_client, LinkedBackend, Owner, Result};
use serde::{de::DeserializeOwned, Serialize};
use std::time::Duration;

pub(super) struct WalletNodes<'a> {
    pub owner: &'a Owner,
    pub source: &'a LinkedBackend,
    pub token: &'a str,
}

impl WalletNodes<'_> {
    pub async fn post<T: DeserializeOwned>(
        &self,
        path: &'static str,
        body: &impl Serialize,
        limit: usize,
    ) -> Result<T> {
        if &linked_backend(self.owner).await? != self.source {
            return Err(fail("backend-changed"));
        }
        let client = tor_client(
            socks_address(self.owner).await?,
            "backend",
            // The complete compact RingCT snapshot is several MiB over Tor.
            Duration::from_secs(if path == "wallet/eigenswap/ringct_distribution" {
                120
            } else {
                25
            }),
        )?;
        let url = self
            .source
            .destination
            .join(path)
            .map_err(|_| fail("no-canonical-backend"))?;
        let mut reply = client
            .post(url)
            .bearer_auth(self.token)
            .header("content-type", "application/json")
            .body(serde_json::to_vec(body).map_err(|_| fail("eigen-wallet-request-invalid"))?)
            .send()
            .await
            .map_err(|_| fail("eigen-chain-source-unavailable"))?;
        if matches!(reply.status().as_u16(), 401 | 403) {
            return Err(fail("eigen-wallet-auth-required"));
        }
        if !reply.status().is_success() {
            return Err(fail("eigen-chain-source-unavailable"));
        }
        let mut bytes = zeroize::Zeroizing::new(Vec::new());
        while let Some(chunk) = reply
            .chunk()
            .await
            .map_err(|_| fail("eigen-chain-source-unavailable"))?
        {
            if bytes.len().saturating_add(chunk.len()) > limit {
                return Err(fail("eigen-chain-response-too-large"));
            }
            bytes.extend_from_slice(&chunk);
        }
        if &linked_backend(self.owner).await? != self.source {
            return Err(fail("backend-changed"));
        }
        serde_json::from_slice(&bytes).map_err(|_| fail("eigen-chain-response-invalid"))
    }
}
