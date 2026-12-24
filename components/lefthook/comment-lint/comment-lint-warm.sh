# shellcheck shell=bash

start_warm_judge() {
  coproc python3 "$1" "$2" >"$2/findings" 2>"$2/judge.err"
  warm_input="${COPROC[1]:-}"
  warm_run="$!"
  trap 'finish_warm_judge "$?"' EXIT
}

finish_warm_judge() {
  if [[ -n "$warm_run" ]]; then
    kill "$warm_run" 2>/dev/null
    wait "$warm_run" 2>/dev/null
  fi
  checks_finish "$1" || exit 1
}

ask_warm_judge() {
  local run="$warm_run"
  warm_run=""
  if [[ -n "$warm_input" ]]; then
    trap '' PIPE
    { printf '%s\0' "$@" >&"$warm_input"; } 2>/dev/null
    exec {warm_input}>&-
  fi
  wait "$run"
}
