#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1

remote="$work/info/lefthook-remotes/standards clone"
mkdir -p "$remote/.lefthook" "$remote/components/lefthook" "$work/bin"
cp -R "$root/.lefthook/pre-commit" "$remote/.lefthook/"
cp -R "$root/components/lefthook/lib" "$remote/components/lefthook/"

repo="$work/repo"
make_repo "$repo"
cd "$repo" || exit 1

run_script() {
  local name="$1"
  shift
  out="$(PATH="$work/bin:$PATH" sh "$remote/.lefthook/pre-commit/$name" "$@" 2>&1)"
  rc=$?
}

printf 'plain text\n' >notes.txt
printf 'text\n#!/bin/sh\n' >late.txt
printf '#!/bin/sh\n' >run.sh
printf '#!/bin/sh\n' >'odd [a] "name".sh'
printf '#!/bin/sh\nx\0y\n' >binary
printf '#!/bin/sh\n' >fixed.sh
chmod +x fixed.sh
git add .

run_script standards-exec-bit.sh notes.txt late.txt fixed.sh missing.sh
assert_exit 'exec-bit passes when no file needs the mode' 0 "$rc"
assert_silent 'exec-bit is silent when no file needs the mode' "$out"
run_script standards-exec-bit.sh notes.txt run.sh fixed.sh 'odd [a] "name".sh' binary
assert_exit 'exec-bit fails on a shebang file with mode 100644' 1 "$rc"
assert_eq 'exec-bit names every such file' \
  $'run.sh\nodd [a] "name".sh\nbinary' "$(cut -d : -f 1 <<<"$out")"

cat >"$work/bin/yq" <<SH
#!/bin/sh
printf 'call\n' >>"$work/yq.log"
shift
for f in "\$@"; do
  if grep -q bad "\$f"; then printf 'Error: %s\n' "\$f" >&2; exit 1; fi
done
SH
chmod +x "$work/bin/yq"
printf 'a: 1\n' >one.yml
printf 'b: 2\n' >'two words.yaml'
printf 'bad\n' | tee first.yml >second.yaml

run_script standards-yaml-parse.sh one.yml 'two words.yaml' notes.txt missing.yml
assert_exit 'yaml-parse passes on valid files' 0 "$rc"
assert_eq 'yaml-parse reads all valid files in one yq call' 1 "$(wc -l <"$work/yq.log" | tr -d ' ')"
run_script standards-yaml-parse.sh first.yml one.yml second.yaml
assert_exit 'yaml-parse fails on an invalid file' 1 "$rc"
assert_eq 'yaml-parse reports every invalid file' $'Error: first.yml\nError: second.yaml' "$out"
: >"$work/yq.log"
run_script standards-yaml-parse.sh notes.txt missing.yml
assert_exit 'yaml-parse passes when no YAML file is left' 0 "$rc"
assert_eq 'yaml-parse skips yq when no YAML file is left' '' "$(cat "$work/yq.log")"

cat >"$work/bin/shellcheck" <<'SH'
#!/bin/sh
# One write per call: parallel batches share the output pipe, so two writes can interleave.
printf '%s\n' "$(printf '<%s>' "$@")"
SH
chmod +x "$work/bin/shellcheck"
shared="<--rcfile><$remote/.lefthook/pre-commit/../../.shellcheckrc>"
nine=(1.sh 2.sh 3.sh 4.sh 5.sh 6.sh 7.sh 8.sh 9.sh)

run_script standards-lint-shell.sh 'my file.sh'
assert_eq 'lint-shell uses the shared rcfile without a local one' \
  "<-x><-f><gcc>$shared<--><my file.sh>" "$out"
run_script standards-lint-shell.sh "${nine[@]}"
assert_eq 'every lint-shell batch uses the shared rcfile' 2 "$(grep -cF "$shared" <<<"$out")"
: >.shellcheckrc
run_script standards-lint-shell.sh 'my file.sh'
assert_eq 'lint-shell leaves a local rcfile to shellcheck' '<-x><-f><gcc><--><my file.sh>' "$out"
run_script standards-lint-shell.sh "${nine[@]}"
assert_not_contains 'no lint-shell batch overrides a local rcfile' "$out" '--rcfile'

[[ $FAILED -eq 0 ]] || exit 1
