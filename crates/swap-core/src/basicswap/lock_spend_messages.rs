//! Private canonical kind-9 MSG4. No delivery or producer export API.
use k256::elliptic_curve::scalar::IsHigh;
use super::{Error, Result};
use zeroize::Zeroizing;
const MAX_CLAIM_BYTES: usize = 32_768;
// kind + bid field + maximum claim field + 97-byte v8 proof field.
const MAX_FRAME_BYTES: usize = 1 + (1 + 1 + 28) + (1 + 3 + MAX_CLAIM_BYTES) + (1 + 1 + 97);
pub(super) struct LockSpendMessage {
    pub(super) bid: [u8; 28],
    pub(super) claim: Vec<u8>,
    pub(super) compact: Zeroizing<Vec<u8>>,
}
fn varint(mut n: usize, out: &mut Vec<u8>) {
    while n >= 128 {
        out.push(u8::try_from(n & 127).expect("seven-bit varint") | 128);
        n >>= 7;
    }
    out.push(u8::try_from(n).expect("final seven-bit varint"));
}
fn read(b: &[u8], at: &mut usize) -> Result<usize> {
    let start = *at;
    let mut n = 0usize;
    for shift in [0, 7, 14] {
        let v = *b.get(*at).ok_or(Error("MSG4 truncated length"))?;
        *at += 1;
        n |= usize::from(v & 127) << shift;
        if v & 128 == 0 {
            if *at - start > 1 && v == 0 {
                return Err(Error("MSG4 noncanonical length"));
            }
            return Ok(n);
        }
    }
    Err(Error("MSG4 length overflow"))
}
impl LockSpendMessage {
    pub(super) fn encode(&self) -> Result<Zeroizing<Vec<u8>>> {
        if self.bid == [0; 28]
            || self.claim.is_empty()
            || self.claim.len() > MAX_CLAIM_BYTES
            || !matches!(self.compact.len(), 64 | 97)
        {
            return Err(Error("MSG4 field bound"));
        }
        let tx: bitcoin::Transaction = bitcoin::consensus::deserialize(&self.claim)
            .map_err(|_| Error("MSG4 claim invalid"))?;
        if bitcoin::consensus::serialize(&tx) != self.claim
            || tx.input.iter().any(|i| !i.witness.is_empty())
        {
            return Err(Error("MSG4 claim noncanonical or witnessed"));
        }
        let signature = if self.compact.len() == 97 {
            k256::ecdsa::VerifyingKey::from_sec1_bytes(&self.compact[..33])
                .map_err(|_| Error("MSG4 proof key invalid"))?;
            &self.compact[33..]
        } else {
            self.compact.as_slice()
        };
        let sig = k256::ecdsa::Signature::from_slice(signature)
            .map_err(|_| Error("MSG4 compact invalid"))?;
        if sig.s().is_high().into() {
            return Err(Error("MSG4 compact high S"));
        }
        let mut out = Zeroizing::new(Vec::with_capacity(self.claim.len() + 134));
        out.push(9);
        for (tag, v) in [
            (10, self.bid.as_slice()),
            (18, self.claim.as_slice()),
            (26, self.compact.as_slice()),
        ] {
            out.push(tag);
            varint(v.len(), &mut out);
            out.extend_from_slice(v);
        }
        Ok(out)
    }
    pub(super) fn decode(b: &[u8]) -> Result<Self> {
        if b.len() > MAX_FRAME_BYTES || b.first() != Some(&9) {
            return Err(Error("MSG4 bound or kind"));
        }
        let mut at = 1;
        let mut fields = Vec::with_capacity(3);
        for tag in [10, 18, 26] {
            if b.get(at) != Some(&tag) {
                return Err(Error("MSG4 unique fields required"));
            }
            at += 1;
            let n = read(b, &mut at)?;
            let end = at.checked_add(n).ok_or(Error("MSG4 overflow"))?;
            fields.push(b.get(at..end).ok_or(Error("MSG4 truncated field"))?);
            at = end;
        }
        if at != b.len() {
            return Err(Error("MSG4 trailing fields"));
        }
        let m = Self {
            bid: fields[0].try_into().map_err(|_| Error("MSG4 Bid length"))?,
            claim: fields[1].to_vec(),
            compact: Zeroizing::new(fields[2].to_vec()),
        };
        if m.encode()?.as_slice() != b {
            return Err(Error("MSG4 noncanonical encoding"));
        }
        Ok(m)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::{absolute::LockTime, transaction::Version, Amount, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Witness};

    fn claim(script_len: usize) -> Vec<u8> {
        bitcoin::consensus::serialize(&Transaction {
            version: Version::TWO,
            lock_time: LockTime::ZERO,
            input: vec![TxIn { previous_output: OutPoint::null(), script_sig: ScriptBuf::new(), sequence: Sequence::MAX, witness: Witness::default() }],
            output: vec![TxOut { value: Amount::from_sat(1), script_pubkey: ScriptBuf::from_bytes(vec![0; script_len]) }],
        })
    }

    #[test]
    fn v8_and_legacy_frames_round_trip_through_exact_bounded_codec() {
        let proof = hex::decode("02b2c30c0e6fcacf8f765a70b277f4bf7666c4ae8f227484f8f07114e8c8655857ea37fb2fc3091a4200907e47f9934dfd5f73fe462380848b023ebc4e04797b06734948729ea64f8a8b8bbb45de50988c598f1f963e9b10b04e18070efb5b3664").unwrap();
        for bytes in [&proof[..], &proof[33..]] {
            let message = LockSpendMessage { bid: [1; 28], claim: claim(1), compact: Zeroizing::new(bytes.to_vec()) };
            let encoded = message.encode().unwrap();
            assert_eq!(LockSpendMessage::decode(&encoded).unwrap().compact.as_slice(), bytes);
        }
        let max_claim = claim(MAX_CLAIM_BYTES - 62);
        assert_eq!(max_claim.len(), MAX_CLAIM_BYTES);
        let message = LockSpendMessage { bid: [1; 28], claim: max_claim, compact: Zeroizing::new(proof) };
        let encoded = message.encode().unwrap();
        assert_eq!(encoded.len(), MAX_FRAME_BYTES);
        assert!(LockSpendMessage::decode(&encoded).is_ok());
        let mut too_long = encoded.to_vec();
        too_long.push(0);
        assert!(LockSpendMessage::decode(&too_long).is_err());
    }
}
