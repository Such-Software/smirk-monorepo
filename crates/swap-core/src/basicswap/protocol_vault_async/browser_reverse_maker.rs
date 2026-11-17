//! Original reverse maker import and typed responder handoff. The shared follower
//! facade is acquired only after the actual owned kind-12 admission succeeds.
use super::*;
use crate::basicswap::outbox::{Outbox,owned_offer::{CheckedOwnOffer,reverse::ReverseResponder}};
use crate::basicswap::protocol_vault_async::{reverse_import::MakerBinding,reverse_admission::ReverseResponderRoute};
#[wasm_bindgen(raw_module="@smirk/internal/protocol-reverse-owner")]
extern "C" {
    #[wasm_bindgen(catch,js_name=claimReverseMakerOwner)]
    fn claim_owner(capability:&JsValue)->std::result::Result<JsValue,JsValue>;
    #[wasm_bindgen(catch,js_name=claimReverseStage)]
    pub(super) fn claim_stage(capability:&JsValue,action:&str,binding:&str)->std::result::Result<JsValue,JsValue>;
    #[wasm_bindgen(catch,js_name=observeReverseStage)]
    pub(super) fn observe_stage(scope:&JsValue)->std::result::Result<JsValue,JsValue>;
    #[wasm_bindgen(catch,js_name=claimReverseFollowerSibling)]
    fn claim_reverse_sibling(parent:&JsValue,actor:&JsValue,session:&str,namespace:&str,deadline:&str,origin:&JsValue)->std::result::Result<JsValue,JsValue>;
}
pub(in crate::basicswap::protocol_vault_async) struct ImportedMakerClaim {text:String}
impl ImportedMakerClaim {pub(in crate::basicswap::protocol_vault_async) fn into_text(self)->String {self.text}}
type Store=FencedOutboxStore<BrowserFencedStore>;
enum Phase {
    Fresh,Offer(Box<(Outbox<Store>,CheckedOwnOffer)>),Responder(Box<ReverseResponder<Store,Lifetime>>),
    Handed(Rc<Control>),Busy,Closed,
}
struct MakerControl {
    life:Rc<Lifetime>,binding:Rc<MakerBinding>,root:RefCell<Option<Zeroizing<[u8;32]>>>,
    phase:RefCell<Phase>,offer_digest:Cell<Option<[u8;32]>>,offer_event:Cell<Option<[u8;32]>>,peer_author:Cell<Option<[u8;32]>>,active:RefCell<Option<Promise>>,closing:RefCell<Option<Promise>>,
    abort:RefCell<Option<AbortHandle>>,activating:Cell<bool>,
}
impl MakerControl {
    fn current(&self)->std::result::Result<(),JsValue> {
        let phase=self.phase.try_borrow().map_err(|_|refused("reverse maker inspection active"))?;
        if self.activating.get() || self.active.borrow().is_some() || self.closing.borrow().is_some()
            || matches!(*phase,Phase::Busy|Phase::Closed) {return Err(refused("reverse maker busy or closed"));}
        drop(phase);
        self.life.observe().map_err(|e|refused(e.0))?;Ok(())
    }
    fn stop(&self) {
        self.life.revoke();self.root.borrow_mut().take();
        if let Some(a)=self.abort.borrow_mut().take(){a.abort();}
        // Synchronous context observation may revoke us while an inspection
        // holds the phase. The shared lifetime is already revoked; close drains
        // the retained child after that stack unwinds, without borrowing twice.
        if let Ok(phase)=self.phase.try_borrow(){if let Phase::Handed(c)=&*phase{c.stop();}}
    }
    fn close(self:&Rc<Self>)->Promise {
        if let Some(p)=self.closing.borrow().as_ref(){return p.clone();}
        let callbacks=Rc::new(RefCell::new(None));let capture=Rc::clone(&callbacks);
        let promise=Promise::new(&mut move |resolve,reject|{capture.replace(Some((resolve,reject)));});
        self.closing.replace(Some(promise.clone()));let active=self.active.borrow().clone();self.stop();
        let c=Rc::clone(self);
        let _drain=future_to_promise(async move {
            if let Some(active)=active{let _=JsFuture::from(active).await;}
            let previous=c.phase.replace(Phase::Closed);
            let result=if let Phase::Handed(child)=previous {JsFuture::from(child.close()).await.map(|_|())}
                else {let first=c.life.store.close().await;let protocol=c.life.protocol.borrow().clone();
                    let second=if let Some(store)=protocol {store.quiesce_and_release().await}else{Ok(())};
                    first.and(second).map_err(|e|failure(Failure::Storage(e)))};
            if let Some((resolve,reject))=callbacks.borrow_mut().take(){match result {Ok(())=>{let _=resolve.call1(&JsValue::UNDEFINED,&JsValue::UNDEFINED);},Err(e)=>{let _=reject.call1(&JsValue::UNDEFINED,&e);}}}
            Ok(JsValue::UNDEFINED)
        });promise
    }
    fn run(self:&Rc<Self>,cap:&JsValue,action:&str,input:[u8;32],work:impl Future<Output=std::result::Result<JsValue,JsValue>>+'static)->Promise {
        if let Err(e)=self.current(){return Promise::reject(&e);}
        self.activating.set(true);let admitted=self.life.activate(cap,action,input);self.activating.set(false);
        if let Err(e)=admitted{return Promise::reject(&e);}
        if let Err(e)=self.current(){self.life.stage.borrow_mut().take();return Promise::reject(&e);}
        let (abort,registration)=AbortHandle::new_pair();self.abort.replace(Some(abort));let c=Rc::clone(self);
        let promise=future_to_promise(async move {
            let result=match Abortable::new(work,registration).await {Ok(v)=>v,Err(_)=>Err(refused("reverse maker operation cancelled"))};
            let result=result.and_then(|v|{c.life.observe().map_err(|e|refused(e.0))?;Ok(v)});
            c.abort.borrow_mut().take();c.life.stage.borrow_mut().take();c.active.borrow_mut().take();
            if result.is_err() && c.closing.borrow().is_none(){let _=JsFuture::from(c.close()).await;}result
        });self.active.replace(Some(promise.clone()));promise
    }
}
fn p(error:crate::basicswap::Error)->JsValue {refused(error.0)}
fn output_offer(offer:&CheckedOwnOffer)->serde_json::Value {
    let v=offer.view();serde_json::json!({"schema":1,"tag":"offer","wire":offer.bytes(),"eventId":hex::encode(v.event_id),
        "offerEvent":hex::encode(v.event_id),"requestEvent":null,"transcript":null,"semanticDeadline":v.deadline.to_string(),
        "transportExpiresAt":v.expires.to_string(),"validUntil":v.deadline.to_string(),"fundingReady":false,"responderRetained":false})
}

/// No public constructor, JSON import or caller-selected role.
#[wasm_bindgen]
pub struct PlatformReverseMaker {control:Rc<MakerControl>}
#[wasm_bindgen]
impl PlatformReverseMaker {
    #[wasm_bindgen(js_name=fromOwner)]
    pub fn from_owner(capability:&JsValue)->std::result::Result<PlatformReverseMaker,JsValue> {
        let input=claim_owner(capability).map_err(|_|refused("reverse maker capability refused"))?;
        let root=root(field(&input,"root")?)?;exact(&input,&["schema","claim","host","root"])?;
        if field(&input,"schema")?.as_f64()!=Some(1.0){return Err(refused("reverse maker schema"));}
        let binding=Rc::new(MakerBinding::from_import(ImportedMakerClaim {text:text(&field(&input,"claim")?,160*1024)?}).map_err(p)?);
        let host=field(&input,"host")?;
        let store=BrowserFencedStore::claim_reverse_original(host.clone(),binding.context()).map_err(|e|failure(Failure::Storage(e)))?;
        let life=Rc::new(Lifetime {binding:OriginalBinding::Reverse(Rc::clone(&binding)),
            store:FencedOutboxStore::new_reverse_original(store.clone(),binding.context()),live:store.context(),host,
            closed:Cell::new(false),initialized:Cell::new(false),stage:RefCell::new(None),protocol:RefCell::new(None),
            protocol_host:RefCell::new(None),recovery_stores:RefCell::new(Vec::new())});
        life.observe().map_err(|e|{life.revoke();p(e)})?;
        Ok(Self {control:Rc::new(MakerControl {life,binding,root:RefCell::new(Some(root)),phase:RefCell::new(Phase::Fresh),offer_digest:Cell::new(None),offer_event:Cell::new(None),peer_author:Cell::new(None),
            active:RefCell::new(None),closing:RefCell::new(None),abort:RefCell::new(None),activating:Cell::new(false)})})
    }
    pub fn observe(&self)->std::result::Result<String,JsValue> {
        self.control.current()?;let c=&self.control;let e=c.binding.approval().economics();let direction=c.binding.approval().direction().map_err(p)?;
        let phase=match &*c.phase.borrow(){Phase::Fresh=>"fresh",Phase::Offer(..)=>"offered",Phase::Responder(_)=>"acknowledged",Phase::Handed(_)=>"handed-off",Phase::Busy|Phase::Closed=>return Err(refused("reverse maker busy or closed"))};
        project(&c.life,&serde_json::json!({"schema":1,"origin":"reverse-maker-follower-v1","direction":direction.name(),"protocolRole":"follower",
            "economicAmounts":{"ltcAtoms":e.ltc_amount.to_string(),"wowAtoms":e.wow_amount.to_string()},
            "offerAmounts":{"coinFrom":direction.pair().privacy.coin_id().to_string(),"coinTo":direction.pair().utxo.coin_id().to_string(),"amountFrom":e.wow_amount.to_string(),"amountTo":e.ltc_amount.to_string()},
            "phase":phase,"validUntil":c.binding.context().deadline().to_string()}))
    }
    #[wasm_bindgen(js_name=transportBinding)]
    pub fn transport_binding(&self)->std::result::Result<String,JsValue> {
        self.control.current()?;project(&self.control.life,&serde_json::json!({"offerEventId32":self.control.offer_event.get().map(hex::encode),"peerAuthor32":self.control.peer_author.get().map(hex::encode)}))
    }
    #[wasm_bindgen(js_name=prepareOfferOnce)]
    pub fn prepare_offer_once(&self,capability:&JsValue,recipient:&str)->Promise {
        let discovery=match owned::public_discovery(){Ok(v)=>v,Err(e)=>return Promise::reject(&p(e))};
        let expected=hex::encode(crate::basicswap::outbound::public(&discovery));
        if recipient!=expected{return Promise::reject(&refused("reverse maker discovery recipient differs"));}
        if !matches!(*self.control.phase.borrow(),Phase::Fresh){return Promise::reject(&refused("reverse maker offer already attempted"));}
        let c=Rc::clone(&self.control);let work=Rc::clone(&c);let input=hash(expected.as_bytes());
        c.run(capability,"prepare-offer",input,async move {
            if !matches!(work.phase.replace(Phase::Busy),Phase::Fresh){return Err(refused("reverse maker offer phase differs"));}
            let protector=work.binding.context().descriptor().protector(work.root.borrow().as_ref().ok_or_else(||refused("reverse maker root retired"))?);
            let mut journal=Outbox::create_reverse_owned(work.life.store.clone(),protector,work.life.binding.namespace(),work.binding.approval().clone(),work.life.as_ref(),&mut OsRng).await.map_err(p)?;
            work.life.initialized.set(true);
            let offer=journal.enqueue_reverse_owned_offer(work.binding.approval(),&discovery.public_key(),work.life.as_ref(),&mut OsRng).await.map_err(p)?;
            work.offer_digest.set(Some(hash(offer.bytes())));work.offer_event.set(Some(offer.view().event_id));
            let output=output_offer(&offer);
            work.phase.replace(Phase::Offer(Box::new((journal,offer))));js_sys::JSON::parse(&project(&work.life,&output)?).map_err(|_|refused("reverse frame projection"))
        })
    }
    #[wasm_bindgen(js_name=inspectConnect)]
    pub fn inspect_connect(&self,input:&JsValue)->std::result::Result<String,JsValue> {
        self.control.current()?;let bytes=wire(input)?;
        let mut phase=self.control.phase.borrow_mut();let Phase::Offer(owned)=&mut *phase else{return Err(refused("reverse maker offer required"));};
        let (journal,_)=owned.as_mut();
        let checked=journal.receive_owned_request(&bytes,self.control.life.as_ref()).map_err(p)?;
        drop(phase);
        project(&self.control.life,&serde_json::json!({"schema":1,"kind":"connect","digest32":hex::encode(hash(&bytes)),"validUntil":checked.connection.expires.to_string()}))
    }
    #[wasm_bindgen(js_name=answerConnectOnce)]
    pub fn answer_connect_once(&self,capability:&JsValue,input:&JsValue)->Promise {
        if let Err(e)=self.inspect_connect(input){return Promise::reject(&e);}
        let bytes=match wire(input){Ok(v)=>v,Err(e)=>return Promise::reject(&e)};let c=Rc::clone(&self.control);let work=Rc::clone(&c);
        c.run(capability,"answer-connect",hash(&bytes),async move {
            let Phase::Offer(owned)=work.phase.replace(Phase::Busy) else{return Err(refused("reverse maker offer phase differs"));};
            let (mut journal,offer)=*owned;
            let request=journal.receive_owned_request(&bytes,work.life.as_ref()).map_err(p)?;
            let ack=journal.enqueue_reverse_owned_ack(&offer,&request,work.binding.approval(),work.life.as_ref(),&mut OsRng).await.map_err(p)?;
            let v=ack.view();let peer_author=v.requested_key;let mut output=serde_json::json!({"schema":1,"tag":"ack","wire":ack.bytes(),"eventId":hex::encode(v.event_id),
                "offerEvent":hex::encode(v.offer_event),"requestEvent":hex::encode(v.request_event),"transcript":null,
                "semanticDeadline":v.deadline.to_string(),"transportExpiresAt":v.expires.to_string(),"validUntil":v.deadline.to_string(),"fundingReady":false,"responderRetained":true});
            let route=ReverseResponderRoute::from_responder(&offer,&request,ack,work.binding.approval().clone(),work.life.observe().map_err(p)?.now).map_err(p)?
                .initial_active(work.binding.take_initial().map_err(p)?).map_err(p)?;
            output["transcript"]=hex::encode(route.commitment()).into();
            let responder=ReverseResponder::pin(journal,route,Rc::clone(&work.life)).await.map_err(p)?;
            work.peer_author.set(Some(peer_author));
            work.phase.replace(Phase::Responder(Box::new(responder)));js_sys::JSON::parse(&project(&work.life,&output)?).map_err(|_|refused("reverse frame projection"))
        })
    }
    #[wasm_bindgen(js_name=inspectIntent)]
    pub fn inspect_intent(&self,input:&JsValue)->std::result::Result<String,JsValue> {
        self.control.current()?;let bytes=wire(input)?;let mut phase=self.control.phase.borrow_mut();
        let Phase::Responder(responder)=&mut *phase else{return Err(refused("reverse maker responder required"));};
        let value=responder.inspect_intent(&bytes).map_err(p)?;drop(phase);
        project(&self.control.life,&value)
    }
    #[wasm_bindgen(js_name=acceptIntentOnce)]
    pub fn accept_intent_once(&self,capability:&JsValue,input:&JsValue)->Promise {
        if let Err(e)=self.inspect_intent(input){return Promise::reject(&e);}
        let bytes=match wire(input){Ok(v)=>v,Err(e)=>return Promise::reject(&e)};let c=Rc::clone(&self.control);let work=Rc::clone(&c);
        c.run(capability,"accept-reverse-intent",hash(&bytes),async move {
            let Phase::Responder(responder)=work.phase.replace(Phase::Busy) else{return Err(refused("reverse maker responder phase differs"));};
            let (bound,admitted)=(*responder).admit(&bytes).map_err(p)?;let bid=admitted.bid_id();
            let admission=admission::AdmittedPreBid::from_reverse(admitted);
            let root=work.root.borrow_mut().take().ok_or_else(||refused("reverse maker root retired"))?;
            let (owner,handoff)=NativeOwner::from_reverse_responder(bound,admission,root,work.binding.context().descriptor().backend_identity(),OsRng).await.map_err(failure)?;
            let control=Rc::new(Control {life:Rc::clone(&work.life),owner,abort:RefCell::new(None),active:RefCell::new(None),closing:RefCell::new(None),activating:Cell::new(false),msg3_exposed:RefCell::new(None),snapshot_exposed:Cell::new(false)});
            // Retain the child before any callback or await can revoke the parent.
            work.phase.replace(Phase::Handed(Rc::clone(&control)));
            let origin=PlatformReverseFollowerFundingOrigin {control:Rc::clone(&control),binding:Rc::clone(&work.binding),child:handoff.session().digest(),deadline:handoff.session().deadline,bid,offer_digest:work.offer_digest.get().ok_or_else(||refused("reverse maker original offer missing"))?,consumed:false};
            let actor=JsValue::from(PlatformOwnedFollower {control:Rc::clone(&control)});
            let host=claim_reverse_sibling(&work.life.host,&actor,&hex::encode(handoff.session().digest()),&hex::encode(handoff.namespace()),&handoff.session().deadline.to_string(),&JsValue::from(origin))
                .map_err(|_|refused("reverse follower sibling refused"))?;
            work.life.observe().map_err(p)?;
            let store=BrowserFencedStore::claim_reverse_follower_protocol(host.clone(),handoff.session(),work.life.binding.generation()).map_err(|e|failure(Failure::Storage(e)))?;
            work.life.protocol_host.replace(Some(host));work.life.protocol.replace(Some(store.clone()));
            control.owner.create_v2(handoff,store).await.map_err(failure)?;
            Ok(actor)
        })
    }
    pub fn close(&self)->Promise {self.control.close()}
}
impl Drop for PlatformReverseMaker {fn drop(&mut self){self.control.stop();}}
#[wasm_bindgen]
pub struct PlatformReverseFollowerFundingOrigin {
    control:Rc<Control>,binding:Rc<MakerBinding>,child:[u8;32],deadline:u64,bid:[u8;28],offer_digest:[u8;32],consumed:bool,
}
#[wasm_bindgen]
impl PlatformReverseFollowerFundingOrigin {
    #[wasm_bindgen(js_name=consumeWithActor)]
    pub fn consume_with_actor(&mut self,actor:&PlatformOwnedFollower,parent:&JsValue)->std::result::Result<String,JsValue> {
        if self.consumed || !Rc::ptr_eq(&self.control,&actor.control) || !js_sys::Object::is(&self.control.life.host,parent){return Err(refused("reverse follower origin refused"));}
        self.control.life.observe().map_err(p)?;let binding=&self.binding;let d=binding.context().descriptor();let t=binding.approval().terms();let e=binding.approval().economics();
        self.consumed=true;
        Ok(serde_json::json!({"schema":1,"kind":"reverse-responder","codec":"owned-reverse-offer-v1","wallet32":hex::encode(d.wallet()),"approvalId32":hex::encode(d.approval_id()),
            "approval32":hex::encode(d.approval()),"backend32":hex::encode(d.backend_identity()),"parentNamespace32":hex::encode(d.namespace()),"parentSession32":hex::encode(binding.context().session()),
            "childSession32":hex::encode(self.child),"bidId28":hex::encode(self.bid),"offerDigest32":hex::encode(self.offer_digest),"activePolicy32":hex::encode(binding.initial_commitment()),"generation":binding.context().generation().to_string(),"deadline":self.deadline.to_string(),
            "protocol_version":t.protocol_version.to_string(),"coin_from":t.coin_from.to_string(),"coin_to":t.coin_to.to_string(),"swap_type":t.swap_type.to_string(),"amount_from":t.amount_from.to_string(),"amount_to":t.amount_to.to_string(),
            "fee_from":e.wow_fee_rate.to_string(),"fee_to":e.ltc_fee_rate.to_string()}).to_string())
    }
}
