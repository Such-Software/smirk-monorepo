/** Durable browser fixture storage, without privileged Chrome storage claims. */
import type {FixtureChromeKeys} from './authoritative-chrome-storage';
export function portableChromeStorage(host:Storage,changed?:(keys:string[])=>void){
 const key='smirk-portable-follower-fixture-v1';
 type Row={defined:false}|{defined:true;value:unknown};
 const read=():Record<string,Row>=>{const raw=host.getItem(key);if(raw===null)return Object.create(null);const value=JSON.parse(raw);if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Fixture storage refused');return Object.assign(Object.create(null),value);};
 const write=(value:Record<string,Row>)=>{const raw=JSON.stringify(value);host.setItem(key,raw);if(host.getItem(key)!==raw)throw Error('Fixture storage readback refused');};
 const area={
  async get(keys?:FixtureChromeKeys){const rows=read(),defaults=keys&&typeof keys==='object'&&!Array.isArray(keys)?keys:undefined;
   const names=keys==null?Object.keys(rows):typeof keys==='string'?[keys]:Array.isArray(keys)?keys:Object.keys(keys);
   return Object.fromEntries(names.filter(name=>Object.hasOwn(rows,name)||defaults&&Object.hasOwn(defaults,name)).map(name=>[name,Object.hasOwn(rows,name)?rows[name]!.defined?(rows[name] as {defined:true;value:unknown}).value:undefined:defaults![name]]));},
  async set(items:Record<string,unknown>){const rows=read();for(const[name,value]of Object.entries(items))rows[name]=value===undefined?{defined:false}:{defined:true,value:structuredClone(value)};write(rows);changed?.(Object.keys(items));},
  async remove(keys:string|string[]){const rows=read(),names=typeof keys==='string'?[keys]:keys;for(const name of names)delete rows[name];write(rows);changed?.(names);},
 };
 return {area};
}
