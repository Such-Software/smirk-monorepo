//! Offline maker advertisements. Publication grants no spending authority.
use super::{
    envelope::sha256d,
    outbound::{encrypt, public, put_varint},
    Advertisement, Error, MessageContext, MessageDraft, Offer, Result, WireMessage,
};
use k256::{ecdsa, elliptic_curve::rand_core::CryptoRngCore};
use zeroize::Zeroizing;

/// Fixed-size adaptor offer with explicit fee-rate declarations in native units.
/// Settlement admission must check chain-specific fee limits and inventory.
pub struct OfferPublication<'a> {
    pub terms: &'a Offer,
    pub fee_rate_from: u64,
    pub fee_rate_to: u64,
}

fn integer(field: u64, value: u64, bytes: &mut Vec<u8>) {
    if value != 0 {
        put_varint(field << 3, bytes);
        put_varint(value, bytes);
    }
}
fn bytes(field: u64, value: &[u8], output: &mut Vec<u8>) {
    put_varint((field << 3) | 2, output);
    put_varint(
        u64::try_from(value.len()).expect("bounded publication field"),
        output,
    );
    output.extend_from_slice(value);
}
fn check_ttl(offer: &Offer, context: &MessageContext<'_>) -> Result<()> {
    if u64::from(context.ttl_seconds) != offer.time_valid.max(3600) {
        return Err(Error("publication envelope lifetime differs from offer"));
    }
    Ok(())
}

/// Prepare an advertisement for the configured public discovery recipient.
/// Only fixed-size privacy-chain adaptor offers over Nostr are emitted. Time
/// locks use the reference default range; block-based test locks are excluded.
pub fn prepare_offer(
    publication: &OfferPublication<'_>,
    context: &MessageContext<'_>,
    rng: &mut impl CryptoRngCore,
) -> Result<MessageDraft> {
    let offer = publication.terms;
    if offer.swap_type != 5
        || !(6..=7).contains(&offer.protocol_version)
        || matches!(offer.coin_from, 6 | 9) == matches!(offer.coin_to, 6 | 9)
        || offer.min_bid_amount != offer.amount_from
        || offer.message_nets != "nostr"
        || offer.lock_type != 2
        || !(7200..=345600).contains(&offer.lock_value)
        || publication.fee_rate_from == 0
        || publication.fee_rate_to == 0
    {
        return Err(Error("unsupported outgoing offer declaration"));
    }
    check_ttl(offer, context)?;
    let valid_until = context
        .sent
        .checked_add(offer.time_valid)
        .ok_or(Error("offer expiration overflow"))?;
    let mut payload = vec![1];
    for (field, value) in [
        (1, offer.protocol_version),
        (2, offer.coin_from),
        (3, offer.coin_to),
        (4, offer.amount_from),
        (5, offer.amount_to),
        (6, offer.min_bid_amount),
        (7, offer.time_valid),
        (8, offer.lock_type),
        (9, offer.lock_value),
        (10, offer.swap_type),
        (15, publication.fee_rate_from),
        (16, publication.fee_rate_to),
    ] {
        integer(field, value, &mut payload);
    }
    bytes(21, offer.message_nets.as_bytes(), &mut payload);
    Offer::decode(&WireMessage::decode(&payload)?)?;
    let mut draft = encrypt(&payload, context, rng)?;
    draft.valid_until = valid_until;
    Ok(draft)
}

/// Withdraw an observed offer using its original SMSG maker key. The caller
/// supplies the public discovery recipient and retains the original offer ID.
/// Existing negotiations and funded recovery obligations survive withdrawal.
pub fn prepare_revoke(
    offer: &Advertisement,
    context: &MessageContext<'_>,
    rng: &mut impl CryptoRngCore,
) -> Result<MessageDraft> {
    let sent = u64::from_be_bytes(offer.id[..8].try_into().expect("offer timestamp"));
    if public(context.sender) != offer.sender
        || context.sent < sent
        || context.sent >= offer.expires
    {
        return Err(Error("revocation maker or lifetime differs from offer"));
    }
    check_ttl(&offer.terms, context)?;
    let text = format!("{}_revoke", hex::encode(offer.id));
    let magic = b"Bitcoin Signed Message:\n";
    let mut message = vec![u8::try_from(magic.len()).expect("fixed signature magic")];
    message.extend_from_slice(magic);
    message.push(u8::try_from(text.len()).expect("fixed revocation text"));
    message.extend_from_slice(text.as_bytes());
    let secret = Zeroizing::new(context.sender.to_bytes());
    let signer = ecdsa::SigningKey::from_bytes(&secret)
        .map_err(|_| Error("invalid revocation signing key"))?;
    let (signature, recovery) = signer
        .sign_prehash_recoverable(&sha256d(&message))
        .map_err(|_| Error("revocation signing failed"))?;
    let mut compact = vec![31 + recovery.to_byte()];
    compact.extend_from_slice(&signature.to_bytes());
    let mut payload = vec![11];
    bytes(1, &offer.id, &mut payload);
    bytes(2, &compact, &mut payload);
    let mut draft = encrypt(&payload, context, rng)?;
    draft.valid_until = draft.expires.min(offer.expires);
    Ok(draft)
}

#[cfg(test)]
mod tests;
