//! Order-scoped in-memory credentials. No refresh token, wallet password,
//! or general signing authority is kept by the settlement monitor.
use super::{eigen_backend::WalletNodes, fail, LinkedBackend, Owner, Result};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use zeroize::Zeroizing;

const DAY: u64 = 24 * 60 * 60;

#[derive(Deserialize)]
struct Issued {
    access_token: String,
    expires_at: u64,
}

#[derive(Clone)]
pub(super) struct Grant {
    pub token: Zeroizing<String>,
    pub expires_at: Option<u64>,
    issued_for: [u8; 32],
    checked: Instant,
}

pub(super) fn now() -> Result<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|_| fail("eigen-monitor-unavailable"))
}

impl Grant {
    fn scoped(issued: Issued, session: &str, at: u64) -> Result<Self> {
        let token = Zeroizing::new(issued.access_token);
        let lifetime = issued.expires_at.saturating_sub(at);
        if token.is_empty()
            || token.len() > 8192
            || !token.bytes().all(|b| b.is_ascii_graphic())
            || token.as_str() == session
            || lifetime <= DAY
            || lifetime > 7 * DAY + 300
        {
            return Err(fail("eigen-monitor-api-unavailable"));
        }
        Ok(Self {
            token,
            expires_at: Some(issued.expires_at),
            issued_for: Sha256::digest(session.as_bytes()).into(),
            checked: Instant::now(),
        })
    }

    pub async fn exchange(owner: &Owner, source: &LinkedBackend, session: &str) -> Result<Self> {
        let nodes = WalletNodes {
            owner,
            source,
            token: session,
        };
        let reply: Issued = nodes
            .post(
                "wallet/eigenswap/monitor_token",
                &serde_json::json!({}),
                16_384,
            )
            .await
            .map_err(|error| match error.as_str() {
                "backend-changed" | "eigen-wallet-auth-required" => error,
                _ => fail("eigen-monitor-api-unavailable"),
            })?;
        Self::scoped(reply, session, now()?)
    }

    /// Existing orders can still use their authenticated session if an older
    /// backend has no exchange. Never enter this path during setup.
    pub fn session(token: Zeroizing<String>) -> Self {
        Self {
            issued_for: Sha256::digest(token.as_bytes()).into(),
            token,
            expires_at: None,
            checked: Instant::now(),
        }
    }

    pub fn needs_exchange(&self, session: &str, at: u64, denied: bool) -> bool {
        if self.issued_for != <[u8; 32]>::from(Sha256::digest(session.as_bytes())) {
            return true;
        }
        match self.expires_at {
            Some(end) => denied || end.saturating_sub(at) <= DAY,
            None => self.checked.elapsed() >= Duration::from_secs(120),
        }
    }

    pub fn valid(&self, at: u64) -> bool {
        self.expires_at.is_none_or(|end| end > at)
    }

    pub fn replace_with(&mut self, replacement: Self) {
        // A request already in flight must never downgrade a newer credential.
        if replacement.checked >= self.checked
            && (replacement.expires_at.is_some() || self.expires_at.is_none())
        {
            *self = replacement;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_grant_survives_the_session_and_renews_before_expiry() {
        let at = 1_800_000_000;
        let session = "synthetic-session";
        let issue = |ttl| {
            Grant::scoped(
                Issued {
                    access_token: "synthetic-scope".into(),
                    expires_at: at + ttl,
                },
                session,
                at,
            )
        };
        let mut grant = issue(7 * DAY).unwrap();
        assert!(grant.valid(at + DAY + 1));
        assert!(!grant.needs_exchange(session, at + DAY + 1, false));
        assert!(grant.needs_exchange("synthetic-new-session", at + DAY + 1, false));
        assert!(grant.needs_exchange(session, at + DAY + 1, true));
        assert!(grant.needs_exchange(session, at + 6 * DAY, false));
        assert!(!grant.valid(at + 7 * DAY));
        assert!(issue(0).is_err());
        assert!(issue(DAY).is_err());
        assert!(issue(8 * DAY).is_err());
        assert!(Grant::scoped(
            Issued {
                access_token: session.into(),
                expires_at: at + 7 * DAY
            },
            session,
            at
        )
        .is_err());
        grant.replace_with(Grant::session(Zeroizing::new(session.into())));
        assert_eq!(grant.expires_at, Some(at + 7 * DAY));
    }
}
