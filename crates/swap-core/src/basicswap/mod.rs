//! Offline BasicSwap Nostr/SMSG compatibility and closed native protocol owners.
//!
//! See `docs/swap-core.md` for the supported subset and authentication limits.

#[cfg(feature = "basicswap-ltc-graph")]
pub mod ltc_graph;
#[cfg(feature = "basicswap-ltc-graph")]
pub mod ltc_observation;

mod checkpoint;
pub mod chain_pair;
#[cfg(feature = "basicswap-dleag-fixtures")]
pub mod dleag252_fixture;
#[cfg(feature = "basicswap-dleag-primitives")]
#[allow(dead_code)]
mod dleag252_primitives;
#[cfg(feature = "basicswap-dleag-proof-fixtures")]
pub mod dleag252_proof_fixture;
#[cfg(feature = "basicswap-settlement-state")]
pub mod effect_journal;
mod envelope;
#[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
#[allow(dead_code)] // v8 is closed until its complete owner path is qualified.
mod key_proof;
#[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
pub(super) mod lock_spend_messages;
mod messages;
#[cfg(feature = "basicswap-negotiation")]
pub mod negotiation;
#[cfg(feature = "basicswap-protocol-vault")]
pub mod otves_statement;
mod outbound;
pub mod outbox;
#[cfg(feature = "basicswap-protocol-vault")]
pub mod protocol_vault;
#[cfg(feature = "basicswap-protocol-vault")]
#[allow(dead_code)] // Internal core has no production caller or platform adapter.
mod protocol_vault_async;
#[cfg(feature = "basicswap-protocol-vault-async-fixtures")]
pub use protocol_vault_async::fixture::run_synthetic_case as async_vault_synthetic_case;
mod publication;
mod routes;
#[cfg(feature = "basicswap-secret-capsule")]
pub mod secret_capsule;
#[cfg(unix)]
mod store;
#[cfg(feature = "basicswap-proof-verification")]
pub mod verification;
mod wire;

pub use envelope::{receive, ReceivedMessage};
pub use messages::{Admission, Advertisement, Connect, Offer, OfferBook, Revoke};
pub use outbound::{
    prepare_ack, prepare_request, ConnectionDraft, MessageContext, MessageDraft, PreparedEnvelope,
    WorkProgress,
};
pub use publication::{prepare_offer, prepare_revoke, OfferPublication};
pub use routes::{PendingRoute, Route};
#[cfg(unix)]
pub use store::FileStore;
pub use wire::WireMessage;

/// The reference implementation used by the differential fixture runner.
pub const REFERENCE_COMMIT: &str = "277b46b0278f1cc76199f7e847988647a1b36e38";
/// Upstream source for adaptor protocol v8. Live interoperability is separately qualified.
pub const REFERENCE_COMMIT_V8: &str = "d9313b20fc131251b50a4cf1cbcabeefbb006656";
#[cfg(any(all(test, feature = "basicswap-fenced-outbox"), all(target_arch = "wasm32", any(feature = "browser-protocol-owner", feature = "browser-owned-follower", feature = "browser-owned-reverse"))))]
const CURRENT_ADAPTOR_PROTOCOL: u64 = 8;
#[cfg(any(all(test, feature = "basicswap-fenced-outbox"), all(target_arch = "wasm32", any(feature = "browser-protocol-owner", feature = "browser-owned-follower", feature = "browser-owned-reverse"))))]
fn require_new_adaptor_protocol(version: u64) -> Result<()> {
    if version != CURRENT_ADAPTOR_PROTOCOL {
        return Err(Error("new adaptor swap requires protocol eight"));
    }
    Ok(())
}
pub const MAX_EVENT_BYTES: usize = 72 * 1024;
pub const MAX_PAYLOAD_BYTES: usize = 48 * 1024;
pub const MAX_OFFER_SECONDS: u64 = 48 * 60 * 60;

/// Errors contain static reasons only; they never include keys or message bodies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Error(pub(crate) &'static str);
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Error {}
pub type Result<T> = std::result::Result<T, Error>;

pub(crate) fn hex_array<const N: usize>(s: &str) -> Result<[u8; N]> {
    let mut value = [0; N];
    hex::decode_to_slice(s, &mut value).map_err(|_| Error("invalid hex length or encoding"))?;
    Ok(value)
}

#[cfg(test)]
mod tests;

#[cfg(feature = "basicswap-otves-arithmetic")]
#[allow(dead_code)] // Deliberately unreachable from production application paths.
mod otves_arithmetic;
#[cfg(feature = "basicswap-otves-fixtures")]
pub mod otves_fixture;

#[cfg(feature = "basicswap-native-follower-fixtures")]
pub use protocol_vault_async::fixture::follower::end_to_end as native_follower_fixture_digest;

#[cfg(feature = "basicswap-own-offer-fixtures")]
pub use outbox::owned_offer::tests::handshake_digest as own_offer_fixture_digest;

#[cfg(feature = "basicswap-native-leader-fixtures")]
pub use protocol_vault_async::fixture::leader::end_to_end as native_leader_fixture_digest;

#[cfg(feature = "basicswap-native-leader-fixtures")]
pub use protocol_vault_async::fixture::leader::stock_public as native_leader_stock_public;

#[cfg(feature = "basicswap-native-refund")]
mod refund_messages;

#[cfg(any(feature = "basicswap-funded-leader", feature = "basicswap-owned-follower"))]
mod release_messages;

#[cfg(feature = "basicswap-native-refund-fixtures")]
pub use protocol_vault_async::fixture::refund::{
    end_to_end as native_refund_fixture_digest, stock_public as native_refund_stock_public,
};

#[cfg(feature = "basicswap-native-leader-recovery-fixtures")]
pub use protocol_vault_async::fixture::leader_recovery::end_to_end as native_leader_recovery_fixture_digest;

#[cfg(feature = "basicswap-native-leader-recovery-fixtures")]
pub use protocol_vault_async::fixture::leader_recovery::stock_public as native_leader_recovery_stock_public;

#[cfg(feature = "basicswap-native-lock-spend-fixtures")]
pub use protocol_vault_async::fixture::leader_lock_spend::{
    end_to_end as native_lock_spend_fixture_digest, stock_public as native_lock_spend_stock_public,
};
