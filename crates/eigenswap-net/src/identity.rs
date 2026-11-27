//! The taker's network identity (NET-19 to NET-22).
//!
//! An Ed25519 libp2p key that has nothing to do with the wallet: it is
//! drawn from the operating system's generator, never derived from a seed
//! or a wallet key (NET-21, stricter than upstream). The default is one
//! identity per swap. Because the maker addresses transfer proofs and its
//! peer checks to the peer ID seen at setup, the identity of a swap has to
//! be stored with the swap and presented again on every later connection
//! (NET-21 first rule, FSM-60); [`NetworkIdentity::to_secret_bytes`] and
//! [`NetworkIdentity::from_stored_secret`] exist for that and for nothing
//! else.

use libp2p_identity::{ed25519, Keypair, PeerId};
use zeroize::Zeroizing;

/// A refusal to restore an identity.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("refused (NET-20): the stored network identity is not a 32-byte Ed25519 secret")]
pub struct IdentityError;

/// The Ed25519 identity the taker presents in the Noise handshake (NET-12,
/// NET-20).
#[derive(Clone)]
pub struct NetworkIdentity {
    keypair: Keypair,
}

impl core::fmt::Debug for NetworkIdentity {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("NetworkIdentity")
            .field("peer_id", &self.peer_id())
            .field("secret", &"<redacted>")
            .finish()
    }
}

impl NetworkIdentity {
    /// A fresh identity from the operating system's generator. Use one per
    /// swap, and a separate one for quote polling (NET-21).
    #[must_use]
    pub fn generate() -> Self {
        Self {
            keypair: Keypair::generate_ed25519(),
        }
    }

    /// Restores the identity that was stored with a swap (NET-21, FSM-60).
    ///
    /// The bytes must be what [`Self::to_secret_bytes`] returned. They MUST
    /// NOT be derived from the wallet seed or from any wallet key (NET-21);
    /// this function cannot check that, so there is deliberately no helper
    /// that derives an identity from anything.
    pub fn from_stored_secret(secret: &[u8]) -> Result<Self, IdentityError> {
        let mut bytes = Zeroizing::new(<[u8; 32]>::try_from(secret).map_err(|_| IdentityError)?);
        let secret = ed25519::SecretKey::try_from_bytes(&mut *bytes).map_err(|_| IdentityError)?;
        Ok(Self {
            keypair: ed25519::Keypair::from(secret).into(),
        })
    }

    /// The 32-byte Ed25519 secret, to be stored with the swap, encrypted at
    /// rest.
    #[must_use]
    pub fn to_secret_bytes(&self) -> Zeroizing<[u8; 32]> {
        let mut out = Zeroizing::new([0u8; 32]);
        // The constructors only ever produce Ed25519 keys.
        if let Ok(keypair) = self.keypair.clone().try_into_ed25519() {
            out.copy_from_slice(keypair.secret().as_ref());
        }
        out
    }

    /// The peer ID the maker will see (NET-20).
    #[must_use]
    pub fn peer_id(&self) -> PeerId {
        self.keypair.public().to_peer_id()
    }

    pub(crate) const fn keypair(&self) -> &Keypair {
        &self.keypair
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identities_are_fresh_ed25519_and_restorable() {
        let first = NetworkIdentity::generate();
        let second = NetworkIdentity::generate();
        // NET-21: nothing ties two identities together.
        assert_ne!(first.peer_id(), second.peer_id());
        // NET-20: Ed25519 peer IDs are the 38-byte identity multihash and
        // start with this text.
        let text = first.peer_id().to_string();
        assert!(text.starts_with("12D3KooW"), "{text}");
        let bytes = first.peer_id().to_bytes();
        assert_eq!(bytes.len(), 38);
        assert_eq!(&bytes[..6], &[0x00, 0x24, 0x08, 0x01, 0x12, 0x20]);

        // NET-21 first rule: the stored identity is the same peer.
        let stored = first.to_secret_bytes();
        let restored = NetworkIdentity::from_stored_secret(&*stored).expect("restores");
        assert_eq!(restored.peer_id(), first.peer_id());
        assert_eq!(*restored.to_secret_bytes(), *stored);

        assert_eq!(
            NetworkIdentity::from_stored_secret(&[1; 31]).map(|_| ()),
            Err(IdentityError)
        );
        assert_eq!(
            NetworkIdentity::from_stored_secret(&[1; 64]).map(|_| ()),
            Err(IdentityError)
        );
        let debug = format!("{first:?}");
        assert!(
            debug.contains("<redacted>") && debug.contains("12D3KooW"),
            "{debug}"
        );
    }

    #[test]
    fn peer_id_matches_the_known_answer_of_rfc_8032() {
        // RFC 8032 section 7.1, test 1: secret seed and public key. NET-20
        // then fixes the peer ID bytes: 00 24 08 01 12 20 || public key.
        let seed = eigenswap_core::params::hex_array::<32>(
            "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
        )
        .expect("hex");
        let public = eigenswap_core::params::hex_array::<32>(
            "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
        )
        .expect("hex");
        let identity = NetworkIdentity::from_stored_secret(&seed).expect("restores");
        let mut expected = vec![0x00, 0x24, 0x08, 0x01, 0x12, 0x20];
        expected.extend_from_slice(&public);
        assert_eq!(identity.peer_id().to_bytes(), expected);
    }
}
