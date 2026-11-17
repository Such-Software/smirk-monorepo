//! Same original V4 custody, acknowledged Started and private signed claim.
//! A claim witness releases the follower WOW share. No raw transaction projection.
use super::*;
use super::super::ltc_graph::{CsvDelay,Destination,FeeRate,Graph,SuppliedLockTransaction,Terms};
use super::refund_materializer::StoredEventReference;

#[derive(Clone,Copy,Serialize,Deserialize,PartialEq,Eq)]
pub(super) enum ClaimStage { Started, Signed }
#[derive(Clone,Serialize,Deserialize,PartialEq,Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredClaim {
    version:u8,
    stage:ClaimStage,
    msg4:[u8;32],
    session:[u8;32],operation:[u8;32],graph:[u8;32],bid:[u8;28],accept:[u8;28],msg3:[u8;28],
    id:[u8;28],event:[u8;32],frame:Vec<u8>,sent:u64,expires:u64,valid_until:u64,
    adaptor:Zeroizing<Vec<u8>>,unsigned:Vec<u8>,sighash:[u8;32],
    signed:Zeroizing<Vec<u8>>,txid:[u8;32],witness:[u8;32],binding:[u8;32],
}
pub(super) struct Projection {pub(super) id:[u8;28],pub(super) event:[u8;32],pub(super) intent:[u8;32],pub(super) txid:[u8;32],pub(super) signed_digest:[u8;32],pub(super) valid_until:u64,pub(super) signed:bool}
/// Private seal is made only after Started CAS and authenticated readback.
pub(super) struct StartedSeal {adaptor:Zeroizing<Vec<u8>>,leader:[u8;33],peer:[u8;33],message:[u8;32]}
pub(in crate::basicswap) struct StartedClaim {
    signing:Zeroizing<[u8;32]>,share:Zeroizing<[u8;32]>,adaptor:Zeroizing<Vec<u8>>,leader:[u8;33],peer:[u8;33],message:[u8;32],
}
type CompletionParts=(Zeroizing<[u8;32]>,Zeroizing<Vec<u8>>,[u8;33],[u8;33],[u8;32]);
impl StartedClaim {
    pub(super) fn from_custody(seal:StartedSeal,signing:&[u8],spend:&[u8],public:&[u8],peer:&[u8])->Result<Self>{
        if public.len()!=33 || peer!=seal.peer{return Err(Failure::Identity);}
        let signing:Zeroizing<[u8;32]>=Zeroizing::new(signing.try_into().map_err(|_|Failure::Identity)?);
        if SigningKey::from_slice(&*signing).map_err(|_|Failure::Identity)?.verifying_key().to_sec1_point(true).as_bytes()!=public{return Err(Failure::Identity);}
        Ok(Self{signing,share:Zeroizing::new(spend.try_into().map_err(|_|Failure::Identity)?),adaptor:seal.adaptor,leader:seal.leader,peer:seal.peer,message:seal.message})
    }
    pub(super) fn signing_parts(&self)->(&[u8;32],&[u8;32]){(&self.signing,&self.message)}
    pub(in crate::basicswap) fn completion_parts(self)->CompletionParts{(self.share,self.adaptor,self.leader,self.peer,self.message)}
}
pub(in crate::basicswap) struct ClaimVerification<'a>{adaptor:&'a[u8],leader:&'a[u8;33],peer:&'a[u8;33],message:&'a[u8;32],observed:&'a[u8]}
type VerificationParts<'a>=(&'a[u8],&'a[u8;33],&'a[u8;33],&'a[u8;32],&'a[u8]);
impl<'a> ClaimVerification<'a>{pub(in crate::basicswap) fn parts(self)->VerificationParts<'a>{(self.adaptor,self.leader,self.peer,self.message,self.observed)}}

pub(super) fn revision_offset(state:&state_refund_bundle::State)->Result<u64>{
    let base:u64=match state.follower_claim.as_ref().map(|v|v.stage){None=>1,Some(ClaimStage::Started)=>2,Some(ClaimStage::Signed)=>3};
    base.checked_add(u64::from(state.ltc_lock_evidence.is_some())).ok_or(Failure::Revision)
}
pub(super) fn canonical_graph(state:&state_refund_bundle::State,original:&admission::AdmittedPreBid)->Result<(SuppliedLockTransaction,Terms,Graph)> {
    let m=state.lock_spend.as_ref().ok_or(Failure::Identity)?;
    refund_materializer::verify_claim(state,original,&m.lock,&m.refund_spend,&m.claim)?;
    let lock=SuppliedLockTransaction::decode_for_asset(original.chain_pair().utxo,&m.lock).map_err(Failure::Protocol)?;
    let refund:bitcoin::Transaction=bitcoin::consensus::deserialize(&m.refund_spend).map_err(|_|Failure::Identity)?;
    let script=refund.output[0].script_pubkey.as_bytes();
    let delay=CsvDelay::seconds(u32::try_from(original.terms.lock_value).map_err(|_|Failure::Identity)?).map_err(Failure::Protocol)?;
    let terms=Terms::new_for_asset(original.chain_pair().utxo,state.bound.kal.as_slice().try_into().map_err(|_|Failure::Identity)?,state.own.public.as_slice().try_into().map_err(|_|Failure::Identity)?,original.script_amount(),delay,delay,FeeRate::sat_per_kvb(state.bound.fee_from).map_err(Failure::Protocol)?,Destination::p2wpkh(script[2..].try_into().map_err(|_|Failure::Identity)?),Destination::p2wpkh(original.destination)).map_err(Failure::Protocol)?;
    let graph=Graph::build(&lock,&terms).map_err(Failure::Protocol)?;Ok((lock,terms,graph))
}
impl StoredClaim {
    fn digest(&self)->Result<[u8;32]>{let mut copy=self.clone();copy.binding=[0;32];let bytes=Zeroizing::new(serde_json::to_vec(&copy).map_err(|_|Failure::Encoding)?);let mut h=Sha256::new();h.update(b"Smirk/native-follower/claim/v1\0");h.update(bytes.as_slice());Ok(h.finalize().into())}
    fn projection(&self)->Projection{Projection{id:self.id,event:self.event,intent:self.binding,txid:self.txid,signed_digest:hash(&self.signed),valid_until:self.valid_until,signed:self.stage==ClaimStage::Signed}}
    fn validate_wire(&self,state:&state_refund_bundle::State,original:&admission::AdmittedPreBid)->Result<()> {
        let m=state.lock_spend.as_ref().ok_or(Failure::Identity)?;
        if self.id==m.id || self.event==m.event || self.sent<m.sent || self.sent>=self.valid_until || self.valid_until!=self.expires.min(m.valid_until) || !self.expires.checked_sub(self.sent).is_some_and(|v|(3600..=super::super::MAX_OFFER_SECONDS).contains(&v)){return Err(Failure::Identity);}
        refund_materializer::validate_outer_msg4(&self.frame,StoredEventReference{id:self.id,event:self.event,sent:self.sent,expires:self.expires,valid_until:self.valid_until},state,&original.session)
    }
    pub(super) fn validate_transcript(&self,original:&admission::AdmittedPreBid,messaging:&dyn materializer::ProtocolMessaging)->Result<()>{
        // This cryptographic historical instant grants neither freshness nor an authoring owner.
        if self.sent>=self.valid_until || self.valid_until>self.expires{return Err(Failure::Identity);}
        let incoming=messaging.verify_stored_release(original,&self.frame,self.valid_until.checked_sub(1).ok_or(Failure::Clock)?).map_err(Failure::Protocol)?;
        let md=incoming.metadata;let session=&original.session;
        if md.id!=self.id || md.event_id!=self.event || md.sent!=self.sent || md.expires!=self.expires
            || md.sender!=session.leader_messaging || md.recipient!=session.follower_messaging || md.route_signer!=session.leader_route
            || incoming.payload.bid!=self.bid || incoming.payload.adaptor!=self.adaptor{return Err(Failure::Identity);}
        Ok(())
    }
    pub(super) fn validate(&self,state:&state_refund_bundle::State,original:&admission::AdmittedPreBid)->Result<()> {
        let m=state.lock_spend.as_ref().ok_or(Failure::Identity)?;
        let parent=state.envelope.as_ref().ok_or(Failure::Identity)?;
        if self.version!=1 || self.msg4!=m.binding || self.session!=original.session.digest() || self.operation!=state.operation || self.graph!=state.bound.graph || self.bid!=state.bound.bid || self.accept!=state.bound.accept || self.msg3!=parent.id || self.id==[0;28] || self.event==[0;32] || self.frame.is_empty() || self.frame.len()>super::super::MAX_EVENT_BYTES || self.adaptor.len()!=196 || self.unsigned!=m.claim || self.signed.len()>32768 || self.binding!=self.digest()? {return Err(Failure::Identity);}
        self.validate_wire(state,original)?;
        let(lock,terms,graph)=canonical_graph(state,original)?;
        let message=graph.sighashes(&lock,&terms).map_err(Failure::Protocol)?[3];
        if self.sighash!=message{return Err(Failure::Identity);}
        let leader:[u8;33]=state.bound.kal.as_slice().try_into().map_err(|_|Failure::Identity)?;
        let peer=state.own.claim_peer()?;
        super::super::verification::verify_ecdsa_otves(&self.adaptor,&leader,&peer,&message).map_err(Failure::Protocol)?;
        match self.stage {
            ClaimStage::Started=>{if !self.signed.is_empty() || self.txid!=[0;32] || self.witness!=[0;32]{return Err(Failure::Identity);}},
            ClaimStage::Signed=>{
                let tx:bitcoin::Transaction=bitcoin::consensus::deserialize(&self.signed).map_err(|_|Failure::Identity)?;
                if bitcoin::consensus::serialize(&tx)!=self.signed.as_slice() || tx.input.len()!=1 || tx.input[0].witness.len()!=4 {return Err(Failure::Identity);}
                let w:Vec<&[u8]>=tx.input[0].witness.iter().collect();
                if !w[0].is_empty() || w[3]!=terms.lock_script().as_bytes(){return Err(Failure::Identity);}
                plain_refund::verify(&leader,&message,w[1])?;plain_refund::verify(&state.own.public,&message,w[2])?;
                super::super::otves_arithmetic::verify_follower_claim(ClaimVerification{adaptor:&self.adaptor,leader:&leader,peer:&peer,message:&message,observed:w[1]}).map_err(Failure::Protocol)?;
                let mut unsigned=tx.clone();unsigned.input[0].witness=bitcoin::Witness::default();
                if bitcoin::consensus::serialize(&unsigned)!=self.unsigned || self.txid!=txid(&tx) || self.witness!=witness_digest(&tx){return Err(Failure::Identity);}
            }
        }Ok(())
    }
}
fn txid(tx:&bitcoin::Transaction)->[u8;32]{use bitcoin::hashes::Hash;tx.compute_txid().to_byte_array()}
fn witness_digest(tx:&bitcoin::Transaction)->[u8;32]{hash(&bitcoin::consensus::serialize(&tx.input[0].witness))}
fn checked(v:&mut state_refund_bundle::V4Engine,frame:&[u8],now:u64)->Result<StoredClaim>{
    if frame.is_empty() || frame.len()>super::super::MAX_EVENT_BYTES{return Err(Failure::Identity);}
    let state=&v.state;let m=state.lock_spend.as_ref().ok_or(Failure::Reserved)?;m.validate(state,&v.original.admission)?;
    let received=v.original.messaging.receive_release(v.original.admission.session.digest(),frame,now).map_err(Failure::Protocol)?;
    let md=received.metadata;let original=&v.original.admission;
    if md.sender!=original.route.remote || md.recipient!=original.route.local || md.route_signer!=original.session.leader_route || received.payload.bid!=state.bound.bid || now>=md.expires.min(m.valid_until){return Err(Failure::Identity);}
    let(lock,terms,graph)=canonical_graph(state,original)?;let message=graph.sighashes(&lock,&terms).map_err(Failure::Protocol)?[3];
    let mut out=StoredClaim{version:1,stage:ClaimStage::Started,msg4:m.binding,session:original.session.digest(),operation:state.operation,graph:state.bound.graph,bid:state.bound.bid,accept:state.bound.accept,msg3:state.envelope.as_ref().ok_or(Failure::Identity)?.id,id:md.id,event:md.event_id,frame:frame.to_vec(),sent:md.sent,expires:md.expires,valid_until:md.expires.min(m.valid_until),adaptor:received.payload.adaptor,unsigned:m.claim.clone(),sighash:message,signed:Zeroizing::new(Vec::new()),txid:[0;32],witness:[0;32],binding:[0;32]};out.binding=out.digest()?;
    // This checks all peer data without changing the current checkpoint or using a key.
    out.validate(state,original)?;Ok(out)
}
pub(super) fn inspect(v:&mut state_refund_bundle::V4Engine,frame:&[u8],now:u64)->Result<u64>{
    if let Some(saved)=&v.state.follower_claim {saved.validate(&v.state,&v.original.admission)?;if saved.stage!=ClaimStage::Signed || saved.frame!=frame || now>=saved.valid_until{return Err(Failure::Reserved);}return Ok(saved.valid_until);}
    Ok(checked(v,frame,now)?.valid_until)
}
pub(super) async fn materialize<S:AsyncFencedStore,C:LiveContext,R:CryptoRngCore>(a:&Authority<S,C,R>,e:&mut Engine<R>,frame:Vec<u8>)->Result<PublicResult>{
    load_current(a,e).await?;let now=a.guard(e)?;let v=e.v4_mut()?;
    if let Some(saved)=&v.state.follower_claim {saved.validate(&v.state,&v.original.admission)?;if saved.stage!=ClaimStage::Signed || saved.frame!=frame || now>=saved.valid_until{return Err(Failure::Reserved);}let out=saved.projection();a.guard(e)?;return Ok(PublicResult::FollowerClaimSigned(out));}
    let started=checked(v,&frame,now)?;let expected=started.clone();v.state.follower_claim=Some(started);
    persist(a,e).await?;let now=a.guard(e)?;let v=e.v4_mut()?;
    let saved=v.state.follower_claim.as_ref().ok_or(Failure::Readback)?;
    if saved!=&expected || now>=saved.valid_until{return Err(Failure::Readback);}
    saved.validate(&v.state,&v.original.admission)?;
    let leader=v.state.bound.kal.as_slice().try_into().map_err(|_|Failure::Identity)?;
    let seal=StartedSeal{adaptor:Zeroizing::new(saved.adaptor.to_vec()),leader,peer:v.state.own.claim_peer()?,message:saved.sighash};
    let token=v.state.own.start_claim(seal)?;
    #[cfg(test)] COMPUTATIONS.with(|v|v.set(v.get()+1));
    let(leader,follower)=super::super::otves_arithmetic::complete_follower_claim(token).map_err(Failure::Protocol)?;
    let(_,terms,graph)=canonical_graph(&v.state,&v.original.admission)?;
    let mut tx=graph.claim;tx.input[0].witness=bitcoin::Witness::from_slice(&[&[][..],leader.as_slice(),follower.as_slice(),terms.lock_script().as_bytes()]);
    let mut signed=expected;signed.stage=ClaimStage::Signed;signed.signed=Zeroizing::new(bitcoin::consensus::serialize(&tx));signed.txid=txid(&tx);signed.witness=witness_digest(&tx);signed.binding=signed.digest()?;
    signed.validate(&v.state,&v.original.admission)?;let expected=signed.clone();v.state.follower_claim=Some(signed);
    // Computation grants no authority: final commit still requires the original live owner.
    a.guard(e)?;persist(a,e).await?;let now=a.guard(e)?;let v=e.v4_mut()?;let saved=v.state.follower_claim.as_ref().ok_or(Failure::Readback)?;
    if saved!=&expected || now>=saved.valid_until{return Err(Failure::Readback);}saved.validate(&v.state,&v.original.admission)?;
    Ok(PublicResult::FollowerClaimSigned(saved.projection()))
}
/// Authenticated read-only recovery never constructs an authoring token.
pub(super) async fn observe<S:AsyncFencedStore>(store:&S,protector:&[u8;32],original:&admission::AdmittedPreBid,messaging:&dyn materializer::ProtocolMessaging)->Result<Option<Projection>>{
    let raw=store.open_observation(state_v2::namespace(&original.session),OperationId(1)).await.map_err(Failure::Storage)?;
    let state=state_refund_bundle::decode_with_messages(&bounded(raw)?,protector,original,messaging)?;Ok(state.follower_claim.as_ref().map(StoredClaim::projection))
}

#[cfg(test)]
thread_local!{static COMPUTATIONS:Cell<usize>=const{Cell::new(0)};}
#[cfg(test)]
pub(super) fn computations()->usize{COMPUTATIONS.with(Cell::get)}
#[cfg(test)]
pub(super) fn test_records(state:&state_refund_bundle::State,original:&admission::AdmittedPreBid,protector:&[u8;32],messaging:&dyn materializer::ProtocolMessaging,records:&[Vec<u8>],rng:&mut impl CryptoRngCore){
    let expected=state.follower_claim.as_ref().unwrap();assert!(expected.stage==ClaimStage::Signed);
    let mut no_verifier_aad=b"Smirk/BasicSwap/v7/mainnet/protocol-vault/async-checkpoint/v4\0".to_vec();no_verifier_aad.extend_from_slice(&original.session.digest());
    let raw=checkpoint::encode(state,protector,&no_verifier_aad,rng).unwrap();assert!(state_refund_bundle::decode(&raw,protector,original).is_err());
    let anchor=&state.lock_spend.as_ref().unwrap().parent_record;
    let mut started=0;let mut signed=0;
    for record in records {
        if let Ok(decoded)=state_refund_bundle::decode_with_messages(record,protector,original,messaging){
            if let Some(child)=&decoded.follower_claim{
                assert!(record.len()<checkpoint::MAX_CHECKPOINT_BYTES);
                assert_eq!(&decoded.lock_spend.as_ref().unwrap().parent_record,anchor);
                match child.stage{ClaimStage::Started=>{started+=1;assert!(child.signed.is_empty());},ClaimStage::Signed=>signed+=1}
            }
        }
    }
    assert_eq!(started,1);assert_eq!(signed,1);
    // A second verifier uses bitcoin's secp256k1 implementation on the exact BIP143 hash.
    let tx:bitcoin::Transaction=bitcoin::consensus::deserialize(&expected.signed).unwrap();
    let signatures:Vec<&[u8]>=tx.input[0].witness.iter().collect();
    let secp=bitcoin::secp256k1::Secp256k1::verification_only();
    for(key,sig)in[(&state.bound.kal,signatures[1]),(&state.own.public,signatures[2])]{
        let signature=bitcoin::secp256k1::ecdsa::Signature::from_der(&sig[..sig.len()-1]).unwrap();
        secp.verify_ecdsa(&bitcoin::secp256k1::Message::from_digest(expected.sighash),&signature,&bitcoin::secp256k1::PublicKey::from_slice(key).unwrap()).unwrap();
    }
    let mut aad=b"Smirk/BasicSwap/v7/mainnet/protocol-vault/async-checkpoint/v4\0".to_vec();aad.extend_from_slice(&original.session.digest());
    for variant in 0..24 {
        let bytes=Zeroizing::new(serde_json::to_vec(state).unwrap());let mut changed:state_refund_bundle::State=serde_json::from_slice(&bytes).unwrap();
        let child=changed.follower_claim.as_mut().unwrap();
        match variant {
            0=>child.msg4[0]^=1,1=>child.session[0]^=1,2=>child.graph[0]^=1,3=>child.bid[0]^=1,4=>child.accept[0]^=1,5=>child.msg3[0]^=1,
            6=>child.id=changed.bound.bid,7=>child.event=changed.lock_spend.as_ref().unwrap().event,8=>child.adaptor[0]^=1,9=>child.sighash[0]^=1,
            10=>child.unsigned[0]^=1,11=>child.txid[0]^=1,12=>child.witness[0]^=1,13=>child.frame[0]^=1,
            14=>{child.stage=ClaimStage::Started;changed.revision-=1;},15=>changed.revision+=1,
            16=>child.valid_until+=1,17=>child.sent=child.valid_until,18=>child.operation[0]^=1,
            _=>{let mut tx:bitcoin::Transaction=bitcoin::consensus::deserialize(&child.signed).unwrap();
                match variant {19=>tx.input[0].previous_output.vout^=1,20=>tx.output[0].value=bitcoin::Amount::from_sat(tx.output[0].value.to_sat()+1),21=>tx.output[0].script_pubkey=bitcoin::ScriptBuf::new(),22=>{let mut w:Vec<Vec<u8>>=tx.input[0].witness.iter().map(<[u8]>::to_vec).collect();w[1][0]^=1;tx.input[0].witness=bitcoin::Witness::from_slice(&w);},_=>{let mut w:Vec<Vec<u8>>=tx.input[0].witness.iter().map(<[u8]>::to_vec).collect();let last=w[2].len()-1;w[2][last]=2;tx.input[0].witness=bitcoin::Witness::from_slice(&w);}}
                child.signed=Zeroizing::new(bitcoin::consensus::serialize(&tx));child.txid=txid(&tx);child.witness=witness_digest(&tx);
            }
        }
        child.binding=child.digest().unwrap();
        let raw=checkpoint::encode(&changed,protector,&aad,rng).unwrap();
        assert!(state_refund_bundle::decode_with_messages(&raw,protector,original,messaging).is_err(),"authenticated claim mutation accepted: {variant}");
    }
}

#[cfg(test)]
pub(super) fn test_frame_substitutions(state:&state_refund_bundle::State,original:&admission::AdmittedPreBid,protector:&[u8;32],messaging:&mut dyn materializer::ProtocolMessaging,wrong4:&[u8],wrong5:&[u8],rng:&mut impl CryptoRngCore){
    let mut aad=b"Smirk/BasicSwap/v7/mainnet/protocol-vault/async-checkpoint/v4\0".to_vec();aad.extend_from_slice(&original.session.digest());let mut accepted=Vec::new();
    for kind in [4,5]{
        let bytes=Zeroizing::new(serde_json::to_vec(state).unwrap());let mut changed:state_refund_bundle::State=serde_json::from_slice(&bytes).unwrap();
        if kind==4{
            let incoming=messaging.receive_lock_spend(original.session.digest(),wrong4,200).unwrap();
            refund_materializer::test_replace_frame(changed.lock_spend.as_mut().unwrap(),wrong4,&incoming.metadata);
            changed.follower_claim.as_mut().unwrap().msg4=changed.lock_spend.as_ref().unwrap().binding;
        }else{
            let incoming=messaging.receive_release(original.session.digest(),wrong5,200).unwrap();let md=incoming.metadata;
            let child=changed.follower_claim.as_mut().unwrap();child.frame=wrong5.to_vec();child.id=md.id;child.event=md.event_id;child.sent=md.sent;child.expires=md.expires;child.valid_until=md.expires.min(changed.lock_spend.as_ref().unwrap().valid_until);
        }
        let child=changed.follower_claim.as_mut().unwrap();child.binding=child.digest().unwrap();
        let raw=checkpoint::encode(&changed,protector,&aad,rng).unwrap();if state_refund_bundle::decode_with_messages(&raw,protector,original,messaging).is_ok(){accepted.push(kind);}
    }
    assert!(accepted.is_empty(),"authenticated genuine wrong-Bid frame substitutions accepted: {accepted:?}");
}

#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn retained_plain_signature(state:&state_refund_bundle::State)->Result<Option<([u8;32],Vec<u8>)>>{
    state.follower_claim.as_ref().map(recovery_plain_signature).transpose().map(Option::flatten)
}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recovery_plain_signature(saved:&StoredClaim)->Result<Option<([u8;32],Vec<u8>)>>{
    if saved.stage!=ClaimStage::Signed{return Ok(None);}let tx:bitcoin::Transaction=bitcoin::consensus::deserialize(&saved.signed).map_err(|_|Failure::Identity)?;
    Ok(Some((saved.sighash,tx.input[0].witness.iter().nth(2).ok_or(Failure::Identity)?.to_vec())))
}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recovery_start(state:&state_refund_bundle::State,a:&admission::AdmittedPreBid,messages:&dyn materializer::ProtocolMessaging,frame:&[u8])->Result<StoredClaim>{
    if frame.is_empty() || frame.len()>super::super::MAX_EVENT_BYTES{return Err(Failure::Identity);}
    let event:super::super::envelope::Event=serde_json::from_slice(frame).map_err(|_|Failure::Encoding)?;
    let received=messages.verify_stored_release(a,frame,event.created_at).map_err(Failure::Protocol)?;let md=received.metadata;
    let msg4=state.lock_spend.as_ref().ok_or(Failure::Identity)?;
    let(lock,terms,graph)=canonical_graph(state,a)?;let sighash=graph.sighashes(&lock,&terms).map_err(Failure::Protocol)?[3];
    let mut out=StoredClaim{version:1,stage:ClaimStage::Started,msg4:msg4.binding,session:a.session.digest(),operation:state.operation,graph:state.bound.graph,
        bid:state.bound.bid,accept:state.bound.accept,msg3:state.envelope.as_ref().ok_or(Failure::Identity)?.id,
        id:md.id,event:md.event_id,frame:frame.to_vec(),sent:md.sent,expires:md.expires,valid_until:md.expires.min(msg4.valid_until),
        adaptor:received.payload.adaptor,unsigned:msg4.claim.clone(),sighash,signed:Zeroizing::new(Vec::new()),txid:[0;32],witness:[0;32],binding:[0;32]};
    if received.payload.bid!=out.bid{return Err(Failure::Identity);}out.binding=out.digest()?;out.validate(state,a)?;out.validate_transcript(a,messages)?;Ok(out)
}
/// Recovery owner supplies only its authenticated exact Started readback.
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recovery_complete(state:&state_refund_bundle::State,a:&admission::AdmittedPreBid,saved:&StoredClaim)->Result<StoredClaim>{
    saved.validate(state,a)?;if saved.stage==ClaimStage::Signed{return Ok(saved.clone());}
    let seal=StartedSeal{adaptor:Zeroizing::new(saved.adaptor.to_vec()),leader:state.bound.kal.as_slice().try_into().map_err(|_|Failure::Identity)?,peer:state.own.claim_peer()?,message:saved.sighash};
    let token=state.own.start_claim(seal)?;let(leader,follower)=super::super::otves_arithmetic::complete_follower_claim(token).map_err(Failure::Protocol)?;
    state.own.recovery_nonce_pair(&state.bound.sighash,&state.plain,&saved.sighash,&follower)?;
    let(_,terms,graph)=canonical_graph(state,a)?;let mut tx=graph.claim;tx.input[0].witness=bitcoin::Witness::from_slice(&[&[][..],leader.as_slice(),follower.as_slice(),terms.lock_script().as_bytes()]);
    let mut out=saved.clone();out.stage=ClaimStage::Signed;out.signed=Zeroizing::new(bitcoin::consensus::serialize(&tx));out.txid=txid(&tx);out.witness=witness_digest(&tx);out.binding=out.digest()?;out.validate(state,a)?;
    #[cfg(test)] RECOVERY_COMPLETIONS.with(|v|{let mut v=v.borrow_mut();assert!(v.len()<16);v.push(hash(&out.signed));});
    Ok(out)
}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recovery_wire(saved:&StoredClaim)->Result<&[u8]>{if saved.stage!=ClaimStage::Signed{return Err(Failure::Reserved);}Ok(&saved.signed)}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recovery_signed(saved:&StoredClaim)->bool{saved.stage==ClaimStage::Signed}
#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn same_recovery_claim(old:&StoredClaim,candidate:&StoredClaim)->bool{
    let mut normalized=old.clone();normalized.stage=ClaimStage::Started;normalized.signed.clear();normalized.txid=[0;32];normalized.witness=[0;32];
    let Ok(binding)=normalized.digest() else{return false;};normalized.binding=binding;&normalized==candidate
}

#[cfg(feature="basicswap-owned-follower-recovery")]
pub(super) fn recovery_record_digest(saved:&StoredClaim)->Result<[u8;32]>{saved.digest()}

#[cfg(all(test,feature="basicswap-owned-follower-recovery"))]
thread_local!{static RECOVERY_COMPLETIONS:RefCell<Vec<[u8;32]>>=const{RefCell::new(Vec::new())};}
#[cfg(all(test,feature="basicswap-owned-follower-recovery"))]
pub(super) fn recovery_completions()->Vec<[u8;32]>{RECOVERY_COMPLETIONS.with(|v|v.borrow().clone())}
