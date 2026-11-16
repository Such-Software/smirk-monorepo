/** Actual session statements and durable owners; modeled public admission, RAM derivation and browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import ts from 'typescript';
import { tsImport } from 'tsx/esm/api';
import * as financial from '../controlled-browser-stock-funding-financial.mjs';
import { withFundingMnemonicFrame } from '../controlled-browser-stock-funding-owner.mjs';
const { FundingOutbox, fundingPolicySha256, MainnetCampaignBudget, decodeFundingBridgeRequest } =
 await tsImport('../lib/controlled-funding-owner-bindings.ts', import.meta.url);
const { admitControlledSend } = await tsImport('../../packages/core/src/payments/send-broadcast-checkpoint.ts', import.meta.url);
const canonical = financial.fundingCanonical, hash = financial.fundingDigest;
const financialPath = new URL('../controlled-browser-stock-funding-financial.mjs', import.meta.url);
const financialSource = await readFile(financialPath, 'utf8');
const ast = ts.createSourceFile(financialPath.pathname, financialSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const session = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'runFinancialFundingOwner');
assert.ok(session?.body);
const statements = [...session.body.statements];
const first = statements.findIndex(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(d => d.name.getText(ast) === 'controller'));
assert.ok(first > 0 && statements.at(-1).kind === ts.SyntaxKind.ReturnStatement);
const sessionBody = financialSource.slice(statements[first].getStart(ast), session.body.end - 1);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const sshPath = new URL('../controlled-browser-stock-funding-ssh.mjs', import.meta.url);
const sshSource = await readFile(sshPath, 'utf8');
const sourceCommit = 'a'.repeat(40), reviewHash = 'b'.repeat(64), remoteHash = 'c'.repeat(64), chromium = 'd'.repeat(64);
const tick = ms => new Promise(resolve => setTimeout(resolve, ms));
function absent(child) { assert.notEqual(child.exitCode, null); assert.throws(() => process.kill(-child.pid, 0), error => error.code === 'ESRCH'); }

async function publicRemote(context, kind) {
 const token = 'composedPublicSsh' + randomUUID().replaceAll('-', '');
 let child, transport, writeDelayed = false;
 const ready = {schema:1,kind:'controlled-stock-funding-remote-ready',mode:'funding',purpose:'original-alice-browser-stock-funding',
  sourceCommit,reviewSha256:remoteHash,extensionId:'bleihakflfjkkellikdlfjkgbcbmcmil',
  profileIdentitySha256:hash(canonical(context.remoteReview.profileIdentity)),passwordFrame:'be32-utf8-password-v1',financialAuthority:false};
 const retirement = {schema:1,kind:'retained-funding-browser-retirement',directChildTerminal:true,groupAbsent:true,
  cdpDisconnected:true,callbackTerminal:true,originalProfileRetained:true,normalExit:true,terminal:true,retirementErrors:0,
  signals:[],processGroup:4321,executableSha256:chromium};
 if(kind === 'malformed-retirement') retirement.groupAbsent = false;
 if(kind === 'forced-retirement') { retirement.normalExit = false; retirement.signals = ['SIGTERM']; }
 const noBrowser = kind === 'no-browser' || kind === 'no-browser-tail';
 const lateTail = kind === 'late-tail' || kind === 'no-browser-tail';
 const result = {schema:1,kind:'controlled-stock-funding-remote-result',mode:'funding',purpose:'original-alice-browser-stock-funding',
  sourceCommit,reviewSha256:remoteHash,ok:!noBrowser,cause:noBrowser?'private_frame_refused':'none',
  reports:noBrowser?[]:[{operationId:context.operation.review.operationId,status:'submitted_unconfirmed',txid:'e'.repeat(64)}],
  retirement:noBrowser?{schema:1,kind:'retained-funding-browser-not-started',browserAttempted:false,terminal:true}:retirement,
  settlementVerified:false,financialAuthority:false};
 const inertWire = Buffer.from('public-inert-composed-outbox-wire').toString('hex');
 const statement = {schema:'smirk-controlled-send-v1',submissionMayOccur:true,review:context.operation.review,asset:'wow',network:'mainnet',
  walletFingerprint:context.policy.walletFingerprint,sourceAddress:context.operation.sourceAddress,destination:context.operation.destination,
  amountAtomic:context.operation.amountAtomic,feeAtomic:'80',inputIds:['f'.repeat(64)],signedWire:inertWire,txid:'e'.repeat(64),
  wireSha256:hash(Buffer.from(inertWire,'hex')),admissionContextSha256:context.admission.contextSha256};
 const feePlan = {asset:context.operation.asset,sourceAddress:context.operation.sourceAddress,destination:context.operation.destination,
  amountAtomic:context.operation.amountAtomic,maxFeeAtomic:kind==='fee-plan-refused'?'101':context.operation.maxSourceFeeAtomic,inputIds:statement.inputIds,sweep:false};
 const script = `const {createInterface}=require('node:readline');
 const fundingCanonical=${canonical.toString()};const canon=fundingCanonical;
 const send=v=>process.stdout.write(canon(v)+'\\n');
 const final=${JSON.stringify(result)}, prepared=${JSON.stringify(statement)}, admission=${JSON.stringify(context.admission)}, feePlan=${JSON.stringify(feePlan)};
 let id=0;const input=createInterface({input:process.stdin});
 function request(operation,payload,extra={}){send({schema:1,kind:'funding-bridge-request',id:++id,request:canon({schema:1,operation,payload,...extra})});}
 function finish(){process.stdout.write(canon(final)+'\\n',()=>{${lateTail ? "setTimeout(()=>process.stdout.write('extra\\n',()=>process.exit(final.ok?0:1)),100);" : "process.exit(final.ok?0:1);"}});}
 process.on('SIGUSR1',()=>{${noBrowser ? 'finish();' : "request('admit',admission);"}});
 process.stdin.on('end',()=>{${lateTail ? '' : 'process.exit(1);'}});
 input.on('line',raw=>{const value=JSON.parse(raw);if(value.id!==id||value.reply.ok!==true)process.exit(9);
 if(id===1){prepared.admissionId=value.reply.value.admissionId;request('fee-plan',admission,{plan:feePlan});}
 else if(id===2){if(value.reply.value.status!=='authorized'||value.reply.value.admissionId!==prepared.admissionId)process.exit(9);request('prepare',prepared);}
 else if(id===3)request('outcome',prepared,{outcome:'submitted'});else finish();});send(${JSON.stringify(ready)});`;
 // Only launch is projected. Actual framing, source checks, group observation,
 // final-result queuing, revocation and retirement remain the owning SSH helper.
 globalThis[token] = value => { child = value;
  const write = value.stdin.write.bind(value.stdin);
  value.stdin.write = (bytes, callback) => write(bytes, error => {
   if(JSON.parse(bytes).id === 4 && !lateTail) { writeDelayed = true; setTimeout(() => callback(error), 250); }
   else callback(error);
  });
 };
 let code = sshSource.replace("import { spawn } from 'node:child_process';", `import {spawn as realSpawn} from 'node:child_process';\nconst spawn=(_command,_args,options)=>{const child=realSpawn(process.execPath,['-e',${JSON.stringify(script)}],options);globalThis[${JSON.stringify(token)}](child);return child;};`);
 assert.notEqual(code, sshSource);
 code = code.replace(/from '(\.\.\/[^']+)'/g, (_, name) => 'from ' + JSON.stringify(pathToFileURL(resolve(dirname(fileURLToPath(sshPath)), name)).href));
 const module = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
 return {async start(args) { transport = await module.startFundingRemote(args);return transport; },
  go() { process.kill(child.pid,'SIGUSR1'); },
  async close() { if(transport)await transport.retire();delete globalThis[token];if(child)absent(child); },
  get child() { return child; }, get delayed() { return writeDelayed; }};
}

async function exercise(t, kind) {
 const root = await mkdtemp(join(fs.realpathSync(tmpdir()),'smirk-composed-session-'));fs.chmodSync(root,0o700);
 const key = randomBytes(32), output = [], state = {borrowed:null,memoryRetired:false,privateRead:false,bridgeOperations:[]};
 const now=Date.now(), backend='https://public.invalid/api';
 const operation={review:{caseId:'synthetic-case',reviewId:'1'.repeat(64),operationId:'synthetic-wow-1',walletFingerprint:'2'.repeat(64),backendUrl:backend,validUntil:now+60000},
  asset:'wow',sourceAddress:'PUBLICsourceWOW',destination:'PUBLICtargetWOW',amountAtomic:'1000',maxSourceFeeAtomic:'100'};
 const policy={schema:1,campaign:structuredClone(financial.ORIGINAL_CAMPAIGN),
  walletFingerprint:'2'.repeat(64),backendUrl:backend,saltHex:'4'.repeat(64),operations:[operation]};
 const noSink={admit(){throw Error('unused');},authorizeFeePlan(){throw Error('unused');},prepare(){throw Error('unused');},recordOutcome(){throw Error('unused');}};
 const admission=admitControlledSend({mode:'durable-required',sink:noSink,review:operation.review},policy.walletFingerprint,backend,()=>{},
  {asset:'wow',sourceAddress:operation.sourceAddress,destination:operation.destination,requestedAmountAtomic:'1000',sweep:false}).context;
 const review={out:join(root,'out'),budgetDirectory:join(root,'budget'),outboxDirectory:join(root,'outbox'),validUntil:now+60000,maxRunMs:10000,
  publicReviewPath:join(root,'policy.json'),publicReviewSha256:'5'.repeat(64),inputAssessmentPath:join(root,'assessment.json'),inputAssessmentSha256:'6'.repeat(64),
  backendReceiptPath:join(root,'backend.json'),backendReceiptSha256:'7'.repeat(64),receiveTargetsPath:join(root,'targets.json'),receiveTargetsSha256:'8'.repeat(64),
  remoteSourceDirectory:'/home/jw/src/public-composed',remoteReviewPath:'/home/jw/Build/public-composed/remote.json',remoteReviewSha256:remoteHash};
 await mkdir(review.out,{mode:0o700});const created=MainnetCampaignBudget.create(review.budgetDirectory,policy.campaign);created.close();
 const remoteReview={profileIdentity:{directory:true,symbolicLink:false,device:'1',inode:'2',birthNs:'3'},chromiumSha256:chromium};
 const remote=await publicRemote({remoteReview,operation,policy,admission},kind);
 // Actual OS pipe. Public test bytes are constructed only in RAM and never put
 // in argv, files, receipts, SSH or public output. Derivation below is modeled.
 const feeder=spawn(process.execPath,['-e','process.stdin.pipe(process.stdout)'],{stdio:['pipe','pipe','pipe'],detached:true});
 let feederDone=false;feeder.once('exit',()=>{feederDone=true;});
 const events=new EventEmitter();
 const processView={ppid:process.ppid,stdin:feeder.stdout,once:events.once.bind(events),removeListener:events.removeListener.bind(events),stdout:{write(raw){
  const row=JSON.parse(raw);output.push(row);
  if(row.kind==='controlled-stock-funding-owner-ready') {
   const text=Buffer.from(Array(12).fill('synthetic').join(' '));const frame=Buffer.alloc(4+text.length);frame.writeUInt32BE(text.length);text.copy(frame,4);text.fill(0);
   feeder.stdin.end(frame,()=>frame.fill(0));
  }
  if(row.kind==='controlled-stock-funding-owner-progress')remote.go();
 }}};
 const evidence=new Map([[join(root,'review.json'),reviewHash],[review.publicReviewPath,review.publicReviewSha256],
  [review.inputAssessmentPath,review.inputAssessmentSha256],[review.backendReceiptPath,review.backendReceiptSha256],
  [review.receiveTargetsPath,review.receiveTargetsSha256],[join(root,'remote-review.json'),remoteHash]]);
 const producer={async withExistingOutboxRoot(mnemonic,_wasm,_binding,use){
  assert.equal(mnemonic.split(' ').length,12);state.privateRead=true;
  try { await use(callback=>{const copy=Buffer.from(key);state.borrowed=copy;try{return callback(copy);}finally{copy.fill(0);}}); }
  finally { state.memoryRetired=true; }
  if(kind==='memory-cleanup')throw new financial.FinancialOwnerRefusal('funding_memory_cleanup_refused');
 }};
 const source={sourceCommit,codeSha256:'9'.repeat(64)},runtime={schema:1,synthetic:true};
 const context={...financial,process:processView,review,source,runtime,ROOT:root,FINANCIAL_SOURCE:[],
  args:['--fund','--review',join(root,'review.json'),'--expect-review',reviewHash],
  support:{withFundingMnemonicFrame,fundingAssessmentSource:async()=>source},fundingRuntimeSnapshot:async()=>runtime,
  readPublicJson:path=>({sha256:evidence.get(path)}),checked:now,targets:{value:{observedAt:Math.floor(now/1000)}},
  inputGuard:{assertCurrent(){}},startFundingRemote:args=>remote.start(args),remoteRead:{value:remoteReview},
  publicRead:{value:{policy}},assessed:{value:{walletFingerprint:policy.walletFingerprint,authenticatedPublicKeysSha256:'f'.repeat(64),ltc:{sourceAddress:'PUBLICsourceLTC'},wow:{sourceAddress:'PUBLICsourceWOW'}}},
  producer,walletBytes:new Uint8Array(),MainnetCampaignBudget,FundingOutbox,policyHash:fundingPolicySha256(policy),operationIds:[operation.review.operationId],
  decodeFundingBridgeRequest(...args){const request=decodeFundingBridgeRequest(...args);state.bridgeOperations.push(request.operation);return request;},preflightBudget(){const b=MainnetCampaignBudget.open(review.budgetDirectory,policy.campaign);try{financial.assertBudgetCapacity(b.snapshot(),policy);}finally{b.close();}},
  join,dirname,async newPublicFile(path,bytes){
   if(kind==='memory-cleanup'&&path.endsWith('/retirement.json'))throw Object.assign(Error('withheld fixture failure'),{code:'ENOSPC'});
   const fd=fs.openSync(path,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }};
 const run=new AsyncFunction(...Object.keys(context),sessionBody);
 t.after(async()=>{await remote.close();if(!feederDone){feeder.stdin.destroy();feeder.kill('SIGTERM');await new Promise(resolve=>feeder.once('exit',resolve));}
  absent(feeder);key.fill(0);await rm(root,{recursive:true,force:true});});
 const outcome=await run(...Object.values(context));
 assert.equal(state.privateRead,true,outcome.cause);assert.equal(state.memoryRetired,true);assert.ok(state.borrowed,outcome.cause);assert.ok(state.borrowed.every(byte=>byte===0));
 for(let i=0;i<50&&!feederDone;i++)await tick(10);assert.equal(feederDone,true);absent(feeder);
 assert.equal(output.at(-1).kind,'controlled-stock-funding-owner-result');
 assert.equal(outcome.financialAuthority,false);assert.equal(outcome.settlementVerified,false);
 const checkpoint=fs.readFileSync(join(review.outboxDirectory,'checkpoint.aesgcm'));
 assert.equal(checkpoint.includes(key),false);
 return {outcome,review,policy,key,state,output,remote,root,policyHash:context.policyHash};
}

test('actual financial session joins durable outcome with immediate RESULT/EOF and delayed final ACK callback',async t=>{
 const f=await exercise(t,'success');assert.equal(f.outcome.ok,true);assert.equal(f.outcome.cause,'none');assert.equal(f.remote.delayed,true);
 assert.deepEqual(f.state.bridgeOperations,['admit','fee-plan','prepare','outcome']);
 assert.equal(fs.existsSync(join(f.review.budgetDirectory,'writer.lock')),false);assert.equal(fs.existsSync(join(f.review.outboxDirectory,'writer.lock')),false);
 const budget=MainnetCampaignBudget.open(f.review.budgetDirectory,f.policy.campaign);
 try{assert.equal(budget.snapshot().cumulativeReserved.WOW,'1100');assert.equal(budget.snapshot().reservations.length,1);
  const outbox=FundingOutbox.open({directory:f.review.outboxDirectory,policy:f.policy,expectedPolicySha256:f.policyHash,budget,borrowKey:use=>use(f.key),assertCurrent(){}});
  try{assert.equal(outbox.inspect().operations[0].reportedOutcome,'submitted');assert.equal(outbox.inspect().control,'recovery_only');}finally{outbox.close();}
 }finally{budget.close();}
});
test('actual financial session closes empty durable owners on a known no-browser failure',async t=>{
 const f=await exercise(t,'no-browser');assert.equal(f.outcome.ok,false);
 const retirement=JSON.parse(fs.readFileSync(join(f.review.out,'retirement.json')));
 assert.equal(retirement.noBrowserFinancialIntentAbsent,true);assert.equal(retirement.durableOwnersClosed,true);
 assert.equal(fs.existsSync(join(f.review.budgetDirectory,'writer.lock')),false);assert.equal(fs.existsSync(join(f.review.outboxDirectory,'writer.lock')),false);
 const budget=MainnetCampaignBudget.open(f.review.budgetDirectory,f.policy.campaign);
 try{assert.equal(budget.snapshot().reservations.length,0);}finally{budget.close();}
});
for(const kind of ['malformed-retirement','forced-retirement'])test('actual session retains original charged intent on '+kind,async t=>{
 const f=await exercise(t,kind);assert.equal(f.outcome.ok,false);assert.equal(f.outcome.cause,'funding_remote_retirement_unknown');
 assert.equal(fs.existsSync(join(f.review.budgetDirectory,'writer.lock')),true);assert.equal(fs.existsSync(join(f.review.outboxDirectory,'writer.lock')),true);
 assert.throws(()=>MainnetCampaignBudget.open(f.review.budgetDirectory,f.policy.campaign));
 const retirement=JSON.parse(fs.readFileSync(join(f.review.out,'retirement.json')));assert.equal(retirement.durableOwnersClosed,false);
 const rows=JSON.parse(fs.readFileSync(join(f.review.budgetDirectory,'checkpoint.json')));assert.ok(JSON.stringify(rows).includes('synthetic-wow-1'));
});
test('actual session preserves primary RAM cleanup refusal over a secondary receipt error and retains owners',async t=>{
 const f=await exercise(t,'memory-cleanup');assert.equal(f.outcome.ok,false);assert.equal(f.outcome.cause,'funding_memory_cleanup_refused');
 assert.equal(fs.existsSync(join(f.review.budgetDirectory,'writer.lock')),true);assert.equal(fs.existsSync(join(f.review.outboxDirectory,'writer.lock')),true);
 assert.equal(fs.existsSync(join(f.review.out,'retirement.json')),false);assert.equal(f.output.some(row=>row.kind==='controlled-stock-funding-owner-progress'),false);
});

for(const kind of ['late-tail','no-browser-tail'])test('actual session retains durable owners on post-result protocol refusal '+kind,async t=>{
 const f=await exercise(t,kind);assert.equal(f.outcome.ok,false);assert.equal(f.outcome.cause,'funding_ssh_trailing_output');
 const retirement=JSON.parse(fs.readFileSync(join(f.review.out,'retirement.json')));
 assert.equal(retirement.ssh.protocolClean,false);assert.equal(retirement.ssh.protocolCause,'funding_ssh_trailing_output');
 assert.equal(retirement.ssh.directChildTerminal,true);assert.equal(retirement.ssh.groupAbsent,true);assert.deepEqual(retirement.ssh.signals,[]);
 assert.equal(retirement.durableOwnersClosed,false);
 assert.equal(fs.existsSync(join(f.review.budgetDirectory,'writer.lock')),true);assert.equal(fs.existsSync(join(f.review.outboxDirectory,'writer.lock')),true);
});

test('actual fee-plan refusal prevents prepare and outcome while retaining charged uncertain owners',async t=>{
 const f=await exercise(t,'fee-plan-refused');assert.equal(f.outcome.ok,false);
 assert.deepEqual(f.state.bridgeOperations,['admit','fee-plan']);
 assert.equal(fs.existsSync(join(f.review.budgetDirectory,'writer.lock')),true);assert.equal(fs.existsSync(join(f.review.outboxDirectory,'writer.lock')),true);
 const retirement=JSON.parse(fs.readFileSync(join(f.review.out,'retirement.json')));assert.equal(retirement.durableOwnersClosed,false);
 const budget=JSON.parse(fs.readFileSync(join(f.review.budgetDirectory,'checkpoint.json')));
 const op=f.policy.operations[0],reservation=budget.reservations.find(row=>row.intent.intentId===op.review.operationId);
 assert.ok(reservation);assert.equal(reservation.intent.amount,op.amountAtomic);assert.equal(reservation.intent.maxSourceFee,op.maxSourceFeeAtomic);
 assert.equal(reservation.reportedTransactionId,null);
});
