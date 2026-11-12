/** A finite public artifact exception, never financial or source authority. */
import {execFileSync} from 'node:child_process';
import {initialPublicProducerAdmission} from './controlled-funding-public-producer-selection.mjs';

const POLICY='c493e40706e04bb1787b50a618878b09f9555136b96310fd37a58c1c9d2a9d14';
const PURPOSES=Object.freeze({'inline-addon':'original-alice-browser-stock-funding','memory-producer':'mac-alice-funding-outbox-key'});
const OUTSIDE_ARTIFACT_INPUTS=['scripts/lib/controlled-funding-public-producer.mjs','scripts/lib/controlled-funding-public-producer-selection.mjs'];
const need=(ok,cause)=>{if(!ok)throw Error(cause);};
const hex=(value,size)=>typeof value==='string'&&new RegExp('^[0-9a-f]{'+size+'}$').test(value)&&/[1-9a-f]/.test(value);
const exact=(value,keys)=>value&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).sort().join('|')===[...keys].sort().join('|');

/** Pure validation. The operational entrypoint always uses its own source selector. */
export function validateInitialPublicProducerAdmission(selection,artifact,context){
 need(exact(selection,['schema','caseId','policySha256','independentArtifactReviewSha256','leadReviewSha256','artifacts'])&&Object.isFrozen(selection)
  &&selection.schema===1&&selection.caseId==='initial-alice-pair-public-producers-v1'&&selection.policySha256===POLICY
  &&hex(selection.independentArtifactReviewSha256,64)&&hex(selection.leadReviewSha256,64),'funding_public_producer_source_closed');
 need(exact(selection.artifacts,Object.keys(PURPOSES))&&Object.isFrozen(selection.artifacts),'funding_public_producer_artifact_scope');
 for(const row of Object.values(selection.artifacts))need(exact(row,['producerCommit','manifestSha256'])&&Object.isFrozen(row)&&hex(row.producerCommit,40)&&hex(row.manifestSha256,64),'funding_public_producer_artifact_binding');
 need(exact(artifact,['kind','producerCommit','manifestSha256','sourceInputPaths'])&&Object.hasOwn(PURPOSES,artifact.kind)
  &&exact(context,['purpose','policySha256'])&&context.purpose===PURPOSES[artifact.kind]&&context.policySha256===POLICY,'funding_public_producer_consumer_scope');
 need(Array.isArray(artifact.sourceInputPaths)&&artifact.sourceInputPaths.length>0&&artifact.sourceInputPaths.length<=4096
  &&artifact.sourceInputPaths.every(path=>typeof path==='string'&&!OUTSIDE_ARTIFACT_INPUTS.some(excluded=>path===excluded||path.endsWith('/'+excluded))),
  'funding_public_producer_input_cycle');
 const selected=selection.artifacts[artifact.kind];
 need(artifact.producerCommit===selected.producerCommit&&artifact.manifestSha256===selected.manifestSha256,'funding_public_producer_not_selected');
}

/** An unknown Git result never reaches the negative-ancestry exception. */
export function requireControlledFundingPublicProducer({root,consumerCommit,kind,producerCommit,manifestSha256,sourceInputPaths,context=null}){
 need(typeof root==='string'&&root.startsWith('/')&&hex(consumerCommit,40)&&hex(producerCommit,40),'funding_public_producer_source_identity');
 try{
  execFileSync('/usr/bin/git',['-C',root,'merge-base','--is-ancestor',producerCommit,consumerCommit],{
   env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'/dev/null'},
   timeout:10000,maxBuffer:65536,stdio:['ignore','pipe','pipe']});
  return;
 }catch(error){need(error?.status===1,'funding_public_producer_ancestry_unknown');}
 validateInitialPublicProducerAdmission(initialPublicProducerAdmission,{kind,producerCommit,manifestSha256,sourceInputPaths},context);
}
