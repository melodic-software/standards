#!/usr/bin/env bash
set -uo pipefail
# shellcheck source=pre-commit-content-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/pre-commit-content-test-fixtures.sh"

big_file() { {
  printf 'token=%s\n' "$FAKE_GHP"
  big_lines
} >"$1"; }
new_repo
big_file "$REPO/big.log"
git -C "$REPO" add big.log
expect "a staged file that adds more than the cap passes unread and says so" "0|guardrails: big.log $OVER" "$(check "$REPO")"
expect "--worktree: a file that adds more than the cap passes unread and says so" "0|guardrails: big.log $OVER" "$(check "$REPO" --worktree)"

new_repo
big_file "$REPO/big.log"
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/big.bin"
big_lines >>"$REPO/big.bin"
git -C "$REPO" add big.log big.bin
git -C "$REPO" commit -q -m big --no-verify
printf 'clean addition\n' >>"$REPO/big.log"
git -C "$REPO" add big.log
expect "a clean line added to a file over the cap passes without a notice" "0|" "$(check "$REPO")"
expect "without gitleaks: a clean line added to a file over the cap passes without a notice" "0|" "$(check_without_gitleaks "$REPO")"
last="$(($(wc -l <"$REPO/big.log") + 1))"
printf 'token=%s see %s\n' "$FAKE_GHP" "$FAKE_LINUX" >>"$REPO/big.log"
want="1|big.log:$last: machine-specific path (Linux user path detected)
big.log:$last: secret or credential pattern: GitHub PAT
$HINT"
expect "--worktree: a token and a home path added to a file over the cap block, naming only that line" "$want" "$(check "$REPO" --worktree)"
git -C "$REPO" add big.log
expect "a token and a home path added to a file over the cap block, naming only that line" "$want" "$(check "$REPO")"
expect "without gitleaks: a token and a home path added to a file over the cap block, naming only that line" "$want" "$(check_without_gitleaks "$REPO")"
git -C "$REPO" reset -q --hard
printf 'x' >>"$REPO/big.bin"
git -C "$REPO" add big.bin
want="0|guardrails: big.bin is over 1048576 bytes and not text, so the content scan did not read it; check it for secrets and machine-specific paths yourself."
expect "a changed binary file over the cap passes unread and says so" "$want" "$(check "$REPO")"
expect "without gitleaks: a changed binary file over the cap passes unread and says so" "$want" "$(check_without_gitleaks "$REPO")"
expect "--worktree: a changed binary file over the cap passes unread and says so" "$want" "$(check "$REPO" --worktree)"

new_repo
big_lines >"$REPO/a\"b.log"
git -C "$REPO" add -A
git -C "$REPO" commit -q -m big --no-verify
printf 'token=%s\n' "$FAKE_GHP" >>"$REPO/a\"b.log"
git -C "$REPO" add -A
want="0|guardrails: a\"b.log is over 1048576 bytes and has a quote, a backslash or a control character in its name, so the content scan did not read it; check it for secrets and machine-specific paths yourself."
expect "without gitleaks: a file over the cap with a quote in its name passes unread and says so" "$want" "$(check_without_gitleaks "$REPO")"
expect "--worktree: a file over the cap with a quote in its name passes unread and says so" "$want" "$(check "$REPO" --worktree)"

new_repo
big_lines >"$REPO/big.log"
git -C "$REPO" add big.log
git -C "$REPO" commit -q -m big --no-verify
git -C "$REPO" switch -q -c side
printf 'side %s\n' "$FAKE_LINUX" >>"$REPO/big.log"
git -C "$REPO" commit -q -am side --no-verify
git -C "$REPO" switch -q main
printf 'main\n' >>"$REPO/notes.md"
git -C "$REPO" commit -q -am main --no-verify
git -C "$REPO" merge -q --no-commit --no-ff side >/dev/null 2>&1
printf 'token=%s\n' "$FAKE_GHP" >>"$REPO/big.log"
git -C "$REPO" add big.log
want="1|big.log:$(wc -l <"$REPO/big.log" | tr -d ' '): secret or credential pattern: GitHub PAT
$HINT"
expect "a merge that adds a token to a file over the cap blocks, naming only that line" "$want" "$(check "$REPO")"
expect "without gitleaks: a merge that adds a token to a file over the cap blocks, naming only that line" "$want" "$(check_without_gitleaks "$REPO")"

new_repo
big_lines >"$REPO/big.log"
git -C "$REPO" add big.log
git -C "$REPO" commit -q -m big --no-verify
{
  printf 'token=%s\n' "$FAKE_GHP"
  big_lines | tr a b
} >"$REPO/big.log"
git -C "$REPO" add big.log
expect "a file over the cap that is rewritten by more than the cap passes unread and says so" "0|guardrails: big.log $OVER" "$(check "$REPO")"

echo "pre-commit-content-limits: $PASS passed, $FAIL failed"
((FAIL == 0))
