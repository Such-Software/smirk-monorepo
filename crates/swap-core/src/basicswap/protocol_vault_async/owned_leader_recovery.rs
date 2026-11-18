//! Authenticated historical Prepared observation. No producer or messaging engine.
use super::*;
use super::super::{negotiation::Direction, protocol_vault::{Network, SignerRole}};

const MAX_DESCRIPTOR: usize = 128 * 1024;
fn decode_hex<const N: usize>(value: &str) -> Result<[u8; N]> {
    if value.len() != N * 2 || !value.bytes().all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v)) {
        return Err(Failure::Identity);
    }
    hex::decode(value).ok().and_then(|v| v.try_into().ok()).ok_or(Failure::Identity)
}
fn number(value: &str) -> Result<u64> {
    if value.is_empty() || value.len() > 20 || value.starts_with('0') || !value.bytes().all(|v| v.is_ascii_digit()) {
        return Err(Failure::Revision);
    }
    value.parse().map_err(|_| Failure::Revision)
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Session {
    wallet_scope32: String, scope32: String, offer_id28: String,
    leader_messaging33: String, follower_messaging33: String,
    leader_route32: String, follower_route32: String, deadline: String,
    #[serde(default,skip_serializing_if="Option::is_none")] reverse_origin:Option<String>,
    #[serde(default,skip_serializing_if="Option::is_none")] direction:Option<u8>,
}
impl Session {
    fn from_original(session: &ImmutableSession, public: &leader_admission::LeaderPublicContext) -> Result<Self> {
        let value = Self {
            wallet_scope32: hex::encode(public.maker.wallet()), scope32: hex::encode(session.scope),
            offer_id28: hex::encode(session.offer_id), leader_messaging33: hex::encode(session.leader_messaging),
            follower_messaging33: hex::encode(session.follower_messaging), leader_route32: hex::encode(session.leader_route),
            follower_route32: hex::encode(session.follower_route), deadline: session.deadline.to_string(),
            reverse_origin: public.maker.reverse().then(||"reverse-requester-leader-v1".into()),
            direction: (!session.direction.pair().is_legacy()).then_some(session.direction.tag()),
        };
        if value.restore()?.digest() != session.digest() { return Err(Failure::Identity); }
        Ok(value)
    }
    fn restore(&self) -> Result<ImmutableSession> {
        let legacy_direction=match self.reverse_origin.as_deref() {
            None=>Direction::LtcForWow,
            #[cfg(feature="basicswap-owned-reverse")]
            Some("reverse-requester-leader-v1")=>Direction::WowForLtc,
            _=>return Err(Failure::Identity),
        };
        let direction = match self.direction {
            Some(tag) => Direction::from_tag(tag).ok_or(Failure::Identity)?,
            None => legacy_direction,
        };
        if self.direction.is_some() && direction.pair().is_legacy()
            || direction.utxo_first() != legacy_direction.utxo_first() {
            return Err(Failure::Identity);
        }
        ImmutableSession::new(decode_hex(&self.wallet_scope32)?, decode_hex(&self.scope32)?, Network::Mainnet,
            direction, SignerRole::Leader, decode_hex(&self.offer_id28)?, decode_hex(&self.leader_messaging33)?,
            decode_hex(&self.follower_messaging33)?, decode_hex(&self.leader_route32)?, decode_hex(&self.follower_route32)?,
            number(&self.deadline)?).map_err(Failure::Protocol)
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Reservation {
    pub(super) operation_id: String, pub(super) plan_digest: String, pub(super) authority_history: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Descriptor {
    schema: u8, owner_descriptor_json: String, session: Session, public_context_json: String,
    session32: String, protocol_namespace32: String, graph_digest32: String, template_commitment32: String,
    peer_view_commitment32: String, created_checkpoint_digest32: String, created_checkpoint_revision: String,
    source_v3_digest32: String, source_v3_revision: String, msg3_digest32: String, reservation: Reservation,
}
pub(super) fn peer_commitment(session: &ImmutableSession, context: &str, peer: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"Smirk/native-leader/recovery-peer-view/v1\0");
    h.update(session.digest()); h.update(hash(context.as_bytes())); h.update(peer); h.finalize().into()
}
impl Descriptor {
    /// Called only by the same completed original actor, before any V5 reservation.
    pub(super) fn issue(owner: &owner_keys::Descriptor, original: &state_leader::V3Engine,
        source: [u8; 32], created: [u8; 32], created_revision: u64, reservation: Reservation, frame: &[u8]) -> Result<Self> {
        if original.admission.public.maker.reverse() {return Err(Failure::Identity);}
        Self::issue_origin(owner.json().map_err(Failure::Protocol)?,1,original,source,created,created_revision,reservation,frame)
    }
    #[cfg(feature="basicswap-owned-reverse")]
    pub(super) fn issue_reverse(owner:&super::reverse_owner_keys::Descriptor,original:&state_leader::V3Engine,
        source:[u8;32],created:[u8;32],created_revision:u64,reservation:Reservation,frame:&[u8])->Result<Self> {
        if !original.admission.public.maker.reverse() {return Err(Failure::Identity);}
        Self::issue_origin(owner.json().map_err(Failure::Protocol)?,2,original,source,created,created_revision,reservation,frame)
    }
    #[allow(clippy::too_many_arguments)] // Preserve the existing typed receipt bindings for both origins.
    fn issue_origin(owner_descriptor_json:String,schema:u8,original:&state_leader::V3Engine,
        source:[u8;32],created:[u8;32],created_revision:u64,reservation:Reservation,frame:&[u8])->Result<Self> {
        let s = original.state.as_ref().ok_or(Failure::NotInitialized)?;
        if s.stage != state_leader::Stage::Committed || source == [0;32] || created == [0;32]
            || created_revision == 0 || s.revision <= created_revision || frame.is_empty() || frame.len() > super::super::MAX_EVENT_BYTES {
            return Err(Failure::Identity);
        }
        let context = serde_json::to_string(&original.admission.public).map_err(|_| Failure::Encoding)?;
        let session = &original.admission.session;
        let value = Self { schema, owner_descriptor_json,
            session: Session::from_original(session, &original.admission.public)?, public_context_json: context.clone(),
            session32: hex::encode(session.digest()), protocol_namespace32: hex::encode(state_leader::namespace(session).0),
            graph_digest32: hex::encode(s.graph.digest), template_commitment32: hex::encode(s.context.template.commitment()),
            peer_view_commitment32: hex::encode(peer_commitment(session, &context, original.admission.peer_view.as_ref())),
            created_checkpoint_digest32: hex::encode(created), created_checkpoint_revision: created_revision.to_string(),
            source_v3_digest32: hex::encode(source), source_v3_revision: s.revision.to_string(),
            msg3_digest32: hex::encode(hash(frame)), reservation };
        value.validate(decode_hex(&value.session.wallet_scope32)?)?;
        Ok(value)
    }
    pub(super) fn parse(text: &str, wallet: [u8;32]) -> Result<Self> {
        if text.is_empty() || text.len() > MAX_DESCRIPTOR { return Err(Failure::Encoding); }
        let value: Self = serde_json::from_str(text).map_err(|_| Failure::Encoding)?;
        value.validate(wallet)?;
        if value.json()? != text { return Err(Failure::Encoding); }
        Ok(value)
    }
    fn validate(&self, wallet: [u8;32]) -> Result<(ImmutableSession, leader_admission::LeaderPublicContext)> {
        let session = self.session.restore()?;
        let owner = self.owner(wallet)?;
        let public: leader_admission::LeaderPublicContext = serde_json::from_str(&self.public_context_json).map_err(|_| Failure::Encoding)?;
        if self.schema != if public.maker.reverse(){2}else{1}
            || public.maker.reverse() == session.direction.utxo_first()
            || Direction::from_offer_ids(public.maker.terms().coin_from, public.maker.terms().coin_to).map_err(Failure::Protocol)? != session.direction
            || decode_hex::<32>(&self.session.wallet_scope32)? != wallet || public.maker.wallet() != wallet
            || public.owner_scope != owner.namespace() || public.maker.commitment() != owner.approval()
            || session.digest() != decode_hex::<32>(&self.session32)? || state_leader::namespace(&session).0 != decode_hex::<32>(&self.protocol_namespace32)?
            || public.template.commitment() != decode_hex::<32>(&self.template_commitment32)?
            || serde_json::to_string(&public).map_err(|_| Failure::Encoding)? != self.public_context_json
            || number(&self.source_v3_revision)? <= number(&self.created_checkpoint_revision)? {
            return Err(Failure::Identity);
        }
        for v in [&self.graph_digest32, &self.peer_view_commitment32, &self.created_checkpoint_digest32, &self.source_v3_digest32,
            &self.msg3_digest32, &self.reservation.operation_id, &self.reservation.plan_digest, &self.reservation.authority_history] {
            if decode_hex::<32>(v)? == [0;32] { return Err(Failure::Identity); }
        }
        Ok((session, public))
    }
    pub(super) fn json(&self) -> Result<String> {
        let value = serde_json::to_string(self).map_err(|_| Failure::Encoding)?;
        if value.len() > MAX_DESCRIPTOR { return Err(Failure::Encoding); }
        Ok(value)
    }
    #[cfg(feature = "basicswap-funded-leader")]
    pub(super) fn settlement_public(&self,wallet:[u8;32])->Result<(ImmutableSession,leader_admission::LeaderPublicContext)>{self.validate(wallet)}
    fn owner(&self,wallet:[u8;32])->Result<RecoveryOwner> {
        match self.schema {
            1 if self.session.reverse_origin.is_none()=>Ok(RecoveryOwner::Forward(
                owner_keys::Descriptor::parse(&self.owner_descriptor_json,wallet).map_err(Failure::Protocol)?)),
            #[cfg(feature="basicswap-owned-reverse")]
            2 if self.session.reverse_origin.as_deref()==Some("reverse-requester-leader-v1")=>Ok(RecoveryOwner::Reverse(
                super::reverse_owner_keys::Descriptor::parse_requester(&self.owner_descriptor_json,wallet).map_err(Failure::Protocol)?)),
            _=>Err(Failure::Identity),
        }
    }
    pub(super) fn namespace(&self) -> Result<Namespace> { Ok(Namespace(decode_hex(&self.protocol_namespace32)?)) }
    pub(super) fn session_digest(&self) -> Result<[u8;32]> { decode_hex(&self.session32) }
    pub(super) fn locator(&self) -> Result<[u8;32]> {
        let wallet = decode_hex::<32>(&self.session.wallet_scope32)?;
        let owner = self.owner(wallet)?;
        let mut h = Sha256::new(); h.update(if self.schema==2 {b"Smirk/reverse-requester-leader/recovery-locator/v1\0".as_slice()}
            else {b"Smirk/native-recovery-locator/id/v1\0".as_slice()});
        h.update(wallet); h.update(owner.namespace()); h.update(self.namespace()?.0);
        h.update(self.session_digest()?); h.update(decode_hex::<32>(&self.reservation.operation_id)?);
        Ok(h.finalize().into())
    }
    pub(super) fn protector(&self, root: &[u8;32], wallet: [u8;32]) -> Result<Zeroizing<[u8;32]>> {
        let (session, _) = self.validate(wallet)?;
        let owner = self.owner(wallet)?;
        owner.protector(root,&session)
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PreparedAcknowledgement {
    schema: u8, locator_id: String, descriptor_digest32: String, session32: String, protocol_namespace32: String,
    graph_digest32: String, msg3_digest32: String, source_v3_digest32: String, operation32: String,
    intent32: String, prepared_digest32: String, checkpoint_revision: String, checkpoint_digest32: String,
}
impl PreparedAcknowledgement {
    pub(super) fn issue(descriptor: &Descriptor, state: &state_leader_recovery::State, checkpoint: [u8;32]) -> Result<Self> {
        let prepared = state.prepared.as_ref().ok_or(Failure::Reserved)?;
        if state.stage != state_leader_recovery::Stage::Prepared || checkpoint == [0;32]
            || state.own.revision.to_string() != descriptor.source_v3_revision
            || hex::encode(state.binding.source_v3) != descriptor.source_v3_digest32
            || hex::encode(hash(&state.binding.encrypted_msg3)) != descriptor.msg3_digest32
            || hex::encode(state.binding.graph) != descriptor.graph_digest32 { return Err(Failure::Identity); }
        Ok(Self { schema: 1, locator_id: hex::encode(descriptor.locator()?), descriptor_digest32: hex::encode(hash(descriptor.json()?.as_bytes())),
            session32: descriptor.session32.clone(), protocol_namespace32: descriptor.protocol_namespace32.clone(),
            graph_digest32: descriptor.graph_digest32.clone(), msg3_digest32: descriptor.msg3_digest32.clone(), source_v3_digest32: descriptor.source_v3_digest32.clone(),
            operation32: hex::encode(state.operation), intent32: hex::encode(state.intent), prepared_digest32: hex::encode(prepared.digest()),
            checkpoint_revision: state.revision.to_string(), checkpoint_digest32: hex::encode(checkpoint) })
    }
    #[cfg(feature = "basicswap-funded-leader")]
    pub(super) fn settlement_source(&self,descriptor:&Descriptor,state:&state_leader_recovery::State)->Result<([u8;32],[u8;32])>{
        let checkpoint=decode_hex::<32>(&self.checkpoint_digest32)?;
        if Self::issue(descriptor,state,checkpoint)?.json()?!=self.json()?{return Err(Failure::Identity);}
        Ok((checkpoint,decode_hex(&self.prepared_digest32)?))
    }
    pub(super) fn parse(text: &str) -> Result<Self> {
        if text.len() > 4096 { return Err(Failure::Encoding); }
        serde_json::from_str(text).map_err(|_| Failure::Encoding)
    }
    pub(super) fn json(&self) -> Result<String> { serde_json::to_string(self).map_err(|_| Failure::Encoding) }
}
/// Private completed material only. State, producer keys, binding and protector drop before return.
pub(super) struct HistoricalPrepared {
    prepared: leader_recovery::Prepared,
    metadata: HistoricalMetadata,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HistoricalMetadata {
    schema: u8, locator_id: String, session32: String, graph_digest32: String,
    operation32: String, prepared_digest32: String, checkpoint_revision: String,
    checkpoint_digest32: String, funding_ready: bool,
}
impl HistoricalPrepared {
    pub(super) fn open(descriptor: &Descriptor, ack: &PreparedAcknowledgement, raw: &[u8], root: &[u8;32], wallet: [u8;32]) -> Result<Self> {
        let (session, public) = descriptor.validate(wallet)?;
        if raw.len() > checkpoint::MAX_CHECKPOINT_BYTES || hex::encode(hash(raw)) != ack.checkpoint_digest32 { return Err(Failure::Readback); }
        let protector = descriptor.protector(root, wallet)?;
        let mut state = state_leader_recovery::decode_historical(raw, &protector, &session, &public)?;
        drop(protector);
        if hex::encode(state.own.recovery_peer_commitment(&session, &descriptor.public_context_json)) != descriptor.peer_view_commitment32
            || state.own.revision.to_string() != descriptor.source_v3_revision || hex::encode(state.own.graph.digest) != descriptor.graph_digest32
            || PreparedAcknowledgement::issue(descriptor, &state, hash(raw))?.json()? != ack.json()? { return Err(Failure::Identity); }
        let prepared = state.prepared.take().ok_or(Failure::Reserved)?;
        Ok(Self { prepared, metadata: HistoricalMetadata { schema: 1, locator_id: ack.locator_id.clone(), session32: ack.session32.clone(),
            graph_digest32: ack.graph_digest32.clone(), operation32: ack.operation32.clone(), prepared_digest32: ack.prepared_digest32.clone(),
            checkpoint_revision: ack.checkpoint_revision.clone(), checkpoint_digest32: ack.checkpoint_digest32.clone(), funding_ready: false } })
    }
    pub(super) fn metadata(&self) -> Result<String> {
        if hex::encode(self.prepared.digest()) != self.metadata.prepared_digest32 { return Err(Failure::Identity); }
        serde_json::to_string(&self.metadata).map_err(|_| Failure::Encoding)
    }
}

#[cfg(feature = "basicswap-funded-leader")]
impl Descriptor {
    pub(super) fn settlement_association(&self, a: &leader_settlement::Association) -> Result<()> {
        if self.graph_digest32 != hex::encode(a.graph)
            || self.protocol_namespace32 != hex::encode(a.protocol_namespace)
            || self.session32 != hex::encode(a.session)
            || self.reservation.operation_id != hex::encode(a.reservation)
            || self.reservation.plan_digest != hex::encode(a.plan)
            || self.reservation.authority_history != hex::encode(a.history)
        {
            return Err(Failure::Identity);
        }
        Ok(())
    }
}

#[cfg(feature = "basicswap-funded-leader")]
impl PreparedAcknowledgement {
    pub(super) fn settlement_association(
        &self,
        d: &Descriptor,
        a: &leader_settlement::Association,
    ) -> Result<()> {
        if self.schema != 1
            || self.locator_id != hex::encode(d.locator()?)
            || self.descriptor_digest32 != hex::encode(hash(d.json()?.as_bytes()))
            || self.session32 != hex::encode(a.session)
            || self.protocol_namespace32 != hex::encode(a.protocol_namespace)
            || self.graph_digest32 != hex::encode(a.graph)
            || self.msg3_digest32 != d.msg3_digest32
            || self.source_v3_digest32 != d.source_v3_digest32
            || self.prepared_digest32 != hex::encode(a.ready_prepared)
            || self.checkpoint_digest32 != hex::encode(a.source_v5)
            || decode_hex::<32>(&self.operation32)? == [0; 32]
            || decode_hex::<32>(&self.intent32)? == [0; 32]
            || number(&self.checkpoint_revision)? <= number(&d.source_v3_revision)?
        {
            return Err(Failure::Identity);
        }
        Ok(())
    }
}

// Authenticated historical descriptor routing cannot create an original owner.
enum RecoveryOwner {
    Forward(owner_keys::Descriptor),
    #[cfg(feature="basicswap-owned-reverse")]
    Reverse(super::reverse_owner_keys::Descriptor),
}
impl RecoveryOwner {
    fn namespace(&self)->[u8;32] {match self {Self::Forward(o)=>o.namespace(),
        #[cfg(feature="basicswap-owned-reverse")] Self::Reverse(o)=>o.namespace()}}
    fn approval(&self)->[u8;32] {match self {Self::Forward(o)=>o.approval(),
        #[cfg(feature="basicswap-owned-reverse")] Self::Reverse(o)=>o.approval()}}
    // The reverse feature adds a genuinely fallible origin branch to this shared contract.
    #[cfg_attr(not(feature="basicswap-owned-reverse"),allow(clippy::unnecessary_wraps))]
    fn protector(&self,root:&[u8;32],session:&ImmutableSession)->Result<Zeroizing<[u8;32]>> {match self {
        Self::Forward(o)=>Ok(o.protocol_protector(o.protocol_sibling(root),session)),
        #[cfg(feature="basicswap-owned-reverse")]
        Self::Reverse(o)=>o.protocol_protector(root,session).map_err(Failure::Protocol),
    }}
}
