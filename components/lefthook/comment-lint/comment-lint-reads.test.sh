#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/real-tool.sh
source "$root/components/lefthook/lib/real-tool.sh"
engine="$root/components/lefthook/comment-lint"

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

python3 -c 'import pygments' >/dev/null 2>&1 || skip_suite 'python3 on PATH does not import pygments'

mkdir -p "$work/bin"
for tool in git grep jq; do
  cat >"$work/bin/$tool" <<SH
#!/bin/sh
echo $tool >>"$work/calls"
exec "$(real_tool::path "$tool")" "\$@"
SH
  chmod +x "$work/bin/$tool"
done

lint() {
  : >"$work/calls"
  out="$(PATH="$work/bin:$PATH" bash "$engine/comment-lint.sh" 2>&1)"
  rc=$?
  calls="$(sort "$work/calls" | uniq -c)"
  found="$(grep -oE '^[^:]+:[0-9]+: comment outside' <<<"$out" | cut -d : -f 1,2)"
}

make_repo "$work/repo"
cd "$work/repo" || exit 1
mkdir -p docs/conventions
printf 'comment_lint: block\ncomment_lint_allow:\n  - "^# keep-me:"\n' >docs/conventions/comment-policy.yaml
git add -A
git commit -q -m seed --no-verify

printf 'x=1\n# a note\n# keep-me: é\n' | tee a.sh >b.sh
git add -A
lint
assert_eq 'two staged files are judged' $'a.sh:2\nb.sh:2' "$found"
calls_for_two="$calls"

printf 'x=1\n# a note\n# keep-me: é\n' | tee c.sh 'd d.sh' >NOTES
printf '# shellcheck shell=bash\nx=1\n# a note\n' >bashrc
: >empty.sh
printf 'x=1' >unended.sh
git add -A
lint
assert_exit 'a comment in a staged file fails the lint' 1 "$rc"
assert_eq 'every staged script is judged when all are read together' \
  $'a.sh:2\nb.sh:2\nbashrc:3\nc.sh:2\nd d.sh:2' "$found"
assert_eq 'nine staged files start as many git and grep processes as two' "$calls_for_two" "$calls"

printf '{"conventions":{"commentPolicy":{"lint":"block","docScope":"public","allow":["^# a note"],"exclude":["a.sh"]}}}\n' >automation.json
lint
assert_eq 'the allow list and the exclusion in automation.json apply' $'b.sh:3\nc.sh:3\nd d.sh:3' "$found"
assert_eq 'one start of jq reads all of them' 1 "$(grep -c '^jq$' "$work/calls")"
rm automation.json

printf 'x=1\n\0\n# a note\n' >a.sh
git add a.sh
lint
assert_eq 'a staged binary file hides no finding in the other files' \
  $'b.sh:2\nbashrc:3\nc.sh:2\nd d.sh:2' "$found"

with_warm_start="$rc $out"
cp -R "$root/components/lefthook" "$work/lefthook"
rm "$work/lefthook/comment-lint/comment-lint-warm.sh"
engine="$work/lefthook/comment-lint" lint
assert_eq 'the lint gives the same findings without the warm start file' "$with_warm_start" "$rc $out"

cat >"$work/forgetful-wait.sh" <<'SH'
wait() {
  builtin wait "$@"
  printf 'wait: pid %s is not a child of this shell\n' "$1" >&2
  return 127
}
SH
BASH_ENV="$work/forgetful-wait.sh" engine="$work/lefthook/comment-lint" lint
assert_eq 'the lint keeps its findings when bash forgets how its children ended' "$with_warm_start" "$rc $out"

printf '#!/bin/sh\nprintf "%%s\\n" "${1##*/}" >"%s"\nexit 9\n' "$work/judge" >"$work/bin/python3"
chmod +x "$work/bin/python3"
engine="$work/lefthook/comment-lint" lint
assert_eq 'without the warm start file the lint starts the judge itself' comment-lint.py "$(<"$work/judge")"
lint
assert_eq 'the warm start file starts the judge early' comment-lint-warm.py "$(<"$work/judge")"
assert_exit 'a python3 that ends at once fails the lint' 2 "$rc"
assert_eq 'only the lint itself reports a python3 that ends at once' \
  'comment-lint.sh: comment-lint.py exited 9' "${out%% while *}"
rm "$work/bin/python3"

for tool in awk bash dirname git jq realpath tr; do
  printf '#!/bin/sh\necho %s >>"%s"\nexec "%s" "$@"\n' "$tool" "$work/calls" "$(real_tool::path "$tool")" >"$work/bin/$tool"
  chmod +x "$work/bin/$tool"
done
make_repo "$work/standards"
mkdir -p "$work/standards/components"
cp -R "$root/components/lefthook" "$root/components/comment-policy" "$work/standards/components"
git -C "$work/standards" add -A
printf '{"conventions":{"standardsRepository":"acme/standards"}}\n' >automation.json
rm docs/conventions/comment-policy.yaml
read_settings() {
  git -C "$work/standards" config remote.origin.url "$1"
  : >"$work/calls"
  level="$(PATH="$work/bin:$PATH" "$BASH" "$work/standards/components/lefthook/comment-lint/comment-settings.sh" --lint . | grep '^comment_lint\b.*block')"
  calls="$(sort "$work/calls" | tr '\n' ' ')"
}
from_standards=$'comment_lint\tblock\tacme/standards:components/comment-policy/comment-policy.org.yaml'
read_settings https://github.com/acme/standards.git
assert_eq 'the settings come from the checkout that holds the script' "$from_standards" "$level"
assert_eq 'reading them starts five programs' 'awk git git git jq ' "$calls"
read_settings $'https://github.com/Acme/Standards.git\r'
assert_eq 'an origin in other letter case or with a carriage return names the same repository' "$from_standards" "$level"

[[ $FAILED -eq 0 ]] || exit 1
