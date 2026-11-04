//! Non-release synthetic harness only. No caller-selected key/message/Y.
use super::*;
use crate::basicswap::otves_statement::Purpose;
fn derive(entropy: &[u8; 32], label: u8) -> Scalar {
    for counter in 0u32..1024 {
        let mut h = Sha256::new();
        h.update(b"Smirk synthetic OtVES fixture v2\0");
        h.update(entropy);
        h.update([label]);
        h.update(counter.to_be_bytes());
        let bytes: [u8; 32] = h.finalize().into();
        if let Ok(s) = canonical(&bytes) {
            return s;
        }
    }
    panic!("synthetic entropy exhausted")
}
pub(super) fn input(entropy: &[u8; 32]) -> Result<(Input, Share)> {
    let x = Zeroizing::new(derive(entropy, 1));
    let y = Share(Zeroizing::new(derive(entropy, 2)));
    let mut bytes = DOMAIN.to_vec();
    bytes.extend_from_slice(&7u32.to_be_bytes());
    bytes.extend_from_slice(&[1, 2, 1]);
    // Fixture bytes are explicitly not authenticated protocol admission.
    bytes.extend_from_slice(&[9; 32]);
    for id in [2, 3, 4] {
        bytes.extend_from_slice(&[id; 28]);
    }
    for label in [3, 4] {
        bytes.extend_from_slice(&encode(
            ProjectivePoint::GENERATOR * derive(entropy, label),
        )?);
    }
    for label in [5, 6] {
        bytes.extend_from_slice(&encode(ProjectivePoint::GENERATOR * derive(entropy, label))?[1..]);
    }
    bytes.extend_from_slice(&2000u64.to_be_bytes());
    let signer = encode(ProjectivePoint::GENERATOR * *x)?;
    bytes.extend_from_slice(&signer);
    bytes.extend_from_slice(&encode(ProjectivePoint::GENERATOR * *y.0)?);
    let message: [u8; 32] =
        Sha256::digest(b"synthetic fixed transaction hash; never an actual transaction").into();
    bytes.extend_from_slice(&message);
    bytes.extend_from_slice(&[7; 32]);
    let statement = BoundStatement {
        bytes,
        session: [9; 32],
        key: signer,
        purpose: Purpose::RefundSpendAdaptor,
        deadline: 2000,
        checked_at: 1000,
    };
    Ok((Input::synthetic(*x, &statement)?, y))
}
/// Public artifacts for an isolated pipe only. Do not retain ciphertext together
/// with completed signature: that pair intentionally permits share extraction.
pub(crate) fn run(entropy: &[u8; 32], foreign: Option<&[u8]>) -> Result<Vec<u8>> {
    let (input, share) = input(entropy)?;
    let own = produce(&input)?;
    let ct = foreign.unwrap_or(&own);
    let signature = decrypt(ct, &input.signer, &input.encryption, &input.message, &share)?;
    if !extract(
        ct,
        &input.signer,
        &input.encryption,
        &input.message,
        &signature,
    )?
    .matches(&input.encryption)
    {
        return Err(Error("synthetic extraction differs"));
    }
    let mut output = Vec::new();
    output.extend_from_slice(&input.signer);
    output.extend_from_slice(&input.encryption);
    output.extend_from_slice(&input.message);
    output.extend_from_slice(&input.statement);
    output.extend_from_slice(ct);
    output.extend_from_slice(&signature);
    Ok(output)
}
