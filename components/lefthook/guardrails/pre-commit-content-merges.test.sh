#!/usr/bin/env bash
set -uo pipefail
# shellcheck source=pre-commit-content-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/pre-commit-content-test-fixtures.sh"

new_repo
git -C "$REPO" checkout -q -b side
printf 'line one\nside change\nsee %s here\n' "$FAKE_LINUX" >"$REPO/notes.md"
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/side.txt"
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/side.bin"
git -C "$REPO" add notes.md side.txt side.bin
git -C "$REPO" commit -q -m side --no-verify
git -C "$REPO" checkout -q main
printf 'line one\nmain change\n' >"$REPO/notes.md"
git -C "$REPO" commit -q -am main --no-verify
git -C "$REPO" merge -q --no-commit side >/dev/null 2>&1
expect "the merge stops on the conflict" yes "$(test -f "$REPO/.git/MERGE_HEAD" && echo yes)"
printf 'line one\nresolved\nsee %s here\n' "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a merge: a path and secrets the merged branch already holds pass" "0|" "$(check "$REPO")"
FAKE_LINUX_NEW="${SL}home${SL}rroe${SL}build${SL}out.log"
printf 'line one\nresolved at %s\nsee %s here\n' "$FAKE_LINUX_NEW" "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a merge: a path the conflict resolution writes blocks, naming that line" "1|notes.md:2: machine-specific path (home folder of one person)
$HINT" "$(check "$REPO")"
printf 'line one\nresolved %s\nsee %s here\n' "$FAKE_GHP" "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a merge: a secret the conflict resolution writes blocks" "1|notes.md:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
printf 'line one\nresolved\nsee %s here\n' "$FAKE_LINUX" >"$REPO/notes.md"
printf 'token=%s\nmerge adds %s\n' "$FAKE_GHP" "$FAKE_LINUX_NEW" >"$REPO/side.txt"
git -C "$REPO" add notes.md side.txt
expect "a merge: a path the merge adds to a file the merged branch brings blocks" "1|side.txt:2: machine-specific path (home folder of one person)
$HINT" "$(check "$REPO")"

new_repo
for b in one two; do
  git -C "$REPO" checkout -q -b "$b" main
done
git -C "$REPO" checkout -q one
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/one.txt"
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/one.bin"
git -C "$REPO" add one.txt one.bin
git -C "$REPO" commit -q -m one --no-verify
git -C "$REPO" checkout -q two
printf 'see %s here\n' "$FAKE_LINUX" >"$REPO/two.txt"
printf 'MZ\0token=%s\n' "$FAKE_OPENAI" >"$REPO/two.bin"
git -C "$REPO" add two.txt two.bin
git -C "$REPO" commit -q -m two --no-verify
git -C "$REPO" checkout -q main
printf 'line one\nmain change\n' >"$REPO/notes.md"
git -C "$REPO" commit -q -am main --no-verify
git -C "$REPO" merge -q --no-commit one two >/dev/null 2>&1
expect "an octopus merge stops before committing with two merge heads" 2 "$(wc -l <"$REPO/.git/MERGE_HEAD" | tr -d ' ')"
expect "an octopus merge: secrets and paths each merged branch already holds pass" "0|" "$(check "$REPO")"
printf 'see %s here\nmerge adds %s\n' "$FAKE_LINUX" "$FAKE_LINUX_NEW" >"$REPO/two.txt"
git -C "$REPO" add two.txt
expect "an octopus merge: a path the merge adds to a file the second merged branch brings blocks" "1|two.txt:2: machine-specific path (home folder of one person)
$HINT" "$(check "$REPO")"

new_repo
blob="$(printf 'token=%s' "$FAKE_GHP" | git -C "$REPO" hash-object -w --stdin)"
tree="$(printf '120000 blob %s\tt.txt\n' "$blob" | git -C "$REPO" mktree)"
side="$(git -C "$REPO" commit-tree -p "$(git -C "$REPO" rev-parse HEAD)" -m side "$tree")"
git -C "$REPO" update-index --add --cacheinfo "100644,$blob,t.txt"
printf '%s\n' "$side" >"$REPO/.git/MERGE_HEAD"
expect "a merge: a symlink target turned into a regular file with the same bytes is judged" "1|t.txt:1: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"

new_repo
blob="$(printf 'elsewhere' | git -C "$REPO" hash-object -w --stdin)"
git -C "$REPO" update-index --add --cacheinfo "120000,$blob,t.txt"
git -C "$REPO" commit -q -m link --no-verify
blob="$(printf 'clean\ntoken=%s\n' "$FAKE_GHP" | git -C "$REPO" hash-object -w --stdin)"
git -C "$REPO" update-index --cacheinfo "100644,$blob,t.txt"
expect "a symlink turned into a regular file is judged whole" "1|t.txt:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"

notes="$(git -C "$REPO" rev-parse HEAD:notes.md)"
tree="$(printf '100644 blob %s\tnotes.md\n100644 blob %s\tt.txt\n' "$notes" "$blob" | git -C "$REPO" mktree)"
side="$(git -C "$REPO" commit-tree -p "$(git -C "$REPO" rev-parse HEAD~1)" -m side "$tree")"
blob="$(printf 'clean\ntoken=%s\nmerge adds %s\n' "$FAKE_GHP" "$FAKE_LINUX_NEW" | git -C "$REPO" hash-object -w --stdin)"
git -C "$REPO" update-index --cacheinfo "100644,$blob,t.txt"
printf '%s\n' "$side" >"$REPO/.git/MERGE_HEAD"
expect "a merge: a symlink turned into a regular file is judged on what the merge adds" "1|t.txt:3: machine-specific path (home folder of one person)
$HINT" "$(check "$REPO")"

new_repo
git -C "$REPO" checkout -q -b side
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/010"
git -C "$REPO" add 010
git -C "$REPO" commit -q -m side --no-verify
git -C "$REPO" checkout -q main
printf 'clean\n' >"$REPO/10"
git -C "$REPO" add 10
git -C "$REPO" commit -q -m main --no-verify
git -C "$REPO" merge -q --no-commit side >/dev/null 2>&1
expect "a merge: numeric-looking filenames 10 and 010 do not collide in range intersection" "0|" "$(check "$REPO")"
printf 'token=%s\nmerge adds %s\n' "$FAKE_GHP" "$FAKE_LINUX_NEW" >"$REPO/010"
git -C "$REPO" add 010
expect "a merge: a line the merge adds to 010 still blocks" "1|010:2: machine-specific path (home folder of one person)
$HINT" "$(check "$REPO")"

echo "pre-commit-content-merges: $PASS passed, $FAIL failed"
((FAIL == 0))
