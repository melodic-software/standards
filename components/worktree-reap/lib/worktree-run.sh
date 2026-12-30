# shellcheck shell=bash

worktree_harden_git() {
  local setting i=0
  USER_SSH_COMMAND="$(git config --global --includes --get core.sshCommand 2>/dev/null || git config --system --includes --get core.sshCommand 2>/dev/null || printf ssh)"
  export GIT_NO_LAZY_FETCH=1 GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never
  for setting in \
    core.fsmonitor=false \
    core.hooksPath=/dev/null \
    core.sshCommand="$USER_SSH_COMMAND" \
    protocol.allow=never \
    protocol.file.allow=always \
    protocol.https.allow=always \
    protocol.ssh.allow=always \
    protocol.ext.allow=never \
    core.gitProxy= \
    remote.origin.uploadpack=git-upload-pack \
    "$@"; do
    export "GIT_CONFIG_KEY_$i=${setting%%=*}" "GIT_CONFIG_VALUE_$i=${setting#*=}"
    i=$((i + 1))
  done
  export GIT_CONFIG_COUNT="$i"
}

worktree_on_windows() {
  case "$(uname -s 2>/dev/null || true)" in
    MINGW* | MSYS* | CYGWIN*) return 0 ;;
    *) return 1 ;;
  esac
}

worktree_has_realpath() { realpath -e / >/dev/null 2>&1; }

worktree_has_find_printf() { find / -maxdepth 0 -printf '' >/dev/null 2>&1; }

if ! worktree_on_windows && worktree_has_realpath; then
  canon_dir() { realpath -e -- "$1" 2>/dev/null; }
else
  canon_dir() { [[ -d "$1" ]] && (cd -P -- "$1" 2>/dev/null && pwd -P); }
fi

worktree_canon_roots() {
  local -n canon_roots="$1"
  local r resolved
  local -A seen=()
  shift
  canon_roots=()
  for r; do
    if resolved="$(canon_dir "$r")" && [[ -d "$resolved" ]]; then
      [[ -z "${seen[$resolved]+x}" ]] || continue
      seen["$resolved"]=1
      canon_roots+=("$resolved")
    else
      printf '%s: worktree root %s does not resolve; skipping root\n' "${PROG:-${0##*/}}" "$r"
    fi
  done
}

path_under_any() {
  local p="$1" r
  shift
  for r; do
    [[ "$p" == "$r"/* ]] && return 0
  done
  return 1
}
