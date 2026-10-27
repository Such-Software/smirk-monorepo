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
 const body=source.slice(begin,end);
 // Older source lacks the new synchronous admission member; both are exercised unchanged.
 const entering=/entering:\s*Cell<bool>/.test(body)?'entering:Cell::new(false),':'';
 const prefix=String.raw`
use std::{cell::{Cell,RefCell},rc::Rc,pin::Pin,future::Future,task::{Context,Poll,Wake,Waker}};
#[derive(Clone,Debug,PartialEq,Eq)]struct JsValue(&'static str);
impl JsValue{const UNDEFINED:Self=Self("undefined");fn from_str(_: &str)->Self{Self("value")}}
impl From<&'static str>for JsValue{fn from(s:&'static str)->Self{Self(s)}}
#[derive(Clone,Copy,Debug)]struct Error;
#[derive(Clone,Copy,Debug)]struct StoreError;
#[derive(Clone,Copy,Debug)]enum Failure{Busy,Revoked,Encoding,Protocol(Error),Storage(StoreError),Primary,NativeClose}
type Result<T>=std::result::Result<T,Failure>;
fn failure(v:Failure)->JsValue{JsValue(match v{Failure::Busy=>"busy",Failure::Revoked=>"revoked",Failure::Encoding=>"encoding",Failure::Protocol(_)=>"protocol",Failure::Storage(_)=>"store",Failure::Primary=>"primary",Failure::NativeClose=>"native-close"})}
struct Reflect;impl Reflect{fn set(_: &JsValue,_:&JsValue,_:&JsValue)->std::result::Result<bool,JsValue>{Ok(true)}}
thread_local!{static SERIALIZE_FAIL:Cell<bool>=const{Cell::new(false)};}
mod serde_json{pub enum Value{Null}pub fn to_string(_: &Value)->std::result::Result<String,()>{if super::SERIALIZE_FAIL.with(|v|v.get()){Err(())}else{Ok("null".into())}}}
fn json(v:&serde_json::Value)->std::result::Result<JsValue,JsValue>{serde_json::to_string(v).map(|s|JsValue::from_str(&s)).map_err(|_|failure(Failure::Encoding))}
mod state{pub struct Reservation;pub struct SignedDeposit;}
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
struct Info{allow_mut:Cell<bool>,allow_close:Cell<bool>,allow_quiesce:Cell<bool>,fail_mut:Cell<bool>,fail_close:Cell<bool>,fail_quiesce:Cell<bool>,mutations:Cell<u32>,closes:Cell<u32>,quiesces:Cell<u32>,revoked:Cell<bool>,revoke_hook:RefCell<Option<Box<dyn FnOnce()>>>}
impl Info{fn new()->Rc<Self>{Rc::new(Self{allow_mut:Cell::new(true),allow_close:Cell::new(true),allow_quiesce:Cell::new(true),fail_mut:Cell::new(false),fail_close:Cell::new(false),fail_quiesce:Cell::new(false),mutations:Cell::new(0),closes:Cell::new(0),quiesces:Cell::new(0),revoked:Cell::new(false),revoke_hook:RefCell::new(None)})}}
async fn held(v:&Cell<bool>){std::future::poll_fn(|_|if v.get(){Poll::Ready(())}else{Poll::Pending}).await}
#[derive(Clone)]struct BrowserFencedStore(Rc<Info>);
impl BrowserFencedStore{fn revoke(&self){self.0.revoked.set(true);let hook=self.0.revoke_hook.borrow_mut().take();if let Some(h)=hook{h();}}async fn quiesce_and_release(&self)->std::result::Result<(),StoreError>{self.0.quiesces.set(self.0.quiesces.get()+1);held(&self.0.allow_quiesce).await;if self.0.fail_quiesce.get(){Err(StoreError)}else{Ok(())}}}
struct Cleanup{primary:Failure}
struct NativeRecovery(Rc<Info>);
impl NativeRecovery{async fn work(&mut self)->Result<()>{self.0.mutations.set(self.0.mutations.get()+1);held(&self.0.allow_mut).await;if self.0.fail_mut.get(){Err(Failure::Primary)}else{Ok(())}}async fn reserve_once(&mut self,_:state::Reservation)->Result<()>{self.work().await}async fn signed_deposit_once(&mut self,_:state::SignedDeposit)->Result<()>{self.work().await}async fn recheck_funding(&mut self,_:&str)->Result<serde_json::Value>{self.work().await?;Ok(serde_json::Value::Null)}async fn close(self)->std::result::Result<(),Cleanup>{self.0.closes.set(self.0.closes.get()+1);held(&self.0.allow_close).await;if self.0.fail_close.get(){Err(Cleanup{primary:Failure::NativeClose})}else{Ok(())}}}
struct Life{hook:RefCell<Option<Box<dyn FnOnce()>>>}
impl Life{fn observe(&self)->std::result::Result<(),Error>{let h=self.hook.borrow_mut().take();if let Some(h)=h{h();}Ok(())}}
struct Control{life:Life}
fn available(c:&Control)->std::result::Result<(),JsValue>{c.life.observe().map_err(|e|failure(Failure::Protocol(e)))}
mod outer{mod subject{use super::super::*;
`;
 const suffix=String.raw`
fn setup()->(Rc<RecoveryControl>,Rc<Info>){let info=Info::new();let c=Rc::new(RecoveryControl{owner:RefCell::new(Some(NativeRecovery(info.clone()))),store:BrowserFencedStore(info.clone()),parent:Rc::new(Control{life:Life{hook:RefCell::new(None)}}),active:RefCell::new(None),closed:Cell::new(false),ENTRY_FIELD closing:RefCell::new(None)});(c,info)}
pub fn run(which:&str){match which{
"held-close"=>{let(c,i)=setup();i.allow_mut.set(false);i.allow_close.set(false);i.allow_quiesce.set(false);let p=c.mutate(Mutation::Reserve(state::Reservation));drive();let q=c.close();drive();assert!(p.result().is_none()&&q.result().is_none());i.allow_mut.set(true);drive();assert_eq!(i.closes.get(),1);assert!(p.result().is_none()&&q.result().is_none());i.allow_close.set(true);drive();assert!(p.result().unwrap().is_err());assert!(q.result().is_none());i.allow_quiesce.set(true);drive();assert!(q.result().unwrap().is_ok());assert!(c.owner.borrow().is_none());},
"nested-read"=>{let(c,_)=setup();let nested=Cell::new(false);let r=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||c.read(|_|{nested.set(c.read(|_|Ok(())).is_err());Ok(())})));assert!(r.is_ok(),"nested read must refuse without a RefCell panic");assert!(r.unwrap().is_ok()&&nested.get());},
"admission-reentry"=>{let(c,i)=setup();let weak=Rc::downgrade(&c);let nested=Rc::new(RefCell::new(None));let saved=nested.clone();c.parent.life.hook.replace(Some(Box::new(move||{let c=weak.upgrade().unwrap();saved.replace(Some(c.mutate(Mutation::Signed(state::SignedDeposit))));})));assert!(c.read(|_|Ok(())).is_ok());assert!(nested.borrow().as_ref().unwrap().result().unwrap().is_err());drive();assert_eq!(i.mutations.get(),0);},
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
