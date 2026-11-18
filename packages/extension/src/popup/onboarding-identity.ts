import type {ApiResponse} from '@smirk/core';
import type {ExistingIdentity,ExistingSocial} from '@smirk/ui';

type IdentityApi=Readonly<{
 getMe():Promise<ApiResponse<{id:string;username?:string}>>;
 getMySmirkUsername():Promise<ApiResponse<string|null>>;
 getMyLinkedSocials():Promise<ApiResponse<{socials:readonly {platform:string;username?:string|null;display_name?:string|null;platform_user_id?:string|null;verified:boolean}[]}>>;
 setMySmirkUsername(handle:string):Promise<ApiResponse<{username:string}>>;
}>;
const normalizedHandle=(value:unknown):string|undefined=>typeof value==='string'&&/^[a-z0-9_]{3,32}$/i.test(value)?value.toLowerCase():undefined;

/** The authenticated account also works when the legacy username endpoint is absent. */
export async function loadExistingOnboardingIdentity(api:IdentityApi,assertCurrent:()=>void):Promise<ExistingIdentity|null>{
 assertCurrent();
 const [me,socials]=await Promise.allSettled([api.getMe(),api.getMyLinkedSocials()]);assertCurrent();
 let smirkName=me.status==='fulfilled'&&!me.value.error?normalizedHandle(me.value.data?.username):undefined;
 if(!smirkName){
  try{const name=await api.getMySmirkUsername();assertCurrent();if(!name.error)smirkName=normalizedHandle(name.data);}catch{assertCurrent();}
 }
 const linkedSocials:ExistingSocial[]=socials.status==='fulfilled'&&!socials.value.error&&socials.value.data
  ?socials.value.data.socials.slice().sort((a,b)=>Number(b.verified)-Number(a.verified)).map(s=>({platform:s.platform,username:s.username??s.display_name??s.platform_user_id??'',verified:s.verified})).filter(s=>s.username.length>0):[];
 return smirkName||linkedSocials.length?{...(smirkName?{smirkName}:{}),linkedSocials}:null;
}

/** Idempotent only for the authenticated owner's exact handle. Never rename here. */
export async function reserveOnboardingHandle(api:Pick<IdentityApi,'getMe'|'setMySmirkUsername'>,handle:string,assertCurrent:()=>void):Promise<string>{
 const requested=normalizedHandle(handle.trim().replace(/^@/,''));if(!requested)throw new Error('Enter a valid Smirk handle.');
 assertCurrent();const me=await api.getMe();assertCurrent();
 if(me.error||!me.data)throw new Error('Could not verify your current handle. Try again.');
 const owned=normalizedHandle(me.data.username);
 if(me.data.username&&!owned)throw new Error('Could not verify your current handle. Try again.');
 if(owned){if(owned===requested)return owned;throw new Error(`You already have @${owned}.`);}
 const result=await api.setMySmirkUsername(requested);assertCurrent();if(result.error)throw new Error(result.error);
 return requested;
}
