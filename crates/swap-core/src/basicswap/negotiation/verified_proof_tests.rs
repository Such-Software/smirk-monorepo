//! Reuse the authenticated envelope harness and retained genuine public proof.
use super::*;
use crate::basicswap::verification::{verify_negotiated_dleag, NegotiatedProofRole};
use sha2::Digest;

const PUBLIC: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/basicswap-verification/public-fixture.bin"
));

fn public_parent(kind: u8) -> NegotiationPayload {
    let mut message = payload(kind);
    let signer = PUBLIC[49_089..49_122].try_into().unwrap();
    match &mut message {
        NegotiationPayload::Bid(bid) => {
            bid.pkaf = signer;
            bid.kbsf_dleag = z(&PUBLIC[..PREFIX_BYTES]);
        }
        NegotiationPayload::ReverseIntentAccept(accept) => {
            accept.pkaf = signer;
            accept.kbsf_dleag = z(&PUBLIC[..PREFIX_BYTES]);
        }
        NegotiationPayload::Accept(accept) => {
            accept.pkal = signer;
            accept.kbsl_dleag = z(&PUBLIC[..PREFIX_BYTES]);
        }
        _ => unreachable!(),
    }
    message
}

fn genuine_split(
    fixture: &Fixture,
    context: &ExpectedContext,
    parent: &AuthenticatedNegotiation,
    index: usize,
    ttl: u32,
) -> AuthenticatedNegotiation {
    let offset = PREFIX_BYTES + CHUNK_LENGTHS[..index].iter().sum::<usize>();
    fixture.receive(
        &NegotiationPayload::Split(Split {
            bid_id: context.bid_id,
            parent_id: *parent.id(),
            sequence: u64::try_from(index + 1).unwrap(),
            subtype: if parent.payload().kind() == 7 { 2 } else { 1 },
            dleag: z(&PUBLIC[offset..offset + CHUNK_LENGTHS[index]]),
        }),
        1000,
        ttl,
    )
}

fn assembled(
    fixture: &Fixture,
    parent: &AuthenticatedNegotiation,
    direction: Direction,
    shortest_ttl: u32,
) -> (ExpectedContext, ProofAssembly) {
    let context = fixture.context(parent, direction);
    let mut assembly = ProofAssembly::new(context, parent, 1000).unwrap();
    // Actual proof chunks arrive out of order, as on the existing Nostr path.
    for index in [3, 0, 2, 1] {
        let ttl = if index == 2 { shortest_ttl } else { 3600 };
        assembly
            .push(&genuine_split(fixture, &context, parent, index, ttl), 1000)
            .unwrap();
    }
    (context, assembly)
}

#[test]
fn genuine_negotiated_proofs_derive_roles_for_ordinary_and_reverse_parents() {
    let fixture = Fixture::new();
    for (kind, direction, role, subtype) in [
        (5, Direction::LtcForWow, NegotiatedProofRole::Follower, 1),
        (13, Direction::WowForLtc, NegotiatedProofRole::Follower, 1),
        (7, Direction::LtcForWow, NegotiatedProofRole::Leader, 2),
        (7, Direction::WowForLtc, NegotiatedProofRole::Leader, 2),
    ] {
        let parent = fixture.receive(&public_parent(kind), 1000, 3600);
        let (context, mut assembly) = assembled(&fixture, &parent, direction, 100);
        let verified = verify_negotiated_dleag(&mut assembly, &parent, 1001).unwrap();
        assert_eq!(verified.binding().context, context);
        assert_eq!(verified.binding().parent_id, *parent.id());
        assert_eq!(verified.binding().subtype, subtype);
        assert_eq!(verified.role(), role);
        assert_eq!(
            verified.signing_public_key().as_slice(),
            &PUBLIC[49_089..49_122]
        );
        assert_eq!(verified.encryption_public_key().as_slice(), &PUBLIC[..33]);
        assert_eq!(verified.spend_public_key().as_slice(), &PUBLIC[33..65]);
        assert_ne!(
            verified.signing_public_key(),
            verified.encryption_public_key()
        );
        assert_eq!(
            verified.proof_sha256().as_slice(),
            &Sha256::digest(&PUBLIC[..PROOF_BYTES])[..]
        );
        assert_eq!(verified.checked_at(), 1001);
    }
}

#[test]
fn different_authenticated_parent_context_and_role_cannot_replace_the_parent() {
    let fixture = Fixture::new();
    let parent = fixture.receive(&public_parent(7), 1000, 3600);
    let (_, mut assembly) = assembled(&fixture, &parent, Direction::WowForLtc, 3600);
    let mut replacement = public_parent(7);
    if let NegotiationPayload::Accept(accept) = &mut replacement {
        accept.lock_tx = z(b"different public transaction");
    }
    let other_parent = fixture.receive(&replacement, 1000, 3600);
    assert!(verify_negotiated_dleag(&mut assembly, &other_parent, 1001).is_err());
    let foreign = Fixture::new();
    let other_context = foreign.receive(&public_parent(7), 1000, 3600);
    assert!(verify_negotiated_dleag(&mut assembly, &other_context, 1001).is_err());
    let other_role = fixture.receive(&public_parent(13), 1000, 3600);
    assert!(verify_negotiated_dleag(&mut assembly, &other_role, 1001).is_err());
    // Refused replacements cannot poison the original authenticated proof.
    assert!(verify_negotiated_dleag(&mut assembly, &parent, 1001).is_ok());
}

#[test]
fn wrong_split_role_refuses_before_genuine_chunks_are_accepted() {
    let fixture = Fixture::new();
    let parent = fixture.receive(&public_parent(13), 1000, 3600);
    let context = fixture.context(&parent, Direction::WowForLtc);
    let mut assembly = ProofAssembly::new(context, &parent, 1000).unwrap();
    let split = fixture.split(&context, &parent, 1, 2, 1, (1000, 3600));
    assert!(assembly.push(&split, 1000).is_err());
    assert!(verify_negotiated_dleag(&mut assembly, &parent, 1000).is_err());
    for index in 0..CHUNK_LENGTHS.len() {
        assembly
            .push(
                &genuine_split(&fixture, &context, &parent, index, 3600),
                1000,
            )
            .unwrap();
    }
    assert_eq!(
        verify_negotiated_dleag(&mut assembly, &parent, 1000)
            .unwrap()
            .role(),
        NegotiatedProofRole::Follower
    );
}

#[test]
fn shortest_split_expiry_and_failed_checks_preserve_clock_watermark() {
    let fixture = Fixture::new();
    let parent = fixture.receive(&public_parent(7), 1000, 3600);
    let (_, mut assembly) = assembled(&fixture, &parent, Direction::LtcForWow, 100);
    assert!(verify_negotiated_dleag(&mut assembly, &parent, 1099).is_ok());
    assert!(verify_negotiated_dleag(&mut assembly, &parent, 1100).is_err());
    assert!(verify_negotiated_dleag(&mut assembly, &parent, 1099).is_err());
    let (context, mut assembly) = assembled(&fixture, &parent, Direction::LtcForWow, 3600);
    let other = fixture.receive(&public_parent(13), 1000, 3600);
    assert!(verify_negotiated_dleag(&mut assembly, &other, 1010).is_err());
    assert!(verify_negotiated_dleag(&mut assembly, &parent, 1009).is_err());
    assert!(verify_negotiated_dleag(&mut assembly, &parent, 1010).is_ok());
    let mut incomplete = ProofAssembly::new(context, &parent, 1000).unwrap();
    assert!(verify_negotiated_dleag(&mut incomplete, &parent, 1010).is_err());
    assert!(incomplete
        .push(&genuine_split(&fixture, &context, &parent, 0, 3600), 1009)
        .is_err());
}

#[test]
fn malformed_advertised_signing_keys_refuse_despite_genuine_dleag() {
    let fixture = Fixture::new();
    for kind in [5, 7, 13] {
        let mut message = public_parent(kind);
        let malformed = [255; 33];
        match &mut message {
            NegotiationPayload::Bid(bid) => bid.pkaf = malformed,
            NegotiationPayload::Accept(accept) => accept.pkal = malformed,
            NegotiationPayload::ReverseIntentAccept(accept) => accept.pkaf = malformed,
            _ => unreachable!(),
        }
        let parent = fixture.receive(&message, 1000, 3600);
        let direction = if kind == 5 {
            Direction::LtcForWow
        } else {
            Direction::WowForLtc
        };
        let (_, mut assembly) = assembled(&fixture, &parent, direction, 3600);
        assert!(verify_negotiated_dleag(&mut assembly, &parent, 1001).is_err());
    }
}

#[cfg(feature = "basicswap-secret-capsule")]
#[path = "secret_capsule_tests.rs"]
mod secret_capsule_tests;
