#!/usr/bin/env bash
set -uo pipefail
unset GIT_SSH GIT_SSH_COMMAND

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEST_TMPDIR="$(mktemp -d)" || exit 2
trap 'rm -rf "$TEST_TMPDIR"' EXIT
# shellcheck source=../test-helpers.sh
source "$SCRIPT_DIR/../test-helpers.sh"

ran() {
  local out=""
  for marker in ext fsmonitor hook local-ssh user-ssh; do
    [[ ! -e "$TEST_TMPDIR/$marker" ]] || out+="$marker "
    rm -f "$TEST_TMPDIR/$marker"
  done
  printf '%s' "${out% }"
}
for marker in ext fsmonitor hook local-ssh user-ssh; do
  printf '#!/bin/sh\n: >"%s"\nexit 1\n' "$TEST_TMPDIR/$marker" >"$TEST_TMPDIR/$marker.sh"
  chmod +x "$TEST_TMPDIR/$marker.sh"
done

REPO="$(mkrepo)"
mkdir "$TEST_TMPDIR/hooks"
cp "$TEST_TMPDIR/hook.sh" "$TEST_TMPDIR/hooks/reference-transaction"
git -C "$REPO" config core.fsmonitor "$TEST_TMPDIR/fsmonitor.sh"
git -C "$REPO" config core.hooksPath "$TEST_TMPDIR/hooks"
git -C "$REPO" config core.sshCommand "$TEST_TMPDIR/local-ssh.sh"
git -C "$REPO" config protocol.ext.allow always
printf '[core]\n\tsshCommand = %s\n' "$TEST_TMPDIR/user-ssh.sh" >"$TEST_TMPDIR/user.gitconfig"

use_hostile_repo() {
  git -C "$REPO" status
  git -C "$REPO" update-ref refs/heads/other HEAD
  git -C "$REPO" ls-remote "ext::$TEST_TMPDIR/ext.sh"
  git -C "$REPO" ls-remote ssh://127.0.0.1:1/repo.git
} >/dev/null 2>&1

use_hostile_repo
assert_eq "control: without the hardened settings every program that the repository names runs" "ext fsmonitor hook local-ssh" "$(ran)"

# shellcheck source=worktree-run.sh
source "$SCRIPT_DIR/worktree-run.sh"
export GIT_CONFIG_GLOBAL="$TEST_TMPDIR/user.gitconfig"
worktree_harden_git core.packedGitLimit=1m
git -C "$REPO" update-ref -d refs/heads/other
use_hostile_repo
assert_eq "hardened: only the user's own ssh command runs" "user-ssh" "$(ran)"
assert_eq "hardened: a setting that the caller adds applies" "1m" "$(git -C "$REPO" config --get core.packedGitLimit)"

mkdir -p "$TEST_TMPDIR/roots/a b"
real_root="$(cd "$TEST_TMPDIR/roots/a b" && pwd -P)"
roots=()
worktree_canon_roots roots "$TEST_TMPDIR/roots/a b" "$TEST_TMPDIR/roots/missing" "$TEST_TMPDIR/roots/a b/../a b" >"$TEST_TMPDIR/said"
assert_eq "two names of one root count once, and a missing root is left out" "$real_root" "$(printf '%s\n' "${roots[@]}")"
assert_contains "the missing root is named" "$(<"$TEST_TMPDIR/said")" "$TEST_TMPDIR/roots/missing does not resolve"

[[ $FAILED -eq 0 ]] || exit 1
