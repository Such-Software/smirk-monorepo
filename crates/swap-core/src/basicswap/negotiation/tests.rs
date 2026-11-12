use rand_core::{OsRng, RngCore};
use crate::basicswap::tests::random_secret;
use super::*;
use crate::basicswap::{
    envelope::{encryption_keys, event_digest, hash160, sha256d, Event},
    outbound::{public, xonly},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use cbc::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
use hmac::{Hmac, Mac};
use k256::{ecdsa, schnorr};
use sha2::Sha256;

// This fixed marker is public and invalid as an Edwards scalar in either byte
// order. It is never a private view share or a cryptographically valid proof.
const NON_KEY_MARKER: [u8; 32] = [255; 32];
fn z(bytes: &[u8]) -> Zeroizing<Vec<u8>> {
    Zeroizing::new(bytes.to_vec())
}
fn payload(kind: u8) -> NegotiationPayload {
    let share = || ViewShare::from_bytes(Zeroizing::new(NON_KEY_MARKER));
    match kind {
        5 => NegotiationPayload::Bid(Bid {
            protocol_version: 7,
            offer_id: [2; 28],
            time_valid: 600,
            amount: 1,
            amount_to: 2,
            pkaf: [3; 33],
            kbvf: share(),
            kbsf_dleag: z(&vec![7; PREFIX_BYTES]),
            dest_af: z(&[4; 20]),
            message_nets: "nostr".into(),
        }),
        6 => NegotiationPayload::Split(Split {
            bid_id: [1; 28],
            subtype: 1,
            sequence: 1,
            dleag: z(&vec![8; CHUNK_LENGTHS[0]]),
            parent_id: [5; 28],
        }),
        7 => NegotiationPayload::Accept(Accept {
            bid_id: [1; 28],
            pkal: [3; 33],
            kbvl: share(),
            kbsl_dleag: z(&vec![7; PREFIX_BYTES]),
            lock_tx: z(b"public transaction"),
            lock_script: z(b"public script"),
            refund_tx: z(b"public refund"),
            refund_script: z(b"public refund script"),
            refund_spend_tx: z(b"public refund spend"),
            leader_refund_signature: z(b"public invalid signature"),
        }),
        12 => NegotiationPayload::ReverseIntent(ReverseIntent {
            protocol_version: 7,
            offer_id: [2; 28],
            time_valid: 600,
            amount_from: 1,
            amount_to: 2,
            message_nets: "nostr".into(),
        }),
        13 => NegotiationPayload::ReverseIntentAccept(ReverseIntentAccept {
            bid_id: [1; 28],
            pkaf: [3; 33],
            kbvf: share(),
            kbsf_dleag: z(&vec![7; PREFIX_BYTES]),
            dest_af: z(&[4; 20]),
        }),
        _ => unreachable!(),
    }
}
struct Fixture {
    sender: SecretKey,
    recipient: SecretKey,
    route: SecretKey,
}
impl Fixture {
    fn new() -> Self {
        Self {
            sender: random_secret(),
            recipient: random_secret(),
            route: random_secret(),
        }
    }
    fn context(&self, parent: &AuthenticatedNegotiation, direction: Direction) -> ExpectedContext {
        ExpectedContext {
            scope: [9; 32],
            direction,
            offer_id: [2; 28],
            bid_id: if matches!(
                parent.payload(),
                NegotiationPayload::Bid(_) | NegotiationPayload::ReverseIntent(_)
            ) {
                *parent.id()
            } else {
                [1; 28]
            },
            expected_sender: public(&self.sender),
            expected_recipient: public(&self.recipient),
            expected_route_signer: xonly(&self.route),
            deadline: 3000,
        }
    }
    fn receive(
        &self,
        payload: &NegotiationPayload,
        sent: u64,
        ttl: u32,
    ) -> AuthenticatedNegotiation {
        let encoded = payload.encode().unwrap();
        receive_negotiation(&self.envelope(&encoded, sent, ttl), &self.recipient, 1000).unwrap()
    }
    // Build genuine independently signed/encrypted Nostr+SMSG envelopes. No
    // test bypass constructs AuthenticatedNegotiation or its private metadata.
    fn envelope(&self, payload: &[u8], sent: u64, ttl: u32) -> Vec<u8> {
        self.envelope_with_signature(payload, sent, ttl, true)
    }
    fn envelope_with_signature(&self, payload: &[u8], sent: u64, ttl: u32, valid: bool) -> Vec<u8> {
        let ephemeral = random_secret();
        let keys = encryption_keys(&self.recipient.public_key(), &ephemeral);
        let signing =
            ecdsa::SigningKey::from_bytes(&Zeroizing::new(self.sender.to_bytes())).unwrap();
        let (signature, recovery) = signing.sign_prehash_recoverable(&sha256d(payload));
        let mut plaintext = Zeroizing::new(Vec::with_capacity(payload.len() + 91));
        plaintext.extend_from_slice(&[249, 0]);
        plaintext.extend_from_slice(&hash160(&public(&self.sender)));
        plaintext.push(31 + recovery.to_byte());
        plaintext.extend_from_slice(&signature.to_bytes());
        plaintext.extend_from_slice(&u32::try_from(payload.len()).unwrap().to_le_bytes());
        plaintext.extend_from_slice(payload);
        if !valid {
            plaintext[22] = 0;
        } // Authenticated but invalid recoverable signature header.
        let mut iv = [0; 16];
        OsRng.fill_bytes(&mut iv);
        let ciphertext = cbc::Encryptor::<aes::Aes256>::new_from_slices(&keys[..32], &iv)
            .unwrap()
            .encrypt_padded_vec_mut::<Pkcs7>(&plaintext);
        let mut mac = Hmac::<Sha256>::new_from_slice(&keys[32..]).unwrap();
        mac.update(&sent.to_le_bytes());
        mac.update(&iv);
        mac.update(&ciphertext);
        let mut raw = vec![0; 8];
        raw.extend_from_slice(&[2, 1, 0]);
        raw.extend_from_slice(&sent.to_le_bytes());
        raw.extend_from_slice(&ttl.to_le_bytes());
        raw.extend_from_slice(&iv);
        raw.extend_from_slice(&public(&ephemeral));
        raw.extend_from_slice(&mac.finalize().into_bytes());
        raw.extend_from_slice(&u32::try_from(ciphertext.len()).unwrap().to_le_bytes());
        raw.extend_from_slice(&ciphertext);
        let mut event = Event {
            id: String::new(),
            pubkey: hex::encode(xonly(&self.route)),
            created_at: sent,
            kind: 4859,
            tags: vec![
                vec!["t".into(), "bsx".into()],
                vec!["expiration".into(), (sent + u64::from(ttl)).to_string()],
            ],
            content: STANDARD.encode(raw),
            sig: String::new(),
        };
        self.sign_event(&mut event);
        serde_json::to_vec(&event).unwrap()
    }
    fn sign_event(&self, event: &mut Event) {
        let digest = event_digest(event).unwrap();
        let signer =
            schnorr::SigningKey::from_bytes(&Zeroizing::new(self.route.to_bytes())).unwrap();
        let mut aux = Zeroizing::new([0; 32]);
        OsRng.fill_bytes(aux.as_mut());
        event.id = hex::encode(digest);
        event.sig = hex::encode(
            signer
                .sign_raw(&digest, &aux)
                .unwrap()
                .to_bytes(),
        );
    }
    fn split(
        &self,
        context: &ExpectedContext,
        parent: &AuthenticatedNegotiation,
        sequence: u64,
        subtype: u64,
        byte: u8,
        lifetime: (u64, u32),
    ) -> AuthenticatedNegotiation {
        self.receive(
            &NegotiationPayload::Split(Split {
                bid_id: context.bid_id,
                parent_id: *parent.id(),
                sequence,
                subtype,
                dleag: z(&vec![byte; CHUNK_LENGTHS[chunk_index(sequence).unwrap()]]),
            }),
            lifetime.0,
            lifetime.1,
        )
    }
}
fn raw(kind: u8, fields: &[(u64, Field<'_>)]) -> Vec<u8> {
    let mut bytes = vec![kind];
    for (field, value) in fields {
        match value {
            Field::Integer(n) => {
                put_varint(field << 3, &mut bytes);
                put_varint(*n, &mut bytes);
            }
            Field::Bytes(b) => {
                put_varint((field << 3) | 2, &mut bytes);
                put_varint(u64::try_from(b.len()).unwrap(), &mut bytes);
                bytes.extend_from_slice(b);
            }
        }
    }
    bytes
}
fn changed_field(input: &[u8], number: u64, value: Field<'_>) -> Vec<u8> {
    let (kind, mut fields) = Fields::parse(input).unwrap();
    fields.0.remove(&number);
    let mut out = raw(
        kind,
        &fields
            .0
            .iter()
            .map(|(n, v)| {
                (
                    *n,
                    match v {
                        Field::Integer(n) => Field::Integer(*n),
                        Field::Bytes(b) => Field::Bytes(b),
                    },
                )
            })
            .collect::<Vec<_>>(),
    );
    out.extend_from_slice(&raw(kind, &[(number, value)])[1..]);
    out
}

#[test]
fn typed_roundtrip_is_canonical_and_legacy_surfaces_remain_closed() {
    let f = Fixture::new();
    for kind in [5, 6, 7, 12, 13] {
        let bytes = payload(kind).encode().unwrap();
        let decoded = NegotiationPayload::decode(&bytes).unwrap();
        assert!(decoded.kind() == kind);
        assert!(decoded.encode().unwrap().as_slice() == bytes.as_slice());
        assert!(crate::basicswap::WireMessage::decode(&bytes).is_err());
        let event = f.envelope(&bytes, 1000, 3600);
        assert!(receive_negotiation(&event, &f.recipient, 1000).is_ok());
        assert!(crate::basicswap::receive(&event, &f.recipient, 1000).is_err());
    }
    for bytes in [&[1][..], &[11][..], &[14][..]] {
        assert!(NegotiationPayload::decode(bytes).is_err());
    }
}
#[test]
fn malformed_protobuf_is_refused_without_secret_diagnostics() {
    for kind in [5, 6, 7, 12, 13] {
        let good = payload(kind).encode().unwrap();
        let mut duplicate = good.to_vec();
        let (_, fields) = Fields::parse(&good).unwrap();
        let (&number, value) = fields.0.first_key_value().unwrap();
        duplicate.extend_from_slice(
            &raw(
                kind,
                &[(
                    number,
                    match value {
                        Field::Integer(n) => Field::Integer(*n),
                        Field::Bytes(b) => Field::Bytes(b),
                    },
                )],
            )[1..],
        );
        assert!(NegotiationPayload::decode(&duplicate).is_err());
        let mut unknown = good.to_vec();
        unknown.extend_from_slice(&[248, 7, 1]);
        assert!(NegotiationPayload::decode(&unknown).is_err());
        let mut wrong = good.to_vec();
        wrong[1] ^= 2;
        assert!(NegotiationPayload::decode(&wrong).is_err());
        assert!(NegotiationPayload::decode(&good[..good.len() - 1]).is_err());
        for suffix in [
            &[128, 0][..],
            &[128][..],
            &[255, 255, 255, 255, 255, 255, 255, 255, 255, 2][..],
        ] {
            let mut malformed = good.to_vec();
            malformed.extend_from_slice(suffix);
            assert!(NegotiationPayload::decode(&malformed).is_err());
        }
    }
    assert!(NegotiationPayload::decode(&[]).is_err());
    assert!(NegotiationPayload::decode(&vec![5; MAX_PAYLOAD_BYTES + 1]).is_err());
    let good = payload(5).encode().unwrap();
    assert!(NegotiationPayload::decode(&changed_field(&good, 10, Field::Bytes(&[255]))).is_err());
    let mut nonminimal = good.to_vec();
    nonminimal.splice(2..3, [135, 0]);
    assert!(NegotiationPayload::decode(&nonminimal).is_err());
}
#[test]
fn every_declared_field_bound_is_enforced_on_decode_and_encode() {
    for kind in [5, 6, 7, 12, 13] {
        let good = payload(kind).encode().unwrap();
        let fixed: &[(u64, usize)] = match kind {
            5 => &[(2, 28), (6, 33), (7, 32)],
            6 => &[(1, 28), (5, 28)],
            7 | 13 => &[(1, 28), (2, 33), (3, 32)],
            12 => &[(2, 28)],
            _ => unreachable!(),
        };
        for &(field, len) in fixed {
            for wrong in [0, len - 1, len + 1] {
                assert!(NegotiationPayload::decode(&changed_field(
                    &good,
                    field,
                    Field::Bytes(&vec![255; wrong])
                ))
                .is_err());
            }
        }
        let variable: &[(u64, usize, bool)] = match kind {
            5 => &[
                (8, PREFIX_BYTES, true),
                (9, MAX_DEST_BYTES, false),
                (10, MAX_NETWORK_BYTES, false),
            ],
            6 => &[(4, CHUNK_LENGTHS[0], true)],
            7 => &[
                (4, PREFIX_BYTES, true),
                (5, MAX_TRANSACTION_BYTES, false),
                (6, MAX_SCRIPT_BYTES, false),
                (7, MAX_TRANSACTION_BYTES, false),
                (8, MAX_SCRIPT_BYTES, false),
                (9, MAX_TRANSACTION_BYTES, false),
                (10, MAX_SIGNATURE_BYTES, false),
            ],
            12 => &[(6, MAX_NETWORK_BYTES, false)],
            13 => &[(4, PREFIX_BYTES, true), (5, MAX_DEST_BYTES, false)],
            _ => unreachable!(),
        };
        for &(field, max, exact) in variable {
            for wrong in [0, max + 1] {
                if wrong == 0 && ((kind == 5 && field == 10) || (kind == 12 && field == 6)) {
                    continue;
                }
                assert!(NegotiationPayload::decode(&changed_field(
                    &good,
                    field,
                    Field::Bytes(&vec![b'a'; wrong])
                ))
                .is_err());
            }
            if exact {
                assert!(NegotiationPayload::decode(&changed_field(
                    &good,
                    field,
                    Field::Bytes(&vec![1; max - 1])
                ))
                .is_err());
            } else {
                assert!(NegotiationPayload::decode(&changed_field(
                    &good,
                    field,
                    Field::Bytes(&vec![b'a'; max])
                ))
                .is_ok());
            }
        }
    }
    for kind in [5, 12] {
        let good = payload(kind).encode().unwrap();
        for (field, values) in [
            (1, vec![0, 6, 9, u64::MAX]),
            (3, vec![0, 599, 86401, u64::MAX]),
            (4, vec![0]),
            (5, vec![0]),
        ] {
            for value in values {
                assert!(NegotiationPayload::decode(&changed_field(
                    &good,
                    field,
                    Field::Integer(value)
                ))
                .is_err());
            }
        }
        assert!(NegotiationPayload::decode(&changed_field(&good, 1, Field::Integer(8))).is_ok());
        for ttl in [600, 86400] {
            assert!(
                NegotiationPayload::decode(&changed_field(&good, 3, Field::Integer(ttl))).is_ok()
            );
        }
        for field in [4, 5] {
            assert!(NegotiationPayload::decode(&changed_field(
                &good,
                field,
                Field::Integer(u64::MAX)
            ))
            .is_ok());
        }
    }
    let good = payload(6).encode().unwrap();
    for sequence in [0, 5, 6, u64::MAX] {
        assert!(
            NegotiationPayload::decode(&changed_field(&good, 3, Field::Integer(sequence))).is_err()
        );
    }
    for subtype in [0, 3, u64::MAX] {
        assert!(
            NegotiationPayload::decode(&changed_field(&good, 2, Field::Integer(subtype))).is_err()
        );
    }
    // Each field individually fits, while their combined payload must not.
    let mut too_large = payload(7);
    if let NegotiationPayload::Accept(a) = &mut too_large {
        a.lock_tx = z(&vec![1; MAX_TRANSACTION_BYTES]);
        a.refund_tx = z(&vec![1; MAX_TRANSACTION_BYTES]);
    }
    assert!(too_large.encode().is_err());
    let mut invalid = payload(5);
    if let NegotiationPayload::Bid(b) = &mut invalid {
        b.dest_af.clear();
    }
    assert!(invalid.encode().is_err());
}

#[test]
fn receiver_really_authenticates_nostr_smsg_and_recipient() {
    let f = Fixture::new();
    let bytes = payload(5).encode().unwrap();
    let original = f.envelope(&bytes, 1000, 3600);
    let mut event: Event = serde_json::from_slice(&original).unwrap();
    let mut signature = hex::decode(&event.sig).unwrap();
    signature[0] ^= 1;
    event.sig = hex::encode(signature);
    assert!(receive_negotiation(&serde_json::to_vec(&event).unwrap(), &f.recipient, 1000).is_err());
    for index in [72, 108] {
        let mut event: Event = serde_json::from_slice(&original).unwrap();
        let mut raw = STANDARD.decode(&event.content).unwrap();
        raw[index] ^= 1;
        event.content = STANDARD.encode(raw);
        f.sign_event(&mut event);
        assert!(
            receive_negotiation(&serde_json::to_vec(&event).unwrap(), &f.recipient, 1000).is_err()
        );
    }
    let invalid_sender = f.envelope_with_signature(&bytes, 1000, 3600, false);
    assert!(receive_negotiation(&invalid_sender, &f.recipient, 1000).is_err());
    let other = random_secret();
    assert!(receive_negotiation(&original, &other, 1000).is_err());
    assert!(receive_negotiation(&original, &f.recipient, 4600).is_err());
    assert!(receive_negotiation(&f.envelope(&bytes, 1601, 3600), &f.recipient, 1000).is_err());
}

#[test]
fn retained_context_binds_all_message_kinds_without_claiming_scope_authentication() {
    let f = Fixture::new();
    for (kind, direction) in [
        (5, Direction::LtcForWow),
        (12, Direction::WowForLtc),
        (13, Direction::WowForLtc),
        (7, Direction::LtcForWow),
        (7, Direction::WowForLtc),
    ] {
        let frame = f.receive(&payload(kind), 1000, 3600);
        let context = f.context(&frame, direction);
        assert!(frame.check_binding(&context, 1000).is_ok());
        for change in 0..6 {
            let mut wrong = context;
            match change {
                0 => wrong.expected_sender[0] ^= 1,
                1 => wrong.expected_recipient[0] ^= 1,
                2 => wrong.expected_route_signer[0] ^= 1,
                3 => wrong.bid_id[0] ^= 1,
                4 => wrong.deadline = 1000,
                _ => {
                    if kind == 5 || kind == 12 {
                        wrong.offer_id[0] ^= 1;
                    } else {
                        continue;
                    }
                }
            }
            assert!(frame.check_binding(&wrong, 1000).is_err());
        }
        if kind != 7 {
            let mut wrong = context;
            wrong.direction = if direction == Direction::LtcForWow {
                Direction::WowForLtc
            } else {
                Direction::LtcForWow
            };
            assert!(frame.check_binding(&wrong, 1000).is_err());
        }
        let mut association = context;
        association.scope[0] ^= 1;
        assert!(frame.check_binding(&association, 1000).is_ok()); // No wallet/network field exists on wire.
    }
    // All wrong identities here still have valid signatures and ciphertext.
    let frame = f.receive(&payload(7), 1000, 3600);
    let context = f.context(&frame, Direction::LtcForWow);
    for part in 0..3 {
        let mut other = Fixture::new();
        if part != 0 {
            other.sender = f.sender.clone();
        }
        if part != 1 {
            other.recipient = f.recipient.clone();
        }
        if part != 2 {
            other.route = f.route.clone();
        }
        let foreign = other.receive(&payload(7), 1000, 3600);
        assert!(foreign.check_binding(&context, 1000).is_err());
    }
}

#[test]
fn ordinary_reverse_and_final_parent_proofs_reassemble_out_of_order_without_validity_claim() {
    let f = Fixture::new();
    for (kind, direction) in [
        (5, Direction::LtcForWow),
        (13, Direction::WowForLtc),
        (7, Direction::LtcForWow),
        (7, Direction::WowForLtc),
    ] {
        let parent = f.receive(&payload(kind), 1000, 3600);
        let context = f.context(&parent, direction);
        let subtype = if kind == 7 { 2 } else { 1 };
        for order in [[4, 2, 1, 3], [1, 2, 3, 4], [3, 1, 4, 2]] {
            let mut assembly = ProofAssembly::new(context, &parent, 1000).unwrap();
            assert!(assembly.complete(1000).is_err());
            for sequence in order {
                let frame = f.split(
                    &context,
                    &parent,
                    sequence,
                    subtype,
                    u8::try_from(sequence).unwrap(),
                    (1000, 3600),
                );
                assembly.push(&frame, 1000).unwrap();
            }
            let result = assembly.complete(1000).unwrap();
            assert!(result.as_bytes().len() == PROOF_BYTES);
            assert!(result.binding().parent_id == *parent.id());
            assert!(result.binding().context == context);
            assert!(result.as_bytes()[..PREFIX_BYTES]
                .iter()
                .all(|byte| *byte == 7));
            let mut offset = PREFIX_BYTES;
            for (index, len) in CHUNK_LENGTHS.into_iter().enumerate() {
                assert!(result.as_bytes()[offset..offset + len]
                    .iter()
                    .all(|byte| usize::from(*byte) == index + 1));
                offset += len;
            }
        }
    }
    let parent = f.receive(&payload(12), 1000, 3600);
    assert!(ProofAssembly::new(f.context(&parent, Direction::WowForLtc), &parent, 1000).is_err());
}

#[test]
fn wrong_binding_refusals_do_not_mutate_accepted_pieces() {
    let f = Fixture::new();
    let parent = f.receive(&payload(7), 1000, 3600);
    let context = f.context(&parent, Direction::LtcForWow);
    let mut assembly = ProofAssembly::new(context, &parent, 1000).unwrap();
    assembly
        .push(&f.split(&context, &parent, 1, 2, 1, (1000, 3600)), 1000)
        .unwrap();
    for change in 0..5 {
        let mut split = Split {
            bid_id: context.bid_id,
            parent_id: *parent.id(),
            sequence: 2,
            subtype: 2,
            dleag: z(&vec![2; CHUNK_LENGTHS[1]]),
        };
        match change {
            0 => split.bid_id[0] ^= 1,
            1 => split.parent_id[0] ^= 1,
            2 => split.subtype = 1,
            _ => {}
        }
        let frame = if change == 3 {
            f.receive(&NegotiationPayload::Split(split), 999, 3600)
        } else if change == 4 {
            let mut other = Fixture::new();
            other.recipient = f.recipient.clone();
            other.receive(&NegotiationPayload::Split(split), 1000, 3600)
        } else {
            f.receive(&NegotiationPayload::Split(split), 1000, 3600)
        };
        assert!(assembly.push(&frame, 1000).is_err());
        assert!(assembly.chunks[0].is_some() && assembly.chunks[1..].iter().all(Option::is_none));
        assert!(!assembly.poisoned);
    }
    assert!(assembly.push(&parent, 1000).is_err());
    for seq in [2, 3, 4] {
        assembly
            .push(
                &f.split(
                    &context,
                    &parent,
                    seq,
                    2,
                    u8::try_from(seq).unwrap(),
                    (1000, 3600),
                ),
                1000,
            )
            .unwrap();
    }
    assert!(assembly.complete(1000).is_ok());
}
#[test]
fn duplicate_chunks_never_extend_deadline_and_equivocation_poisons_completion() {
    let f = Fixture::new();
    let parent = f.receive(&payload(7), 1000, 3600);
    let mut context = f.context(&parent, Direction::LtcForWow);
    context.deadline = 6000;
    let mut assembly = ProofAssembly::new(context, &parent, 1000).unwrap();
    let short = f.split(&context, &parent, 1, 2, 1, (1000, 100));
    assembly.push(&short, 1000).unwrap();
    let long = f.split(&context, &parent, 1, 2, 1, (1000, 3600));
    assembly.push(&long, 1001).unwrap();
    assert!(assembly.deadline == 1100);
    for seq in [2, 3, 4] {
        assembly
            .push(
                &f.split(
                    &context,
                    &parent,
                    seq,
                    2,
                    u8::try_from(seq).unwrap(),
                    (1000, 3600),
                ),
                1001,
            )
            .unwrap();
    }
    assert!(assembly.complete(1001).is_ok());
    assert!(assembly.complete(1100).is_err());
    let mut assembly = ProofAssembly::new(context, &parent, 1000).unwrap();
    assembly.push(&long, 1000).unwrap();
    let conflict = f.split(&context, &parent, 1, 2, 99, (1000, 3600));
    assert!(assembly.push(&conflict, 1000).is_err());
    assert!(assembly.poisoned);
    assert!(assembly.complete(1000).is_err());
    assert!(assembly.push(&long, 1000).is_err());
}
#[test]
fn parent_terms_and_monotonic_time_bound_all_later_operations() {
    let f = Fixture::new();
    let parent = f.receive(&payload(5), 1000, 3600);
    let context = f.context(&parent, Direction::LtcForWow);
    assert!(ProofAssembly::new(context, &parent, 1600).is_err());
    let mut assembly = ProofAssembly::new(context, &parent, 1000).unwrap();
    let split = f.split(&context, &parent, 1, 1, 1, (1000, 3600));
    assembly.push(&split, 1001).unwrap();
    assert!(assembly.push(&split, 1000).is_err());
    assert!(assembly.complete(1000).is_err());
    assert!(assembly.push(&split, 1600).is_err());
    let parent = f.receive(&payload(7), 1000, 100);
    let context = f.context(&parent, Direction::LtcForWow);
    assert!(ProofAssembly::new(context, &parent, 1100).is_err());
}

#[test]
fn canonical_encoding_accepts_exact_total_limit_without_reallocation() {
    let mut exact = payload(7);
    if let NegotiationPayload::Accept(a) = &mut exact {
        a.lock_tx = z(&vec![1; MAX_TRANSACTION_BYTES]);
    }
    let initial_length = exact.encode().unwrap().len();
    if let NegotiationPayload::Accept(a) = &mut exact {
        // Account for the extra header byte when refund length grows past 127.
        a.refund_tx = z(&vec![
            2;
            a.refund_tx.len() + MAX_PAYLOAD_BYTES
                - initial_length
                - 1
        ]);
    }
    let bytes = exact.encode().unwrap();
    assert!(bytes.len() == MAX_PAYLOAD_BYTES);
    assert!(bytes.capacity() >= MAX_PAYLOAD_BYTES);
    assert!(NegotiationPayload::decode(&bytes).is_ok());
    if let NegotiationPayload::Accept(a) = &mut exact {
        a.refund_tx.push(2);
    }
    assert!(exact.encode().is_err());
}

#[test]
fn both_initial_kinds_refuse_semantic_expiry_and_overflow_despite_live_envelopes() {
    let f = Fixture::new();
    for (kind, direction) in [(5, Direction::LtcForWow), (12, Direction::WowForLtc)] {
        let parent = f.receive(&payload(kind), 1000, 3600);
        let context = f.context(&parent, direction);
        assert!(parent.check_binding(&context, 1599).is_ok());
        assert!(parent.expires() > 1600);
        assert!(parent.check_binding(&context, 1600).is_err());
        let mut long = payload(kind);
        match &mut long {
            NegotiationPayload::Bid(b) => b.time_valid = 86400,
            NegotiationPayload::ReverseIntent(i) => i.time_valid = 86400,
            _ => unreachable!(),
        }
        let sent = u64::MAX - 86000;
        let event = f.envelope(&long.encode().unwrap(), sent, 1);
        let parent = receive_negotiation(&event, &f.recipient, sent).unwrap();
        let mut context = f.context(&parent, direction);
        context.deadline = u64::MAX;
        assert!(parent.check_binding(&context, sent).is_err());
    }
}

#[test]
fn refused_incomplete_and_expired_checks_retain_the_clock_watermark() {
    let f = Fixture::new();
    let parent = f.receive(&payload(7), 1000, 100);
    let context = f.context(&parent, Direction::LtcForWow);
    let mut incomplete = ProofAssembly::new(context, &parent, 1000).unwrap();
    assert!(incomplete.complete(1099).is_err());
    let first = f.split(&context, &parent, 1, 2, 1, (1000, 3600));
    assert!(incomplete.push(&first, 1001).is_err());
    assert!(incomplete.chunks.iter().all(Option::is_none));
    incomplete.push(&first, 1099).unwrap();
    let mut completed = ProofAssembly::new(context, &parent, 1000).unwrap();
    for sequence in 1..=4 {
        completed
            .push(
                &f.split(&context, &parent, sequence, 2, 1, (1000, 3600)),
                1000,
            )
            .unwrap();
    }
    let old_copy = completed.complete(1001).unwrap();
    assert!(completed.complete(1100).is_err());
    assert!(completed.complete(1001).is_err());
    assert!(completed.push(&first, 1001).is_err());
    // Previously returned copies remain inert data and cannot be revoked.
    assert!(old_copy.as_bytes().len() == PROOF_BYTES);
    let mut wrong_context = ProofAssembly::new(context, &parent, 1000).unwrap();
    assert!(wrong_context.push(&parent, 1099).is_err());
    assert!(wrong_context.push(&first, 1001).is_err());
    assert!(wrong_context.chunks.iter().all(Option::is_none));
}

#[cfg(feature = "basicswap-proof-verification")]
#[path = "verified_proof_tests.rs"]
mod verified_proofs;

#[cfg(feature = "basicswap-protocol-vault")]
#[path = "protocol_vault_tests.rs"]
mod protocol_vault_tests;
