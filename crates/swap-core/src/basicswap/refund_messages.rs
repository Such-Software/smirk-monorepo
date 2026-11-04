//! Private canonical MSG3 codec, no caller-selected protobuf fields.
#![allow(dead_code)] // Closed typed receiver; no application caller.
use k256::elliptic_curve::scalar::IsHigh;
use super::{Error, Result};
use zeroize::Zeroizing;
pub(super) struct RefundMessage {
    pub(super) bid: [u8; 28],
    pub(super) adaptor: [u8; 196],
    pub(super) plain: Zeroizing<Vec<u8>>,
}
fn varint(mut n: usize, out: &mut Vec<u8>) {
    while n >= 128 {
        out.push(u8::try_from(n & 127).expect("seven bits") | 128);
        n >>= 7;
    }
    out.push(u8::try_from(n).expect("final seven bits"));
}
fn read(input: &[u8], at: &mut usize) -> Result<usize> {
    let start = *at;
    let mut n = 0usize;
    for shift in [0, 7, 14] {
        let b = *input.get(*at).ok_or(Error("MSG3 truncated length"))?;
        *at += 1;
        n |= usize::from(b & 127) << shift;
        if b & 128 == 0 {
            if *at - start > 1 && b == 0 {
                return Err(Error("MSG3 noncanonical length"));
            }
            return Ok(n);
        }
    }
    Err(Error("MSG3 length overflow"))
}
fn shape(plain: &[u8]) -> Result<()> {
    use k256::ecdsa::Signature;
    if !(9..=72).contains(&plain.len()) || plain.last() != Some(&1) {
        return Err(Error("MSG3 plain signature shape"));
    }
    let der = &plain[..plain.len() - 1];
    let sig = Signature::from_der(der).map_err(|_| Error("MSG3 DER invalid"))?;
    if sig.s().is_high().into() || sig.to_der().as_bytes() != der {
        return Err(Error("MSG3 DER noncanonical"));
    }
    Ok(())
}
impl RefundMessage {
    pub(super) fn encode(&self) -> Result<Zeroizing<Vec<u8>>> {
        shape(&self.plain)?;
        if self.bid == [0; 28] {
            return Err(Error("MSG3 missing Bid"));
        }
        let mut out = Zeroizing::new(vec![8]);
        for (tag, value) in [
            (10, self.bid.as_slice()),
            (18, self.adaptor.as_slice()),
            (26, self.plain.as_slice()),
        ] {
            out.push(tag);
            varint(value.len(), &mut out);
            out.extend_from_slice(value);
        }
        Ok(out)
    }
    pub(super) fn decode(input: &[u8]) -> Result<Self> {
        if input.len() > 306 || input.first() != Some(&8) {
            return Err(Error("MSG3 bound or kind"));
        }
        let mut at = 1;
        let mut fields = Vec::with_capacity(3);
        for tag in [10, 18, 26] {
            if input.get(at) != Some(&tag) {
                return Err(Error("MSG3 unique canonical fields required"));
            }
            at += 1;
            let n = read(input, &mut at)?;
            let end = at.checked_add(n).ok_or(Error("MSG3 length overflow"))?;
            fields.push(input.get(at..end).ok_or(Error("MSG3 truncated field"))?);
            at = end;
        }
        if at != input.len() {
            return Err(Error("MSG3 trailing fields"));
        }
        let value = Self {
            bid: fields[0].try_into().map_err(|_| Error("MSG3 Bid length"))?,
            adaptor: fields[1]
                .try_into()
                .map_err(|_| Error("MSG3 adaptor length"))?,
            plain: Zeroizing::new(fields[2].to_vec()),
        };
        if value.encode()?.as_slice() != input {
            return Err(Error("MSG3 noncanonical encoding"));
        }
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_refund_canonical_codec_rejects_ambiguous_or_unbounded_fields() {
        // Public algebraic scalars test DER shape, not a valid transaction signature.
        let mut r = [0; 32];
        r[31] = 1;
        let mut s = [0; 32];
        s[31] = 2;
        let signature = k256::ecdsa::Signature::from_scalars(r, s).unwrap();
        let mut plain = signature.to_der().as_bytes().to_vec();
        plain.push(1);
        let message = RefundMessage {
            bid: [7; 28],
            adaptor: [9; 196],
            plain: Zeroizing::new(plain),
        };
        let wire = message.encode().unwrap();
        let decoded = RefundMessage::decode(&wire).unwrap();
        assert_eq!(decoded.encode().unwrap().as_slice(), wire.as_slice());
        let mut mutations = Vec::new();
        for length in [0, 1, 30, wire.len() - 1] {
            mutations.push(wire[..length].to_vec());
        }
        let mut trailing = wire.to_vec();
        trailing.extend_from_slice(&[10, 0]);
        mutations.push(trailing);
        let mut duplicate = wire.to_vec();
        duplicate[31] = 10;
        mutations.push(duplicate);
        let mut nonminimal = wire.to_vec();
        nonminimal.splice(2..3, [0x9c, 0]);
        mutations.push(nonminimal);
        let mut wrong_type = wire.to_vec();
        *wrong_type.last_mut().unwrap() = 2;
        mutations.push(wrong_type);
        let mut wrong_kind = wire.to_vec();
        wrong_kind[0] = 9;
        mutations.push(wrong_kind);
        mutations.push(vec![0; 307]);
        for invalid in mutations {
            assert!(RefundMessage::decode(&invalid).is_err());
        }
    }
}
