//! Read the original reverse requester's encrypted pre-Ready checkpoint.
//! The caller must obtain the association from the authenticated ledger and
//! the two event fingerprints from independently admitted stock history.
use super::*;
use crate::basicswap::negotiation::Direction;

#[derive(Clone)]
pub(in crate::basicswap::protocol_vault_async) struct Expected {
    pub session: [u8; 32],
    pub owner_scope: [u8; 32],
    pub namespace: [u8; 32],
    pub maker: [u8; 32],
    pub template: [u8; 32],
    pub graph: [u8; 32],
    pub checkpoint: [u8; 32],
    pub unsigned_lock_sha256: [u8; 32],
    pub revision: u64,
    pub bid_id_sha256: [u8; 32],
    pub offer_event_sha256: [u8; 32],
}

/// The result proves historical identity and stage only. It carries no decrypted
/// fields, settlement status, authorization, or storage handle.
pub(in crate::basicswap::protocol_vault_async) fn inspect(
    raw: &[u8],
    root: &[u8; 32],
    wallet: [u8; 32],
    backend: [u8; 32],
    row: &Expected,
) -> Result<()> {
    if !(40..=checkpoint::MAX_CHECKPOINT_BYTES).contains(&raw.len())
        || row.checkpoint != <[u8; 32]>::from(Sha256::digest(raw))
        || row.revision != 1
    {
        return Err(Failure::Identity);
    }
    let mut namespace = Sha256::new();
    namespace.update(b"Smirk/reverse-requester-leader/protocol-namespace/v1\0");
    namespace.update(row.session);
    if row.namespace != <[u8; 32]>::from(namespace.finalize()) {
        return Err(Failure::Identity);
    }
    let mut info = b"Smirk/reverse-requester-leader/protocol-protector/v1\0".to_vec();
    info.extend_from_slice(&row.owner_scope);
    info.extend_from_slice(&row.session);
    let key = owner_keys::hkdf(root, &wallet, &info);
    let mut aad = b"Smirk/BasicSwap/v7/mainnet/reverse-requester-leader/checkpoint/v1\0".to_vec();
    aad.extend_from_slice(&row.session);
    let state: State = checkpoint::decode(raw, &key, &aad).map_err(|_| Failure::Encoding)?;
    let c = &state.context;
    let leader_approval::LeaderApproval::Reverse(requester) = &c.maker else {
        return Err(Failure::Identity);
    };
    requester.validate().map_err(Failure::Protocol)?;
    let descriptor = reverse_owner_keys::Descriptor::requester(requester, backend)
        .map_err(Failure::Protocol)?;
    if state.version != 7
        || state.stage != Stage::Created
        || state.revision != row.revision
        || state.session != row.session
        || state.created_at < c.checked_at
        || state.created_at >= c.deadline
        || requester.direction().map_err(Failure::Protocol)? != Direction::WowForLtc
        || descriptor.wallet() != wallet
        || descriptor.namespace() != row.owner_scope
        || c.owner_scope != row.owner_scope
        || c.maker.commitment() != row.maker
        || c.template.commitment() != row.template
        || state.graph.digest != row.graph
        || <[u8; 32]>::from(Sha256::digest(&state.graph.lock)) != row.unsigned_lock_sha256
        || <[u8; 32]>::from(Sha256::digest(c.bid_id)) != row.bid_id_sha256
        || <[u8; 32]>::from(Sha256::digest(c.offer_event)) != row.offer_event_sha256
        || !state.proof.is_empty()
        || !state.signature.is_empty()
        || !state.envelopes.is_empty()
        || state.refund_intent.is_some()
    {
        return Err(Failure::Identity);
    }
    let resolved = c.template.resolve(
        &c.maker,
        state.public.as_slice().try_into().map_err(|_| Failure::Identity)?,
        c.kaf.as_slice().try_into().map_err(|_| Failure::Identity)?,
        c.destination,
    )?;
    if resolved != state.graph {
        return Err(Failure::Identity);
    }
    Ok(())
}
