#!/bin/sh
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
DEFAULT_JOBS=4
rcfile=${src%/*}/../../.shellcheckrc
if [ -f .shellcheckrc ] || [ -f shellcheckrc ]; then rcfile=; fi

tmp=
source_tree=
trap 'rm -rf -- ${tmp:+"$tmp"} ${source_tree:+"$source_tree"}' EXIT HUP INT TERM
write_sources=.lefthook/shellcheck-sources.sh
if [ -f "$write_sources" ]; then
  source_tree=$(mktemp -d) || exit 1
  sh "$write_sources" "$source_tree" "$@" || {
    printf 'standards-lint-shell: %s failed, so no script was checked. Fix: correct the error above. Not a fix: deleting that file.\n' "$write_sources" >&2
    exit 1
  }
fi

run_parallel_shellcheck() {
  jobs=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || printf '%s\n' "$DEFAULT_JOBS")
  case "$jobs" in
    '' | *[!0-9]* | 0) jobs=$DEFAULT_JOBS ;;
    *) ;;
  esac
  SOURCE_TREE=$source_tree xargs -0 -P "$jobs" -n 1 sh -c '
    if [ -n "$SOURCE_TREE" ]; then
      for script do :; done
      mirrored_folder=$SOURCE_TREE/$(dirname -- "$script")
      mkdir -p -- "$mirrored_folder" || exit 1
      set -- -P "$SOURCE_TREE" "$@"
      set -f
      for folder in $(grep -- "^[[:blank:]]*#[[:blank:]]*shellcheck[[:blank:]]" "$script" | grep -o "source-path=SCRIPTDIR/[^[:blank:]]*") .; do
        set -- -P "$mirrored_folder/${folder#source-path=SCRIPTDIR/}" "$@"
      done
    fi
    shellcheck --extended-analysis=false "$@" >/dev/null 2>&1 || exec shellcheck "$@"
  ' sh -x -f gcc ${rcfile:+--rcfile "$rcfile"} --
}

if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
  tmp=$(mktemp) || exit 1
  git diff --cached --name-only -z --diff-filter=ACMR MERGE_HEAD -- "$@" >"$tmp" || exit "$?"
  [ -s "$tmp" ] || exit 0
  run_parallel_shellcheck <"$tmp"
  exit "$?"
fi
printf '%s\0' "$@" | run_parallel_shellcheck
