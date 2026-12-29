#!/usr/bin/env bash
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
# Why: a shell test that commits sources this file, so that it is safe to start on its own.
[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0
exec "$@"
