# shellcheck shell=bash

worktree_lock_fd() {
  if command -v flock >/dev/null 2>&1; then
    flock -n "$1"
  elif command -v perl >/dev/null 2>&1; then
    perl -MFcntl=:flock -e 'open(my $fh, ">&=", $ARGV[0]) or exit 2; flock($fh, LOCK_EX | LOCK_NB) or exit 1' "$1"
  else
    return 1
  fi
}

worktree_claim_guard() {
  local common
  common="$(
    unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_PREFIX GIT_OBJECT_DIRECTORY GIT_CONFIG
    git -C "$1" rev-parse --path-format=absolute --git-common-dir
  )" && [[ -d "$common" ]] || return 1
  worktree_claim_guard_at "$common"
}

worktree_claim_guard_at() {
  local file="$1/worktree-claim.guard"
  [[ -f "$1/HEAD" && -d "$1/objects" ]] || return 1
  [[ ! -L "$file" && (! -e "$file" || -f "$file") ]] || return 1
  exec 8>>"$file" || return 1
  worktree_lock_fd 8
}

worktree_operation_idle() {
  local marker
  for marker in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG rebase-merge rebase-apply sequencer; do
    if [[ -e "$1/$marker" || -L "$1/$marker" ]]; then
      # shellcheck disable=SC2034 # outside-limit: only worktree-remove-gate.sh in claude-code-plugins, which sources its copy of this file, reads it
      WORKTREE_OPERATION="$marker"
      return 1
    fi
  done
  return 0
}

worktree_host_name() {
  local host="${HOSTNAME:-}"
  [[ -n "$host" ]] || host="$(hostname 2>/dev/null || printf 'unknown-host')"
  printf '%s' "$host"
}

worktree_lock_reason() {
  local creator="$1" sid="${2:-}" host utc
  host="$(worktree_host_name)"
  utc="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if [[ -n "$sid" ]]; then
    printf '%s: lane active on %s session %s since %s; unlock when the owning lane is done' \
      "$creator" "$host" "$sid" "$utc"
  else
    printf '%s: lane active on %s since %s; unlock when the owning lane is done' \
      "$creator" "$host" "$utc"
  fi
}

worktree_timestamp_valid() {
  local since="$1" year month day days
  [[ "$since" =~ ^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$ ]] || return 1
  year=$((10#${since:0:4}))
  month=$((10#${since:5:2}))
  day=$((10#${since:8:2}))
  case "$month" in
    2)
      days=28
      ((year % 4 == 0 && (year % 100 != 0 || year % 400 == 0))) && days=29
      ;;
    4 | 6 | 9 | 11) days=30 ;;
    *) days=31 ;;
  esac
  ((year >= 1970 && day <= days))
}

worktree_reason_is_ours() {
  local reason="$1" sid="$2"
  [[ -n "$sid" && "$reason" == *"session ${sid} since"* ]]
}

worktree_reason_lane() {
  local re='lane active on ([^ ]+) session ([A-Za-z0-9._:-]+) since'
  [[ "$1" =~ $re ]] || return 1
  printf '%s %s' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
}

WORKTREE_LIST_Z_GIT_FLOOR="2.36.0"
worktree_list_z_floor_note() {
  printf 'worktree list -z needs git >= %s; installed: %s' \
    "$WORKTREE_LIST_Z_GIT_FLOOR" "$(git --version 2>/dev/null || printf 'git not found')"
}

worktree_facts_parse_z() {
  local file="$1" line path="" head="" branch="" detached=0 bare=no locked="" is_locked=no prunable=no
  WT_FACT_PATH=()
  WT_FACT_HEAD=()
  WT_FACT_BRANCH=()
  WT_FACT_BARE=()
  WT_FACT_LOCKED=()
  WT_FACT_IS_LOCKED=()
  WT_FACT_LINKED=()
  WT_FACT_PRUNABLE=()

  _worktree_facts_flush() {
    [[ -n "$path" ]] || return 0
    [[ "$detached" -eq 1 ]] && branch="(detached)"
    if [[ ${#WT_FACT_PATH[@]} -eq 0 || "$bare" == yes ]]; then
      WT_FACT_LINKED+=("no")
    else
      WT_FACT_LINKED+=("yes")
    fi
    WT_FACT_PATH+=("$path")
    WT_FACT_HEAD+=("$head")
    WT_FACT_BRANCH+=("$branch")
    WT_FACT_BARE+=("$bare")
    WT_FACT_LOCKED+=("$locked")
    WT_FACT_IS_LOCKED+=("$is_locked")
    WT_FACT_PRUNABLE+=("$prunable")
    path="" head="" branch="" detached=0 bare=no locked="" is_locked=no prunable=no
  }

  while IFS= read -r -d '' line || [[ -n "$line" ]]; do
    line="${line//$'\r'/}"
    case "$line" in
      "worktree "*)
        _worktree_facts_flush
        path="${line#worktree }"
        ;;
      "HEAD "*) head="${line#HEAD }" ;;
      "branch "*) branch="${line#branch refs/heads/}" ;;
      "detached") detached=1 ;;
      "bare") bare=yes ;;
      "locked")
        locked=""
        is_locked=yes
        ;;
      "locked "*)
        locked="${line#locked }"
        is_locked=yes
        ;;
      "prunable" | "prunable "*) prunable=yes ;;
      *) ;;
    esac
  done <"$file"
  _worktree_facts_flush
}

run_bounded_pool() {
  local max_jobs="$1" active=0
  shift
  local fn="$1"
  shift
  if ((max_jobs <= 1 || $# <= 1)); then
    local item
    for item in "$@"; do
      "$fn" "$item"
    done
    return 0
  fi
  local item
  for item in "$@"; do
    { "$fn" "$item" || true; } &
    active=$((active + 1))
    if ((active >= max_jobs)); then
      local wrc=0
      wait -n 2>/dev/null || wrc=$?
      if ((wrc == 127 || wrc == 2)); then
        wait
        active=0
      else
        active=$((active - 1))
      fi
    fi
  done
  wait
}

worktree_fact_row() {
  local -a cols=()
  local field
  for field in "$@"; do
    [[ -n "$field" ]] || field="-"
    cols+=("$field")
  done
  local IFS=$'\t'
  printf '%s\n' "${cols[*]}"
}

WORKTREE_OCCUPIED_REASON=""

worktree_branch_occupied() {
  local repo="$1" br="$2" porcelain="" common="" wt_gitdir="" sub="" head_name="" i
  local -a gitdirs=()
  WORKTREE_OCCUPIED_REASON=""
  if [[ -z "$repo" || -z "$br" ]]; then
    WORKTREE_OCCUPIED_REASON="invalid-args"
    return 0
  fi
  if [[ "$(git -C "$repo" symbolic-ref -q HEAD 2>/dev/null || true)" == "refs/heads/$br" ]]; then
    WORKTREE_OCCUPIED_REASON="checked-out"
    return 0
  fi
  if [[ -n "$(git -C "$repo" for-each-ref --format='%(worktreepath)' "refs/heads/$br" 2>/dev/null || true)" ]]; then
    WORKTREE_OCCUPIED_REASON="checked-out"
    return 0
  fi
  porcelain="$(mktemp)" || {
    WORKTREE_OCCUPIED_REASON="worktree-list-failed"
    return 0
  }
  if ! git -C "$repo" worktree list --porcelain -z >"$porcelain" 2>/dev/null; then
    rm -f -- "$porcelain"
    WORKTREE_OCCUPIED_REASON="worktree-list-failed"
    return 0
  fi
  worktree_facts_parse_z "$porcelain"
  rm -f -- "$porcelain"
  for i in "${!WT_FACT_BRANCH[@]}"; do
    if [[ "${WT_FACT_BRANCH[$i]}" == "$br" ]]; then
      WORKTREE_OCCUPIED_REASON="checked-out"
      return 0
    fi
  done
  common="$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  if [[ -z "$common" || ! -d "$common" ]]; then
    WORKTREE_OCCUPIED_REASON="git-common-dir-unreadable"
    return 0
  fi
  gitdirs=("$common")
  if [[ -d "$common/worktrees" ]]; then
    shopt -s nullglob
    for wt_gitdir in "$common/worktrees"/*; do
      [[ -d "$wt_gitdir" ]] && gitdirs+=("$wt_gitdir")
    done
    shopt -u nullglob
  fi
  for wt_gitdir in "${gitdirs[@]}"; do
    for sub in rebase-merge rebase-apply; do
      if [[ -r "$wt_gitdir/$sub/head-name" ]]; then
        head_name="$(head -n 1 "$wt_gitdir/$sub/head-name" 2>/dev/null || true)"
        head_name="${head_name%$'\r'}"
        if [[ "$head_name" == "refs/heads/$br" ]]; then
          WORKTREE_OCCUPIED_REASON="rebase-in-progress"
          return 0
        fi
      fi
    done
    if [[ -r "$wt_gitdir/BISECT_START" ]]; then
      head_name="$(head -n 1 "$wt_gitdir/BISECT_START" 2>/dev/null || true)"
      head_name="${head_name%$'\r'}"
      if [[ "$head_name" == "$br" || "$head_name" == "refs/heads/$br" ]]; then
        WORKTREE_OCCUPIED_REASON="bisect-in-progress"
        return 0
      fi
    fi
  done
  return 1
}

worktree_delete_branch_at_tip() {
  local repo="$1" br="$2" expected_tip="$3" err_file="${4:-/dev/null}"
  [[ -n "$repo" && -n "$br" && -n "$expected_tip" ]] || return 1
  if worktree_branch_occupied "$repo" "$br"; then
    printf '%s\n' "$WORKTREE_OCCUPIED_REASON" >"$err_file"
    return 3
  fi
  if ! git -C "$repo" update-ref --no-deref -d "refs/heads/$br" "$expected_tip" 2>"$err_file"; then
    return 1
  fi
  git -C "$repo" config --remove-section "branch.$br" >/dev/null 2>&1 || true
  return 0
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  [[ "${1:-}" == list ]] || {
    echo "usage: bash worktree-facts.sh list [REPO_DIR]" >&2
    exit 2
  }
  porcelain="$(mktemp)" || exit 4
  trap 'rm -f "$porcelain"' EXIT
  git -C "${2:-.}" worktree list --porcelain -z >"$porcelain" || {
    echo "error: git worktree list failed in ${2:-.} ($(worktree_list_z_floor_note))" >&2
    exit 4
  }
  worktree_facts_parse_z "$porcelain"
  worktree_fact_row path head branch bare linked locked lock_reason prunable
  for i in "${!WT_FACT_PATH[@]}"; do
    worktree_fact_row "${WT_FACT_PATH[$i]}" "${WT_FACT_HEAD[$i]}" "${WT_FACT_BRANCH[$i]}" \
      "${WT_FACT_BARE[$i]}" "${WT_FACT_LINKED[$i]}" "${WT_FACT_IS_LOCKED[$i]}" \
      "${WT_FACT_LOCKED[$i]}" "${WT_FACT_PRUNABLE[$i]}"
  done
fi
