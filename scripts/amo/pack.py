"""Make a source-only Firefox reviewer kit from a verified release staging area."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from zipfile import ZipFile, ZIP_DEFLATED


def sha(data):
    return hashlib.sha256(data).hexdigest()


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def inventory(archive):
    items = {}
    for entry in archive.infolist():
        if entry.is_dir():
            continue
        name = entry.filename
        require(name not in items and not name.startswith('/') and '..' not in name.split('/')
                and '\\' not in name and '\n' not in name, 'Unexpected archive member')
        items[name] = sha(archive.read(entry))
    return items


def pack(stage, version, output):
    release = json.loads((stage / f'RELEASE-PROVENANCE-extension-v{version}.json').read_bytes())
    commit = release['source_commit']
    require(re.fullmatch('[0-9a-f]{40}', commit) and release['version'] == version, 'Invalid release')
    artifacts = {a['name']: a['sha256'] for a in release['artifacts']}
    source = stage / f'smirk-wallet-source-v{version}.zip'
    firefox = stage / f'smirk-wallet-firefox-v{version}.zip'
    for item in [source, firefox]:
        require(sha(item.read_bytes()) == artifacts.get(item.name), 'Release hash mismatch for ' + item.name)
    with ZipFile(source) as src, ZipFile(firefox) as ext:
        require(src.comment == commit.encode(), 'Source archive commit mismatch')
        inputs, outputs = inventory(src), inventory(ext)
        require(json.loads(ext.read('manifest.json'))['version'] == version, 'Manifest mismatch')
        native = json.loads(ext.read('native-swap/provenance.json'))
        require(native['buildSourceCommit'] == native['clientSourceCommit40'] == commit
                and native['publicRelease'] is True, 'Native source mismatch')
        manifest = (stage / 'native-bundle/original/source-manifest.json').read_bytes()
        require(sha(manifest) == native['sourceManifestSha256'], 'Native inventory mismatch')
        for row in json.loads(manifest):
            require(inputs.get(row['path']) == row['sha256'], 'Missing native input ' + row['path'])
        dates = {e.date_time for e in ext.infolist()}
        require(len(dates) == 1, 'Nonuniform release time')
        stamp, = dates
        info = dict(commit=commit, stamp=stamp, zipSha256=artifacts[firefox.name],
                    native={k: native[k] for k in ('selector', 'bindingsVersion', 'admissionSha256',
                            'qualificationSha256', 'sourceManifestSha256', 'moduleSha256',
                            'wasmSha256', 'walletWasmSha256', 'walletJavascriptSha256')})
        with ZipFile(output, 'x', compression=ZIP_DEFLATED) as kit:
            for name in ['.dockerignore', 'README.md', 'build.sh', 'Dockerfile', 'compile.sh', 'frontend.py']:
                kit.write(Path(__file__).with_name(name), name)
            kit.writestr('release.json', json.dumps(info, indent=2) + '\n')
            kit.writestr('source-manifest.json', manifest)
            kit.writestr('outputs.json', json.dumps(outputs, indent=2) + '\n')
            kit.writestr('inputs.json', json.dumps(inputs, indent=2) + '\n')
            for name in inputs:
                kit.writestr('source/' + name, src.read(name))
    print(output, sha(output.read_bytes()))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', type=Path)
    parser.add_argument('version')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    pack(args.stage, args.version, args.output)
