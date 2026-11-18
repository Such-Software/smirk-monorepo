//! Fixed reverse requester import. The original committed kind-12 and verified
//! kind-13 proof are consumed into the existing leader engine exactly once.
use super::*;
use crate::basicswap::{messages::{CheckedOffer,CheckedConnect},outbox::{CommittedConnection,SessionKeys,reverse_requester::ReverseRequester},MessageContext,WorkProgress};
use crate::basicswap::protocol_vault_async::{reverse_import::RequesterBinding,reverse_admission::ReverseRequesterRoute};
use wasm_bindgen_futures::JsFuture;
#[wasm_bindgen(raw_module="@smirk/internal/protocol-reverse-owner")]
extern "C" {
    #[wasm_bindgen(catch,js_name=claimReverseRequesterOwner)]
    fn claim_owner(capability:&JsValue)->std::result::Result<JsValue,JsValue>;
    #[wasm_bindgen(catch,js_name=claimReverseTradeStage)]
    pub(super) fn claim_trade_stage(session:&str,action:&str,binding:&str)->std::result::Result<JsValue,JsValue>;
    #[wasm_bindgen(catch,js_name=claimReverseLeaderPreparation)]
    fn claim_preparation(capability:&JsValue)->std::result::Result<JsValue,JsValue>;
    #[wasm_bindgen(catch,js_name=claimReverseLeaderSibling)]
    fn claim_sibling(parent:&JsValue,actor:&JsValue,session:&str,namespace:&str,template:&str,deadline:&str,origin:&JsValue)->std::result::Result<JsValue,JsValue>;
}
pub(in crate::basicswap::protocol_vault_async) struct ImportedRequesterClaim {text:String}
impl ImportedRequesterClaim {pub(in crate::basicswap::protocol_vault_async) fn into_text(self)->String {self.text}}
struct Connected {journal:Outbox<Store>,offer:CheckedOffer,request:CommittedConnection,messaging:k256::SecretKey}
enum Phase {Fresh,Connected(Connected),Acknowledged(ReverseRequester<Store,Lifetime>),Handed(Rc<Control>),Busy,Closed}
struct RequesterControl {
    life:Rc<Lifetime>,binding:Rc<RequesterBinding>,parent:JsValue,root:RefCell<Option<Zeroizing<[u8;32]>>>,phase:RefCell<Phase>,offer_event:[u8;32],peer_author:Cell<Option<[u8;32]>>,
    active:RefCell<Option<Promise>>,closing:RefCell<Option<Promise>>,abort:RefCell<Option<AbortHandle>>,activating:Cell<bool>,
}
fn p(e:Error)->JsValue {refused(e.0,None)}
impl RequesterControl {
    fn current(&self)->std::result::Result<(),JsValue> {
        let phase=self.phase.try_borrow().map_err(|_|refused("reverse requester inspection active",None))?;
        if self.activating.get() || self.active.borrow().is_some() || self.closing.borrow().is_some() || matches!(*phase,Phase::Busy|Phase::Closed){return Err(refused("reverse requester busy or closed",None));}
        drop(phase);self.life.observe().map_err(p)?;Ok(())
    }
    fn stop(&self){self.life.closed.set(true);self.life.store.revoke();self.root.borrow_mut().take();if let Some(a)=self.abort.borrow_mut().take(){a.abort();}
        if let Ok(phase)=self.phase.try_borrow(){if let Phase::Handed(c)=&*phase{c.stop();}}}
    fn close(self:&Rc<Self>)->Promise {
        if let Some(p)=self.closing.borrow().as_ref(){return p.clone();}
        let callbacks=Rc::new(RefCell::new(None));let capture=Rc::clone(&callbacks);
        let promise=Promise::new(&mut move |resolve,reject|{capture.replace(Some((resolve,reject)));});
        self.closing.replace(Some(promise.clone()));let active=self.active.borrow().clone();self.stop();let c=Rc::clone(self);
        let _drain=future_to_promise(async move {
            if let Some(active)=active{let _=JsFuture::from(active).await;}
            let previous=c.phase.replace(Phase::Closed);
            let result=if let Phase::Handed(child)=previous {JsFuture::from(child.close()).await.map(|_|())}
                else {c.life.store.close().await.map_err(|e|refused("reverse requester cleanup",Some(e)))};
            if let Some((resolve,reject))=callbacks.borrow_mut().take(){match result {Ok(())=>{let _=resolve.call1(&JsValue::UNDEFINED,&JsValue::UNDEFINED);},Err(e)=>{let _=reject.call1(&JsValue::UNDEFINED,&e);}}}Ok(JsValue::UNDEFINED)
        });promise
    }
    fn run(self:&Rc<Self>,action:&str,input:[u8;32],work:impl std::future::Future<Output=std::result::Result<JsValue,JsValue>>+'static)->Promise {
        if let Err(e)=self.current(){return Promise::reject(&e);}
        self.activating.set(true);let admitted=self.life.consume_stage(action,&hex::encode(input));self.activating.set(false);
        if let Err(e)=admitted{return Promise::reject(&p(e));}
        if let Err(e)=self.current(){self.life.stage_deadline.set(None);return Promise::reject(&e);}
        let (abort,registration)=AbortHandle::new_pair();self.abort.replace(Some(abort));let c=Rc::clone(self);
        let promise=future_to_promise(async move {
            let result=match Abortable::new(work,registration).await {Ok(v)=>v,Err(_)=>Err(refused("reverse requester operation cancelled",None))};
            let result=result.and_then(|v|{c.life.observe().map_err(p)?;Ok(v)});
            c.abort.borrow_mut().take();c.life.stage_deadline.set(None);c.active.borrow_mut().take();
            if result.is_err() && c.closing.borrow().is_none(){let _=JsFuture::from(c.close()).await;}result
        });self.active.replace(Some(promise.clone()));promise
    }
    fn inspect_ack(&self,bytes:&[u8])->std::result::Result<CheckedConnect,JsValue> {
        self.current()?;let phase=self.phase.try_borrow().map_err(|_|refused("reverse requester inspection active",None))?;
        let Phase::Connected(v)=&*phase else{return Err(refused("reverse requester connect required",None));};
        let now=self.life.observe().map_err(p)?.now;
        let received=crate::basicswap::receive(bytes,&v.messaging,now).map_err(p)?;
        let checked=crate::basicswap::outbox::checked_mainnet_connection(&received,now).map_err(p)?;
        // This read validates the exact original request without consuming it.
        ReverseRequesterRoute::from_requester(&v.offer,&v.request,&checked,self.binding.approval().clone(),now).map_err(p)?;
        drop(phase);self.life.observe().map_err(p)?;Ok(checked)
    }
}
struct YieldOnce(bool);
impl std::future::Future for YieldOnce {type Output=();fn poll(mut self:std::pin::Pin<&mut Self>,cx:&mut std::task::Context<'_>)->std::task::Poll<()> {
    if self.0{std::task::Poll::Ready(())}else{self.0=true;cx.waker().wake_by_ref();std::task::Poll::Pending}}}
#[wasm_bindgen]
pub struct PlatformReverseRequester {control:Rc<RequesterControl>}
#[wasm_bindgen]
impl PlatformReverseRequester {
    #[wasm_bindgen(js_name=fromOwner)]
    pub fn from_owner(capability:&JsValue)->std::result::Result<Self,JsValue> {
        let input=claim_owner(capability).map_err(|_|refused("reverse requester capability refused",None))?;
        let transfer=field(&input,"root")?;
        if transfer.dyn_ref::<Uint8Array>().is_some_and(|v|v.buffer().is_instance_of::<js_sys::SharedArrayBuffer>()) {return Err(refused("reverse requester root transfer shared",None));}
        let root=scoped_root(transfer)?;
        if *root==[0;32]{return Err(refused("reverse requester root transfer identity",None));}
        let keys=Reflect::own_keys(&input).map_err(|_|refused("reverse requester schema",None))?;
        if keys.length()!=4 || ["schema","claim","host","root"].iter().any(|name|!keys.iter().any(|v|v.as_string().as_deref()==Some(name))) || field(&input,"schema")?.as_f64()!=Some(1.0) {return Err(refused("reverse requester schema",None));}
        let text=field(&input,"claim")?.as_string().ok_or_else(||refused("reverse requester claim encoding",None))?;
        let binding=Rc::new(RequesterBinding::from_import(ImportedRequesterClaim {text}).map_err(p)?);
        let parent=field(&input,"host")?;let store=BrowserFencedStore::claim_reverse_original(parent.clone(),binding.context()).map_err(|e|refused("reverse requester custody",Some(e)))?;
        let life=Rc::new(Lifetime {store:Store::new_reverse_original(store.clone(),binding.context()),binding:OriginalOwnerBinding::Reverse(Rc::clone(&binding)),live:store.context(),closed:Cell::new(false),
            deadline:Cell::new(binding.context().deadline()),stage_deadline:Cell::new(None),initialized:Cell::new(false)});
        life.observe().map_err(|e|{life.closed.set(true);life.store.revoke();p(e)})?;
        let original=binding.inspect_original_offer(life.observe().map_err(p)?.now).map_err(|e|{life.closed.set(true);life.store.revoke();p(e)})?;
        Ok(Self {control:Rc::new(RequesterControl {life,binding,parent,root:RefCell::new(Some(root)),phase:RefCell::new(Phase::Fresh),offer_event:original.event_id,peer_author:Cell::new(None),active:RefCell::new(None),closing:RefCell::new(None),abort:RefCell::new(None),activating:Cell::new(false)})})
    }
    pub fn observe(&self)->std::result::Result<String,JsValue> {
        self.control.current()?;let c=&self.control;let e=c.binding.approval().economics();let direction=c.binding.approval().direction().map_err(p)?;
        let phase=match &*c.phase.borrow(){Phase::Fresh=>"fresh",Phase::Connected(_)=>"connected",Phase::Acknowledged(_)=>"acknowledged",Phase::Handed(_)=>"handed-off",Phase::Busy|Phase::Closed=>return Err(refused("reverse requester phase",None))};
        Ok(serde_json::json!({"schema":1,"origin":"reverse-requester-leader-v1","direction":direction.name(),"protocolRole":"leader",
            "economicAmounts":{"ltcAtoms":e.ltc_amount.to_string(),"wowAtoms":e.wow_amount.to_string()},"offerAmounts":{"coinFrom":direction.pair().privacy.coin_id().to_string(),"coinTo":direction.pair().utxo.coin_id().to_string(),"amountFrom":e.wow_amount.to_string(),"amountTo":e.ltc_amount.to_string()},"phase":phase,"validUntil":c.binding.context().deadline().to_string()}).to_string())
    }
    #[wasm_bindgen(js_name=transportBinding)]
    pub fn transport_binding(&self)->std::result::Result<String,JsValue> {self.control.current()?;
        Ok(serde_json::json!({"offerEventId32":hex::encode(self.control.offer_event),"peerAuthor32":self.control.peer_author.get().map(hex::encode)}).to_string())}
    #[wasm_bindgen(js_name=inspectOffer)]
    pub fn inspect_offer(input:&JsValue)->std::result::Result<String,JsValue> {
        let bytes=leader_bytes(input).map_err(p)?;
        super::super::owned_follower::inspect_reverse_offer(&bytes,||{let now=js_sys::Date::now()/1000.0;
            if !now.is_finite() || !(0.0..=9_007_199_254_740_991.0).contains(&now){return Err(Error("reverse discovery clock refused"));}u64::try_from(js_sys::BigInt::new(&JsValue::from_f64(now.floor())).map_err(|_|Error("reverse discovery clock refused"))?).map_err(|_|Error("reverse discovery clock refused"))}).map_err(p)
    }
    #[wasm_bindgen(js_name=prepareConnectOnce)]
    pub fn prepare_connect_once(&self)->Promise {
        if !matches!(*self.control.phase.borrow(),Phase::Fresh){return Promise::reject(&refused("reverse requester connect already attempted",None));}
        let c=Rc::clone(&self.control);let work=Rc::clone(&c);
        c.run("prepare-connect",c.binding.offer_digest(),async move {
            if !matches!(work.phase.replace(Phase::Busy),Phase::Fresh){return Err(refused("reverse requester connect phase",None));}
            let now=work.life.observe().map_err(p)?.now;let offer=work.binding.inspect_original_offer(now).map_err(p)?;
            let protector=work.binding.context().descriptor().protector(work.root.borrow().as_ref().ok_or_else(||refused("reverse requester root retired",None))?);
            let mut journal=Outbox::create(work.life.store.clone(),protector,work.life.binding.namespace(),now,&mut OsRng).await.map_err(p)?;
            work.life.initialized.set(true);work.life.observe().map_err(p)?;
            let messaging=crate::basicswap::outbox::owned_offer::secret(&mut OsRng).map_err(p)?;let route=crate::basicswap::outbox::owned_offer::secret(&mut OsRng).map_err(p)?;
            let recipient=k256::PublicKey::from_sec1_bytes(&offer.advertisement.sender).map_err(|_|refused("reverse offer peer key",None))?;
            let mut draft=crate::basicswap::prepare_request(&offer.advertisement,&MessageContext {sender:&messaging,recipient:&recipient,event_signer:&route,address_prefix:crate::basicswap::outbox::MAINNET_MESSAGING_ADDRESS_PREFIX,sent:now,ttl_seconds:3600},&mut OsRng).map_err(p)?;
            loop {work.life.observe().map_err(p)?;if draft.advance_work(4096).map_err(p)?==WorkProgress::Ready{break;}YieldOnce(false).await;}
            let frame=draft.finish(&route,work.life.observe().map_err(p)?.now,&mut OsRng).map_err(p)?;
            let request=journal.enqueue_checked_connection(&frame,SessionKeys {messaging:messaging.clone(),route},&offer,work.life.observe().map_err(p)?.now,&mut OsRng).await.map_err(p)?;
            let delivery=crate::basicswap::outbox::reverse_requester::reserve_initial_connection(
                &mut journal,&request,&frame,work.life.as_ref(),&mut OsRng).await.map_err(p)?;
            let output=serde_json::json!({"schema":1,"tag":"connect","wire":delivery.bytes,"id":hex::encode(frame.id()),"eventId":hex::encode(frame.event_id()),"sent":now.to_string(),"expires":frame.expires().to_string(),"validUntil":frame.valid_until().to_string(),"fundingReady":false});
            work.phase.replace(Phase::Connected(Connected {journal,offer,request,messaging}));Ok(js(&output))
        })
    }
    #[wasm_bindgen(js_name=inspectAck)]
    pub fn inspect_ack(&self,input:&JsValue)->std::result::Result<String,JsValue> {let bytes=leader_bytes(input).map_err(p)?;let ack=self.control.inspect_ack(&bytes)?;
        Ok(serde_json::json!({"schema":1,"kind":"ack","digest32":hex::encode(super::super::hash(&bytes)),"validUntil":ack.connection.expires.to_string()}).to_string())}
    #[wasm_bindgen(js_name=acceptAckOnce)]
    pub fn accept_ack_once(&self,input:&JsValue)->Promise {
        let bytes=match leader_bytes(input){Ok(v)=>v,Err(e)=>return Promise::reject(&p(e))};if let Err(e)=self.control.inspect_ack(&bytes){return Promise::reject(&e);}
        let c=Rc::clone(&self.control);let work=Rc::clone(&c);c.run("accept-ack",super::super::hash(&bytes),async move {
            let Phase::Connected(mut v)=work.phase.replace(Phase::Busy) else{return Err(refused("reverse requester connect phase",None));};let now=work.life.observe().map_err(p)?.now;
            let received=crate::basicswap::receive(&bytes,&v.messaging,now).map_err(p)?;let ack=crate::basicswap::outbox::checked_mainnet_connection(&received,now).map_err(p)?;
            v.journal.accept_ack(&v.request.event_id,&ack.connection,now,&mut OsRng).await.map_err(p)?;
            let route=ReverseRequesterRoute::from_requester(&v.offer,&v.request,&ack,work.binding.approval().clone(),work.life.observe().map_err(p)?.now).map_err(p)?.initial_active(work.binding.take_initial().map_err(p)?).map_err(p)?;
            let requester=ReverseRequester::pin(v.journal,v.request,route,Rc::clone(&work.life)).await.map_err(p)?;
            work.peer_author.set(Some(ack.connection.route_key));
            work.phase.replace(Phase::Acknowledged(requester));Ok(JsValue::UNDEFINED)
        })
    }
    #[wasm_bindgen(js_name=prepareIntentOnce)]
    pub fn prepare_intent_once(&self)->Promise {
        let c=Rc::clone(&self.control);let work=Rc::clone(&c);c.run("prepare-reverse-intent",c.binding.offer_digest(),async move {
            let Phase::Acknowledged(mut requester)=work.phase.replace(Phase::Busy) else{return Err(refused("reverse requester ACK required",None));};
            let wire=requester.commit_intent(&mut OsRng).await.map_err(p)?;
            let info=requester.committed_frame().map_err(p)?;
            work.phase.replace(Phase::Acknowledged(requester));Ok(js(&serde_json::json!({"schema":1,"tag":"reverse-intent","wire":wire,"id":hex::encode(info.id),"eventId":hex::encode(info.event),"sent":info.sent.to_string(),"expires":info.expires.to_string(),"validUntil":info.valid_until.to_string(),"fundingReady":false})))
        })
    }
    #[wasm_bindgen(js_name=inspectReverseAcceptFrame)]
    pub fn inspect_reverse_accept_frame(&self,input:&JsValue)->std::result::Result<String,JsValue> {
        self.control.current()?;let bytes=leader_bytes(input).map_err(p)?;let phase=self.control.phase.try_borrow().map_err(|_|refused("reverse requester inspection active",None))?;
        let Phase::Acknowledged(requester)=&*phase else{return Err(refused("reverse requester intent required",None));};
        let result=requester.inspect_accept_frame(&bytes).map_err(p)?;drop(phase);self.control.life.observe().map_err(p)?;Ok(result.to_string())
    }
    #[wasm_bindgen(js_name=acceptReverseOnce)]
    pub fn accept_reverse_once(&self,capability:&JsValue,parent:&JsValue,splits:&JsValue)->Promise {
        let input=(||{let parent=leader_bytes(parent).map_err(p)?;let parts=splits.dyn_ref::<js_sys::Array>().ok_or_else(||refused("reverse proof split shape",None))?;
            if parts.length()!=4{return Err(refused("reverse proof split shape",None));}let mut frames=vec![parent];for part in parts.iter(){frames.push(leader_bytes(&part).map_err(p)?);}Ok(frames)})();
        let frames=match input{Ok(v)=>v,Err(e)=>return Promise::reject(&e)};
        let text=match claim_preparation(capability).ok().and_then(|v|v.as_string()){Some(v) if v.len()<=65536=>v,_=>return Promise::reject(&refused("reverse leader preparation claim",None))};
        let claim:LeaderPreparation=match serde_json::from_str(&text){Ok(v)=>v,Err(_)=>return Promise::reject(&refused("reverse leader preparation schema",None))};
        let c=Rc::clone(&self.control);let work=Rc::clone(&c);let input=super::super::hash(text.as_bytes());
        c.run("create-v3",input,async move {
            if claim.schema!=1 || claim.session!=hex::encode(work.binding.context().session()) || claim.generation!=work.binding.context().generation().to_string()
                || claim.descriptor!=work.binding.context().descriptor().json().map_err(p)? || claim.template.deadline().map_err(leader_failure)?>work.life.deadline.get(){return Err(refused("reverse leader preparation binding differs",None));}
            let template=claim.template.approval_reverse(work.binding.approval()).map_err(leader_failure)?;let commitment=template.commitment();
            if claim.template_commitment32!=hex::encode(commitment){return Err(refused("reverse leader template differs",None));}
            let Phase::Acknowledged(mut requester)=work.phase.replace(Phase::Busy) else{return Err(refused("reverse requester intent required",None));};
            let admitted=requester.verify_accept_frames(&frames).map_err(p)?;let bid=admitted.bid_id();
            let admitted=super::super::leader_admission::AdmittedLeaderBid::from_reverse(admitted,template,work.life.observe().map_err(p)?.now).map_err(leader_failure)?;
            let messaging=requester.bind(&admitted).map_err(p)?;let session=admitted.session.clone();
            let control=Rc::new(Control {lifetime:Rc::clone(&work.life),protector:RefCell::new(None),protocol_sibling:RefCell::new(None),created_host:RefCell::new(None),leader:RefCell::new(None),initial_host:RefCell::new(None),completion:RefCell::new(None),recovery_input:Cell::new(None),recovery_host:RefCell::new(None),recovery_descriptor:RefCell::new(None),recovery_ready:Cell::new(false),recovery_acknowledgement:RefCell::new(None),settlement_acquisition:RefCell::new(None),catalog_failure:RefCell::new(None),journal:RefCell::new(None),started:Cell::new(true),abort:RefCell::new(None),messaging:RefCell::new(None)});
            work.phase.replace(Phase::Handed(Rc::clone(&control)));
            let actor_value=JsValue::from(PlatformReverseLeader {control:Rc::clone(&control)});
            let origin=PlatformReverseLeaderFundingOrigin {control:Rc::clone(&control),parent:work.parent.clone(),binding:Rc::clone(&work.binding),session:session.digest(),deadline:session.deadline,bid,template:commitment,consumed:false};
            let host=claim_sibling(&work.parent,&actor_value,&hex::encode(session.digest()),&hex::encode(super::super::state_leader::namespace(&session).0),&hex::encode(commitment),&session.deadline.to_string(),&JsValue::from(origin)).map_err(|_|refused("reverse leader sibling refused",None))?;
            work.life.observe().map_err(p)?;let store=BrowserFencedStore::claim_leader(host.clone(),&session,work.life.binding.generation()).map_err(|e|refused("reverse leader custody",Some(e)))?;
            control.created_host.replace(Some(host.clone()));control.initial_host.replace(Some(host));
            let root=work.root.borrow_mut().take().ok_or_else(||refused("reverse requester root retired",None))?;
            let protector=work.binding.context().descriptor().protocol_protector(&root,&session).map_err(p)?;drop(root);
            let context=Rc::new(LeaderLifetime {original:Rc::clone(&work.life),store:store.clone(),template:commitment});
            let actor=Rc::new(super::super::AsyncVault::new_leader(store,context,admitted,Box::new(messaging),work.life.binding.generation(),protector,OsRng));
            control.leader.replace(Some(Rc::clone(&actor)));
            let preview=JsFuture::from(control.run_leader(async move {match actor.begin(super::super::Request::CreateV3)?.await?{super::super::PublicResult::LeaderCreated{..}=>{},_=>return Err(super::super::Failure::Identity)}
                match actor.begin(super::super::Request::LeaderPreview)?.await?{super::super::PublicResult::LeaderPreview(v)=>Ok(v),_=>Err(super::super::Failure::Identity)}})).await?;
            let result=js_sys::Object::new();Reflect::set(&result,&"actor".into(),&actor_value).map_err(|_|refused("reverse leader projection",None))?;
            Reflect::set(&result,&"preview".into(),&preview).map_err(|_|refused("reverse leader projection",None))?;Ok(result.into())
        })
    }
    pub fn close(&self)->Promise{self.control.close()}
}
impl Drop for PlatformReverseRequester {fn drop(&mut self){self.control.stop();}}
#[wasm_bindgen]
pub struct PlatformReverseLeader {control:Rc<Control>}
#[wasm_bindgen]
impl PlatformReverseLeader {
    pub fn preview(&self)->Promise{self.control.observe_leader_preparation()}
    #[wasm_bindgen(js_name=completeInitialLeader)]
    pub fn complete_initial_leader(&self,value:&JsValue)->std::result::Result<(),JsValue>{self.control.complete_initial_leader(value).map_err(|e|{self.control.stop();leader_failure(e)})}
    #[wasm_bindgen(js_name=materializeLeader)]
    pub fn materialize_leader(&self)->Promise{self.control.continue_leader(None)}
    #[wasm_bindgen(js_name=inspectLeaderRecovery)]
    pub fn inspect_leader_recovery(&self,wire:&JsValue)->std::result::Result<String,JsValue>{self.control.inspect_leader_recovery(wire)}
    #[wasm_bindgen(js_name=prepareLeaderRecovery)]
    pub fn prepare_leader_recovery(&self,wire:&JsValue)->Promise{match leader_bytes(wire){Ok(v)=>self.control.continue_leader(Some(v)),Err(e)=>Promise::reject(&p(e))}}
    #[wasm_bindgen(js_name=previewFundedLeader)]
    pub fn preview_funded_leader(&self,policy:&str)->std::result::Result<String,JsValue>{self.control.funded_preview(policy).map_err(leader_failure)}
    #[wasm_bindgen(js_name=prepareFundedLeader)]
    pub fn prepare_funded_leader(&self,cap:&JsValue)->Promise{self.control.prepare_funded(cap)}
    #[wasm_bindgen(js_name=recoveryCatalogSupported)]
    #[allow(clippy::unused_self)] // Fixed instance ABI, no authority is granted by this flag.
    pub fn recovery_catalog_supported(&self)->bool{true}
    pub fn close(&self)->Promise{self.control.close()}
}
impl Drop for PlatformReverseLeader {fn drop(&mut self){self.control.stop();}}
#[wasm_bindgen]
pub struct PlatformReverseLeaderFundingOrigin {control:Rc<Control>,parent:JsValue,binding:Rc<RequesterBinding>,session:[u8;32],deadline:u64,bid:[u8;28],template:[u8;32],consumed:bool}
#[wasm_bindgen]
impl PlatformReverseLeaderFundingOrigin {
    #[wasm_bindgen(js_name=consumeWithActor)]
    pub fn consume_with_actor(&mut self,actor:&PlatformReverseLeader,parent:&JsValue)->std::result::Result<String,JsValue>{
        if self.consumed || !Rc::ptr_eq(&self.control,&actor.control) || !js_sys::Object::is(&self.parent,parent){return Err(refused("reverse leader origin refused",None));}
        self.control.observe().map_err(p)?;self.consumed=true;let d=self.binding.context().descriptor();let t=self.binding.approval().terms();let e=self.binding.approval().economics();
        Ok(serde_json::json!({"schema":1,"kind":"reverse-requester","codec":"owned-reverse-request-v1","wallet32":hex::encode(d.wallet()),"approvalId32":hex::encode(d.approval_id()),"approval32":hex::encode(d.approval()),"backend32":hex::encode(d.backend_identity()),
            "parentNamespace32":hex::encode(d.namespace()),"parentSession32":hex::encode(self.binding.context().session()),"childSession32":hex::encode(self.session),"bidId28":hex::encode(self.bid),"template32":hex::encode(self.template),"offerDigest32":hex::encode(self.binding.offer_digest()),
            "generation":self.binding.context().generation().to_string(),"deadline":self.deadline.to_string(),"protocol_version":t.protocol_version.to_string(),"coin_from":t.coin_from.to_string(),"coin_to":t.coin_to.to_string(),"swap_type":t.swap_type.to_string(),"amount_from":t.amount_from.to_string(),"amount_to":t.amount_to.to_string(),"fee_from":e.wow_fee_rate.to_string(),"fee_to":e.ltc_fee_rate.to_string()}).to_string())
    }
}
