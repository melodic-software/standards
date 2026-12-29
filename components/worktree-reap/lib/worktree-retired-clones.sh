# shellcheck shell=bash
# shellcheck disable=SC2034,SC2154 # outside-limit: worktree-reap.sh, which sources this file, sets the run state and the lib files that read cand_locked

RETIRED_ASIDE_PREFIX=.retired-
RETIRED_DELETING_PREFIX=.deleting-retired-

retired_slug() {
  local re='^(https://([^/@]+@)?github\.com/|ssh://git@(ssh\.)?github\.com(:[0-9]+)?/|git@github\.com:)([A-Za-z0-9-]+/[A-Za-z0-9._-]+)/?$'
  [[ "$1" =~ $re ]] || return 1
  printf '%s' "${BASH_REMATCH[5]%.git}"
}

retired_origin_slug() { retired_slug "$(git -C "$1" config --get remote.origin.url 2>/dev/null)"; }

retired_fix() {
  case "$1" in
    not-found) printf 'GitHub shows no such repository to this login: it was deleted, or gh lacks access. This may be the last copy. Fix: give gh access, or save what you need and delete the folder' ;;
    not-administered) printf 'the repository is archived or renamed, but this login does not administer it. Fix: delete or rename the folder by hand if you no longer need it' ;;
    not-a-clone) printf 'no clone, so GitHub cannot tell whether it is current. Fix: move a linked worktree to the worktree root with git worktree move; delete any other folder you do not need' ;;
    other-origin) printf 'the folder and its origin name different repositories. Fix: correct origin, or give the folder the name of the repository' ;;
    archive-taken) printf 'recovery archives for the new name already exist. Fix: move that folder away' ;;
    target-taken) printf 'the folder of the new name is not a clone of the renamed repository. Fix: move that folder away' ;;
    linked-worktree) printf 'linked worktrees use this clone. Fix: finish and remove them; git worktree list shows them' ;;
    hidden-changes) printf 'the index hides changes to some files. Fix: git update-index --no-assume-unchanged --no-skip-worktree -- <file>' ;;
    stashed) printf 'it has stashed changes. Fix: git stash list, then apply or drop each' ;;
    changed) printf 'it has uncommitted changes. Fix: save them elsewhere or discard them' ;;
    untracked) printf 'it has an untracked file. Fix: save it elsewhere or delete it' ;;
    ignored-file) printf 'Git ignores this file and nothing can rebuild it. Fix: save it elsewhere or delete it' ;;
    recovery-archive) printf 'the recovery archive of a removed worktree needs this clone to expire. Fix: wait 30 days, or save what you need and delete the archive' ;;
    unpublished) printf 'GitHub lacks its commits. Fix: push them to a repository that takes them, or delete the ref' ;;
    github-fetch-failed) printf 'its commits could not be compared with GitHub. Fix: check the network and gh auth status; for a shallow clone run git fetch --unshallow' ;;
    process-entered) printf 'a process uses the folder. Fix: close the terminal, editor or agent that has it open' ;;
    submodules-initialized) printf 'it has initialized submodules. Fix: check them for own work, then git submodule deinit --all and delete .git/modules' ;;
    *) printf 'Fix: correct the state that the reason names, then run again' ;;
  esac
}

retired_skip() {
  local detail="${3:-}"
  printf '  skip %-16s %s (%s%s)\n' "$1" "$2" "${detail:+$detail: }" "$(retired_fix "$1")"
  retired_kept=$((retired_kept + 1))
}

retired_ask_github() {
  local query="query{" answer slug i=0
  for slug in "$@"; do
    query+="r$i:repository(owner:\"${slug%%/*}\",name:\"${slug#*/}\"){nameWithOwner isArchived viewerCanAdminister}"
    i=$((i + 1))
  done
  answer="$(gh api graphql -f query="$query}" 2>/dev/null)" || [[ -n "$answer" ]] || return 1
  python3 -I "$SCRIPT_DIR/lib/worktree_retired_answer.py" "$#" <<<"$answer"
}

retired_local_state() {
  git -C "$1" for-each-ref --format='%(refname) %(objectname)' &&
    { git -C "$1" symbolic-ref -q HEAD || git -C "$1" rev-parse -q --verify HEAD; }
}

retired_block() {
  RETIRED_REASON="$1" RETIRED_DETAIL="${2:-}"
  return 1
}

retired_no_worktree() {
  local listing
  listing="$(git -C "$1" worktree list --porcelain 2>/dev/null)" || retired_block git-unreadable || return
  [[ "$(grep -c '^worktree ' <<<"$listing")" == 1 ]] || retired_block linked-worktree
}

retired_files_clean() {
  local dir="$1" out rel name
  local -a excl=()
  out="$(git -C "$dir" ls-files -v 2>/dev/null)" || retired_block git-unreadable || return
  out="$(LC_ALL=C grep -m 1 '^[a-zS]' <<<"$out")" && { retired_block hidden-changes "${out#* }" || return; }
  ! git -C "$dir" rev-parse -q --verify refs/stash >/dev/null 2>&1 || retired_block stashed || return
  out="$(git -C "$dir" status --porcelain --untracked-files=no --ignore-submodules=none 2>/dev/null)" || retired_block git-unreadable || return
  [[ -z "$out" ]] || retired_block changed || return
  out="$(git -C "$dir" status --porcelain --untracked-files=all 2>/dev/null)" || retired_block git-unreadable || return
  [[ -z "$out" ]] || { out="${out%%$'\n'*}" && retired_block untracked "${out#?? }"; } || return

  while IFS= read -r name; do excl+=(-x "$name"); done < <(bash "$scripts/worktree-held-files.sh" --print-archive-excluded)
  ((${#excl[@]} > 0)) || retired_block git-unreadable || return
  out="$(git -C "$dir" -c core.quotePath=true ls-files -o "${excl[@]}" 2>/dev/null)" || retired_block git-unreadable || return
  while IFS= read -r rel; do
    [[ -z "$rel" || "$rel" == .claude/settings.local.json ]] || retired_block ignored-file "$rel" || return
  done <<<"$out"
}

retired_no_archive() {
  local archives
  archives="$(recovery_dir "$1" "$state_dir")"
  [[ -z "$(compgen -G "$archives/*.tar.gz")" ]] || retired_block recovery-archive "$archives"
}

retired_tips() {
  local head
  git -C "$1" for-each-ref --format='%(refname) %(objectname)' || return 1
  if head="$(git -C "$1" rev-parse -q --verify HEAD)"; then printf 'HEAD %s\n' "$head"; fi
}

retired_unpublished_ref() {
  local dir="$1" bare="$2" ref oid tips tags
  tips="$(retired_tips "$dir")" || {
    printf 'unreadable refs'
    return 0
  }
  tags=$'\n'"$(git -C "$bare" for-each-ref --format='%(objectname)' refs/tags)"$'\n'
  while read -r ref oid; do
    [[ -n "$ref" && "$ref" != refs/remotes/origin/* && "$ref" != refs/prefetch/remotes/origin/* ]] || continue
    if [[ "$(git -C "$dir" cat-file -t "$oid" 2>/dev/null)" == tag && "$tags" != *$'\n'"$oid"$'\n'* ]] ||
      ! git -C "$dir" rev-parse -q --verify "$oid^{commit}" >/dev/null 2>&1 ||
      ! oid="$(git -C "$bare" rev-list --max-count=1 "$oid" --not --all 2>/dev/null)" || [[ -n "$oid" ]]; then
      printf '%s' "$ref"
      return 0
    fi
  done <<<"$tips"
  return 1
}

# Why: a temporary repository that borrows the clone's objects lets a dry run fetch GitHub's refs without changing the clone.
retired_all_published() {
  local dir="$1" bare objects refs ref=""
  bare="$(mktemp -d)" || retired_block github-fetch-failed || return
  objects="$(git -C "$dir" rev-parse --path-format=absolute --git-path objects)"
  git init -q --bare "$bare" && printf '%s\n' "$objects" >"$bare/objects/info/alternates"
  for refs in 'refs/heads/*' 'refs/tags/*' 'refs/pull/*/head'; do
    if ! with_timeout "$fetch_timeout" git -C "$bare" fetch -q --no-tags "https://github.com/$2.git" "+$refs:$refs" >/dev/null 2>&1; then
      rm -rf -- "$bare"
      retired_block github-fetch-failed
      return
    fi
    ref="$(retired_unpublished_ref "$dir" "$bare")" || break
  done
  rm -rf -- "$bare"
  [[ -z "$ref" ]] || retired_block unpublished "$ref"
}

retired_unused() {
  local repo="$1" branch head rc=0
  local -A cand_locked=()
  branch="$(git -C "$repo" symbolic-ref -q HEAD)" && branch="${branch#refs/heads/}" || branch="(detached)"
  head="$(git -C "$repo" rev-parse -q --verify HEAD)"
  if ! $dry_run; then
    IN_USE_WIN_PROCS="" in_use_collect_report "$in_use_report" "$idle_minutes" "$caller_sid" "$proc_root" "$now" &&
      in_use_verify_report "$in_use_report" || retired_block in-use-check-failed || return
  fi
  worktree_removal_guard "$repo" "$branch" "$head" || rc=$?
  ((rc == 0)) || retired_block "$guard_reason" || return
  [[ -n "${2:-}" ]] || return 0
  in_use_match_source "$in_use_report" "$2" >/dev/null 2>&1 || rc=$?
  case "$rc" in
    0) retired_block process-entered ;;
    1) ;;
    *) retired_block in-use-check-failed ;;
  esac
}

retired_remove() {
  local dir="$1" slug="$2" why="$3" before kib aside doomed
  aside="${dir%/*}/$RETIRED_ASIDE_PREFIX${dir##*/}"
  doomed="${dir%/*}/$RETIRED_DELETING_PREFIX${dir##*/}"
  before="$(retired_local_state "$dir")"
  if ! { retired_no_worktree "$dir" && retired_files_clean "$dir" && retired_no_archive "$dir" && retired_unused "$dir" && retired_all_published "$dir" "$slug"; }; then
    retired_skip "$RETIRED_REASON" "$dir" "$RETIRED_DETAIL"
    return 0
  fi
  kib="$(tree_kib "$dir")"
  if $dry_run; then
    printf '  would remove clone %s (%s, %s KiB)\n' "$dir" "$why" "$kib"
    return 0
  fi
  if [[ -e "$aside" || -e "$doomed" ]] || ! mv -- "$dir" "$aside" 2>/dev/null; then
    retired_skip process-entered "$dir" "it cannot be renamed"
    return 0
  fi
  if ! { retired_no_worktree "$aside" && retired_files_clean "$aside" && retired_unused "$aside" "$dir" && [[ "$(retired_local_state "$aside")" == "$before" ]]; }; then
    mv -- "$aside" "$dir" || return 1
    retired_skip "${RETIRED_REASON:-changed}" "$dir" "it changed during the check"
    return 0
  fi
  mv -- "$aside" "$doomed" && rm -rf -- "$doomed" || return 1
  printf '  removed clone %s (%s, %s KiB)\n' "$dir" "$why" "$kib"
  rmdir -- "${dir%/*}" 2>/dev/null || true
}

# Invariant: only a clone that passed the second check gets the deleting prefix; one that is only set aside goes back.
retired_finish_interrupted() {
  local aside dir rc=0
  for aside in "$1"/github.com/*/"$RETIRED_DELETING_PREFIX"*; do rm -rf -- "$aside" || rc=1; done
  for aside in "$1"/github.com/*/"$RETIRED_ASIDE_PREFIX"*; do
    [[ -d "$aside" && ! -L "$aside" ]] || continue
    dir="${aside%/*}/${aside##*/"$RETIRED_ASIDE_PREFIX"}"
    if [[ -e "$dir" ]]; then
      printf '  FAILED: %s and %s both exist; delete the one you do not need\n' "$aside" "$dir"
      rc=1
    else
      mv -- "$aside" "$dir" || rc=1
    fi
  done
  return "$rc"
}

retired_set_origin() {
  local dir="$1" old="$2" new="$3" url
  if $dry_run; then
    printf '  would point origin of %s at %s\n' "$dir" "$new"
    return 0
  fi
  url="$(git -C "$dir" config --get remote.origin.url)"
  git -C "$dir" remote set-url origin "${url%"$old"*}$new${url##*"$old"}" || return 1
  printf '  pointed origin of %s at %s\n' "$dir" "$new"
}

retired_rename() {
  local dir="$1" old="$2" new="$3" target="$4" archives moved
  if ! { retired_no_worktree "$dir" && retired_unused "$dir"; }; then
    retired_skip "$RETIRED_REASON" "$dir" "$RETIRED_DETAIL"
    return 0
  fi
  if $dry_run; then
    printf '  would rename clone %s to %s\n' "$dir" "$target"
    return 0
  fi
  archives="$(recovery_dir "$dir" "$state_dir")"
  moved="$(recovery_dir "$target" "$state_dir")"
  [[ "$archives" != "$dir"/* && -d "$archives" ]] || archives=""
  if [[ -n "$archives" && -e "$moved" ]]; then
    retired_skip archive-taken "$dir" "$moved"
    return 0
  fi
  mkdir -p -- "${target%/*}" || return 1
  [[ -z "$archives" ]] || mv -- "$archives" "$moved" || return 1
  if [[ -e "$target" ]] || ! mv -- "$dir" "$target" 2>/dev/null; then
    [[ -z "$archives" ]] || mv -- "$moved" "$archives" || return 1
    retired_skip process-entered "$dir" "it cannot be renamed"
    return 0
  fi
  printf '  renamed clone %s to %s\n' "$dir" "$target"
  rmdir -- "${dir%/*}" 2>/dev/null || true
  [[ "${old,,}" == "${new,,}" ]] || retired_set_origin "$target" "$old" "$new"
}

retired_judge() {
  local root="$1" dir="$2" slug="$3" origin="$4" status now_slug admin o_status o_slug target
  IFS=$'\t' read -r status now_slug admin <<<"${answer_for[$slug]}"
  IFS=$'\t' read -r o_status o_slug _ <<<"${answer_for[$origin]}"
  target="$root/github.com/$now_slug"
  if [[ "$o_status" == not-found ]]; then
    retired_skip not-found "$dir"
  elif [[ "$status" == not-found || "$now_slug" != "$o_slug" ]]; then
    retired_skip other-origin "$dir" "origin is $origin"
  elif [[ "$status" == active && "${slug,,}" == "${now_slug,,}" && "${origin,,}" == "${now_slug,,}" ]]; then
    return 0
  elif [[ "$admin" != true ]]; then
    retired_skip not-administered "$dir"
  elif [[ "$status" == archived ]]; then
    $dry_run || recovery_expire "$dir" "$(recovery_dir "$dir" "$state_dir")" "$now"
    retired_remove "$dir" "$now_slug" "archived on GitHub"
  elif [[ "${slug,,}" == "${now_slug,,}" ]]; then
    retired_set_origin "$dir" "$origin" "$now_slug"
  elif [[ ! -e "$target" ]]; then
    retired_rename "$dir" "$origin" "$now_slug" "$target"
  elif [[ -d "$target/.git" && "$(retired_origin_slug "$target")" =~ ^("$now_slug"|"$origin")$ ]]; then
    retired_remove "$dir" "$now_slug" "renamed to $now_slug, which has its own clone"
  else
    retired_skip target-taken "$dir" "$target"
  fi
}

retired_clones_run() (
  local root dir slug origin rc=0 checked=0 retired_kept=0 i=0 answer
  local -a dirs=() slugs=()
  local -A origin_for=() answer_for=()
  root="$(canon_dir "$1")" || {
    printf 'retired clones: %s does not resolve\n' "$1"
    return 1
  }
  printf 'retired clones: %s\n' "$root"
  shopt -s nullglob dotglob
  $dry_run || retired_finish_interrupted "$root" || rc=1
  for dir in "$root"/github.com/*/*; do
    [[ -d "$dir" && ! -L "$dir" && "${dir##*/}" != "$RETIRED_ASIDE_PREFIX"* && "${dir##*/}" != "$RETIRED_DELETING_PREFIX"* ]] || continue
    checked=$((checked + 1))
    slug="${dir#"$root/github.com/"}"
    if [[ ! -d "$dir/.git" || -L "$dir/.git" ]]; then
      retired_skip not-a-clone "$dir"
    elif ! origin="$(retired_origin_slug "$dir")" || ! retired_slug "https://github.com/$slug" >/dev/null; then
      retired_skip other-origin "$dir" "origin is not a github.com repository"
    else
      dirs+=("$dir")
      origin_for["$dir"]="$origin"
      for slug in "$slug" "$origin"; do
        [[ -z "${answer_for[$slug]+x}" ]] || continue
        answer_for["$slug"]=""
        slugs+=("$slug")
      done
    fi
  done
  shopt -u nullglob dotglob
  ((${#dirs[@]} > 0)) || return "$rc"
  answer="$(retired_ask_github "${slugs[@]}")" || {
    printf '  skip all: GitHub did not answer completely, so nothing was changed. Fix: gh auth status\n'
    return "$rc"
  }
  while IFS= read -r slug; do
    answer_for["${slugs[i]}"]="${slug%$'\r'}"
    i=$((i + 1))
  done <<<"$answer"
  for dir in "${dirs[@]}"; do
    RETIRED_REASON="" RETIRED_DETAIL=""
    retired_judge "$root" "$dir" "${dir#"$root/github.com/"}" "${origin_for[$dir]}" || {
      printf '  FAILED to finish %s; the next run tries again\n' "$dir"
      rc=1
    }
  done
  printf 'retired clones: checked %s folders, kept %s with a reason\n' "$checked" "$retired_kept"
  return "$rc"
)
