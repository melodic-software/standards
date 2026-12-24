# shellcheck shell=bash

isolate_git() {
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG CLAUDECODE AI_AGENT
  unset GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT "${!GIT_CONFIG_KEY_@}" "${!GIT_CONFIG_VALUE_@}"
  WORK="$(mktemp -d)" || exit 2
  trap 'rm -rf "$WORK"' EXIT
  export GIT_CONFIG_GLOBAL="$WORK/no-global" GIT_CONFIG_NOSYSTEM=1
}

pick_posix_sh() {
  if SH="$(command -v dash)"; then
    echo "running the hook under $SH"
  else
    SH="sh"
    echo "note: dash is not on PATH, so the hook runs under sh"
  fi
}

PASS=0
FAIL=0
expect() {
  if [[ "$2" == "$3" ]]; then
    echo "ok: $1"
    PASS=$((PASS + 1))
  else
    echo "FAIL: $1: want [$2] got [$3]" >&2
    FAIL=$((FAIL + 1))
  fi
}

spoil_part() {
  rm "$2"
  [[ "$1" == missing ]] || : >"$2"
}

RESTORE_FIX='restore it from Git or run the sync that writes it; for an installed or fetched hook, repeat the install with --force (lefthook install --force for a folder in lefthook-remotes)'
RESTORE_FIX_WITH_PLUGIN="$RESTORE_FIX; for an installed plugin, uninstall that plugin and install it again"
states_restore_fix() {
  local fix="${4:-$RESTORE_FIX_WITH_PLUGIN}"
  [[ "$1" == *"$2 is missing or empty in $3, "*"Fix: $fix. Not a fix: "*" or writing the file by hand."* ]] && echo yes || echo no
}

says() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }

TIMEFORMAT='%3U %3S'
read_cpu_ms() {
  local user system
  read -r user system <"$1"
  echo "$((10#${user//[.,]/} + 10#${system//[.,]/}))"
}
