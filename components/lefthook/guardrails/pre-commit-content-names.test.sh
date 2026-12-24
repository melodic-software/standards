#!/usr/bin/env bash
set -uo pipefail
# shellcheck source=pre-commit-content-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/pre-commit-content-test-fixtures.sh"

HELD_FILE='[a file whose name contains a secret; rename it]'
HELD_FOLDER='[a folder whose name contains a secret; rename it]'
name_finding() { printf '%s: secret or credential pattern in the path: %s' "$1" "${2:-GitHub PAT}"; }
new_repo
mkdir "$REPO/docs"
printf 'clean\n' >"$REPO/docs/x-$FAKE_GHP.md"
expect "--worktree: a token in an untracked file's name blocks" "1|$(name_finding "docs/$HELD_FILE")
$HINT" "$(check "$REPO" --worktree)"
mkdir "$REPO/docs/$FAKE_GHP"
printf 'clean\n' >"$REPO/docs/$FAKE_GHP/notes.md"
git -C "$REPO" add "docs/$FAKE_GHP"
expect "a token in a folder name blocks without printing the token" "1|$(name_finding "docs/$HELD_FOLDER/notes.md")
$HINT" "$(check "$REPO")"
git -C "$REPO" rm -rqf "docs/$FAKE_GHP"
git -C "$REPO" add docs
want="1|$(name_finding "docs/$HELD_FILE")
$HINT"
expect "a token only in a new file's name blocks without printing the token" "$want" "$(check "$REPO")"
expect "without gitleaks: a token only in a new file's name blocks" "$want" "$(check_without_gitleaks "$REPO")"
git -C "$REPO" commit -q -m named --no-verify
printf 'more\n' >>"$REPO/docs/x-$FAKE_GHP.md"
git -C "$REPO" add docs
expect "a change to a file whose committed name holds a token passes" "0|" "$(check "$REPO")"
git -C "$REPO" mv "docs/x-$FAKE_GHP.md" docs/x.md
expect "renaming the file to a clean name clears the finding" "0|" "$(check "$REPO")"
git -C "$REPO" commit -q -m renamed --no-verify
git -C "$REPO" mv docs/x.md "docs/y-$FAKE_GHP.md"
expect "a rename to a name that holds a token blocks" "1|$(name_finding "docs/$HELD_FILE")
$HINT" "$(check "$REPO")"

new_repo
{
  printf 'see %s\n' "$FAKE_LINUX"
  big_lines
} >"$REPO/over-$FAKE_GHP.log"
mkdir "$REPO/in-$FAKE_GHP"
printf 'see %s\n' "$FAKE_LINUX" | tee "$REPO/x-$FAKE_GHP.md" >"$REPO/in-$FAKE_GHP/a.md"
git -C "$REPO" add -A
got="$(check "$REPO")"
expect "a content finding in a file whose name holds a token withholds the name" yes \
  "$(grep -qxF "$HELD_FILE:1: machine-specific path (Linux user path detected)" <<<"$got" && echo yes)"
expect "a content finding under a folder whose name holds a token withholds the folder" yes \
  "$(grep -qF "$HELD_FOLDER/a.md:1: machine-specific path (Linux user path detected)" <<<"$got" && echo yes)"
expect "the notice for an unread file whose name holds a token withholds the name" yes \
  "$(grep -qF "guardrails: $HELD_FILE $OVER" <<<"$got" && echo yes)"
expect "no line of a report prints a token from a file name" "" "$(grep -F "$FAKE_GHP" <<<"$got")"

digits=123456789012
jwt="$(printf '{"alg":"RS256","typ":"JWT"}' | base64 | tr -d '=\n')"
for c in \
  "Slack Bot Token|xoxb-$digits-$digits-Fake" \
  "Slack User/App Token|xoxp-$digits-$digits-$digits-Fake" \
  "GitHub App Token|ghs_$jwt.eyJpc3MiOiJmYWtlIn0.Fake" \
  "GitLab PAT|glpat-$(printf 'A%.0s' {1..20})Fake.01.fake" \
  "Stripe Key|sk_live_$(printf 'A%.0s' {1..99})Fake"; do
  new_repo
  mkdir "$REPO/logs"
  printf 'clean\n' >"$REPO/logs/x-${c#*|}.txt"
  git -C "$REPO" add logs
  expect "no part of a token in a file name is printed: ${c%%|*}" "1|$(name_finding "logs/$HELD_FILE" "${c%%|*}")
$HINT" "$(check "$REPO")"
done

mkdir "$WORK/trace"
printf '#!/bin/sh\nprintf "grep\\n" >>"$GREP_LOG"\nexec %q "$@"\n' "$(command -v grep)" >"$WORK/trace/grep"
chmod +x "$WORK/trace/grep"
greps=()
for w in 2 20; do
  new_repo
  for ((i = 1; i <= w; i++)); do printf 'clean\n' >"$REPO/$i-$FAKE_GHP.md"; done
  git -C "$REPO" add -A
  : >"$WORK/greps"
  got="$(GREP_LOG="$WORK/greps" PATH="$WORK/trace:$PATH" check "$REPO")"
  expect "each of $w files whose names hold a token is reported" "$w" "$(grep -cxF "$(name_finding "$HELD_FILE")" <<<"${got#1|}")"
  greps+=("$(wc -l <"$WORK/greps" | tr -d ' ')")
done
expect "the scan of file names starts as many greps for 20 secret names as for 2" "${greps[0]}" "${greps[1]}"

new_repo
ln -s notes.md "$REPO/link-$FAKE_GHP"
git -C "$REPO" add -A
expect "a token in a symbolic link's name blocks" "1|$(name_finding "$HELD_FILE")
$HINT" "$(check "$REPO")"

new_repo
git -C "$REPO" switch -q -c side
printf 'clean\n' >"$REPO/x-$FAKE_GHP.md"
git -C "$REPO" add -A
git -C "$REPO" commit -q -m side --no-verify
git -C "$REPO" switch -q main
git -C "$REPO" merge -q --no-commit --no-ff side >/dev/null 2>&1
expect "a merge: a file name the merged branch already holds passes" "0|" "$(check "$REPO")"
printf 'clean\n' >"$REPO/z-$FAKE_GHP.md"
git -C "$REPO" add -A
expect "a merge: a file name the merge adds blocks" "1|$(name_finding "$HELD_FILE")
$HINT" "$(check "$REPO")"

echo "pre-commit-content-names: $PASS passed, $FAIL failed"
((FAIL == 0))
