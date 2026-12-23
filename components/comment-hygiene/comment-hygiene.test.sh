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
chp::scan_text '# TODO(#12) and a TODO later' >/dev/null
assert_exit 'a bare TODO beside a tracked one is flagged' 1 "$?"
chp::scan_text '# todo(#12): later' >/dev/null
assert_exit 'lowercase todo(#n) is flagged' 1 "$?"
chp::scan_text '# TODO(#): later' >/dev/null
assert_exit 'TODO with no issue number is flagged' 1 "$?"
chp::scan_text '# TODO(example.com/page#2): later' >/dev/null
assert_exit 'TODO naming a dotted owner is flagged' 1 "$?"
chp::scan_text '# TODO(#12) fixes #12' >/dev/null
assert_exit 'a tracker reference beside a tracked TODO is flagged' 1 "$?"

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

awk_dir="$(mktemp -d "$TEST_TMPDIR/awk_dir.XXXXXX")" || exit 2
mkdir -p "$awk_dir/bin"
echo 0 >"$awk_dir/awk"
real_awk="$(command -p -v awk)"
cat >"$awk_dir/bin/awk" <<'SH'
#!/bin/bash
COUNT_DIR="${COUNT_DIR:?}"
echo $(($(<"$COUNT_DIR/awk") + 1)) >"$COUNT_DIR/awk"
exec "$REAL_AWK" "$@"
SH
chmod +x "$awk_dir/bin/awk"
for i in {1..8}; do
  COUNT_DIR="$awk_dir" REAL_AWK="$real_awk" PATH="$awk_dir/bin:$PATH" \
    chp::scan_text "# TODO item $i" >/dev/null || true
done
assert_eq 'single-line scan_text does not spawn awk' '0' "$(cat "$awk_dir/awk")"
COUNT_DIR="$awk_dir" REAL_AWK="$real_awk" PATH="$awk_dir/bin:$PATH" \
  chp::scan_text "$bad" >/dev/null || true
assert_eq 'multi-line scan_text uses one awk' '1' "$(cat "$awk_dir/awk")"

[[ $FAILED -eq 0 ]] || exit 1
