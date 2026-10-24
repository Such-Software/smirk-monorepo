//! Private canonical kind-9 MSG4. No delivery or producer export API.
use k256::elliptic_curve::scalar::IsHigh;
use super::{Error, Result};
use zeroize::Zeroizing;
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
            || self.claim.len() > 32768
            || self.compact.len() != 64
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
        let sig = k256::ecdsa::Signature::from_slice(&self.compact)
            .map_err(|_| Error("MSG4 compact invalid"))?;
        if sig.s().is_high().into() {
            return Err(Error("MSG4 compact high S"));
        }
        let mut out = Zeroizing::new(Vec::with_capacity(self.claim.len() + 101));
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
        if b.len() > 32896 || b.first() != Some(&9) {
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
