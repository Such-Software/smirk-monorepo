/** The existing miniature DOM consent fixture, shared by owning dialog/send tests. */
import {installMiniDom,miniDocument,MiniElement} from '../../../../ui/src/components/__tests__/mini-dom';
export function actionDialogFixture() {
  const restore = installMiniDom(), body = miniDocument.createElement('body');
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['body','activeElement','visibilityState','addEventListener','removeEventListener']) saved.set(key,Object.getOwnPropertyDescriptor(miniDocument,key));
  const documentEvents = new EventTarget(), windowEvents = new EventTarget();
  Object.defineProperties(miniDocument, {
    body:{configurable:true,value:body}, activeElement:{configurable:true,writable:true,value:null},
    visibilityState:{configurable:true,writable:true,value:'visible'},
    addEventListener:{configurable:true,value:documentEvents.addEventListener.bind(documentEvents)},
    removeEventListener:{configurable:true,value:documentEvents.removeEventListener.bind(documentEvents)},
  });
  const oldWindow=Object.getOwnPropertyDescriptor(globalThis,'window'), oldElement=Object.getOwnPropertyDescriptor(globalThis,'HTMLElement');
  Object.defineProperty(globalThis,'window',{configurable:true,value:windowEvents});
  Object.defineProperty(globalThis,'HTMLElement',{configurable:true,value:MiniElement});
  const oldFocus=Object.getOwnPropertyDescriptor(MiniElement.prototype,'focus');
  const oldContains=Object.getOwnPropertyDescriptor(MiniElement.prototype,'contains');
  const oldConnected=Object.getOwnPropertyDescriptor(MiniElement.prototype,'isConnected');
  Object.defineProperty(MiniElement.prototype,'focus',{configurable:true,value:function(this:MiniElement){
    (document as unknown as {activeElement:MiniElement}).activeElement=this;documentEvents.dispatchEvent(new Event('focusin'));
  }});
  Object.defineProperty(MiniElement.prototype,'contains',{configurable:true,value:function(this:MiniElement,node:MiniElement|null){for(let at=node;at;at=at.parentNode as MiniElement|null)if(at===this)return true;return false;}});
  Object.defineProperty(MiniElement.prototype,'isConnected',{configurable:true,get:function(this:MiniElement){for(let at:MiniElement|null=this;at;at=at.parentNode as MiniElement|null)if(at===body)return true;return false;}});
  const prior=miniDocument.createElement('button');body.appendChild(prior);(prior as unknown as HTMLElement).focus();
  const emit=(type:string,key?:string,shiftKey=false)=>{const event=new Event(type,{cancelable:true});Object.assign(event,{key,shiftKey});documentEvents.dispatchEvent(event);return event;};
  const close=()=>{
    for(const [key,value] of saved)value?Object.defineProperty(miniDocument,key,value):delete (miniDocument as unknown as Record<string,unknown>)[key];
    for(const [key,value] of [['focus',oldFocus],['contains',oldContains],['isConnected',oldConnected]] as const)value?Object.defineProperty(MiniElement.prototype,key,value):delete (MiniElement.prototype as unknown as Record<string,unknown>)[key];
    for(const [key,value] of [['window',oldWindow],['HTMLElement',oldElement]] as const)value?Object.defineProperty(globalThis,key,value):delete (globalThis as Record<string,unknown>)[key];
    restore();
  };
  return {body,prior,emit,windowEvents,close};
}

