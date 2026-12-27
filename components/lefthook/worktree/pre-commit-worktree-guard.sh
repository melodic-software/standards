#!/bin/sh
set -eu

if [ "${CI:-}" = "true" ] || [ "${GITHUB_ACTIONS:-}" = "true" ]; then
  exit 0
fi

if ! git rev-parse --verify --quiet HEAD >/dev/null 2>&1; then
  exit 0
fi

if [ "$(git rev-parse --is-bare-repository 2>/dev/null || printf 'false')" = "true" ]; then
  exit 0
fi

branch="$(git symbolic-ref --quiet --short HEAD 2>/dev/null)" || exit 0

superproject="$(git rev-parse --show-superproject-working-tree 2>/dev/null || true)"
if [ -n "$superproject" ]; then
  exit 0
fi

git_dir="$(git rev-parse --path-format=absolute --git-dir 2>/dev/null)" || exit 0
git_common_dir="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || exit 0
if [ "$git_dir" != "$git_common_dir" ]; then
  exit 0
fi

origin_head="$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)"
default_branch="${origin_head#origin/}"
is_default=0
if [ -n "$default_branch" ]; then
  if [ "$branch" = "$default_branch" ]; then
    is_default=1
  fi
elif [ "$branch" = "main" ] || [ "$branch" = "master" ]; then
  is_default=1
fi

if [ "$is_default" -eq 0 ]; then
  exit 0
fi

top="$(git rev-parse --show-toplevel 2>/dev/null || printf '.')"
printf 'guardrails: committing on default branch %s in main checkout %s. Fix: create a dedicated linked worktree (git worktree add <worktree-path> -b <type>/<slug> origin/%s), move staged changes there, and commit from the worktree. Not a fix: committing in the main checkout, switching branches in the main checkout, or skipping hooks.\n' \
  "$branch" "$top" "$branch" >&2
exit 1
