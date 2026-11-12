//! Private typed ciphertext construction. No publication or arbitrary signer API.
use super::super::{
    negotiation::{Bid, NegotiationPayload, Split, ViewShare, CHUNK_LENGTHS, PREFIX_BYTES},
    MessageDraft, PreparedEnvelope, Result as WireResult, WorkProgress,
};
use super::*;
pub(in crate::basicswap) mod sealed {
    pub trait Sealed {}
}
pub(in crate::basicswap) trait ProtocolMessaging: sealed::Sealed {
    #[cfg(all(test,feature="basicswap-owned-follower"))]
    fn test_signed_refund_header(&self,_original:&super::admission::AdmittedPreBid,_bytes:&[u8],_variant:u8)->WireResult<Vec<u8>> { Err(super::super::Error("original fixture messaging unavailable")) }
    // Historical authentication only. These fixed decoders cannot mutate an outbox or mint an actor.
    #[cfg(feature="basicswap-owned-follower")]
    fn verify_stored_refund_parent(&self,original:&super::admission::AdmittedPreBid,bytes:&[u8],instant:u64)->WireResult<super::super::negotiation::AuthenticatedNegotiation>;
    #[cfg(feature="basicswap-owned-follower")]
    fn verify_stored_lock_spend(&self,original:&super::admission::AdmittedPreBid,bytes:&[u8],instant:u64)->WireResult<super::super::envelope::Authenticated<super::super::lock_spend_messages::LockSpendMessage>>;
    #[cfg(feature="basicswap-owned-follower")]
    fn verify_stored_release(&self,original:&super::admission::AdmittedPreBid,bytes:&[u8],instant:u64)->WireResult<super::super::envelope::Authenticated<super::super::release_messages::LockReleaseMessage>>;
    #[cfg(feature = "basicswap-owned-follower")]
    fn receive_release(&mut self,session:[u8;32],bytes:&[u8],now:u64)->WireResult<super::super::envelope::Authenticated<super::super::release_messages::LockReleaseMessage>>;
    #[cfg(any(feature = "basicswap-native-lock-spend", feature = "basicswap-owned-follower"))]
    fn receive_lock_spend(
        &mut self,
        session: [u8; 32],
        bytes: &[u8],
        now: u64,
    ) -> WireResult<
        super::super::envelope::Authenticated<super::super::lock_spend_messages::LockSpendMessage>,
    >;
    #[cfg(feature = "basicswap-native-refund")]
    fn receive_refund_parent(
        &mut self,
        session: [u8; 32],
        bytes: &[u8],
        now: u64,
    ) -> WireResult<super::super::negotiation::AuthenticatedNegotiation>;
    #[cfg(feature = "basicswap-native-refund")]
    fn prepare_refund(
        &mut self,
        request: &super::refund_materializer::ReservedRefundEnvelope,
        now: u64,
        rng: &mut dyn CryptoRngCore,
    ) -> WireResult<MessageDraft>;
    #[cfg(feature = "basicswap-native-refund")]
    fn guard_refund(&self, session: [u8; 32], now: u64) -> WireResult<()>;

    fn prepare(
        &mut self,
        request: &ReservedProtocolEnvelope,
        now: u64,
        rng: &mut dyn CryptoRngCore,
    ) -> WireResult<MessageDraft>;
    fn finish(
        &mut self,
        session: [u8; 32],
        draft: MessageDraft,
        now: u64,
        rng: &mut dyn CryptoRngCore,
    ) -> WireResult<PreparedEnvelope>;
}
pub(in crate::basicswap) struct BorrowedRng<'a>(pub &'a mut dyn CryptoRngCore);
impl rand_core::CryptoRng for BorrowedRng<'_> {}
impl rand_core::RngCore for BorrowedRng<'_> {
    fn next_u32(&mut self) -> u32 {
        self.0.next_u32()
    }
    fn next_u64(&mut self) -> u64 {
        self.0.next_u64()
    }
    fn fill_bytes(&mut self, b: &mut [u8]) {
        self.0.fill_bytes(b)
    }
    fn try_fill_bytes(
        &mut self,
        b: &mut [u8],
    ) -> std::result::Result<(), rand_core::Error> {
        self.0.try_fill_bytes(b)
    }
}
pub(in crate::basicswap) struct ReservedProtocolEnvelope {
    session: [u8; 32],
    sent: u64,
    payload: NegotiationPayload,
}
impl ReservedProtocolEnvelope {
    pub(in crate::basicswap) fn sent(&self) -> u64 {
        self.sent
    }
    pub(in crate::basicswap) fn session(&self) -> [u8; 32] {
        self.session
    }
    pub(in crate::basicswap) fn encode(&self) -> WireResult<Zeroizing<Vec<u8>>> {
        self.payload.encode()
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum EnvelopeKind {
    Bid,
    #[cfg(feature = "basicswap-owned-reverse")]
    ReverseAccept { bid: [u8;28] },
    Split { sequence: u8, parent: [u8; 28] },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredEnvelope {
    pub(super) id: [u8; 28],
    pub(super) event_id: [u8; 32],
    pub(super) bytes: Vec<u8>,
    pub(super) kind: EnvelopeKind,
    pub(super) sent: u64,
    pub(super) expires: u64,
    pub(super) valid_until: u64,
    pub(super) public_projection: [u8; 32],
}
// This public projection is constructed only after the encrypted bundle readback.
// Its bytes are ciphertext; neither private shares nor live keys are exported.
pub(super) struct CommittedOutboundNegotiation {
    pub(super) envelopes: Vec<StoredEnvelope>,
    pub(super) proof_digest: [u8; 32],
    pub(super) session: [u8; 32],
    pub(super) operation: [u8; 32],
    pub(super) outbox_scope: [u8; 32],
    pub(super) connection: [u8; 32],
    pub(super) sender: [u8; 33],
    pub(super) recipient: [u8; 33],
    pub(super) route: [u8; 32],
    pub(super) signing_public: Vec<u8>,
}
struct YieldOnce(bool);
impl Future for YieldOnce {
    type Output = ();
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        if self.0 {
            Poll::Ready(())
        } else {
            self.0 = true;
            cx.waker().wake_by_ref();
            Poll::Pending
        }
    }
}
async fn finish<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
    payload: ReservedProtocolEnvelope,
) -> Result<StoredEnvelope> {
    let now = a.guard(e)?;
    let session = e.session.digest();
    let mut projection = Sha256::new();
    projection.update(b"Smirk/native-follower/public-payload/v1\0");
    let kind = match &payload.payload {
        NegotiationPayload::Bid(b) => {
            projection.update([1]);
            projection.update(b.protocol_version.to_be_bytes());
            projection.update(b.offer_id);
            projection.update(b.time_valid.to_be_bytes());
            projection.update(b.amount.to_be_bytes());
            projection.update(b.amount_to.to_be_bytes());
            projection.update(b.pkaf);
            projection.update(&*b.dest_af);
            projection.update(hash(&b.kbsf_dleag));
            projection.update(b.message_nets.as_bytes());
            EnvelopeKind::Bid
        }
        #[cfg(feature = "basicswap-owned-reverse")]
        NegotiationPayload::ReverseIntentAccept(b) => {
            projection.update([13]);projection.update(b.bid_id);projection.update(b.pkaf);
            projection.update(&*b.dest_af);projection.update(hash(&b.kbsf_dleag));
            EnvelopeKind::ReverseAccept {bid:b.bid_id}
        }
        NegotiationPayload::Split(s)
            if s.subtype == 1 && (1..=4).contains(&s.sequence) =>
        {
            let expected_bid=e.v2_mut()?.admission.reverse_bid().unwrap_or(s.parent_id);
            if s.bid_id!=expected_bid {return Err(Failure::Identity);}
            projection.update([2]);
            projection.update(s.parent_id);
            projection.update(s.sequence.to_be_bytes());
            projection.update(hash(&s.dleag));
            EnvelopeKind::Split {
                sequence: u8::try_from(s.sequence).map_err(|_| Failure::Identity)?,
                parent: s.parent_id,
            }
        }
        _ => return Err(Failure::Identity),
    };
    let public_projection = projection.finalize().into();
    let StateEngine::ProtocolV2(v) = &mut e.flavor else {
        return Err(Failure::Identity);
    };
    let mut draft = v
        .messaging
        .prepare(&payload, now, &mut e.rng)
        .map_err(Failure::Protocol)?;
    loop {
        a.guard(e)?;
        if draft.advance_work(4096).map_err(Failure::Protocol)? == WorkProgress::Ready {
            break;
        }
        YieldOnce(false).await;
        a.guard(e)?;
    }
    let now = a.guard(e)?;
    // No borrowed key or caller frame crosses a yield; Outbox reconstructs keys internally.
    let StateEngine::ProtocolV2(v) = &mut e.flavor else {
        return Err(Failure::Identity);
    };
    let prepared = v
        .messaging
        .finish(session, draft, now, &mut e.rng)
        .map_err(Failure::Protocol)?;
    Ok(StoredEnvelope {
        id: *prepared.id(),
        event_id: *prepared.event_id(),
        bytes: prepared.as_bytes().to_vec(),
        kind,
        sent: payload.sent,
        expires: prepared.expires(),
        valid_until: prepared.valid_until(),
        public_projection,
    })
}
pub(super) async fn materialize<S: AsyncFencedStore, C: LiveContext, R: CryptoRngCore>(
    a: &Authority<S, C, R>,
    e: &mut Engine<R>,
) -> Result<PublicResult> {
    load_current(a, e).await?;
    let now = a.guard(e)?;
    if e.v2_mut()?.admission.negotiation_deadline().saturating_sub(now) < 600 {
        return Err(Failure::Clock);
    }
    let v = e.v2_mut()?;
    let s = v.state.as_mut().ok_or(Failure::NotInitialized)?;
    if s.stage != state_v2::Stage::Reserved {
        return Err(Failure::Reserved);
    }
    s.stage = state_v2::Stage::Started;
    persist(a, e).await?;
    a.guard(e)?;
    let v = e.v2_mut()?;
    let workspace = v.workspace.take().ok_or(Failure::Reserved)?;
    let s = v.state.as_mut().ok_or(Failure::NotInitialized)?;
    let input = state_v2::StartedProof::new(s)?;
    s.proof = workspace.produce(input).map_err(Failure::Protocol)?;
    s.stage = state_v2::Stage::ProofCommitted;
    persist(a, e).await?;
    let now = a.guard(e)?.max(now);
    if e.v2_mut()?.admission.negotiation_deadline().saturating_sub(now) < 600 {
        return Err(Failure::Clock);
    }
    let session = e.session.digest();
    let offer_id = e.session.offer_id;
    let v = e.v2_mut()?;
    let s = v.state.as_ref().ok_or(Failure::NotInitialized)?;
    let pkaf=s.public.as_slice().try_into().map_err(|_|Failure::Identity)?;
    let kbvf=ViewShare::from_bytes(Zeroizing::new(s.view.as_slice().try_into().map_err(|_|Failure::Identity)?));
    let kbsf_dleag=Zeroizing::new(s.proof[..PREFIX_BYTES].to_vec());
    let dest_af=Zeroizing::new(v.admission.destination.to_vec());
    let reverse_bid=v.admission.reverse_bid();
    let payload=match reverse_bid {
        #[cfg(feature = "basicswap-owned-reverse")]
        Some(bid_id)=>NegotiationPayload::ReverseIntentAccept(super::super::negotiation::ReverseIntentAccept {
            bid_id,pkaf,kbvf,kbsf_dleag,dest_af,
        }),
        _=>NegotiationPayload::Bid(Bid {protocol_version:v.admission.terms.protocol_version,offer_id,
            time_valid:(v.admission.negotiation_deadline()-now).min(3600),
            amount:v.admission.terms.amount_from,amount_to:v.admission.terms.amount_to,
            pkaf,kbvf,kbsf_dleag,dest_af,message_nets:v.admission.terms.message_nets.clone()}),
    };
    let payload=ReservedProtocolEnvelope {session,sent:now,payload};
    let parent = finish(a, e, payload).await?;
    let parent_id = parent.id;
    let mut envelopes = vec![parent];
    let mut offset = PREFIX_BYTES;
    for (i, len) in CHUNK_LENGTHS.into_iter().enumerate() {
        let now = a.guard(e)?;
        let v = e.v2_mut()?;
        let s = v.state.as_ref().ok_or(Failure::NotInitialized)?;
        let payload = ReservedProtocolEnvelope {
            session,
            sent: now,
            payload: NegotiationPayload::Split(Split {
                bid_id: reverse_bid.unwrap_or(parent_id),
                parent_id,
                subtype: 1,
                sequence: i as u64 + 1,
                dleag: Zeroizing::new(s.proof[offset..offset + len].to_vec()),
            }),
        };
        envelopes.push(finish(a, e, payload).await?);
        offset += len;
    }
    let v = e.v2_mut()?;
    let s = v.state.as_mut().ok_or(Failure::NotInitialized)?;
    s.envelopes = envelopes;
    s.stage = state_v2::Stage::Committed;
    persist(a, e).await?;
    a.guard(e)?;
    let sender = e.session.follower_messaging;
    let recipient = e.session.leader_messaging;
    let route = e.session.follower_route;
    let s = e.v2_mut()?.state.as_ref().ok_or(Failure::NotInitialized)?;
    let envelopes = s
        .envelopes
        .iter()
        .map(|x| StoredEnvelope {
            id: x.id,
            event_id: x.event_id,
            bytes: x.bytes.clone(),
            kind: x.kind.clone(),
            sent: x.sent,
            expires: x.expires,
            valid_until: x.valid_until,
            public_projection: x.public_projection,
        })
        .collect();
    Ok(PublicResult::FollowerCommitted(
        CommittedOutboundNegotiation {
            envelopes,
            proof_digest: hash(&s.proof),
            session,
            operation: s.operation,
            outbox_scope: s.outbox_scope,
            connection: s.connection,
            sender,
            recipient,
            route,
            signing_public: s.public.clone(),
        },
    ))
}
