/** Test-only fixed browser adapter resolution. No source admission or native WASM override. */
import {registerHooks} from 'node:module';
import {DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE} from '../../../native-swap-product-disabled-config.ts';
const disabledConfig='data:text/javascript,'+encodeURIComponent(DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE);
const platform=new URL('../native-ordinary-leader-platform.ts',import.meta.url).href;
registerHooks({resolve(specifier,context,nextResolve){
 if(specifier==='@smirk/internal/native-swap-product-config')return nextResolve(disabledConfig,context);
 if(specifier==='@smirk/internal/native-ordinary-leader-platform')return nextResolve(platform,context);
 return nextResolve(specifier,context);
}});
