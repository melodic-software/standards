#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG
unset AGENT_SESSION_ID ANTIGRAVITY_CONVERSATION_ID CODEX_THREAD_ID CLAUDE_CODE_SESSION_ID CLAUDE_SESSION_ID

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && printf '%s\n' "$PWD")"
SUT="$SCRIPT_DIR/worktree-claim.sh"
TEST_TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TEST_TMPDIR"' EXIT

# shellcheck source=test-helpers.sh
source "$SCRIPT_DIR/test-helpers.sh"

REPO="$(mkrepo)"
WT="$TEST_TMPDIR/wt-env"
git -C "$REPO" worktree add -q -b feat/env-session "$WT" HEAD >/dev/null 2>&1

run_claim() {
  env -u AGENT_SESSION_ID -u ANTIGRAVITY_CONVERSATION_ID -u CODEX_THREAD_ID \
    -u CLAUDE_CODE_SESSION_ID -u CLAUDE_SESSION_ID bash "$SUT" "$@"
}

for pair in \
  "AGENT_SESSION_ID:agent-01" \
  "ANTIGRAVITY_CONVERSATION_ID:agy-02" \
  "CODEX_THREAD_ID:codex-03" \
  "CLAUDE_CODE_SESSION_ID:cc-04" \
  "CLAUDE_SESSION_ID:claude-05"; do
  var="${pair%%:*}"
  sid="${pair#*:}"

  out="$(env -u AGENT_SESSION_ID -u ANTIGRAVITY_CONVERSATION_ID -u CODEX_THREAD_ID \
    -u CLAUDE_CODE_SESSION_ID -u CLAUDE_SESSION_ID "$var=$sid" \
    bash "$SUT" claim "$WT" --repo-dir "$REPO" 2>&1)"
  assert_exit "$var: claim exits 0" 0 "$?"
  assert_contains "$var: lock reason records session id" "$out" "session $sid since "

  out="$(env -u AGENT_SESSION_ID -u ANTIGRAVITY_CONVERSATION_ID -u CODEX_THREAD_ID \
    -u CLAUDE_CODE_SESSION_ID -u CLAUDE_SESSION_ID "$var=$sid" \
    bash "$SUT" check-enter "$WT" --repo-dir "$REPO" 2>&1)"
  assert_exit "$var: check-enter recognizes own claim" 0 "$?"
  assert_contains "$var: check-enter reports CLAIMED" "$out" "CLAIMED:"

  out="$(env -u AGENT_SESSION_ID -u ANTIGRAVITY_CONVERSATION_ID -u CODEX_THREAD_ID \
    -u CLAUDE_CODE_SESSION_ID -u CLAUDE_SESSION_ID "$var=$sid" \
    bash "$SUT" release "$WT" --repo-dir "$REPO" 2>&1)"
  assert_exit "$var: release unlocks own claim" 0 "$?"
  assert_contains "$var: release confirms path" "$out" "released "
done

check_precedence() {
  local label="$1" expected="$2"
  shift 2
  local out
  out="$(env -u AGENT_SESSION_ID -u ANTIGRAVITY_CONVERSATION_ID -u CODEX_THREAD_ID \
    -u CLAUDE_CODE_SESSION_ID -u CLAUDE_SESSION_ID "$@" 2>&1)"
  assert_exit "$label: claim exits 0" 0 "$?"
  assert_contains "$label: picks $expected" "$out" "session $expected since "
  git -C "$REPO" worktree unlock "$WT" >/dev/null 2>&1
}

check_precedence "--session-id overrides all env vars" "cli-win" \
  CLAUDE_CODE_SESSION_ID=cc-1 CLAUDE_SESSION_ID=claude-1 \
  AGENT_SESSION_ID=agent-1 ANTIGRAVITY_CONVERSATION_ID=agy-1 CODEX_THREAD_ID=codex-1 \
  bash "$SUT" claim "$WT" --repo-dir "$REPO" --session-id cli-win

check_precedence "live Claude session keeps CLAUDE_CODE_SESSION_ID over inherited CODEX_THREAD_ID" "cc-live" \
  CLAUDE_CODE_SESSION_ID=cc-live CODEX_THREAD_ID=codex-inherited \
  bash "$SUT" claim "$WT" --repo-dir "$REPO"

check_precedence "CLAUDE_CODE_SESSION_ID beats CLAUDE_SESSION_ID and inherited harness vars" "cc-win" \
  CLAUDE_CODE_SESSION_ID=cc-win CLAUDE_SESSION_ID=claude-1 \
  AGENT_SESSION_ID=agent-1 ANTIGRAVITY_CONVERSATION_ID=agy-1 CODEX_THREAD_ID=codex-1 \
  bash "$SUT" claim "$WT" --repo-dir "$REPO"

check_precedence "CLAUDE_SESSION_ID beats inherited harness vars" "claude-win" \
  CLAUDE_SESSION_ID=claude-win AGENT_SESSION_ID=agent-1 \
  ANTIGRAVITY_CONVERSATION_ID=agy-1 CODEX_THREAD_ID=codex-1 \
  bash "$SUT" claim "$WT" --repo-dir "$REPO"

check_precedence "AGENT_SESSION_ID beats ANTIGRAVITY and CODEX vars" "agent-win" \
  AGENT_SESSION_ID=agent-win ANTIGRAVITY_CONVERSATION_ID=agy-1 CODEX_THREAD_ID=codex-1 \
  bash "$SUT" claim "$WT" --repo-dir "$REPO"

check_precedence "ANTIGRAVITY_CONVERSATION_ID beats CODEX_THREAD_ID" "agy-win" \
  ANTIGRAVITY_CONVERSATION_ID=agy-win CODEX_THREAD_ID=codex-1 \
  bash "$SUT" claim "$WT" --repo-dir "$REPO"

check_precedence "unexpanded placeholders fall through to CODEX_THREAD_ID" "codex-fallback" \
  'CLAUDE_CODE_SESSION_ID=${CLAUDE_CODE_SESSION_ID}' 'AGENT_SESSION_ID=${AGENT_SESSION_ID}' \
  'ANTIGRAVITY_CONVERSATION_ID=${ANTIGRAVITY_CONVERSATION_ID}' CODEX_THREAD_ID=codex-fallback \
  bash "$SUT" claim "$WT" --repo-dir "$REPO"

out="$(run_claim release "$WT" --repo-dir "$REPO" 2>&1)"
assert_exit "release without session id exits 2" 2 "$?"
assert_contains "release error mentions AGENT_SESSION_ID" "$out" "AGENT_SESSION_ID"

out="$(run_claim take "$WT" --repo-dir "$REPO" 2>&1)"
assert_exit "take without session id exits 2" 2 "$?"
assert_contains "take error mentions AGENT_SESSION_ID" "$out" "AGENT_SESSION_ID"

out="$(env -u AGENT_SESSION_ID -u ANTIGRAVITY_CONVERSATION_ID -u CODEX_THREAD_ID \
  -u CLAUDE_CODE_SESSION_ID -u CLAUDE_SESSION_ID AGENT_SESSION_ID=take-agent \
  bash "$SUT" take "$WT" --repo-dir "$REPO" 2>&1)"
assert_exit "take with AGENT_SESSION_ID exits 0" 0 "$?"
assert_contains "take with AGENT_SESSION_ID records session" "$out" "session take-agent since "

git -C "$REPO" worktree unlock "$WT"
mkdir "$TEST_TMPDIR/broken"
printf '#!%s\n[[ "$*" != *" for-each-ref "* ]] || exit 128\nexec %q "$@"\n' "$BASH" "$(command -v git)" >"$TEST_TMPDIR/broken/git"
chmod +x "$TEST_TMPDIR/broken/git"
out="$(PATH="$TEST_TMPDIR/broken:$PATH" run_claim claim --all-unclaimed --repo-dir "$REPO" 2>&1)"
assert_exit "claim --all-unclaimed stops when git cannot list the branches" 5 "$?"
assert_eq "a failed branch listing claims nothing" "" "$(git -C "$REPO" worktree list --porcelain | grep '^locked')"
run_claim claim --all-unclaimed --repo-dir "$REPO" >/dev/null 2>&1
assert_exit "claim --all-unclaimed claims when git lists the branches" 0 "$?"

[[ $FAILED -eq 0 ]] || exit 1
