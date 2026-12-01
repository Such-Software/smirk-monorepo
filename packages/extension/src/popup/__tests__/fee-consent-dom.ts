/** Virtual test UI only: a synthetic owner clicks the actual fee dialog. */
import {actionDialogFixture} from './action-dialog-fixture';
import {buttonsByText,click} from '../../../../ui/src/components/__tests__/mini-dom';
export function installFeeConsentDom(){
const fixture=actionDialogFixture(),append=fixture.body.appendChild.bind(fixture.body);let action:(()=>void)|undefined;
fixture.body.appendChild=node=>{const result=append(node);queueMicrotask(()=>{const button=buttonsByText(fixture.body,/^Send payment$/)[0];if(button){const next=action;action=undefined;next?.();click(button);}});return result;};
return {beforeContinue(callback:()=>void){action=callback;},close(){fixture.close();}};
}
