//! The presigned transaction graph (BTC-21 to BTC-33) with signature hashes,
//! signing and witness assembly (BTC-5 to BTC-9).
//!
//! Every template is rebuilt locally from the taker's own values (BTC-36).
//! The only way this crate signs with `b` is through a template of this
//! graph, which is how BTC-9 is kept: there is no public function that signs
//! an arbitrary digest or a transaction supplied by a peer.

use crate::{
    bitcoin::{
        fees::FeeSchedule,
        script::{ScriptError, ScriptPubkey, SharedScript},
        timelock::relative_block_sequence,
        tx::{OutPoint, Transaction, TxIn, TxOut, Txid},
    },
    crypto::{
        adaptor::{self, AdaptorError, EncryptedSignature},
        ecdsa::{self, Signature},
    },
    keys::{BitcoinSecretKey, CrossCurveSecret, SecpPublicKey},
    params::{
        NetworkProfile, REFUND_SEQUENCE, SEQUENCE_FINAL, SIGHASH_ALL, STANDARD_VERSION,
        TRUC_VERSION,
    },
};

/// The nine presigned transactions (BTC-21).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TxKind {
    /// Moves the lock output to a second shared output after `T_cancel` (BTC-22).
    Cancel,
    /// The maker takes the BTC on the happy path (BTC-23).
    Redeem,
    /// The maker returns the lock output before the cancel timelock (BTC-25).
    EarlyRefund,
    /// The maker takes the cancel output after `T_punish` (BTC-24).
    Punish,
    /// The taker takes the whole cancel output (BTC-26).
    FullRefund,
    /// The taker takes the cancel output minus the deposit (BTC-27).
    PartialRefund,
    /// The taker takes the deposit after `T_reclaim` (BTC-28).
    Reclaim,
    /// The maker moves the deposit out of the taker's reach (BTC-29).
    Withhold,
    /// The maker returns a withheld deposit (BTC-30).
    Mercy,
}

impl TxKind {
    /// Whether the transaction exists only when the deposit is nonzero (BTC-31).
    #[must_use]
    pub const fn needs_deposit(self) -> bool {
        matches!(
            self,
            Self::PartialRefund | Self::Reclaim | Self::Withhold | Self::Mercy
        )
    }
}

/// A refusal raised while building the graph or completing a transaction.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum GraphError {
    /// SET-30, BTC-2: the shared script cannot be built.
    #[error(transparent)]
    Script(#[from] ScriptError),
    /// BTC-51: a profile timelock cannot be expressed as a BIP 68 block lock.
    #[error("refused (BTC-51): timelock is not a valid relative block lock")]
    InvalidTimelock,
    /// BTC-21, SET-38: an output value would be negative.
    #[error("refused (BTC-21, SET-38): output value of {0:?} would be negative")]
    AmountUnderflow(TxKind),
    /// BTC-31: the transaction does not exist for this swap.
    #[error("refused (BTC-31): {0:?} does not exist for this swap")]
    NoSuchTemplate(TxKind),
    /// BTC-36, BTC-38: the taker-key signature does not verify on the template.
    #[error("refused (BTC-36): signature for the taker key does not verify on {0:?}")]
    InvalidTakerSignature(TxKind),
    /// BTC-36, BTC-81: the maker-key signature does not verify on the template.
    #[error("refused (BTC-36, BTC-81): signature for the maker key does not verify on {0:?}")]
    InvalidMakerSignature(TxKind),
    /// XMR-50, FSM-72: an adaptor signature does not verify on the template.
    #[error(transparent)]
    Adaptor(#[from] AdaptorError),
    /// RVW-1: the taker's key never signs the redeem or a refund in plain.
    #[error("refused (RVW-1): the taker's key does not produce a plain signature on {0:?}")]
    PlainSignatureRefused(TxKind),
}

/// Everything the graph is a function of. All of it is known at setup
/// (BTC-32, BTC-34).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GraphParams {
    /// The network profile, source of the three timelocks (BTC-49, BTC-50).
    pub profile: NetworkProfile,
    /// The maker's key `A` (BTC-1).
    pub maker_key: SecpPublicKey,
    /// The taker's key `B` (BTC-1).
    pub taker_key: SecpPublicKey,
    /// The shared output of the lock transaction (BTC-10).
    pub lock_outpoint: OutPoint,
    /// `L`: the value of the shared lock output in sat (BTC-10).
    pub lock_amount: u64,
    /// `D`: the anti-spam deposit in sat; zero selects the full refund (BTC-31).
    pub deposit: u64,
    /// `base` and `redeem_fee` (BTC-67).
    pub fees: FeeSchedule,
    /// Output script of the maker's redeem address (BTC-92).
    pub redeem_script: ScriptPubkey,
    /// Output script of the maker's punish address (BTC-92).
    pub punish_script: ScriptPubkey,
    /// Output script of the taker's refund address (SET-26).
    pub refund_script: ScriptPubkey,
}

/// One presigned transaction in unsigned form with what is needed to sign
/// and to recognize it (BTC-5, BTC-21, BTC-32).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Template {
    kind: TxKind,
    tx: Transaction,
    spent_amount: u64,
    digest: [u8; 32],
    txid: Txid,
}

impl Template {
    /// Which transaction this is.
    #[must_use]
    pub const fn kind(&self) -> TxKind {
        self.kind
    }

    /// The unsigned transaction: one input, empty script signature, empty witness.
    #[must_use]
    pub const fn unsigned(&self) -> &Transaction {
        &self.tx
    }

    /// Value of the shared output this transaction spends (BTC-21).
    #[must_use]
    pub const fn spent_amount(&self) -> u64 {
        self.spent_amount
    }

    /// The BIP 143 `SIGHASH_ALL` digest both signatures are over (BTC-5).
    #[must_use]
    pub const fn digest(&self) -> &[u8; 32] {
        &self.digest
    }

    /// The transaction identifier, fixed at setup (BTC-32).
    #[must_use]
    pub const fn txid(&self) -> Txid {
        self.txid
    }

    /// The single outpoint this transaction spends (BTC-4).
    #[must_use]
    pub fn spends(&self) -> OutPoint {
        self.tx.inputs[0].previous_output
    }
}

/// The complete graph of one swap (BTC-21, BTC-31).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransactionGraph {
    shared: SharedScript,
    templates: Vec<Template>,
}

fn one_input(previous_output: OutPoint, sequence: u32) -> Vec<TxIn> {
    vec![TxIn {
        previous_output,
        script_sig: Vec::new(),
        sequence,
        witness: Vec::new(),
    }]
}

fn output(value: u64, script: &[u8]) -> TxOut {
    TxOut {
        value,
        script_pubkey: script.to_vec(),
    }
}

impl TransactionGraph {
    /// Builds every template that exists for the swap from the table of
    /// BTC-21. Lock time is zero everywhere; versions, sequences, output
    /// order and values are exactly as tabulated.
    ///
    /// The full refund is always built, so a full refund signature can be
    /// verified whatever the deposit (SET-53, SET-54); the four deposit
    /// transactions are built only when the deposit is nonzero (BTC-31).
    pub fn build(params: &GraphParams) -> Result<Self, GraphError> {
        let shared = SharedScript::new(&params.maker_key, &params.taker_key)?;
        let shared_spk = shared.script_pubkey().as_slice();
        let lock = params.lock_amount;
        let base = params.fees.base;
        let cancel_sequence = relative_block_sequence(params.profile.cancel_timelock)
            .ok_or(GraphError::InvalidTimelock)?;
        let punish_sequence = relative_block_sequence(params.profile.punish_timelock)
            .ok_or(GraphError::InvalidTimelock)?;
        let reclaim_sequence = relative_block_sequence(params.profile.reclaim_timelock)
            .ok_or(GraphError::InvalidTimelock)?;
        let sub = |kind: TxKind, from: u64, amount: u64| {
            from.checked_sub(amount)
                .ok_or(GraphError::AmountUnderflow(kind))
        };

        let mut templates = Vec::with_capacity(9);
        let mut add = |kind: TxKind,
                       version: u32,
                       previous_output: OutPoint,
                       sequence: u32,
                       spent_amount: u64,
                       outputs: Vec<TxOut>|
         -> Txid {
            let tx = Transaction {
                version,
                lock_time: 0,
                inputs: one_input(previous_output, sequence),
                outputs,
            };
            let digest = tx
                .segwit_v0_sighash_all(0, shared.witness_script(), spent_amount)
                .expect("the template has exactly one input");
            let txid = tx.txid();
            templates.push(Template {
                kind,
                tx,
                spent_amount,
                digest,
                txid,
            });
            txid
        };

        // Spending the lock output.
        let cancel_value = sub(TxKind::Cancel, lock, base)?;
        let cancel_txid = add(
            TxKind::Cancel,
            TRUC_VERSION,
            params.lock_outpoint,
            cancel_sequence,
            lock,
            vec![output(cancel_value, shared_spk)],
        );
        add(
            TxKind::Redeem,
            STANDARD_VERSION,
            params.lock_outpoint,
            SEQUENCE_FINAL,
            lock,
            vec![output(
                sub(TxKind::Redeem, lock, params.fees.redeem_fee)?,
                params.redeem_script.as_bytes(),
            )],
        );
        add(
            TxKind::EarlyRefund,
            STANDARD_VERSION,
            params.lock_outpoint,
            SEQUENCE_FINAL,
            lock,
            vec![output(
                sub(TxKind::EarlyRefund, lock, base)?,
                params.refund_script.as_bytes(),
            )],
        );

        // Spending the cancel output.
        let cancel_outpoint = OutPoint {
            txid: cancel_txid,
            vout: 0,
        };
        add(
            TxKind::Punish,
            STANDARD_VERSION,
            cancel_outpoint,
            punish_sequence,
            cancel_value,
            vec![output(
                sub(TxKind::Punish, cancel_value, base)?,
                params.punish_script.as_bytes(),
            )],
        );
        add(
            TxKind::FullRefund,
            TRUC_VERSION,
            cancel_outpoint,
            REFUND_SEQUENCE,
            cancel_value,
            vec![output(
                sub(TxKind::FullRefund, cancel_value, base)?,
                params.refund_script.as_bytes(),
            )],
        );

        if params.deposit > 0 {
            let deposit = params.deposit;
            let after_fee = sub(TxKind::PartialRefund, cancel_value, base)?;
            let partial_txid = add(
                TxKind::PartialRefund,
                TRUC_VERSION,
                cancel_outpoint,
                REFUND_SEQUENCE,
                cancel_value,
                vec![
                    output(
                        sub(TxKind::PartialRefund, after_fee, deposit)?,
                        params.refund_script.as_bytes(),
                    ),
                    output(deposit, shared_spk),
                ],
            );
            // Spending the deposit output of the partial refund, at index 1.
            let deposit_outpoint = OutPoint {
                txid: partial_txid,
                vout: 1,
            };
            add(
                TxKind::Reclaim,
                STANDARD_VERSION,
                deposit_outpoint,
                reclaim_sequence,
                deposit,
                vec![output(
                    sub(TxKind::Reclaim, deposit, base)?,
                    params.refund_script.as_bytes(),
                )],
            );
            let withheld_value = sub(TxKind::Withhold, deposit, base)?;
            let withhold_txid = add(
                TxKind::Withhold,
                STANDARD_VERSION,
                deposit_outpoint,
                SEQUENCE_FINAL,
                deposit,
                vec![output(withheld_value, shared_spk)],
            );
            add(
                TxKind::Mercy,
                STANDARD_VERSION,
                OutPoint {
                    txid: withhold_txid,
                    vout: 0,
                },
                SEQUENCE_FINAL,
                withheld_value,
                vec![output(
                    sub(TxKind::Mercy, withheld_value, base)?,
                    params.refund_script.as_bytes(),
                )],
            );
        }

        Ok(Self { shared, templates })
    }

    /// The shared script of all four shared outputs (BTC-4).
    #[must_use]
    pub const fn shared(&self) -> &SharedScript {
        &self.shared
    }

    /// Every template that exists for the swap, in dependency order (BTC-32).
    #[must_use]
    pub fn templates(&self) -> &[Template] {
        &self.templates
    }

    /// The template of one transaction, or a refusal naming BTC-31 when it
    /// does not exist for this swap.
    pub fn template(&self, kind: TxKind) -> Result<&Template, GraphError> {
        self.templates
            .iter()
            .find(|template| template.kind == kind)
            .ok_or(GraphError::NoSuchTemplate(kind))
    }

    /// Which presigned transaction, if any, has this identifier (BTC-32).
    #[must_use]
    pub fn identify(&self, txid: &Txid) -> Option<TxKind> {
        self.templates
            .iter()
            .find(|template| template.txid == *txid)
            .map(|template| template.kind)
    }

    /// Signs one template with `b`: a plain low-S signature over its
    /// `SIGHASH_ALL` digest (BTC-6, BTC-37, SET-57).
    ///
    /// Refuses the redeem and both refunds (RVW-1). A plain taker signature
    /// on the redeem would let the maker take the Bitcoin without revealing
    /// its key share; on the redeem the taker only ever produces an adaptor
    /// signature ([`Self::encrypted_sign_redeem`]). Its signatures on the
    /// refunds exist only inside [`Self::complete_refund`], as completions
    /// of the maker's adaptor signatures.
    pub fn sign(&self, kind: TxKind, key: &BitcoinSecretKey) -> Result<Signature, GraphError> {
        if matches!(
            kind,
            TxKind::Redeem | TxKind::FullRefund | TxKind::PartialRefund
        ) {
            return Err(GraphError::PlainSignatureRefused(kind));
        }
        self.sign_any(kind, key)
    }

    /// A plain signature on any template. Crate-private: used to complete
    /// a refund, and by tests that play the maker.
    pub(crate) fn sign_any(
        &self,
        kind: TxKind,
        key: &BitcoinSecretKey,
    ) -> Result<Signature, GraphError> {
        Ok(ecdsa::sign(key, &self.template(kind)?.digest))
    }

    /// Verifies a plain signature by `key` on one template (BTC-36). A high
    /// `s` verifies here; SET-55 is applied by the caller before storing.
    pub fn verify(
        &self,
        kind: TxKind,
        key: &SecpPublicKey,
        signature: &Signature,
    ) -> Result<bool, GraphError> {
        Ok(ecdsa::verify(key, &self.template(kind)?.digest, signature))
    }

    /// Produces the taker's adaptor signature on the redeem transaction
    /// under the maker's key share `S_a^P`, and verifies it against the
    /// swap's taker key `B` before returning it (BTC-39, FSM-72). A key
    /// other than the swap's `b` is therefore refused.
    ///
    /// The signer is deterministic, so every call returns the same bytes
    /// (XMR-55, BTC-41).
    pub fn encrypted_sign_redeem(
        &self,
        key: &BitcoinSecretKey,
        maker_share: &SecpPublicKey,
    ) -> Result<EncryptedSignature, GraphError> {
        let digest = &self.template(TxKind::Redeem)?.digest;
        let signature = adaptor::encrypted_sign(key, maker_share, digest);
        adaptor::verify_encrypted(self.shared.taker_key(), maker_share, digest, &signature)?;
        Ok(signature)
    }

    /// Signs the maker's full-refund template, encrypted to the taker's
    /// declared spend share. A different signer or an absent template fails.
    pub fn encrypted_sign_full_refund_as_maker(
        &self,
        key: &BitcoinSecretKey,
        taker_share: &SecpPublicKey,
    ) -> Result<EncryptedSignature, GraphError> {
        let digest = &self.template(TxKind::FullRefund)?.digest;
        if &key.public_key() != self.shared.maker_key() {
            return Err(GraphError::InvalidMakerSignature(TxKind::FullRefund));
        }
        let signature = adaptor::encrypted_sign(key, taker_share, digest);
        adaptor::verify_encrypted(self.shared.maker_key(), taker_share, digest, &signature)?;
        Ok(signature)
    }

    /// Verifies the maker's adaptor signature on a refund template: signer
    /// `A`, encryption key the taker's own `S_b^P`, the locally built digest
    /// (XMR-50, BTC-36, SET-53).
    pub fn verify_refund_encsig(
        &self,
        kind: TxKind,
        taker_share: &SecpPublicKey,
        signature: &EncryptedSignature,
    ) -> Result<(), GraphError> {
        let template = self.template(kind)?;
        adaptor::verify_encrypted(
            self.shared.maker_key(),
            taker_share,
            &template.digest,
            signature,
        )?;
        Ok(())
    }

    /// Completes a refund (full or partial): decrypts the maker's adaptor
    /// signature with `s_b`, signs with `b`, verifies both and assembles the
    /// witness (BTC-26, BTC-27, BTC-81).
    ///
    /// Publishing the result reveals `s_b` to the maker (XMR-57, BTC-82).
    pub fn complete_refund(
        &self,
        kind: TxKind,
        key: &BitcoinSecretKey,
        spend_share: &CrossCurveSecret,
        maker_encsig: &EncryptedSignature,
    ) -> Result<Transaction, GraphError> {
        self.verify_refund_encsig(kind, &spend_share.public_secp(), maker_encsig)?;
        let maker_signature = adaptor::decrypt(spend_share, maker_encsig);
        let taker_signature = self.sign_any(kind, key)?;
        self.complete(kind, &taker_signature, &maker_signature)
    }

    /// Completes the maker's Bitcoin redeem with the taker's adaptor
    /// signature. Callers must establish the confirmed Monero lock before
    /// generating or releasing this transaction.
    pub fn complete_redeem_as_maker(
        &self,
        maker_key: &BitcoinSecretKey,
        maker_share: &CrossCurveSecret,
        taker_encsig: &EncryptedSignature,
    ) -> Result<Transaction, GraphError> {
        let kind = TxKind::Redeem;
        if &maker_key.public_key() != self.shared.maker_key() {
            return Err(GraphError::InvalidMakerSignature(kind));
        }
        adaptor::verify_encrypted(
            self.shared.taker_key(),
            &maker_share.public_secp(),
            &self.template(kind)?.digest,
            taker_encsig,
        )?;
        let taker_signature = adaptor::decrypt(maker_share, taker_encsig);
        let maker_signature = self.sign_any(kind, maker_key)?;
        self.complete(kind, &taker_signature, &maker_signature)
    }

    /// Assembles a fully signed transaction from both plain signatures.
    ///
    /// Both are verified on the locally built digest first, then normalized
    /// to low-S (SET-55, BTC-6). The witness has exactly three items: the
    /// taker-key signature, the maker-key signature, each DER plus `01`, and
    /// the witness script (BTC-7).
    pub fn complete(
        &self,
        kind: TxKind,
        taker_signature: &Signature,
        maker_signature: &Signature,
    ) -> Result<Transaction, GraphError> {
        let template = self.template(kind)?;
        if !ecdsa::verify(self.shared.taker_key(), &template.digest, taker_signature) {
            return Err(GraphError::InvalidTakerSignature(kind));
        }
        if !ecdsa::verify(self.shared.maker_key(), &template.digest, maker_signature) {
            return Err(GraphError::InvalidMakerSignature(kind));
        }
        let item = |signature: &Signature| {
            let mut der = signature.clone().normalized().to_der();
            der.push(SIGHASH_ALL);
            der
        };
        let mut tx = template.tx.clone();
        tx.inputs[0].witness = vec![
            item(taker_signature),
            item(maker_signature),
            self.shared.witness_script().to_vec(),
        ];
        Ok(tx)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use bitcoin::{
        hashes::Hash as _,
        secp256k1::{ecdsa::Signature as OracleSignature, Message, PublicKey, Secp256k1},
        sighash::{EcdsaSighashType, SighashCache},
        Amount,
    };
    use rand_chacha::ChaCha20Rng;
    use rand_core::SeedableRng;

    use super::*;
    use crate::{
        bitcoin::{fees::tests::script, script::AddressKind, tx::tests::oracle},
        params::SwapNetwork,
    };

    /// Both parties of a swap, for tests that need the maker's side.
    pub(crate) struct Parties {
        pub maker_key: BitcoinSecretKey,
        pub taker_key: BitcoinSecretKey,
        pub maker_share: CrossCurveSecret,
        pub taker_share: CrossCurveSecret,
    }

    pub(crate) fn parties(seed: u8) -> Parties {
        let mut rng = ChaCha20Rng::from_seed([seed; 32]);
        Parties {
            maker_key: BitcoinSecretKey::random(&mut rng),
            taker_key: BitcoinSecretKey::random(&mut rng),
            maker_share: CrossCurveSecret::random(&mut rng),
            taker_share: CrossCurveSecret::random(&mut rng),
        }
    }

    pub(crate) fn params(
        parties: &Parties,
        network: SwapNetwork,
        lock_amount: u64,
        deposit: u64,
    ) -> GraphParams {
        let redeem_script = script(AddressKind::P2wpkh);
        let punish_script = script(AddressKind::P2tr);
        let refund_script = script(AddressKind::P2wpkh);
        let fees = FeeSchedule::derive(
            2000,
            250,
            deposit,
            &redeem_script,
            &punish_script,
            &refund_script,
        )
        .expect("fits");
        GraphParams {
            profile: network.profile(),
            maker_key: parties.maker_key.public_key(),
            taker_key: parties.taker_key.public_key(),
            lock_outpoint: OutPoint {
                txid: Txid::from_consensus_bytes([0xab; 32]),
                vout: 1,
            },
            lock_amount,
            deposit,
            fees,
            redeem_script,
            punish_script,
            refund_script,
        }
    }

    fn graph(seed: u8, deposit: u64) -> (Parties, GraphParams, TransactionGraph) {
        let parties = parties(seed);
        let params = params(&parties, SwapNetwork::Mainnet, 1_000_000, deposit);
        let graph = TransactionGraph::build(&params).expect("valid parameters");
        (parties, params, graph)
    }

    #[test]
    fn template_table() {
        // BTC-21, row by row, with a deposit so that all nine exist.
        let (_, params, graph) = graph(1, 50_000);
        let shared = graph.shared().script_pubkey().to_vec();
        let (lock, deposit, base, redeem_fee) = (
            1_000_000u64,
            50_000u64,
            params.fees.base,
            params.fees.redeem_fee,
        );
        let refund = params.refund_script.as_bytes().to_vec();
        let txid = |kind| graph.template(kind).expect("exists").txid();
        let lock_outpoint = params.lock_outpoint;
        let cancel_out = OutPoint {
            txid: txid(TxKind::Cancel),
            vout: 0,
        };
        let deposit_out = OutPoint {
            txid: txid(TxKind::PartialRefund),
            vout: 1,
        };
        let withhold_out = OutPoint {
            txid: txid(TxKind::Withhold),
            vout: 0,
        };

        type Row = (TxKind, u32, OutPoint, u32, u64, Vec<(Vec<u8>, u64)>);
        let rows: Vec<Row> = vec![
            (
                TxKind::Cancel,
                3,
                lock_outpoint,
                30,
                lock,
                vec![(shared.clone(), lock - base)],
            ),
            (
                TxKind::Redeem,
                2,
                lock_outpoint,
                0xFFFF_FFFF,
                lock,
                vec![(params.redeem_script.as_bytes().to_vec(), lock - redeem_fee)],
            ),
            (
                TxKind::EarlyRefund,
                2,
                lock_outpoint,
                0xFFFF_FFFF,
                lock,
                vec![(refund.clone(), lock - base)],
            ),
            (
                TxKind::Punish,
                2,
                cancel_out,
                144,
                lock - base,
                vec![(params.punish_script.as_bytes().to_vec(), lock - 2 * base)],
            ),
            (
                TxKind::FullRefund,
                3,
                cancel_out,
                1,
                lock - base,
                vec![(refund.clone(), lock - 2 * base)],
            ),
            (
                TxKind::PartialRefund,
                3,
                cancel_out,
                1,
                lock - base,
                vec![
                    (refund.clone(), lock - deposit - 2 * base),
                    (shared.clone(), deposit),
                ],
            ),
            (
                TxKind::Reclaim,
                2,
                deposit_out,
                2,
                deposit,
                vec![(refund.clone(), deposit - base)],
            ),
            (
                TxKind::Withhold,
                2,
                deposit_out,
                0xFFFF_FFFF,
                deposit,
                vec![(shared.clone(), deposit - base)],
            ),
            (
                TxKind::Mercy,
                2,
                withhold_out,
                0xFFFF_FFFF,
                deposit - base,
                vec![(refund.clone(), deposit - 2 * base)],
            ),
        ];
        assert_eq!(graph.templates().len(), rows.len());
        for (kind, version, input, sequence, spent, outputs) in rows {
            let template = graph.template(kind).expect("exists");
            let tx = template.unsigned();
            assert_eq!(tx.version, version, "{kind:?}");
            assert_eq!(tx.lock_time, 0, "{kind:?}");
            assert_eq!(tx.inputs.len(), 1, "{kind:?}");
            assert_eq!(tx.inputs[0].previous_output, input, "{kind:?}");
            assert_eq!(template.spends(), input, "{kind:?}");
            assert_eq!(tx.inputs[0].sequence, sequence, "{kind:?}");
            assert!(tx.inputs[0].script_sig.is_empty() && tx.inputs[0].witness.is_empty());
            assert_eq!(template.spent_amount(), spent, "{kind:?}");
            let actual: Vec<(Vec<u8>, u64)> = tx
                .outputs
                .iter()
                .map(|out| (out.script_pubkey.clone(), out.value))
                .collect();
            assert_eq!(actual, outputs, "{kind:?}");
            // BTC-67: redeem pays redeem_fee, everything else pays base.
            let paid = spent - tx.outputs.iter().map(|out| out.value).sum::<u64>();
            assert_eq!(
                paid,
                if kind == TxKind::Redeem {
                    redeem_fee
                } else {
                    base
                },
                "{kind:?}"
            );
            assert_eq!(graph.identify(&template.txid()), Some(kind));
        }
    }

    #[test]
    fn template_set_follows_the_deposit() {
        // BTC-31.
        let (_, _, without) = graph(2, 0);
        let kinds: Vec<TxKind> = without.templates().iter().map(Template::kind).collect();
        assert_eq!(
            kinds,
            vec![
                TxKind::Cancel,
                TxKind::Redeem,
                TxKind::EarlyRefund,
                TxKind::Punish,
                TxKind::FullRefund
            ]
        );
        for kind in [
            TxKind::PartialRefund,
            TxKind::Reclaim,
            TxKind::Withhold,
            TxKind::Mercy,
        ] {
            assert!(kind.needs_deposit());
            assert_eq!(
                without.template(kind).unwrap_err(),
                GraphError::NoSuchTemplate(kind)
            );
        }
        let (_, _, with) = graph(2, 40_000);
        assert_eq!(with.templates().len(), 9);
        // The deposit does not change the transactions that exist either way, apart from fees.
        assert_eq!(
            with.template(TxKind::Cancel).expect("exists").spends(),
            without.template(TxKind::Cancel).expect("exists").spends()
        );
    }

    #[test]
    fn timelocks_come_from_the_network_profile() {
        // BTC-49, BTC-50: the sequences are the profile's constants on every network.
        for network in [
            SwapNetwork::Mainnet,
            SwapNetwork::Testnet,
            SwapNetwork::Regtest,
        ] {
            let parties = parties(3);
            let params = params(&parties, SwapNetwork::Mainnet, 1_000_000, 30_000);
            let params = GraphParams {
                profile: network.profile(),
                ..params
            };
            let graph = TransactionGraph::build(&params).expect("valid");
            let sequence =
                |kind| graph.template(kind).expect("exists").unsigned().inputs[0].sequence;
            assert_eq!(sequence(TxKind::Cancel), network.profile().cancel_timelock);
            assert_eq!(sequence(TxKind::Punish), network.profile().punish_timelock);
            assert_eq!(
                sequence(TxKind::Reclaim),
                network.profile().reclaim_timelock
            );
            assert_eq!(sequence(TxKind::FullRefund), 1);
            assert_eq!(sequence(TxKind::PartialRefund), 1);
        }
    }

    #[test]
    fn identifiers_and_digests_agree_with_the_oracle() {
        let (_, _, graph) = graph(4, 25_000);
        let script = bitcoin::ScriptBuf::from_bytes(graph.shared().witness_script().to_vec());
        for template in graph.templates() {
            let theirs = oracle(template.unsigned());
            assert_eq!(
                theirs.compute_txid().to_byte_array(),
                template.txid().to_consensus_bytes()
            );
            let digest = SighashCache::new(&theirs)
                .p2wsh_signature_hash(
                    0,
                    &script,
                    Amount::from_sat(template.spent_amount()),
                    EcdsaSighashType::All,
                )
                .expect("index 0");
            assert_eq!(
                &digest.to_byte_array(),
                template.digest(),
                "{:?}",
                template.kind()
            );
        }
    }

    #[test]
    fn every_parameter_changes_the_graph() {
        // BTC-9, BTC-17: the signatures commit to every agreed value through the digests.
        let parties = parties(5);
        let base = params(&parties, SwapNetwork::Mainnet, 1_000_000, 30_000);
        let digests = |params: &GraphParams| -> Vec<[u8; 32]> {
            TransactionGraph::build(params)
                .expect("valid")
                .templates()
                .iter()
                .map(|t| *t.digest())
                .collect()
        };
        let reference = digests(&base);
        let other = super::tests::parties(6);
        let variants: Vec<GraphParams> = vec![
            GraphParams {
                lock_amount: base.lock_amount + 1,
                ..base.clone()
            },
            GraphParams {
                lock_outpoint: OutPoint {
                    vout: 0,
                    ..base.lock_outpoint
                },
                ..base.clone()
            },
            GraphParams {
                maker_key: other.maker_key.public_key(),
                ..base.clone()
            },
            GraphParams {
                taker_key: other.taker_key.public_key(),
                ..base.clone()
            },
            GraphParams {
                fees: FeeSchedule {
                    base: base.fees.base + 1,
                    ..base.fees
                },
                ..base.clone()
            },
            GraphParams {
                profile: SwapNetwork::Testnet.profile(),
                ..base.clone()
            },
        ];
        for variant in &variants {
            let changed = digests(variant);
            assert_ne!(changed, reference);
            // Cancel is the root of everything but redeem and early refund.
            assert_ne!(changed[0], reference[0]);
        }
        // The deposit first appears in the partial refund; everything above it is unchanged.
        let deposit = digests(&GraphParams {
            deposit: base.deposit + 1,
            ..base.clone()
        });
        let changed: Vec<bool> = deposit
            .iter()
            .zip(&reference)
            .map(|(a, b)| a != b)
            .collect();
        assert_eq!(
            changed,
            vec![false, false, false, false, false, true, true, true, true]
        );
        // The redeem fee touches redeem only; addresses touch the transactions that pay them.
        let redeem_fee = digests(&GraphParams {
            fees: FeeSchedule {
                redeem_fee: base.fees.redeem_fee + 1,
                ..base.fees
            },
            ..base.clone()
        });
        let changed: Vec<bool> = redeem_fee
            .iter()
            .zip(&reference)
            .map(|(a, b)| a != b)
            .collect();
        assert_eq!(
            changed,
            vec![false, true, false, false, false, false, false, false, false]
        );
        let refund = digests(&GraphParams {
            refund_script: script(AddressKind::P2tr),
            ..base.clone()
        });
        assert_eq!(refund[0], reference[0]);
        assert_ne!(refund[2], reference[2]);
        assert_ne!(refund[4], reference[4]);
    }

    #[test]
    fn amounts_that_do_not_fit_are_refused_not_wrapped() {
        let parties = parties(7);
        let mut params = params(&parties, SwapNetwork::Mainnet, 1_000_000, 0);
        params.lock_amount = params.fees.base - 1;
        assert_eq!(
            TransactionGraph::build(&params).unwrap_err(),
            GraphError::AmountUnderflow(TxKind::Cancel)
        );
        params.lock_amount = params.fees.base * 2 - 1;
        assert!(matches!(
            TransactionGraph::build(&params).unwrap_err(),
            GraphError::AmountUnderflow(_)
        ));
        let mut params = super::tests::params(&parties, SwapNetwork::Mainnet, 1_000_000, 100);
        params.deposit = params.fees.base - 1;
        assert_eq!(
            TransactionGraph::build(&params).unwrap_err(),
            GraphError::AmountUnderflow(TxKind::Reclaim)
        );
        params.deposit = 2_000_000;
        assert_eq!(
            TransactionGraph::build(&params).unwrap_err(),
            GraphError::AmountUnderflow(TxKind::PartialRefund)
        );
        // SET-30.
        let mut params = super::tests::params(&parties, SwapNetwork::Mainnet, 1_000_000, 0);
        params.maker_key = params.taker_key;
        assert_eq!(
            TransactionGraph::build(&params).unwrap_err(),
            GraphError::Script(ScriptError::RepeatedKey)
        );
    }

    /// Checks a completed transaction the way a node would see it, with the
    /// oracle's signature hash and libsecp256k1's strict low-S verifier.
    fn assert_spends_shared_output(graph: &TransactionGraph, kind: TxKind, signed: &Transaction) {
        let template = graph.template(kind).expect("exists");
        assert_eq!(
            signed.txid(),
            template.txid(),
            "the witness does not change the id"
        );
        let witness = &signed.inputs[0].witness;
        assert_eq!(witness.len(), 3);
        assert!(signed.inputs[0].script_sig.is_empty());
        assert_eq!(witness[2], graph.shared().witness_script().to_vec());

        let theirs = oracle(signed);
        let script = bitcoin::ScriptBuf::from_bytes(witness[2].clone());
        let digest = SighashCache::new(&theirs)
            .p2wsh_signature_hash(
                0,
                &script,
                Amount::from_sat(template.spent_amount()),
                EcdsaSighashType::All,
            )
            .expect("index 0");
        let message = Message::from_digest(digest.to_byte_array());
        let secp = Secp256k1::verification_only();
        // BTC-7: index 0 verifies for B, index 1 for A; each is DER plus 01.
        for (item, key) in [
            (&witness[0], graph.shared().taker_key()),
            (&witness[1], graph.shared().maker_key()),
        ] {
            let (sighash_byte, der) = item.split_last().expect("non-empty");
            assert_eq!(*sighash_byte, 0x01);
            assert!(der.len() <= 72);
            let signature = OracleSignature::from_der(der).expect("strict DER");
            let key = PublicKey::from_slice(&key.to_bytes()).expect("valid key");
            secp.verify_ecdsa(&message, &signature, &key)
                .expect("valid low-S signature");
        }
    }

    #[test]
    fn plain_transactions_complete_and_verify() {
        let (parties, _, graph) = graph(8, 60_000);
        for kind in [
            TxKind::Cancel,
            TxKind::Punish,
            TxKind::EarlyRefund,
            TxKind::Reclaim,
            TxKind::Withhold,
            TxKind::Mercy,
        ] {
            let taker = graph.sign_any(kind, &parties.taker_key).expect("exists");
            let maker = graph.sign_any(kind, &parties.maker_key).expect("exists");
            assert!(graph
                .verify(kind, &parties.taker_key.public_key(), &taker)
                .expect("exists"));
            let signed = graph.complete(kind, &taker, &maker).expect("both valid");
            assert_spends_shared_output(&graph, kind, &signed);

            // Swapped or foreign signatures are refused before a witness is built.
            assert_eq!(
                graph.complete(kind, &maker, &taker).unwrap_err(),
                GraphError::InvalidTakerSignature(kind)
            );
            assert_eq!(
                graph.complete(kind, &taker, &taker).unwrap_err(),
                GraphError::InvalidMakerSignature(kind)
            );
        }
    }

    #[test]
    fn signatures_do_not_transfer_between_templates() {
        // BTC-9: a signature is for exactly one template.
        let (parties, _, graph) = graph(9, 60_000);
        let cancel = graph
            .sign(TxKind::Cancel, &parties.taker_key)
            .expect("exists");
        for kind in [
            TxKind::Redeem,
            TxKind::EarlyRefund,
            TxKind::Punish,
            TxKind::FullRefund,
        ] {
            assert!(!graph
                .verify(kind, &parties.taker_key.public_key(), &cancel)
                .expect("exists"));
        }
    }

    #[test]
    fn high_s_maker_signature_is_normalized_in_the_witness() {
        // SET-55: a high s verifies but must not reach the chain.
        let (parties, _, graph) = graph(10, 0);
        let taker = graph
            .sign(TxKind::Cancel, &parties.taker_key)
            .expect("exists");
        let low = graph
            .sign(TxKind::Cancel, &parties.maker_key)
            .expect("exists");
        let mut high = low.inner().clone();
        high.s = -high.s;
        let high = Signature::from_inner(high);
        assert!(high.is_high_s());
        let signed = graph
            .complete(TxKind::Cancel, &taker, &high)
            .expect("verifies");
        assert_spends_shared_output(&graph, TxKind::Cancel, &signed);
        assert_eq!(
            signed,
            graph
                .complete(TxKind::Cancel, &taker, &low)
                .expect("verifies")
        );
    }

    #[test]
    fn refunds_complete_from_the_maker_adaptor_signature() {
        // BTC-26, BTC-27, BTC-81: maker encrypts to S_b, taker decrypts with s_b.
        for (kind, deposit) in [
            (TxKind::FullRefund, 0),
            (TxKind::PartialRefund, 70_000),
            (TxKind::FullRefund, 70_000),
        ] {
            let (parties, _, graph) = graph(11, deposit);
            let digest = *graph.template(kind).expect("exists").digest();
            let encsig = adaptor::encrypted_sign(
                &parties.maker_key,
                &parties.taker_share.public_secp(),
                &digest,
            );
            graph
                .verify_refund_encsig(kind, &parties.taker_share.public_secp(), &encsig)
                .expect("valid");
            let signed = graph
                .complete_refund(kind, &parties.taker_key, &parties.taker_share, &encsig)
                .expect("completes");
            assert_spends_shared_output(&graph, kind, &signed);

            // BTC-80: the maker recovers s_b from the published witness.
            let published = Signature::from_der(
                &signed.inputs[0].witness[1][..signed.inputs[0].witness[1].len() - 1],
            )
            .expect("DER");
            let recovered = adaptor::recover_decryption_key(
                &parties.taker_share.public_secp(),
                &published,
                &encsig,
            )
            .expect("recovers");
            assert_eq!(*recovered, parties.taker_share.secp_scalar().to_bytes());
        }
    }

    #[test]
    fn refund_adaptor_signature_checks() {
        // XMR-50, BTC-36: wrong template, wrong encryption key and wrong signer are all refused.
        let (parties, _, graph) = graph(12, 70_000);
        let share = parties.taker_share.public_secp();
        let full = *graph.template(TxKind::FullRefund).expect("exists").digest();
        let encsig = adaptor::encrypted_sign(&parties.maker_key, &share, &full);
        assert_eq!(
            graph
                .verify_refund_encsig(TxKind::PartialRefund, &share, &encsig)
                .unwrap_err(),
            GraphError::Adaptor(AdaptorError::VerificationFailed)
        );
        assert_eq!(
            graph
                .verify_refund_encsig(
                    TxKind::FullRefund,
                    &parties.maker_share.public_secp(),
                    &encsig
                )
                .unwrap_err(),
            GraphError::Adaptor(AdaptorError::VerificationFailed)
        );
        let by_taker = adaptor::encrypted_sign(&parties.taker_key, &share, &full);
        assert_eq!(
            graph
                .verify_refund_encsig(TxKind::FullRefund, &share, &by_taker)
                .unwrap_err(),
            GraphError::Adaptor(AdaptorError::VerificationFailed)
        );
        // Completing with the wrong decryption share is refused before anything is signed.
        assert!(graph
            .complete_refund(
                TxKind::FullRefund,
                &parties.taker_key,
                &parties.maker_share,
                &encsig
            )
            .is_err());
    }

    #[test]
    fn redeem_adaptor_signature_is_deterministic_and_verifiable_by_the_maker() {
        // BTC-39, BTC-41, FSM-72.
        let (parties, _, graph) = graph(13, 0);
        let maker_share = parties.maker_share.public_secp();
        let encsig = graph
            .encrypted_sign_redeem(&parties.taker_key, &maker_share)
            .expect("signs");
        let again = graph
            .encrypted_sign_redeem(&parties.taker_key, &maker_share)
            .expect("signs");
        assert_eq!(encsig.to_bytes(), again.to_bytes());
        let digest = graph.template(TxKind::Redeem).expect("exists").digest();
        adaptor::verify_encrypted(
            &parties.taker_key.public_key(),
            &maker_share,
            digest,
            &encsig,
        )
        .expect("the maker's check passes");

        // The maker decrypts with s_a and completes redeem.
        let taker_signature = adaptor::decrypt(&parties.maker_share, &encsig);
        let maker_signature = graph
            .sign_any(TxKind::Redeem, &parties.maker_key)
            .expect("exists");
        let signed = graph
            .complete(TxKind::Redeem, &taker_signature, &maker_signature)
            .expect("valid");
        assert_spends_shared_output(&graph, TxKind::Redeem, &signed);
    }

    #[test]
    fn signed_weights_stay_within_the_published_maxima() {
        // BTC-75: with P2WPKH destinations and 72-byte signatures.
        let parties = parties(14);
        let mut params = params(&parties, SwapNetwork::Mainnet, 1_000_000, 80_000);
        params.punish_script = script(AddressKind::P2wpkh);
        let graph = TransactionGraph::build(&params).expect("valid");
        for (kind, maximum) in [
            (TxKind::Cancel, 596u64),
            (TxKind::Withhold, 596),
            (TxKind::Punish, 548),
            (TxKind::EarlyRefund, 548),
            (TxKind::Reclaim, 548),
            (TxKind::Mercy, 548),
        ] {
            let taker = graph.sign_any(kind, &parties.taker_key).expect("exists");
            let maker = graph.sign_any(kind, &parties.maker_key).expect("exists");
            let weight = graph
                .complete(kind, &taker, &maker)
                .expect("valid")
                .weight();
            assert!(
                weight <= maximum && weight + 4 >= maximum,
                "{kind:?}: {weight}"
            );
            // BTC-66: the fee schedule size is an upper bound on the real one.
            let vsize = graph.complete(kind, &taker, &maker).expect("valid").vsize();
            assert!(vsize <= params.fees.max_vsize);
        }
    }

    #[test]
    fn no_public_path_gives_a_plain_taker_signature_on_the_redeem_or_a_refund() {
        // RVW-1.
        for deposit in [0, 40_000] {
            let parties = parties(0x61);
            let graph = TransactionGraph::build(&params(
                &parties,
                SwapNetwork::Mainnet,
                1_000_000,
                deposit,
            ))
            .expect("valid");
            let taker = parties.taker_key.public_key();
            for kind in [TxKind::Redeem, TxKind::FullRefund, TxKind::PartialRefund] {
                assert_eq!(
                    graph.sign(kind, &parties.taker_key),
                    Err(GraphError::PlainSignatureRefused(kind)),
                    "{kind:?}"
                );
            }
            // Whatever the public signer does return verifies on none of
            // the three protected templates.
            let protected: Vec<&Template> =
                [TxKind::Redeem, TxKind::FullRefund, TxKind::PartialRefund]
                    .into_iter()
                    .filter_map(|kind| graph.template(kind).ok())
                    .collect();
            assert!(!protected.is_empty());
            for template in graph.templates() {
                let Ok(signature) = graph.sign(template.kind(), &parties.taker_key) else {
                    continue;
                };
                for guarded in &protected {
                    assert!(
                        !ecdsa::verify(&taker, guarded.digest(), &signature),
                        "a signature on {:?} also signs {:?}",
                        template.kind(),
                        guarded.kind()
                    );
                }
            }
            // The redeem adaptor signature is not a plain signature either:
            // without the maker's share it does not verify.
            let encsig = graph
                .encrypted_sign_redeem(&parties.taker_key, &parties.maker_share.public_secp())
                .expect("signs");
            let bytes = encsig.to_bytes();
            let mut as_plain = [0u8; 64];
            as_plain[..32].copy_from_slice(&bytes[1..33]);
            as_plain[32..].copy_from_slice(&bytes[66..98]);
            if let Ok(candidate) = Signature::from_bytes(as_plain) {
                let redeem = graph.template(TxKind::Redeem).expect("exists");
                assert!(!ecdsa::verify(&taker, redeem.digest(), &candidate));
            }
        }
    }
}
