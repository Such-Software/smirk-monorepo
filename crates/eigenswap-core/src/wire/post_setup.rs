//! Post-setup request-response bodies: transfer proof, encrypted signature
//! and cooperative redeem (FSM-58 to FSM-77, XMR-60, XMR-106).
//!
//! Each body is one CBOR item with no length prefix; the sender closes its
//! write side after it (FSM-58).

use crate::{
    crypto::adaptor::EncryptedSignature,
    keys::SwapId,
    params::{POST_SETUP_MAX_REQUEST, POST_SETUP_MAX_RESPONSE},
    wire::cbor::{required, set_once, Decoder, Encoder, WireError},
};

/// The empty acknowledgment: a CBOR array of length zero (FSM-58).
pub const ACKNOWLEDGMENT: &[u8] = &[0x80];

fn check_size(body: &[u8], limit: usize, what: &'static str) -> Result<(), WireError> {
    if body.len() > limit {
        return Err(WireError::TooLarge {
            what,
            actual: body.len(),
            limit,
        });
    }
    Ok(())
}

fn decode_swap_id(decoder: &mut Decoder<'_>) -> Result<SwapId, WireError> {
    Ok(SwapId::from_bytes(
        decoder.fixed_bytes::<16>("swap identifier")?,
    ))
}

/// The maker's hint about its Monero lock transaction (XMR-60, FSM-61).
///
/// Untrusted: the only thing taken from it is which transaction to examine
/// (XMR-61, FSM-64).
#[derive(Clone, PartialEq, Eq)]
pub struct TransferProof {
    /// The Monero transaction identifier, decoded from 64 hex digits.
    pub tx_hash: [u8; 32],
    /// The transaction secret key the maker's wallet reported. Kept in stored
    /// state only; no decision may be based on it (XMR-61).
    pub tx_key: [u8; 32],
}

impl core::fmt::Debug for TransferProof {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("TransferProof { tx_hash: ")?;
        for byte in self.tx_hash {
            write!(f, "{byte:02x}")?;
        }
        f.write_str(", tx_key: <redacted> }")
    }
}

fn hex_digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Validates a Monero transaction hash as exactly 32 bytes of hex (XMR-61).
///
/// SPEC-GAP(FSM-58): FSM-58 says lowercase, XMR-61 says only "32 bytes of
/// hex". Both cases are accepted on receipt; lowercase is emitted. See
/// QUESTIONS.md.
fn decode_tx_hash(text: &str) -> Result<[u8; 32], WireError> {
    let bytes = text.as_bytes();
    if bytes.len() != 64 {
        return Err(WireError::WrongLength {
            what: "Monero transaction hash",
            expected: 64,
            actual: bytes.len(),
        });
    }
    let mut out = [0u8; 32];
    for (slot, pair) in out.iter_mut().zip(bytes.chunks_exact(2)) {
        let invalid =
            WireError::InvalidValue("Monero transaction hash is not hexadecimal (XMR-61)");
        let hi = hex_digit(pair[0]).ok_or_else(|| invalid.clone())?;
        let lo = hex_digit(pair[1]).ok_or(invalid)?;
        *slot = (hi << 4) | lo;
    }
    Ok(out)
}

fn encode_tx_hash(hash: &[u8; 32]) -> String {
    hash.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn encode_transfer_proof(encoder: &mut Encoder, proof: &TransferProof) {
    encoder
        .map(2)
        .text("tx_hash")
        .text(&encode_tx_hash(&proof.tx_hash));
    encoder.text("tx_key").bytes(&proof.tx_key);
}

fn decode_transfer_proof(decoder: &mut Decoder<'_>) -> Result<TransferProof, WireError> {
    let (mut tx_hash, mut tx_key) = (None, None);
    decoder.record(|key, d| match key {
        "tx_hash" => set_once(&mut tx_hash, decode_tx_hash(d.text()?)?, "tx_hash"),
        "tx_key" => set_once(
            &mut tx_key,
            d.fixed_bytes::<32>("transaction key")?,
            "tx_key",
        ),
        _ => Ok(false),
    })?;
    Ok(TransferProof {
        tx_hash: required(tx_hash, "tx_hash")?,
        tx_key: required(tx_key, "tx_key")?,
    })
}

/// The transfer proof request, maker to taker (FSM-61).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransferProofRequest {
    /// The swap the proof belongs to.
    pub swap_id: SwapId,
    /// The hint.
    pub tx_lock_proof: TransferProof,
}

/// Encodes a transfer proof request, as the maker does (FSM-61).
#[must_use]
pub fn encode_transfer_proof_request(request: &TransferProofRequest) -> Vec<u8> {
    let mut encoder = Encoder::new();
    encoder
        .map(2)
        .text("swap_id")
        .bytes(request.swap_id.as_bytes())
        .text("tx_lock_proof");
    encode_transfer_proof(&mut encoder, &request.tx_lock_proof);
    encoder.finish()
}

/// Decodes a transfer proof request (FSM-61, XMR-61). The request is
/// limited to 1 MiB (FSM-58).
pub fn decode_transfer_proof_request(body: &[u8]) -> Result<TransferProofRequest, WireError> {
    check_size(body, POST_SETUP_MAX_REQUEST, "transfer proof request")?;
    let mut decoder = Decoder::new(body);
    let (mut swap_id, mut proof) = (None, None);
    decoder.record(|key, d| match key {
        "swap_id" => set_once(&mut swap_id, decode_swap_id(d)?, "swap_id"),
        "tx_lock_proof" => set_once(
            &mut proof,
            d.nested(decode_transfer_proof)?,
            "tx_lock_proof",
        ),
        _ => Ok(false),
    })?;
    decoder.finish()?;
    Ok(TransferProofRequest {
        swap_id: required(swap_id, "swap_id")?,
        tx_lock_proof: required(proof, "tx_lock_proof")?,
    })
}

/// Decodes the empty acknowledgment: exactly the byte `0x80` (FSM-58).
pub fn decode_acknowledgment(body: &[u8]) -> Result<(), WireError> {
    check_size(body, POST_SETUP_MAX_RESPONSE, "acknowledgment")?;
    let mut decoder = Decoder::new(body);
    decoder.array_exact(0, "acknowledgment")?;
    decoder.finish()
}

/// Encodes the encrypted signature request, taker to maker: the swap
/// identifier and the 162-byte adaptor signature as an array of integers
/// (FSM-68).
#[must_use]
pub fn encode_encrypted_signature_request(
    swap_id: &SwapId,
    signature: &EncryptedSignature,
) -> Vec<u8> {
    let mut encoder = Encoder::new();
    encoder.map(2).text("swap_id").bytes(swap_id.as_bytes());
    encoder
        .text("tx_redeem_encsig")
        .byte_array(&signature.to_bytes());
    encoder.finish()
}

/// Decodes an encrypted signature request, as the maker does (FSM-68).
pub fn decode_encrypted_signature_request(
    body: &[u8],
) -> Result<(SwapId, EncryptedSignature), WireError> {
    check_size(body, POST_SETUP_MAX_REQUEST, "encrypted signature request")?;
    let mut decoder = Decoder::new(body);
    let (mut swap_id, mut signature) = (None, None);
    decoder.record(|key, d| match key {
        "swap_id" => set_once(&mut swap_id, decode_swap_id(d)?, "swap_id"),
        "tx_redeem_encsig" => {
            let bytes = d.byte_array::<162>("adaptor signature")?;
            set_once(
                &mut signature,
                EncryptedSignature::from_bytes(bytes)?,
                "tx_redeem_encsig",
            )
        }
        _ => Ok(false),
    })?;
    decoder.finish()?;
    Ok((
        required(swap_id, "swap_id")?,
        required(signature, "tx_redeem_encsig")?,
    ))
}

/// Encodes the cooperative redeem request: a map with the swap identifier
/// only (FSM-74, XMR-105).
#[must_use]
pub fn encode_cooperative_redeem_request(swap_id: &SwapId) -> Vec<u8> {
    let mut encoder = Encoder::new();
    encoder.map(1).text("swap_id").bytes(swap_id.as_bytes());
    encoder.finish()
}

/// Why the maker refused a cooperative redeem (FSM-74, XMR-106).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RejectReason {
    /// The maker has no record of the swap.
    UnknownSwap,
    /// The request is considered malicious (wrong peer, or the 25 percent rule).
    MaliciousRequest,
    /// The maker's swap is not in the punished state.
    SwapInvalidState,
}

/// The maker's answer to a cooperative redeem request (FSM-74).
#[derive(Clone, PartialEq, Eq)]
pub enum CooperativeRedeemResponse {
    /// The maker reveals `s_a`. The variant name is spelled `Fullfilled` on
    /// the wire.
    Fullfilled {
        /// The swap the answer is for; must match the request (FSM-77).
        swap_id: SwapId,
        /// `s_a` as 32 little-endian bytes, not yet validated (XMR-107).
        s_a: [u8; 32],
        /// The maker's transfer proof for the lock transaction (XMR-108).
        lock_transfer_proof: TransferProof,
    },
    /// The maker refuses.
    Rejected {
        /// The swap the answer is for.
        swap_id: SwapId,
        /// The stated reason.
        reason: RejectReason,
    },
}

impl core::fmt::Debug for CooperativeRedeemResponse {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::Fullfilled {
                swap_id,
                lock_transfer_proof,
                ..
            } => f
                .debug_struct("Fullfilled")
                .field("swap_id", swap_id)
                .field("lock_transfer_proof", lock_transfer_proof)
                .finish_non_exhaustive(),
            Self::Rejected { swap_id, reason } => f
                .debug_struct("Rejected")
                .field("swap_id", swap_id)
                .field("reason", reason)
                .finish(),
        }
    }
}

/// Encodes a cooperative redeem response, as the maker does (FSM-74).
#[must_use]
pub fn encode_cooperative_redeem_response(response: &CooperativeRedeemResponse) -> Vec<u8> {
    let mut encoder = Encoder::new();
    match response {
        CooperativeRedeemResponse::Fullfilled {
            swap_id,
            s_a,
            lock_transfer_proof,
        } => {
            encoder
                .map(1)
                .text("Fullfilled")
                .map(3)
                .text("swap_id")
                .bytes(swap_id.as_bytes());
            encoder
                .text("s_a")
                .byte_array(s_a)
                .text("lock_transfer_proof");
            encode_transfer_proof(&mut encoder, lock_transfer_proof);
        }
        CooperativeRedeemResponse::Rejected { swap_id, reason } => {
            encoder
                .map(1)
                .text("Rejected")
                .map(2)
                .text("swap_id")
                .bytes(swap_id.as_bytes());
            encoder.text("reason").text(match reason {
                RejectReason::UnknownSwap => "UnknownSwap",
                RejectReason::MaliciousRequest => "MaliciousRequest",
                RejectReason::SwapInvalidState => "SwapInvalidState",
            });
        }
    }
    encoder.finish()
}

/// Decodes a cooperative redeem response (FSM-74, XMR-106). The response
/// is limited to 10 MiB (FSM-58).
pub fn decode_cooperative_redeem_response(
    body: &[u8],
) -> Result<CooperativeRedeemResponse, WireError> {
    const WHAT: &str = "cooperative redeem response";
    check_size(body, POST_SETUP_MAX_RESPONSE, WHAT)?;
    let mut decoder = Decoder::new(body);
    let entries = decoder.map()?;
    if entries != 1 {
        return Err(WireError::WrongLength {
            what: WHAT,
            expected: 1,
            actual: entries,
        });
    }
    let response = match decoder.text()? {
        "Fullfilled" => {
            let (mut swap_id, mut s_a, mut proof) = (None, None, None);
            decoder.nested(|d| {
                d.record(|key, d| match key {
                    "swap_id" => set_once(&mut swap_id, decode_swap_id(d)?, "swap_id"),
                    "s_a" => set_once(&mut s_a, d.byte_array::<32>("s_a")?, "s_a"),
                    "lock_transfer_proof" => set_once(
                        &mut proof,
                        d.nested(decode_transfer_proof)?,
                        "lock_transfer_proof",
                    ),
                    _ => Ok(false),
                })
            })?;
            CooperativeRedeemResponse::Fullfilled {
                swap_id: required(swap_id, "swap_id")?,
                s_a: required(s_a, "s_a")?,
                lock_transfer_proof: required(proof, "lock_transfer_proof")?,
            }
        }
        "Rejected" => {
            let (mut swap_id, mut reason) = (None, None);
            decoder.nested(|d| {
                d.record(|key, d| match key {
                    "swap_id" => set_once(&mut swap_id, decode_swap_id(d)?, "swap_id"),
                    "reason" => {
                        let value = match d.text()? {
                            "UnknownSwap" => RejectReason::UnknownSwap,
                            "MaliciousRequest" => RejectReason::MaliciousRequest,
                            "SwapInvalidState" => RejectReason::SwapInvalidState,
                            _ => return Err(WireError::UnknownVariant("reject reason")),
                        };
                        set_once(&mut reason, value, "reason")
                    }
                    _ => Ok(false),
                })
            })?;
            CooperativeRedeemResponse::Rejected {
                swap_id: required(swap_id, "swap_id")?,
                reason: required(reason, "reason")?,
            }
        }
        _ => return Err(WireError::UnknownVariant(WHAT)),
    };
    decoder.finish()?;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};

    use super::*;
    use crate::{
        crypto::adaptor,
        keys::{BitcoinSecretKey, CrossCurveSecret},
    };

    fn swap_id() -> SwapId {
        SwapId::from_bytes([0x5a; 16])
    }

    fn proof() -> TransferProof {
        TransferProof {
            tx_hash: [0xab; 32],
            tx_key: [0x07; 32],
        }
    }

    fn encsig() -> EncryptedSignature {
        let mut rng = ChaCha20Rng::from_seed([0xe5; 32]);
        adaptor::encrypted_sign(
            &BitcoinSecretKey::random(&mut rng),
            &CrossCurveSecret::random(&mut rng).public_secp(),
            &[1; 32],
        )
    }

    #[test]
    fn transfer_proof_request_layout() {
        // FSM-61, FSM-58: 16-byte swap identifier, hash as 64 lowercase hex characters, key as 32 bytes.
        let request = TransferProofRequest {
            swap_id: swap_id(),
            tx_lock_proof: proof(),
        };
        let wire = encode_transfer_proof_request(&request);
        let mut expected = vec![0xa2, 0x67];
        expected.extend_from_slice(b"swap_id");
        expected.push(0x50);
        expected.extend_from_slice(&[0x5a; 16]);
        expected.push(0x6d);
        expected.extend_from_slice(b"tx_lock_proof");
        expected.extend_from_slice(&[0xa2, 0x67]);
        expected.extend_from_slice(b"tx_hash");
        expected.extend_from_slice(&[0x78, 0x40]);
        expected.extend_from_slice("ab".repeat(32).as_bytes());
        expected.push(0x66);
        expected.extend_from_slice(b"tx_key");
        expected.extend_from_slice(&[0x58, 0x20]);
        expected.extend_from_slice(&[0x07; 32]);
        assert_eq!(wire, expected);
        assert_eq!(decode_transfer_proof_request(&wire), Ok(request));
    }

    #[test]
    fn transfer_proof_hash_must_be_32_bytes_of_hex() {
        // XMR-61.
        let with_hash = |hash: &str| {
            let mut encoder = Encoder::new();
            encoder
                .map(2)
                .text("swap_id")
                .bytes(&[1; 16])
                .text("tx_lock_proof");
            encoder
                .map(2)
                .text("tx_hash")
                .text(hash)
                .text("tx_key")
                .bytes(&[2; 32]);
            encoder.finish()
        };
        assert!(decode_transfer_proof_request(&with_hash(&"0f".repeat(32))).is_ok());
        // Uppercase digits name the same 32 bytes.
        assert_eq!(
            decode_transfer_proof_request(&with_hash(&"0F".repeat(32)))
                .map(|r| r.tx_lock_proof.tx_hash),
            Ok([0x0f; 32])
        );
        for bad in [
            String::new(),
            "0f".repeat(31),
            "0f".repeat(33),
            "0g".repeat(32),
            format!("{}zz", "0f".repeat(31)),
            " ".repeat(64),
        ] {
            assert!(
                decode_transfer_proof_request(&with_hash(&bad)).is_err(),
                "{bad:?}"
            );
        }
        // Wrong shapes: swap identifier as text, key as an array of integers, key of 31 bytes.
        let mut encoder = Encoder::new();
        encoder
            .map(2)
            .text("swap_id")
            .text("not-bytes")
            .text("tx_lock_proof");
        encoder
            .map(2)
            .text("tx_hash")
            .text(&"0f".repeat(32))
            .text("tx_key")
            .bytes(&[2; 32]);
        assert!(matches!(
            decode_transfer_proof_request(&encoder.finish()).unwrap_err(),
            WireError::UnexpectedType { .. }
        ));
        let mut encoder = Encoder::new();
        encoder
            .map(2)
            .text("swap_id")
            .bytes(&[1; 16])
            .text("tx_lock_proof");
        encoder
            .map(2)
            .text("tx_hash")
            .text(&"0f".repeat(32))
            .text("tx_key")
            .byte_array(&[2; 32]);
        assert!(matches!(
            decode_transfer_proof_request(&encoder.finish()).unwrap_err(),
            WireError::UnexpectedType { .. }
        ));
        let mut encoder = Encoder::new();
        encoder
            .map(2)
            .text("swap_id")
            .bytes(&[1; 15])
            .text("tx_lock_proof");
        encoder
            .map(2)
            .text("tx_hash")
            .text(&"0f".repeat(32))
            .text("tx_key")
            .bytes(&[2; 32]);
        assert!(matches!(
            decode_transfer_proof_request(&encoder.finish()).unwrap_err(),
            WireError::WrongLength {
                expected: 16,
                actual: 15,
                ..
            }
        ));
        // A missing proof.
        let mut encoder = Encoder::new();
        encoder.map(1).text("swap_id").bytes(&[1; 16]);
        assert_eq!(
            decode_transfer_proof_request(&encoder.finish()).unwrap_err(),
            WireError::MissingKey("tx_lock_proof")
        );
    }

    #[test]
    fn acknowledgment_is_the_single_byte_0x80() {
        // FSM-58.
        assert_eq!(ACKNOWLEDGMENT, &[0x80]);
        assert_eq!(decode_acknowledgment(ACKNOWLEDGMENT), Ok(()));
        for bad in [
            &[][..],
            &[0xf6],
            &[0xa0],
            &[0x80, 0x80],
            &[0x81, 0x00],
            &[0x40],
        ] {
            assert!(decode_acknowledgment(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn encrypted_signature_request_layout() {
        // FSM-68: the adaptor signature is an array of 162 integers, not a byte string.
        let signature = encsig();
        let wire = encode_encrypted_signature_request(&swap_id(), &signature);
        let mut prefix = vec![0xa2, 0x67];
        prefix.extend_from_slice(b"swap_id");
        prefix.push(0x50);
        prefix.extend_from_slice(&[0x5a; 16]);
        prefix.push(0x70);
        prefix.extend_from_slice(b"tx_redeem_encsig");
        prefix.extend_from_slice(&[0x98, 0xa2]);
        assert_eq!(&wire[..prefix.len()], &prefix[..]);
        assert_eq!(
            decode_encrypted_signature_request(&wire),
            Ok((swap_id(), signature.clone()))
        );
        // The same bytes on every retry (FSM-72).
        assert_eq!(
            encode_encrypted_signature_request(&swap_id(), &signature),
            wire
        );
    }

    #[test]
    fn cooperative_redeem_layouts() {
        // FSM-74: the request has the swap identifier only.
        let mut expected = vec![0xa1, 0x67];
        expected.extend_from_slice(b"swap_id");
        expected.push(0x50);
        expected.extend_from_slice(&[0x5a; 16]);
        assert_eq!(encode_cooperative_redeem_request(&swap_id()), expected);

        let fulfilled = CooperativeRedeemResponse::Fullfilled {
            swap_id: swap_id(),
            s_a: [0x09; 32],
            lock_transfer_proof: proof(),
        };
        let wire = encode_cooperative_redeem_response(&fulfilled);
        // The variant name is spelled with a double "l" (FSM-74), and `s_a` is an array of 32 integers.
        assert_eq!(
            &wire[..12],
            &[0xa1, 0x6a, b'F', b'u', b'l', b'l', b'f', b'i', b'l', b'l', b'e', b'd']
        );
        let s_a = wire
            .windows(4)
            .position(|window| window == [0x63, b's', b'_', b'a'])
            .expect("present");
        assert_eq!(&wire[s_a + 4..s_a + 6], &[0x98, 0x20]);
        assert_eq!(decode_cooperative_redeem_response(&wire), Ok(fulfilled));

        for reason in [
            RejectReason::UnknownSwap,
            RejectReason::MaliciousRequest,
            RejectReason::SwapInvalidState,
        ] {
            let rejected = CooperativeRedeemResponse::Rejected {
                swap_id: swap_id(),
                reason,
            };
            let wire = encode_cooperative_redeem_response(&rejected);
            assert_eq!(decode_cooperative_redeem_response(&wire), Ok(rejected));
        }
    }

    #[test]
    fn cooperative_redeem_refuses_unknown_shapes() {
        let mut encoder = Encoder::new();
        encoder.map(1).text("Fulfilled").map(0);
        assert_eq!(
            decode_cooperative_redeem_response(&encoder.finish()).unwrap_err(),
            WireError::UnknownVariant("cooperative redeem response")
        );
        let mut encoder = Encoder::new();
        encoder
            .map(1)
            .text("Rejected")
            .map(2)
            .text("swap_id")
            .bytes(&[1; 16])
            .text("reason")
            .text("Bored");
        assert_eq!(
            decode_cooperative_redeem_response(&encoder.finish()).unwrap_err(),
            WireError::UnknownVariant("reject reason")
        );
        let mut encoder = Encoder::new();
        encoder
            .map(1)
            .text("Fullfilled")
            .map(2)
            .text("swap_id")
            .bytes(&[1; 16])
            .text("s_a")
            .bytes(&[0; 32]);
        assert!(matches!(
            decode_cooperative_redeem_response(&encoder.finish()).unwrap_err(),
            WireError::UnexpectedType { .. }
        ));
        let mut encoder = Encoder::new();
        encoder
            .map(1)
            .text("Fullfilled")
            .map(2)
            .text("swap_id")
            .bytes(&[1; 16])
            .text("s_a")
            .byte_array(&[0; 32]);
        assert_eq!(
            decode_cooperative_redeem_response(&encoder.finish()).unwrap_err(),
            WireError::MissingKey("lock_transfer_proof")
        );
        assert!(decode_cooperative_redeem_response(&[0x80]).is_err());
    }

    #[test]
    fn size_limits_and_totality() {
        // FSM-58: 1 MiB requests, 10 MiB responses.
        assert!(matches!(
            decode_transfer_proof_request(&vec![0u8; POST_SETUP_MAX_REQUEST + 1]).unwrap_err(),
            WireError::TooLarge { .. }
        ));
        assert!(matches!(
            decode_cooperative_redeem_response(&vec![0u8; POST_SETUP_MAX_RESPONSE + 1])
                .unwrap_err(),
            WireError::TooLarge { .. }
        ));
        let good = encode_transfer_proof_request(&TransferProofRequest {
            swap_id: swap_id(),
            tx_lock_proof: proof(),
        });
        for cut in 0..good.len() {
            assert!(decode_transfer_proof_request(&good[..cut]).is_err());
        }
        let mut trailing = good.clone();
        trailing.push(0);
        assert_eq!(
            decode_transfer_proof_request(&trailing).unwrap_err(),
            WireError::TrailingBytes
        );
        let mut rng = ChaCha20Rng::from_seed([0xe6; 32]);
        for _ in 0..3000 {
            let mut noise = vec![0u8; usize::try_from(rng.next_u32() % 80).expect("small")];
            rng.fill_bytes(&mut noise);
            let _ = decode_transfer_proof_request(&noise);
            let _ = decode_cooperative_redeem_response(&noise);
            let _ = decode_acknowledgment(&noise);
            let _ = decode_encrypted_signature_request(&noise);
            let mut corrupted = good.clone();
            let index = usize::try_from(rng.next_u32()).expect("fits") % corrupted.len();
            corrupted[index] ^= 1 << (rng.next_u32() % 8);
            let _ = decode_transfer_proof_request(&corrupted);
        }
        // The transaction key never appears in debug output (XMR-20 spirit: it is the maker's secret).
        assert!(!format!("{:?}", proof()).contains("0707"));
    }
}
