#!/bin/bash
set -euo pipefail
if [[ $# != 1 || ! -f "$1" ]]; then
    echo 'Run bash build.sh /path/to/submitted-firefox.zip (or the matching XPI).' >&2
    exit 1
fi
reference="$(realpath "$1")"
cd "$(dirname "$0")"
command -v docker >/dev/null || { echo 'Install Docker as described in README.md.' >&2; exit 1; }
mkdir -p output
[[ ! -e output/firefox.zip ]] || { echo 'Use a fresh directory for each rebuild.' >&2; exit 1; }
work=$(mktemp -d)
container=
cleanup() {
    if [[ -n "$container" ]]; then docker rm "$container" >/dev/null; fi
    rm -f "$work/image"
    rmdir "$work"
}
trap cleanup EXIT
docker build --iidfile "$work/image" .
container=$(docker create --network none -i "$(cat "$work/image")")
docker start -ai "$container" < "$reference"
[[ "$(docker inspect -f '{{.State.ExitCode}}' "$container")" == 0 ]] || { echo 'Rebuild failed.' >&2; exit 1; }
docker cp "$container:/opt/smirk-review/firefox.zip" output/firefox.zip
sha256sum output/firefox.zip
