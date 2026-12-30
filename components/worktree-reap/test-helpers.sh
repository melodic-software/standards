# shellcheck shell=bash

[[ -n "${_TESTS_LIB_LOADED:-}" ]] && return 0
readonly _TESTS_LIB_LOADED=1

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX GIT_OBJECT_DIRECTORY GIT_CONFIG

# fixture-isolation-scope: reads the host worktreeroot.path once, on purpose, before isolating (https://github.com/melodic-software/claude-code-plugins/issues/4472)
_REAL_WORKTREE_ROOT="$(git config --global --includes --type=path --get worktreeroot.path 2>/dev/null || true)"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
unset CLAUDE_PLUGIN_OPTION_WORKTREE_ROOT
unset WORKTREE_PRUNE_GONE_BRANCHES WORKTREE_PRUNE_GONE_REPO_ROOTS WORKTREE_PRUNE_GONE_REPOS
unset WORKTREE_RECOVERY_REF_DAYS WORKTREE_REAP_NOW WORKTREE_RETIRED_CLONES_ROOT
export RUNNER_TEMP="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
unset GHX_BIN

: "${FAILED:=0}"
: "${CASE_NUM:=0}"

physical_dir() {
  local d="$1"
  if command -v cygpath >/dev/null 2>&1; then d="$(cygpath -m "$d")"; fi
  (cd "$d" && pwd -P)
}

mkrepo() {
  local repo
  repo="$(mktemp -d "${TEST_TMPDIR:?}/repoXXXXXX")" || exit 2
  git -C "$repo" init -q -b main >/dev/null 2>&1
  git -C "$repo" config user.email t@t.t
  git -C "$repo" config user.name t
  git -C "$repo" config commit.gpgsign false
  printf 'seed\n' >"$repo/README"
  git -C "$repo" add README
  git -C "$repo" commit -q -m seed
  printf '%s' "$repo"
}

pass() {
  CASE_NUM=$((CASE_NUM + 1))
  printf 'PASS: [%d] %s\n' "$CASE_NUM" "$1"
}

_fail_with() {
  CASE_NUM=$((CASE_NUM + 1))
  printf 'FAIL: [%d] %s — %s\n' "$CASE_NUM" "$1" "$2" >&2
  FAILED=$((FAILED + 1))
}

fail() {
  local detail
  printf -v detail 'expected %q got %q' "$2" "$3"
  _fail_with "$1" "$detail"
}

skip_suite() {
  printf 'SKIP: %s\n' "$1" >&2
  exit 0
}

skip_case() {
  printf 'SKIP: %s\n' "$1" >&2
}

assert_eq() {
  local label="$1" expected="$2" actual="$3"
  if [[ "$actual" == "$expected" ]]; then
    pass "$label"
  else
    fail "$label" "$expected" "$actual"
  fi
}

assert_contains() {
  local label="$1" haystack="$2" needle="$3" detail
  if [[ "$haystack" == *"$needle"* ]]; then
    pass "$label"
  else
    printf -v detail 'expected %q in: %s' "$needle" "$haystack"
    _fail_with "$label" "$detail"
  fi
}

assert_not_contains() {
  local label="$1" haystack="$2" needle="$3" detail
  if [[ "$haystack" == *"$needle"* ]]; then
    printf -v detail 'forbidden %q present in: %s' "$needle" "$haystack"
    _fail_with "$label" "$detail"
  else
    pass "$label"
  fi
}

assert_exit() {
  local label="$1" expected="$2" actual="$3"
  if [[ "$actual" == "$expected" ]]; then
    pass "$label"
  else
    _fail_with "$label" "exit expected $expected got $actual"
  fi
}

assert_file_exists() {
  local label="$1" path="$2"
  if [[ -f "$path" ]]; then
    pass "$label"
  else
    _fail_with "$label" "expected file $path"
  fi
}

assert_file_absent() {
  local label="$1" path="$2"
  if [[ -f "$path" ]]; then
    _fail_with "$label" "expected absent, found $path"
  else
    pass "$label"
  fi
}

assert_real_worktree_root_clean() {
  local marker leaked
  marker="$(basename "$1")"
  if [[ -z "$_REAL_WORKTREE_ROOT" || ! -d "$_REAL_WORKTREE_ROOT" ]]; then
    pass "no real worktree root on this host to leak into"
    return
  fi
  leaked="$(grep -lsF "$marker" "$_REAL_WORKTREE_ROOT"/*/.git 2>/dev/null)"
  if [[ -z "$leaked" ]]; then
    pass "no fixture worktree leaked into the real root $_REAL_WORKTREE_ROOT"
  else
    fail "no fixture worktree leaked into the real root" "" "$leaked"
  fi
}

make_lock_reason() {
  HOSTNAME="${HOST_NAME:?}" bash -c 'source "$1"; worktree_lock_reason worktree-create.sh "$2"' \
    _ "${SCRIPT_DIR:?}/lib/worktree-facts.sh" "$1" | sed 's/since [^;]*/since 2020-01-01T00:00:00Z/'
}

copy_reap_scripts() {
  local dir="$1" src="${SCRIPT_DIR:?}"
  mkdir -p "$dir/lib"
  cp -p "$src"/lib/{worktree-facts,worktree-claim-stale,landed-work-parallel,gh,worktree-path-lib}.sh "$dir/lib/"
  cp -p "$src"/{landed-work,worktree-root-resolve,worktree-root-legacy,worktree-include,worktree-claim,worktree-held-files}.sh "$dir/"
}

reap_out() {
  CLAUDE_CONFIG_DIR="${CFG:?}" HOSTNAME="${HOST_NAME:?}" \
    WORKTREE_REAP_PROC_ROOT="${PROC_OK:?}" WORKTREE_REAP_NOW="${NOW_TS:?}" \
    bash "${REAP:?}" --no-log --no-pr-proof "$@" 2>&1
}

wt_field() {
  jq -rs --arg p "${2#/}" '.[] | select(.type == "worktree" and (.path | endswith("/" + $p))) | '"$3" "$1"
}

commit_paths_at_old() {
  local repo="$1" msg="$2"
  shift 2
  git -C "$repo" add "$@"
  GIT_AUTHOR_DATE="@${OLD_TS:?} +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" git -C "$repo" commit -qm "$msg"
  git -C "$repo" push -q origin main
}

aged_wt() {
  local repo="$1" wt="$2" branch="$3" stem="${4:-}"
  git -C "$repo" worktree add -q --no-track -b "$branch" "$wt" origin/main >/dev/null 2>&1
  [[ -z "$stem" ]] || commit_at "$wt" "$stem.txt" "$stem" "$stem" "${OLD_TS:?}"
  touch -d "@${OLD_TS:?}" "$wt/.git"
}

gone_upstream_wt() {
  local repo="$1" wt="$2" branch="$3" stem="$4" keep_ref="$5"
  git -C "$repo" worktree add -q -b "$branch" "$wt" origin/main >/dev/null 2>&1
  commit_at "$wt" "$stem.txt" "$stem" "$stem" "${OLD_TS:?}"
  {
    git -C "$wt" push -q -u origin "$branch"
    git -C "$wt" push -q origin "HEAD:refs/heads/$keep_ref"
    git -C "$repo" push -q origin --delete "$branch"
  } >/dev/null 2>&1
  touch -d "@$OLD_TS" "$wt/.git"
}

git_stub() {
  mkdir -p "$1"
  {
    printf '#!/usr/bin/env bash\ncase " $* " in\n'
    cat
    printf '*) exec %q "$@" ;;\nesac\n' "$(command -v git)"
  } >"$1/git"
  chmod +x "$1/git"
}
