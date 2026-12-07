//! Verify the taker's lock proposal before making any maker signature.
use std::time::Duration;

use eigenswap_core::{
    bitcoin::{
        fees::{lock_fee_floor, maker_lock_fee_estimate},
        lock::CheckedLock,
        script::SharedScript,
    },
    keys::SecpPublicKey,
    params::MAX_LOCK_INPUTS,
    wire::setup::{decode_message2, Envelope, SetupError},
};
use eigenswap_regtest::guard::Environment;

use crate::{intake::PreparedIntake, inventory::Inventory};

/// Validate SET-48 and SET-50 against the amount previously agreed on this
/// stream. A missing or unconfirmed prevout does not establish funding.
pub async fn verify_and_reserve_lock(
    env: &mut Environment,
    inventory: &mut Inventory,
    payload: &[u8],
    intake: &PreparedIntake,
    maker_key: &SecpPublicKey,
    maker_rate_sat_per_vb: u64,
) -> Result<CheckedLock, SetupError> {
    let lock = verify_lock_payload(payload, intake, maker_key, maker_rate_sat_per_vb)?;
    tokio::time::timeout(Duration::from_secs(45), async {
        for (input, prevout) in lock.unsigned().inputs.iter().zip(lock.prevouts()) {
            let outputs = env
                .electrum
                .unspent(&prevout.script_pubkey)
                .await
                .map_err(|_| SetupError::LockInputVerificationInconclusive)?;
            let found = outputs
                .iter()
                .find(|output| output.outpoint == input.previous_output)
                .ok_or(SetupError::LockInputVerificationInconclusive)?;
            if found.value != prevout.value {
                return Err(SetupError::LockInputVerificationFailed);
            }
            if found.height.is_none() {
                return Err(SetupError::LockInputVerificationInconclusive);
            }
        }
        Ok(())
    })
    .await
    .map_err(|_| SetupError::LockInputVerificationInconclusive)??;
    inventory
        .reserve_verified_funding(&intake.message0.swap_id, &intake.reservation, &lock)
        .map_err(|_| SetupError::LockInputVerificationInconclusive)?;
    Ok(lock)
}

/// The local portion of setup verification. Only `verify_and_reserve_lock` also checks
/// unspentness and confirmed value using the verified regtest environment.
pub fn verify_lock_payload(
    payload: &[u8],
    intake: &PreparedIntake,
    maker_key: &SecpPublicKey,
    maker_rate_sat_per_vb: u64,
) -> Result<CheckedLock, SetupError> {
    let message0 = &intake.message0;
    let reservation = &intake.reservation;
    let invalid = SetupError::LockInputVerificationFailed;
    let Envelope::Ok(message) = decode_message2(payload).map_err(|_| invalid.clone())? else {
        return Err(invalid);
    };
    let inputs = message.unsigned_tx.inputs.len();
    if inputs > MAX_LOCK_INPUTS {
        return Err(SetupError::TxLockTooManyInputs {
            actual: inputs as u64,
            maximum: MAX_LOCK_INPUTS as u64,
        });
    }
    if message.output_maps != message.unsigned_tx.outputs.len() {
        return Err(invalid);
    }
    let prevouts = message
        .witness_utxos
        .into_iter()
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| invalid.clone())?;
    let shared = SharedScript::new(maker_key, &message0.b).map_err(|_| invalid.clone())?;
    let lock = CheckedLock::check(message.unsigned_tx, prevouts, &shared, reservation.btc_sat)
        .map_err(|_| invalid.clone())?;
    let script_lens: Vec<_> = lock
        .unsigned()
        .outputs
        .iter()
        .map(|output| output.script_pubkey.len())
        .collect();
    let estimate = maker_lock_fee_estimate(
        maker_rate_sat_per_vb,
        inputs,
        &script_lens,
        reservation.btc_sat,
    )
    .ok_or_else(|| invalid.clone())?;
    if lock.fee() < lock_fee_floor(estimate) {
        return Err(SetupError::TransactionFeeTooLow {
            fee: lock.fee(),
            estimate,
        });
    }
    lock.check_ownership_proofs(
        &lock.ownership_challenge(&message0.swap_id, &shared),
        &message.proofs,
    )
    .map_err(|_| invalid)?;
    Ok(lock)
}
