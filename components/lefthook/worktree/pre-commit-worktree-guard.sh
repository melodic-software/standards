#!/bin/sh
set -eu

if [ "${CI:-}" = "true" ] || [ "${GITHUB_ACTIONS:-}" = "true" ]; then
  exit 0
fi

# Why: a process start takes about 25 ms on Windows, and in a linked worktree this one decides.
repository="$(git rev-parse --is-bare-repository --path-format=absolute --git-dir --git-common-dir --show-superproject-working-tree 2>/dev/null)" || exit 0
# Invariant: Git before 2.31 does not know --path-format and prints it as a line of its own.
case "$repository" in
  *--path-format=*) repository="${repository%%--path-format=*}${repository#*--path-format=absolute?}" ;;
  *) ;;
esac
{
  read -r is_bare
  read -r git_dir
  read -r git_common_dir
  read -r superproject || superproject=""
} <<EOF
$repository
EOF
if [ "$is_bare" = "true" ] || [ "$git_dir" != "$git_common_dir" ] || [ -n "$superproject" ]; then
  exit 0
fi

branch="$(git symbolic-ref --quiet --short HEAD 2>/dev/null)" || exit 0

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

if [ "$is_default" -eq 0 ] || ! git rev-parse --verify --quiet HEAD >/dev/null 2>&1; then
  exit 0
fi

top="$(git rev-parse --show-toplevel 2>/dev/null || printf '.')"
printf 'guardrails: committing on default branch %s in main checkout %s. Fix: create a dedicated linked worktree (git worktree add <worktree-path> -b <type>/<slug> origin/%s), move staged changes there, and commit from the worktree. Not a fix: committing in the main checkout, switching branches in the main checkout, or skipping hooks.\n' \
  "$branch" "$top" "$branch" >&2
exit 1
