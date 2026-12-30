#!/usr/bin/env bash
HOLDERS_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

holders_live_targets_z() {
  perl "$HOLDERS_LIB_DIR/worktree-live-targets.pl" "$1" "$2"
}

holders_proc_targets_z() {
  if [[ "$1" == /proc ]] && command -v perl >/dev/null 2>&1; then
    holders_live_targets_z "$1" all
    return
  fi
  (
    shopt -s nullglob
    local p
    for p in "$1"/[0-9]*; do
      [[ -L "$p/cwd" && (! -d "$p/fd" || (-r "$p/fd" && -x "$p/fd")) ]] || exit 1
    done
    local -a entries=("$1"/[0-9]*/cwd "$1"/[0-9]*/fd/*)
    ((${#entries[@]} > 0)) || exit 1
    if $2; then
      find "${entries[@]}" -maxdepth 0 -type l -printf '%l\0' 2>/dev/null
    else
      local e link_target
      for e in "${entries[@]}"; do
        link_target="$(readlink -- "$e" 2>/dev/null)" || exit 1
        printf '%s\0' "$link_target"
      done
    fi
  )
}

holders_proc_snapshot() {
  local list rc=0
  HOLDER_TARGETS=()
  list="$(mktemp)" || return 2
  holders_proc_targets_z "$1" "$2" >"$list" || rc=2
  mapfile -d '' -t HOLDER_TARGETS <"$list" || rc=2
  rm -f "$list"
  ((rc == 0 && ${#HOLDER_TARGETS[@]} > 0)) || return 2
}

holders_proc_hold() {
  local target
  holders_proc_snapshot "$2" "$3" || return 2
  for target in "${HOLDER_TARGETS[@]}"; do
    [[ "$target" == "$1" || "$target" == "$1"/* ]] && return 0
  done
  return 1
}

HOLDERS_WIN_QUERY='$ErrorActionPreference = "Stop"; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process | ForEach-Object { $_.ExecutablePath; $_.CommandLine }; Get-Process | ForEach-Object { try { $_.Modules.FileName } catch { } } | Sort-Object -Unique'

holders_win_listing() {
  local line listing
  listing="$("$@" powershell.exe -NoProfile -NonInteractive -Command "$HOLDERS_WIN_QUERY" 2>/dev/null)" || return 1
  # Why: Git Bash blocks for ever on a here-string of 65536 bytes, a usual size for this listing.
  printf '%s\n' "$listing" | while IFS= read -r line; do
    line="${line%$'\r'}"
    [[ -n "$line" ]] || continue
    line="${line,,}"
    printf '%s\n' "${line//\//\\}"
  done
}

holders_win_required() {
  local listing
  if listing="$(holders_win_listing with_timeout 120)" && [[ -n "$listing" ]]; then
    printf '%s\n' "$listing"
    return
  fi
  printf '%s: refusing to run under Windows bash (%s): the Windows process query read no process, so it cannot see native Windows processes and a worktree in use could be removed\n' \
    "$1" "$(uname -s)" >&2
  return 3
}

holders_win_names() {
  local w
  w="$(cygpath -m -l -- "$2" 2>/dev/null)" || return 0
  w="${w,,}"
  w="${w//\//\\}"
  [[ "$1"$'\n' == *"$w"[\\\"\'\ $'\n']* ]]
}
