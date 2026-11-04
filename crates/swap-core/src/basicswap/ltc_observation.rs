//! Public LTC lock targets and backend-relative observations only.
//!
//! These values carry no wallet, funding, signing, or delivery authority.
use super::{
    ltc_graph::{Graph, SuppliedLockTransaction, Terms},
    Error, Result,
};
use sha2::{Digest, Sha256};

const TARGET_DOMAIN: &[u8] = b"Smirk/BasicSwap/v7/ltc-wow-mainnet/ltc-lock-observation-target/v1\0";

/// A public projection. Consumers must validate it against their retained graph.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LockObservationTarget {
    pub schema: u8,
    pub asset: String,
    pub network: String,
    pub graph_digest: String,
    pub txid: String,
    pub vout: u32,
    pub script_pubkey: String,
    pub value_atoms: u64,
    pub address: String,
    pub target_digest: String,
}
impl LockObservationTarget {
    pub fn from_graph(
        lock: &SuppliedLockTransaction,
        terms: &Terms,
        graph: &Graph,
    ) -> Result<Self> {
        // Validation precedes indexing any supplied graph field.
        let graph_digest = graph.digest(lock, terms)?;
        let outpoint = graph.refund.input[0].previous_output;
        let output = terms.lock_output();
        let script_pubkey: [u8; 34] = output
            .script_pubkey
            .as_bytes()
            .try_into()
            .map_err(|_| Error("lock target requires P2WSH script"))?;
        let address = bitcoin::bech32::segwit::encode_v0(
            bitcoin::bech32::Hrp::parse("ltc").map_err(|_| Error("invalid Litecoin HRP"))?,
            &script_pubkey[2..],
        )
        .map_err(|_| Error("lock target address encoding failed"))?;
        // Consensus hash byte arrays use the opposite order. Bind displayed txid bytes explicitly.
        let txid = outpoint.txid.to_string();
        let txid_display = super::hex_array::<32>(&txid)?;
        let digest = target_digest(
            &graph_digest,
            &txid_display,
            outpoint.vout,
            output.value.to_sat(),
            &script_pubkey,
            &address,
        )?;
        Ok(Self {
            schema: 1,
            asset: "ltc".into(),
            network: "mainnet".into(),
            graph_digest: hex::encode(graph_digest),
            txid,
            vout: outpoint.vout,
            script_pubkey: hex::encode(script_pubkey),
            value_atoms: output.value.to_sat(),
            address,
            target_digest: hex::encode(digest),
        })
    }
    /// Reject changed projections rather than silently replacing them.
    pub fn validate(
        &self,
        lock: &SuppliedLockTransaction,
        terms: &Terms,
        graph: &Graph,
    ) -> Result<()> {
        if self != &Self::from_graph(lock, terms, graph)? {
            return Err(Error(
                "lock observation target differs from validated graph",
            ));
        }
        Ok(())
    }
}
fn target_digest(
    graph: &[u8; 32],
    txid_display: &[u8; 32],
    vout: u32,
    value: u64,
    script: &[u8; 34],
    address: &str,
) -> Result<[u8; 32]> {
    if address.is_empty()
        || address.len() > 90
        || !address.is_ascii()
        || address.as_bytes().contains(&0)
    {
        return Err(Error("lock target address outside encoding bounds"));
    }
    let address_len = u8::try_from(address.len())
        .map_err(|_| Error("lock target address outside encoding bounds"))?;
    let mut padded = [0u8; 90];
    padded[..address.len()].copy_from_slice(address.as_bytes());
    let mut h = Sha256::new();
    h.update(TARGET_DOMAIN);
    h.update(graph);
    h.update(txid_display);
    h.update(vout.to_be_bytes());
    h.update(value.to_be_bytes());
    h.update(script);
    h.update([address_len]);
    h.update(padded);
    Ok(h.finalize().into())
}

/// An indexer's report. Missing rows remain unknown, never proof of absence or spend.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportedHeight {
    NotListed,
    Unconfirmed(i64),
    AtHeight(u64),
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BackendObservation {
    pub target_digest: [u8; 32],
    pub routing_identity: String,
    pub tip_before: u64,
    pub tip_after: u64,
    pub history: ReportedHeight,
    pub output: ReportedHeight,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Coverage {
    NonAtomicComplete,
    NonAtomicIncomplete,
    UnstableSnapshot,
}
impl BackendObservation {
    /// Structural coherence only. Equal tips cannot detect a same-height reorg.
    pub fn coverage(&self) -> Result<Coverage> {
        for row in [self.history, self.output] {
            match row {
                ReportedHeight::AtHeight(h) if h == 0 || h > self.tip_after => {
                    return Err(Error("reported height outside ending tip"))
                }
                ReportedHeight::Unconfirmed(h) if h > 0 => {
                    return Err(Error("unconfirmed history height is positive"))
                }
                _ => (),
            }
        }
        if matches!(self.output, ReportedHeight::Unconfirmed(h) if h != 0) {
            return Err(Error("unconfirmed output height must be zero"));
        }
        if self.history != ReportedHeight::NotListed && self.output != ReportedHeight::NotListed {
            match (self.history, self.output) {
                (ReportedHeight::AtHeight(a), ReportedHeight::AtHeight(b)) if a == b => (),
                (ReportedHeight::Unconfirmed(_), ReportedHeight::Unconfirmed(0)) => (),
                _ => return Err(Error("inconsistent target height")),
            }
        }
        if self.tip_before != self.tip_after {
            return Ok(Coverage::UnstableSnapshot);
        }
        Ok(
            if self.history == ReportedHeight::NotListed || self.output == ReportedHeight::NotListed
            {
                Coverage::NonAtomicIncomplete
            } else {
                Coverage::NonAtomicComplete
            },
        )
    }
    pub fn backend_relative_depth(&self) -> Result<Option<u64>> {
        if self.coverage()? != Coverage::NonAtomicComplete {
            return Ok(None);
        }
        Ok(match self.history {
            ReportedHeight::AtHeight(h) => {
                self.tip_after.checked_sub(h).and_then(|n| n.checked_add(1))
            }
            _ => None,
        })
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Comparison {
    Incomparable,
    NoObservedChange,
    Changed,
}
/// Changes are warnings about indexer reports, never a reorg or spend proof.
pub fn compare(previous: &BackendObservation, next: &BackendObservation) -> Comparison {
    if previous.target_digest != next.target_digest
        || previous.routing_identity != next.routing_identity
    {
        return Comparison::Incomparable;
    }
    if previous.tip_after > next.tip_after
        || previous.history != next.history
        || previous.output != next.output
    {
        Comparison::Changed
    } else {
        Comparison::NoObservedChange
    }
}

#[cfg(test)]
mod tests {
    use super::super::ltc_graph::{CsvDelay, Destination, FeeRate};
    use super::*;
    use bitcoin::{
        absolute::LockTime, consensus::serialize, hashes::Hash, transaction::Version, Amount,
        OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Witness,
    };
    fn fixture() -> (SuppliedLockTransaction, Terms, Graph) {
        let terms = Terms::new(
            super::super::hex_array(
                "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
            )
            .unwrap(),
            super::super::hex_array(
                "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
            )
            .unwrap(),
            5_000_000_001,
            CsvDelay::seconds(7200).unwrap(),
            CsvDelay::seconds(7200).unwrap(),
            FeeRate::sat_per_kvb(1013).unwrap(),
            Destination::p2wpkh([3; 20]),
            Destination::p2wpkh([4; 20]),
        )
        .unwrap();
        let tx = Transaction {
            version: Version::TWO,
            lock_time: LockTime::ZERO,
            input: vec![TxIn {
                previous_output: OutPoint::new(
                    bitcoin::Txid::from_byte_array(core::array::from_fn(|i| {
                        u8::try_from(i).unwrap()
                    })),
                    1,
                ),
                script_sig: ScriptBuf::new(),
                sequence: Sequence(0xffff_fffe),
                witness: Witness::new(),
            }],
            output: vec![
                TxOut {
                    value: Amount::from_sat(1000),
                    script_pubkey: Destination::p2wpkh([6; 20]).script(),
                },
                terms.lock_output(),
            ],
        };
        let lock = SuppliedLockTransaction::decode(&serialize(&tx)).unwrap();
        let graph = Graph::build(&lock, &terms).unwrap();
        (lock, terms, graph)
    }
    #[test]
    fn graph_target_and_every_projected_field_are_bound() {
        let (lock, terms, graph) = fixture();
        let target = LockObservationTarget::from_graph(&lock, &terms, &graph).unwrap();
        assert_eq!(target.vout, 1);
        assert_eq!(target.txid, lock.transaction().compute_txid().to_string());
        assert_ne!(
            hex::decode(&target.txid).unwrap(),
            lock.transaction().compute_txid().to_byte_array()
        );
        let decoded = bitcoin::bech32::segwit::decode(&target.address).unwrap();
        assert_eq!(decoded.0.to_string(), "ltc");
        assert_eq!(decoded.2, hex::decode(&target.script_pubkey[4..]).unwrap());
        target.validate(&lock, &terms, &graph).unwrap();
        for field in 0..10 {
            let mut changed = target.clone();
            match field {
                0 => changed.schema += 1,
                1 => changed.asset = "btc".into(),
                2 => changed.network = "testnet".into(),
                3 => changed.graph_digest.replace_range(0..2, "ff"),
                4 => changed.txid.replace_range(0..2, "ff"),
                5 => changed.vout += 1,
                6 => changed.script_pubkey.replace_range(0..2, "ff"),
                7 => changed.value_atoms += 1,
                8 => changed.address.push('q'),
                _ => changed.target_digest.replace_range(0..2, "ff"),
            }
            assert!(changed.validate(&lock, &terms, &graph).is_err());
        }
        let mut changed = graph.clone();
        changed.refund.input.clear();
        assert!(LockObservationTarget::from_graph(&lock, &terms, &changed).is_err());
        assert!(changed.digest(&lock, &terms).is_err());
        // Fixed public native vector is shared with the TypeScript observer tests.
        assert_eq!(
            target.graph_digest,
            "af4118215adecb2957f62e36543bf0a263d309cf9dbad517c7883e8d59b83b6a"
        );
        assert_eq!(
            target.target_digest,
            "8ed2496300d2b9546ea8d7f5c189b4e573a6a6f7a1bf2960bcade34e9e5d334f"
        );
    }
    #[test]
    fn fixed_width_encoding_vector_is_not_a_graph_derived_vout() {
        // Graph bounds cap derived vout at 255. This exercises only the encoding seam.
        let graph = core::array::from_fn(|i| u8::try_from(i).unwrap());
        let txid = core::array::from_fn(|i| u8::try_from(63 - i).unwrap());
        let mut script = [0x42; 34];
        script[0] = 0;
        script[1] = 0x20;
        let got = target_digest(
            &graph,
            &txid,
            0x01020304,
            0x0102030405060708,
            &script,
            "ltc1qpublicencodingvector",
        )
        .unwrap();
        assert_eq!(
            hex::encode(got),
            "d842d91a9ac8a3ae615bfa09974d87812e4d77cd0701907aadb8d04a30b5afd1"
        );
        for n in 0..6 {
            let mut g = graph;
            let mut t = txid;
            let mut s = script;
            let mut v = 0x01020304;
            let mut a = 0x0102030405060708;
            let mut addr = "ltc1qpublicencodingvector";
            match n {
                0 => g[0] ^= 1,
                1 => t[0] ^= 1,
                2 => v += 1,
                3 => a += 1,
                4 => s[2] ^= 1,
                _ => addr = "ltc1qpublicencodingvectorq",
            }
            assert_ne!(target_digest(&g, &t, v, a, &s, addr).unwrap(), got);
        }
        assert!(target_digest(&graph, &txid, 1, 1, &script, "a\0b").is_err());
    }
    #[test]
    fn structural_reports_preserve_unknown_and_non_atomic_limits() {
        let mut obs = BackendObservation {
            target_digest: [1; 32],
            routing_identity: "public-test-route".into(),
            tip_before: 100,
            tip_after: 100,
            history: ReportedHeight::Unconfirmed(-1),
            output: ReportedHeight::Unconfirmed(0),
        };
        assert_eq!(obs.coverage().unwrap(), Coverage::NonAtomicComplete);
        assert_eq!(obs.backend_relative_depth().unwrap(), None);
        obs.history = ReportedHeight::AtHeight(90);
        assert!(obs.coverage().is_err());
        obs.output = ReportedHeight::AtHeight(90);
        assert_eq!(obs.backend_relative_depth().unwrap(), Some(11));
        obs.output = ReportedHeight::NotListed;
        assert_eq!(obs.coverage().unwrap(), Coverage::NonAtomicIncomplete);
        assert_eq!(obs.backend_relative_depth().unwrap(), None);
        obs.tip_after = 101;
        assert_eq!(obs.coverage().unwrap(), Coverage::UnstableSnapshot);
        let mut next = obs.clone();
        next.routing_identity.push('b');
        assert_eq!(compare(&obs, &next), Comparison::Incomparable);
        next = obs.clone();
        next.tip_after = 99;
        assert_eq!(compare(&obs, &next), Comparison::Changed);
    }
}
