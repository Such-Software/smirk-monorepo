//! Same retained maker admission and private recovery construction, no broadcast.
use super::*;
use bitcoin::{
    consensus::{deserialize, serialize},
    hashes::Hash,
    sighash::{EcdsaSighashType, SighashCache},
    ScriptBuf, Transaction, Witness,
};

/// Validate MSG3 against the committed graph without admitting a recovery operation.
#[cfg(any(feature = "browser-funded-leader", all(test, feature = "basicswap-funded-leader")))]
pub(super) fn inspect_candidate(
    original: &mut state_leader::V3Engine,
    source: [u8; 32],
    frame: &[u8],
    now: u64,
) -> Result<CandidateInspection> {
    if frame.is_empty() || frame.len() > super::super::MAX_EVENT_BYTES {
        return Err(Failure::Identity);
    }
    let receipt = original.messaging
        .receive_recovery(original.admission.session.digest(), frame)
        .map_err(Failure::Protocol)?;
    let binding = Binding::new(original, source, receipt, frame.to_vec(), now)?;
    let accept = original.state.as_ref().and_then(|state| state.envelopes.first())
        .ok_or(Failure::NotInitialized)?;
    let valid_until = binding.deadline.min(accept.valid_until).min(accept.expires);
    if now >= valid_until { return Err(Failure::Clock); }
    let inspected = CandidateInspection { digest: hash(frame), valid_until };
    drop(binding);
    Ok(inspected)
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Binding {
    pub(super) session: [u8; 32],
    pub(super) source_v3: [u8; 32],
    pub(super) owner_scope: [u8; 32],
    pub(super) offer_event: [u8; 32],
    pub(super) ack_event: [u8; 32],
    pub(super) bid: [u8; 28],
    pub(super) accept: [u8; 28],
    pub(super) accept_event: [u8; 32],
    pub(super) msg3: [u8; 28],
    pub(super) msg3_event: [u8; 32],
    pub(super) sender: Vec<u8>,
    pub(super) recipient: Vec<u8>,
    pub(super) route: [u8; 32],
    pub(super) sent: u64,
    pub(super) expires: u64,
    pub(super) checked_at: u64,
    pub(super) deadline: u64,
    pub(super) payload: [u8; 32],
    pub(super) encrypted_msg3: Vec<u8>,
    pub(super) graph: [u8; 32],
    pub(super) message: [u8; 32],
    pub(super) y: Vec<u8>,
    pub(super) kaf: Vec<u8>,
    pub(super) follower_plain: Zeroizing<Vec<u8>>,
    pub(super) adaptor: Zeroizing<Vec<u8>>,
}
impl Binding {
    pub(super) fn new(
        original: &state_leader::V3Engine,
        source: [u8; 32],
        receipt: super::super::outbox::owned_offer::AuthenticatedRecoveryMessage,
        frame: Vec<u8>,
        now: u64,
    ) -> Result<Self> {
        let (metadata, message, checked_at) = receipt.into_parts();
        let s = original.state.as_ref().ok_or(Failure::NotInitialized)?;
        let session = &original.admission.session;
        let accept = s.envelopes.first().ok_or(Failure::Identity)?;
        if now >= accept.valid_until || now >= accept.expires { return Err(Failure::Clock); }
        let value = Self {
            session: session.digest(),
            source_v3: source,
            owner_scope: s.context.owner_scope,
            offer_event: s.context.offer_event,
            ack_event: s.context.ack_event,
            bid: message.bid,
            accept: accept.id,
            accept_event: accept.event_id,
            msg3: metadata.id,
            msg3_event: metadata.event_id,
            sender: metadata.sender.to_vec(),
            recipient: metadata.recipient.to_vec(),
            route: metadata.route_signer,
            sent: metadata.sent,
            expires: metadata.expires,
            checked_at,
            deadline: session.deadline.min(metadata.expires),
            payload: hash(&message.encode().map_err(Failure::Protocol)?),
            encrypted_msg3: frame,
            graph: s.graph.digest,
            message: spend_sighash(&s.graph)?,
            y: s.recovery_public().to_vec(),
            kaf: s.context.kaf.clone(),
            follower_plain: message.plain,
            adaptor: Zeroizing::new(message.adaptor.to_vec()),
        };
        value.validate(s, session)?;
        if checked_at < now {
            return Err(Failure::Clock);
        }
        Ok(value)
    }
    pub(super) fn validate(
        &self,
        s: &state_leader::State,
        session: &ImmutableSession,
    ) -> Result<()> {
        let accept = s.envelopes.first().ok_or(Failure::Identity)?;
        if s.stage != state_leader::Stage::Committed
            || self.session != session.digest()
            || self.source_v3 == [0; 32]
            || self.owner_scope != s.context.owner_scope
            || self.offer_event != s.context.offer_event
            || self.ack_event != s.context.ack_event
            || self.bid != s.context.bid_id
            || self.accept != accept.id
            || self.accept_event != accept.event_id
            || self.msg3 == [0; 28]
            || self.msg3_event == [0; 32]
            || self.msg3[..8] != self.sent.to_be_bytes()
            || self.sender != session.follower_messaging
            || self.recipient != session.leader_messaging
            || self.route != session.follower_route
            || self.sent < accept.sent
            || self.checked_at < self.sent
            || self.checked_at < s.context.checked_at
            || self.checked_at >= self.deadline
            || self.deadline != session.deadline.min(self.expires)
            || self.expires <= self.sent
            || self.graph != s.graph.digest
            || self.message != spend_sighash(&s.graph)?
            || self.kaf != s.context.kaf
            || self.y != s.recovery_public()
            || self.encrypted_msg3.is_empty()
            || self.encrypted_msg3.len() > super::super::MAX_EVENT_BYTES
        {
            return Err(Failure::Identity);
        }
        let message = super::super::refund_messages::RefundMessage {
            bid: self.bid,
            adaptor: self
                .adaptor
                .as_slice()
                .try_into()
                .map_err(|_| Failure::Identity)?,
            plain: Zeroizing::new(self.follower_plain.to_vec()),
        };
        if self.payload != hash(&message.encode().map_err(Failure::Protocol)?) {
            return Err(Failure::Identity);
        }
        plain_refund::verify(&s.public, &s.graph.sighash, &s.signature)?;
        plain_refund::verify(&s.context.kaf, &s.graph.sighash, &self.follower_plain)?;
        super::super::verification::verify_ecdsa_otves(
            &self.adaptor,
            &s.context.kaf,
            &self.y,
            &self.message,
        )
        .map_err(Failure::Protocol)?;
        // Validate exact outer event provenance without importing messaging keys.
        let event: super::super::envelope::Event =
            serde_json::from_slice(&self.encrypted_msg3).map_err(|_| Failure::Identity)?;
        let tuple = serde_json::json!([
            0,
            event.pubkey,
            event.created_at,
            event.kind,
            event.tags,
            event.content
        ]);
        let digest = hash(&serde_json::to_vec(&tuple).map_err(|_| Failure::Encoding)?);
        if event.kind != 4859
            || event.created_at < self.sent
            || event.created_at >= self.deadline
            || !event
                .tags
                .iter()
                .any(|t| t.len() >= 2 && t[0] == "t" && t[1] == "bsx")
            || event
                .tags
                .iter()
                .filter(|t| t.first().is_some_and(|v| v == "expiration"))
                .count()
                != 1
            || !event.tags.iter().any(|t| {
                t.first().is_some_and(|v| v == "expiration")
                    && t.get(1).and_then(|v| v.parse::<u64>().ok()) == Some(self.expires)
            })
            || digest != self.msg3_event
            || event.id != hex::encode(digest)
            || event.pubkey != hex::encode(self.route)
        {
            return Err(Failure::Identity);
        }
        use base64::Engine;
        let data = base64::engine::general_purpose::STANDARD
            .decode(&event.content)
            .map_err(|_| Failure::Identity)?;
        if data.len() <= 108 || data[8..11] != [2, 1, 0] {
            return Err(Failure::Identity);
        }
        let sent = u64::from_le_bytes(data[11..19].try_into().map_err(|_| Failure::Identity)?);
        let ttl = u32::from_le_bytes(data[19..23].try_into().map_err(|_| Failure::Identity)?);
        let mut id = [0; 28];
        id[..8].copy_from_slice(&sent.to_be_bytes());
        id[8..].copy_from_slice(&ripemd::Ripemd160::digest(&data[8..]));
        let size = u32::from_le_bytes(data[104..108].try_into().map_err(|_| Failure::Identity)?);
        if id != self.msg3
            || sent != self.sent
            || ttl == 0
            || u64::from(ttl) > super::super::MAX_OFFER_SECONDS
            || sent.checked_add(u64::from(ttl)) != Some(self.expires)
            || usize::try_from(size).ok() != Some(data.len() - 108)
            || (data.len() - 108) % 16 != 0
        {
            return Err(Failure::Identity);
        }
        use k256::schnorr::{Signature, VerifyingKey};
        VerifyingKey::from_bytes((&self.route).into())
            .map_err(|_| Failure::Identity)?
            .verify_raw(
                &digest,
                &Signature::try_from(
                    hex::decode(event.sig)
                        .map_err(|_| Failure::Identity)?
                        .as_slice(),
                )
                .map_err(|_| Failure::Identity)?,
            )
            .map_err(|_| Failure::Identity)?;
        Ok(())
    }
}
pub(super) fn spend_sighash(g: &leader_admission::ResolvedGraph) -> Result<[u8; 32]> {
    let refund: Transaction = deserialize(&g.refund).map_err(|_| Failure::Identity)?;
    let spend: Transaction = deserialize(&g.refund_spend).map_err(|_| Failure::Identity)?;
    if refund.output.is_empty() || spend.input.len() != 1 {
        return Err(Failure::Identity);
    }
    Ok(SighashCache::new(&spend)
        .p2wsh_signature_hash(
            0,
            &ScriptBuf::from_bytes(g.refund_script.clone()),
            refund.output[0].value,
            EcdsaSighashType::All,
        )
        .map_err(|_| Failure::Identity)?
        .to_byte_array())
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Prepared {
    pub(super) follower_completed: Zeroizing<Vec<u8>>,
    pub(super) leader_spend: Zeroizing<Vec<u8>>,
    pub(super) refund: Zeroizing<Vec<u8>>,
    pub(super) refund_spend: Zeroizing<Vec<u8>>,
}
impl Prepared {
    pub(super) fn assemble(
        s: &state_leader::State,
        b: &Binding,
        follower: Zeroizing<Vec<u8>>,
        leader: Zeroizing<Vec<u8>>,
    ) -> Result<Self> {
        plain_refund::verify(&s.context.kaf, &b.message, &follower)?;
        plain_refund::verify(&s.public, &b.message, &leader)?;
        let mut refund: Transaction =
            deserialize(&s.graph.refund).map_err(|_| Failure::Identity)?;
        let mut spend: Transaction =
            deserialize(&s.graph.refund_spend).map_err(|_| Failure::Identity)?;
        if refund.input.len() != 1
            || spend.input.len() != 1
            || !refund.input[0].witness.is_empty()
            || !spend.input[0].witness.is_empty()
        {
            return Err(Failure::Identity);
        }
        refund.input[0].witness = Witness::from_slice(&[
            &[][..],
            s.signature.as_slice(),
            b.follower_plain.as_slice(),
            s.graph.lock_script.as_slice(),
        ]);
        spend.input[0].witness = Witness::from_slice(&[
            &[][..],
            leader.as_slice(),
            follower.as_slice(),
            &[1][..],
            s.graph.refund_script.as_slice(),
        ]);
        let result = Self {
            follower_completed: follower,
            leader_spend: leader,
            refund: Zeroizing::new(serialize(&refund)),
            refund_spend: Zeroizing::new(serialize(&spend)),
        };
        result.validate(s, b)?;
        Ok(result)
    }
    pub(super) fn validate(&self, s: &state_leader::State, b: &Binding) -> Result<()> {
        plain_refund::verify(&s.context.kaf, &b.message, &self.follower_completed)?;
        plain_refund::verify(&s.public, &b.message, &self.leader_spend)?;
        s.validate_recovery_nonce(&b.message, &self.leader_spend)?;
        super::super::otves_arithmetic::verify_recovery_completion(
            &b.adaptor,
            &s.context.kaf,
            &b.y,
            &b.message,
            &self.follower_completed,
        )
        .map_err(Failure::Protocol)?;
        for (bytes, unsigned, expected) in [
            (
                &self.refund,
                &s.graph.refund,
                vec![
                    vec![],
                    s.signature.to_vec(),
                    b.follower_plain.to_vec(),
                    s.graph.lock_script.clone(),
                ],
            ),
            (
                &self.refund_spend,
                &s.graph.refund_spend,
                vec![
                    vec![],
                    self.leader_spend.to_vec(),
                    self.follower_completed.to_vec(),
                    vec![1],
                    s.graph.refund_script.clone(),
                ],
            ),
        ] {
            let mut tx: Transaction = deserialize(bytes).map_err(|_| Failure::Identity)?;
            if tx.input.len() != 1 || tx.input[0].witness.to_vec() != expected {
                return Err(Failure::Identity);
            }
            tx.input[0].witness = Witness::new();
            if serialize(&tx) != *unsigned {
                return Err(Failure::Identity);
            }
        }
        Ok(())
    }
    pub(super) fn digest(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(b"Smirk/native-leader/recovery-prepared/v1\0");
        h.update(hash(&self.refund));
        h.update(hash(&self.refund_spend));
        h.finalize().into()
    }
}
pub(super) struct RecoveryMetadata {
    pub(super) operation: [u8; 32],
    pub(super) graph: [u8; 32],
    pub(super) prepared: [u8; 32],
}
pub(super) async fn admit<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
    frame: Vec<u8>,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    let now = a.guard(e)?;
    if frame.is_empty() || frame.len() > super::super::MAX_EVENT_BYTES {
        return Err(Failure::Identity);
    }
    let source = e.revision.ok_or(Failure::NotInitialized)?;
    let session = e.session.digest();
    let original = e.v3_mut()?;
    if original.workspace.is_some() {
        return Err(Failure::Reserved);
    }
    let receipt = original
        .messaging
        .receive_recovery(session, &frame)
        .map_err(Failure::Protocol)?;
    let binding = Binding::new(original, source, receipt, frame, now)?;
    a.guard(e)?;
    let previous = std::mem::replace(&mut e.flavor, StateEngine::LegacyAsyncV1);
    let StateEngine::LeaderV3(original) = previous else {
        return Err(Failure::Identity);
    };
    e.flavor =
        StateEngine::LeaderRecoveryV5(Box::new(state_leader_recovery::upgrade(original, binding)?));
    persist(a, e).await?;
    a.guard(e)?;
    Ok(PublicResult::LeaderRecoveryReserved)
}
pub(super) async fn materialize<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    a.guard(e)?;
    let v = e.v5_mut()?;
    if v.state.stage != state_leader_recovery::Stage::Reserved {
        return Err(Failure::Reserved);
    }
    v.state.stage = state_leader_recovery::Stage::Started;
    persist(a, e).await?;
    a.guard(e)?;
    let v = e.v5_mut()?;
    let prepared = {
        let started = v.state.start()?;
        let follower = super::super::otves_arithmetic::complete_leader_recovery(&started)
            .map_err(Failure::Protocol)?;
        let leader = plain_refund::sign_leader_recovery(&started)?;
        Prepared::assemble(&v.state.own, &v.state.binding, follower, leader)?
    };
    a.guard(e)?;
    let v = e.v5_mut()?;
    v.state.prepared = Some(prepared);
    v.state.stage = state_leader_recovery::Stage::Prepared;
    persist(a, e).await?;
    a.guard(e)?;
    let v = e.v5_mut()?;
    Ok(PublicResult::LeaderRecoveryPrepared(RecoveryMetadata {
        operation: v.state.operation,
        graph: v.state.binding.graph,
        prepared: v.state.prepared.as_ref().ok_or(Failure::Identity)?.digest(),
    }))
}

#[cfg(feature = "basicswap-owned-leader-continuation")]
pub(super) async fn prepared<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>, e: &mut Engine<R>,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    a.guard(e)?;
    let v = e.v5_mut()?;
    if v.state.stage != state_leader_recovery::Stage::Prepared { return Err(Failure::Reserved); }
    let prepared = v.state.prepared.as_ref().ok_or(Failure::Identity)?;
    prepared.validate(&v.state.own, &v.state.binding)?;
    Ok(PublicResult::LeaderRecoveryPrepared(RecoveryMetadata {
        operation: v.state.operation, graph: v.state.binding.graph, prepared: prepared.digest(),
    }))
}
