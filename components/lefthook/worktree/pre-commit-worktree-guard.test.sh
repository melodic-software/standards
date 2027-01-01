#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECK="$HERE/pre-commit-worktree-guard.sh"
PLUGIN="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$PLUGIN/../.." && pwd)"

# shellcheck source=../lib/git-hooks-test-helpers.sh
source "$PLUGIN/lib/git-hooks-test-helpers.sh"
isolate_git
pick_posix_sh

n=0
new_repo() {
  local default_branch="${1:-main}" with_origin="${2:-yes}"
  n=$((n + 1))
  REPO="$WORK/r$n"
  git init -q -b "$default_branch" "$REPO"
  git -C "$REPO" config user.name "Jane Doe"
  git -C "$REPO" config user.email "jane@melodic.software"
  git -C "$REPO" config commit.gpgsign false
  printf 'seed\n' >"$REPO/notes.md"
  git -C "$REPO" add notes.md
  git -C "$REPO" commit -q -m "chore: seed" --no-verify
  if [[ "$with_origin" == "yes" ]]; then
    git init -q --bare -b "$default_branch" "$WORK/r$n.git"
    git -C "$REPO" remote add origin "$WORK/r$n.git"
    git -C "$REPO" push -q --no-verify origin "$default_branch" 2>/dev/null
    git -C "$REPO" remote set-head origin "$default_branch" >/dev/null
  fi
}

run_guard() {
  local dir="$1"
  shift
  local out rc
  out="$(cd "$dir" && env -u CI -u GITHUB_ACTIONS "$@" "$SH" "$CHECK" 2>&1)"
  rc=$?
  printf '%s|%s' "$rc" "$out"
}

new_repo main yes
out="$(run_guard "$REPO")"
expect "blocks committing on main in main checkout" "1|yes|yes|no" \
  "${out%%|*}|$(says "$out" "Fix: create a dedicated linked worktree")|$(says "$out" "Not a fix:")|$(grep -qi 'no-verify' <<<"$out" && echo yes || echo no)"

mkdir "$WORK/old-git"
cat >"$WORK/old-git/git" <<EOF
#!/bin/sh
for arg; do
  shift
  case "\$arg" in
    --path-format=*) set -- "\$@" --echoed ;;
    *) set -- "\$@" "\$arg" ;;
  esac
done
"$(command -v git)" "\$@" | sed 's/^--echoed\$/--path-format=absolute/'
EOF
chmod +x "$WORK/old-git/git"
out="$(run_guard "$REPO" PATH="$WORK/old-git:$PATH")"
expect "blocks main in the main checkout with a Git that prints --path-format back" "1|yes" \
  "${out%%|*}|$(says "$out" "default branch main in main checkout")"

WT="$WORK/wt-$n"
git -C "$REPO" worktree add -q -b feat/sample "$WT" origin/main
expect "passes in a linked worktree created per Fix guidance" "0|" "$(run_guard "$WT")"

git -C "$REPO" switch -q -c feat/single-clone
expect "passes on a feature branch in a single-clone checkout" "0|" "$(run_guard "$REPO")"

new_repo master no
out="$(run_guard "$REPO")"
expect "blocks master fallback in main checkout without origin/HEAD" "1|yes" \
  "${out%%|*}|$(says "$out" "default branch master in main checkout")"

new_repo trunk yes
out="$(run_guard "$REPO")"
expect "blocks custom default branch resolved from origin/HEAD" "1|yes" \
  "${out%%|*}|$(says "$out" "default branch trunk in main checkout")"
git -C "$REPO" switch -q -c main
expect "allows branch named main when origin/HEAD points to trunk" "0|" "$(run_guard "$REPO")"

UNBORN="$WORK/unborn"
git init -q -b main "$UNBORN"
expect "allows initial commit on unborn HEAD" "0|" "$(run_guard "$UNBORN")"

new_repo main yes
git -C "$REPO" checkout -q --detach HEAD
expect "allows detached HEAD (rebase or bisect state)" "0|" "$(run_guard "$REPO")"

new_repo main yes
expect "allows CI=true exemption" "0|" "$(run_guard "$REPO" CI=true)"
expect "allows GITHUB_ACTIONS=true exemption" "0|" "$(run_guard "$REPO" GITHUB_ACTIONS=true)"

PARENT="$WORK/parent-sub"
SUB_SRC="$WORK/sub-src"
git init -q -b main "$SUB_SRC"
git -C "$SUB_SRC" config user.name "Jane Doe"
git -C "$SUB_SRC" config user.email "jane@melodic.software"
printf 'sub\n' >"$SUB_SRC/a.txt"
git -C "$SUB_SRC" add a.txt
git -C "$SUB_SRC" commit -q -m "chore: sub" --no-verify
git init -q -b main "$PARENT"
git -C "$PARENT" config user.name "Jane Doe"
git -C "$PARENT" config user.email "jane@melodic.software"
git -C "$PARENT" -c protocol.file.allow=always submodule add -q "$SUB_SRC" sub
expect "allows commits inside a git submodule checkout" "0|" "$(run_guard "$PARENT/sub")"

if command -v lefthook >/dev/null 2>&1; then
  new_repo main yes
  REMOTE="$WORK/remote"
  mkdir -p "$REMOTE/components/lefthook" "$REMOTE/.lefthook/pre-commit"
  cp -R "$PLUGIN"/{lib,worktree,guardrails-hooks.yaml,guardrails.yaml} "$REMOTE/components/lefthook"
  cp "$ROOT/.lefthook/pre-commit/standards-pre-commit-worktree-guard.sh" "$REMOTE/.lefthook/pre-commit/"
  git init -q -b main "$REMOTE"
  git -C "$REMOTE" config user.name "Jane Doe"
  git -C "$REMOTE" config user.email "jane@melodic.software"
  git -C "$REMOTE" add -A
  git -C "$REMOTE" commit -q -m "chore: remote" --no-verify
  printf 'remotes:\n  - git_url: %s\n    configs:\n      - components/lefthook/guardrails-hooks.yaml\n' "$REMOTE" >"$REPO/lefthook.yml"
  out="$(cd "$REPO" && env -u CI -u GITHUB_ACTIONS lefthook run pre-commit --job standards-pre-commit-worktree-guard 2>&1)"
  rc=$?
  expect "end-to-end lefthook run blocks main checkout commit" "1|yes" \
    "$rc|$(says "$out" "Fix: create a dedicated linked worktree")"
  WT_LH="$WORK/wt-lh"
  git -C "$REPO" worktree add -q -b feat/lh-ok "$WT_LH" origin/main
  cp "$REPO/lefthook.yml" "$WT_LH/lefthook.yml"
  out="$(cd "$WT_LH" && env -u CI -u GITHUB_ACTIONS lefthook run pre-commit --job standards-pre-commit-worktree-guard 2>&1)"
  rc=$?
  expect "end-to-end lefthook run passes in linked worktree" "0" "$rc"
else
  echo "SKIP: lefthook not installed" >&2
fi

echo "pre-commit-worktree-guard: $PASS passed, $FAIL failed"
((FAIL == 0))
