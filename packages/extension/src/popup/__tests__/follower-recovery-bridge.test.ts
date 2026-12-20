/** Actual Rust recovery control with a deterministic scheduler and synthetic custody. */
import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {spawnSync} from 'node:child_process';

let directory:string,executable:string;
before(async()=>{
 const source=await readFile(new URL('../../../../../crates/swap-core/src/basicswap/protocol_vault_async/browser_follower_recovery.rs',import.meta.url),'utf8');
 const begin=source.indexOf('struct RecoveryControl {');
 const end=source.indexOf('#[wasm_bindgen]\npub struct PlatformFollowerRecovery {',begin);
 assert.ok(begin>=0&&end>begin,'actual recovery control region is required');
 const economic=source.indexOf('// Fixed economic operations');
 const operationEnd=source.indexOf('fn economic_operation(',economic);
 const bindingBegin=source.indexOf('fn economic_binding(',operationEnd);
 const implBegin=source.indexOf('impl RecoveryControl {',bindingBegin);
 const implEnd=source.indexOf('#[wasm_bindgen]\nimpl PlatformFollowerRecovery {',implBegin);
 assert.ok(economic>=0&&operationEnd>economic&&bindingBegin>operationEnd&&implEnd>implBegin);
 const owner=await readFile(new URL('../../../../../crates/swap-core/src/basicswap/protocol_vault_async/owned_follower_recovery.rs',import.meta.url),'utf8');
 const operation=owner.indexOf('pub(super) enum EconomicMutation {'),operationClose=owner.indexOf('\n}',operation);
 const identity=owner.indexOf('pub(super) fn economic_identity('),identityClose=owner.indexOf('\n}',identity);
 assert.ok(operation>=0&&operationClose>operation&&identity>operationClose&&identityClose>identity);
 // Keep the real dispatch/retry projection, substituting only fixture custody and chain IDs.
 const model=`mod economic {use super::*; ${owner.slice(operation,operationClose+2)}
 impl NativeRecovery { ${owner.slice(identity,identityClose)} }}
 `;
 const body=model+source.slice(begin,end)+source.slice(economic,operationEnd)+source.slice(bindingBegin,implEnd);

 // Older source lacks the new synchronous admission member; both are exercised unchanged.
 const entering=/entering:\s*Cell<bool>/.test(body)?'entering:Cell::new(false),':'';
 const prefix=String.raw`
use std::{cell::{Cell,RefCell},rc::Rc,pin::Pin,future::Future,task::{Context,Poll,Wake,Waker}};
#[derive(Clone,Debug,PartialEq,Eq)]struct JsValue(&'static str);
impl JsValue{const UNDEFINED:Self=Self("undefined");fn from_str(_: &str)->Self{Self("value")}}
impl From<&'static str>for JsValue{fn from(s:&'static str)->Self{Self(s)}}
#[derive(Clone,Copy,Debug)]struct Error;
#[derive(Clone,Copy,Debug)]struct StoreError;
#[derive(Clone,Copy,Debug)]enum Failure{Busy,Revoked,Encoding,Identity,Reserved,Readback,Protocol(Error),Storage(StoreError),Primary,NativeClose}
type Result<T>=std::result::Result<T,Failure>;
fn failure(v:Failure)->JsValue{JsValue(match v{Failure::Busy=>"busy",Failure::Revoked=>"revoked",Failure::Encoding=>"encoding",Failure::Protocol(_)=>"protocol",Failure::Storage(_)=>"store",Failure::Primary=>"primary",Failure::NativeClose=>"native-close",Failure::Identity=>"identity",Failure::Reserved=>"reserved",Failure::Readback=>"readback"})}
struct Reflect;impl Reflect{fn set(_: &JsValue,_:&JsValue,_:&JsValue)->std::result::Result<bool,JsValue>{Ok(true)}}
thread_local!{static SERIALIZE_FAIL:Cell<bool>=const{Cell::new(false)};}
macro_rules! model_json { ($($tokens:tt)*) => {serde_json::Value::Null}; }
mod serde_json{pub(crate) use model_json as json;pub enum Value{Null,Known,Effect(bool),BadEffect(bool),Digest,BadDigest,Local}impl Value{pub fn is_null(&self)->bool{matches!(self,Self::Null)}pub fn as_str(&self)->Option<&str>{match self{Self::BadDigest=>Some("0000000000000000000000000000000000000000000000000000000000000000"),Self::Digest=>Some("2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a"),Self::Local=>Some("local-tx"),_=>None}}}impl std::ops::Index<&str>for Value{type Output=Self;fn index(&self,key:&str)->&Self{match self{Self::BadEffect(wow)=>match key{"wireDigest32"=>&Self::BadDigest,"localId"=>if *wow{&Self::BadDigest}else{&Self::Local},_=>&Self::Null},Self::Effect(wow)=>match key{"wireDigest32"=>&Self::Digest,"localId"=>if *wow{&Self::Digest}else{&Self::Local},_=>&Self::Null},_=>self}}}pub fn to_string(value: &Value)->std::result::Result<String,()>{if super::SERIALIZE_FAIL.with(|v|v.get()){Err(())}else{Ok(if value.is_null(){"null".into()}else{"known".into()})}}}
fn json(v:&serde_json::Value)->std::result::Result<JsValue,JsValue>{serde_json::to_string(v).map(|s|JsValue::from_str(&s)).map_err(|_|failure(Failure::Encoding))}
mod state{pub struct Reservation;pub struct SignedDeposit;#[derive(Clone,Copy,PartialEq,Eq,Debug)]pub enum EffectKind{Claim,Swipe,WowSweep,Refund}#[derive(Clone,Copy,PartialEq,Eq,Debug)]pub enum Outcome{Submitted,Unknown}}
struct PromiseState{result:Option<std::result::Result<JsValue,JsValue>>,task:Option<Pin<Box<dyn Future<Output=std::result::Result<JsValue,JsValue>>>>>}
#[derive(Clone)]struct Promise(Rc<RefCell<PromiseState>>);
#[derive(Clone)]struct JsFunction{promise:Promise,reject:bool}
impl JsFunction{fn call1(&self,_:&JsValue,v:&JsValue)->std::result::Result<JsValue,JsValue>{self.promise.0.borrow_mut().result=Some(if self.reject{Err(v.clone())}else{Ok(v.clone())});Ok(JsValue::UNDEFINED)}}
impl Promise{fn reject(v:&JsValue)->Self{Self(Rc::new(RefCell::new(PromiseState{result:Some(Err(v.clone())),task:None})))}fn new(f:&mut impl FnMut(JsFunction,JsFunction))->Self{let p=Self(Rc::new(RefCell::new(PromiseState{result:None,task:None})));f(JsFunction{promise:p.clone(),reject:false},JsFunction{promise:p.clone(),reject:true});p}fn result(&self)->Option<std::result::Result<JsValue,JsValue>>{self.0.borrow().result.clone()}fn same(&self,p:&Self)->bool{Rc::ptr_eq(&self.0,&p.0)}}
thread_local!{static TASKS:RefCell<Vec<Promise>>=const{RefCell::new(Vec::new())};}
fn future_to_promise(f:impl Future<Output=std::result::Result<JsValue,JsValue>>+'static)->Promise{let p=Promise(Rc::new(RefCell::new(PromiseState{result:None,task:Some(Box::pin(f))})));TASKS.with(|v|v.borrow_mut().push(p.clone()));p}
struct JsFuture(Promise);impl From<Promise>for JsFuture{fn from(p:Promise)->Self{Self(p)}}
impl Future for JsFuture{type Output=std::result::Result<JsValue,JsValue>;fn poll(self:Pin<&mut Self>,_:&mut Context<'_>)->Poll<Self::Output>{self.0.result().map_or(Poll::Pending,Poll::Ready)}}
struct Noop;impl Wake for Noop{fn wake(self:std::sync::Arc<Self>){}}
fn drive(){for _ in 0..12{let tasks=TASKS.with(|v|v.borrow().clone());let w=Waker::from(std::sync::Arc::new(Noop));let mut cx=Context::from_waker(&w);for p in tasks{let task=p.0.borrow_mut().task.take();if let Some(mut f)=task{match f.as_mut().poll(&mut cx){Poll::Ready(v)=>p.0.borrow_mut().result=Some(v),Poll::Pending=>p.0.borrow_mut().task=Some(f)}}}}}
struct Info{action_live:Cell<bool>,metadata_hook:RefCell<Option<Box<dyn FnOnce()>>>,claim_hook:RefCell<Option<Box<dyn FnOnce()>>>,trace:RefCell<Vec<&'static str>>,action:RefCell<String>,allow_ltc:Cell<bool>,allow_wow:Cell<bool>,allow_dispatch:Cell<bool>,fail_host:Cell<bool>,bad_identity:Cell<bool>,bad_response:Cell<bool>,unknown_response:Cell<bool>,observed:Cell<bool>,ready:Cell<bool>,fail_finish:Cell<bool>,finish:Cell<Option<state::Outcome>>,sent_kind:RefCell<String>,sent_digest:RefCell<String>,sent_local:RefCell<String>,wire:RefCell<Option<Rc<RefCell<Vec<u8>>>>>, allow_mut:Cell<bool>,allow_close:Cell<bool>,allow_quiesce:Cell<bool>,fail_mut:Cell<bool>,fail_close:Cell<bool>,fail_quiesce:Cell<bool>,mutations:Cell<u32>,closes:Cell<u32>,quiesces:Cell<u32>,revoked:Cell<bool>,revoke_hook:RefCell<Option<Box<dyn FnOnce()>>>}
impl Info{fn new()->Rc<Self>{Rc::new(Self{action_live:Cell::new(true),metadata_hook:RefCell::new(None),claim_hook:RefCell::new(None),trace:RefCell::new(Vec::new()),action:RefCell::new(String::new()),allow_ltc:Cell::new(true),allow_wow:Cell::new(true),allow_dispatch:Cell::new(true),fail_host:Cell::new(false),bad_identity:Cell::new(false),bad_response:Cell::new(false),unknown_response:Cell::new(false),observed:Cell::new(false),ready:Cell::new(false),fail_finish:Cell::new(false),finish:Cell::new(None),sent_kind:RefCell::new(String::new()),sent_digest:RefCell::new(String::new()),sent_local:RefCell::new(String::new()),wire:RefCell::new(None),allow_mut:Cell::new(true),allow_close:Cell::new(true),allow_quiesce:Cell::new(true),fail_mut:Cell::new(false),fail_close:Cell::new(false),fail_quiesce:Cell::new(false),mutations:Cell::new(0),closes:Cell::new(0),quiesces:Cell::new(0),revoked:Cell::new(false),revoke_hook:RefCell::new(None)})}}
async fn held(v:&Cell<bool>){std::future::poll_fn(|_|if v.get(){Poll::Ready(())}else{Poll::Pending}).await}
#[derive(Clone)]struct BrowserFencedStore(Rc<Info>);
struct StoreContext(Rc<Info>);impl StoreContext{fn observe(&self)->Result<()>{if self.0.revoked.get()||!self.0.action_live.get(){Err(Failure::Revoked)}else{Ok(())}}}
impl BrowserFencedStore{fn context(&self)->StoreContext{StoreContext(self.0.clone())}fn revoke(&self){self.0.revoked.set(true);let hook=self.0.revoke_hook.borrow_mut().take();if let Some(h)=hook{h();}}async fn quiesce_and_release(&self)->std::result::Result<(),StoreError>{self.0.quiesces.set(self.0.quiesces.get()+1);held(&self.0.allow_quiesce).await;if self.0.fail_quiesce.get(){Err(StoreError)}else{Ok(())}}}
struct Cleanup{primary:Failure}
struct FakeState;
impl FakeState{fn wire(&self,_:state::EffectKind)->Result<&[u8]>{Ok(&[1,2,3])}}
fn hash(wire:&[u8])->[u8;32]{assert_eq!(wire,&[1,2,3]);[42;32]}
struct NativeRecovery{state:FakeState,info:Rc<Info>}
impl NativeRecovery{async fn work(&mut self)->Result<()>{self.info.mutations.set(self.info.mutations.get()+1);held(&self.info.allow_mut).await;if self.info.fail_mut.get(){Err(Failure::Primary)}else{Ok(())}}async fn reserve_once(&mut self,_:state::Reservation)->Result<()>{self.work().await}async fn signed_deposit_once(&mut self,_:state::SignedDeposit)->Result<()>{self.work().await}async fn recheck_funding(&mut self,_:&str)->Result<serde_json::Value>{self.work().await?;Ok(serde_json::Value::Null)}async fn close(self)->std::result::Result<(),Cleanup>{self.info.closes.set(self.info.closes.get()+1);held(&self.info.allow_close).await;if self.info.fail_close.get(){Err(Cleanup{primary:Failure::NativeClose})}else{Ok(())}}}
struct Life{hook:RefCell<Option<Box<dyn FnOnce()>>>}
impl Life{fn observe(&self)->std::result::Result<(),Error>{let h=self.hook.borrow_mut().take();if let Some(h)=h{h();}Ok(())}}
struct Control{life:Life}
fn available(c:&Control)->std::result::Result<(),JsValue>{c.life.observe().map_err(|e|failure(Failure::Protocol(e)))}
fn public_json(value:&serde_json::Value)->std::result::Result<String,JsValue>{serde_json::to_string(value).map_err(|_|failure(Failure::Encoding))}
fn parts_digest(values:&[Vec<u8>])->[u8;32]{let mut out=[0u8;32];for (i,v) in values.iter().enumerate(){for (n,b) in v.iter().enumerate(){out[(i+n)%32]=out[(i+n)%32].wrapping_add(*b);}}out}
mod hex{pub fn encode(v:impl AsRef<[u8]>)->String{v.as_ref().iter().map(|b|format!("{b:02x}")).collect()}}
struct Zeroizing<T>(T);impl<T>Zeroizing<T>{fn new(v:T)->Self{Self(v)}}impl<T>std::ops::Deref for Zeroizing<T>{type Target=T;fn deref(&self)->&T{&self.0}}
impl From<String>for JsValue{fn from(s:String)->Self{Self(Box::leak(s.into_boxed_str()))}}
impl JsValue{fn as_string(&self)->Option<String>{Some(self.0.into())}fn as_f64(&self)->Option<f64>{self.0.parse().ok()}}
struct Uint8Array(Rc<RefCell<Vec<u8>>>);impl Uint8Array{fn from(bytes:&[u8])->Self{Self(Rc::new(RefCell::new(bytes.to_vec())))}fn length(&self)->u32{self.0.borrow().len() as u32}fn fill(&self,value:u8,_:u32,_:u32){self.0.borrow_mut().fill(value);}}
struct Transfer(Uint8Array);impl Drop for Transfer{fn drop(&mut self){self.0.fill(0,0,self.0.length());}}
mod bitcoin{pub struct Transaction;pub struct Txid;impl Transaction{pub fn compute_txid(&self)->Txid{Txid}}impl std::fmt::Display for Txid{fn fmt(&self,f:&mut std::fmt::Formatter<'_>)->std::fmt::Result{write!(f,"local-tx")}}pub mod consensus{pub fn deserialize(_: &[u8])->std::result::Result<super::Transaction,()>{Ok(super::Transaction)}}}
mod follower_funding{pub const MAX_SOURCE_BYTES:usize=2*1024*1024;}
fn text(v:&JsValue,maximum:u32)->std::result::Result<String,JsValue>{if v.0.len()>maximum as usize{Err(failure(Failure::Encoding))}else{Ok(v.0.into())}}
thread_local!{static CURRENT:RefCell<Option<Rc<Info>>>=const{RefCell::new(None)};}
fn info()->Rc<Info>{CURRENT.with(|v|v.borrow().as_ref().unwrap().clone())}
impl Info{fn note(&self,v:&'static str){self.trace.borrow_mut().push(v);}}
fn claim_economic_action(_: &JsValue,cap:&JsValue,action:&str,_:&str)->std::result::Result<JsValue,JsValue>{let i=info();if cap.0!="consent"{return Err(JsValue("unowned-capability"));}i.note("claim");i.action.replace(action.into());let h=i.claim_hook.borrow_mut().take();if let Some(h)=h{h();}Ok(JsValue("grant"))}
fn observe_economic_action(_: &JsValue,grant:&JsValue)->std::result::Result<(),JsValue>{let i=info();if grant.0!="grant"||i.revoked.get()||!i.action_live.get(){Err(JsValue("revoked-action"))}else{Ok(())}}
fn observe_economic_ltc(_: &JsValue,_:&JsValue,_:&str)->std::result::Result<Promise,JsValue>{let i=info();i.note("ltc-start");Ok(future_to_promise(async move{held(&i.allow_ltc).await;i.note("ltc-end");if i.fail_host.get(){Err(JsValue("undefined"))}else{Ok(JsValue("ltc"))}}))}
fn observe_economic_wow(_: &JsValue,_:&JsValue,request:&str)->std::result::Result<Promise,JsValue>{let i=info();i.note("wow-start");if i.action.borrow().as_str()=="prepare-sweep"{assert_eq!(request,"known");}Ok(future_to_promise(async move{held(&i.allow_wow).await;i.note("wow-end");Ok(JsValue("wow"))}))}
fn dispatch_economic_effect(_: &JsValue,_:&JsValue,kind:&str,wire:&Uint8Array,digest:&str,local_id:&str)->std::result::Result<Promise,JsValue>{let i=info();i.note("dispatch");assert!(!i.ready.get());assert!(i.trace.borrow().iter().position(|x|*x=="take").unwrap()<i.trace.borrow().iter().position(|x|*x=="dispatch").unwrap());i.sent_kind.replace(kind.into());i.sent_digest.replace(digest.into());i.sent_local.replace(local_id.into());i.wire.replace(Some(wire.0.clone()));Ok(future_to_promise(async move{held(&i.allow_dispatch).await;if i.fail_host.get(){Err(JsValue("undefined"))}else{Ok(JsValue("response"))}}))}
fn exact(v:&JsValue,_:&[&str])->std::result::Result<(),JsValue>{if v.0=="response"{Ok(())}else{Err(failure(Failure::Encoding))}}
fn field(_: &JsValue,key:&str)->std::result::Result<JsValue,JsValue>{let i=info();Ok(JsValue::from(match key{"schema"=>"1".into(),"kind"=>if i.bad_response.get(){"foreign".into()}else{i.sent_kind.borrow().clone()},"wireDigest32"=>i.sent_digest.borrow().clone(),"localId"=>i.sent_local.borrow().clone(),"outcome"=>if i.unknown_response.get(){"unknown".into()}else{"submitted".into()},_=>return Err(failure(Failure::Encoding))}))}
fn local_id(kind:state::EffectKind)->String{(if kind==state::EffectKind::WowSweep{"privacy-tx"}else{"local-tx"}).into()}
struct Envelope{kind:state::EffectKind,digest:[u8;32],local_id:String}
impl Envelope{fn into_wire(self)->Vec<u8>{vec![1,2,3]}}
impl NativeRecovery{
 fn current(&mut self)->Result<()>{if self.info.revoked.get(){Err(Failure::Revoked)}else{Ok(())}}
 fn wire_id(&self,kind:state::EffectKind,_:&[u8])->Result<String>{Ok(if self.info.bad_identity.get(){"wrong".into()}else{local_id(kind)})}
 fn metadata(&mut self)->Result<String>{let hook=self.info.metadata_hook.borrow_mut().take();if let Some(h)=hook{h();}if self.info.revoked.get(){Err(Failure::Revoked)}else{Ok("metadata".into())}}
 fn wow_request(&mut self)->Result<serde_json::Value>{Ok(if self.info.observed.get(){serde_json::Value::Known}else{serde_json::Value::Null})}
 fn ltc_request(&mut self)->Result<serde_json::Value>{Ok(serde_json::Value::Null)}
 async fn observe_deposit(&mut self,_:&[u8])->Result<serde_json::Value>{self.work().await?;self.info.observed.set(true);self.info.note("observe-native");self.wow_request()}
 async fn prepare_claim(&mut self,frame:&[u8],_:&[u8],_:&[u8])->Result<()>{assert_eq!(frame,b"MSG5");self.work().await?;self.info.note("claim-native");Ok(())}
 async fn prepare_swipe(&mut self,_:&[u8],_:&[u8])->Result<()>{self.work().await?;self.info.note("swipe-native");Ok(())}
 async fn prepare_refund(&mut self,_:&[u8],_:&[u8])->Result<()>{self.work().await?;self.info.note("refund-native");Ok(())}
 async fn prepare_sweep(&mut self,_:&[u8],_:&[u8])->Result<()>{assert!(self.info.observed.get());self.work().await?;self.info.note("sweep-native");Ok(())}
 async fn sign_sweep(&mut self)->Result<()>{self.work().await?;self.info.note("sign-native");Ok(())}
 async fn begin_effect(&mut self,_:state::EffectKind,_:&[u8],_:&[u8])->Result<[u8;32]>{self.work().await?;self.info.note("intent");self.info.ready.set(true);Ok([42;32])}
 async fn retry_effect(&mut self,_:state::EffectKind,_:&[u8],_:&[u8])->Result<[u8;32]>{self.work().await?;self.info.note("retry-intent");self.info.ready.set(true);Ok([42;32])}
 fn take_effect(&mut self,kind:state::EffectKind,digest:[u8;32])->Result<Envelope>{if !self.info.ready.replace(false){return Err(Failure::Primary);}self.info.note("take");Ok(Envelope{kind,digest,local_id:local_id(kind)})}
 async fn finish_effect(&mut self,_:state::EffectKind,outcome:state::Outcome)->Result<()>{self.info.note("finish");self.info.finish.set(Some(outcome));if self.info.fail_finish.get(){Err(Failure::Readback)}else{Ok(())}}
}

mod outer{mod subject{use super::super::*;
`;
 const suffix=String.raw`
fn setup()->(Rc<RecoveryControl>,Rc<Info>){let info=Info::new();let c=Rc::new(RecoveryControl{owner:RefCell::new(Some(NativeRecovery{state:FakeState,info:info.clone()})),store:BrowserFencedStore(info.clone()),host:JsValue::UNDEFINED,retained_cleanup:RefCell::new(None),parent:Some(Rc::new(Control{life:Life{hook:RefCell::new(None)}})),active:RefCell::new(None),closed:Cell::new(false),ENTRY_FIELD closing:RefCell::new(None)});CURRENT.with(|v|v.replace(Some(info.clone())));(c,info)}
pub fn run(which:&str){match which{
"restored-current"=>{let(c,i)=setup();let mut c=Rc::try_unwrap(c).ok().unwrap();c.parent=None;let c=Rc::new(c);assert!(c.read(|_|Ok(())).is_ok());assert!(c.mutate(Mutation::Reserve(state::Reservation)).result().unwrap().is_err());assert_eq!(i.mutations.get(),0);i.action_live.set(false);assert!(c.read(|_|Ok(())).is_err());},

"economic-final-action"=>{let(c,i)=setup();let weak=Rc::downgrade(&i);i.metadata_hook.replace(Some(Box::new(move||{weak.upgrade().unwrap().action_live.set(false);})));let mut native=c.owner.borrow_mut().take().unwrap();let result=c.economic_current(&mut native,&JsValue("grant"));assert!(result.is_err(),"metadata callback expired the action but facade exposed success");assert!(!i.revoked.get()&&!c.closed.get(),"only action authority expired");},

"economic-wrong-identity"=>{let(c,i)=setup();i.bad_identity.set(true);let p=c.economic(&JsValue("consent"),EconomicMutation::Dispatch(state::EffectKind::Claim));drive();assert_eq!(p.result().unwrap().unwrap_err(),failure(Failure::Identity));assert!(!i.trace.borrow().contains(&"dispatch"));assert!(c.closed.get());},

"economic-admission-reentry"=>{let(c,i)=setup();let weak=Rc::downgrade(&c);let nested=Rc::new(RefCell::new(None));let saved=nested.clone();i.claim_hook.replace(Some(Box::new(move||{saved.replace(Some(weak.upgrade().unwrap().economic(&JsValue("consent"),EconomicMutation::SignSweep)));})));let p=c.economic(&JsValue("consent"),EconomicMutation::SignSweep);assert!(nested.borrow().as_ref().unwrap().result().unwrap().is_err());drive();assert!(p.result().unwrap().is_ok());assert_eq!(i.trace.borrow().iter().filter(|v|**v=="sign-native").count(),1);},

"economic-close-fetch"=>{let(c,i)=setup();i.allow_ltc.set(false);let p=c.economic(&JsValue("consent"),EconomicMutation::Claim(b"MSG5".to_vec()));drive();let q=c.close();drive();assert!(p.result().is_none()&&q.result().is_none());i.allow_ltc.set(true);drive();assert!(p.result().unwrap().is_err());assert!(q.result().unwrap().is_ok());assert!(!i.trace.borrow().contains(&"claim-native"));assert!(!i.trace.borrow().contains(&"wow-start"));},
"economic-observe-ring"=>{let(c,i)=setup();let refused=c.economic(&JsValue("consent"),EconomicMutation::Sweep);assert!(refused.result().unwrap().is_err());let a=c.economic(&JsValue("consent"),EconomicMutation::ObserveDeposit);drive();assert!(a.result().unwrap().is_ok());assert!(i.observed.get());let b=c.economic(&JsValue("consent"),EconomicMutation::Sweep);drive();assert!(b.result().unwrap().is_ok());assert!(i.trace.borrow().contains(&"sweep-native"));},
"economic-held-dispatch"=>{let(c,i)=setup();i.allow_dispatch.set(false);let p=c.economic(&JsValue("consent"),EconomicMutation::Dispatch(state::EffectKind::Claim));drive();assert!(p.result().is_none());assert!(i.trace.borrow().contains(&"dispatch"));assert!(i.wire.borrow().as_ref().unwrap().borrow().iter().any(|b|*b!=0));let overlap=c.economic(&JsValue("consent"),EconomicMutation::SignSweep);assert!(overlap.result().unwrap().is_err());let q=c.close();drive();assert!(q.result().is_none());i.allow_dispatch.set(true);drive();assert!(p.result().unwrap().is_err());assert!(q.result().unwrap().is_ok());assert!(i.wire.borrow().as_ref().unwrap().borrow().iter().all(|b|*b==0));assert_eq!(i.trace.borrow().iter().filter(|v|**v=="dispatch").count(),1);},
"economic-unknown"=>{let(c,i)=setup();i.unknown_response.set(true);let p=c.economic(&JsValue("consent"),EconomicMutation::Dispatch(state::EffectKind::WowSweep));drive();assert!(p.result().unwrap().is_ok());assert_eq!(i.finish.get(),Some(state::Outcome::Unknown));assert!(i.wire.borrow().as_ref().unwrap().borrow().iter().all(|b|*b==0));},
"economic-malformed"=>{let(c,i)=setup();i.bad_response.set(true);let p=c.economic(&JsValue("consent"),EconomicMutation::Dispatch(state::EffectKind::Swipe));drive();assert_eq!(p.result().unwrap().unwrap_err(),failure(Failure::Identity));assert_eq!(i.finish.get(),Some(state::Outcome::Unknown));assert!(c.closed.get());},
"economic-falsy-cleanup"=>{let(c,i)=setup();i.allow_dispatch.set(false);let p=c.economic(&JsValue("consent"),EconomicMutation::Dispatch(state::EffectKind::Claim));drive();i.fail_host.set(true);i.fail_finish.set(true);i.fail_close.set(true);i.allow_dispatch.set(true);drive();assert_eq!(p.result().unwrap().unwrap_err(),JsValue("undefined"));let q=c.close();drive();assert_eq!(q.result().unwrap().unwrap_err(),failure(Failure::Readback));assert!(i.wire.borrow().as_ref().unwrap().borrow().iter().all(|b|*b==0));},
"economic-refund"=>{let(c,i)=setup();let p=c.economic(&JsValue("consent"),EconomicMutation::Refund);drive();assert!(p.result().unwrap().is_ok());assert_eq!(i.action.borrow().as_str(),"prepare-refund");let trace=i.trace.borrow();let position=|name|trace.iter().position(|v|*v==name).unwrap();assert!(position("ltc-end")<position("refund-native")&&position("wow-end")<position("refund-native"));assert!(!trace.contains(&"dispatch"));drop(trace);for op in [EconomicMutation::Refund,EconomicMutation::Retry(state::EffectKind::Refund)]{let(c,i)=setup();let denied=c.economic(&JsValue("foreign"),op);assert!(denied.result().unwrap().is_err());assert_eq!(i.mutations.get(),0);assert!(i.trace.borrow().is_empty());}},
"economic-retry-refund"=>{let(c,i)=setup();i.unknown_response.set(true);let p=c.economic(&JsValue("consent"),EconomicMutation::Retry(state::EffectKind::Refund));drive();assert!(p.result().unwrap().is_ok());assert_eq!(i.action.borrow().as_str(),"retry-refund");assert_eq!(i.sent_kind.borrow().as_str(),"refund");assert!(i.trace.borrow().contains(&"retry-intent"));assert!(!i.trace.borrow().contains(&"intent"));assert_eq!(i.finish.get(),Some(state::Outcome::Unknown));assert!(!i.ready.get());assert!(i.wire.borrow().as_ref().unwrap().borrow().iter().all(|b|*b==0));for op in [EconomicMutation::Refund,EconomicMutation::Retry(state::EffectKind::Refund)]{let(c,i)=setup();i.action_live.set(false);let denied=c.economic(&JsValue("consent"),op);drive();assert!(denied.result().unwrap().is_err());assert_eq!(i.mutations.get(),0);for forbidden in ["ltc-start","wow-start","dispatch"]{assert!(!i.trace.borrow().contains(&forbidden));}}},

"economic-claimed-cap"=>{let(c,i)=setup();let refused=c.economic(&JsValue("foreign"),EconomicMutation::SignSweep);assert!(refused.result().unwrap().is_err());assert!(i.trace.borrow().is_empty());let p=c.economic(&JsValue("consent"),EconomicMutation::SignSweep);drive();assert!(p.result().unwrap().is_ok());assert!(i.trace.borrow().contains(&"sign-native"));assert!(!i.trace.borrow().contains(&"ltc-start"));assert!(!i.trace.borrow().contains(&"wow-start"));},

"held-close"=>{let(c,i)=setup();i.allow_mut.set(false);i.allow_close.set(false);i.allow_quiesce.set(false);let p=c.mutate(Mutation::Reserve(state::Reservation));drive();let q=c.close();drive();assert!(p.result().is_none()&&q.result().is_none());i.allow_mut.set(true);drive();assert_eq!(i.closes.get(),1);assert!(p.result().is_none()&&q.result().is_none());i.allow_close.set(true);drive();assert!(p.result().unwrap().is_err());assert!(q.result().is_none());i.allow_quiesce.set(true);drive();assert!(q.result().unwrap().is_ok());assert!(c.owner.borrow().is_none());},
"nested-read"=>{let(c,_)=setup();let nested=Cell::new(false);let r=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||c.read(|_|{nested.set(c.read(|_|Ok(())).is_err());Ok(())})));assert!(r.is_ok(),"nested read must refuse without a RefCell panic");assert!(r.unwrap().is_ok()&&nested.get());},
"admission-reentry"=>{let(c,i)=setup();let weak=Rc::downgrade(&c);let nested=Rc::new(RefCell::new(None));let saved=nested.clone();c.parent.as_ref().unwrap().life.hook.replace(Some(Box::new(move||{let c=weak.upgrade().unwrap();saved.replace(Some(c.mutate(Mutation::Signed(state::SignedDeposit))));})));assert!(c.read(|_|Ok(())).is_ok());assert!(nested.borrow().as_ref().unwrap().result().unwrap().is_err());drive();assert_eq!(i.mutations.get(),0);},
"read-close"=>{let(c,_)=setup();let r=c.read(|_|{c.stop();Ok(7)});assert!(r.is_err(),"closing callback must suppress read result");},
"projection-failure"=>{let(c,i)=setup();SERIALIZE_FAIL.with(|v|v.set(true));let p=c.mutate(Mutation::Recheck("fixed".into()));drive();assert!(p.result().unwrap().is_err());assert!(c.closed.get()&&i.revoked.get());assert_eq!(i.closes.get(),1);assert!(c.owner.borrow().is_none());},
"close-failure"=>{let(c,i)=setup();i.fail_close.set(true);i.allow_quiesce.set(false);let q=c.close();drive();assert_eq!(i.quiesces.get(),1,"store retirement must run after native cleanup refusal");assert!(q.result().is_none());i.allow_quiesce.set(true);drive();assert_eq!(q.result().unwrap().unwrap_err(),failure(Failure::NativeClose));},
"reentrant-close"=>{let(c,i)=setup();let saved=Rc::new(RefCell::new(None));let nested=saved.clone();let weak=Rc::downgrade(&c);i.revoke_hook.replace(Some(Box::new(move||{nested.replace(Some(weak.upgrade().unwrap().close()));})));let p=c.close();assert!(p.same(saved.borrow().as_ref().unwrap()),"reentrant close must return the published original promise");drive();assert!(p.result().unwrap().is_ok());assert_eq!(i.closes.get(),1);assert_eq!(i.quiesces.get(),1);},
"overlap"=>{let(c,i)=setup();i.allow_mut.set(false);let a=c.mutate(Mutation::Reserve(state::Reservation));let b=c.mutate(Mutation::Signed(state::SignedDeposit));assert!(b.result().unwrap().is_err());drive();assert_eq!(i.mutations.get(),1);assert!(a.result().is_none());i.allow_mut.set(true);drive();assert!(a.result().unwrap().is_ok());assert!(c.owner.borrow().is_some());let q=c.close();drive();assert!(q.result().unwrap().is_ok());},
"primary-cleanup"=>{let(c,i)=setup();i.fail_mut.set(true);i.fail_close.set(true);i.allow_close.set(false);let p=c.mutate(Mutation::Reserve(state::Reservation));drive();assert!(p.result().is_none());i.allow_close.set(true);drive();assert_eq!(p.result().unwrap().unwrap_err(),failure(Failure::Primary));assert!(c.owner.borrow().is_none());},
_=>panic!("unknown synthetic case")}}
}pub fn run(s:&str){subject::run(s)}}
fn main(){let arg=std::env::args().nth(1).unwrap();outer::run(&arg);println!("{{\"passed\":true}}");}
`.replace('ENTRY_FIELD',entering);
 directory=await mkdtemp(join(homedir(),'Build','smirk-follower-recovery-control-'));
 const input=join(directory,'control.rs');executable=join(directory,'control');
 await writeFile(input,prefix+body+suffix,{mode:0o600});
 const compiled=spawnSync('rustc',['+1.97.1','--edition=2021',input,'-o',executable],{encoding:'utf8',timeout:30000,maxBuffer:65536});
 assert.equal(compiled.status,0,compiled.stderr);
});
after(async()=>{if(directory)await rm(directory,{recursive:true,force:true});});
for(const [scenario,title] of [
 ['restored-current','fresh restored guard does not require the original authoring parent and refuses fresh custody revocation'],
 ['economic-final-action','final action observation follows all native metadata callbacks'],
 ['economic-wrong-identity','native cached identity must match taken wire before any host dispatch'],
 ['economic-admission-reentry','opaque claim callbacks cannot reenter the native economic owner'],
 ['economic-close-fetch','closing during fixed evidence fetch joins terminal work without native preparation'],
 ['economic-observe-ring','first ring request follows a durable native deposit observation'],
 ['economic-held-dispatch','dispatch consumes intent before host and keeps transferred bytes until terminal cleanup'],
 ['economic-unknown','known unknown dispatch is durably finished without rearming'],
 ['economic-malformed','malformed transport acknowledgement records Unknown and closes'],
 ['economic-falsy-cleanup','falsy host primary survives later finish and cleanup refusals'],
 ['economic-refund','refund preparation retains evidence ordering and refuses unclaimed actions'],
 ['economic-retry-refund','refund retry uses its distinct intent and preserves unknown outcome and revocation guards'],
 ['economic-claimed-cap','only actual claimed action reaches native signing without unnecessary evidence fetch'],
 ['held-close','external close joins held native mutation, native cleanup and store retirement'],
 ['nested-read','nested synchronous reads refuse without panicking or replacing custody'],
 ['admission-reentry','source admission blocks mutation reentry from current-context callbacks'],
 ['read-close','closing inside native read suppresses the result'],
 ['projection-failure','public projection failure retires the moved native owner'],
 ['close-failure','native cleanup refusal still joins the separate store terminal'],
 ['reentrant-close','reentrant close receives one published retirement promise'],
 ['overlap','overlapping mutation refuses without another native operation'],
 ['primary-cleanup','held cleanup preserves the original native operation refusal'],
] as const){test(title,()=>{const ran=spawnSync(executable,[scenario],{encoding:'utf8',timeout:5000,maxBuffer:16384});assert.equal(ran.status,0,ran.stderr);assert.equal(JSON.parse(ran.stdout).passed,true);});}
