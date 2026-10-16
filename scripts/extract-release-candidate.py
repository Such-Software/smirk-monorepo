#!/usr/bin/env python3
"""Extract a workflow candidate without links, traversal, or special files."""
import pathlib
import shutil
import struct
import sys
import tarfile
import zipfile


def is_appledouble(path):
    size = path.stat().st_size
    with path.open('rb') as reader:
        header = reader.read(26)
        if len(header) != 26 or header[:8] != b'\x00\x05\x16\x07\x00\x02\x00\x00':
            return False
        count = struct.unpack('>H', header[24:26])[0]
        table_end = 26 + count * 12
        if table_end > size:
            return False
        table = reader.read(count * 12)
        if len(table) != count * 12:
            return False
        entries = struct.iter_unpack('>III', table)
        return all(offset >= table_end and offset + length <= size for _, offset, length in entries)


def destination(root, name):
    relative = pathlib.PurePosixPath(name)
    if relative.is_absolute() or '..' in relative.parts or '\\' in name:
        raise ValueError('Archive contains an unsafe path')
    target = root.joinpath(*relative.parts)
    if target.exists():
        raise ValueError('Archive contains duplicate paths')
    target.parent.mkdir(parents=True, exist_ok=True)
    return target


def extract(archive, root):
    root.mkdir(parents=True)
    total = 0
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as source:
            for item in source.infolist():
                if item.is_dir():
                    continue
                mode = (item.external_attr >> 16) & 0o170000
                if mode not in (0, 0o100000):
                    raise ValueError('Archive contains a link or special file')
                total += item.file_size
                if total > 8 * 1024 ** 3:
                    raise ValueError('Archive exceeds candidate size limit')
                with source.open(item) as reader, destination(root, item.filename).open('xb') as writer:
                    shutil.copyfileobj(reader, writer)
    else:
        with tarfile.open(archive, 'r:gz') as source:
            for item in source:
                if item.isdir():
                    continue
                if not item.isfile():
                    raise ValueError('Archive contains a link or special file')
                total += item.size
                if total > 8 * 1024 ** 3:
                    raise ValueError('Archive exceeds candidate size limit')
                reader = source.extractfile(item)
                if reader is None:
                    raise ValueError('Archive member cannot be read')
                with reader, destination(root, item.name).open('xb') as writer:
                    shutil.copyfileobj(reader, writer)

    # macOS tar can add AppleDouble sidecars after provenance was recorded.
    # Discard only recognized metadata, after all archive safety checks. Keep
    # other ._* files so the provenance verifier still rejects unknown payloads.
    for sidecar in root.rglob('._*'):
        if sidecar.is_file() and is_appledouble(sidecar):
            sidecar.unlink()


if __name__ == '__main__':
    try:
        extract(pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]))
    except (OSError, ValueError, tarfile.TarError, zipfile.BadZipFile) as failure:
        sys.exit(f'Candidate extraction refused: {failure}')
