"""Rebuild the Firefox frontend from the two locally compiled WASM modules."""
import datetime
import hashlib
import json
import os
import re
from zipfile import ZipFile
from pathlib import Path
import subprocess
import sys


def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def require(value, why):
    if not value:
        raise SystemExit(why)


def load(name):
    return json.loads((kit / name).read_bytes())


def verify(expected, root, exact=False):
    if exact:
        actual = {p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file()}
        require(actual == set(expected), f'File list differs: {sorted(actual ^ set(expected))}')
    for name, digest in expected.items():
        require(sha(root / name) == digest, f'Content differs: {name}')


kit = Path(__file__).resolve().parent
root = kit / 'source'
os.chdir(root)
inputs = load('inputs.json')
if sys.argv[1:] == ['check']:
    verify(inputs, root, exact=True)
    print('Verified source inventory.')
    sys.exit(0)
verify(inputs, root)
info = load('release.json')
commit = info['commit']
date = datetime.datetime(*info['stamp'], tzinfo=datetime.timezone.utc)
meta = info['native']
product = root / 'target/product'
wallet = root / 'crates/smirk-wasm/pkg'
manifest = kit / 'source-manifest.json'
for file, key in [(manifest, 'sourceManifestSha256'), (product / 'swap_core.js', 'moduleSha256'),
                  (product / 'swap_core_bg.wasm', 'wasmSha256'), (wallet / 'smirk_wasm.js', 'walletJavascriptSha256'),
                  (wallet / 'smirk_wasm_bg.wasm', 'walletWasmSha256')]:
    require(sha(file) == meta[key], f'Check compiler and target. Mismatch in {file.name}')
print('Both compiled WASM files and both JS bindings match the release.', flush=True)

# The plugin checks the local files, paths and inventory. The release runner's
# absolute paths are not distributed. Bind this run to a local evidence file.
proof = kit / 'release.json'
admission = root / 'target/reviewer.json'
admission.write_text(json.dumps(dict(
    schema=1, selector=meta['selector'], bindingsVersion=meta['bindingsVersion'],
    buildSourceCommit=commit, directory=str(product),
    moduleSha256=meta['moduleSha256'], wasmSha256=meta['wasmSha256'],
    sourceManifest=dict(path=str(manifest), sha256=sha(manifest)),
    qualification=dict(path=str(proof), sha256=sha(proof)))))
os.environ.update(SMIRK_PUBLIC_RELEASE='1', SMIRK_NATIVE_SWAP_ADMISSION=str(admission),
                  SMIRK_NATIVE_SWAP_ADMISSION_SHA256=sha(admission), TZ='UTC')
# git ls-files --others inventories the Rust tree. No Git history or remote.
subprocess.run(['git', 'init', '-q'], check=True)
# Smirk calls Trocador directly. Vite needs the same distributed affiliate
# identifier, which is intentionally absent from source control. Read only
# one inert identifier from the submitted popup after matching its digest.
# Never evaluate the reference file, copy code or print the value.
with ZipFile(sys.argv[1]) as submitted:
    popup = submitted.read('popup.js')
require(hashlib.sha256(popup).hexdigest() == load('outputs.json')['popup.js'],
        'Please supply the matching submitted version.')
fields = list(re.finditer(rb'apiKey:([A-Za-z_$][\w$]{0,4}),webhookUrl:', popup))
require(len(fields) == 1, 'Unexpected provider configuration')
field = fields[0]
values = re.findall(rb'(?<![\w$])' + re.escape(field[1]) + rb'="([a-zA-Z0-9_-]{8,128})"',
                    popup[field.start()-1024:field.start()])
require(len(values) == 1, 'Expected one public affiliate identifier')
os.environ['VITE_TROCADOR_API_KEY'] = values[0].decode('ascii')
del popup, values, fields, field

ext = root / 'packages/extension'
plugin = ext / 'native-swap-product-plugin.ts'
config = ext / 'vite.config.ts'
original = {file: file.read_text() for file in [plugin, config]}


def replace(text, anchor, value):
    require(text.count(anchor) == 1, 'Unexpected build configuration. Review metadata inputs.')
    return text.replace(anchor, value)


# Only the two build-time metadata readers differ from a release checkout.
# The ZIP has neither .git nor the release runner's absolute admission path.
# Keep the published stamps in the output after verifying the local inputs.
try:
    a = original[config]
    start = a.index("  let commit = 'unknown';")
    end = a.index('  const version = JSON.parse(', start)
    config.write_text(a[:start] + f"  const commit = '{commit[:7]}', date = '{date.date()}';\n" + a[end:])
    b = replace(original[plugin], 'clientSource = captureNativeClientSource(ROOT);',
                f"clientSource = {{sourceCommit40:'{commit}', check() {{ admitted!.check(); }} }};")
    b = replace(b, 'admissionSha256: expected,', f"admissionSha256: '{meta['admissionSha256']}',")
    b = replace(b, 'qualificationSha256: qualification.sha256,',
                f"qualificationSha256: '{meta['qualificationSha256']}',")
    plugin.write_text(b)
    subprocess.run(['node', 'scripts/build-workspaces.mjs', 'firefox'], check=True)
finally:
    for file, text in original.items():
        file.write_text(text)
verify(inputs, root)
dist = ext / 'dist'
verify(load('outputs.json'), dist, exact=True)
print('Every unpacked Firefox file matches.', flush=True)
out = kit / 'firefox.zip'
require(not out.exists(), 'Start in a clean directory without firefox.zip')
for file in [dist, *dist.rglob('*')]:
    if file.is_file():
        file.chmod(0o600 if file.relative_to(dist).as_posix() in
                   ('wasm/smirk_wasm.js', 'wasm/smirk_wasm_bg.wasm') else 0o644)
    os.utime(file, (date.timestamp(), date.timestamp()))
paths = sorted('./' + f.relative_to(dist).as_posix() for f in dist.rglob('*'))
subprocess.run(['zip', '-q', '-X', str(out), '-@'], cwd=dist, check=True,
               input=('\n'.join(paths) + '\n').encode())
require(sha(out) == info['zipSha256'], 'All file contents match. Check ZIP version, modes and timestamps.')
print('Verified Firefox ZIP', sha(out))
