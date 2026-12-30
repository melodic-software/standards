#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECK="$HERE/refused-text.sh"

# shellcheck source=../lib/git-hooks-test-helpers.sh
source "$HERE/../lib/git-hooks-test-helpers.sh"
isolate_git
pick_posix_sh

REFUSED=agent.login@mail.test
OWN=owner@mail.test
LIST="$WORK/list"
printf '%s\n' "$REFUSED" "$OWN" >"$LIST"

new_repo() {
  REPO="$(mktemp -d "$WORK/repo.XXXXXX")" || exit 2
  git init -q -b main "$REPO"
  git -C "$REPO" config user.name Owner
  git -C "$REPO" config user.email "$OWN"
  git -C "$REPO" config commit.gpgsign false
  git -C "$REPO" config guardrails.refusedTextCommand "cat '$LIST'"
}

run_check() {
  local out rc
  out="$(cd "$REPO" && "$SH" "$CHECK" "$@" 2>&1)"
  rc=$?
  printf '%s|%s' "$rc" "$out"
}

stage() {
  printf '%s\n' "$2" >"$REPO/$1"
  git -C "$REPO" add -- "$1"
}

staged() {
  new_repo
  stage "$1" "$2"
  run_check pre-commit
}

message() {
  new_repo
  printf '%s\n' "$1" >"$WORK/msg"
  run_check commit-msg "$WORK/msg"
}

out="$(staged notes.md $'first\nmail '"$REFUSED"' now')"
expect 'refuses the address in a new file and names file and line' '1|yes|yes|yes' \
  "${out%%|*}|$(says "$out" 'notes.md, line 2')|$(says "$out" 'Fix: remove it')|$(says "$out" 'Not a fix:')"
expect 'never prints the address itself' no "$(says "$out" "$REFUSED")"
out="$(staged notes.md 'Agent.Login@Mail.Test')"
expect 'ignores letter case' 1 "${out%%|*}"
out="$(staged notes.md "++ $REFUSED")"
expect 'reads an added line that looks like a diff header' 1 "${out%%|*}"
out="$(staged data.bin $'a\x01'" $REFUSED")"
expect 'reads a file with control characters' 1 "${out%%|*}"
out="$(staged "$REFUSED.md" text)"
expect 'refuses the address in a file name without printing it' '1|yes|no' \
  "${out%%|*}|$(says "$out" 'a file whose name holds it')|$(says "$out" "$REFUSED")"
new_repo
: >"$REPO/$REFUSED.md"
git -C "$REPO" add -A
out="$(run_check pre-commit)"
expect 'refuses the address in the name of an empty file' 1 "${out%%|*}"
out="$(staged 'two words é.md' "$REFUSED")"
expect 'reads a file whose name has spaces and other letters' '1|yes' "${out%%|*}|$(says "$out" 'two words')"
out="$(staged "$REFUSED.md" "$REFUSED")"
expect 'withholds the name also when the content holds the address' no "$(says "$out" "$REFUSED")"

for escape in "\\" '\n' '\t' '\u003c' '%3C'; do
  out="$(staged data.json "text$escape$REFUSED")"
  expect "refuses the address after the escape $escape" 1 "${out%%|*}"
done
new_repo
stage notes.md text
mkdir "$WORK/bin"
printf '#!/bin/sh\n[ "$1" != diff ] || exit 128\nexec "%s" "$@"\n' "$(command -v git)" >"$WORK/bin/git"
chmod +x "$WORK/bin/git"
out="$(PATH="$WORK/bin:$PATH" run_check pre-commit)"
expect 'refuses the commit when git diff fails' '1|yes' "${out%%|*}|$(says "$out" 'git diff failed')"

expect 'passes the Git address, also when the list holds it' '0|' "$(staged notes.md "mail $OWN")"
expect 'passes a longer address that ends or starts with the refused one' '0|' \
  "$(staged notes.md "my.$REFUSED ${REFUSED}ing")"
printf 'secret-name\n' >>"$LIST"
out="$(staged notes.md 'org-secret-name1')"
expect 'finds a text without @ inside a longer word' 1 "${out%%|*}"
printf 'nathan@mail.test\nc:\\new\n' >>"$LIST"
out="$(staged notes.md 'CORP\nathan@mail.test')"
expect 'finds an address whose first letter follows a backslash' 1 "${out%%|*}"
out="$(staged notes.md 'to=nathan%40mail.test')"
expect 'finds an address in a web address' 1 "${out%%|*}"
out="$(staged notes.md 'in C:\new\x')"
expect 'finds a listed text that holds a backslash' 1 "${out%%|*}"
new_repo
git config --file "$GIT_CONFIG_GLOBAL" user.email "$OWN"
git -C "$REPO" config user.email "$REFUSED"
stage notes.md "$REFUSED"
out="$(run_check pre-commit)"
expect 'refuses the address also when the repository sets it as user.email' 1 "${out%%|*}"
printf '[user]\n\temail = %s\n' "$REFUSED" >"$WORK/included"
git config --file "$GIT_CONFIG_GLOBAL" include.path "$WORK/included"
out="$(run_check pre-commit)"
expect 'refuses the address also when an included file sets it as user.email' 1 "${out%%|*}"
git config --file "$GIT_CONFIG_GLOBAL" --unset include.path
expect 'passes other text' '0|' "$(staged notes.md 'mail someone@else.test')"

new_repo
stage notes.md "$REFUSED"
git -C "$REPO" commit -q --no-verify -m seed
stage notes.md "$REFUSED"$'\nmore'
expect 'passes a file whose old lines hold the address' '0|' "$(run_check pre-commit)"
stage notes.md more
expect 'passes a commit that removes the address' '0|' "$(run_check pre-commit)"

new_repo
git -C "$REPO" config diff.interHunkContext 10
stage notes.md $'1\n2\n3\n4'
git -C "$REPO" commit -q --no-verify -m seed
stage notes.md $'one\n2\n3\n'"$REFUSED"
expect 'names the right line when Git joins nearby changes' yes "$(says "$(run_check pre-commit)" 'notes.md, line 4')"

new_repo
stage notes.md base
git -C "$REPO" commit -q --no-verify -m base
git -C "$REPO" switch -q -c side
stage side.md "$REFUSED"
git -C "$REPO" commit -q --no-verify -m side
git -C "$REPO" switch -q main
stage main.md main
git -C "$REPO" commit -q --no-verify -m main
git -C "$REPO" merge -q --no-commit --no-ff side >/dev/null 2>&1
expect 'passes a merge whose other side already holds the address' '0|' "$(run_check pre-commit)"
stage merge.md "$REFUSED"
out="$(run_check pre-commit)"
expect 'refuses a line that the merge itself adds' '1|yes|no' \
  "${out%%|*}|$(says "$out" 'merge.md, line 1')|$(says "$out" 'side.md')"

out="$(message $'fix: a thing\n\nCo-Authored-By: A <'"$REFUSED>")"
expect 'refuses the address in a commit message' '1|yes' "${out%%|*}|$(says "$out" 'commit message')"
expect 'leaves out the comment lines that Git removes' '0|' "$(message $'fix: a thing\n# deleted: '"$REFUSED.md")"
out="$(GIT_EDITOR=: message $'fix: a thing\n# '"$REFUSED")"
expect 'reads a line with # that Git keeps' 1 "${out%%|*}"
out="$(GIT_AUTHOR_EMAIL="$REFUSED" message 'fix: a thing')"
expect 'refuses the address as author' '1|yes' "${out%%|*}|$(says "$out" 'author of the commit')"
out="$(GIT_COMMITTER_EMAIL="$REFUSED" message 'fix: a thing')"
expect 'refuses the address as committer' '1|yes' "${out%%|*}|$(says "$out" 'committer of the commit')"
expect 'passes the Git address in a commit message' '0|' "$(message "fix: a thing for $OWN")"
expect 'leaves out the diff that git commit --verbose shows' '0|' \
  "$(message $'fix: a thing\n# ------------------------ >8 ------------------------\n-'"$REFUSED")"

new_repo
git -C "$REPO" config --unset guardrails.refusedTextCommand
stage notes.md "$REFUSED"
expect 'does nothing without the setting' '0|' "$(run_check pre-commit)"
git -C "$REPO" config guardrails.refusedTextCommand true
expect 'does nothing with an empty list' '0|' "$(run_check pre-commit)"
git -C "$REPO" config guardrails.refusedTextCommand false
out="$(run_check pre-commit)"
expect 'fails with the fix when the list cannot be read' '1|yes' "${out%%|*}|$(says "$out" 'Fix: run it by hand')"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
