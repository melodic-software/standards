#!/usr/bin/env bash
set -uo pipefail
export GIT_NO_LAZY_FETCH=1 GIT_OPTIONAL_LOCKS=0

append_git_config() {
  local key="$1" val="$2" idx="${GIT_CONFIG_COUNT:-0}"
  [[ "$idx" =~ ^[0-9]+$ ]] || idx=0
  export "GIT_CONFIG_KEY_${idx}=${key}"
  export "GIT_CONFIG_VALUE_${idx}=${val}"
  export GIT_CONFIG_COUNT="$((idx + 1))"
}
append_git_config core.fsmonitor false
append_git_config core.hooksPath /dev/null
append_git_config diff.ignoreSubmodules none

SCRIPT_DIR="${BASH_SOURCE[0]%/*}"
[[ "$SCRIPT_DIR" == "${BASH_SOURCE[0]}" ]] && SCRIPT_DIR=.
# shellcheck source=lib/gh.sh
source "$SCRIPT_DIR/lib/gh.sh" || {
  echo "error: cannot load lib/gh.sh" >&2
  exit 4
}
# shellcheck source=lib/worktree-facts.sh
source "$SCRIPT_DIR/lib/worktree-facts.sh" || {
  echo "error: cannot load lib/worktree-facts.sh" >&2
  exit 4
}
# shellcheck source=lib/worktree-recovery.sh
source "$SCRIPT_DIR/lib/worktree-recovery.sh" || {
  echo "error: cannot load lib/worktree-recovery.sh" >&2
  exit 4
}

PROG=${0##*/}
DEFAULT_MERGED_PR_LIMIT=1000
MAX_GRAPHQL_PAGE_SIZE=100
BRANCH_LOOKUP_PAGE_SIZE=20
DISCOVERY_MAX_DEPTH=3
ERR_USAGE=2
ERR_ENV=4

MERGED_PR_QUERY='query($owner: String!, $name: String!, $base: String!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: MERGED, baseRefName: $base, first: $first, after: $after,
      orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { state headRefName headRefOid baseRefName commits(first: 100) { nodes { commit { oid } } } }
    }
  }
}'

MERGED_PR_BRANCH_QUERY='query($owner: String!, $name: String!, $base: String!, $head: String!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: MERGED, baseRefName: $base, headRefName: $head, first: $first,
      orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { state headRefName headRefOid baseRefName commits(first: 100) { nodes { commit { oid } } } }
    }
  }
}'

MERGED_PR_JQ='.data.repository.pullRequests
  | (.nodes[] | select((.state // "MERGED") == "MERGED")
      | "pr " + .headRefName + " " + .baseRefName,
        "head " + .headRefOid,
        (.commits.nodes[] | "commit " + .commit.oid)),
    "page " + (.pageInfo.hasNextPage | tostring) + " " + (.pageInfo.endCursor // "")'

usage() {
  cat <<EOF
Usage: $PROG [--repo-dir <dir>]... [--repos-root <dir>]... [--dry-run]
             [--merged-pr-proof] [--merged-pr-limit <n>] [--base <ref>] [--help]

Fail-closed pruning of non-checked-out local git branches whose upstream is [gone].
Uses local tracking refs. Fetch with --prune first to refresh them. Each deletion
keeps the tip under refs/reaped/<utc>/gone/ for WORKTREE_RECOVERY_REF_DAYS
(default $RECOVERY_REF_RETENTION_DAYS_DEFAULT days).

Options:
  --repo-dir <dir>       Repository directory to inspect (repeatable).
  --repos-root <dir>     Root directory to discover canonical repos up to depth
                         $DISCOVERY_MAX_DEPTH without traversing .git (repeatable).
  --roots <dir>          Alias for --repos-root.
  --reaped-repo-dir <dir>  Inspect a repo whose recovery expiry the reaper ran.
  --exclude-repo-dir <dir> Skip a repo even if a discovery root includes it.
  --dry-run              Report branches that would be deleted without mutating refs.
  --merged-pr-proof      Query merged PRs once per repo via GraphQL (lib/gh.sh)
                         when at least one [gone] branch is unproven offline.
  --merged-pr-limit <n>  Max merged PRs to fetch per repo listing (default: $DEFAULT_MERGED_PR_LIMIT).
  --base <ref>           Explicit base ref (default: origin/HEAD, origin/main, origin/master).
  -h, --help             Show this help text.

Exit codes:
  0  Completed with zero failures
  1  One or more deletions or repository checks failed
  2  Invalid CLI usage
  4  Environment error (git or a required library unavailable)
EOF
}

die() {
  printf '%s: %s\n' "$PROG" "$1" >&2
  exit "${2:-$ERR_USAGE}"
}

canon_dir() {
  [[ -d "$1" ]] && (cd -P -- "$1" 2>/dev/null && pwd -P)
}

repo_common_dir() {
  local common
  common="$(git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || return 1
  canon_dir "$common" || printf '%s' "$common"
}

DRY_RUN=false
USE_PR_PROOF=false
MERGED_PR_LIMIT="$DEFAULT_MERGED_PR_LIMIT"
BASE_REF=""
EXPLICIT_REPOS=()
DISCOVERY_ROOTS=()
REAPED_REPOS=()
EXCLUDED_REPOS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo-dir | --reaped-repo-dir | --exclude-repo-dir | --repos-root | --roots)
      [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || die "$1 requires a value"
      case "$1" in
        --repo-dir) EXPLICIT_REPOS+=("$2") ;;
        --reaped-repo-dir) REAPED_REPOS+=("$2") ;;
        --exclude-repo-dir) EXCLUDED_REPOS+=("$2") ;;
        *) DISCOVERY_ROOTS+=("$2") ;;
      esac
      shift 2
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --merged-pr-proof)
      USE_PR_PROOF=true
      shift
      ;;
    --merged-pr-limit)
      [[ $# -ge 2 ]] || die "--merged-pr-limit requires a value"
      [[ "$2" =~ ^[1-9][0-9]*$ ]] || die "--merged-pr-limit must be a positive integer: $2"
      MERGED_PR_LIMIT="$2"
      shift 2
      ;;
    --base)
      [[ $# -ge 2 ]] || die "--base requires a value"
      BASE_REF="$2"
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      die "unknown argument: $1"
      ;;
  esac
done

command -v git >/dev/null 2>&1 || die "git not found on PATH" "$ERR_ENV"
NOW="${WORKTREE_REAP_NOW:-$(date +%s)}"
recovery_validate_settings "$NOW" || exit "$ERR_USAGE"

if ((${#EXPLICIT_REPOS[@]} + ${#DISCOVERY_ROOTS[@]} + ${#REAPED_REPOS[@]} + ${#EXCLUDED_REPOS[@]} == 0)); then
  EXPLICIT_REPOS=(".")
fi

WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/prune-gone-branches.XXXXXX")" || die "cannot create work directory" "$ERR_ENV"
cleanup() { rm -rf -- "$WORKDIR"; }
trap cleanup EXIT

REPOS=()
declare -A SEEN_COMMON=() EXPIRY_DONE=()

TOTAL_DELETED=0
TOTAL_WOULD_DELETE=0
TOTAL_KEPT=0
TOTAL_FAILED=0
TOTAL_GH_CALLS=0
RATE_LIMITED="no"

register_repo() {
  local raw="$1" resolved top common
  resolved="$(canon_dir "$raw")" || return 1
  git -C "$resolved" rev-parse --git-dir >/dev/null 2>&1 || return 1
  if top="$(git -C "$resolved" rev-parse --show-toplevel 2>/dev/null)" && [[ -n "$top" ]]; then
    resolved="$(canon_dir "$top")" || resolved="$top"
  fi
  common="$(repo_common_dir "$resolved")" || common="$resolved"
  if [[ -z "${SEEN_COMMON[$common]+x}" ]]; then
    SEEN_COMMON["$common"]=1
    [[ "${2:-}" == exclude ]] && return 0
    [[ "${2:-}" == reaped ]] && EXPIRY_DONE["$resolved"]=1
    REPOS+=("$resolved")
  fi
  return 0
}

discover_repos_under() {
  local dir="$1" depth="$2" child name
  if [[ -d "$dir/.git" && ! -L "$dir/.git" ]]; then
    register_repo "$dir" || true
    return 0
  fi
  ((depth < DISCOVERY_MAX_DEPTH)) || return 0
  local -a children=()
  shopt -s nullglob dotglob
  children=("$dir"/*)
  shopt -u nullglob dotglob
  for child in "${children[@]}"; do
    [[ -d "$child" && ! -L "$child" ]] || continue
    name="${child##*/}"
    case "$name" in
      . | .. | .git) continue ;;
      *) ;;
    esac
    discover_repos_under "$child" $((depth + 1))
  done
}

resolve_default_branch() {
  local repo="$1" ref
  if ref="$(git -C "$repo" symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null)"; then
    printf '%s' "${ref#refs/remotes/origin/}"
    return 0
  fi
  return 1
}

resolve_base_ref() {
  local repo="$1" ref
  if [[ -n "$BASE_REF" ]]; then
    if git -C "$repo" rev-parse --verify --quiet "${BASE_REF}^{commit}" >/dev/null 2>&1; then
      printf '%s' "$BASE_REF"
      return 0
    fi
    return 1
  fi
  if ref="$(git -C "$repo" symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null)"; then
    if git -C "$repo" rev-parse --verify --quiet "${ref}^{commit}" >/dev/null 2>&1; then
      printf '%s' "$ref"
      return 0
    fi
  fi
  for ref in refs/remotes/origin/main refs/remotes/origin/master; do
    if git -C "$repo" rev-parse --verify --quiet "${ref}^{commit}" >/dev/null 2>&1; then
      printf '%s' "$ref"
      return 0
    fi
  done
  return 1
}

base_branch_name() {
  local full_ref="$1" rest=""
  if [[ "$full_ref" == refs/remotes/*/* ]]; then
    rest="${full_ref#refs/remotes/}"
    printf '%s' "${rest#*/}"
    return 0
  fi
  if [[ "$full_ref" == refs/heads/* ]]; then
    printf '%s' "${full_ref#refs/heads/}"
    return 0
  fi
  printf '%s' "$full_ref"
}

is_protected_branch() {
  local branch="$1" default_branch="$2" base_full_ref="${3:-}"
  case "$branch" in
    main | master | HEAD) return 0 ;;
    *) ;;
  esac
  [[ -n "$default_branch" && "$branch" == "$default_branch" ]] && return 0
  [[ -n "$base_full_ref" && "refs/heads/$branch" == "$base_full_ref" ]]
}

PROVEN_METHOD=""

verbatim_patch_ids() {
  local repo="$1" range="$2" out="$3"
  local patches="$WORKDIR/patches.$$" pairs="$WORKDIR/pairs.$$" rc=0
  : >"$out"
  git -C "$repo" log -p --no-merges --no-color --no-show-signature \
    --no-ext-diff --no-textconv --no-relative --no-renames --binary \
    --full-index --src-prefix=a/ --dst-prefix=b/ --diff-algorithm=default \
    --ignore-submodules=none --submodule=short \
    "$range" >"$patches" 2>/dev/null || rc=1
  if ((rc == 0)) && [[ -s "$patches" ]]; then
    git patch-id --verbatim <"$patches" >"$pairs" 2>/dev/null || rc=1
    if ((rc == 0)); then
      cut -d' ' -f1 "$pairs" | sort >"$out" || rc=1
    fi
  fi
  rm -f -- "$patches" "$pairs"
  return "$rc"
}

prove_patch_id_verbatim() {
  local repo="$1" base_ref="$2" tip="$3"
  local merge_count="" mb="" branch_expected="" branch_count=""
  local branch_ids="$WORKDIR/branch.ids" base_ids="$WORKDIR/base.ids" unmatched="$WORKDIR/unmatched.ids"
  merge_count="$(git -C "$repo" rev-list --merges --count "$base_ref..$tip" 2>/dev/null)" || return 1
  [[ "$merge_count" == "0" ]] || return 1
  mb="$(git -C "$repo" merge-base "$base_ref" "$tip" 2>/dev/null)" || return 1
  [[ -n "$mb" ]] || return 1
  branch_expected="$(git -C "$repo" rev-list --count --no-merges "$mb..$tip" 2>/dev/null)" || return 1
  [[ "$branch_expected" =~ ^[1-9][0-9]*$ ]] || return 1
  verbatim_patch_ids "$repo" "$mb..$tip" "$branch_ids" || return 1
  branch_count="$(wc -l <"$branch_ids" | tr -d '[:space:]')"
  [[ "$branch_count" == "$branch_expected" ]] || return 1
  verbatim_patch_ids "$repo" "$mb..$base_ref" "$base_ids" || return 1
  [[ -s "$base_ids" ]] || return 1
  comm -23 "$branch_ids" "$base_ids" >"$unmatched" 2>/dev/null || return 1
  [[ ! -s "$unmatched" ]]
}

prove_offline() {
  local repo="$1" base_ref="$2" tip="$3" base_tree="" tip_tree=""
  PROVEN_METHOD=""
  if git -C "$repo" merge-base --is-ancestor "$tip" "$base_ref" 2>/dev/null; then
    PROVEN_METHOD="ancestor"
    return 0
  fi
  base_tree="$(git -C "$repo" rev-parse --verify --quiet "${base_ref}^{tree}" 2>/dev/null || true)"
  tip_tree="$(git -C "$repo" rev-parse --verify --quiet "${tip}^{tree}" 2>/dev/null || true)"
  if [[ -n "$base_tree" && "$base_tree" == "$tip_tree" ]]; then
    PROVEN_METHOD="tree-equal"
    return 0
  fi
  if prove_patch_id_verbatim "$repo" "$base_ref" "$tip"; then
    PROVEN_METHOD="patch-id"
    return 0
  fi
  return 1
}

MP_ERR=""
MP_COUNT=0
REPO_GH_CALLS=0
KEEP_REASON=""

note_gh_failure() {
  local label="$1" err_file="$2" err
  err="$(head -n 1 "$err_file" 2>/dev/null | tr '\t\r\n' '   ' | cut -c1-120)"
  MP_ERR="${label}${err:+:${err}}"
  if grep -qi 'rate limit' "$err_file" 2>/dev/null; then
    RATE_LIMITED="yes"
  fi
}

GH_OWNER=""
GH_REPO_NAME=""

parse_github_owner_repo() {
  local url="$1" path="" owner="" name=""
  GH_OWNER=""
  GH_REPO_NAME=""
  case "$url" in
    https://github.com/* | http://github.com/*)
      path="${url#*://github.com/}"
      ;;
    ssh://git@github.com/* | ssh://github.com/*)
      path="${url#*github.com/}"
      ;;
    git@github.com:*)
      path="${url#git@github.com:}"
      ;;
    *)
      return 1
      ;;
  esac
  path="${path%/}"
  path="${path%.git}"
  [[ "$path" == */* ]] || return 1
  owner="${path%%/*}"
  name="${path#*/}"
  [[ -n "$owner" && -n "$name" && "$name" != */* ]] || return 1
  [[ "$owner" =~ ^[A-Za-z0-9._-]+$ && "$name" =~ ^[A-Za-z0-9._-]+$ ]] || return 1
  GH_OWNER="$owner"
  GH_REPO_NAME="$name"
  return 0
}

resolve_base_remote_github() {
  local repo="$1" base_ref="$2" base_full_ref="$3" remote="" url=""
  GH_OWNER=""
  GH_REPO_NAME=""
  if [[ "$base_full_ref" == refs/remotes/*/* ]]; then
    remote="${base_full_ref#refs/remotes/}"
    remote="${remote%%/*}"
  elif [[ "$base_full_ref" == refs/heads/* ]]; then
    remote="$(git -C "$repo" config --get "branch.${base_full_ref#refs/heads/}.remote" 2>/dev/null || true)"
    [[ -n "$remote" ]] || return 1
  else
    return 1
  fi
  url="$(git -C "$repo" config --get "remote.${remote}.url" 2>/dev/null || true)"
  [[ -n "$url" ]] || return 1
  parse_github_owner_repo "$url"
}

fetch_merged_prs_for_repo() {
  local repo="$1" base_name="$2" out_file="$3"
  local page_file="$out_file.page" err_file="$out_file.err"
  local got=0 first n more cursor
  local -a after=()
  MP_ERR=""
  MP_COUNT=0
  : >"$out_file"
  while :; do
    first=$((MERGED_PR_LIMIT - got))
    ((first > MAX_GRAPHQL_PAGE_SIZE)) && first="$MAX_GRAPHQL_PAGE_SIZE"
    REPO_GH_CALLS=$((REPO_GH_CALLS + 1))
    TOTAL_GH_CALLS=$((TOTAL_GH_CALLS + 1))
    if ! (cd "$repo" && unset GH_REPO GH_HOST && gh api --hostname github.com graphql -f query="$MERGED_PR_QUERY" \
      -f owner="$GH_OWNER" -f name="$GH_REPO_NAME" \
      -f base="$base_name" -F first="$first" ${after[@]+"${after[@]}"} --jq "$MERGED_PR_JQ") >"$page_file" 2>"$err_file"; then
      note_gh_failure "gh-pr-list-failed" "$err_file"
      : >"$out_file"
      return 1
    fi
    grep -v '^page ' "$page_file" >>"$out_file" || true
    n="$(grep -c '^pr ' "$page_file" || true)"
    got=$((got + n))
    more="$(sed -n 's/^page //p' "$page_file" | tail -n 1)"
    cursor="${more#* }"
    [[ "${more%% *}" == "true" && -n "$cursor" && "$n" -gt 0 && "$got" -lt "$MERGED_PR_LIMIT" ]] || break
    after=(-f after="$cursor")
  done
  MP_COUNT="$got"
  return 0
}

fetch_merged_prs_for_branch() {
  local repo="$1" base_name="$2" branch="$3" out_file="$4"
  local page_file="$out_file.page" err_file="$out_file.err"
  MP_ERR=""
  REPO_GH_CALLS=$((REPO_GH_CALLS + 1))
  TOTAL_GH_CALLS=$((TOTAL_GH_CALLS + 1))
  if ! (cd "$repo" && unset GH_REPO GH_HOST && gh api --hostname github.com graphql -f query="$MERGED_PR_BRANCH_QUERY" \
    -f owner="$GH_OWNER" -f name="$GH_REPO_NAME" \
    -f base="$base_name" -f head="$branch" -F first="$BRANCH_LOOKUP_PAGE_SIZE" --jq "$MERGED_PR_JQ") >"$page_file" 2>"$err_file"; then
    note_gh_failure "gh-pr-branch-failed" "$err_file"
    : >"$out_file"
    return 1
  fi
  grep -v '^page ' "$page_file" >"$out_file" || true
  return 0
}

extract_branch_pr_evidence() {
  local pr_file="$1" branch="$2" base_name="$3" heads_file="$4" commits_file="$5"
  awk -v target_branch="$branch" -v target_base="$base_name" \
    -v heads_path="$heads_file" -v commits_path="$commits_file" '
    $1 == "pr" {
      keep = ($2 == target_branch && $3 == target_base)
      next
    }
    keep && $1 == "head" && $2 != "" {
      print $2 >> heads_path
      next
    }
    keep && $1 == "commit" && $2 != "" {
      print $2 >> commits_path
      next
    }
  ' "$pr_file"
}

prove_merged_pr() {
  local repo="$1" base_ref="$2" base_name="$3" branch="$4" tip="$5" pr_file="$6"
  local heads_file="$WORKDIR/branch.heads" commits_file="$WORKDIR/branch.commits"
  local branch_pr_file="$WORKDIR/branch.prs"
  local head_oid unpushed_list sha
  PROVEN_METHOD=""
  KEEP_REASON="no-merged-pr-match"
  : >"$heads_file"
  : >"$commits_file"

  extract_branch_pr_evidence "$pr_file" "$branch" "$base_name" "$heads_file" "$commits_file"
  if [[ ! -s "$heads_file" && ! -s "$commits_file" && "$MP_COUNT" -ge "$MERGED_PR_LIMIT" && "$RATE_LIMITED" != "yes" ]]; then
    if ! fetch_merged_prs_for_branch "$repo" "$base_name" "$branch" "$branch_pr_file"; then
      KEEP_REASON="$MP_ERR"
      return 1
    fi
    extract_branch_pr_evidence "$branch_pr_file" "$branch" "$base_name" "$heads_file" "$commits_file"
  fi
  if [[ ! -s "$heads_file" && ! -s "$commits_file" ]]; then
    KEEP_REASON="no-merged-pr-for-branch"
    return 1
  fi

  while IFS= read -r head_oid; do
    [[ -n "$head_oid" ]] || continue
    if [[ "$tip" == "$head_oid" ]] || git -C "$repo" merge-base --is-ancestor "$tip" "$head_oid" 2>/dev/null; then
      PROVEN_METHOD="merged-pr"
      return 0
    fi
  done <"$heads_file"

  if ! unpushed_list="$(git -C "$repo" rev-list "$tip" --not "$base_ref" --remotes 2>/dev/null)" || [[ -z "$unpushed_list" ]]; then
    KEEP_REASON="unpushed-commits-unreadable"
    return 1
  fi
  while IFS= read -r sha; do
    [[ -n "$sha" ]] || continue
    if ! grep -Fxq "$sha" "$commits_file"; then
      KEEP_REASON="local-commits-not-in-merged-pr"
      return 1
    fi
  done <<<"$unpushed_list"

  PROVEN_METHOD="merged-pr"
  return 0
}

REPO_DELETED=0
REPO_WOULD=0
REPO_KEPT=0
REPO_FAILED=0

record_failed() {
  REPO_FAILED=$((REPO_FAILED + 1))
  TOTAL_FAILED=$((TOTAL_FAILED + 1))
  printf 'failed repo=%s branch=%s tip=%s method=%s reason=%s\n' "$@"
  return 1
}

apply_branch_delete() {
  local repo="$1" branch="$2" tip="$3" method="$4" err_file="$WORKDIR/update-ref.err" err_msg rc=0
  if $DRY_RUN; then
    REPO_WOULD=$((REPO_WOULD + 1))
    TOTAL_WOULD_DELETE=$((TOTAL_WOULD_DELETE + 1))
    printf 'would_delete repo=%s branch=%s tip=%s method=%s\n' "$repo" "$branch" "$tip" "$method"
    return 0
  fi
  if ! recovery_write_ref "$repo" "gone/$branch" "$tip" "$NOW"; then
    record_failed "$repo" "$branch" "$tip" "$method" recovery-ref-failed
    return 1
  fi
  worktree_delete_branch_at_tip "$repo" "$branch" "$tip" "$err_file" || rc=$?
  if ((rc == 0)); then
    REPO_DELETED=$((REPO_DELETED + 1))
    TOTAL_DELETED=$((TOTAL_DELETED + 1))
    printf 'delete repo=%s branch=%s tip=%s method=%s recovery_ref=%s\n' "$repo" "$branch" "$tip" "$method" "$RECOVERY_REF"
    return 0
  fi
  if ! git -C "$repo" show-ref --verify --quiet "refs/heads/$branch"; then
    record_failed "$repo" "$branch" "$tip" "$method" "branch-missing-after-failure recovery_ref=$RECOVERY_REF"
    return 1
  fi
  if ! recovery_delete_ref "$repo" "$RECOVERY_REF" "$tip"; then
    record_failed "$repo" "$branch" "$tip" "$method" "recovery-rollback-failed recovery_ref=$RECOVERY_REF"
    return 1
  fi
  RECOVERY_REFS=$((RECOVERY_REFS - 1))
  err_msg="$(head -n 1 "$err_file" 2>/dev/null | tr '\t\r\n' '   ')"
  if ((rc == 3)); then
    record_kept "$repo" "$branch" "$tip" "${err_msg:-branch-occupied}"
    return 0
  fi
  record_failed "$repo" "$branch" "$tip" "$method" "${err_msg:-update-ref-failed}"
}

record_kept() {
  local repo="$1" branch="$2" tip="$3" reason="$4"
  REPO_KEPT=$((REPO_KEPT + 1))
  TOTAL_KEPT=$((TOTAL_KEPT + 1))
  printf 'keep repo=%s branch=%s tip=%s reason=%s\n' "$repo" "$branch" "$tip" "$reason"
}

process_repo() {
  local repo="$1" base_ref base_full_ref="" default_branch="" refs_file="$WORKDIR/refs.tsv" pr_file="$WORKDIR/repo.prs"
  local line branch rest tip wt_path track symref base_name i
  local -a unproven_branches=() unproven_tips=()

  REPO_DELETED=0
  REPO_WOULD=0
  REPO_KEPT=0
  REPO_FAILED=0
  REPO_GH_CALLS=0

  if ! $DRY_RUN && [[ -z "${EXPIRY_DONE[$repo]+x}" ]]; then
    recovery_expire_refs "$repo" "$NOW"
  fi
  if ! base_ref="$(resolve_base_ref "$repo")"; then
    printf 'skip_repo repo=%s reason=no-resolvable-base\n' "$repo"
    return 0
  fi
  base_full_ref="$(git -C "$repo" rev-parse --symbolic-full-name "$base_ref" 2>/dev/null || true)"
  default_branch="$(resolve_default_branch "$repo" || true)"

  if ! LC_ALL=C git -C "$repo" for-each-ref \
    --format='%(refname:lstrip=2)%09%(objectname)%09%(worktreepath)%09%(upstream:track)%09%(symref)' \
    refs/heads >"$refs_file" 2>/dev/null; then
    REPO_FAILED=$((REPO_FAILED + 1))
    TOTAL_FAILED=$((TOTAL_FAILED + 1))
    printf 'skip_repo repo=%s reason=for-each-ref-failed\n' "$repo"
    return 1
  fi

  while IFS= read -r line; do
    line="${line%$'\r'}"
    [[ "$line" == *$'\t'*$'\t'*$'\t'*$'\t'* ]] || continue
    branch="${line%%$'\t'*}"
    rest="${line#*$'\t'}"
    tip="${rest%%$'\t'*}"
    rest="${rest#*$'\t'}"
    wt_path="${rest%%$'\t'*}"
    rest="${rest#*$'\t'}"
    track="${rest%%$'\t'*}"
    symref="${rest#*$'\t'}"

    [[ -z "$symref" && -z "$wt_path" && "$track" == "[gone]" ]] || continue
    is_protected_branch "$branch" "$default_branch" "$base_full_ref" && continue
    if worktree_branch_occupied "$repo" "$branch"; then
      record_kept "$repo" "$branch" "$tip" "${WORKTREE_OCCUPIED_REASON:-branch-occupied}"
      continue
    fi

    if prove_offline "$repo" "$base_ref" "$tip"; then
      apply_branch_delete "$repo" "$branch" "$tip" "$PROVEN_METHOD" || true
    else
      unproven_branches+=("$branch")
      unproven_tips+=("$tip")
    fi
  done <"$refs_file"

  if ((${#unproven_branches[@]} > 0)); then
    if $USE_PR_PROOF; then
      if [[ "$RATE_LIMITED" == "yes" ]]; then
        for i in "${!unproven_branches[@]}"; do
          record_kept "$repo" "${unproven_branches[$i]}" "${unproven_tips[$i]}" "gh-rate-limited"
        done
      elif ! resolve_base_remote_github "$repo" "$base_ref" "$base_full_ref"; then
        for i in "${!unproven_branches[@]}"; do
          record_kept "$repo" "${unproven_branches[$i]}" "${unproven_tips[$i]}" "non-github-base-remote"
        done
      elif gh_present; then
        base_name="$(base_branch_name "${base_full_ref:-$base_ref}")"
        if fetch_merged_prs_for_repo "$repo" "$base_name" "$pr_file"; then
          for i in "${!unproven_branches[@]}"; do
            if prove_merged_pr "$repo" "$base_ref" "$base_name" "${unproven_branches[$i]}" "${unproven_tips[$i]}" "$pr_file"; then
              apply_branch_delete "$repo" "${unproven_branches[$i]}" "${unproven_tips[$i]}" "$PROVEN_METHOD" || true
            else
              record_kept "$repo" "${unproven_branches[$i]}" "${unproven_tips[$i]}" "$KEEP_REASON"
            fi
          done
        else
          for i in "${!unproven_branches[@]}"; do
            record_kept "$repo" "${unproven_branches[$i]}" "${unproven_tips[$i]}" "$MP_ERR"
          done
        fi
      else
        for i in "${!unproven_branches[@]}"; do
          record_kept "$repo" "${unproven_branches[$i]}" "${unproven_tips[$i]}" "gh-not-found"
        done
      fi
    else
      for i in "${!unproven_branches[@]}"; do
        record_kept "$repo" "${unproven_branches[$i]}" "${unproven_tips[$i]}" "unproven-offline"
      done
    fi
  fi

  printf 'repo_summary repo=%s base=%s deleted=%d would_delete=%d kept=%d failed=%d gh_calls=%d\n' \
    "$repo" "$base_ref" "$REPO_DELETED" "$REPO_WOULD" "$REPO_KEPT" "$REPO_FAILED" "$REPO_GH_CALLS"
}

for r in "${EXCLUDED_REPOS[@]}"; do
  if ! register_repo "$r" exclude; then
    excluded_common="$(canon_dir "$r/.git")" && SEEN_COMMON["$excluded_common"]=1
    printf 'skip_repo repo=%s reason=excluded-unreadable\n' "$r"
  fi
done
for r in "${REAPED_REPOS[@]}"; do
  register_repo "$r" reaped || die "cannot identify reaped repository: $r" 1
done
for r in "${EXPLICIT_REPOS[@]}"; do
  if ! register_repo "$r"; then
    TOTAL_FAILED=$((TOTAL_FAILED + 1))
    printf 'skip_repo repo=%s reason=not-a-git-repo\n' "$r"
  fi
done

for root in "${DISCOVERY_ROOTS[@]}"; do
  resolved_root="$(canon_dir "$root")" || {
    TOTAL_FAILED=$((TOTAL_FAILED + 1))
    printf 'skip_root root=%s reason=not-a-directory\n' "$root"
    continue
  }
  discover_repos_under "$resolved_root" 0
done

for repo in "${REPOS[@]}"; do
  process_repo "$repo" || true
done

printf 'totals deleted=%d would_delete=%d kept=%d failed=%d gh_calls=%d\n' \
  "$TOTAL_DELETED" "$TOTAL_WOULD_DELETE" "$TOTAL_KEPT" "$TOTAL_FAILED" "$TOTAL_GH_CALLS"
((TOTAL_FAILED == 0))
