#!/usr/bin/env bash
case "$0" in
  */*) here="${0%/*}" ;;
  *) here=. ;;
esac
case "$here" in
  [\\/]* | [A-Za-z]:[\\/]*) ;;
  *) here="$PWD/$here" ;;
esac
lib="$here/check-lib.sh"
# shellcheck source=check-lib.sh
. "$lib" || exit 1
# shellcheck source=components/check-defaults/git-hook-budget.sh
. "$here/../../check-defaults/git-hook-budget.sh" || exit 1

set -uo pipefail
checks_init pre-push "$@" || exit 0
[[ -s "$CHECKS_TMP/push-ranges" ]] || exit 0
repo_root="$PWD"

DEFAULT_PRE_COMMIT_SKIP='actionlint,ast-grep,biome,comment-lint,editorconfig,exec-bit,markdownlint,policy-ratchets,pre-commit-content,ruff,shellcheck,typos,yamllint'
profile="${STANDARDS_PRE_PUSH_PREFLIGHT_PROFILE:-fast}"
only="${STANDARDS_PRE_PUSH_PREFLIGHT_ONLY:-}"
if [[ "${STANDARDS_PRE_PUSH_PREFLIGHT_SKIP+set}" == set ]]; then
  skip_checks="$STANDARDS_PRE_PUSH_PREFLIGHT_SKIP"
elif [[ -n "$only" ]]; then
  skip_checks=""
else
  skip_checks="$DEFAULT_PRE_COMMIT_SKIP"
fi
# Why: without a user config, gh-preflight reads the yamllint and hadolint rules from this folder.
export STANDARDS_DIR="${STANDARDS_DIR:-${here%/components/lefthook/lib}}"
read_git_hook_budget_ms GH_PREFLIGHT_BUDGET_MS || exit 1
export GH_PREFLIGHT_BUDGET_MS

preflight_cmd=()

to_abs_path() {
  local p="$1"
  case "$p" in
    [\\/]* | [A-Za-z]:[\\/]*) printf '%s' "$p" ;;
    *) printf '%s/%s' "$repo_root" "${p#./}" ;;
  esac
}

resolve_preflight_cmd() {
  local bin="" candidate="" dir=""
  local -a dirs=()

  if bin="$(command -v gh-preflight 2>/dev/null)" && [[ -f "$bin" && -x "$bin" ]]; then
    preflight_cmd=("$(to_abs_path "$bin")")
    return 0
  fi

  if [[ -n "${XDG_DATA_HOME:-}" ]]; then
    dirs+=("$XDG_DATA_HOME/gh/extensions/gh-preflight")
  elif [[ -n "${LOCALAPPDATA:-}" ]]; then
    dirs+=("$LOCALAPPDATA/GitHub CLI/extensions/gh-preflight")
    if [[ -n "${HOME:-}" ]]; then
      dirs+=("$HOME/.local/share/gh/extensions/gh-preflight")
    fi
  elif [[ -n "${HOME:-}" ]]; then
    dirs+=("$HOME/.local/share/gh/extensions/gh-preflight")
  fi

  for dir in ${dirs[@]+"${dirs[@]}"}; do
    for candidate in "$dir/gh-preflight" "$dir/gh-preflight.exe"; do
      if [[ -f "$candidate" && -x "$candidate" ]]; then
        preflight_cmd=("$(to_abs_path "$candidate")")
        return 0
      fi
    done
  done

  if bin="$(command -v gh 2>/dev/null)" && "$bin" preflight --help >/dev/null 2>&1; then
    preflight_cmd=("$(to_abs_path "$bin")" preflight)
    return 0
  fi
  return 1
}

# Why: gh-preflight v0.12.0 exits 0 when the tool of a check is missing; later versions exit 3.
run_preflight() {
  local output rc
  output="$("$@" 2>&1)"
  rc=$?
  printf '%s\n' "$output" >&2
  if ((rc == 0)) && [[ "$output" == *'[skip] '*' (capability-unavailable: '* ]]; then
    printf 'FAIL: a tool that the pushed files need is missing, so these checks did not run. Not a fix: bypassing the hook.\n' >&2
    "$@" --json 2>/dev/null |
      sed -n '/"reason": "capability-unavailable: /,/"remediation": /{
        s/^ *"reason": "[a-z-]*: \([a-z0-9-]*\) not found on PATH",\{0,1\}$/  \1 missing. Install: mise use -g \1/p
        s/^ *"re[a-z]*": "\(.*\)",\{0,1\}$/  \1/p
      }' >&2
    return 1
  fi
  return "$rc"
}

status=0
tip_idx=0
checked_preflight=""
head_checked=""
head_sha=""
dirty_tree=""

while read -r base tip; do
  [[ -n "$base" && -n "$tip" ]] || continue
  raw_paths="$CHECKS_TMP/preflight-changed-$tip_idx"
  git -c core.quotePath=false diff --name-only -z --diff-filter=ACMR "$base" "$tip" -- >"$raw_paths" 2>/dev/null || {
    checks_tool_failed git "$?" 'listing branch-changed files'
    exit 1
  }
  if [[ ! -s "$raw_paths" ]]; then
    tip_idx=$((tip_idx + 1))
    continue
  fi

  if [[ -z "$checked_preflight" ]]; then
    if ! resolve_preflight_cmd; then
      checks_missing_tool gh-preflight 'gh extension install melodic-software/gh-preflight' 'the checks of the pushed files'
    fi
    # Why: with the hook's GIT_DIR, "git init" in a check marks this clone as bare.
    while IFS= read -r hook_variable; do unset "$hook_variable"; done < <(git rev-parse --local-env-vars)
    checked_preflight=1
  fi

  if [[ -z "$head_checked" ]]; then
    head_sha="$(git -C "$repo_root" rev-parse --verify --quiet HEAD 2>/dev/null || true)"
    dirty_tree="$(git -C "$repo_root" status --porcelain 2>/dev/null || true)"
    head_checked=1
  fi

  cmd=("${preflight_cmd[@]}" check --changed --profile="$profile")
  if git -C "$repo_root" rev-parse --verify --quiet "${base}^{commit}" >/dev/null 2>&1 &&
    git -C "$repo_root" merge-base --is-ancestor "$base" "$tip" 2>/dev/null; then
    cmd+=(--base "$base")
  fi
  if [[ -n "$only" ]]; then
    cmd+=(--only "$only")
  fi
  if [[ -n "$skip_checks" ]]; then
    cmd+=(--skip "$skip_checks")
  fi

  if [[ "$tip" == "$head_sha" && -z "$dirty_tree" ]]; then
    (cd "$repo_root" && run_preflight "${cmd[@]}")
    rc=$?
  else
    tip_dir="$CHECKS_TMP/preflight-tip-$tip_idx"
    if ! git -C "$repo_root" worktree add --detach --quiet "$tip_dir" "$tip" >/dev/null 2>&1; then
      checks_tool_failed git "$?" "checking out pushed commit $tip"
      exit 1
    fi
    (cd "$tip_dir" && run_preflight "${cmd[@]}")
    rc=$?
    git -C "$repo_root" worktree remove --force "$tip_dir" >/dev/null 2>&1 || rm -rf -- "$tip_dir"
  fi

  ((rc == 0)) || status=$rc
  tip_idx=$((tip_idx + 1))
done <"$CHECKS_TMP/push-ranges"

exit "$status"
