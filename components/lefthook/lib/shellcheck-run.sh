# shellcheck shell=sh

DEFAULT_SHELLCHECK_JOBS=4

shellcheck_resolve_rcfile() {
  if [ -f .shellcheckrc ] || [ -f shellcheckrc ]; then
    printf ''
  else
    printf '%s/.shellcheckrc' "$1"
  fi
}

shellcheck_worker_count() {
  jobs=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || printf '%s\n' "$DEFAULT_SHELLCHECK_JOBS")
  case "$jobs" in
    '' | *[!0-9]* | 0) jobs=$DEFAULT_SHELLCHECK_JOBS ;;
    *) ;;
  esac
  printf '%s' "$jobs"
}

shellcheck_run_parallel() {
  rcfile=$1
  jobs=$(shellcheck_worker_count)
  set -- -x -f gcc
  if [ -n "$rcfile" ]; then
    set -- "$@" --rcfile "$rcfile"
  fi
  set -- "$@" --
  xargs -0 -P "$jobs" -n 1 sh -c '
    shellcheck --extended-analysis=false "$@" >/dev/null 2>&1 || exec shellcheck "$@"
  ' sh "$@"
}
