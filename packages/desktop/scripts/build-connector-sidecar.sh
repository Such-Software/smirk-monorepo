#!/usr/bin/env bash
# Backward-compatible entry point. The Node implementation also runs on Windows.
set -euo pipefail
exec node "$(dirname "$0")/build-connector-sidecar.mjs" "$@"
