# shellcheck shell=sh

: "${standards_root:?set standards_root to the standards checkout before sourcing this file}"

make_scratch() {
  scratch=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$scratch"' EXIT HUP INT TERM
}

select_files_in_scope() {
  checks_require_tool node 'https://nodejs.org/en/download'
  make_scratch
  in_scope=$scratch/in-scope
  node "$standards_root/components/lefthook/lib/static-analysis-scope.mjs" "$@" >"$in_scope" || exit 1
  [ -s "$in_scope" ] || exit 0
}

ignore_user_config() {
  XDG_CONFIG_HOME=$scratch
  export XDG_CONFIG_HOME
}
