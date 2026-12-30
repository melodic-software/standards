#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
TEST_TMPDIR="$(mktemp -d)" || exit 2
trap 'rm -rf "$TEST_TMPDIR"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

cd "$root" || exit 1

# shellcheck source=components/comment-hygiene/comment-hygiene-patterns.sh
source components/comment-hygiene/comment-hygiene-patterns.sh

good="$(<components/comment-hygiene/fixtures/good/clean.sh)"
chp::scan_text "$good" >/dev/null
assert_exit 'good fixture has no violations' 0 "$?"

bad="$(<components/comment-hygiene/fixtures/bad/violations.sh)"
out="$(chp::scan_text "$bad")"
assert_exit 'bad fixture is flagged' 1 "$?"
assert_contains 'reports a warning marker' "$out" 'warning-marker'
assert_contains 'reports a tracker reference' "$out" 'tracker-ref'
assert_contains 'flags cc-issue' "$out" 'cc-issue'
assert_contains 'flags a closing keyword with a number' "$out" 'closing-keyword'
assert_contains 'flags an issue/tracked reference' "$out" 'issue-reference'
assert_contains 'flags owner/repo#N' "$out" 'repo-issue'
assert_contains 'flags GH-N' "$out" 'gh-reference'
assert_contains 'flags PR #N' "$out" 'pr-reference'

block="$(printf '%s\n' '/* fixes #5 */' ' * TODO: later' '<!-- tracked: #3 -->')"
block_out="$(chp::scan_text "$block")"
assert_exit 'block / continuation / html comments are scanned' 1 "$?"
assert_row_count 'every block-style line is flagged' "$block_out" 3 '^[0-9]+:'

chp::scan_text '# todo: later' >/dev/null
assert_exit 'lowercase marker is flagged' 1 "$?"
shopt -q nocasematch
assert_exit 'nocasematch does not leak from the scan' 1 "$?"

tracked_out="$(chp::scan_text "$(printf '%s\n' '# TODO(#12): later' '// TODO(owner-name/repo#7) later')")"
assert_exit 'TODO(#n) and TODO(owner/repo#n) are not flagged' 0 "$?"
assert_eq 'TODO(#n) prints no row' '' "$tracked_out"
chp::scan_text '# TODO(#12) and TODO later' >/dev/null
assert_exit 'a bare TODO beside a tracked one is flagged' 1 "$?"
chp::scan_text '# todo(#12): later' >/dev/null
assert_exit 'lowercase todo(#n) is flagged' 1 "$?"
chp::scan_text '# TODO(#): later' >/dev/null
assert_exit 'TODO with no issue number is flagged' 1 "$?"
chp::scan_text '# TODO(example.com/page#2): later' >/dev/null
assert_exit 'TODO naming a dotted owner is flagged' 1 "$?"
chp::scan_text '# TODO(#12) fixes #12' >/dev/null
assert_exit 'a tracker reference beside a tracked TODO is flagged' 1 "$?"

mentions=(
  '# TD003 flags a TODO that names none'
  '# each TODO, in the order of the file'
  '# see https://docs.example.com/rules/line-contains-todo/'
  '# docs/TODO/list.md holds the plan'
  '# TODO.md holds the plan'
)
markers=(
  '# a TODO: drop this'
  '# the TODO (kyle) drop this'
  '# TODO drop this, see https://example.com/a'
  '# https://example.com/TODO TODO drop this'
  '# a TODO TODO drop this'
  '# https://example.com/a TODO: drop this'
)
comment_lint_flags() {
  PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=components/lefthook/comment-lint python3 -c \
    'import sys, todo_comments; sys.exit(not todo_comments.names_no_issue(sys.argv[1]))' "$1"
}
for text in "${mentions[@]}"; do
  chp::scan_text "$text" >/dev/null
  assert_exit "a mention is not a marker: $text" 0 "$?"
  comment_lint_flags "$text"
  assert_exit "the comment lint agrees: $text" 1 "$?"
done
for text in "${markers[@]}"; do
  chp::scan_text "$text" >/dev/null
  assert_exit "a marker is flagged: $text" 1 "$?"
  comment_lint_flags "$text"
  assert_exit "the comment lint agrees: $text" 0 "$?"
done
chp::scan_text '# a TODO that names none, see owner-name/repo#7' >/dev/null
assert_exit 'a tracker reference beside a mention is flagged' 1 "$?"

chp::scan_text '# XXX revisit this' >/dev/null
assert_exit 'uppercase XXX is flagged' 1 "$?"
chp::scan_text '# font-size: xxx-large is fine' >/dev/null
assert_exit 'lowercase xxx is not flagged' 0 "$?"

clean_inline="$(printf '%s\n' \
  '// uses UTF-8 and SHA-256 per ISO-8601' \
  '// RFC-2119 keywords; the P-256 curve' \
  '// mitigates CVE-2025-30066' \
  '// fix 3 bugs and close the file handle without issue')"
chp::scan_text "$clean_inline" >/dev/null
assert_exit 'technical tokens and unanchored keywords are not flagged' 0 "$?"

clean_url="$(printf '%s\n' \
  '// see https://example.com/page#2 for the rationale' \
  '# docs at https://host.example.org/guide#3' \
  '// see https://foo-example.com/page#2 for details' \
  '# ref https://my-cdn.example-host.net/asset#9' \
  '// see foo.com/bar#3 for the rationale' \
  '# example.com/page#2 explains the tradeoff' \
  '// sub.example.com/path#9 has the detail')"
chp::scan_text "$clean_url" >/dev/null
assert_exit 'dotted/hyphenated host (scheme or bare) with #fragment is not a repo-issue ref' 0 "$?"

flagged_ref="$(printf '%s\n' '// tracked in owner-name/repo#7')"
chp::scan_text "$flagged_ref" >/dev/null
assert_exit 'hyphenated owner/repo#N is still flagged' 1 "$?"

emu_ref="$(printf '%s\n' '// see mona-cat_octo/scratch#12')"
chp::scan_text "$emu_ref" >/dev/null
assert_exit 'EMU owner with underscore in owner/repo#N is still flagged' 1 "$?"

files_dir="$(mktemp -d "$TEST_TMPDIR/files_dir.XXXXXX")" || exit 2
mkdir -p "$files_dir/nested"
printf '%s\n' "$bad" >"$files_dir/bad.sh"
printf '%s\n' "$good" >"$files_dir/good.sh"
printf '%s' '// TODO: one line, no newline at the end' >"$files_dir/one line.ts"
printf '%s' 'const plain = "TODO";' >"$files_dir/one-line-code.ts"
printf 'x\r\n  // FIXME: later\r\n' >"$files_dir/crlf.cs"
printf '/\0/\0 \0H\0A\0C\0K\0\n\0x\0\n\0' >"$files_dir/utf16.ps1"
printf '\n\n<!-- see owner-name/repo#7 -->\n\n' >"$files_dir/nested/page=1.html"
printf '// \351 XXX\n// \303\251 fixes #5\n' >"$files_dir/latin1.js"
printf '%s\n' '/*' ' * PR #7' ' * a:b tracked: 3' ' */' >"$files_dir/nested/block:a.css"
: >"$files_dir/empty.py"

scan_one_by_one() {
  local file content hit
  for file in "$@"; do
    [[ -f "$file" ]] || continue
    content="$(tr -d '\0' <"$file")"
    while IFS= read -r hit; do
      printf '%s\t%s\n' "$file" "$hit"
    done < <(chp::scan_text "$content" 2>/dev/null)
  done
}

files=("$files_dir"/* "$files_dir"/nested/* "$files_dir/missing.sh")
one_by_one="$(scan_one_by_one "${files[@]}")"
assert_row_count 'the planted files hold every kind of violation' "$one_by_one" 17 '.'
together="$(chp::scan_files "${files[@]}" 2>/dev/null)"
assert_exit 'scan_files flags violations' 1 "$?"
assert_eq 'scan_files finds what scan_text finds in each file' "$one_by_one" "$together"
in_dir="$(cd "$files_dir/nested" && chp::scan_files 'page=1.html')"
assert_eq 'scan_files reads a relative name that holds =' $'page=1.html\t3:tracker-ref:repo-issue' "$in_dir"
shopt -q nocasematch
assert_exit 'nocasematch does not leak from scan_files' 1 "$?"
printf '%s\n' '# Corrections for PR #5' '**Bold.** Issue #7 allowed it.' '* fixes #8' '<!-- TODO: later -->' >"$files_dir/guide.md"
in_markdown="$(chp::scan_files "$files_dir/guide.md")"
assert_eq 'in Markdown only an HTML comment is a comment' "$files_dir/guide.md"$'\t4:warning-marker:TODO' "$in_markdown"
chp::scan_files "$files_dir/good.sh" "$files_dir/empty.py" >/dev/null
assert_exit 'scan_files passes clean files' 0 "$?"
chp::scan_files "$files_dir/missing.sh" >/dev/null
assert_exit 'scan_files passes when no file is left' 0 "$?"

failing_awk="$(mktemp -d "$TEST_TMPDIR/failing_awk.XXXXXX")" || exit 2
printf '#!/bin/sh\nexit 3\n' >"$failing_awk/awk"
chmod +x "$failing_awk/awk"
PATH="$failing_awk:$PATH" chp::scan_files "$files_dir/bad.sh" >/dev/null 2>&1
assert_exit 'scan_files reports files it could not read as an error' 2 "$?"

[[ $FAILED -eq 0 ]] || exit 1
