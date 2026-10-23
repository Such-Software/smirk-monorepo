#!/usr/bin/env bash
# Serialize package writers from jobs sharing this runner user. The caller owns
# the trusted command, including any sudo calls; this wrapper never elevates.
set -euo pipefail

if (( $# == 0 )); then
  echo 'A CI package transaction command is required.' >&2
  exit 64
fi
if ! command -v -- "$1" >/dev/null 2>&1; then
  echo 'The CI package transaction command is unavailable.' >&2
  exit 127
fi
if ! command -v flock >/dev/null 2>&1; then
  echo 'Required package transaction lock tool flock is unavailable.' >&2
  exit 69
fi

apt_cache_root="${XDG_CACHE_HOME:-${HOME:?HOME is required when XDG_CACHE_HOME is unset}/.cache}"
mkdir -p -- "$apt_cache_root/smirk-ci"
exec 9>>"$apt_cache_root/smirk-ci/apt.lock"
if flock -x -w 300 9; then
  # Keep the descriptor open for the entire caller transaction, including gaps
  # between apt update and install. Child status and diagnostics pass through.
  exec "$@"
else
  lock_status=$?
  printf 'CI package transaction lock was not acquired (flock exit %s).\n' "$lock_status" >&2
  exit "$lock_status"
fi
