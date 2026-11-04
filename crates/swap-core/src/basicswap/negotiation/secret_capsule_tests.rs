//! Reuse real encrypted envelopes and the exact public DLEAG verification path.
use crate::basicswap::tests::random_secret;
use k256::elliptic_curve::scalar::IsHigh;
use super::*;
use crate::basicswap::{
    ltc_graph::{CsvDelay, Destination, FeeRate, Graph, SuppliedLockTransaction, Terms},
    secret_capsule::{
        ClosedSecretProducer, FollowerContext, PreparedFollower, ProtocolSecretProducer,
    },
};
use bitcoin::{
    absolute, consensus::serialize, hashes::Hash, transaction::Version, Amount, OutPoint,
    ScriptBuf, Sequence, Transaction, TxIn, TxOut, Txid, Witness,
};
use k256::ecdsa::{
    signature::hazmat::{PrehashSigner, PrehashVerifier},
    Signature, SigningKey, VerifyingKey,
};

fn context(f: &Fixture) -> FollowerContext {
    FollowerContext {
        scope: [9; 32],
        offer_id: [2; 28],
        leader_messaging_key: public(&f.sender),
        follower_messaging_key: public(&f.recipient),
        route_signer: xonly(&f.route),
        deadline: 3000,
    }
}
fn entropy() -> Zeroizing<[u8; 32]> {
    let mut e = Zeroizing::new([0; 32]);
    OsRng.fill_bytes(e.as_mut());
    e
}
fn graph(leader: [u8; 33], follower: [u8; 33]) -> (Terms, SuppliedLockTransaction, Graph) {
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
    let g = Graph::build(&lock, &terms).unwrap();
    (terms, lock, g)
}
fn accept(
    terms: &Terms,
    lock: &SuppliedLockTransaction,
    g: &Graph,
    signature: Vec<u8>,
    proof: &[u8],
) -> NegotiationPayload {
    NegotiationPayload::Accept(Accept {
        bid_id: [1; 28],
        pkal: *terms.leader_key(),
        kbvl: ViewShare::from_bytes(Zeroizing::new(NON_KEY_MARKER)),
        kbsl_dleag: z(&proof[..PREFIX_BYTES]),
        lock_tx: z(&serialize(lock.transaction())),
        lock_script: z(terms.lock_script().as_bytes()),
        refund_tx: z(&serialize(&g.refund)),
        refund_script: z(terms.refund_script().as_bytes()),
        refund_spend_tx: z(&serialize(&g.refund_spend)),
        leader_refund_signature: Zeroizing::new(signature),
    })
}
fn proof_for(
    f: &Fixture,
    parent: &AuthenticatedNegotiation,
    proof: &[u8],
    ttl: u32,
) -> crate::basicswap::verification::VerifiedNegotiatedDleag {
    let mut c = f.context(parent, Direction::LtcForWow);
    if let NegotiationPayload::Accept(accept) = parent.payload() {
        c.bid_id = accept.bid_id;
    }
    let mut a = ProofAssembly::new(c, parent, 1000).unwrap();
    for index in [3, 0, 2, 1] {
        let offset = PREFIX_BYTES + CHUNK_LENGTHS[..index].iter().sum::<usize>();
        let split = f.receive(
            &NegotiationPayload::Split(Split {
                bid_id: c.bid_id,
                parent_id: *parent.id(),
                sequence: index as u64 + 1,
                subtype: 2,
                dleag: z(&proof[offset..offset + CHUNK_LENGTHS[index]]),
            }),
            1000,
            ttl,
        );
        a.push(&split, 1000).unwrap();
    }
    verify_negotiated_dleag(&mut a, parent, 1001).unwrap()
}
struct Case {
    f: Fixture,
    p: PreparedFollower,
    t: Terms,
    l: SuppliedLockTransaction,
    g: Graph,
    parent: AuthenticatedNegotiation,
    leader: crate::basicswap::verification::VerifiedNegotiatedDleag,
}
fn case() -> Case {
    let f = Fixture::new();
    let p = PreparedFollower::new(entropy(), context(&f), 1000).unwrap();
    let k = SigningKey::from_bytes(&random_secret().to_bytes()).unwrap();
    let leader = k
        .verifying_key()
        .to_sec1_point(true)
        .as_bytes()
        .try_into()
        .unwrap();
    let (t, l, g) = graph(leader, p.signing_public_key());
    let sig: Signature = k.sign_prehash(&g.sighashes(&l, &t).unwrap()[0]).unwrap();
    let mut sig = sig.to_der().as_bytes().to_vec();
    sig.push(1);
    let parent = f.receive(&accept(&t, &l, &g, sig, &PUBLIC[..PROOF_BYTES]), 1000, 3600);
    let leader = proof_for(&f, &parent, &PUBLIC[..PROOF_BYTES], 100);
    Case {
        f,
        p,
        t,
        l,
        g,
        parent,
        leader,
    }
}
#[test]
fn prepared_key_is_pre_bid_domain_bound_and_zero_entropy_refuses() {
    let f = Fixture::new();
    let e = entropy();
    let c = context(&f);
    let a = PreparedFollower::new(Zeroizing::new(*e), c, 1000).unwrap();
    let b = PreparedFollower::new(Zeroizing::new(*e), c, 1000).unwrap();
    assert_eq!(a.signing_public_key(), b.signing_public_key()); // No claim of cross-handle nonce ledger.
    for n in 0..5 {
        let mut c = c;
        match n {
            0 => c.scope[0] ^= 1,
            1 => c.offer_id[0] ^= 1,
            2 => c.deadline += 1,
            3 => std::mem::swap(&mut c.leader_messaging_key, &mut c.follower_messaging_key),
            _ => c.route_signer = xonly(&random_secret()),
        };
        assert_ne!(
            a.signing_public_key(),
            PreparedFollower::new(Zeroizing::new(*e), c, 1000)
                .unwrap()
                .signing_public_key()
        );
    }
    assert!(PreparedFollower::new(Zeroizing::new([0; 32]), c, 1000).is_err());
    assert!(PreparedFollower::new(entropy(), c, c.deadline).is_err());
}
#[test]
fn authentic_accept_yields_one_canonical_signature_and_no_product_adaptor() {
    let c = case();
    let hashes = c.g.sighashes(&c.l, &c.t).unwrap();
    let follower = *c.t.follower_key();
    let mut capsule =
        c.p.bind_accepted_bid([1; 28], &c.parent, &c.leader, &c.l, &c.t, &c.g, 1001)
            .unwrap();
    let signed = capsule.sign_once(1002).unwrap();
    let bytes = signed.signature();
    assert_eq!(bytes.last(), Some(&1));
    let sig = Signature::from_der(&bytes[..bytes.len() - 1]).unwrap();
    assert!(!bool::from(sig.s().is_high()));
    VerifyingKey::from_sec1_bytes(&follower)
        .unwrap()
        .verify_prehash(&hashes[0], &sig)
        .unwrap();
    assert!(capsule.sign_once(1002).is_err());
    assert!(signed.encode_msg3(&[0; 196], 1002).is_err());
    let mut closed = ClosedSecretProducer;
    assert!(closed.prove_dleag().is_err());
    assert!(closed.sign_refund_adaptor().is_err());
}
#[test]
fn split_expiry_and_clock_refusals_consume_the_signing_attempt() {
    for now in [1000, 1100] {
        let c = case();
        assert_eq!(c.leader.valid_until(), 1100);
        let mut capsule =
            c.p.bind_accepted_bid([1; 28], &c.parent, &c.leader, &c.l, &c.t, &c.g, 1001)
                .unwrap();
        assert!(capsule.sign_once(now).is_err());
        assert!(capsule.sign_once(1002).is_err());
    }
    let c = case();
    assert!(c
        .p
        .bind_accepted_bid([1; 28], &c.parent, &c.leader, &c.l, &c.t, &c.g, 1100)
        .is_err());
}
#[test]
fn foreign_graph_key_bid_peer_and_role_never_rebind_prepared_key() {
    for n in 0..7 {
        let mut c = case();
        match n {
            0 => {
                c.g.refund.output[0].value =
                    Amount::from_sat(c.g.refund.output[0].value.to_sat() + 1)
            }
            1 => {
                let other = case();
                c.t = other.t;
                c.l = other.l;
                c.g = other.g;
            }
            2..=4 => {
                let signature = match c.parent.payload() {
                    NegotiationPayload::Accept(a) => a.leader_refund_signature.to_vec(),
                    _ => unreachable!(),
                };
                let mut payload = accept(&c.t, &c.l, &c.g, signature, &PUBLIC[..PROOF_BYTES]);
                if let NegotiationPayload::Accept(a) = &mut payload {
                    match n {
                        2 => a.bid_id = [8; 28],
                        3 => a.lock_tx[0] ^= 1,
                        _ => a.leader_refund_signature = vec![1].into(),
                    }
                }
                c.parent = c.f.receive(&payload, 1000, 3600);
                c.leader = proof_for(&c.f, &c.parent, &PUBLIC[..PROOF_BYTES], 100);
            }
            5 => c.parent = Fixture::new().receive(&public_parent(7), 1000, 3600),
            _ => {
                let p = c.f.receive(&public_parent(5), 1000, 3600);
                let (_, mut a) = assembled(&c.f, &p, Direction::LtcForWow, 100);
                c.leader = verify_negotiated_dleag(&mut a, &p, 1001).unwrap();
            }
        }
        assert!(c
            .p
            .bind_accepted_bid([1; 28], &c.parent, &c.leader, &c.l, &c.t, &c.g, 1001)
            .is_err());
    }
}

/// Explicit reference lane only: requires the pinned local fork, never downloads it.
/// Synthetic entropy crosses only child stdin, never argv, files or output.
#[test]
#[ignore = "requires pinned BasicSwap Python fork; run explicit actual-stock lane"]
fn actual_stock_handler_accepts_capsule_msg3_and_rejects_changed_signature() {
    use serde_json::{json, Value};
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let python = std::env::var_os("SMIRK_CAPSULE_REFERENCE_PYTHON")
        .expect("pinned reference Python required");
    let reference =
        std::env::var_os("SMIRK_CAPSULE_REFERENCE").expect("pinned reference source required");
    let e = entropy();
    let invoke = |request: Value, expected: bool| -> Value {
        let mut child = Command::new(&python)
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/secret_capsule_reference.py"
            ))
            .arg(&reference)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("reference child unavailable");
        {
            let mut input = child.stdin.take().unwrap();
            input.write_all(e.as_ref()).unwrap();
            input
                .write_all(&serde_json::to_vec(&request).unwrap())
                .unwrap();
        }
        let out = child.wait_with_output().expect("reference child failed");
        assert_eq!(
            out.status.success(),
            expected,
            "stock reference outcome differs"
        );
        assert!(out.stdout.len() <= 110_000, "reference public output bound");
        if expected {
            serde_json::from_slice(&out.stdout).expect("reference public JSON required")
        } else {
            Value::Null
        }
    };
    let keys = invoke(json!({"operation":"keys"}), true);
    let proof = hex::decode(keys["proof"].as_str().unwrap()).unwrap();
    let leader = hex::decode(keys["leader"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let f = Fixture::new();
    let c = context(&f);
    let p = PreparedFollower::new(Zeroizing::new(*e), c, 1000).unwrap();
    let (t, l, g) = graph(leader, p.signing_public_key());
    let mut request = json!({"operation":"material","context":{
        "scope":hex::encode(c.scope),"offer_id":hex::encode(c.offer_id),
        "leader_messaging_key":hex::encode(c.leader_messaging_key),"follower_messaging_key":hex::encode(c.follower_messaging_key),
        "route_signer":hex::encode(c.route_signer),"deadline":c.deadline},
        "follower":hex::encode(p.signing_public_key()),"amount":10_000_000,
        "lock":hex::encode(serialize(l.transaction())),"lock_script":hex::encode(t.lock_script()),
        "refund":hex::encode(serialize(&g.refund)),"refund_script":hex::encode(t.refund_script()),
        "refund_spend":hex::encode(serialize(&g.refund_spend))});
    let material = invoke(request.clone(), true);
    let leader_sig = hex::decode(material["leader_signature"].as_str().unwrap()).unwrap();
    let adaptor = hex::decode(material["adaptor"].as_str().unwrap()).unwrap();
    let parent = f.receive(&accept(&t, &l, &g, leader_sig, &proof), 1000, 3600);
    let leader = proof_for(&f, &parent, &proof, 100);
    let mut capsule = p
        .bind_accepted_bid([1; 28], &parent, &leader, &l, &t, &g, 1001)
        .unwrap();
    let signed = capsule.sign_once(1002).unwrap();
    let msg3 = signed.encode_msg3(&adaptor, 1003).unwrap();
    request["operation"] = json!("handler");
    request["msg3"] = json!(hex::encode(&msg3));
    let result = invoke(request.clone(), true);
    assert_eq!(result["handler_accepted"], true);
    assert_eq!(result["wallet_calls"], false);
    assert_eq!(result["dispatched_actions"], false);
    let mut bad = msg3;
    *bad.last_mut().unwrap() ^= 1;
    request["msg3"] = json!(hex::encode(bad));
    invoke(request, false);
}
