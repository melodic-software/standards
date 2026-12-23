#!/usr/bin/env bash
set -uo pipefail
root="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

source_file="$root/components/comment-policy/comment-policy.org.yaml"
own_copy="$root/docs/conventions/comment-policy.org.yaml"
yaml_package="$root/distribution/package.json"

parsed="$(node -e "const yaml = require('module').createRequire(process.argv[1])('yaml');
const d = yaml.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
process.stdout.write([Object.keys(d).join(','), d.comment_posture, d.comment_lint, d.doc_scope, d.doc_max_lines, ...d.comment_lint_allow].join('\n'));" \
  "$yaml_package" "$source_file")"
assert_exit 'the org file parses as YAML' 0 "$?"
mapfile -t fields <<<"$parsed"
assert_eq 'only org-wide keys' 'comment_posture,comment_lint,doc_scope,doc_max_lines,comment_lint_allow' "${fields[0]}"
assert_eq 'posture is necessary' necessary "${fields[1]}"
assert_eq 'lint is block' block "${fields[2]}"
assert_eq 'doc comments are kept for outside readers only' public "${fields[3]}"
assert_eq 'a doc comment holds at most 5 lines of text' 5 "${fields[4]}"
patterns=("${fields[@]:5}")

markers=(
  '# cant-fail-ok: asserts the exit code only'
)
assert_eq 'one marker sample per allow pattern' "${#markers[@]}" "${#patterns[@]}"
for i in "${!patterns[@]}"; do
  if grep -qE -e "${patterns[$i]}" <<<"${markers[$i]}"; then
    pass "pattern matches its marker: ${markers[$i]}"
  else
    fail "pattern matches its marker: ${markers[$i]}" "no match for ${patterns[$i]}"
  fi
  if grep -qE -e "${patterns[$i]}" <<<'# an ordinary comment'; then
    fail "pattern spares an ordinary comment: ${patterns[$i]}" 'matched'
  else
    pass "pattern spares an ordinary comment: ${patterns[$i]}"
  fi
done

bad_reasons="$(awk '
  /^  # / { n++; last = $0; next }
  /^  - / { if (n < 1 || n > 2 || last !~ /https:\/\/[^ ]+$/) print NR; n = 0; next }
  { n = 0 }
' "$source_file")"
assert_eq 'every allow entry has a reason of at most 2 lines ending in a URL' '' "$bad_reasons"

unmanaged="$(node -e "const yaml = require('module').createRequire(process.argv[1])('yaml');
const m = yaml.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
process.stdout.write(Object.entries(m.targets).filter(([, t]) => !(t.managed || []).includes('comment-policy')).map(([n]) => n).join(' '));" \
  "$yaml_package" "$root/distribution/sync-manifest.yml")"
assert_exit 'the sync manifest parses as YAML' 0 "$?"
assert_eq 'every sync target manages comment-policy' '' "$unmanaged"

if cmp -s "$source_file" "$own_copy"; then
  pass "standards' own copy matches the component"
else
  fail "standards' own copy matches the component" "copy $source_file to $own_copy"
fi

[[ $FAILED -eq 0 ]] || exit 1
