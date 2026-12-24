# shellcheck shell=sh

require_repository_root() {
  subfolder=$(git rev-parse --show-prefix) || exit 1
  [ -n "$subfolder" ] || return 0
  echo "$1: started in $subfolder, not in the repository root, so nothing was checked. Fix: run it in $(git rev-parse --show-toplevel), with each path relative to that folder. Not a fix: $2 in $subfolder." >&2
  exit 1
}
