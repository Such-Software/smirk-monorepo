//! Learning the maker's Monero key share `s_a` from the redeem transaction
//! (BTC-76 to BTC-79, XMR-52 to XMR-54).
//!
//! Every witness byte is counterparty-controlled or server-controlled
//! (BTC-78): the identifier does not commit to the witness. Nothing is
//! derived from a witness except the one signature that verifies for the
//! taker's key on the locally built redeem digest, and a wrong signature is
//! made harmless by the checks of XMR-52 and XMR-54.

use crate::{
    bitcoin::{
        graph::{GraphError, TransactionGraph, TxKind},
        tx::{Transaction, TxDecodeError},
    },
    crypto::{
        adaptor::{self, AdaptorError, EncryptedSignature},
        ecdsa::{self, Signature},
    },
    keys::{KeyError, MakerSpendShare, MoneroPublicShare, SecpPublicKey},
};

/// How many leading witness items are examined (BTC-76 step 2, BTC-77).
const SIGNATURE_ITEMS: usize = 2;

/// A failure to extract `s_a` from one candidate transaction. It never
/// blocks the cancel and refund path (BTC-79): the caller tries another
/// source and decides between redeem and cancel on the lock outpoint.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum ExtractError {
    /// BTC-78: the raw bytes are not a transaction.
    #[error(transparent)]
    Decode(#[from] TxDecodeError),
    /// BTC-31: the graph has no redeem template (cannot happen for a built graph).
    #[error(transparent)]
    Graph(#[from] GraphError),
    /// BTC-76 step 1, BTC-77: the candidate's identifier is not the redeem identifier.
    #[error("refused (BTC-76, BTC-77): candidate is not the redeem transaction of this swap")]
    WrongTransaction,
    /// BTC-77: the redeem transaction has exactly one input.
    #[error("refused (BTC-77): candidate does not have exactly one input")]
    NotOneInput,
    /// BTC-76 step 2: no witness item among the first two verifies for the taker's key.
    #[error("refused (BTC-76, XMR-53): no witness signature verifies for the taker key on the redeem digest")]
    NoTakerSignature,
    /// XMR-52, BTC-76 steps 3 and 4: the decryption key could not be recovered.
    #[error(transparent)]
    Recovery(#[from] AdaptorError),
    /// XMR-54, BTC-76 step 5: the recovered scalar is not the maker's Monero key share.
    #[error(transparent)]
    Share(#[from] KeyError),
}

/// Finds, among the first two witness items, a signature that verifies for
/// `key` on `digest` (BTC-76 step 2, BTC-77, XMR-53).
///
/// The signature may sit at index 0 or 1 and may have either `s` parity.
/// The other item need not parse. An empty or one-byte item is a failed
/// candidate, never an out-of-bounds access. The sighash byte is stripped
/// without being interpreted: the signature either verifies on the
/// `SIGHASH_ALL` digest or it does not.
///
/// SPEC-GAP(XMR-53): XMR-53 asks for a witness of exactly three items while
/// BTC-77 asks for robustness to altered witnesses. This looks at up to two
/// leading items whatever the item count. See QUESTIONS.md.
#[must_use]
pub fn find_signature_for_key(
    witness: &[Vec<u8>],
    key: &SecpPublicKey,
    digest: &[u8; 32],
) -> Option<Signature> {
    witness.iter().take(SIGNATURE_ITEMS).find_map(|item| {
        let (_sighash_byte, der) = item.split_last()?;
        let signature = Signature::from_der(der)?;
        ecdsa::verify(key, digest, &signature).then_some(signature)
    })
}

/// Extracts the maker's Monero key share from a candidate redeem
/// transaction (BTC-76, XMR-79).
///
/// Steps: the candidate must have the redeem identifier computed at setup
/// and exactly one input; one of its first two witness items must verify
/// for `B` on the redeem digest; recovery against the taker's own stored
/// adaptor signature must yield `y` with `y * G_P = S_a^P` (XMR-52); the
/// converted scalar must satisfy `s_a * G_Q = S_a^Q` (XMR-54).
///
/// An unconfirmed redeem is sufficient (BTC-76, FSM-84).
pub fn extract_maker_share(
    candidate: &Transaction,
    graph: &TransactionGraph,
    redeem_encsig: &EncryptedSignature,
    maker_share_secp: &SecpPublicKey,
    maker_share_ed25519: &MoneroPublicShare,
) -> Result<MakerSpendShare, ExtractError> {
    let redeem = graph.template(TxKind::Redeem)?;
    if candidate.txid() != redeem.txid() {
        return Err(ExtractError::WrongTransaction);
    }
    let [input] = candidate.inputs.as_slice() else {
        return Err(ExtractError::NotOneInput);
    };
    let signature =
        find_signature_for_key(&input.witness, graph.shared().taker_key(), redeem.digest())
            .ok_or(ExtractError::NoTakerSignature)?;
    let recovered = adaptor::recover_decryption_key(maker_share_secp, &signature, redeem_encsig)?;
    Ok(MakerSpendShare::from_recovered_secp(
        &recovered,
        maker_share_ed25519,
    )?)
}

/// As [`extract_maker_share`], from raw transaction bytes as returned by a
/// chain data source (BTC-76 step 1, BTC-78).
pub fn extract_maker_share_from_raw(
    raw: &[u8],
    graph: &TransactionGraph,
    redeem_encsig: &EncryptedSignature,
    maker_share_secp: &SecpPublicKey,
    maker_share_ed25519: &MoneroPublicShare,
) -> Result<MakerSpendShare, ExtractError> {
    let candidate = Transaction::deserialize(raw)?;
    extract_maker_share(
        &candidate,
        graph,
        redeem_encsig,
        maker_share_secp,
        maker_share_ed25519,
    )
}

#[cfg(test)]
mod tests {
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};

    use super::*;
    use crate::{
        bitcoin::graph::tests::{params, parties, Parties},
        params::SwapNetwork,
    };

    struct Redeemed {
        parties: Parties,
        graph: TransactionGraph,
        encsig: EncryptedSignature,
        signed: Transaction,
    }

    /// A swap in which the maker has decrypted the taker's adaptor signature
    /// and completed the redeem transaction.
    fn redeemed(seed: u8) -> Redeemed {
        let parties = parties(seed);
        let graph = TransactionGraph::build(&params(&parties, SwapNetwork::Mainnet, 2_000_000, 0))
            .expect("valid");
        let encsig = graph
            .encrypted_sign_redeem(&parties.taker_key, &parties.maker_share.public_secp())
            .expect("signs");
        let taker_signature = adaptor::decrypt(&parties.maker_share, &encsig);
        let maker_signature = graph
            .sign_any(TxKind::Redeem, &parties.maker_key)
            .expect("exists");
        let signed = graph
            .complete(TxKind::Redeem, &taker_signature, &maker_signature)
            .expect("valid");
        Redeemed {
            parties,
            graph,
            encsig,
            signed,
        }
    }

    fn extract(r: &Redeemed, candidate: &Transaction) -> Result<MakerSpendShare, ExtractError> {
        extract_maker_share(
            candidate,
            &r.graph,
            &r.encsig,
            &r.parties.maker_share.public_secp(),
            &r.parties.maker_share.public_ed25519(),
        )
    }

    fn flip_s(item: &[u8]) -> Vec<u8> {
        let (sighash, der) = item.split_last().expect("non-empty");
        let signature = Signature::from_der(der).expect("DER");
        let mut flipped = signature.inner().clone();
        flipped.s = -flipped.s;
        let mut out = Signature::from_inner(flipped).to_der();
        out.push(*sighash);
        out
    }

    #[test]
    fn extracts_the_maker_share_from_the_redeem_witness() {
        let r = redeemed(1);
        let share = extract(&r, &r.signed).expect("extracts");
        assert_eq!(*share.to_le_bytes(), *r.parties.maker_share.to_le_bytes());
        // BTC-76 step 1: the same from raw bytes.
        let from_raw = extract_maker_share_from_raw(
            &r.signed.serialize(),
            &r.graph,
            &r.encsig,
            &r.parties.maker_share.public_secp(),
            &r.parties.maker_share.public_ed25519(),
        )
        .expect("extracts");
        assert_eq!(*from_raw.to_le_bytes(), *share.to_le_bytes());
    }

    #[test]
    fn tolerates_everything_the_maker_or_a_server_controls() {
        // BTC-77, BTC-78.
        let r = redeemed(2);
        let expected = *r.parties.maker_share.to_le_bytes();
        let witness = r.signed.inputs[0].witness.clone();
        let with = |items: Vec<Vec<u8>>| {
            let mut tx = r.signed.clone();
            tx.inputs[0].witness = items;
            tx
        };

        // Either order of the two signatures.
        let swapped = with(vec![
            witness[1].clone(),
            witness[0].clone(),
            witness[2].clone(),
        ]);
        assert_eq!(
            *extract(&r, &swapped).expect("index 1").to_le_bytes(),
            expected
        );
        // Either parity of the taker-key signature.
        let high = with(vec![
            flip_s(&witness[0]),
            witness[1].clone(),
            witness[2].clone(),
        ]);
        assert_eq!(*extract(&r, &high).expect("high s").to_le_bytes(), expected);
        // The maker's own item may be garbage, empty, one byte, or carry another sighash byte.
        for junk in [vec![], vec![0x01], vec![0xff; 73], {
            let mut other = witness[1].clone();
            *other.last_mut().expect("non-empty") = 0x83;
            other
        }] {
            let tx = with(vec![witness[0].clone(), junk.clone(), witness[2].clone()]);
            assert_eq!(
                *extract(&r, &tx)
                    .expect("other item is ignored")
                    .to_le_bytes(),
                expected
            );
            let tx = with(vec![junk, witness[0].clone(), witness[2].clone()]);
            assert_eq!(
                *extract(&r, &tx)
                    .expect("other item is ignored")
                    .to_le_bytes(),
                expected
            );
        }
        // A different sighash byte on the taker-key signature is not interpreted.
        let mut odd = witness[0].clone();
        *odd.last_mut().expect("non-empty") = 0x00;
        let tx = with(vec![odd, witness[1].clone(), witness[2].clone()]);
        assert_eq!(
            *extract(&r, &tx).expect("byte is stripped").to_le_bytes(),
            expected
        );
        // A truncated or extended stack still yields the signature when it is among the first two.
        assert!(extract(&r, &with(vec![witness[0].clone()])).is_ok());
        let mut long = witness.clone();
        long.push(vec![1, 2, 3]);
        assert!(extract(&r, &with(long)).is_ok());
    }

    #[test]
    fn failed_candidates_are_errors_not_crashes() {
        // BTC-77, BTC-79.
        let r = redeemed(3);
        let witness = r.signed.inputs[0].witness.clone();
        let with = |items: Vec<Vec<u8>>| {
            let mut tx = r.signed.clone();
            tx.inputs[0].witness = items;
            tx
        };
        // A stripped witness has the right identifier and nothing to extract.
        assert_eq!(
            extract(&r, &with(vec![])).unwrap_err(),
            ExtractError::NoTakerSignature
        );
        assert_eq!(
            extract(&r, &with(vec![vec![], vec![]])).unwrap_err(),
            ExtractError::NoTakerSignature
        );
        assert_eq!(
            extract(&r, &with(vec![vec![0x30], vec![0x01]])).unwrap_err(),
            ExtractError::NoTakerSignature
        );
        // Only the maker's signature present.
        assert_eq!(
            extract(&r, &with(vec![witness[1].clone(), witness[2].clone()])).unwrap_err(),
            ExtractError::NoTakerSignature
        );
        // The taker-key signature beyond the first two items is not looked at.
        assert_eq!(
            extract(&r, &with(vec![vec![], vec![], witness[0].clone()])).unwrap_err(),
            ExtractError::NoTakerSignature
        );

        // A different transaction is rejected by identifier.
        let mut other = r.signed.clone();
        other.outputs[0].value -= 1;
        assert_eq!(
            extract(&r, &other).unwrap_err(),
            ExtractError::WrongTransaction
        );
        let cancel_taker = r
            .graph
            .sign(TxKind::Cancel, &r.parties.taker_key)
            .expect("exists");
        let cancel_maker = r
            .graph
            .sign(TxKind::Cancel, &r.parties.maker_key)
            .expect("exists");
        let cancel = r
            .graph
            .complete(TxKind::Cancel, &cancel_taker, &cancel_maker)
            .expect("valid");
        assert_eq!(
            extract(&r, &cancel).unwrap_err(),
            ExtractError::WrongTransaction
        );

        // Raw garbage.
        assert!(matches!(
            extract_maker_share_from_raw(
                &[0xde, 0xad],
                &r.graph,
                &r.encsig,
                &r.parties.maker_share.public_secp(),
                &r.parties.maker_share.public_ed25519()
            )
            .unwrap_err(),
            ExtractError::Decode(_)
        ));
    }

    #[test]
    fn a_valid_signature_that_is_not_the_decrypted_one_reveals_nothing() {
        // XMR-52 step 1, BTC-78: a plain signature by the taker key on the redeem digest
        // (which only the taker could make) verifies but has another R_x.
        let r = redeemed(4);
        let witness = r.signed.inputs[0].witness.clone();
        let mut plain = r
            .graph
            .sign_any(TxKind::Redeem, &r.parties.taker_key)
            .expect("exists")
            .to_der();
        plain.push(0x01);
        let mut tx = r.signed.clone();
        tx.inputs[0].witness = vec![plain, witness[1].clone(), witness[2].clone()];
        assert_eq!(
            extract(&r, &tx).unwrap_err(),
            ExtractError::Recovery(AdaptorError::UnrelatedSignature)
        );
    }

    #[test]
    fn recovery_is_checked_against_both_stored_shares() {
        let r = redeemed(5);
        let other = parties(50);
        // XMR-52: wrong secp256k1 share.
        assert_eq!(
            extract_maker_share(
                &r.signed,
                &r.graph,
                &r.encsig,
                &other.maker_share.public_secp(),
                &r.parties.maker_share.public_ed25519()
            )
            .unwrap_err(),
            ExtractError::Recovery(AdaptorError::RecoveryFailed)
        );
        // XMR-54: the secp256k1 side matches but the stored Monero share is another key.
        assert_eq!(
            extract_maker_share(
                &r.signed,
                &r.graph,
                &r.encsig,
                &r.parties.maker_share.public_secp(),
                &other.maker_share.public_ed25519()
            )
            .unwrap_err(),
            ExtractError::Share(KeyError::MakerShareMismatch)
        );
        // XMR-55: a different adaptor signature than the one released cannot recover.
        let other_encsig = adaptor::encrypted_sign(
            &other.taker_key,
            &r.parties.maker_share.public_secp(),
            r.graph.template(TxKind::Redeem).expect("exists").digest(),
        );
        // The graph itself refuses to produce one with a key that is not the swap's.
        assert_eq!(
            r.graph
                .encrypted_sign_redeem(&other.taker_key, &r.parties.maker_share.public_secp())
                .unwrap_err(),
            GraphError::Adaptor(AdaptorError::VerificationFailed)
        );
        assert!(matches!(
            extract_maker_share(
                &r.signed,
                &r.graph,
                &other_encsig,
                &r.parties.maker_share.public_secp(),
                &r.parties.maker_share.public_ed25519()
            )
            .unwrap_err(),
            ExtractError::Recovery(_)
        ));
    }

    #[test]
    fn random_witnesses_never_panic() {
        let r = redeemed(6);
        let mut rng = ChaCha20Rng::from_seed([60; 32]);
        for _ in 0..500 {
            let mut tx = r.signed.clone();
            let items = usize::try_from(rng.next_u32() % 5).expect("small");
            tx.inputs[0].witness = (0..items)
                .map(|_| {
                    let mut item = vec![0u8; usize::try_from(rng.next_u32() % 80).expect("small")];
                    rng.fill_bytes(&mut item);
                    item
                })
                .collect();
            assert!(extract(&r, &tx).is_err());
        }
    }
}
