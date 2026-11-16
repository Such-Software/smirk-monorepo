#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectBuildIdentity } from './release-admission.mjs';
import {assertPublicNativeProvenance,checkPublicNativeArchive,publicNativeEnvironment,provenanceNativeTuple,selectedPublicNativeTuple} from './check-public-native-product.mjs';

const platforms = ['extension', 'macos', 'linux', 'windows'];
const commitPattern = /^[a-f0-9]{40}$/;
const versionPattern = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;
const fail = (message) => { throw new Error(message); };
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const receiptName = (platform, version) => `RELEASE-PROVENANCE-${platform}-v${version}.json`;

function requiredArtifacts(platform, version) {
  switch (platform) {
    case 'extension': return ['chrome', 'firefox', 'source'].map((target) => ({
      label: `${target} extension archive`,
      matches: (name) => name === `smirk-wallet-${target}-v${version}.zip`,
    }));
    case 'macos': return [
      { label: 'macOS disk image', matches: (name) => name.endsWith('.dmg') },
      { label: 'macOS updater archive', matches: (name) => name.endsWith('.app.tar.gz') },
    ];
    case 'linux': return [
      { label: 'Linux AppImage', matches: (name) => name.endsWith('.AppImage') },
      { label: 'Linux Debian package', matches: (name) => name.endsWith('.deb') },
    ];
    case 'windows': return [
      { label: 'Windows signed installer', matches: (name) => name.endsWith('-setup.exe') },
      { label: 'Windows signed portable', matches: (name) => name.endsWith('-portable.exe') },
      { label: 'Windows unsigned installer', matches: (name) => name.endsWith('-setup-unsigned.exe') },
      { label: 'Windows unsigned portable', matches: (name) => name.endsWith('-portable-unsigned.exe') },
    ];
    default: return fail(`unsupported release platform: ${platform}`);
  }
}

function artifact(name) {
  return /^PUBLIC-NATIVE-PROVENANCE(?:-(?:chrome|firefox))?\.json$/.test(name) || /(?:\.zip|\.dmg|\.app\.tar\.gz|\.AppImage|\.deb|\.rpm|\.msi|\.exe)(?:\.sig)?$/.test(name)
    || /^TOOLCHAIN-v[^/]+\.txt$/.test(name);
}

function filesIn(directory) {
  return readdirSync(directory).filter((name) => artifact(name)).sort();
}

function assertRequired(names, platform, version) {
  const wanted=platform==='extension'?['chrome','firefox'].map(variant=>`PUBLIC-NATIVE-PROVENANCE-${variant}.json`):['PUBLIC-NATIVE-PROVENANCE.json'];
  for(const name of wanted)if(!names.includes(name))fail('public native product provenance is missing');
  for(const name of names.filter(name=>name.startsWith('PUBLIC-NATIVE-PROVENANCE')))if(!wanted.includes(name))fail('public provenance belongs to another platform/variant');
  for (const requirement of requiredArtifacts(platform, version)) {
    const hits = names.filter(requirement.matches);
    if (hits.length !== 1) fail(`${requirement.label}: expected one artifact, found ${hits.length}`);
  }
  if (platform === 'extension' && !names.includes(`TOOLCHAIN-v${version}.txt`)) {
    fail('extension toolchain provenance is missing');
  }
}

function assertRegularFile(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) fail(`release input is not a regular file: ${basename(path)}`);
}

/** Each extension archive carries its own checked internal provenance. */
function assertPublicArtifacts(directory,platform,version,buildCommit,nativeTuple) {
 const variants=platform==='extension'?['chrome','firefox']:[null];let selected=nativeTuple;
 for(const variant of variants){
  const name='PUBLIC-NATIVE-PROVENANCE'+(variant?'-'+variant:'')+'.json',path=join(directory,name);
  assertRegularFile(path);const raw=readFileSync(path),expected={buildCommit,nativeTuple:selected};
  const value=assertPublicNativeProvenance(JSON.parse(raw),expected);
  if(variant){
   const archive=join(directory,`smirk-wallet-${variant}-v${version}.zip`);
   if(!existsSync(archive))fail(`${variant} extension archive is missing`);assertRegularFile(archive);
   checkPublicNativeArchive(archive,expected,raw);
  }
  selected??=provenanceNativeTuple(value);
 }
 return selected;
}

/** Record only build output. Signing and the combined checksum list come later. */
export function recordArtifacts(directory, platform, version, sourceCommit, sourceTree, binding, nativeTuple) {
  if (!versionPattern.test(version)) fail('invalid release version');
  if (!commitPattern.test(sourceCommit) || !commitPattern.test(sourceTree)) fail('invalid source identity');
  if (!commitPattern.test(binding?.approvedSourceCommit ?? '') || !commitPattern.test(binding?.ingressBaseCommit ?? '')
      || binding.approvedSourceCommit === sourceCommit || binding.ingressBaseCommit === sourceCommit
      || binding.approvedSourceCommit === binding.ingressBaseCommit) fail('invalid ingress source binding');
  const names = filesIn(directory);
  assertRequired(names, platform, version);
  assertPublicArtifacts(directory,platform,version,sourceCommit,nativeTuple);
  const artifacts = names.map((name) => {
    const path = join(directory, name);
    assertRegularFile(path);
    return { name, sha256: digest(path) };
  });
  const receipt = {
    schema: 'smirk-release-artifacts-v2', version, platform,
    source_commit: sourceCommit, source_tree: sourceTree,
    approved_source_commit: binding.approvedSourceCommit,
    ingress_base_commit: binding.ingressBaseCommit, artifacts,
  };
  writeFileSync(join(directory, receiptName(platform, version)), JSON.stringify(receipt, null, 2) + '\n');
  return receipt;
}

/** Refuse mixed builds, incomplete platforms, changed bytes, or extra artifacts. */
export function verifyArtifacts(directory, version, expectedCommit, expectedBinding, nativeTuple) {
  if (!versionPattern.test(version)) fail('invalid release version');
  if (!commitPattern.test(expectedCommit)) fail('--expect-commit must be a full source commit');
  if(existsSync(join(directory,'native-bundle'))) {
    const transport=selectedPublicNativeTuple(join(directory,'native-bundle'),expectedCommit);
    if(nativeTuple&&JSON.stringify(nativeTuple)!==JSON.stringify(transport))fail('selected native transports differ');
    nativeTuple=transport;
  }
  let sourceTree;
  let approvedSourceCommit;
  let ingressBaseCommit;
  for (const platform of platforms) {
    const platformDir = platform === 'extension' ? directory : join(directory, platform);
    const receiptPath = join(platformDir, receiptName(platform, version));
    if (!existsSync(receiptPath)) fail(`${platform} source provenance is missing; rebuild this release`);
    assertRegularFile(receiptPath);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    if (receipt.schema !== 'smirk-release-artifacts-v2' || receipt.platform !== platform || receipt.version !== version) {
      fail(`${platform} provenance does not describe the requested release`);
    }
    if (receipt.source_commit !== expectedCommit || !commitPattern.test(receipt.source_tree)) {
      fail(`${platform} provenance does not match the expected source commit`);
    }
    sourceTree ??= receipt.source_tree;
    if (receipt.source_tree !== sourceTree) fail(`${platform} source tree differs from the other platforms`);
    if (!commitPattern.test(receipt.approved_source_commit ?? '') || !commitPattern.test(receipt.ingress_base_commit ?? '')
        || receipt.approved_source_commit === expectedCommit || receipt.ingress_base_commit === expectedCommit
        || receipt.approved_source_commit === receipt.ingress_base_commit) fail(`${platform} ingress source binding is invalid`);
    approvedSourceCommit ??= receipt.approved_source_commit;
    ingressBaseCommit ??= receipt.ingress_base_commit;
    if (receipt.approved_source_commit !== approvedSourceCommit || receipt.ingress_base_commit !== ingressBaseCommit) {
      fail(`${platform} ingress source binding differs from the other platforms`);
    }
    if (expectedBinding && (receipt.approved_source_commit !== expectedBinding.approvedSourceCommit
        || receipt.ingress_base_commit !== expectedBinding.ingressBaseCommit || receipt.source_tree !== expectedBinding.sourceTree)) {
      fail(`${platform} ingress source binding differs from the verified workflow commit`);
    }
    if (!Array.isArray(receipt.artifacts)) fail(`${platform} artifact evidence is missing`);
    nativeTuple=assertPublicArtifacts(platformDir,platform,version,expectedCommit,nativeTuple);
    const recorded = new Set();
    for (const entry of receipt.artifacts) {
      if (!entry || typeof entry.name !== 'string' || entry.name !== basename(entry.name)
          || entry.name.includes('\\') || !artifact(entry.name) || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
        fail(`${platform} has an invalid artifact evidence entry`);
      }
      // The updater packager normalizes spaces before the public upload.
      const candidates = [...new Set([entry.name, entry.name.replaceAll(' ', '.')])]
        .filter((name) => existsSync(join(platformDir, name)));
      if (candidates.length !== 1) fail(`${platform}: ${entry.name} is missing or ambiguous`);
      const name = candidates[0];
      if (recorded.has(name)) fail(`${platform}: duplicate artifact evidence for ${name}`);
      recorded.add(name);
      const path = join(platformDir, name);
      assertRegularFile(path);
      if (digest(path) !== entry.sha256) fail(`${platform}: artifact digest differs for ${name}`);
    }
    assertRequired([...recorded], platform, version);
    for (const name of filesIn(platformDir)) {
      if (!recorded.has(name)) fail(`${platform}: unrecorded artifact ${name}`);
    }
    if (platform === 'extension') {
      const toolchain = readFileSync(join(platformDir, `TOOLCHAIN-v${version}.txt`), 'utf8');
      if (!toolchain.split('\n').includes(`# commit: ${expectedCommit}`)) {
        fail('extension toolchain record belongs to a different source commit');
      }
    }
  }
  return { sourceCommit: expectedCommit, sourceTree, approvedSourceCommit, ingressBaseCommit };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, ...args] = process.argv.slice(2);
    const options = {};
    while (args.length) {
      const key = args.shift();
      if (!['--dir', '--platform', '--version', '--expect-commit'].includes(key) || !args[0]) fail(`invalid argument: ${key}`);
      options[key] = args.shift();
    }
    const directory = resolve(options['--dir'] ?? fail('--dir is required'));
    const version = options['--version'] ?? fail('--version is required');
    if (command === 'record') {
      const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
      const git = (...argv) => execFileSync('git', ['-C', root, ...argv], { encoding: 'utf8' }).trim();
      // Name what changed: a refusal reports its cause, not a category.
      const dirty = git('status', '--porcelain', '--', ':!packages/extension/releases');
      if (dirty) fail(`release source is dirty: ${dirty.split('\n').slice(0, 8).map((line) => line.replace(/^\s*\S+\s+/, '')).join(', ')}`);
      const binding = inspectBuildIdentity(root, git('rev-parse', 'HEAD'));
      const receipt = recordArtifacts(directory, options['--platform'], version, binding.sourceCommit, binding.sourceTree, binding, publicNativeEnvironment(root).nativeTuple);
      console.log(`Recorded ${receipt.platform} artifact evidence at source ${receipt.source_commit}`);
    } else if (command === 'verify') {
      const result = verifyArtifacts(directory, version, options['--expect-commit']);
      console.log(`Verified all release artifacts at source ${result.sourceCommit}`);
    } else {
      fail('use record or verify');
    }
  } catch (error) {
    console.error(`release-artifacts: ${error.message}`);
    process.exitCode = 1;
  }
}
