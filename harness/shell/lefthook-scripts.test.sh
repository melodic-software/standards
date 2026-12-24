#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

work="$(mktemp -d)" || exit 2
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
  $'binary\nodd [a] "name".sh\nrun.sh' "$(cut -d : -f 1 <<<"$out")"

real_git="$(command -v git)"
cat >"$work/bin/git" <<SH
#!/bin/sh
printf 'call\n' >>"$work/git.log"
exec "$real_git" "\$@"
SH
chmod +x "$work/bin/git"
run_script standards-exec-bit.sh run.sh fixed.sh
calls_for_two="$(wc -l <"$work/git.log" | tr -d ' ')"
: >"$work/git.log"
run_script standards-exec-bit.sh notes.txt late.txt run.sh fixed.sh 'odd [a] "name".sh' binary
assert_eq 'exec-bit starts as many git processes for six files as for two' \
  "$calls_for_two" "$(wc -l <"$work/git.log" | tr -d ' ')"
for command in grep ls-files; do
  cat >"$work/bin/git" <<SH
#!/bin/sh
case " \$* " in *' $command '*) exit 128 ;; esac
exec "$real_git" "\$@"
SH
  run_script standards-exec-bit.sh fixed.sh
  assert_exit "exec-bit fails when git $command fails" 1 "$rc"
  assert_contains "exec-bit says that no mode was checked when git $command fails" \
    "$out" 'no file mode was checked'
done
rm "$work/bin/git"

mkdir many
for ((i = 0; i < 1000; i++)); do printf '#!/bin/sh\n' >"many/$i.sh"; done
git add many
out="$(ulimit -t 20 && bash "$remote/.lefthook/pre-commit/standards-exec-bit.sh" many/*.sh 2>&1)"
assert_eq 'exec-bit names each of a thousand files within 20 seconds of processor time' \
  1000 "$(grep -c '^many/' <<<"$out")"

sc_log="$work/shellcheck.log"
cat >"$work/bin/shellcheck" <<SH
#!/bin/sh
printf '%s\n' "\$(printf '<%s>' "\$@")" >>"$sc_log"
case "\$*" in
  *broken.sh | *extended-analysis=false*unproven.sh) echo "finding: \$*"; exit 1 ;;
esac
SH
chmod +x "$work/bin/shellcheck"
shared="<--rcfile><$remote/.lefthook/pre-commit/../../.shellcheckrc>"
quick='<--extended-analysis=false>'

lint_shell() {
  : >"$sc_log"
  run_script standards-lint-shell.sh "$@"
  calls="$(sort "$sc_log")"
}

lint_shell 'my file.sh'
assert_exit 'lint-shell passes a clean script' 0 "$rc"
assert_eq 'lint-shell checks a clean script once, without dataflow analysis' \
  "$quick<-x><-f><gcc>$shared<--><my file.sh>" "$calls"
lint_shell 1.sh 'my file.sh' 3.sh
assert_eq 'lint-shell starts one process for each script' 3 "$(wc -l <<<"$calls" | tr -d ' ')"
assert_eq 'every lint-shell process uses the shared rcfile' 3 "$(grep -cF "$shared" <<<"$calls")"
lint_shell unproven.sh clean.sh
assert_exit 'lint-shell passes a script that the full analysis accepts' 0 "$rc"
assert_silent 'lint-shell hides a finding that the full analysis rejects' "$out"
assert_eq 'lint-shell runs the full analysis only on the script that failed' \
  "<-x><-f><gcc>$shared<--><unproven.sh>" "$(grep -vF "$quick" <<<"$calls")"
lint_shell clean.sh broken.sh
assert_exit 'lint-shell fails when the full analysis finds something' 123 "$rc"
assert_contains 'lint-shell prints the finding of the full analysis' "$out" 'finding: -x -f gcc'
assert_eq 'lint-shell prints each finding once' 1 "$(grep -c '^finding' <<<"$out")"
: >.shellcheckrc
lint_shell 'my file.sh' unproven.sh
assert_not_contains 'lint-shell leaves a local rcfile to shellcheck' "$calls" '--rcfile'

mkdir -p .lefthook tools/bin "$work/tmp"
printf '# shellcheck disable=SC2034 source-path=SCRIPTDIR/../lib source-path=SCRIPTDIR/../etc\n' >tools/bin/run.sh
cat >.lefthook/shellcheck-sources.sh <<'SH'
mkdir -p "$1/tools/lib"
printf '%s\n' "$2" >"$1/tools/lib/generated.sh"
SH
cat >"$work/bin/shellcheck" <<SH
#!/bin/sh
while [ "\$1" != -x ]; do
  folder=\$2/
  if [ "\$1" = -P ]; then echo "<\${folder#"$work/tmp/"*/}>" >>"$sc_log"; fi
  shift
done
SH
export TMPDIR="$work/tmp"
lint_shell tools/bin/run.sh
assert_exit 'lint-shell passes with the sources that the repository writes' 0 "$rc"
assert_eq 'lint-shell looks for those sources beside the script, in its source paths and from the root' \
  "$(printf '<%s>\n' '' tools/bin/./ tools/bin/../etc/ tools/bin/../lib/ | sort)" "$calls"
printf 'exit 3\n' >.lefthook/shellcheck-sources.sh
lint_shell tools/bin/run.sh
assert_exit 'lint-shell fails when the repository cannot write its sources' 1 "$rc"
assert_contains 'lint-shell names the script that failed' "$out" '.lefthook/shellcheck-sources.sh failed'
assert_eq 'lint-shell deletes the folder of the sources' '' "$(ls -A "$TMPDIR")"

[[ $FAILED -eq 0 ]] || exit 1
