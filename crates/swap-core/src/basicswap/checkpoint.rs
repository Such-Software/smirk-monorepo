//! Private bounded checkpoint codec; callers own schema, AAD and write ordering.
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use k256::elliptic_curve::rand_core::CryptoRngCore;
use serde::{de::DeserializeOwned, Serialize};
use zeroize::Zeroizing;

pub const MAX_CHECKPOINT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Debug)]
pub(super) enum CodecError {
    Encoding,
    LengthOverflow,
    Entropy,
    Encryption,
    Length,
    Authentication,
    Decoding,
}

pub(super) fn encode<T: Serialize>(
    state: &T,
    key: &[u8; 32],
    aad: &[u8],
    rng: &mut impl CryptoRngCore,
) -> Result<Vec<u8>, CodecError> {
    // A fixed slice bounds serialization without reallocating plaintext.
    let mut plaintext = Zeroizing::new(vec![0; MAX_CHECKPOINT_BYTES - 40]);
    let length = {
        let mut writer = std::io::Cursor::new(plaintext.as_mut_slice());
        serde_json::to_writer(&mut writer, state).map_err(|_| CodecError::Encoding)?;
        usize::try_from(writer.position()).map_err(|_| CodecError::LengthOverflow)?
    };
    plaintext.truncate(length);
    let mut nonce = [0; 24];
    rng.try_fill_bytes(&mut nonce)
        .map_err(|_| CodecError::Entropy)?;
    let encrypted = XChaCha20Poly1305::new(key.into())
        .encrypt(
            &XNonce::from(nonce),
            Payload {
                msg: &plaintext,
                aad,
            },
        )
        .map_err(|_| CodecError::Encryption)?;
    let mut bytes = nonce.to_vec();
    bytes.extend_from_slice(&encrypted);
    Ok(bytes)
}

pub(super) fn decode<T: DeserializeOwned>(
    bytes: &[u8],
    key: &[u8; 32],
    aad: &[u8],
) -> Result<T, CodecError> {
    if !(40..=MAX_CHECKPOINT_BYTES).contains(&bytes.len()) {
        return Err(CodecError::Length);
    }
    let nonce: [u8; 24] = bytes[..24].try_into().expect("checked nonce length");
    let plaintext = Zeroizing::new(
        XChaCha20Poly1305::new(key.into())
            .decrypt(
                &XNonce::from(nonce),
                Payload {
                    msg: &bytes[24..],
                    aad,
                },
            )
            .map_err(|_| CodecError::Authentication)?,
    );
    serde_json::from_slice(&plaintext).map_err(|_| CodecError::Decoding)
}
