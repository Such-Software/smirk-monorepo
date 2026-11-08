#!/usr/bin/env node
/** The desktop smoke consumes the same verified candidate as every live lane. */
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {RC,RC_FOOTAGE_ROOT} from '../fixtures/release-candidate.mjs';

const refuse=reason=>{throw new Error(`Desktop candidate refused: ${reason}.`);};
/** Public provenance validation only. This does not establish signing or notarization. */
export function desktopImageProvenance(receipt,candidate=RC){
  if(!receipt||receipt.schema!=='smirk-release-artifacts-v2'||receipt.platform!=='macos'||receipt.version!==candidate.version)refuse('release metadata');
  if(receipt.source_commit!==candidate.buildsWrapper||receipt.approved_source_commit!==candidate.sourceCommit)refuse('candidate source binding');
  if(!/^[0-9a-f]{40}$/.test(receipt.source_tree??'')||!/[1-9a-f]/.test(receipt.source_tree)
    ||!/^[0-9a-f]{40}$/.test(receipt.ingress_base_commit??'')||!/[1-9a-f]/.test(receipt.ingress_base_commit)
    ||[candidate.buildsWrapper,candidate.sourceCommit].includes(receipt.ingress_base_commit))refuse('ingress metadata');
  if(!Array.isArray(receipt.artifacts))refuse('artifact inventory');
  const images=receipt.artifacts.filter(row=>typeof row?.name==='string'&&row.name.endsWith('.dmg'));
  if(images.length!==1)refuse('disk image absent or ambiguous');
  const image=images[0];
  if(image.name!==basename(image.name)||image.name.includes('\\')||!/^[0-9a-f]{64}$/.test(image.sha256??''))refuse('disk image metadata');
  return Object.freeze({name:image.name,sha256:image.sha256});
}
function regular(path){const stat=lstatSync(path);if(!stat.isFile()||stat.isSymbolicLink())refuse('regular file required');}
/** The receipt comes from the candidate's staged directory, never beside an arbitrary override. */
export function verifyDesktopCandidateImage(path,candidate=RC){
  const receiptPath=join(candidate.stagedDir,'macos',`RELEASE-PROVENANCE-macos-v${candidate.version}.json`);
  regular(receiptPath);const image=desktopImageProvenance(JSON.parse(readFileSync(receiptPath,'utf8')),candidate);
  regular(path);const sha256=createHash('sha256').update(readFileSync(path)).digest('hex');
  if(sha256!==image.sha256)refuse('disk image digest differs');return image;
}
export function desktopCandidateField(field){
  const fields={version:RC.version,stagedDir:RC.stagedDir,footageRoot:RC_FOOTAGE_ROOT};
  if(!Object.hasOwn(fields,field))refuse('unknown field');return fields[field];
}
export function main(args){
  if(args.length===2&&args[0]==='field')return desktopCandidateField(args[1]);
  if(args.length===2&&args[0]==='verify-image')return verifyDesktopCandidateImage(args[1]).sha256;
  return refuse('arguments');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{process.stdout.write(main(process.argv.slice(2))+'\n');}
  catch(error){console.error(error instanceof Error?error.message:'Desktop candidate refused.');process.exitCode=1;}
}
