#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG CLAUDECODE AI_AGENT STANDARDS_DIR
export GIT_CONFIG_GLOBAL="${GIT_CONFIG_GLOBAL:-/dev/null}" GIT_CONFIG_NOSYSTEM=1

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN="$(cd "$HERE/.." && pwd)"
SUT="$HERE/comment-lint-ci.sh"
TEAM=docs/conventions/comment-policy.yaml

TMP="$(mktemp -d)" || exit 2
trap 'rm -rf "$TMP"' EXIT

real_py=""
while IFS= read -r candidate; do
  if "$candidate" -c 'import pygments' 2>/dev/null; then
    real_py="$candidate"
    break
  fi
done < <(type -ap python3)
if [[ -z "$real_py" ]]; then
  echo "FAIL - no python3 on PATH can import pygments, which the comment lint needs" >&2
  exit 1
fi
mkdir "$TMP/bin"
printf '#!/bin/sh\nexec %q "$@"\n' "$real_py" >"$TMP/bin/python3"
chmod +x "$TMP/bin/python3"
PATH="$TMP/bin:$PATH"

fails=0
check() {
  if [[ "$3" == "$2" ]]; then
    printf 'ok   - %s\n' "$1"
  else
    printf 'FAIL - %s\n  want: %q\n  got:  %q\n' "$1" "$2" "$3" >&2
    fails=$((fails + 1))
  fi
}

commit_all() {
  git -C "$1" add -A
  git -C "$1" -c user.name=t -c user.email=t@example.invalid commit -q --no-verify -m "$2"
}

policy() { printf 'comment_posture: necessary\ncomment_lint: %s\n' "$1"; }

new_clone() {
  local origin="$TMP/origin.$1" clone="$TMP/clone.$1"
  git init -q -b main "$origin"
  mkdir -p "$origin/docs/conventions" "$origin/src"
  policy "$2" >"$origin/$TEAM"
  printf 'x = 1\n' >"$origin/src/app.py"
  commit_all "$origin" base
  git clone -q "$origin" "$clone"
  git -C "$clone" checkout -q -b feature
  printf '%s\n' "$clone"
}

publish_base() {
  commit_all "$TMP/origin.$1" "$2"
  git -C "$TMP/clone.$1" fetch -q origin
  git -C "$TMP/clone.$1" checkout -q -B feature origin/main
}

planted() { printf 'y = 2  %s restates the assignment\n' '#'; }
linked() { printf 'y = 2  %s https://example.com/limits/42\n' '#'; }

run_gate() {
  (cd "$1" && bash "${2:-$SUT}" "$(git rev-parse HEAD)" origin/main 2>&1)
}

clone="$(new_clone planted block)"
planted >>"$clone/src/app.py"
commit_all "$clone" planted
out="$(run_gate "$clone")"
check 'a planted comment fails the change' '1' "$?"
check 'the finding names the file, the line and the fix' '1' \
  "$(grep -c '^src/app.py:2: comment outside the necessary posture: delete it' <<<"$out")"
check 'the run leaves the folder it removes' '0' "$(grep -c 'getcwd' <<<"$out")"
check 'the worktree is removed' '1' "$(git -C "$clone" worktree list | wc -l | tr -d ' ')"
check 'the clone'"'"'s own checkout is untouched' 'feature' "$(git -C "$clone" branch --show-current)"

caller_state() {
  printf '%s %s %s %s %s' "$(git -C "$1" symbolic-ref HEAD)" "$(git -C "$1" rev-parse HEAD)" \
    "$(git -C "$1" rev-parse refs/heads/inside)" "$(git -C "$1" write-tree)" "$(cat "$1/$TEAM")"
}

clone="$(new_clone inside block)"
planted >>"$clone/src/app.py"
commit_all "$clone" planted
wt="$TMP/inside.wt"
git -C "$clone" worktree add -q -b inside "$wt" feature
printf 'z = 3\n' >"$wt/src/staged.py"
git -C "$wt" add src/staged.py
printf 'comment_lint: off\n' >"$wt/$TEAM"
gitdir="$(git -C "$wt" rev-parse --absolute-git-dir)"
wt_head="$(git -C "$wt" rev-parse HEAD)"
want="$(caller_state "$wt")"
run_gate "$wt" >/dev/null
check 'a run in a linked worktree fails the planted comment' '1' "$?"
check 'a run in a linked worktree leaves its branch, HEAD, index and files unchanged' "$want" "$(caller_state "$wt")"
for pair in "GIT_DIR=$gitdir" "GIT_INDEX_FILE=$gitdir/index" "GIT_WORK_TREE=$wt"; do
  (cd "$wt" && env "$pair" bash "$SUT" "$wt_head" origin/main >/dev/null 2>&1)
  check "a run in a linked worktree with ${pair%%=*} exported, as a git hook has, fails the planted comment" '1' "$?"
  check "a run in a linked worktree with ${pair%%=*} exported leaves its branch, HEAD, index and files unchanged" \
    "$want" "$(caller_state "$wt")"
done

finding='src/app.py:2: comment outside the necessary posture'
check_finding() {
  local out status
  out="$(run_gate "$2")"
  status=$?
  check "$1 gives the finding, not an error" "1 $finding" "$status $(grep -o "^$finding" <<<"$out")"
}

clone="$(new_clone read-only block)"
planted >>"$clone/src/app.py"
commit_all "$clone" planted
mkdir -p "$clone/.git/worktrees"
for folder in .git/worktrees .git; do
  chmod -R a-w "$clone/$folder"
  check_finding "a read-only $folder" "$clone"
  check "--level reads the base level under a read-only $folder" 'block' \
    "$(cd "$clone" && bash "$SUT" --level HEAD origin/main 2>&1)"
done
chmod -R u+w "$clone/.git"

left="$TMP/left"
steps="$TMP/steps"
mkdir "$left" "$TMP/signals"
printf '#!/bin/sh\nuntil [ -s %q ]; do sleep 0.1; done\nkill -"$SIGNAL" 0\nsleep 1\n' "$steps" >"$TMP/signals/python3"
printf '#!/bin/sh\ncase " $* " in *" -U0 "*) trap "" INT; echo started >>%q; sleep 1; echo ended >>%q ;; esac\nexec %q "$@"\n' \
  "$steps" "$steps" "$(command -v git)" >"$TMP/signals/git"
chmod +x "$TMP/signals/python3" "$TMP/signals/git"
(cd "$clone" && TMPDIR="$left" bash "$SUT" HEAD origin/main >/dev/null 2>&1)
check 'a finished run leaves no temporary file' '1 ' "$? $(ls -A "$left")"
for signal in TERM HUP INT; do
  : >"$steps"
  out="$(
    set -m
    cd "$clone" || exit
    SIGNAL="$signal" TMPDIR="$left" PATH="$TMP/signals:$PATH" bash "$SUT" HEAD origin/main >&2 &
    wait "$!"
    cat "$steps"
  )" 2>/dev/null
  for ((tries = 0; tries < 50; tries++)); do
    [[ -n "$(ls -A "$left")" ]] || break
    sleep 0.1
  done
  check "a run that SIG$signal stops leaves no temporary file" '' "$(ls -A "$left")"
  check "a run that SIG$signal stops leaves no worktree" '' "$(ls -A "$clone/.git/worktrees")"
done
check 'an interrupted run ends after its background step, which could write into the removed folder' \
  "$(grep -c started <<<"$out")" "$(grep -c ended <<<"$out")"

clone="$(GIT_DEFAULT_REF_FORMAT=reftable new_clone reftable block)"
planted >>"$clone/src/app.py"
commit_all "$clone" planted
check_finding 'a clone that keeps its refs in a reftable' "$clone"

new_clone source block >/dev/null
origin="$TMP/origin.source"
linked >"$origin/src/other.py"
commit_all "$origin" 'a second commit'
git -C "$origin" checkout -q -b feature
planted >>"$origin/src/app.py"
commit_all "$origin" planted
git -C "$origin" config uploadpack.allowFilter true
for option in --depth=2 --filter=blob:none; do
  clone="$TMP/clone.source$option"
  git clone -q --no-checkout --no-single-branch -b feature "$option" "file://$origin" "$clone"
  check_finding "a clone made with $option" "$clone"
done

flat="$TMP/flat"
mkdir "$flat"
cp "$HERE/comment-lint.sh" "$HERE/comment-lint-ci.sh" "$PLUGIN/lib/check-lib.sh" \
  "$PLUGIN/lib/missing-tool.sh" "$PLUGIN"/lib/{changed-ranges,nul-blob-paths}.awk \
  "$PLUGIN/lib/yaml-subset.awk" "$HERE/comment-lint.py" "$HERE/comment-census.py" "$HERE/shell_comments.py" \
  "$HERE/comment_regions.py" "$HERE/comment_diff.py" "$HERE"/doc_{blocks,comments,javascript,powershell,reference}.py "$HERE/line_marks.py" "$HERE/todo_comments.py" "$HERE/workflow_permissions.py" "$HERE/comment-settings.sh" "$HERE/code-extensions.txt" "$HERE/code-shebang.ere" \
  "$HERE/generated-marker.ere" "$HERE/resolve-convention-home.sh" "$flat/"
run_gate "$clone" "$flat/comment-lint-ci.sh" >/dev/null
check 'a flat copy beside the installed hook assets runs the same lint' '1' "$?"

clone="$(new_clone quiet block)"
linked >>"$clone/src/app.py"
commit_all "$clone" linked
out="$(run_gate "$clone")"
check 'an allowed shape passes' '0' "$?"
check 'an allowed shape prints no finding' '0' "$(grep -c 'comment outside' <<<"$out")"

clone="$(new_clone lowered block)"
planted >>"$clone/src/app.py"
policy off >"$clone/$TEAM"
commit_all "$clone" 'planted, level lowered'
run_gate "$clone" >/dev/null
check 'a branch cannot lower its own level' '1' "$?"

legacy_clone() {
  new_clone "$1" off
  git -C "$TMP/origin.$1" mv "$TEAM" docs/conventions/code-tidying.yaml
  policy block >"$TMP/origin.$1/docs/conventions/code-tidying.yaml"
  publish_base "$1" 'the base keeps its level in code-tidying.yaml'
}

clone="$(legacy_clone legacy)"
planted >>"$clone/src/app.py"
commit_all "$clone" planted
out="$(run_gate "$clone")"
check 'a base level in code-tidying.yaml still blocks' '1' "$?"
check 'a base level in code-tidying.yaml is named as a key to move' '1' \
  "$(grep -c '^comment-settings: docs/conventions/code-tidying.yaml sets comment_posture, comment_lint; move them to docs/conventions/comment-policy.yaml$' <<<"$out")"

clone="$(legacy_clone added)"
planted >>"$clone/src/app.py"
printf 'comment_lint: off\n' >"$clone/$TEAM"
commit_all "$clone" 'planted, comment-policy.yaml added at off'
run_gate "$clone" >/dev/null
check 'a branch that adds comment-policy.yaml at off still gets the base level' '1' "$?"

ORG=docs/conventions/comment-policy.org.yaml
org_clone() {
  new_clone "$1" off
  git -C "$TMP/origin.$1" mv "$TEAM" "$ORG"
  policy block >"$TMP/origin.$1/$ORG"
  [[ -n "${2:-}" ]] && printf '%s' "$2" >"$TMP/origin.$1/$TEAM"
  publish_base "$1" 'the base takes its level from the org file'
}

clone="$(org_clone org)"
planted >>"$clone/src/app.py"
commit_all "$clone" planted
run_gate "$clone" >/dev/null
check 'a base level in the org file alone blocks' '1' "$?"

clone="$(org_clone org-edited)"
planted >>"$clone/src/app.py"
printf 'comment_lint: off\n' >"$clone/$ORG"
commit_all "$clone" 'planted, org file lowered'
run_gate "$clone" >/dev/null
check 'a branch that lowers the org file still gets the base level' '1' "$?"

clone="$(org_clone org-loosened $'comment_lint: off\n')"
planted >>"$clone/src/app.py"
commit_all "$clone" planted
out="$(run_gate "$clone")"
check 'a base team file looser than the org file still blocks' '1' "$?"
check 'a base team file looser than the org file is named' '1' \
  "$(grep -c "^comment-settings: $TEAM sets comment_lint: off, looser than block in $ORG; block stands$" <<<"$out")"

OPT_IN=docs/conventions/source-control.yaml
opted_clone() {
  new_clone "$1" off
  git -C "$TMP/origin.$1" rm -q "$TEAM"
  mkdir -p "$TMP/origin.$1/docs/conventions"
  printf 'standards_repository: %s\n' "$2" >"$TMP/origin.$1/$OPT_IN"
  publish_base "$1" 'the base names its standards repository and has no org file'
  planted >>"$TMP/clone.$1/src/app.py"
}

clone="$(opted_clone opted melodic-software/standards)"
commit_all "$clone" planted
run_gate "$clone" >/dev/null
check 'a base that names standards and has no org file blocks under the shipped baseline' '1' "$?"
rm "$clone/$OPT_IN"
commit_all "$clone" 'the opt-in removed'
out="$(run_gate "$clone")"
check 'a branch cannot remove the opt-in its base has' '1|1' \
  "$?|$(grep -c '^src/app.py:2: comment outside' <<<"$out")"

weaker="$(opted_clone opted-weaker melodic-software/standards)"
printf 'comment_lint: off\n' >"$TMP/origin.opted-weaker/$ORG"
commit_all "$TMP/origin.opted-weaker" 'the base holds a weaker org file of its own'
git -C "$weaker" fetch -q origin
git -C "$weaker" checkout -q -f -B feature origin/main
planted >>"$weaker/src/app.py"
commit_all "$weaker" planted
out="$(run_gate "$weaker")"
check 'a weaker org file already in the base does not lower the shipped level' '1|1' \
  "$?|$(grep -c "^comment-settings: $ORG is not read" <<<"$out")"
check '--level prints the shipped level over a weaker org file in the base' 'block' \
  "$(cd "$weaker" && bash "$SUT" --level HEAD origin/main 2>/dev/null)"

mkdir -p "$TMP/partial/components"
git init -q "$TMP/partial"
git -C "$TMP/partial" remote add origin https://github.com/melodic-software/standards
cp -R "$PLUGIN" "$TMP/partial/components/lefthook"
partial="$TMP/partial/components/lefthook/comment-lint/comment-lint-ci.sh"
out="$(run_gate "$clone" "$partial")"
check 'a missing shipped baseline fails and is named' '2|1' \
  "$?|$(grep -c 'components/comment-policy/comment-policy.org.yaml is missing' <<<"$out")"
out="$(cd "$clone" && bash "$partial" --level HEAD origin/main 2>&1)"
check '--level fails and names a missing shipped baseline instead of printing off' '3|1|0' \
  "$?|$(grep -c 'components/comment-policy/comment-policy.org.yaml is missing' <<<"$out")|$(grep -cx off <<<"$out")"

for name in opted-encoded org-encoded; do
  case "$name" in
    opted-*)
      clone="$(opted_clone "$name" melodic-software/standards)"
      want='1 src/app.py:2: comment outside'
      ;;
    *)
      clone="$(org_clone "$name")"
      want="2 comment-settings: $ORG: the file sets comment_lint but does not parse"
      planted >>"$clone/src/app.py"
      ;;
  esac
  printf 'docs/conventions/* working-tree-encoding=UTF-16LE-BOM\n' >"$clone/.gitattributes"
  git -C "$clone" add .gitattributes src/app.py
  git -C "$clone" -c user.name=t -c user.email=t@example.invalid commit -q --no-verify -m 'planted, the policy files re-encoded' 2>/dev/null
  out="$(run_gate "$clone")"
  check "a branch cannot re-encode the policy files its base has: $name" "$want" \
    "$? $(grep -oxF -m 1 "${want#* }" < <(cut -c "1-$((${#want} - 2))" <<<"$out"))"
done

clone="$(opted_clone other-org acme/standards)"
commit_all "$clone" planted
run_gate "$clone" >/dev/null
check 'a base that names another standards repository keeps the lint off' '0' "$?"
printf 'standards_repository: melodic-software/standards\n' >"$clone/$OPT_IN"
commit_all "$clone" 'the opt-in added'
run_gate "$clone" >/dev/null
check 'an opt-in the branch adds takes effect only once merged' '0' "$?"

clone="$(opted_clone named-org acme/rules)"
git -C "$clone" rm -q "$OPT_IN"
commit_all "$clone" 'the named standards repository removed'
out="$(run_gate "$clone")"
check 'a named standards repository without a checkout passes and is reported' '0|1' \
  "$?|$(grep -c 'comment_lint acme/rules:.*did not run$' <<<"$out")"

clone="$(opted_clone copied melodic-software/standards)"
commit_all "$clone" planted
mkdir -p "$clone/rel/components/comment-policy"
policy block >"$clone/rel/components/comment-policy/comment-policy.org.yaml"
git init -q "$clone/rel"
git -C "$clone/rel" add components/comment-policy
cp -R "$PLUGIN" "$TMP/copied"
STANDARDS_DIR=rel run_gate "$clone" "$TMP/copied/comment-lint/comment-lint-ci.sh" >/dev/null
check 'a relative STANDARDS_DIR is read from the directory the gate runs in' '1' "$?"

clone="$(new_clone personal block)"
planted >>"$clone/src/app.py"
printf 'comment_posture: explanatory\n' >"$clone/docs/conventions/comment-policy.local.yaml"
commit_all "$clone" 'planted, personal override committed'
run_gate "$clone" >/dev/null
check 'a committed personal override cannot switch the lint off' '1' "$?"

pointer() {
  printf '<!-- BEGIN GENERATED: convention-home -->\nTeam conventions live in %s.\n<!-- END GENERATED: convention-home -->\n' "\`$1\`"
}
clone="$(new_clone rehomed block)"
planted >>"$clone/src/app.py"
mkdir -p "$clone/own"
printf 'comment_lint: off\n' >"$clone/own/comment-policy.yaml"
pointer own >"$clone/AGENTS.md"
commit_all "$clone" 'planted, convention home moved'
run_gate "$clone" >/dev/null
check 'a branch cannot move the convention home to its own team file' '1' "$?"

clone="$(new_clone renamed off)"
mkdir "$TMP/origin.renamed/team"
policy block >"$TMP/origin.renamed/team/comment-policy.yaml"
pointer team >"$TMP/origin.renamed/AGENTS.md"
publish_base renamed 'the base binds its home to team'
git -C "$clone" mv team new-team
pointer new-team >"$clone/AGENTS.md"
planted >>"$clone/src/app.py"
commit_all "$clone" 'planted, the home directory renamed'
run_gate "$clone" >/dev/null
check 'a branch that renames the home directory still gets the base level' '1' "$?"

clone="$(new_clone linked-out block)"
planted >>"$clone/src/app.py"
printf 'keep\n' >"$TMP/outside.txt"
ln -s "$TMP/outside.txt" "$clone/docs/conventions/comment-policy.local.yaml"
commit_all "$clone" 'planted, a symlink where a settings file goes'
run_gate "$clone" >/dev/null
check 'a planted symlink fails like any planted comment' '1' "$?"
check 'a planted symlink leaves the file it points at untouched' 'keep' "$(cat "$TMP/outside.txt")"

clone="$(new_clone raised off)"
planted >>"$clone/src/app.py"
policy block >"$clone/$TEAM"
commit_all "$clone" 'planted, level raised'
run_gate "$clone" >/dev/null
check 'a level the branch sets takes effect only once merged' '0' "$?"

clone="$(new_clone moved block)"
linked >>"$clone/src/app.py"
commit_all "$clone" linked
planted >"$TMP/origin.moved/src/other.py"
commit_all "$TMP/origin.moved" 'base moves ahead with a comment of its own'
git -C "$clone" fetch -q origin
run_gate "$clone" >/dev/null
check 'a comment the base added after the branch point is not the branch'"'"'s' '0' "$?"

level_of() {
  (cd "$1" && bash "$SUT" --level "$(git rev-parse HEAD)" origin/main 2>/dev/null)
}

clone="$(new_clone level-block block)"
planted >>"$clone/src/app.py"
policy off >"$clone/$TEAM"
commit_all "$clone" 'planted, level lowered'
out="$(level_of "$clone")"
check '--level exits 0 over a planted comment, running no lint' '0' "$?"
check '--level prints the base level, not the one the branch sets' 'block' "$out"
check '--level removes its worktree' '1' "$(git -C "$clone" worktree list | wc -l | tr -d ' ')"

clone="$(new_clone level-report report)"
check '--level prints report for a base at report' 'report' "$(level_of "$clone")"

clone="$(new_clone level-off off)"
policy block >"$clone/$TEAM"
commit_all "$clone" 'level raised'
check '--level prints off for a base at off that the branch raises' 'off' "$(level_of "$clone")"

clone="$(org_clone level-org $'comment_lint: off\n')"
check '--level prints the org level a looser base team file cannot lower' 'block' "$(level_of "$clone")"

clone="$(new_clone level-invalid loud)"
out="$(cd "$clone" && bash "$SUT" --level HEAD origin/main 2>&1)"
check '--level fails on an unknown base level and names the fix' '4 1' \
  "$? $(grep -c "^comment-settings: $TEAM: comment_lint is 'loud', .* Fix: " <<<"$out")"
printf 'comment_posture: necessary\ncomment_lint_exclude:\n  - "src/**"\n' >"$clone/$TEAM"
planted >>"$clone/src/app.py"
commit_all "$clone" 'the level removed'
level_of "$clone" >/dev/null
check 'removing an unknown level is no repair' '4' "$?"
printf 'comment_lint: block\n' >>"$clone/$TEAM"
commit_all "$clone" 'the level repaired'
check '--level reads the repaired level of the change' 'block' "$(level_of "$clone")"
run_gate "$clone" >/dev/null
check 'a repair of the level takes no other setting from the change' '1' "$?"

repaired_level() {
  git -C "$clone" checkout -q -B "$1" origin/main
  printf '%s' "$2" >"$clone/$TEAM"
  commit_all "$clone" "$1"
  level_of "$clone"
  echo "$?"
}
clone="$(new_clone level-indented off)"
printf '  comment_posture: necessary\n  comment_lint: loud\n' >"$TMP/origin.level-indented/$TEAM"
commit_all "$TMP/origin.level-indented" 'an indented file with an unknown level'
git -C "$clone" fetch -q origin
check 'an unknown level in an indented file is repaired in place' $'block\n0' \
  "$(repaired_level in-place $'  comment_posture: necessary\n  comment_lint: block\n')"
for value in '' ' ""' ' [block]' ' "block'; do
  check "comment_lint:$value repairs no unknown level" '4' "$(repaired_level emptied "comment_lint:$value"$'\n')"
done
git -C "$clone" checkout -q -B moved origin/main
git -C "$clone" mv "$TEAM" docs/conventions/code-tidying.yaml
printf 'comment_lint: report\n' >"$clone/docs/conventions/code-tidying.yaml"
commit_all "$clone" 'the level corrected and moved'
check 'an unknown level is repaired by a level the change sets in another policy file' 'report' "$(level_of "$clone")"

clone="$(new_clone level-added block)"
printf 'comment_lint: loud\n' >"$clone/$TEAM"
commit_all "$clone" 'an unknown level'
out="$(cd "$clone" && bash "$SUT" --level HEAD origin/main 2>&1)"
check '--level fails on a change that adds an unknown level' '4 1' \
  "$? $(grep -c "^comment-settings: $TEAM: comment_lint is 'loud', .* Fix: " <<<"$out")"
run_gate "$clone" >/dev/null
check 'the gate fails on a change that adds an unknown level' '2' "$?"
check 'a refused change leaves no worktree' '1' "$(git -C "$clone" worktree list | wc -l | tr -d ' ')"

clone="$(new_clone level-unparsed off)"
printf 'comment_posture: necessary\nno key here\n' >"$TMP/origin.level-unparsed/$TEAM"
publish_base level-unparsed 'a policy that does not parse and names no level'
policy block >"$clone/$TEAM"
commit_all "$clone" 'the policy corrected'
out="$(run_gate "$clone")"
check 'a change that corrects a base policy that does not parse and names no level passes' '0 1' \
  "$? $(grep -c "^comment-settings: none of the settings in $TEAM were read: it does not parse at line 2: .* Fix: correct line 2, .* Not a fix: " <<<"$out")"

clone="$(org_clone level-org-only $'comment_lint: loud\n')"
git -C "$clone" rm -q "$TEAM"
commit_all "$clone" 'the team level removed'
out="$(cd "$clone" && bash "$SUT" --level HEAD origin/main 2>&1)"
check 'the org level does not stand in for an unknown team level that the change removes' '4 1' \
  "$? $(grep -c "^comment-lint-ci: this change does not repair $TEAM: " <<<"$out")"
check 'a repaired team level looser than the org level leaves the org level' $'block\n0' \
  "$(repaired_level looser $'comment_lint: report\n')"

clone="$(new_clone level-unset off)"
printf 'comment_posture: necessary\n' >"$TMP/origin.level-unset/$TEAM"
publish_base level-unset 'the base sets no comment_lint'
out="$(level_of "$clone")"
check '--level exits 0 when no layer sets comment_lint' '0' "$?"
check '--level prints off when no layer sets comment_lint' 'off' "$out"

clone="$(new_clone level-nofile off)"
git -C "$TMP/origin.level-nofile" rm -q "$TEAM"
publish_base level-nofile 'the base has no comment settings file'
check '--level prints off when the base has no settings file' 'off' "$(level_of "$clone")"

clone="$(new_clone auto-policy off)"
git -C "$TMP/origin.auto-policy" rm -q "$TEAM"
printf '{"schemaVersion":1,"conventions":{"commentPolicy":{"posture":"necessary","lint":"block"}}}\n' \
  >"$TMP/origin.auto-policy/automation.json"
publish_base auto-policy 'the base sets comment policy in automation.json'
planted >>"$clone/src/app.py"
printf '{"schemaVersion":1,"conventions":{"commentPolicy":{"posture":"necessary","lint":"off"}}}\n' \
  >"$clone/automation.json"
commit_all "$clone" 'planted comment and branch lowers automation.json lint'
check '--level reads base automation.json conventions.commentPolicy.lint' 'block' "$(level_of "$clone")"
run_gate "$clone" >/dev/null
check 'CI gate blocks using base automation.json even when branch lowers it' '1' "$?"

clone="$(new_clone auto-opt-in off)"
git -C "$TMP/origin.auto-opt-in" rm -q "$TEAM"
printf '{"schemaVersion":1,"conventions":{"standardsRepository":"melodic-software/standards"}}\n' \
  >"$TMP/origin.auto-opt-in/automation.json"
publish_base auto-opt-in 'the base opts into standards via automation.json'
planted >>"$clone/src/app.py"
commit_all "$clone" 'planted comment under automation.json standardsRepository'
check '--level reads base automation.json conventions.standardsRepository' 'block' "$(level_of "$clone")"
run_gate "$clone" >/dev/null
check 'CI gate blocks using shipped baseline when base automation.json sets standardsRepository' '1' "$?"

clone="$(new_clone auto-unreadable off)"
printf '{"conventions":{"standardsRepository":"melodic-software"}}\n' >"$TMP/origin.auto-unreadable/automation.json"
commit_all "$TMP/origin.auto-unreadable" 'the base names no repository'
git -C "$clone" pull -q origin main
planted >>"$clone/src/app.py"
commit_all "$clone" 'planted under an unreadable base'
out="$(run_gate "$clone")"
check 'an unreadable automation.json at the base and in the change fails the gate' '2 1' \
  "$? $(grep -c '^comment-settings: automation.json: .* Fix: .* Not a fix: ' <<<"$out")"
(cd "$clone" && bash "$SUT" --level HEAD origin/main >/dev/null 2>&1)
check '--level fails on an unreadable automation.json' '4' "$?"
printf '{"conventions":{"standardsRepository":"melodic-software/standards"}}\n' >"$clone/automation.json"
commit_all "$clone" 'repair automation.json'
check '--level reads the repaired automation.json of the change' 'block' "$(level_of "$clone")"
out="$(run_gate "$clone")"
check 'the change that repairs automation.json is linted by the setting it repairs' '1 1' \
  "$? $(grep -c '^src/app.py:2: ' <<<"$out")"
git -C "$clone" checkout -q origin/main -- src/app.py
commit_all "$clone" 'only the repair'
run_gate "$clone" >/dev/null
check 'a change that only repairs automation.json passes' '0' "$?"
git -C "$clone" rm -q automation.json
commit_all "$clone" 'delete automation.json'
run_gate "$clone" >/dev/null
check 'deleting the unreadable automation.json does not pass' '2' "$?"

clone="$(new_clone auto-kept off)"
printf '{"conventions":{"standardsRepository":"acme","commentPolicy":{"lint":"block"}}}\n' >"$TMP/origin.auto-kept/automation.json"
commit_all "$TMP/origin.auto-kept" 'the base blocks and names no repository'
git -C "$clone" pull -q origin main
planted >>"$clone/src/app.py"
printf '{"conventions":{"standardsRepository":"none","commentPolicy":{"lint":"off"}}}\n' >"$clone/automation.json"
commit_all "$clone" 'planted, and the repair turns the lint off'
check '--level keeps the readable level of the base through a repair' 'block' "$(level_of "$clone")"
run_gate "$clone" >/dev/null
check 'a repair of automation.json cannot turn off the lint that the base sets' '1' "$?"

usage_exit() {
  (cd "$clone" && bash "$SUT" "$@" >/dev/null 2>&1)
  echo "$?"
}
check 'no arguments is a usage error' '2' "$(usage_exit)"
check 'one argument is a usage error' '2' "$(usage_exit HEAD)"
check 'an option where a revision goes is a usage error' '2' "$(usage_exit --head HEAD)"
check 'a head that names no commit is a usage error' '2' "$(usage_exit nope origin/main)"
check 'a base that names no commit is a usage error' '2' "$(usage_exit HEAD origin/nope)"
check 'help exits 0' '0' "$(usage_exit --help)"
check '--level with one revision is a usage error' '2' "$(usage_exit --level HEAD)"
(cd "$TMP" && bash "$SUT" HEAD origin/main >/dev/null 2>&1)
check 'outside a git clone is a usage error' '2' "$?"

repo_cfg="$(mktemp -d "$TMP/repo-cfg.XXXXXX")"
git -C "$repo_cfg" init -q -b main
git -C "$repo_cfg" config user.email t@example.com
git -C "$repo_cfg" config user.name t
mkdir -p "$repo_cfg/config"
printf 'x: 1\n' >"$repo_cfg/config/other.yaml"
printf '{"schemaVersion":1,"conventions":{"home":"config","commentPolicy":{"lint":"block"}}}\n' >"$repo_cfg/automation.json"
git -C "$repo_cfg" add -A
git -C "$repo_cfg" commit -q --no-gpg-sign -m base
printf 'a\n' >"$repo_cfg/app.txt"
git -C "$repo_cfg" add app.txt
git -C "$repo_cfg" commit -q --no-gpg-sign -m head
lvl="$(cd "$repo_cfg" && bash "$SUT" --level HEAD HEAD~1 2>/dev/null)"
rc=$?
check 'automation.json home with no policy files still resolves block level in CI' '0 block' "$rc $lvl"

repo_home_repair="$(mktemp -d "$TMP/repo-home-repair.XXXXXX")"
git -C "$repo_home_repair" init -q -b main
git -C "$repo_home_repair" config user.email t@example.com
git -C "$repo_home_repair" config user.name t
mkdir -p "$repo_home_repair/config" "$repo_home_repair/src"
printf 'comment_lint: block\ncomment_posture: necessary\n' >"$repo_home_repair/config/comment-policy.yaml"
printf '{"schemaVersion":1,"conventions":{"home":"missing-dir"}}\n' >"$repo_home_repair/automation.json"
printf 'def f():\n    return 1\n' >"$repo_home_repair/src/app.py"
git -C "$repo_home_repair" add -A
git -C "$repo_home_repair" commit -q --no-gpg-sign -m 'base with broken conventions.home'
printf '{"schemaVersion":1,"conventions":{"home":"config"}}\n' >"$repo_home_repair/automation.json"
git -C "$repo_home_repair" add automation.json
git -C "$repo_home_repair" commit -q --no-gpg-sign -m 'repair conventions.home to config'
lvl="$(cd "$repo_home_repair" && bash "$SUT" --level HEAD HEAD~1 2>/dev/null)"
rc=$?
check 'repairing bad base conventions.home to config resolves policy from config/' '0 block' "$rc $lvl"
(cd "$repo_home_repair" && bash "$SUT" HEAD HEAD~1 >/dev/null 2>&1)
check 'change that only repairs bad base conventions.home passes gate' '0' "$?"

repo_home_omit="$(mktemp -d "$TMP/repo-home-omit.XXXXXX")"
git -C "$repo_home_omit" init -q -b main
git -C "$repo_home_omit" config user.email t@example.com
git -C "$repo_home_omit" config user.name t
mkdir -p "$repo_home_omit/docs/conventions"
printf 'comment_lint: block\ncomment_posture: necessary\n' >"$repo_home_omit/docs/conventions/comment-policy.yaml"
printf '{"schemaVersion":1,"conventions":{"home":"../escape"}}\n' >"$repo_home_omit/automation.json"
git -C "$repo_home_omit" add -A
git -C "$repo_home_omit" commit -q --no-gpg-sign -m 'base with invalid conventions.home'
printf '{"schemaVersion":1}\n' >"$repo_home_omit/automation.json"
git -C "$repo_home_omit" add automation.json
git -C "$repo_home_omit" commit -q --no-gpg-sign -m 'omit conventions.home to fall back to docs/conventions'
lvl="$(cd "$repo_home_omit" && bash "$SUT" --level HEAD HEAD~1 2>/dev/null)"
rc=$?
check 'omitting bad base conventions.home in repair falls back to docs/conventions' '0 block' "$rc $lvl"

repo_large="$(mktemp -d "$TMP/repo-large.XXXXXX")"
git -C "$repo_large" init -q -b main
git -C "$repo_large" config user.email t@example.com
git -C "$repo_large" config user.name t
mkdir -p "$repo_large/docs/conventions"
printf 'comment_lint: block\ncomment_posture: necessary\n' >"$repo_large/docs/conventions/comment-policy.yaml"
printf 'x=1\n' >"$repo_large/seed.sh"
git -C "$repo_large" add -A
git -C "$repo_large" commit -q --no-gpg-sign -m 'seed'
{
  printf '#!/usr/bin/env bash\n# planted bulk comment\n'
  awk 'BEGIN { for (i = 1; i <= 5005; i++) printf "v%d=%d\n", i, i }'
} >"$repo_large/bulk.sh"
git -C "$repo_large" add bulk.sh
git -C "$repo_large" commit -q --no-gpg-sign -m 'add 5007-line script with planted comment'
large_out="$(cd "$repo_large" && bash "$SUT" HEAD HEAD~1 2>&1)"
large_rc=$?
check 'CI entry point disables local size cap and catches planted comment over 5000 lines' '1 1 0' \
  "$large_rc $(grep -c '^bulk\.sh:2: comment outside' <<<"$large_out") $(grep -c 'comment lint deferred to CI' <<<"$large_out")"

if ((fails > 0)); then
  printf '%d check(s) failed\n' "$fails" >&2
  exit 1
fi
echo "all checks passed"
