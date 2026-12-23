#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
# shellcheck source=../../components/lefthook/lib/shell-files.sh
. "$standards_root/components/lefthook/lib/shell-files.sh" || exit 1
for f in "$@"; do
  shift
  if is_shell_file "$f"; then set -- "$@" "$f"; fi
done
[ "$#" -gt 0 ] || exit 0
checks_require_tool shellcheck 'https://github.com/koalaman/shellcheck#installing'
BATCH_SIZE=8
DEFAULT_JOBS=4
rcfile=${src%/*}/../../.shellcheckrc
if [ -f .shellcheckrc ] || [ -f shellcheckrc ]; then rcfile=; fi

run_parallel_shellcheck() {
  jobs=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || printf '%s\n' "$DEFAULT_JOBS")
  case "$jobs" in
    '' | *[!0-9]* | 0) jobs=$DEFAULT_JOBS ;;
    *) ;;
  esac
  xargs -0 -P "$jobs" -n "$BATCH_SIZE" shellcheck -x -f gcc ${rcfile:+--rcfile "$rcfile"} --
}

if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
  tmp=$(mktemp) || exit 1
  trap 'rm -f -- "$tmp"' EXIT HUP INT TERM
  git diff --cached --name-only -z --diff-filter=ACMR MERGE_HEAD -- "$@" >"$tmp" || exit "$?"
  [ -s "$tmp" ] || exit 0
  run_parallel_shellcheck <"$tmp"
  exit "$?"
fi
if [ "$#" -gt "$BATCH_SIZE" ]; then
  printf '%s\0' "$@" | run_parallel_shellcheck
  exit "$?"
fi
exec shellcheck -x -f gcc ${rcfile:+--rcfile "$rcfile"} -- "$@"
