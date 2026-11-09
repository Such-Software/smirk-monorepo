import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';
import { activateFixtureSource, projectFixtureRoleSource } from './basicswap-native-follower-wallet.mjs';
import { projectOrdinaryLeaderInitializers } from './basicswap-ordinary-leader-projection.mjs';
import { WOW_INSTALL_POLICY_SOURCE, WOW_INSTALL_POLICY_COMPILED, projectSyntheticWowProducer, projectSyntheticWowInstallation } from './synthetic-wow-installation.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const hash = value => createHash('sha256').update(value).digest('hex');
const ledgerSource = 'packages/core/src/payments/wow-spend-ledger.ts';
const ledgerCompiled = 'packages/core/dist/payments/wow-spend-ledger.js';
function onLoad(file, filter, bindings) {
  const source = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const matches = [];
  const visit = node => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'builder.onLoad'
      && node.arguments[0]?.getText(source).includes(filter)) matches.push(node.arguments[1]);
    ts.forEachChild(node, visit);
  }; visit(source); assert.equal(matches.length, 1);
  return new Function(...Object.keys(bindings), 'return (' + matches[0].getText(source) + ');')(...Object.values(bindings));
}
function transform(file, bindings) {
  const source = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const matches = [];
  const visit = node => { if (ts.isMethodDeclaration(node) && node.name.getText(source) === 'transform') matches.push(node); ts.forEachChild(node, visit); };
  visit(source); assert.equal(matches.length, 1);
  return new Function(...Object.keys(bindings), 'return ({' + matches[0].getText(source) + '}).transform;')(...Object.values(bindings));
}

test('the one fixed installer projection preserves installer bytes and forces either literal ordinary producer state closed', async () => {
  for (const path of [WOW_INSTALL_POLICY_SOURCE, WOW_INSTALL_POLICY_COMPILED]) {
    const source = await readFile(join(ROOT, path), 'utf8'), result = projectSyntheticWowInstallation(source, path);
    assert.notEqual(result.source, source); assert.equal(result.source.slice(0, result.provenance.start) + 'false' + result.source.slice(result.provenance.start + 4), source);
    assert.throws(() => projectSyntheticWowInstallation(result.source, path));
    assert.throws(() => projectSyntheticWowInstallation(source, ledgerSource));
    assert.throws(() => projectSyntheticWowInstallation(source + '\n' + source, path));
    assert.throws(() => projectSyntheticWowInstallation('function hidden(){const WOW_SPEND_LEDGER_INSTALLATION_ENABLED=false;}', path));
    assert.throws(() => projectSyntheticWowInstallation('const WOW_SPEND_LEDGER_INSTALLATION_ENABLED=false;', path));
  }
  for (const path of [ledgerSource, ledgerCompiled]) {
    const source = await readFile(join(ROOT, path), 'utf8'), future = source.replace(/(WOW_ORDINARY_OPERATION_PRODUCER_ENABLED\s*=\s*)false/, '$1true');
    assert.notEqual(future,source);
    assert.equal(projectSyntheticWowProducer(source,path).source,source);
    assert.equal(projectSyntheticWowProducer(future,path).source,source);
    assert.throws(() => projectSyntheticWowProducer(source.replace(/WOW_ORDINARY_OPERATION_PRODUCER_ENABLED/g, 'UNRECOGNIZED'), path));
    assert.throws(() => projectSyntheticWowProducer(source.replace(/(WOW_ORDINARY_OPERATION_PRODUCER_ENABLED\s*=\s*)false/, '$1Boolean(false)'), path));
    assert.throws(() => projectSyntheticWowProducer(source + '\nconst WOW_ORDINARY_OPERATION_PRODUCER_ENABLED=false;', path));
    assert.throws(() => projectSyntheticWowProducer('function hidden(){const WOW_ORDINARY_OPERATION_PRODUCER_ENABLED=false;}', path));
  }
});

test('forward and reverse owners run their actual source callbacks against the same fixed policy', async () => {
  for (const [owner, role] of [['basicswap-native-follower-wallet.mjs','follower'],['basicswap-native-reverse-wallet.mjs','reverse']]) {
    const path = join(ROOT, 'packages/e2e/scripts', owner), file = { path, source: await readFile(path, 'utf8') }, projections = [];
    const bindings = { ROOT, join, assert, readFile, projections, role, projectFixtureRoleSource, activateFixtureSource, projectSyntheticWowProducer };
    const policy = onLoad(file, 'wow-spend-ledger-policy', bindings), producer = onLoad(file, 'filter:/wow-spend-ledger\\.ts$/', bindings);
    const projected = await policy({ path: join(ROOT, WOW_INSTALL_POLICY_SOURCE) });
    const original = await readFile(join(ROOT, WOW_INSTALL_POLICY_SOURCE), 'utf8');
    assert.equal(projected.contents, projectSyntheticWowInstallation(original, WOW_INSTALL_POLICY_SOURCE).source);
    const originalProducer=await readFile(join(ROOT,ledgerSource),'utf8');
    assert.equal((await producer({ path: join(ROOT, ledgerSource) })).contents,originalProducer);
    const futureProducer=originalProducer.replace(/(WOW_ORDINARY_OPERATION_PRODUCER_ENABLED\s*=\s*)false/,'$1true');
    const futureRead=async(path,encoding)=>path===join(ROOT,ledgerSource)?futureProducer:readFile(path,encoding);
    const futureCallback=onLoad(file,'filter:/wow-spend-ledger\\.ts$/',{...bindings,readFile:futureRead});
    assert.equal((await futureCallback({path:join(ROOT,ledgerSource)})).contents,originalProducer);
    await assert.rejects(producer({ path: join(ROOT, 'packages/core/src/payments/unrelated/wow-spend-ledger.ts') }));
    const bundle = await esbuild({ stdin: { contents: `export { WOW_SPEND_LEDGER_INSTALLATION_ENABLED } from ${JSON.stringify(join(ROOT, WOW_INSTALL_POLICY_SOURCE))}`, resolveDir: ROOT, loader:'js' },
      bundle:true, write:false, format:'esm', plugins:[{name:'actual-owner-policy',setup(builder){builder.onLoad({filter:/wow-spend-ledger-policy\.ts$/},policy);}}] });
    assert.match(bundle.outputFiles[0].text, /WOW_SPEND_LEDGER_INSTALLATION_ENABLED\s*=\s*true/);
    assert.match(original, /WOW_SPEND_LEDGER_INSTALLATION_ENABLED\s*=\s*false/);
  }
});

test('ready-backup actual transform projects only the compiled policy and keeps its producer closed', async () => {
  const path = join(ROOT, 'packages/e2e/scripts/basicswap-native-ready-backup.mjs'), source = await readFile(path, 'utf8');
  const ordinaryProjections = [], consumed = new Map(), options = { ordinaryLeader: true, signedIntent: true };
  const bindings = { ROOT, readFile, need:(value, cause) => assert.ok(value, cause), consumed, hash, options, join,
    ledger: join(ROOT, 'packages/core/dist/payments/utxo-spend-ledger.js'), cold:false, ordinaryPolicy:{},
    projectOrdinaryLeaderInitializers, projectSyntheticWowInstallation, projectSyntheticWowProducer,
    WOW_INSTALL_POLICY_COMPILED, ordinaryProjections, retainedEntry:undefined };
  const apply = transform({path,source}, bindings), policyPath = join(ROOT,WOW_INSTALL_POLICY_COMPILED), producerPath = join(ROOT,ledgerCompiled);
  const original = await readFile(policyPath,'utf8'), producer = await readFile(producerPath,'utf8');
  const result = await apply(original,policyPath);
  assert.equal(result.code,projectSyntheticWowInstallation(original,WOW_INSTALL_POLICY_COMPILED).source);
  assert.equal((await apply(producer,producerPath)).code,producer);
  const futureProducer=producer.replace(/(WOW_ORDINARY_OPERATION_PRODUCER_ENABLED\s*=\s*)false/,'$1true');
  const futureRead=async(path,encoding)=>path===producerPath?futureProducer:readFile(path,encoding);
  const applyFuture=transform({path,source},{...bindings,readFile:futureRead});
  assert.equal((await applyFuture(futureProducer,producerPath)).code,producer);
  const applyCold = transform({path,source}, { ...bindings, cold:true });
  assert.equal((await applyCold(original,policyPath)).code,result.code);
  assert.deepEqual(ordinaryProjections.filter(row=>row.path===policyPath).map(row=>row.cold),[false,true]);
  const bundle = await viteBuild({configFile:false,root:ROOT,publicDir:false,logLevel:'silent',
    plugins:[{name:'actual-ready-policy',enforce:'pre',transform:apply}],
    build:{write:false,minify:false,rollupOptions:{input:policyPath,preserveEntrySignatures:'strict'}}});
  const files=Array.isArray(bundle)?bundle.flatMap(row=>row.output):bundle.output;
  assert.ok(files.some(row=>row.type==='chunk'&&/WOW_SPEND_LEDGER_INSTALLATION_ENABLED\s*=\s*true/.test(row.code)));
  assert.match(original,/WOW_SPEND_LEDGER_INSTALLATION_ENABLED\s*=\s*false/);
  for(const future of [false,true]) {
    const fixtureBundle = await viteBuild({configFile:false,root:ROOT,publicDir:false,logLevel:'silent',
      esbuild:{jsx:'automatic',jsxImportSource:'preact'}, resolve:{alias:{'@smirk/ui':join(ROOT,'packages/ui/src/index.ts')}},
      plugins:[{name:'inert-actual-ready-owner',enforce:'pre',transform(source,id){
        if(id===producerPath&&future)return applyFuture(futureProducer,id);
        return id===policyPath||id===producerPath?apply(source,id):null;
      }}],
      build:{write:false,minify:false,rollupOptions:{input:join(ROOT,'packages/e2e/fixtures/native-ready-backup.ts'),
        external:[/^@smirk\/internal\//],preserveEntrySignatures:'strict'}}});
    const chunks=(Array.isArray(fixtureBundle)?fixtureBundle.flatMap(row=>row.output):fixtureBundle.output).filter(row=>row.type==='chunk');
    const modules=new Set(chunks.flatMap(row=>Object.keys(row.modules)));
    assert.ok(modules.has(policyPath));assert.ok(modules.has(producerPath));
    assert.ok([...modules].filter(path=>path.includes('/packages/core/')).every(path=>path.startsWith(join(ROOT,'packages/core/dist/') )));
    assert.ok(chunks.some(row=>/WOW_SPEND_LEDGER_INSTALLATION_ENABLED\s*=\s*true/.test(row.code)));
    assert.ok(chunks.every(row=>!/WOW_ORDINARY_OPERATION_PRODUCER_ENABLED\s*=\s*true/.test(row.code)));
  }
});

test('actual forward and reverse fixture sources bundle inertly with one Core and the fixed installer projection', async () => {
  for (const [owner, fixture, role] of [
    ['basicswap-native-follower-wallet.mjs','native-follower-wallet.ts','follower'],
    ['basicswap-native-reverse-wallet.mjs','native-reverse-wallet.ts','reverse'],
  ]) {
    const path=join(ROOT,'packages/e2e/scripts',owner), file={path,source:await readFile(path,'utf8')}, projections=[];
    const tree=ts.createSourceFile(path,file.source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS), aliases=[];
    const visit=node=>{if(ts.isPropertyAssignment(node)&&node.name.getText(tree)==='alias')aliases.push(node.initializer);ts.forEachChild(node,visit);};visit(tree);
    assert.equal(aliases.length,1);const alias=new Function('ROOT','join','return ('+aliases[0].getText(tree)+');')(ROOT,join);
    const bindings={ROOT,join,assert,readFile,projections,role,projectFixtureRoleSource,activateFixtureSource,projectSyntheticWowProducer};
    const producer=onLoad(file,'filter:/wow-spend-ledger\\.ts$/',bindings),policy=onLoad(file,'wow-spend-ledger-policy',bindings);
    for(const future of [false,true]) {
    const originalProducer=await readFile(join(ROOT,ledgerSource),'utf8');
    const futureRead=async(path,encoding)=>path===join(ROOT,ledgerSource)?originalProducer.replace(/(WOW_ORDINARY_OPERATION_PRODUCER_ENABLED\s*=\s*)false/,'$1true'):readFile(path,encoding);
    const selectedProducer=future?onLoad(file,'filter:/wow-spend-ledger\\.ts$/',{...bindings,readFile:futureRead}):producer;
    const mapped=await esbuild({entryPoints:[join(ROOT,'packages/e2e/fixtures',fixture)],bundle:true,write:false,format:'esm',platform:'browser',metafile:true,
      jsx:'automatic',jsxImportSource:'preact',alias,external:['@smirk/internal/*'],logLevel:'silent',
      plugins:[{name:'inert-source-closure',setup(builder){
        builder.onResolve({filter:/core\/dist\/.+\.js$/},args=>{const path=resolve(dirname(args.importer),args.path);assert.ok(path.startsWith(join(ROOT,'packages/core/dist/')));return {path:path.replace('/core/dist/','/core/src/').replace(/\.js$/,'.ts')};});
        builder.onLoad({filter:/wow-spend-ledger\.ts$/},selectedProducer);
        builder.onLoad({filter:/wow-spend-ledger-policy\.ts$/},policy);
      }}]});
    const paths=Object.keys(mapped.metafile.inputs).map(path=>resolve(ROOT,path));
    assert.ok(paths.includes(join(ROOT,ledgerSource)));assert.ok(paths.includes(join(ROOT,WOW_INSTALL_POLICY_SOURCE)));
    assert.ok(!paths.some(path=>path.includes('/packages/core/dist/')),'the fixture must retain one Core source identity');
    assert.ok(projections.some(row=>row.name==='WOW_SPEND_LEDGER_INSTALLATION_ENABLED'));
    assert.match(mapped.outputFiles[0].text,/WOW_SPEND_LEDGER_INSTALLATION_ENABLED\s*=\s*true/);
    assert.match(mapped.outputFiles[0].text,/WOW_ORDINARY_OPERATION_PRODUCER_ENABLED\s*=\s*false/);
    }
  }
});
