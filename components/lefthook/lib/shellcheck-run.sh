# shellcheck shell=sh

DEFAULT_SHELLCHECK_JOBS=4
SHELLCHECK_SOURCES_HOOK=.lefthook/shellcheck-sources.sh

shellcheck_resolve_rcfile() {
  if [ -f .shellcheckrc ] || [ -f shellcheckrc ]; then
    printf ''
  else
    printf '%s/.shellcheckrc' "$1"
  fi
}

shellcheck_prepare_sources() {
  caller_name=$1
  shift
  SHELLCHECK_SOURCE_TREE=
  [ -f "$SHELLCHECK_SOURCES_HOOK" ] || return 0
  SHELLCHECK_SOURCE_TREE=$(mktemp -d) || return 1
  if ! sh "$SHELLCHECK_SOURCES_HOOK" "$SHELLCHECK_SOURCE_TREE" "$@"; then
    printf '%s: %s failed, so no script was checked. Fix: correct the error above. Not a fix: deleting that file.\n' \
      "$caller_name" "$SHELLCHECK_SOURCES_HOOK" >&2
    rm -rf -- "$SHELLCHECK_SOURCE_TREE"
    SHELLCHECK_SOURCE_TREE=
    return 1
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
  mode=$1
  rcfile=$2
  source_tree=$3
  jobs=$(shellcheck_worker_count)
  set -- -x -f gcc
  if [ -n "$rcfile" ]; then
    set -- "$@" --rcfile "$rcfile"
  fi
  set -- "$@" --
  SOURCE_TREE=$source_tree SHELLCHECK_MODE=$mode xargs -0 -P "$jobs" -n 1 sh -c '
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
    if [ "$SHELLCHECK_MODE" = full ]; then
      exec shellcheck "$@"
    fi
    shellcheck --extended-analysis=false "$@" >/dev/null 2>&1 || exec shellcheck "$@"
  ' sh "$@"
}
