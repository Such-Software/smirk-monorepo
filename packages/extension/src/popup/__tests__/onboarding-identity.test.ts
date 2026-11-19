import test from 'node:test';
import assert from 'node:assert/strict';
import {loadExistingOnboardingIdentity,reserveOnboardingHandle} from '../onboarding-identity.ts';
const current=()=>{};
function api(){
 let claims:string[]=[];return {claims,getMe:async()=>({data:{id:'synthetic-owner',username:'existing_owner'}}),getMySmirkUsername:async()=>({error:'Unsupported route',status:404}),getMyLinkedSocials:async()=>({data:{socials:[]}}),setMySmirkUsername:async(handle:string)=>{claims.push(handle);return {data:{username:handle}};}};
}
test('restored authenticated handle hydrates setup without the legacy username route',async()=>{
 const owner=api();owner.getMySmirkUsername=async()=>{throw Error('Legacy endpoint must not be needed');};
 assert.deepEqual(await loadExistingOnboardingIdentity(owner,current),{smirkName:'existing_owner',linkedSocials:[]});assert.deepEqual(owner.claims,[]);
});
test('a failed socials lookup does not hide the existing handle; old username endpoint remains a fallback',async()=>{
 const owner=api();owner.getMyLinkedSocials=async()=>{throw Error('Unavailable');};assert.equal((await loadExistingOnboardingIdentity(owner,current))?.smirkName,'existing_owner');
 const legacy={...owner,getMe:async()=>({error:'Unavailable'}),getMySmirkUsername:async()=>({data:'legacy_owner'})};assert.equal((await loadExistingOnboardingIdentity(legacy,current))?.smirkName,'legacy_owner');
});
test('same authenticated handle reservation is idempotent and sends no claim',async()=>{
 const owner=api();assert.equal(await reserveOnboardingHandle(owner,'@Existing_Owner',current),'existing_owner');assert.deepEqual(owner.claims,[]);
 await assert.rejects(reserveOnboardingHandle(owner,'different_name',current));assert.deepEqual(owner.claims,[]);
});
test('a genuinely unclaimed handle is claimed once; another owner conflict stays a refusal',async()=>{
 const base=api(),owner={...base,getMe:async()=>({data:{id:'synthetic-owner'}})};assert.equal(await reserveOnboardingHandle(owner,'new_owner',current),'new_owner');assert.deepEqual(owner.claims,['new_owner']);
 const conflicting={...owner,setMySmirkUsername:async(handle:string)=>{owner.claims.push(handle);return {error:'Handle belongs to another owner',status:409};}};
 await assert.rejects(reserveOnboardingHandle(conflicting,'taken_owner',current));assert.deepEqual(owner.claims,['new_owner','taken_owner']);
});
test('unknown account identity or changed onboarding scope never authorizes a claim or identity hydration',async()=>{
 const owner=api();await assert.rejects(reserveOnboardingHandle({...owner,getMe:async()=>({error:'Unknown'})},'new_owner',current));assert.deepEqual(owner.claims,[]);
 let checks=0;const changed=()=>{if(++checks>=2)throw Error('Original backend or wallet changed');};await assert.rejects(reserveOnboardingHandle(owner,'existing_owner',changed));assert.deepEqual(owner.claims,[]);
 checks=0;await assert.rejects(loadExistingOnboardingIdentity(owner,changed));
});

test('empty returning identity stays empty and linked socials remain available without a handle',async()=>{const base=api(),empty={...base,getMe:async()=>({data:{id:'synthetic-owner'}}),getMySmirkUsername:async()=>({data:null})};assert.equal(await loadExistingOnboardingIdentity(empty,current),null);const linked={...empty,getMyLinkedSocials:async()=>({data:{socials:[{platform:'example',username:null,display_name:'Existing social',platform_user_id:null,verified:true}]}})};assert.deepEqual(await loadExistingOnboardingIdentity(linked,current),{linkedSocials:[{platform:'example',username:'Existing social',verified:true}]});assert.deepEqual(base.claims,[]);});
