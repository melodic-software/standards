#!/usr/bin/env bash
set -uo pipefail

folder="${1:?usage: install-git-hook-tools.sh <new folder>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$folder"
folder="$(cd "$folder" && pwd)"
uv venv --quiet --seed "$folder/python" || exit 1
PATH="$folder/python/bin:$PATH"

# shellcheck source=/dev/null # following setup.sh marks the lines below unreachable (SC2317)
MELODIC_SETUP_LIBONLY=1 source "$here/setup.sh"
LOG="$folder/setup.log" DEGRADED_EVENTS="$folder/missing-tools" HOOK_BIN_DIR="$folder/python/bin"
export SETUP_LOG="$LOG" HOOK_NPM_DIR="$folder/npm" HOOK_PYTHON_DIR="$folder/python-tools" UV_TOOL_DIR="$folder/uv-tools"
# Why: a CI user cannot replace a copy that the runner image has in /usr/bin.
replaceable_bin_dir() { printf '%s\n' "$HOOK_BIN_DIR"; }
run_apt() { sudo apt-get "$@"; }

: >"$DEGRADED_EVENTS"
install_ci_release_tools &
install_registry_hook_tools &
install_apt_hook_tools &
install_pinned_gh_extensions melodic-software/gh-preflight
wait

if [[ -s "$DEGRADED_EVENTS" ]]; then
  cat "$LOG" "$DEGRADED_EVENTS" >&2
  exit 1
fi
[[ -z "${GITHUB_PATH:-}" ]] || printf '%s\n' "$HOOK_BIN_DIR" >>"$GITHUB_PATH"
