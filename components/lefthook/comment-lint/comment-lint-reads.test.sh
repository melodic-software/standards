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
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1

python3 -c 'import pygments' >/dev/null 2>&1 || skip_suite 'python3 on PATH does not import pygments'

mkdir -p "$work/bin"
cat >"$work/bin/git" <<SH
#!/bin/sh
echo call >>"$work/git-calls"
exec "$(real_tool::path git)" "\$@"
SH
chmod +x "$work/bin/git"

lint() {
  : >"$work/git-calls"
  out="$(PATH="$work/bin:$PATH" bash "$engine/comment-lint.sh" 2>&1)"
  rc=$?
  calls="$(grep -c . "$work/git-calls")"
  found="$(grep -oE '^[^:]+:[0-9]+: comment outside' <<<"$out" | cut -d : -f 1,2)"
}

make_repo "$work/repo"
cd "$work/repo" || exit 1
mkdir -p docs/conventions
printf 'comment_lint: block\n' >docs/conventions/comment-policy.yaml
git add -A
git commit -q -m seed --no-verify

printf 'x=1\n# a note\n' | tee a.sh >b.sh
git add -A
lint
assert_eq 'two staged files are judged' $'a.sh:2\nb.sh:2' "$found"
calls_for_two="$calls"

printf 'x=1\n# a note\n' | tee c.sh 'd d.sh' >NOTES
printf '# shellcheck shell=bash\nx=1\n# a note\n' >bashrc
: >empty.sh
printf 'x=1' >unended.sh
git add -A
lint
assert_exit 'a comment in a staged file fails the lint' 1 "$rc"
assert_eq 'every staged script is judged when all are read together' \
  $'a.sh:2\nb.sh:2\nbashrc:3\nc.sh:2\nd d.sh:2' "$found"
assert_eq 'nine staged files start as many git processes as two' "$calls_for_two" "$calls"

printf 'x=1\n\0\n# a note\n' >a.sh
git add a.sh
lint
assert_eq 'a staged binary file hides no finding in the other files' \
  $'b.sh:2\nbashrc:3\nc.sh:2\nd d.sh:2' "$found"

printf '#!/bin/sh\nexit 9\n' >"$work/bin/python3"
chmod +x "$work/bin/python3"
lint
assert_exit 'a python3 that ends at once fails the lint' 2 "$rc"
assert_eq 'only the lint itself reports a python3 that ends at once' \
  'comment-lint.sh: comment-lint.py exited 9' "${out%% while *}"
rm "$work/bin/python3"

[[ $FAILED -eq 0 ]] || exit 1
