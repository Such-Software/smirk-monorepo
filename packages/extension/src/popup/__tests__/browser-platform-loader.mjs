/** Test-only fixed browser adapter resolution. No source admission or native module override. */
import {registerHooks} from 'node:module';
const platform=new URL('../native-ordinary-leader-platform.ts',import.meta.url).href;
registerHooks({resolve(specifier,context,nextResolve){
 if(specifier==='@smirk/internal/native-ordinary-leader-platform')return nextResolve(platform,context);
 return nextResolve(specifier,context);
}});
