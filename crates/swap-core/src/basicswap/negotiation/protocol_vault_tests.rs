//! Actual authenticated envelope + verified stock public DLEAG constructor tests.
use crate::basicswap::tests::random_secret;
use super::*;
use crate::basicswap::{
    ltc_graph::{CsvDelay, Destination, FeeRate, Graph, SuppliedLockTransaction, Terms},
    otves_statement::{bind_statement, BoundStatement, Purpose},
    protocol_vault::{
        ImmutableSession, Network, Protector, ProtocolVault, SessionDescriptor, SignerRole,
        StoreAdapter, StoreFailure, WriterLease,
    },
    verification::{verify_negotiated_dleag, VerifiedNegotiatedDleag},
};
use bitcoin::{
    absolute, consensus::serialize, hashes::Hash, transaction::Version, Amount, OutPoint,
    ScriptBuf, Sequence, Transaction, TxIn, TxOut, Txid, Witness,
};
use k256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
use sha2::Digest;
const PUBLIC: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/basicswap-verification/public-fixture.bin"
));
struct Memory(Option<Vec<u8>>);
impl StoreAdapter for Memory {
    fn load(&mut self) -> std::result::Result<Option<Vec<u8>>, StoreFailure> {
        Ok(self.0.clone())
    }
    fn compare_replace(
        &mut self,
        writer: [u8; 32],
        expected: Option<[u8; 32]>,
        next: &[u8],
    ) -> std::result::Result<(), StoreFailure> {
        if writer != [1; 32] || self.0.as_ref().map(|b| Sha256::digest(b).into()) != expected {
            return Err(StoreFailure::Conflict);
        }
        self.0 = Some(next.to_vec());
        Ok(())
    }
}
struct Lease;
impl WriterLease for Lease {
    fn token(&self) -> [u8; 32] {
        [1; 32]
    }
    fn check(&mut self) -> std::result::Result<(), StoreFailure> {
        Ok(())
    }
    fn release(&mut self) -> std::result::Result<(), StoreFailure> {
        Ok(())
    }
}
struct Case {
    vault: ProtocolVault<Memory, Lease>,
    descriptor: SessionDescriptor,
    initial: AuthenticatedNegotiation,
    follower: AuthenticatedNegotiation,
    accept: AuthenticatedNegotiation,
    proof: VerifiedNegotiatedDleag,
    lock: SuppliedLockTransaction,
    terms: Terms,
    graph: Graph,
    #[cfg(feature = "basicswap-otves-arithmetic")]
    arithmetic_key: Zeroizing<k256::Scalar>,
}
fn case(direction: Direction, role: SignerRole) -> Case {
    let f = Fixture::new();
    let l = Fixture {
        sender: f.recipient.clone(),
        recipient: f.sender.clone(),
        route: random_secret(),
    };
    let session = ImmutableSession::new(
        [8; 32],
        [9; 32],
        Network::Mainnet,
        direction,
        role,
        [2; 28],
        public(&l.sender),
        public(&f.sender),
        xonly(&l.route),
        xonly(&f.route),
        3000,
    )
    .unwrap();
    use rand_core::SeedableRng;
    #[cfg(feature = "basicswap-otves-arithmetic")]
    use k256::elliptic_curve::PrimeField;
    let mut key_rng = rand_chacha::ChaCha20Rng::from_entropy();
    #[cfg(feature = "basicswap-otves-arithmetic")]
    let arithmetic_key = {
        let mut probe = key_rng.clone();
        let mut bytes = Zeroizing::new([0; 32]);
        loop {
            probe.fill_bytes(bytes.as_mut());
            if let Some(s) = Option::<k256::Scalar>::from(k256::Scalar::from_repr((*bytes).into()))
            {
                if !bool::from(s.is_zero()) {
                    break Zeroizing::new(s);
                }
            }
        }
    };
    let vault = ProtocolVault::create(
        Memory(None),
        Lease,
        Protector::new(Zeroizing::new([77; 32])),
        session,
        &mut key_rng,
        999,
    )
    .unwrap();
    let descriptor = vault.descriptor().unwrap();
    let external = SigningKey::from_bytes(&random_secret().to_bytes()).unwrap();
    let pk: [u8; 33] = external
        .verifying_key()
        .to_sec1_point(true)
        .as_bytes()
        .try_into()
        .unwrap();
    let (leader, follower) = if role == SignerRole::Leader {
        (*descriptor.signing_public_key(), pk)
    } else {
        (pk, *descriptor.signing_public_key())
    };
    let bid = NegotiationPayload::Bid(Bid {
        protocol_version: 7,
        offer_id: [2; 28],
        time_valid: 600,
        amount: 10_000_000,
        amount_to: 500_000_000_000,
        pkaf: follower,
        kbvf: ViewShare::from_bytes(Zeroizing::new(NON_KEY_MARKER)),
        kbsf_dleag: z(&PUBLIC[..PREFIX_BYTES]),
        dest_af: z(&[12; 20]),
        message_nets: "nostr".into(),
    });
    let initial = match direction {
        Direction::LtcForWow => f.receive(&bid, 1000, 3600),
        Direction::WowForLtc => l.receive(
            &NegotiationPayload::ReverseIntent(ReverseIntent {
                protocol_version: 7,
                offer_id: [2; 28],
                time_valid: 600,
                amount_from: 500_000_000_000,
                amount_to: 10_000_000,
                message_nets: "nostr".into(),
            }),
            1000,
            3600,
        ),
    };
    let (initial, follower_parent) = if direction == Direction::LtcForWow {
        let raw = f.envelope(&bid.encode().unwrap(), 1000, 3600);
        (
            receive_negotiation(&raw, &f.recipient, 1000).unwrap(),
            receive_negotiation(&raw, &f.recipient, 1000).unwrap(),
        )
    } else {
        let parent = f.receive(
            &NegotiationPayload::ReverseIntentAccept(ReverseIntentAccept {
                bid_id: *initial.id(),
                pkaf: follower,
                kbvf: ViewShare::from_bytes(Zeroizing::new(NON_KEY_MARKER)),
                kbsf_dleag: z(&PUBLIC[..PREFIX_BYTES]),
                dest_af: z(&[12; 20]),
            }),
            1000,
            3600,
        );
        (initial, parent)
    };
    let terms = Terms::new(
        leader,
        follower,
        10_000_000,
        CsvDelay::seconds(7200).unwrap(),
        CsvDelay::seconds(7200).unwrap(),
        FeeRate::sat_per_kvb(1013).unwrap(),
        Destination::p2wpkh([11; 20]),
        Destination::p2wpkh([12; 20]),
    )
    .unwrap();
    let tx = Transaction {
        version: Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: OutPoint::new(Txid::from_byte_array([5; 32]), 1),
            script_sig: ScriptBuf::new(),
            sequence: Sequence(0xffff_fffe),
            witness: Witness::new(),
        }],
        output: vec![
            TxOut {
                value: Amount::from_sat(1000),
                script_pubkey: Destination::p2wpkh([13; 20]).script(),
            },
            terms.lock_output(),
        ],
    };
    let lock = SuppliedLockTransaction::decode(&serialize(&tx)).unwrap();
    let graph = Graph::build(&lock, &terms).unwrap();
    let msg = graph.sighashes(&lock, &terms).unwrap()[0];
    let signature = if role == SignerRole::Leader {
        vault.fixture_refund_signature(&msg)
    } else {
        let sig: Signature = external.sign_prehash(&msg).unwrap();
        let mut v = sig.to_der().as_bytes().to_vec();
        v.push(1);
        v
    };
    let accept = l.receive(
        &NegotiationPayload::Accept(Accept {
            bid_id: *initial.id(),
            pkal: leader,
            kbvl: ViewShare::from_bytes(Zeroizing::new(NON_KEY_MARKER)),
            kbsl_dleag: z(&PUBLIC[..PREFIX_BYTES]),
            lock_tx: z(&serialize(lock.transaction())),
            lock_script: z(terms.lock_script().as_bytes()),
            refund_tx: z(&serialize(&graph.refund)),
            refund_script: z(terms.refund_script().as_bytes()),
            refund_spend_tx: z(&serialize(&graph.refund_spend)),
            leader_refund_signature: Zeroizing::new(signature),
        }),
        1000,
        3600,
    );
    let (parent, fixture, subtype) = if role == SignerRole::Follower {
        (&accept, &l, 2)
    } else {
        (&follower_parent, &f, 1)
    };
    let context = ExpectedContext {
        scope: [9; 32],
        direction,
        offer_id: [2; 28],
        bid_id: *initial.id(),
        expected_sender: public(&fixture.sender),
        expected_recipient: public(&fixture.recipient),
        expected_route_signer: xonly(&fixture.route),
        deadline: 3000,
    };
    let mut assembly = ProofAssembly::new(context, parent, 1000).unwrap();
    for index in [3, 1, 0, 2] {
        let offset = PREFIX_BYTES + CHUNK_LENGTHS[..index].iter().sum::<usize>();
        let split = fixture.receive(
            &NegotiationPayload::Split(Split {
                bid_id: *initial.id(),
                subtype,
                sequence: index as u64 + 1,
                parent_id: *parent.id(),
                dleag: z(&PUBLIC[offset..offset + CHUNK_LENGTHS[index]]),
            }),
            1000,
            120,
        );
        assembly.push(&split, 1000).unwrap();
    }
    let proof = verify_negotiated_dleag(&mut assembly, parent, 1001).unwrap();
    Case {
        vault,
        descriptor,
        initial,
        follower: follower_parent,
        accept,
        proof,
        lock,
        terms,
        graph,
        #[cfg(feature = "basicswap-otves-arithmetic")]
        arithmetic_key,
    }
}
fn bind(c: &Case) -> Result<BoundStatement> {
    bind_statement(
        &c.descriptor,
        &c.initial,
        &c.follower,
        &c.accept,
        &c.proof,
        &c.lock,
        &c.terms,
        &c.graph,
        1002,
    )
}
#[test]
fn both_roles_and_directions_derive_exact_b2_fields_and_reserve_committed_key() {
    for direction in [Direction::LtcForWow, Direction::WowForLtc] {
        for role in [SignerRole::Leader, SignerRole::Follower] {
            let mut c = case(direction, role);
            let statement = bind(&c).unwrap();
            // Each side has its own real outer event signer. Collapsing or
            // swapping route identities must fail before statement production.
            for mode in 0..3 {
                let mut wrong = c.descriptor.clone();
                match mode {
                    0 => wrong.session.leader_route = wrong.session.follower_route,
                    1 => wrong.session.follower_route = wrong.session.leader_route,
                    _ => std::mem::swap(
                        &mut wrong.session.leader_route,
                        &mut wrong.session.follower_route,
                    ),
                }
                assert_ne!(wrong.session.digest(), c.descriptor.session.digest());
                assert!(bind_statement(
                    &wrong,
                    &c.initial,
                    &c.follower,
                    &c.accept,
                    &c.proof,
                    &c.lock,
                    &c.terms,
                    &c.graph,
                    1002,
                )
                .is_err());
            }
            let bytes = statement.as_bytes();
            let domain = b"Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/statement/v2\0";
            assert!(bytes.starts_with(domain));
            let mut n = domain.len();
            let mut take = |length| {
                let slice = &bytes[n..n + length];
                n += length;
                slice
            };
            assert_eq!(take(4), 7u32.to_be_bytes());
            assert_eq!(
                take(1),
                [if direction == Direction::LtcForWow {
                    1
                } else {
                    2
                }]
            );
            assert_eq!(take(1), [if role == SignerRole::Leader { 1 } else { 2 }]);
            assert_eq!(take(1), [if role == SignerRole::Follower { 1 } else { 2 }]);
            assert_eq!(take(32), [9; 32]);
            assert_eq!(take(28), [2; 28]);
            assert_eq!(take(28), c.initial.id());
            assert_eq!(take(28), c.accept.id());
            assert_eq!(take(33), c.descriptor.session.leader_messaging);
            assert_eq!(take(33), c.descriptor.session.follower_messaging);
            assert_ne!(
                c.descriptor.session.leader_route,
                c.descriptor.session.follower_route
            );
            assert_eq!(take(32), c.descriptor.session.leader_route);
            assert_eq!(take(32), c.descriptor.session.follower_route);
            assert_eq!(take(8), 1120u64.to_be_bytes());
            assert_eq!(take(33), c.descriptor.signing_public_key());
            assert_eq!(take(33), c.proof.encryption_public_key());
            let hashes = c.graph.sighashes(&c.lock, &c.terms).unwrap();
            assert_eq!(
                take(32),
                hashes[if role == SignerRole::Follower { 1 } else { 3 }]
            );
            let graph_digest = take(32);
            let mut expected = Sha256::new();
            expected.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/graph/v1\0");
            for bytes in [
                serialize(c.lock.transaction()),
                serialize(&c.graph.refund),
                serialize(&c.graph.refund_spend),
                serialize(&c.graph.swipe),
                serialize(&c.graph.claim),
                c.terms.lock_script().into_bytes(),
                c.terms.refund_script().into_bytes(),
            ] {
                expected.update(u32::try_from(bytes.len()).unwrap().to_be_bytes());
                expected.update(bytes);
            }
            let expected: [u8; 32] = expected.finalize().into();
            assert_eq!(graph_digest, expected);
            assert_eq!(n, bytes.len());
            assert_eq!(statement.deadline(), 1120);
            let reservation = c
                .vault
                .reserve_operation(statement.purpose(), &statement, &mut OsRng, 1002)
                .unwrap();
            assert_eq!(reservation.snapshot().statement_digest, statement.digest());
        }
    }
}
#[test]
fn every_graph_member_and_wrong_authenticated_parent_refuse_substitution() {
    let mut c = case(Direction::LtcForWow, SignerRole::Follower);
    let original = bind(&c).unwrap();
    for index in 0..4 {
        let mut graph = c.graph.clone();
        let tx = match index {
            0 => &mut graph.refund,
            1 => &mut graph.refund_spend,
            2 => &mut graph.swipe,
            _ => &mut graph.claim,
        };
        tx.output[0].value = Amount::from_sat(tx.output[0].value.to_sat() - 1);
        assert!(bind_statement(
            &c.descriptor,
            &c.initial,
            &c.follower,
            &c.accept,
            &c.proof,
            &c.lock,
            &c.terms,
            &graph,
            1002
        )
        .is_err());
    }
    let mut tx = c.lock.transaction().clone();
    tx.input[0].previous_output.vout += 1;
    let other = SuppliedLockTransaction::decode(&serialize(&tx)).unwrap();
    let other_graph = Graph::build(&other, &c.terms).unwrap();
    assert!(bind_statement(
        &c.descriptor,
        &c.initial,
        &c.follower,
        &c.accept,
        &c.proof,
        &other,
        &c.terms,
        &other_graph,
        1002
    )
    .is_err());
    let other = case(Direction::LtcForWow, SignerRole::Follower);
    assert!(bind_statement(
        &c.descriptor,
        &c.initial,
        &c.follower,
        &other.accept,
        &other.proof,
        &c.lock,
        &c.terms,
        &c.graph,
        1002
    )
    .is_err());
    assert!(bind_statement(
        &c.descriptor,
        &c.initial,
        &c.follower,
        &c.accept,
        &other.proof,
        &c.lock,
        &c.terms,
        &c.graph,
        1002
    )
    .is_err());
    for index in 0..8 {
        let mut d = c.descriptor.clone();
        match index {
            0 => d.session.scope[0] ^= 1,
            1 => d.session.offer_id[0] ^= 1,
            2 => d.session.direction = Direction::WowForLtc,
            3 => d.session.role = SignerRole::Leader,
            4 => d.session.leader_route[0] ^= 1,
            7 => d.session.follower_route[0] ^= 1,
            5 => d.session.deadline -= 1,
            _ => d.signing_public_key[5] ^= 1,
        };
        assert!(bind_statement(
            &d,
            &c.initial,
            &c.follower,
            &c.accept,
            &c.proof,
            &c.lock,
            &c.terms,
            &c.graph,
            1002
        )
        .is_err());
    }
    assert!(bind_statement(
        &c.descriptor,
        &c.initial,
        &c.follower,
        &c.accept,
        &c.proof,
        &c.lock,
        &c.terms,
        &c.graph,
        1120
    )
    .is_err());
    assert!(c
        .vault
        .reserve_operation(Purpose::LockSpendAdaptor, &original, &mut OsRng, 1002)
        .is_err());
}

#[test]
fn authenticated_statement_watermark_refuses_backward_reservation_and_poisons() {
    for direction in [Direction::LtcForWow, Direction::WowForLtc] {
        for role in [SignerRole::Leader, SignerRole::Follower] {
            let mut c = case(direction, role);
            let statement = bind(&c).unwrap(); // Verified proof checked at 1001, bound at 1002.
            assert!(c
                .vault
                .reserve_operation(statement.purpose(), &statement, &mut OsRng, 1001)
                .is_err());
            assert!(c.vault.descriptor().is_err());
            // A later timestamp cannot revive the refused author handle.
            assert!(c
                .vault
                .reserve_operation(statement.purpose(), &statement, &mut OsRng, 1002)
                .is_err());
        }
    }
}

#[cfg(feature = "basicswap-otves-arithmetic")]
#[test]
fn synthetic_arithmetic_uses_actual_b2_authenticated_both_roles_and_directions() {
    for direction in [Direction::LtcForWow, Direction::WowForLtc] {
        for role in [SignerRole::Leader, SignerRole::Follower] {
            let c = case(direction, role);
            let statement = bind(&c).unwrap();
            assert_eq!(statement.as_bytes().len(), 448);
            assert!(crate::basicswap::otves_arithmetic::authenticated_fixture(
                &statement,
                *c.arithmetic_key
            ));
            let later = bind_statement(
                &c.descriptor,
                &c.initial,
                &c.follower,
                &c.accept,
                &c.proof,
                &c.lock,
                &c.terms,
                &c.graph,
                1003,
            )
            .unwrap();
            assert_eq!(statement.digest(), later.digest());
            assert!(crate::basicswap::otves_arithmetic::authenticated_fixture(
                &later,
                *c.arithmetic_key
            ));
        }
    }
}
